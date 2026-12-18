"""File-writing backend for ImageViewerSend's "save to ./output" mode.

When the node's `save_to_output` toggle is on it persists the incoming frames to
ComfyUI's output directory in a chosen format instead of only pushing temp PNGs
to the viewer. Image formats (exr / tiff / png / jpg / dpx / ...) are written
with OpenImageIO — the same writer used by bepic_templates' bEpic_imageSave —
and video formats (mp4 / mov / webm) are encoded with imageio + imageio_ffmpeg, or PyAV
where imageio is not installed.

Everything degrades gracefully: format discovery and every heavy import is lazy,
so importing this module never fails even when OIIO or ffmpeg are absent — the
menu simply shrinks and a clear error is raised only if an unavailable writer is
actually requested.
"""

import json
import os
import random
import re
import time

import numpy as np

try:  # ComfyUI always has it; a writer used without tensors (Comp's render) does not need it
    import torch
except ImportError:  # pragma: no cover
    torch = None

try:
    import folder_paths
except Exception:  # pragma: no cover - only importable inside ComfyUI
    folder_paths = None


VIDEO_EXTS = ["mp4", "mov", "webm"]

# Image formats a browser can show directly in an <img>; anything else (exr,
# tiff, dpx, ...) is saved as-is but previewed in the viewer via a temp PNG proxy.
_BROWSER_IMG = {"png", "jpg", "jpeg", "webp", "gif", "bmp"}

# Image formats we surface in the dropdown, in menu order. Filtered at import
# time against what OpenImageIO can actually write on this install.
_IMG_MENU = ["png", "exr", "tiff", "jpg", "dpx", "tga", "hdr", "bmp", "webp"]

# Extensions that only OpenImageIO can produce here (no PIL fallback).
_OIIO_ONLY = {"exr", "dpx", "hdr", "tga"}


def _oiio_writable_exts():
    """Set of extensions OpenImageIO can write on this install, or None when OIIO
    is unavailable. Each candidate is verified by asking OIIO to create a writer
    for a dummy filename, so read-only formats are excluded."""
    try:
        import OpenImageIO as oiio
    except Exception:
        return None

    exts = set()
    try:
        ext_list = oiio.get_string_attribute("extension_list") or ""
    except Exception:
        ext_list = ""
    for fmt in ext_list.split(";"):
        if ":" not in fmt:
            continue
        _, raw = fmt.split(":", 1)
        for x in raw.split(","):
            x = x.strip().lower()
            if x:
                exts.add(x)

    writable = set()
    for x in exts:
        try:
            out = oiio.ImageOutput.create("imageviewer_probe." + x)
        except Exception:
            out = None
        if out is not None:
            writable.add(x)
            try:
                out.close()
            except Exception:
                pass
        else:
            # Clear the pending "no writer" error so OIIO doesn't print it later.
            try:
                oiio.geterror()
            except Exception:
                pass
    return writable or None


def _build_format_menu():
    """Ordered list of formats for the node's file_format dropdown: available
    image formats first (VFX-friendly ones surfaced early), then video."""
    writable = _oiio_writable_exts()
    imgs = []
    for e in _IMG_MENU:
        if writable is None:
            # No OIIO: keep only what PIL can cover.
            if e not in _OIIO_ONLY:
                imgs.append(e)
        elif e in writable or (e == "tiff" and "tif" in writable):
            imgs.append(e)
    if not imgs:
        imgs = ["png"]
    # Layered files are Paint's own writers (paint_io), there with or without OIIO.
    return imgs + ["psd", "ora"] + VIDEO_EXTS


# Computed once at import; drives the INPUT_TYPES dropdown.
FILE_FORMATS = _build_format_menu()


# ── per-format options ───────────────────────────────────────────────────────
# What each format can be told, and so what the node offers for it. "auto" (the
# first entry of every menu) is what saving did before these existed. The node
# carries these tables to its JS, which shows a widget only for a format listed
# here and narrows a menu to that format's entries.

AUTO = "auto"
BIT_DEPTHS = {
    "png": ["8", "16"],
    "tiff": ["8", "16", "32 float"],
    "exr": ["16 float", "32 float"],
    "dpx": ["8", "10", "12", "16"],
}
COMPRESSIONS = {
    "exr": ["none", "rle", "zips", "zip", "piz", "pxr24", "b44", "b44a", "dwaa", "dwab"],
    "tiff": ["none", "lzw", "zip", "packbits"],
    "tga": ["none", "rle"],
    "webp": ["lossless"],
}
QUALITY_FORMATS = ["jpg", "webp"] + VIDEO_EXTS
QUALITY_DEFAULT = 90
COMPRESS_LEVEL_FORMATS = ["png"]
COMPRESS_LEVEL_DEFAULT = 6


def _menu(table):
    """Every entry of a per-format table, once, behind "auto". Kept in its first order: a menu only grows."""
    out = [AUTO]
    for values in table.values():
        out += [v for v in values if v not in out]
    return out


BIT_DEPTH_MENU = _menu(BIT_DEPTHS)
COMPRESSION_MENU = _menu(COMPRESSIONS)

# The codec, for a container that can hold more than one: the table every export
# shares (export_rules.VIDEO), so the node offers what the dialogs offer. "auto"
# is that table's default - a MOV is ProRes unless H.264 is picked.
try:
    from . import export_rules as _export_rules
    CODECS = {c: list(v) for c, v in _export_rules.VIDEO.items() if len(v) > 1}
except Exception:  # run outside the package
    _export_rules = None
    CODECS = {"mov": ["prores", "h264"]}

# ── the node's own codecs, bit depths and alpha (Sebastian 2026-12-10) ──────
# The node offers more than the export dialogs: every codec PyAV can write into
# that container. The first of each list is the default ("auto"), the same as
# the rule's, so a node left on auto writes what it always wrote. A codec this
# install has no encoder for is still in the menu (a workflow saved on another
# machine must validate here) - the JS narrows the menu to what is here
# (`imageviewer_available`), and the writer falls back to the default with a
# note when it is asked for one that is not.
NODE_CODECS = {
    "mp4": ["h264", "h265", "av1"],
    "mov": ["prores", "prores_proxy", "prores_lt", "prores_hq", "prores_4444", "prores_4444xq",
            "h264", "h265", "dnxhr", "png"],
    "webm": ["vp9", "av1"],
}
NODE_CODEC_LABELS = {
    "h264": "H.264", "h265": "H.265 / HEVC", "av1": "AV1", "vp9": "VP9",
    "prores": "ProRes 422 (by quality)", "prores_proxy": "ProRes 422 Proxy", "prores_lt": "ProRes 422 LT",
    "prores_hq": "ProRes 422 HQ", "prores_4444": "ProRes 4444", "prores_4444xq": "ProRes 4444 XQ",
    "dnxhr": "DNxHR HQ / HQX", "png": "PNG (lossless)",
}
# Encoders per codec, the first one this PyAV has is used.
_ENCODERS = {
    "h264": ("libx264",), "h265": ("libx265",), "av1": ("libsvtav1", "libaom-av1", "librav1e"),
    "vp9": ("libvpx-vp9",), "dnxhr": ("dnxhd",), "png": ("png",),
    **{c: ("prores_ks",) for c in ("prores", "prores_proxy", "prores_lt", "prores_hq", "prores_4444", "prores_4444xq")},
}
_PRORES_PROFILE = {"prores_proxy": 0, "prores_lt": 1, "prores_hq": 3, "prores_4444": 4, "prores_4444xq": 5}
# Bit depths per codec ("8" for ProRes would be a lie: it is always 10-bit inside).
CODEC_DEPTHS = {
    "h264": ["8", "10"], "h265": ["8", "10", "12"], "av1": ["8", "10"], "vp9": ["8", "10"],
    "dnxhr": ["8", "10"], "png": ["8", "16"],
    **{c: ["10"] for c in ("prores", "prores_proxy", "prores_lt", "prores_hq", "prores_4444", "prores_4444xq")},
}
# Codecs that keep an alpha channel (VP9's alpha is 8-bit only).
CODEC_ALPHA = ["prores_4444", "prores_4444xq", "png", "vp9"]
for _c, _v in (("mp4", ["8", "10", "12"]), ("mov", ["8", "10", "12", "16"]), ("webm", ["8", "10"])):
    BIT_DEPTHS[_c] = _v
BIT_DEPTH_MENU = _menu(BIT_DEPTHS)
NODE_CODEC_MENU = _menu(NODE_CODECS)

# Layered stills: a batch is ONE file, the batch's first picture the bottom
# layer - the order a layer split answers in (background plate first).
LAYERED_EXTS = ["psd", "ora"]

# Saving with alpha. "auto" is what saving always did: a picture with four
# channels keeps them, one with three has none - unless a mask is wired into
# the node, which then is the alpha (white = opaque, as the background removers
# and matte nodes hand it over). The other two say which way a mask reads;
# ComfyUI's own masks (LoadImage's) are white = transparent.
ALPHA_AUTO, ALPHA_MASK, ALPHA_MASK_INV, ALPHA_NONE = "auto", "from mask (white = opaque)", \
    "from mask (white = transparent)", "none"
ALPHA_MENU = [ALPHA_AUTO, ALPHA_MASK, ALPHA_MASK_INV, ALPHA_NONE]
ALPHA_STILLS = ["png", "tiff", "exr", "webp", "tga", "dpx"] + LAYERED_EXTS
ALPHA_FORMATS = {e: ALPHA_MENU[1:] for e in ALPHA_STILLS + VIDEO_EXTS}


def node_codec_available():
    """{codec: True | False} - whether this PyAV can write it. Empty when PyAV is missing."""
    try:
        import av
    except Exception:
        return {}
    out = {}
    for codec, encs in _ENCODERS.items():
        out[codec] = any(_has_encoder(av, e) for e in encs)
    return out


def _has_encoder(av, name):
    try:
        av.codec.Codec(name, "w")
        return True
    except Exception:
        return False


def formats():
    """What the node offers, as data: its format menu split into stills and films, and the per-format
    tables - for a dialog that saves the way the node saves (Comp's render)."""
    return {
        # A dialog's writer takes one picture a frame and the rule's codecs: no layered files, no film depths.
        "stills": [e for e in FILE_FORMATS if e not in VIDEO_EXTS and e not in ("psd", "ora")],
        "videos": [e for e in FILE_FORMATS if e in VIDEO_EXTS],
        "bit_depths": {k: v for k, v in BIT_DEPTHS.items() if k not in VIDEO_EXTS}, "compressions": COMPRESSIONS, "codecs": CODECS,
        "quality_formats": QUALITY_FORMATS, "quality_default": QUALITY_DEFAULT,
        "compress_level_formats": COMPRESS_LEVEL_FORMATS, "compress_level_default": COMPRESS_LEVEL_DEFAULT,
        "first_frame_default": 1001, "padding_default": 4,
    }


def _video_codec(options, ext):
    """The codec *ext* is written with by the plain (imageio) writer: the one picked, else the rule's default."""
    picked = _option(options, "codec", CODECS, ext)
    if picked:
        return picked
    return CODECS[ext][0] if ext in CODECS else None


def _option(options, key, table, ext):
    """options[key] if *ext* takes that value, else None ("auto").

    A hidden widget keeps the value it had for the last format, so "dwaa" can
    arrive with a tiff: that is not an error, it is just not for this format."""
    value = str((options or {}).get(key) or AUTO)
    return value if value in table.get(ext, ()) else None


def _int_option(options, key, formats, ext, lo, hi):
    if ext not in formats:
        return None
    try:
        return max(lo, min(hi, int((options or {}).get(key))))
    except (TypeError, ValueError):
        return None


def is_video(file_format):
    return (file_format or "").lower().lstrip(".") in VIDEO_EXTS


# ── tensor normalisation ─────────────────────────────────────────────────────

class _NumpyT:
    """Just enough of a tensor for _to_frames when torch is not there."""

    def __init__(self, a):
        self.a = a
        self.ndim, self.shape = a.ndim, a.shape

    def unsqueeze(self, dim):
        return _NumpyT(np.expand_dims(self.a, dim))

    def numpy(self):
        return self.a


def _to_frames(tensor):
    """Normalise an incoming IMAGE [B,H,W,C] / MASK [B,H,W] (or single-frame
    variants) tensor to a float32 numpy array of shape [B,H,W,C], C in {3,4}.
    Masks become 3-channel grayscale."""
    if torch is None:                           # a caller with numpy frames (the tests)
        t = _NumpyT(np.asarray(tensor, np.float32))
    else:
        if not isinstance(tensor, torch.Tensor):
            tensor = torch.as_tensor(tensor)
        t = tensor.detach().cpu().float()

    if t.ndim == 2:            # H,W  (single mask)
        t = t.unsqueeze(0).unsqueeze(-1)          # 1,H,W,1
    elif t.ndim == 3:
        # B,H,W (mask batch) vs H,W,C (single image): a trailing 3/4 means chans
        if t.shape[-1] in (1, 3, 4):
            t = t.unsqueeze(0)                    # 1,H,W,C
        else:
            t = t.unsqueeze(-1)                  # B,H,W,1
    elif t.ndim == 4:
        pass                                     # B,H,W,C
    else:
        raise ValueError(f"unsupported tensor shape {tuple(t.shape)}")

    # Densify first, expand second. np.repeat on a mask materialises three
    # identical copies of every pixel — 1424 MB for a 60-frame 1080p matte, where
    # broadcast_to costs nothing. Every consumer below builds its own uint8 frame
    # anyway, so none of them needs the grey channels to be physically present.
    arr = np.ascontiguousarray(t.numpy(), dtype=np.float32)
    if arr.shape[-1] == 1:
        arr = np.broadcast_to(arr, arr.shape[:-1] + (3,))
    return arr


# ── image writing (OpenImageIO, PIL fallback) ────────────────────────────────

def _metadata_disabled():
    """True when ComfyUI was started with --disable-metadata.

    The standard save nodes read the same flag; a user who turned workflow
    metadata off server-wide does not expect this node to be the exception."""
    try:
        from comfy.cli_args import args
        return bool(getattr(args, "disable_metadata", False))
    except Exception:
        return False


def _pnginfo(prompt, extra_pnginfo):
    """ComfyUI's workflow metadata as PNG text chunks, or None.

    The same chunks SaveImage writes -- "prompt", plus every key of
    EXTRA_PNGINFO (which is where "workflow" lives) -- so a PNG this node saved
    can be dragged back into ComfyUI to rebuild the graph it came from. None
    when there is nothing to embed or metadata is switched off, which is also
    what PIL wants for "write no text chunks"."""
    if _metadata_disabled():
        return None
    if prompt is None and not isinstance(extra_pnginfo, dict):
        return None
    from PIL.PngImagePlugin import PngInfo
    meta = PngInfo()
    if prompt is not None:
        meta.add_text("prompt", json.dumps(prompt))
    if isinstance(extra_pnginfo, dict):
        for key, value in extra_pnginfo.items():
            meta.add_text(key, json.dumps(value))
    return meta


def _oiio_type(oiio, ext, depth=None):
    """The pixel type for *ext*: the asked-for bit depth, or a sensible one per
    format (half for EXR/HDR, 16-bit for dpx/tiff, else 8-bit). 10 and 12 bit
    (dpx) are 16-bit data with oiio:BitsPerSample saying how much of it counts."""
    ext = ext.lower()
    if depth:
        return {"8": oiio.UINT8, "16 float": oiio.HALF,
                "32 float": oiio.FLOAT}.get(depth, oiio.UINT16)
    if ext in ("exr", "hdr"):
        return oiio.HALF
    if ext in ("dpx", "tif", "tiff"):
        return oiio.UINT16
    return oiio.UINT8


def _oiio_attributes(ext, options, text=None):
    """The ImageSpec attributes *options* come to for *ext* — {name: value}."""
    attrs = {}
    depth = _option(options, "bit_depth", BIT_DEPTHS, ext)
    if depth in ("10", "12"):
        attrs["oiio:BitsPerSample"] = int(depth)
    comp = _option(options, "compression", COMPRESSIONS, ext)
    quality = _int_option(options, "quality", QUALITY_FORMATS, ext, 1, 100)
    if ext == "webp":
        if comp == "lossless":
            attrs["compression"] = f"lossless:{quality if quality is not None else 70}"
        elif quality is not None:
            attrs["Compression"] = f"webp:{quality}"
    elif comp:
        attrs["compression"] = comp
    elif ext in ("jpg", "jpeg") and quality is not None:
        attrs["Compression"] = f"jpeg:{quality}"
    level = _int_option(options, "compress_level", COMPRESS_LEVEL_FORMATS, ext, 0, 9)
    if level is not None:
        attrs["png:compressionLevel"] = level
    # OpenImageIO writes a PNG's string attributes as text chunks, which is where
    # ComfyUI keeps the workflow.
    attrs.update(text or {})
    return attrs


def _write_image_oiio(frame, path, ext, options=None, text=None):
    import OpenImageIO as oiio
    # A mask arrives as a zero-stride broadcast view from _to_frames; OIIO reads
    # the buffer directly, so it needs one that is really laid out in memory.
    # Per frame this is a few tens of MB, not the whole batch.
    frame = np.ascontiguousarray(frame, dtype=frame.dtype)
    h, w, nch = frame.shape
    depth = _option(options, "bit_depth", BIT_DEPTHS, ext)
    spec = oiio.ImageSpec(w, h, nch, _oiio_type(oiio, ext, depth))   # 4ch auto-names RGBA
    for name, value in _oiio_attributes(ext, options, text).items():
        spec.attribute(name, value)
    out = oiio.ImageOutput.create(path)
    if out is None:
        raise RuntimeError(f"no OpenImageIO writer for '{path}'")
    if not out.open(path, spec):
        raise RuntimeError(f"could not open '{path}': {out.geterror()}")
    if not out.write_image(frame):
        err = out.geterror()
        out.close()
        raise RuntimeError(f"failed writing '{path}': {err}")
    out.close()


def _write_image_pil(frame, path, ext, pnginfo=None, options=None):
    from PIL import Image
    u8 = np.clip(frame * 255.0, 0, 255).astype(np.uint8)
    if ext in ("jpg", "jpeg") and u8.shape[-1] == 4:
        u8 = u8[:, :, :3]                        # jpeg has no alpha
    mode = "RGBA" if u8.shape[-1] == 4 else "RGB"
    # Only PNG has anywhere to put it; every other encoder here would be handed
    # a keyword it has no use for.
    extra = {"pnginfo": pnginfo} if pnginfo is not None else {}
    level = _int_option(options, "compress_level", COMPRESS_LEVEL_FORMATS, ext, 0, 9)
    if level is not None:
        extra["compress_level"] = level
    quality = _int_option(options, "quality", QUALITY_FORMATS, ext, 1, 100)
    if quality is not None and ext in ("jpg", "jpeg", "webp"):
        extra["quality"] = quality
        if ext == "webp" and _option(options, "compression", COMPRESSIONS, ext) == "lossless":
            extra["lossless"] = True
    Image.fromarray(u8, mode).save(path, **extra)


def _workflow_text(prompt, extra_pnginfo):
    """ComfyUI's workflow metadata as {key: json} — what _pnginfo writes, for a
    writer that takes plain strings. Empty when there is none or it is off."""
    if _metadata_disabled():
        return {}
    text = {}
    if prompt is not None:
        text["prompt"] = json.dumps(prompt)
    if isinstance(extra_pnginfo, dict):
        for key, value in extra_pnginfo.items():
            text[str(key)] = json.dumps(value)
    return text


def _write_image(frame, path, ext, prompt=None, extra_pnginfo=None, options=None):
    # PNG is the one still format here that can carry ComfyUI's workflow, and
    # PIL is what writes those text chunks -- so a PNG with metadata to embed
    # goes to PIL even where OpenImageIO is installed. Nothing meaningful is
    # lost: _oiio_type maps png to UINT8, so both writers produce the same 8-bit
    # file, alpha included. The two differ only in how they quantise -- PIL
    # truncates where OIIO rounds, so a saved PNG can sit one 255th below the
    # same frame written before this, which is also exactly what ComfyUI's own
    # SaveImage writes.
    # A 16-bit PNG is beyond PIL (it has no 16-bit RGB), so that one is always
    # OpenImageIO's, which writes the same text chunks from string attributes.
    text = None
    if ext == "png":
        if _option(options, "bit_depth", BIT_DEPTHS, ext) == "16":
            text = _workflow_text(prompt, extra_pnginfo)
        else:
            meta = _pnginfo(prompt, extra_pnginfo)
            if meta is not None:
                _write_image_pil(frame, path, ext, meta, options)
                return

    try:
        import OpenImageIO  # noqa: F401
        _write_image_oiio(frame, path, ext, options, text)
        return
    except ImportError:
        if ext in _OIIO_ONLY:
            raise RuntimeError(
                f"'{ext}' requires the OpenImageIO python module "
                "(pip install OpenImageIO)")
        _write_image_pil(frame, path, ext, _pnginfo(prompt, extra_pnginfo) if ext == "png" else None,
                         options)


# ── video writing (imageio + imageio_ffmpeg) ─────────────────────────────────

def _pad_even(frame_u8):
    """Pad H/W up to the next even size (edge replication) so yuv420p encoders
    accept the frame without silently rescaling it."""
    h, w = frame_u8.shape[:2]
    ph, pw = h % 2, w % 2
    if ph or pw:
        frame_u8 = np.pad(frame_u8, ((0, ph), (0, pw), (0, 0)), mode="edge")
    return frame_u8


def _write_video(frames, path, fps, ext, quality=8, codec=None):
    """Encode a [B,H,W,C] float array to a single video file at `fps`.

    `quality` is imageio's 0-10 scale (10 best); 8 is what saving has always
    used. `codec` is for a container that can hold more than one
    (export_rules.VIDEO): "prores" writes a MOV as ProRes 422, at the profile
    its quality maps to. Without it a MOV is H.264, as it always was here - a
    caller that offers the choice passes it."""
    import imageio

    fps = float(fps) if fps and fps > 0 else 24.0
    q = max(1.0, min(10.0, float(quality if quality is not None else 8)))
    if ext == "mov" and str(codec or "").lower() == "prores":
        # 422 HQ / 422 / 422 LT for the high / medium / low the dialogs offer.
        profile = "3" if q >= 8.5 else ("2" if q >= 6.5 else "1")
        writer = imageio.get_writer(path, fps=fps, codec="prores_ks", quality=None,
                                    macro_block_size=1, pixelformat="yuv422p10le",
                                    ffmpeg_params=["-profile:v", profile])
    elif ext == "webm":
        # VP9 takes no notice of imageio's quality; its own knob is the
        # constant-quality CRF (lower is better), 22 / 31 / 40 for the
        # dialog's high / medium / low.
        crf = int(round(62.5 - 4.5 * q))
        writer = imageio.get_writer(path, fps=fps, codec="libvpx-vp9", quality=None,
                                    macro_block_size=1,
                                    ffmpeg_params=["-crf", str(crf), "-b:v", "0"])
    else:  # mp4 / mov → H.264
        writer = imageio.get_writer(path, fps=fps, codec="libx264", quality=q,
                                    macro_block_size=1, pixelformat="yuv420p")
    try:
        for i in range(frames.shape[0]):
            u8 = np.clip(frames[i, :, :, :3] * 255.0, 0, 255).astype(np.uint8)
            writer.append_data(_pad_even(u8))
    finally:
        writer.close()


def _crf(codec, q):
    """The constant-quality number for the node's 1..100 quality (90 = the rule's "high")."""
    q = max(1, min(100, int(q)))
    if codec == "h264":
        return int(round(52 - 0.4 * q))            # 90 -> 16
    if codec == "h265":
        return int(round(56 - 0.4 * q))            # 90 -> 20
    if codec == "vp9":
        return int(round(62.5 - 0.45 * q))         # 90 -> 22, as _write_video
    if codec == "av1":
        return max(0, min(63, int(round(68 - 0.5 * q))))   # 90 -> 23
    return None


DNXHR_MIN = (256, 120)          # DNxHR refuses smaller pictures
X265_MIN = 64                   # nor is x265 safe below this


def video_plan(ext, codec=None, depth=None, alpha=False, quality=90, available=None, size=None):
    """How the node writes a film when one of its own choices is set:
    {codec, encoder, pix_fmt, in_fmt, options, depth, alpha, notes}.

    *codec* None / unknown = the container's default; one this PyAV cannot write
    falls back to the default (a note says so). *depth* "8" / "10" / ... is held
    to what the codec takes; *alpha* is kept only by a codec that holds it."""
    ext = (ext or "").lower()
    offered = NODE_CODECS.get(ext) or []
    if not offered:
        raise ValueError(f"not a film format: {ext}")
    notes = []
    codec = codec if codec in offered else offered[0]
    if available is None:
        available = node_codec_available()
        if not available:
            raise RuntimeError("PyAV is not installed")
    if available and not available.get(codec):
        notes.append(f"{NODE_CODEC_LABELS.get(codec, codec)} cannot be written here - "
                     f"wrote {NODE_CODEC_LABELS.get(offered[0], offered[0])} instead")
        codec = offered[0]
    if codec == "dnxhr" and size and (size[0] < DNXHR_MIN[0] or size[1] < DNXHR_MIN[1]):
        notes.append(f"DNxHR takes pictures of {DNXHR_MIN[0]}x{DNXHR_MIN[1]} and up - wrote "
                     f"{NODE_CODEC_LABELS.get(offered[0], offered[0])} instead")
        codec = offered[0]
    if codec == "h265" and size and min(size) < X265_MIN:
        # x265 corrupts the heap when such a stream is freed (seen with PyAV 19): never risk the server.
        notes.append(f"H.265 takes pictures of {X265_MIN} pixels a side and up - wrote H.264 instead")
        codec = "h264"
    depths = CODEC_DEPTHS.get(codec, ["8"])
    d = str(depth or "")
    if d not in depths:
        if d and d != AUTO:
            notes.append(f"{NODE_CODEC_LABELS.get(codec, codec)} has no {d}-bit - wrote {depths[0]}-bit")
        d = depths[0]
    a = bool(alpha) and codec in CODEC_ALPHA
    if alpha and not a:
        notes.append(f"{NODE_CODEC_LABELS.get(codec, codec)} has no alpha - wrote it without")
    if a and codec == "vp9" and d != "8":
        notes.append("VP9 keeps alpha at 8 bits only - wrote 8-bit with alpha")
        d = "8"
    deep = int(d) > 8
    opts = {}
    q = quality if quality is not None else QUALITY_DEFAULT
    if codec.startswith("prores"):
        prof = _PRORES_PROFILE.get(codec)
        if prof is None:                           # plain "prores": the rule's way, by quality
            prof = 3 if q >= 85 else (2 if q >= 65 else 1)
        opts["profile"] = str(prof)
        opts["vendor"] = "apl0"
        pix = ("yuva444p10le" if a else "yuv444p10le") if prof >= 4 else "yuv422p10le"
    elif codec == "dnxhr":
        opts["profile"] = "dnxhr_hqx" if deep else "dnxhr_hq"
        pix = "yuv422p10le" if deep else "yuv422p"
    elif codec == "png":
        pix = ("rgba64be" if a else "rgb48be") if deep else ("rgba" if a else "rgb24")
    else:
        crf = _crf(codec, q)
        if codec == "vp9":
            opts.update({"crf": str(crf), "b": "0"})
            pix = "yuva420p" if a else ("yuv420p10le" if deep else "yuv420p")
        elif codec == "av1":
            opts["crf"] = str(crf)
            pix = "yuv420p10le" if deep else "yuv420p"
        else:
            opts["crf"] = str(crf)
            if codec == "h265":
                opts["x265-params"] = "log-level=error"
                opts["tag"] = "hvc1"                # what a Mac's players want in mp4 / mov
                pix = {"10": "yuv420p10le", "12": "yuv420p12le"}.get(d, "yuv420p")
            else:
                pix = "yuv420p10le" if deep else "yuv420p"
    in_fmt = ("rgba64le" if a else "rgb48le") if deep else ("rgba" if a else "rgb24")
    enc = next((e for e in _ENCODERS[codec] if not available or _encoder_ok(e)), _ENCODERS[codec][0])
    return {"codec": codec, "encoder": enc, "pix_fmt": pix, "in_fmt": in_fmt, "options": opts,
            "depth": d, "alpha": a, "notes": notes}


def _encoder_ok(name):
    try:
        import av
    except Exception:
        return False
    return _has_encoder(av, name)


def wants_own_video(options, ext):
    """True when the node's film choices differ from what saving always did (then PyAV writes it)."""
    if ext not in VIDEO_EXTS:
        return False
    o = options or {}
    codec = str(o.get("codec") or AUTO)
    depth = str(o.get("bit_depth") or AUTO)
    if codec not in (AUTO, NODE_CODECS[ext][0]) and codec in NODE_CODECS[ext]:
        return True
    if depth not in (AUTO, "8") and depth in BIT_DEPTHS.get(ext, ()):
        return True
    return False


def _write_video_av(frames, path, fps, ext, plan, audio=None):
    """Encode [B,H,W,C] float frames with PyAV by *plan* (:func:`video_plan`); *audio* = ComfyUI's AUDIO
    ({waveform [1,C,N], sample_rate}) or None. Written beside *path* and moved over at the end."""
    import av
    from fractions import Fraction
    rate = Fraction(float(fps) if fps and fps > 0 else 24.0).limit_denominator(1001)
    tmp = path + ".part." + ext
    n, h, w = frames.shape[0], frames.shape[1], frames.shape[2]
    even = plan["pix_fmt"].startswith(("yuv420", "yuva420", "yuv422"))
    W, H = (w + w % 2, h + h % 2) if even else (w, h)
    out = av.open(tmp, "w", format="mov" if ext == "mov" else ("webm" if ext == "webm" else "mp4"))
    try:
        opts = dict(plan["options"])
        tag = opts.pop("tag", None)
        vs = out.add_stream(plan["encoder"], rate=rate, options=opts)
        vs.width, vs.height, vs.pix_fmt = W, H, plan["pix_fmt"]
        if tag:
            # On the codec context: set on the stream, PyAV 14..19 writes past its buffer.
            try:
                vs.codec_context.codec_tag = tag
            except Exception:
                pass
        if plan["alpha"] and plan["codec"] == "vp9":
            vs.metadata["alpha_mode"] = "1"
        astream = None
        if audio is not None:
            astream, samples, sr = _audio_stream(out, audio, ext)
        nch = 4 if plan["alpha"] else 3
        deep = plan["in_fmt"] in ("rgb48le", "rgba64le")
        for i in range(n):
            f = frames[i]
            if f.shape[-1] < nch:                  # alpha asked for, the picture has none: opaque
                f = np.concatenate([f[..., :3], np.ones(f.shape[:2] + (1,), np.float32)], -1)
            f = np.clip(f[..., :nch], 0, 1)
            arr = (f * 65535 + 0.5).astype(np.uint16) if deep else (f * 255 + 0.5).astype(np.uint8)
            if (W, H) != (w, h):
                arr = np.pad(arr, ((0, H - h), (0, W - w), (0, 0)), mode="edge")
            vf = av.VideoFrame.from_ndarray(np.ascontiguousarray(arr), format=plan["in_fmt"])
            vf = vf.reformat(format=plan["pix_fmt"])
            vf.pts = i
            for p in vs.encode(vf):
                out.mux(p)
        for p in vs.encode(None):
            out.mux(p)
        if astream is not None:
            _audio_write(av, out, astream, samples, sr)
        out.close()
        os.replace(tmp, path)
    except Exception:
        try:
            out.close()
        except Exception:
            pass
        raise
    finally:
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except OSError:
                pass


def _audio_samples(audio):
    """(float32 [C, N], sample rate) of ComfyUI's AUDIO, or None."""
    try:
        wave = audio["waveform"]
        sr = int(audio["sample_rate"])
        arr = wave.detach().cpu().float().numpy() if hasattr(wave, "detach") else np.asarray(wave, np.float32)
        if arr.ndim == 3:
            arr = arr[0]
        if arr.ndim == 1:
            arr = arr[None]
        return np.ascontiguousarray(np.clip(arr[:2], -1, 1), np.float32), sr
    except Exception:
        return None


def _audio_stream(out, audio, ext):
    got = _audio_samples(audio)
    if got is None:
        return None, None, None
    samples, sr = got
    codec = {"mov": "pcm_s16le", "webm": "libopus", "mp4": "aac"}[ext]
    if codec == "libopus":
        sr_out = 48000
    else:
        sr_out = sr
    st = out.add_stream(codec, rate=sr_out)
    st.layout = "stereo" if samples.shape[0] > 1 else "mono"
    return st, samples, sr


def _audio_write(av, out, st, samples, sr):
    layout = "stereo" if samples.shape[0] > 1 else "mono"
    frame = av.AudioFrame.from_ndarray(samples.reshape(1, -1) if samples.shape[0] == 1 else samples,
                                       format="fltp", layout=layout)
    frame.sample_rate = sr
    resampler = av.AudioResampler(format=st.format.name, layout=layout, rate=st.rate)
    for rf in resampler.resample(frame):
        for p in st.encode(rf):
            out.mux(p)
    for rf in resampler.resample(None):
        for p in st.encode(rf):
            out.mux(p)
    for p in st.encode(None):
        out.mux(p)


# ── alpha and layered files ──────────────────────────────────────────────────

def alpha_mode(options, ext):
    """The alpha choice for *ext*: one of ALPHA_MENU ("auto" when the format has none or nothing was picked)."""
    v = str((options or {}).get("alpha") or ALPHA_AUTO)
    return v if v in ALPHA_FORMATS.get(ext, ()) else ALPHA_AUTO


def _mask_frames(mask, n, h, w):
    """ComfyUI's MASK as float [n, h, w] (the last one held, resized when the size differs), or None."""
    if mask is None:
        return None
    t = mask
    if torch is not None and isinstance(t, torch.Tensor):
        t = t.detach().cpu().float().numpy()
    m = np.asarray(t, np.float32)
    if m.ndim == 2:
        m = m[None]
    if m.ndim == 4:
        m = m[..., 0]
    if m.shape[1:] != (h, w):
        from PIL import Image
        m = np.stack([np.asarray(Image.fromarray(x).resize((w, h), Image.BILINEAR), np.float32) for x in m])
    if m.shape[0] < n:
        m = np.concatenate([m, np.repeat(m[-1:], n - m.shape[0], 0)])
    return np.clip(m[:n], 0, 1)


def apply_alpha(frames, mode, mask, ext):
    """*frames* [B,H,W,C] with the alpha *mode* asks for: four channels, three, or as they came."""
    n, h, w = frames.shape[:3]
    m = _mask_frames(mask, n, h, w)
    if mode == ALPHA_NONE:
        return frames[..., :3]
    if mode == ALPHA_AUTO:
        if frames.shape[-1] == 4 or m is None:
            return frames
        mode = ALPHA_MASK
    if m is None:
        print("[ImageViewerSend] alpha from a mask was asked for, but no mask is wired in - "
              "kept the picture's own alpha")
        return frames
    a = (1.0 - m) if mode == ALPHA_MASK_INV else m
    rgb = np.array(frames[..., :3], np.float32)
    if ext == "exr":
        rgb = rgb * a[..., None]               # an EXR's colour is premultiplied by its alpha
    return np.concatenate([rgb, a[..., None]], -1)


def write_layered(frames, path, ext, names=None):
    """A batch as ONE layered .psd / .ora: the first picture the bottom layer. Returns the notes."""
    from . import paint_io as P
    n, h, w = frames.shape[:3]
    doc = P.PaintDoc(w, h, os.path.splitext(os.path.basename(path))[0])
    for i in range(n):
        f = frames[i]
        if f.shape[-1] == 3:
            f = np.concatenate([f, np.ones(f.shape[:2] + (1,), np.float32)], -1)
        px = (np.clip(f, 0, 1) * 255 + 0.5).astype(np.uint8)
        name = (names[i] if names and i < len(names) else None) or ("Background" if i == 0 and n > 1 else f"Layer {i}")
        doc.add_pixel_layer(px, name)
    if ext == "psd":
        return P.write_psd(path, doc) or []
    P.write_ora(path, doc)
    return []


def _temp_png_path(tag, kind):
    tmp = folder_paths.get_temp_directory()
    os.makedirs(tmp, exist_ok=True)
    safe = "".join(c for c in (tag or kind) if c.isalnum() or c in "-_") or kind
    return os.path.join(tmp, f"ImageViewer_{kind}_{safe}_{random.randint(1, 1_000_000)}.png")


def _thumb_from_frame(frame01, tag):
    """Write a browser-displayable PNG thumbnail from a single [H,W,C] float frame.
    Videos need this because an <img> (history strip) can't render the video file."""
    try:
        from PIL import Image
        u8 = np.clip(frame01[:, :, :3] * 255.0, 0, 255).astype(np.uint8)
        path = _temp_png_path(tag, "thumb")
        Image.fromarray(u8, "RGB").save(path, compress_level=4)
        return path
    except Exception as e:
        print(f"[ImageViewerSend] thumbnail write failed: {e}")
        return None


def _write_workflow_png(frame01, png_path, prompt, extra_pnginfo):
    """Write a PNG of a single [H,W,C] float frame with ComfyUI's workflow/prompt
    embedded in PNG text chunks (the same metadata SaveImage writes), so the file
    can be dragged back into ComfyUI to restore the graph. Returns the path.

    Still written when there is no metadata to carry: it doubles as the video's
    history thumbnail, which an <img> needs and the container cannot provide."""
    from PIL import Image
    u8 = np.clip(frame01[:, :, :3] * 255.0, 0, 255).astype(np.uint8)
    Image.fromarray(u8, "RGB").save(png_path, pnginfo=_pnginfo(prompt, extra_pnginfo),
                                    compress_level=4)
    return png_path


def _have_imageio():
    try:
        import imageio  # noqa: F401
        import imageio_ffmpeg
        imageio_ffmpeg.get_ffmpeg_exe()
        return True
    except Exception:
        return False


def _first_frame_u8(video_path):
    """The first frame of a film as [H,W,3] uint8 RGB: imageio when it is there, else PyAV."""
    if _have_imageio():
        import imageio
        reader = imageio.get_reader(video_path)
        try:
            return np.asarray(reader.get_data(0))[:, :, :3]
        finally:
            reader.close()
    import av
    with av.open(video_path) as c:
        for frame in c.decode(video=0):
            return frame.to_ndarray(format="rgb24")
    raise ValueError("no picture in the film")


def _first_frame_from_video(video_path):
    """Decode the first frame of a video file as a [H,W,C] float array in [0,1]."""
    try:
        return np.asarray(_first_frame_u8(video_path), dtype=np.float32) / 255.0
    except Exception as e:
        print(f"[ImageViewerSend] first-frame decode failed: {e}")
        return None


def _thumb_from_video_file(video_path, tag):
    """Decode just the first frame of a written video file into a PNG thumbnail."""
    try:
        frame = _first_frame_u8(video_path)      # [H,W,3] uint8 RGB
        from PIL import Image
        path = _temp_png_path(tag, "thumb")
        Image.fromarray(np.asarray(frame)[:, :, :3]).save(path, compress_level=4)
        return path
    except Exception as e:
        print(f"[ImageViewerSend] video thumbnail failed: {e}")
        return None


# ── versions ─────────────────────────────────────────────────────────────────
# A sequence is named by its frame numbers, not by a counter, so two runs with
# one prefix write the same names and the second would overwrite the first. What
# keeps them apart is the version in the prefix: `_v003` in the file name, a
# `v003` folder, or both (shot/v003/shot_v003_beauty). It is used as given when
# nothing would be overwritten, and counted up only when the files this run is
# about to write are already there. A prefix without a version is given `_v001`.

_VERSION_IN_NAME = re.compile(r"_v(\d+)", re.I)
_VERSION_FOLDER = re.compile(r"v(\d+)$", re.I)


def _expand_tokens(prefix, w, h):
    """%width% / %year% … as folder_paths.get_save_image_path replaces them.
    Done here because the version has to be settled on the final names, and
    asking get_save_image_path for them creates the folder being looked for."""
    if "%" not in prefix:
        return prefix
    now = time.localtime()
    for token, value in (("width", w), ("height", h), ("year", now.tm_year),
                         ("month", f"{now.tm_mon:02}"), ("day", f"{now.tm_mday:02}"),
                         ("hour", f"{now.tm_hour:02}"), ("minute", f"{now.tm_min:02}"),
                         ("second", f"{now.tm_sec:02}")):
        prefix = prefix.replace(f"%{token}%", str(value))
    return prefix


def _version_span(part):
    """Where the version sits in one path part: (start of digits, end of digits),
    or None. The last `_v###` in it, or the whole part when it is just `v###`."""
    found = list(_VERSION_IN_NAME.finditer(part))
    if found:
        return found[-1].start(1), found[-1].end(1)
    whole = _VERSION_FOLDER.fullmatch(part)
    return (whole.start(1), whole.end(1)) if whole else None


def _sequence_exists(out_dir, parts):
    """True when a sequence of this prefix is already on disk: any file named
    `<last part>.<anything>` in its folder."""
    head = parts[-1] + "."
    try:
        return any(e.name.startswith(head) for e in os.scandir(os.path.join(out_dir, *parts[:-1])))
    except OSError:
        return False                       # no such folder yet: nothing to overwrite


def versioned_prefix(filename_prefix, out_dir, w=0, h=0):
    """*filename_prefix* with a version this run will not overwrite.

    The version in the prefix is used as it is. Only when the files about to be
    written already exist is it raised - by one, and again until the names are
    free - in every place the prefix carries it, so `shot/v003/shot_v003` moves
    to `shot/v004/shot_v004` together. Its digit count is kept. A prefix with no
    version gets `_v001` and the same rule. Returns (prefix, version)."""
    prefix = _expand_tokens((filename_prefix or "ImageViewer").strip().strip('"') or "ImageViewer", w, h)
    parts = [p for p in re.split(r"[\\/]+", prefix) if p]
    if not parts:
        parts = ["ImageViewer"]
    if not any(_version_span(p) for p in parts):
        parts[-1] += "_v001"
    spans = [_version_span(p) for p in parts]
    first = next(i for i, s in enumerate(spans) if s)
    digits = spans[first][1] - spans[first][0]
    version = int(parts[first][spans[first][0]:spans[first][1]])

    def with_version(n):
        return [part if span is None else f"{part[:span[0]]}{n:0{digits}d}{part[span[1]:]}"
                for part, span in zip(parts, spans)]

    candidate = with_version(version)
    while _sequence_exists(out_dir, candidate) and version < 10 ** 6:
        version += 1
        candidate = with_version(version)
    return "/".join(candidate), version


def _prepare_output(filename_prefix, w, h):
    """Resolve (full_folder, filename, counter, subfolder) for `filename_prefix`
    under ComfyUI's output dir, pre-creating any subfolder in the prefix so
    get_save_image_path's counter scan and the subsequent writes both succeed."""
    out_dir = folder_paths.get_output_directory()
    prefix = (filename_prefix or "ImageViewer").strip().strip('"') or "ImageViewer"
    sub = os.path.dirname(prefix)
    if sub:
        try:
            os.makedirs(os.path.join(out_dir, sub), exist_ok=True)
        except Exception:
            pass
    full_folder, filename, counter, subfolder, _ = folder_paths.get_save_image_path(
        prefix, out_dir, w, h)
    try:
        os.makedirs(full_folder, exist_ok=True)
    except Exception:
        pass
    return full_folder, filename, counter, subfolder


# ── ComfyUI VIDEO objects ────────────────────────────────────────────────────

def _pad_even_torch(images):
    """Edge-replicate an IMAGE batch [B,H,W,C] up to even width/height.

    Mirrors _pad_even, which does the same for the numpy frames the imageio
    writer sees — the two encoders have the same constraint."""
    if images.shape[2] % 2:
        images = torch.cat([images, images[:, :, -1:, :]], dim=2)
    if images.shape[1] % 2:
        images = torch.cat([images, images[:, -1:, :, :]], dim=1)
    return images


def _save_video_even(video_obj, path):
    """Write a VIDEO to `path`, working around encoders that reject odd frame sizes.

    h264 with yuv420p needs an even width and height, and ComfyUI's
    VideoFromComponents.save_to takes the stream size straight off the image
    tensor without adjusting it — so a clip like 1593x1024 fails outright with
    `avcodec_open2("libx264")` / "width not divisible by 2". A video carrying
    audio hits this because that is what makes it a VIDEO object rather than a
    plain IMAGE batch, which would never reach an encoder here at all.

    The object's own writer is tried first: it is the only path that carries the
    audio through untouched, and for a clip loaded from a file it can stream-copy
    rather than re-encode. Only when that fails do we rebuild the clip around
    padded frames — keeping audio and frame rate — so nothing is re-encoded that
    did not have to be."""
    try:
        video_obj.save_to(path)
        return
    except Exception:
        comps = None
        try:
            comps = video_obj.get_components()
        except Exception:
            comps = None
        images = getattr(comps, "images", None) if comps is not None else None
        if images is None:
            raise
        h, w = int(images.shape[1]), int(images.shape[2])
        if h % 2 == 0 and w % 2 == 0:
            raise      # even already — this failed for some other reason

        from comfy_api.latest import InputImpl, Types
        padded = _pad_even_torch(images)
        kwargs = {}
        try:
            kwargs["bit_depth"] = video_obj.get_bit_depth()
        except Exception:
            pass
        rebuilt = InputImpl.VideoFromComponents(
            Types.VideoComponents(images=padded, audio=getattr(comps, "audio", None),
                                  frame_rate=comps.frame_rate),
            **kwargs)
        rebuilt.save_to(path)
        note = " (audio preserved)" if getattr(comps, "audio", None) is not None else ""
        print(f"[ImageViewerSend] {w}x{h} is not encodable by h264; padded to "
              f"{int(padded.shape[2])}x{int(padded.shape[1])}{note}")


def is_video_input(obj):
    """True for a ComfyUI native VIDEO object (comfy_api VideoInput), duck-typed
    so it works across comfy_api versions without importing it."""
    return (obj is not None
            and hasattr(obj, "get_components")
            and hasattr(obj, "save_to")
            and hasattr(obj, "get_frame_rate"))


def video_rate(video_obj, fps=None):
    """The frame rate a VIDEO input is written at: its own (Sebastian 2026-12-11: every film format
    takes the video's rate, the node's fps is for pictures only). The rate the object reports, else
    the one its components carry; the node's *fps* only when the video says nothing, else 24."""
    for get in (lambda: video_obj.get_frame_rate(),
                lambda: video_obj.get_components().frame_rate):
        try:
            r = float(get())
            if r > 0:
                return r
        except Exception:
            pass
    try:
        return float(fps) if fps and float(fps) > 0 else 24.0
    except Exception:
        return 24.0


def write_video_input(video_obj, save_to_output, filename_prefix, file_format, fps,
                      prompt=None, extra_pnginfo=None, options=None,
                      sequence=False, first_frame=1001, padding=4, mask=None):
    """Handle a ComfyUI VIDEO input: always produce a viewer-playable file, and
    persist it to ./output when the toggle is on. Returns (saved_paths,
    viewer_frames). mp4 targets use the video's own encoder (keeps audio); other
    formats extract the frames and reuse write_output. Persisted videos also get
    a same-named companion PNG carrying the ComfyUI workflow."""
    if folder_paths is None:
        raise RuntimeError("folder_paths unavailable (not running inside ComfyUI)")

    rate = video_rate(video_obj, fps)
    ext = (file_format or "mp4").lower().lstrip(".")

    # Native mp4 path (preserves audio): used when just previewing (toggle off)
    # or when the requested output format is mp4.
    # A codec, a bit depth or an alpha of the node's own is written frame by frame (with the sound) below.
    plain_mp4 = ext == "mp4" and not wants_own_video(options, ext) and mask is None \
        and alpha_mode(options, ext) == ALPHA_AUTO
    if (not save_to_output) or plain_mp4:
        if save_to_output:
            try:
                w, h = video_obj.get_dimensions()
            except Exception:
                w = h = 0
            full_folder, filename, counter, subfolder = _prepare_output(filename_prefix, w, h)
            file = f"{filename}_{counter:05}_.mp4"
            path = os.path.join(full_folder, file)
        else:
            tmp = folder_paths.get_temp_directory()
            os.makedirs(tmp, exist_ok=True)
            file = f"ImageViewer_vid_{random.randint(1, 1_000_000_000)}.mp4"
            path = os.path.join(tmp, file)
            subfolder = ""
        _save_video_even(video_obj, path)
        try:
            frames = int(video_obj.get_frame_count())
        except Exception:
            frames = 0

        saved = [path] if save_to_output else []
        thumb = None
        if save_to_output:
            # Companion PNG (same name) with the ComfyUI workflow, reused as the
            # history thumbnail. Falls back to a temp thumbnail on failure.
            first = _first_frame_from_video(path)
            if first is not None:
                try:
                    png_path = os.path.join(full_folder, f"{filename}_{counter:05}_.png")
                    _write_workflow_png(first, png_path, prompt, extra_pnginfo)
                    saved.append(png_path)
                    thumb = png_path
                except Exception as e:
                    print(f"[ImageViewerSend] workflow PNG failed: {e}")
        if thumb is None:
            thumb = _thumb_from_video_file(path, filename if save_to_output else "vid")

        vframe = {
            "path": path, "type": "output" if save_to_output else "temp",
            "kind": "video", "fps": rate, "frames": frames,
            "filename": file, "subfolder": subfolder, "thumb": thumb,
        }
        print(f"[ImageViewerSend] {'saved' if save_to_output else 'buffered'} "
              f"video {path} ({frames} frames @ {rate} fps)")
        return saved, [vframe]

    # Another format, or the node's own film choices: extract the frames and
    # route them through the image / film writer.
    comps = video_obj.get_components()
    images = comps.images
    # The sequence settings apply here as they do to plain frames: a clip saved
    # in a still format is an image sequence either way. A film keeps its sound
    # when PyAV writes it (the node's own codecs).
    audio = getattr(comps, "audio", None) if is_video(ext) else None
    return write_output(images, filename_prefix, ext, rate, prompt, extra_pnginfo,
                        sequence=sequence, first_frame=first_frame, padding=padding,
                        options=options, mask=mask, audio=audio)


# ── public entry point ───────────────────────────────────────────────────────

def write_output(tensor, filename_prefix, file_format, fps,
                 prompt=None, extra_pnginfo=None,
                 sequence=False, first_frame=1001, padding=4, options=None,
                 mask=None, audio=None):
    """Persist `tensor` to the ComfyUI output directory in `file_format`.

    Returns (saved_paths, viewer_frames): `saved_paths` are the files written to
    ./output; `viewer_frames` are frame dicts for the viewer to display — the
    saved files themselves (the viewer's file route converts the formats a
    browser can't render — exr / tiff / dpx / ... — as their frames are shown).

    Saved PNGs carry the ComfyUI workflow in their text chunks, the way SaveImage
    writes it, so they can be dragged back in to rebuild the graph. Video outputs
    get the same thing in a same-named companion PNG, since no video container
    here can hold it.

    `sequence` switches still images from ComfyUI's `prefix_00001_.ext` to the
    frame-numbered `prefix.1001.ext` the rest of a VFX pipeline expects:
    numbering starts at `first_frame`, and `padding` sets the digit count.
    Those names are the same on every run, so a run that would overwrite an
    earlier one is written under the next version instead (see versioned_prefix):
    `prefix_v002.1001.ext`.

    `options` are the per-format settings — bit_depth, compression, quality,
    compress_level, codec, alpha; one that the format has no use for is ignored.

    `mask` (ComfyUI's MASK) is the alpha where `options["alpha"]` asks for it,
    or on "auto" when the picture has no alpha of its own. `audio` (ComfyUI's
    AUDIO) goes into a film written by PyAV (a VIDEO input's sound).

    A .psd / .ora holds the whole batch as layers, the first picture at the
    bottom: one file per run, shown by a picture of how it looks and opened in
    Paint from the History."""
    if tensor is None:
        return [], []
    if folder_paths is None:
        raise RuntimeError("folder_paths unavailable (not running inside ComfyUI)")

    ext = (file_format or "png").lower().lstrip(".")
    frames = _to_frames(tensor)
    n, h, w = frames.shape[0], frames.shape[1], frames.shape[2]

    if sequence and not is_video(ext):
        filename_prefix, _version = versioned_prefix(
            filename_prefix, folder_paths.get_output_directory(), w, h)
    full_folder, filename, counter, subfolder = _prepare_output(filename_prefix, w, h)

    saved, viewer_frames = [], []

    if ext in LAYERED_EXTS:
        frames = apply_alpha(frames, alpha_mode(options, ext), mask, ext)
        file = f"{filename}_{counter:05}_.{ext}"
        path = os.path.join(full_folder, file)
        for note in write_layered(frames, path, ext):
            print(f"[ImageViewerSend] {note}")
        saved.append(path)
        frame = {"path": path, "type": "output"}
        try:
            from . import paint_io
            prev = paint_io.preview_png(path, folder_paths.get_temp_directory())
            frame = {"path": prev, "type": "temp", "name": file, "paint": path, "external": True}
        except Exception as e:
            print(f"[ImageViewerSend] no picture of {file}: {e}")
        print(f"[ImageViewerSend] wrote {path} ({n} layer{'s' if n != 1 else ''})")
        return saved, [frame]

    if is_video(ext):
        file = f"{filename}_{counter:05}_.{ext}"
        path = os.path.join(full_folder, file)
        quality = _int_option(options, "quality", QUALITY_FORMATS, ext, 1, 100)
        am = alpha_mode(options, ext)
        vframes = apply_alpha(frames, am, mask, ext) if (am != ALPHA_AUTO or mask is not None) else frames
        want_alpha = vframes.shape[-1] == 4 and am != ALPHA_NONE
        codec = _option(options, "codec", NODE_CODECS, ext)
        own = wants_own_video(options, ext) or audio is not None or (
            want_alpha and (codec or NODE_CODECS[ext][0]) in CODEC_ALPHA)
        plan = None
        if own:
            try:
                plan = video_plan(ext, codec, _option(options, "bit_depth", BIT_DEPTHS, ext),
                                  want_alpha, quality if quality is not None else QUALITY_DEFAULT,
                                  size=(w, h))
            except Exception as e:      # PyAV missing: the old writer, the old way
                print(f"[ImageViewerSend] PyAV cannot write this film ({e}) - writing it the plain way")
        if plan is not None:
            for note in plan["notes"]:
                if am == ALPHA_AUTO and "alpha" in note:
                    continue                # alpha was not asked for, only there
                print(f"\033[93m[ImageViewerSend] {note}\033[0m")
            try:
                _write_video_av(vframes, path, fps, ext, plan, audio=audio)
            except Exception as e:
                if audio is None:
                    raise
                print(f"\033[93m[ImageViewerSend] the sound could not go in ({e}) - wrote the film without it\033[0m")
                _write_video_av(vframes, path, fps, ext, plan)
        elif _have_imageio():
            _write_video(frames, path, fps, ext,
                         quality / 10.0 if quality is not None else 8,
                         codec=_video_codec(options, ext))
        else:
            # No imageio here (ComfyUI does not bring it; Sebastian's Mac 2026-12-10):
            # PyAV, which ComfyUI does bring, writes the same film.
            plan = video_plan(ext, _video_codec(options, ext), None, False,
                              quality if quality is not None else QUALITY_DEFAULT, size=(w, h))
            _write_video_av(frames, path, fps, ext, plan)
        saved.append(path)
        # Companion PNG (same name) carrying the ComfyUI workflow, reused as the
        # history thumbnail — a video container can't hold ComfyUI's metadata.
        thumb = None
        try:
            png_path = os.path.join(full_folder, f"{filename}_{counter:05}_.png")
            _write_workflow_png(frames[0], png_path, prompt, extra_pnginfo)
            saved.append(png_path)
            thumb = png_path
        except Exception as e:
            print(f"[ImageViewerSend] workflow PNG failed: {e}")
            thumb = _thumb_from_frame(frames[0], filename)
        viewer_frames.append({
            "path": path, "type": "output", "kind": "video",
            "fps": float(fps) if fps and fps > 0 else 24.0, "frames": int(n),
            "filename": file, "subfolder": subfolder,
            "thumb": thumb,
        })
        print(f"[ImageViewerSend] wrote {path} (+ workflow PNG, {n} frames @ {viewer_frames[0]['fps']} fps)")
    else:
        if ext in ALPHA_STILLS:
            frames = apply_alpha(frames, alpha_mode(options, ext), mask, ext)
        pad = max(1, min(9, int(padding or 4)))
        start = max(0, int(first_frame or 0))
        for i in range(n):
            file = (f"{filename}.{start + i:0{pad}d}.{ext}" if sequence
                    else f"{filename}_{counter:05}_.{ext}")
            path = os.path.join(full_folder, file)
            _write_image(frames[i], path, ext, prompt, extra_pnginfo, options)
            saved.append(path)
            counter += 1
        print(f"[ImageViewerSend] wrote {n} {ext} file(s) to {full_folder}")
        # The viewer is handed the files themselves. One an <img> cannot show
        # (exr / tiff / dpx / ...) is converted by the file route when its frame
        # is asked for, in the input colourspace picked in the viewer — not
        # copied to PNG here, every frame, before anyone has looked.
        viewer_frames = [{"path": p, "type": "output"} for p in saved]

    return saved, viewer_frames

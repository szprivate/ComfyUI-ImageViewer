import os
import json
import uuid
from PIL import Image
import numpy as np
import torch
import folder_paths
from server import PromptServer

try:
    from comfy.comfy_types.node_typing import IO
except Exception:
    IO = None

try:
    from . import roto_raster
except Exception:
    roto_raster = None

try:
    from . import file_writer
except Exception:
    file_writer = None

try:
    from . import model_writer
except Exception:
    model_writer = None

try:
    from . import previz
except Exception:
    previz = None

try:
    from . import destutter as destutter_mod
except Exception:
    destutter_mod = None

try:
    from . import provenance_write
except Exception:
    provenance_write = None

try:
    from . import save_context
except Exception:
    save_context = None


_ANY = IO.ANY if IO is not None else "IMAGE"

# File formats offered by the "save to ./output" mode. Discovered from the
# installed writers when file_writer imports cleanly, else a safe static list.
_FILE_FORMATS = file_writer.FILE_FORMATS if file_writer is not None else [
    "png", "exr", "tiff", "jpg", "mp4", "mov", "webm"]
_DEFAULT_FORMAT = "png" if "png" in _FILE_FORMATS else _FILE_FORMATS[0]

# Which of those formats are actually encoded as video. Carried on the fps input
# spec below so the JS can hide fps for a still-image format without keeping its
# own copy of this list — it reads it out of /object_info, which ships INPUT_TYPES
# verbatim. See videoFormatsFromDef / imageViewerSyncOutputWidgets.
_VIDEO_FORMATS = file_writer.VIDEO_EXTS if file_writer is not None else ["mp4", "mov", "webm"]

# 3D formats, after the image and video ones: a MESH or 3D-file input is saved
# (converted) as one of these; with an image or video format picked it is saved
# as it came. Carried on the fps spec like the video list, so the JS can hide
# fps and the sequence fields for them.
_MODEL_FORMATS = list(model_writer.MODEL_FORMATS) if model_writer is not None else []
_FILE_FORMATS = list(_FILE_FORMATS) + [f for f in _MODEL_FORMATS if f not in _FILE_FORMATS]


def _dims_from_input(inp):
    """Return (N, H, W) from a ComfyUI IMAGE [B,H,W,C] / MASK [B,H,W] tensor, or
    a native VIDEO object."""
    try:
        if isinstance(inp, torch.Tensor):
            t = inp
            if t.ndim == 4:        # B,H,W,C
                return int(t.shape[0]), int(t.shape[1]), int(t.shape[2])
            if t.ndim == 3:        # B,H,W  (mask)
                return int(t.shape[0]), int(t.shape[1]), int(t.shape[2])
            if t.ndim == 2:        # H,W
                return 1, int(t.shape[0]), int(t.shape[1])
        # ComfyUI VIDEO object: read dims/count without materializing frames.
        if hasattr(inp, "get_dimensions") and hasattr(inp, "get_frame_count"):
            w, h = inp.get_dimensions()
            return int(inp.get_frame_count()), int(h), int(w)
    except Exception:
        pass
    return 1, 512, 512


def _points_prompt(json_str, label):
    """Build a SAM3_POINTS_PROMPT dict from a normalized [{x,y},...] JSON string."""
    pts, labels = [], []
    try:
        arr = json.loads(json_str) if json_str and json_str.strip() else []
    except Exception:
        arr = []
    if isinstance(arr, list):
        for p in arr:
            try:
                x = float(p["x"])
                y = float(p["y"])
            except Exception:
                continue
            pts.append([x, y])
            labels.append(label)
    return {"points": pts, "labels": labels}


def _boxes_prompt(json_str, positive):
    """Build a SAM3_BOXES_PROMPT dict from a normalized [{x1,y1,x2,y2},...] string.

    Boxes arrive already normalized to [0,1] (top-left / bottom-right). SAM3
    expects center format [cx, cy, w, h] plus a per-box boolean label
    (True = positive, False = negative), matching ComfyUI-SAM3's
    SAM3BBoxCollector output.
    """
    boxes, labels = [], []
    try:
        arr = json.loads(json_str) if json_str and json_str.strip() else []
    except Exception:
        arr = []
    if isinstance(arr, list):
        for b in arr:
            try:
                x1 = float(b["x1"]); y1 = float(b["y1"])
                x2 = float(b["x2"]); y2 = float(b["y2"])
            except Exception:
                continue
            lo_x, hi_x = min(x1, x2), max(x1, x2)
            lo_y, hi_y = min(y1, y2), max(y1, y2)
            w = hi_x - lo_x
            h = hi_y - lo_y
            if w <= 0 or h <= 0:
                continue
            boxes.append([(lo_x + hi_x) / 2.0, (lo_y + hi_y) / 2.0, w, h])
            labels.append(bool(positive))
    return {"boxes": boxes, "labels": labels}


def _roto_mask(roto_data, N, H, W):
    """Rasterize a roto_data JSON string to a MASK batch [N,H,W].

    An empty / unparseable store, or a missing rasterizer, yields a black matte
    of the right shape rather than an error — an unused Roto node should be
    harmless to leave wired up."""
    roto_obj = None
    if roto_data and roto_data.strip():
        try:
            roto_obj = json.loads(roto_data)
        except Exception:
            roto_obj = None

    if roto_obj and roto_raster is not None:
        try:
            mask_np = roto_raster.rasterize(roto_obj, W, H, N)
        except Exception:
            mask_np = np.zeros((N, H, W), dtype=np.float32)
    else:
        mask_np = np.zeros((N, H, W), dtype=np.float32)
    return torch.from_numpy(np.ascontiguousarray(mask_np)).float()


# Temp previews are written once and read back by the viewer a few times, so
# they trade file size for speed: level 1 encodes 1080p frames several times
# faster than level 4 for files ~15% larger (the byte budget below still holds).
_PREVIEW_PNG_LEVEL = 1

# How much preview data one node/tab may keep in the temp dir before its older
# runs are deleted. Budgeting in megabytes rather than in frames tracks the
# resource actually being consumed and scales itself with resolution: 4 GB is
# roughly twenty 1080p stills or four 300-frame 1080p sequences, and a 4K
# sequence is bounded by the same number without anyone re-tuning it.
_TEMP_BUDGET_MB = max(1, int(os.environ.get("IMAGE_VIEWER_TEMP_BUDGET_MB", "4096")))

# ...and never more runs than the viewer's history strip can show anyway
# (HISTORY_LIMIT in imageViewer_mixinHistory.js). Without this a single-image
# workflow would keep thousands of tiny runs to fill the byte budget when only
# the newest 20 are reachable. Whichever limit binds first wins.
_TEMP_MAX_RUNS = max(1, int(os.environ.get("IMAGE_VIEWER_TEMP_MAX_RUNS", "20")))

# Hex characters in a run token. Fixed width so a token can be told apart from a
# tab label that happens to end in "_r".
_RUN_TAG_LEN = 8


def _sanitize(value, fallback):
    """Reduce a tab label / node id to characters that survive a filename and
    can't be confused with the separators the run-token scheme relies on."""
    out = "".join(c for c in str(value if value is not None else "")
                  if c.isalnum() or c in "-_")
    return out or fallback


def _run_group_prefix(unique_id, label):
    """Filename prefix shared by every frame this node has ever written for this
    tab. Everything after it is `<token>_<index>`, which is what makes a single
    execution identifiable — and therefore collectable — as a unit."""
    return f"ImageViewer_S_{_sanitize(unique_id, 'anon')}_{_sanitize(label, 'send')}_r"


def _run_tag_of(name, prefix):
    """The run token in `name`, or None when it doesn't belong to this group."""
    if not name.startswith(prefix):
        return None
    tag = name[len(prefix):len(prefix) + _RUN_TAG_LEN]
    if len(tag) != _RUN_TAG_LEN or not all(c in "0123456789abcdef" for c in tag):
        return None
    # Guard against a longer token being truncated into a false match.
    rest = name[len(prefix) + _RUN_TAG_LEN:]
    return tag if rest.startswith("_") else None


def _gc_temp_runs(out_dir, prefix, keep_tag, budget_mb=None, max_runs=None):
    """Delete this group's oldest runs once the newer ones exceed the budget.

    Runs are ordered newest-first by their most recent file. The run just written
    is always kept, whatever the budget, so a sequence too large for the budget
    still previews — it simply keeps no history behind it.

    Limits are resolved per call rather than bound as defaults, so the module
    attributes stay the single source of truth (and stay patchable in tests)."""
    budget = (_TEMP_BUDGET_MB if budget_mb is None else budget_mb) * 1024 * 1024
    run_cap = _TEMP_MAX_RUNS if max_runs is None else max_runs
    try:
        names = [n for n in os.listdir(out_dir) if n.startswith(prefix)]
    except Exception:
        return 0

    runs = {}
    for name in names:
        tag = _run_tag_of(name, prefix)
        if tag is None:
            continue
        try:
            st = os.stat(os.path.join(out_dir, name))
            mtime, size = st.st_mtime, st.st_size
        except Exception:
            mtime, size = 0.0, 0
        runs.setdefault(tag, []).append((name, mtime, size))

    if len(runs) <= 1:
        return 0

    newest_first = sorted(runs, key=lambda t: max(m for _, m, _s in runs[t]),
                          reverse=True)
    kept_bytes = 0
    kept_runs = 0
    removed = 0
    for tag in newest_first:
        files = runs[tag]
        run_bytes = sum(s for _n, _m, s in files)
        # Keep the current run unconditionally, and never collect everything —
        # the newest run always survives even when it alone blows the budget.
        within = kept_bytes + run_bytes <= budget and kept_runs < run_cap
        if tag == keep_tag or kept_runs == 0 or within:
            kept_bytes += run_bytes
            kept_runs += 1
            continue
        for name, _m, _s in files:
            try:
                os.remove(os.path.join(out_dir, name))
                removed += 1
            except Exception:
                continue
    return removed


def _temp_frames(inp, label, unique_id, out_dir, temp_type):
    """Write every frame of `inp` to a temp PNG and return viewer frame dicts.

    Colour images and single-channel masks are told apart by looking for an axis
    of 3 or 4, so a MASK batch previews as greyscale instead of failing.

    Every frame of one execution shares a run token. That is what stops a re-run
    from colliding with the frames still referenced by history — the old scheme
    drew a fresh `random.randint(1, 1000)` per frame, so at 300 frames and a full
    history roughly 57 frames were silently overwritten by a later render — and
    it is what lets `_gc_temp_runs` collect a whole execution at once."""
    if inp is None:
        return []
    batch_results = []
    prefix = _run_group_prefix(unique_id, label)
    run_tag = uuid.uuid4().hex[:_RUN_TAG_LEN]

    def write(i, tensor):
        arr = tensor.cpu().numpy()
        # Detect if this array contains 3 or 4 color channels on any axis
        chan_axis = None
        for ax, s in enumerate(arr.shape):
            if s in (3, 4):
                chan_axis = ax
                break
        try:
            if chan_axis is not None and arr.ndim >= 2:
                # Move channel axis to last to get H,W,C
                img_arr = np.moveaxis(arr, chan_axis, -1) if chan_axis != arr.ndim - 1 else arr
                # If there's a leading batch dimension, squeeze it
                if img_arr.ndim == 4 and img_arr.shape[0] == 1:
                    img_arr = img_arr[0]
                img = Image.fromarray(np.clip(255.0 * img_arr, 0, 255).astype(np.uint8))
                # Convert RGBA → RGB so PNG saves in full colour
                if img.mode == 'RGBA':
                    img = img.convert('RGB')
                filename = f"{prefix}{run_tag}_{i:04d}.png"
                img.save(os.path.join(out_dir, filename), compress_level=_PREVIEW_PNG_LEVEL)
                return {"filename": filename, "subfolder": "", "type": temp_type,
                        "path": os.path.abspath(os.path.join(out_dir, filename))}
            mask_arr = arr
            if mask_arr.ndim == 3 and mask_arr.shape[0] == 1:
                mask_arr = mask_arr[0]
            if mask_arr.ndim == 3 and mask_arr.shape[-1] == 1:
                mask_arr = mask_arr[..., 0]
            mask_img = Image.fromarray(np.clip(255.0 * mask_arr, 0, 255).astype(np.uint8)).convert('L')
            mask_filename = f"{prefix}{run_tag}_{i:04d}_mask.png"
            mask_img.save(os.path.join(out_dir, mask_filename), compress_level=_PREVIEW_PNG_LEVEL)
            return {"filename": mask_filename, "subfolder": "", "type": "mask",
                    "path": os.path.abspath(os.path.join(out_dir, mask_filename))}
        except Exception:
            return None

    try:
        # Encoding a PNG runs in C with the GIL released, so frames are written
        # on a thread pool; map() keeps them in order.
        frames = list(inp)
        workers = max(1, min(8, len(frames), os.cpu_count() or 4))
        if workers > 1:
            from concurrent.futures import ThreadPoolExecutor
            with ThreadPoolExecutor(max_workers=workers) as pool:
                written = list(pool.map(lambda job: write(*job), enumerate(frames)))
        else:
            written = [write(i, t) for i, t in enumerate(frames)]
        batch_results = [w for w in written if w]
    except Exception:
        return []

    # Collect older runs only after this one is safely on disk, so a failure
    # above never costs the frames the viewer is currently showing.
    _gc_temp_runs(out_dir, prefix, run_tag)
    return batch_results


def _model_frames(inp, label, unique_id, out_dir):
    """Preview a MESH / File3D in the temp dir, under the same run-token scheme
    as _temp_frames so older runs are collected the same way."""
    prefix = _run_group_prefix(unique_id, label)
    run_tag = uuid.uuid4().hex[:_RUN_TAG_LEN]
    frames = model_writer.preview_model_input(inp, out_dir, prefix, run_tag)
    _gc_temp_runs(out_dir, prefix, run_tag)
    return frames


def _push_tab(inp, tab_name, unique_id, node_label, group=""):
    """Show `inp` in its own viewer tab, as a preview only.

    This is the tool nodes' whole viewer story: they never persist anything, so
    a native VIDEO is decoded to a playable temp file and everything else lands
    as temp PNGs. Saving frames to ./output stays ImageViewerSend's job."""
    out_dir = folder_paths.get_temp_directory()
    group = " ".join(str(group or tab_name or "").split())
    label = group.replace(" ", "_") if group else "send"

    frames = None
    if file_writer is not None and file_writer.is_video_input(inp):
        try:
            _saved, frames = file_writer.write_video_input(
                inp, False, "ImageViewer", "mp4", 24.0)
        except Exception as e:
            print(f"\033[91m[{node_label}] video input failed: {e}\033[0m")
            frames = None
    if not frames:
        frames = _temp_frames(inp, label, unique_id, out_dir, "temp")

    _name_frames(frames, group, "")
    PromptServer.instance.send_sync("imageviewer.viewer.update", {
        "tabs": {"tab": frames},
        "unique_id": unique_id,
    })


def _result_entry(path):
    """`path` as the {filename, subfolder, type} ComfyUI's history speaks.

    The type is whichever of ComfyUI's own folders the file sits in, found from
    the path itself — a frame dict's "type" is the viewer's idea ("mask" is
    one), not a folder. A file outside all three can't be named that way and
    is left out."""
    if not path:
        return None
    full = os.path.abspath(path)
    for kind, base in (("output", folder_paths.get_output_directory()),
                       ("temp", folder_paths.get_temp_directory()),
                       ("input", folder_paths.get_input_directory())):
        base = os.path.abspath(base)
        try:
            if os.path.commonpath([base, full]) != base:
                continue
        except ValueError:          # another drive
            continue
        subfolder = os.path.relpath(os.path.dirname(full), base)
        return {"filename": os.path.basename(full),
                "subfolder": "" if subfolder == "." else subfolder.replace(os.sep, "/"),
                "type": kind}
    return None


def _history_ui(paths, key="images", animated=False):
    """The `ui` block that puts a node's files in ComfyUI's history.

    History and the asset registry are both built from what a node returns
    under `ui` and from nothing else: a node that writes files and returns no
    `ui` has, as far as /history, the Assets panel or any agent reading them
    are concerned, produced nothing. The keys follow core's own savers —
    SaveImage's "images", SaveVideo's "images" + "animated", SaveGLB's "3d" —
    so whatever reads theirs reads these."""
    entries = [e for e in (_result_entry(p) for p in paths) if e]
    if not entries:
        return {}
    ui = {key: entries}
    if animated:
        ui["animated"] = (True,)
    return ui


def _format_option_inputs():
    """bit_depth / compression / quality / compress_level for ImageViewerSend,
    from file_writer's per-format tables. Nothing when the writer is missing."""
    fw = file_writer
    if fw is None or not hasattr(fw, "BIT_DEPTHS"):
        return {}
    return {
        "bit_depth": (fw.BIT_DEPTH_MENU, {"default": fw.AUTO,
                                          "imageviewer_formats": fw.BIT_DEPTHS}),
        "compression": (fw.COMPRESSION_MENU, {"default": fw.AUTO,
                                              "imageviewer_formats": fw.COMPRESSIONS}),
        "quality": ("INT", {"default": fw.QUALITY_DEFAULT, "min": 1, "max": 100, "step": 1,
                            "imageviewer_formats": fw.QUALITY_FORMATS}),
        "compress_level": ("INT", {"default": fw.COMPRESS_LEVEL_DEFAULT, "min": 0, "max": 9,
                                   "step": 1, "imageviewer_formats": fw.COMPRESS_LEVEL_FORMATS}),
        # After compression..compress_level, where it always was: a saved workflow
        # holds widget values by position. Shown for every film format; "auto" is
        # the default every export shares - ProRes for a MOV, H.264 for an MP4.
        # `imageviewer_available` says which this install can write (the JS
        # narrows the menu to them), `imageviewer_labels` how they read.
        "codec": (_first_attr(fw, "NODE_CODEC_MENU", "CODEC_MENU", default=[fw.AUTO]),
                  {"default": fw.AUTO, "imageviewer_formats": _first_attr(fw, "NODE_CODECS", "CODECS", default={}),
                   "imageviewer_available": _codec_available(fw),
                   "imageviewer_codec_depths": getattr(fw, "CODEC_DEPTHS", {}),
                   "imageviewer_codec_alpha": getattr(fw, "CODEC_ALPHA", []),
                   "tooltip": "The codec of a film. auto: H.264 in an MP4, ProRes 422 in a MOV, VP9 in a WebM."}),
    }


def _first_attr(obj, *names, default=None):
    """The first of these attributes the module has. Not getattr(a, x, a.y):
    its default is read even when x is there, and file_writer has no CODEC_MENU
    any more (2026-12-10: the node failed to load)."""
    for name in names:
        if hasattr(obj, name):
            return getattr(obj, name)
    return default


def _codec_available(fw):
    try:
        return fw.node_codec_available()
    except Exception:
        return {}


def _alpha_inputs():
    """The alpha choice and the mask it can come from, LAST of the node's inputs (after group / label)."""
    fw = file_writer
    if fw is None or not hasattr(fw, "ALPHA_MENU"):
        return {}
    return {
        "alpha": (fw.ALPHA_MENU, {"default": fw.ALPHA_AUTO, "imageviewer_formats": fw.ALPHA_FORMATS,
                                  "imageviewer_codec_alpha": fw.CODEC_ALPHA,
                                  "tooltip": "Save with an alpha channel. auto: the picture's own alpha, else the "
                                             "wired mask (white = opaque). For films only ProRes 4444, PNG and VP9 "
                                             "keep it."}),
    }


def _name_frames(frames, group, label):
    """Stamp a send's group heading and label onto its viewer frames, in place.

    They travel with each frame, so they survive in the viewer's history exactly
    as long as the picture does."""
    group = " ".join(str(group or "").split())
    label = " ".join(str(label or "").split())
    if not (group or label):
        return
    for fr in frames or []:
        if isinstance(fr, dict):
            if group:
                fr["group"] = group
            if label:
                fr["label"] = label


def _stamp_prompt_id(frames):
    """Stamp the run that made these frames onto them, in place.

    The viewer keeps frames as they arrive, so the id lives as long as the
    picture does in history; agentY reads it when the user points at a snapshot
    ("the selected one") and can ask ComfyUI's history for that run."""
    try:
        pid = str(getattr(PromptServer.instance, "last_prompt_id", "") or "")
    except Exception:
        pid = ""
    if not pid:
        return
    for fr in frames or []:
        if isinstance(fr, dict) and not fr.get("prompt_id"):
            fr["prompt_id"] = pid


def _write_provenance(frames, saved, unique_id, prompt, extra_pnginfo):
    """Keep the graph that made this send's files beside them (provenance_write.py), so a
    shot can be made again with a change. The files are the node's outputs (what history
    records, in its order) and then the other files the viewer shows (a video's poster,
    the PNG proxy of an EXR). Written on a background thread (the output folder may be a
    slow share). Best effort: it never fails the node."""
    if provenance_write is None:
        return
    try:
        frames = [f for f in frames or [] if isinstance(f, dict)]
        outputs = [f.get("path") for f in frames if f.get("kind") == "video"]
        if not outputs:
            outputs = [s.get("path") if isinstance(s, dict) else s for s in saved or []]
        if not outputs:
            outputs = [f.get("path") for f in frames]
        pid = next((f.get("prompt_id") for f in frames if f.get("prompt_id")), "")
        provenance_write.annotate_async([p for p in outputs + [f.get("path") for f in frames] if p],
                                        unique_id, prompt, extra_pnginfo, pid or "")
    except Exception as e:  # noqa: BLE001
        print(f"[ImageViewerSend] provenance not written: {e}")


# ── destutter ────────────────────────────────────────────────────────────────

def _destutter_input(input, sensitivity=0.5, max_run=8, method="auto", rebuild=True):
    """Destutter an IMAGE batch or a VIDEO (destutter.py). Returns
    (the same kind back - a VIDEO keeps its sound and rate, report dict, the
    original pictures of the flagged frames as a batch or None).

    Anything else comes back as it is, with report None."""
    if destutter_mod is None:
        return input, None, None
    video = file_writer is not None and file_writer.is_video_input(input)
    comps = None
    if video:
        try:
            comps = input.get_components()
            images = comps.images
        except Exception as e:  # noqa: BLE001
            print(f"[Destutter] could not read the video: {e}")
            return input, None, None
    elif isinstance(input, torch.Tensor) and input.ndim == 4 and input.shape[-1] in (1, 3, 4):
        images = input
    else:
        return input, None, None
    n = int(images.shape[0])
    if n < 3:
        return input, {"frames": n, "flagged": [], "rebuilt": [], "runs": [], "cuts": []}, None

    def get(i):
        return images[i].detach().cpu().float().numpy()

    swaps, report = destutter_mod.destutter(get, n, sensitivity=sensitivity, max_run=int(max_run),
                                            method=method, rebuild=rebuild)
    flagged = None
    if report.get("flagged"):
        flagged = torch.stack([images[i].detach().cpu().float() for i in report["flagged"]])
    print(destutter_mod.report_text(report))
    if not swaps:
        return input, report, flagged
    out = images.clone()
    for i, f in swaps.items():
        out[i] = torch.from_numpy(f).to(device=out.device, dtype=out.dtype)
    if not video:
        return out, report, flagged
    try:
        from comfy_api.latest import InputImpl, Types
        kwargs = {}
        try:
            kwargs["bit_depth"] = input.get_bit_depth()
        except Exception:
            pass
        rebuilt = InputImpl.VideoFromComponents(
            Types.VideoComponents(images=out, audio=getattr(comps, "audio", None),
                                  frame_rate=comps.frame_rate), **kwargs)
        return rebuilt, report, flagged
    except Exception as e:  # noqa: BLE001
        print(f"[Destutter] could not rebuild the video ({e}); passing it on unchanged")
        return input, report, flagged


def _context_inputs():
    """Saving into the shot the viewer names (2026-12-11), LAST of the
    node's widgets (after destutter): widget values go by position. The page shows them only
    while the workflow has a shot; then they stand in for filename_prefix."""
    if save_context is None:
        return {}
    return {
        "save_in_context": ("BOOLEAN", {"default": True, "tooltip":
                            "With a shot in the viewer, save into that shot's "
                            "folders (path, version and suffix below) instead of filename_prefix."}),
        "path_key": (save_context.KEY_CHOICES, {"default": "auto", "tooltip":
                     "Which of the shot's folders: root, images, videos or mattes. auto: videos for a "
                     "film, images for everything else."}),
        "version": ("INT", {"default": 1, "min": 1, "max": 999, "tooltip":
                    "The v### in the folder and the file name. Raised by itself when an image "
                    "sequence of that version is already there."}),
        "suffix": ("STRING", {"default": "", "tooltip": "Added after <shot>_v###_ in the file name."}),
    }


def _destutter_inputs():
    """Send to Image Viewer's destutter switch, LAST of its widgets (after alpha)."""
    if destutter_mod is None:
        return {}
    return {
        "destutter": ("BOOLEAN", {"default": False, "tooltip":
                      "Find frames whose motion stalls (repeated or barely moving, then a jump) "
                      "and rebuild only those between the good frames around them. The frame "
                      "count and a video's sound stay as they are."}),
        "destutter_sensitivity": ("FLOAT", {"default": destutter_mod.SENSITIVITY, "min": 0.0,
                                            "max": 1.0, "step": 0.05, "tooltip":
                                            "Higher finds smaller stalls. 0.5 catches repeated "
                                            "frames and clear stalls."}),
    }


def _context_prefix(filename_prefix, prompt, on, path_key, version, suffix, file_format, sequence, extra_pnginfo=None):
    """filename_prefix, or the shot's path when the prompt names a context and saving into it
    is on (save_context.py)."""
    if save_context is None or not on:
        return filename_prefix
    ctx = save_context.find(prompt, extra_pnginfo)
    if not ctx:
        return filename_prefix
    film = str(file_format or "").lower() in _VIDEO_FORMATS
    out = save_context.prefix_for(ctx, path_key, version, suffix, film=film,
                                  sequence=bool(sequence) and not film)
    print(f"[ImageViewerSend] saving into the {ctx['source']} context {ctx['folder']}: {out}")
    return out or filename_prefix


class ImageViewerSend:
    @classmethod
    def IS_CHANGED(cls, **kwargs):
        # The queue handler supplies node["is_changed"] for contextual saves.
        # Direct execution without a viewer context keeps normal caching.
        return False

    def __init__(self):
        self.output_dir = folder_paths.get_temp_directory()
        self.type = "temp"

    @classmethod
    def INPUT_TYPES(s):
        return {
            "required": {
                "input": (IO.ANY, ) if IO is not None else (("IMAGE", "MASK"),),
                # Old: what `group` is now. Kept in its place because a saved
                # workflow holds widget values by position; the JS hides it and
                # moves a value it holds into `group`. An API prompt may still
                # pass it: it is the group when `group` is empty.
                "tab_name": ("STRING", {"default": "", "tooltip": "Old name of group."}),
                # "save to ./output" mode. When off (default) the node behaves
                # exactly as before — temp PNGs pushed to the viewer only. When
                # on, the incoming frames are ALSO persisted to ComfyUI's output
                # dir in `file_format`. The JS hides the three config widgets
                # below while this is off.
                "save_to_output": ("BOOLEAN", {"default": False}),
                "file_format": (_FILE_FORMATS, {"default": _DEFAULT_FORMAT}),
                # Only reaches an encoder when file_format is a video container;
                # the JS hides it for still-image formats, driven by the format
                # list carried here.
                "fps": ("FLOAT", {"tooltip": "Frame rate of a film made from pictures. A VIDEO input keeps its own frame rate (and its sound) in every film format.", "default": 24.0, "min": 0.01, "max": 1000.0,
                                  "step": 0.01,
                                  "imageviewer_video_formats": _VIDEO_FORMATS,
                                  "imageviewer_model_formats": _MODEL_FORMATS}),
                "filename_prefix": ("STRING", {"default": "ImageViewer"}),
                # Image-sequence naming: prefix.1001.png instead of ComfyUI's
                # prefix_00001_.png. Only means anything for a still format, so
                # the JS hides it for video ones — the marker below is how it
                # knows, the same way fps is driven by imageviewer_video_formats.
                "is_sequence": ("BOOLEAN", {"default": False,
                                            "imageviewer_still_only": True}),
                "first_frame_number": ("INT", {"default": 1001, "min": 0,
                                               "max": 99999999, "step": 1,
                                               "imageviewer_sequence_only": True}),
                "padding": ("INT", {"default": 4, "min": 1, "max": 9, "step": 1,
                                    "imageviewer_sequence_only": True}),
            },
            # Per-format settings. Optional, so an API prompt written before
            # they existed still validates; each carries the formats it applies
            # to (and, for a menu, that format's entries), which is what the JS
            # shows it by. "auto" is what saving did before these existed.
            "optional": {
                **_format_option_inputs(),
                # LAST, like codec: saved workflows hold widget values by position.
                # A caller that fills one tab from many nodes (agentY) names what
                # each send is: the stage it belongs to, and what it is within it.
                # The history strip shows a heading wherever the group changes.
                "group": ("STRING", {"default": "", "tooltip":
                          "The group these pictures go into in the viewer's Viewer tab, "
                          "e.g. the stage or asset type (Characters, Places). Empty: "
                          "named after the node that feeds this one."}),
                "label": ("STRING", {"default": "", "tooltip":
                          "What these pictures are, e.g. a character's name. Shown on "
                          "the thumbnail."}),
                # LAST (2026-12-10), after label: widget values go by position.
                **_alpha_inputs(),
                # A socket, no widget: the alpha (or a layer's alpha) for pictures
                # that come as RGB, e.g. a background remover's matte.
                "mask": ("MASK", {"tooltip": "The alpha for the pictures (white = opaque, unless alpha says "
                                             "otherwise). Used when the format keeps alpha."}),
                # After alpha (2026-12-10): widget values go by position.
                **_destutter_inputs(),
                # After destutter (2026-12-11): widget values go by position.
                **_context_inputs(),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
                "prompt": "PROMPT",
                "extra_pnginfo": "EXTRA_PNGINFO",
            },
        }

    # Straight passthrough. The in-viewer tools used to hang their outputs off
    # this node; they now live on ImageViewerRoto and
    # ImageViewerSAM3Collector, which carry their own image input and tab.
    RETURN_TYPES = (_ANY, )
    RETURN_NAMES = ("image", )
    FUNCTION = "send"
    OUTPUT_NODE = True
    CATEGORY = "image/ComfyUI Image Viewer"

    def send(self, input, tab_name="", save_to_output=False,
             file_format="png", fps=24.0, filename_prefix="ImageViewer",
             is_sequence=False, first_frame_number=1001, padding=4,
             bit_depth="auto", compression="auto", quality=None, compress_level=None,
             codec="auto", group="", label="", alpha="auto", mask=None,
             destutter=False, destutter_sensitivity=0.5, save_in_context=True,
             path_key="auto", version=1, suffix="", unique_id=None, prompt=None,
             extra_pnginfo=None):
        options = {"bit_depth": bit_depth, "compression": compression,
                   "quality": quality, "compress_level": compress_level, "codec": codec,
                   "alpha": alpha}
        group = " ".join(str(group or tab_name or "").split())
        safe_label = group.replace(" ", "_") if group else "send"
        filename_prefix = _context_prefix(filename_prefix, prompt, save_to_output and save_in_context, path_key,
                                          version, suffix, file_format, is_sequence, extra_pnginfo)

        # Destutter first, so what is shown, saved and passed on is the mended film.
        if destutter:
            try:
                input, _rep, _bad = _destutter_input(input, sensitivity=destutter_sensitivity)
            except Exception as e:  # noqa: BLE001
                print(f"\033[91m[ImageViewerSend] destutter failed: {e}\033[0m")

        # A MESH or 3D file opens as a 3D tab, and "save to output" writes it
        # the way core's Save 3D Model does — in file_format when that is a 3D
        # format (converted), else in the format it came as.
        if model_writer is not None and model_writer.is_model_input(input):
            return self._send_model(input, safe_label, save_to_output,
                                    filename_prefix, unique_id, prompt, extra_pnginfo,
                                    file_format, group=group, caption=label)
        if model_writer is not None and model_writer.is_model_format(file_format):
            print(f"[93m[ImageViewerSend] .{file_format} is a 3D format and the input is "
                  f"not a mesh — saving it as png[0m")
            file_format = "png"

        # Three source kinds feed the viewer tab:
        #   • a ComfyUI VIDEO object   → decoded to a playable file and shown as
        #     a <video> (always, even with the toggle off — it can't preview as
        #     temp PNGs); persisted to ./output when the toggle is on.
        #   • save-to-output on        → frames persisted in the chosen format
        #     (mp4/exr/tiff/...) and those files shown in the viewer.
        #   • otherwise                → the temp-PNG preview path used forever.
        # write_output/write_video_input return viewer frame dicts (saved files
        # for video and browser images, temp PNG proxies for exr/tiff/...).
        tab_frames = None
        saved = []
        if file_writer is not None and file_writer.is_video_input(input):
            try:
                saved, tab_frames = file_writer.write_video_input(
                    input, save_to_output, filename_prefix, file_format, fps,
                    prompt, extra_pnginfo, options=options,
                    sequence=is_sequence, first_frame=first_frame_number,
                    padding=padding, mask=mask)
            except Exception as e:
                print(f"\033[91m[ImageViewerSend] video input failed: {e}\033[0m")
                tab_frames = None
        elif save_to_output and file_writer is not None:
            try:
                saved, tab_frames = file_writer.write_output(
                    input, filename_prefix, file_format, fps,
                    prompt, extra_pnginfo,
                    sequence=is_sequence, first_frame=first_frame_number,
                    padding=padding, options=options, mask=mask)
            except Exception as e:
                print(f"\033[91m[ImageViewerSend] save to output failed: {e}\033[0m")
                tab_frames = None
        if tab_frames is None:
            tab_frames = _temp_frames(input, safe_label, unique_id,
                                      self.output_dir, self.type)

        _name_frames(tab_frames, group, label)
        _stamp_prompt_id(tab_frames)
        _write_provenance(tab_frames, saved, unique_id, prompt, extra_pnginfo)
        tabs = {"tab": tab_frames}

        PromptServer.instance.send_sync("imageviewer.viewer.update", {
            "tabs": tabs,
            "unique_id": unique_id,
            # The group, for a viewer that cannot find this node on its graph
            # (an agent running a workflow of its own).
            "tab_name": group,
        })

        # The files go into history as well, so they are the run's outputs to
        # everything that asks ComfyUI for them. That is also the message the
        # frontend draws a node's inline preview from; the node's JS turns that
        # preview off, because this node's picture belongs in the viewer.
        return {"ui": self._history(tab_frames, saved), "result": (input, )}

    @staticmethod
    def _history(tab_frames, saved):
        """What this run produced, in the form history records it.

        A video is the video file (its companion PNG is a thumbnail, not an
        output). Saved stills are the files written to ./output — an EXR, not
        the PNG proxy the viewer shows for it. Otherwise it is the temp PNGs,
        which is what PreviewImage records too."""
        frames = tab_frames or []
        videos = [f.get("path") for f in frames if f.get("kind") == "video"]
        if videos:
            return _history_ui(videos, animated=True)
        if saved:
            return _history_ui(saved)
        return _history_ui([f.get("path") for f in frames])

    def _send_model(self, mesh, label, save_to_output, filename_prefix,
                    unique_id, prompt, extra_pnginfo, file_format=None,
                    group="", caption=""):
        frames = []
        try:
            if save_to_output:
                _saved, _results, frames = model_writer.save_model_input(
                    mesh, filename_prefix, prompt, extra_pnginfo, file_format)
            else:
                frames = _model_frames(mesh, label, unique_id, self.output_dir)
        except Exception as e:
            print(f"\033[91m[ImageViewerSend] 3D input failed: {e}\033[0m")

        _name_frames(frames, group, caption)
        _stamp_prompt_id(frames)
        PromptServer.instance.send_sync("imageviewer.viewer.update", {
            "tabs": {"tab": frames},
            "unique_id": unique_id,
        })
        # Recorded in history the way SaveGLB records it, under "3d".
        return {"ui": _history_ui([f.get("path") for f in frames], key="3d"),
                "result": (mesh, )}


_TOOL_GROUP_TIP = ("The group its picture goes into in the viewer's Viewer tab. Empty: "
                  "\"Roto\" / \"SAM3\" and the node that feeds this one.")


class ImageViewerRoto:
    """Roto matte drawn in the viewer.

    Shows its input in a viewer tab of its own, exactly as ImageViewerSend
    does, and hands back the matte the viewer's Roto tool drew over that tab.
    The input picture comes back out untouched alongside it, so the node can sit
    inline in a chain instead of hanging off a branch.

    `image` is second, behind `roto_mask`: slots are linked by index, so putting
    it first would silently re-wire every workflow already using this node.

    `roto_data` is written by the viewer, not by hand — the JS keeps the widget
    hidden. It stays a widget so the shapes serialize into the workflow and
    travel with it."""

    @classmethod
    def INPUT_TYPES(s):
        return {
            "required": {
                "image": (IO.ANY, ) if IO is not None else (("IMAGE", "MASK"),),
                # Old name of `group`, kept in its place (widget values go by
                # position); the JS hides it and moves its value into `group`.
                "tab_name": ("STRING", {"default": "", "tooltip": "Old name of group."}),
            },
            "optional": {
                "roto_data": ("STRING", {"default": "", "multiline": False}),
                "group": ("STRING", {"default": "", "tooltip": _TOOL_GROUP_TIP}),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
            },
        }

    RETURN_TYPES = ("MASK", _ANY)
    RETURN_NAMES = ("roto_mask", "image")
    FUNCTION = "run"
    OUTPUT_NODE = True
    CATEGORY = "image/ComfyUI Image Viewer"

    def run(self, image, tab_name="", roto_data="", group="", unique_id=None):
        _push_tab(image, tab_name, unique_id, "ImageViewerRoto", group)
        N, H, W = _dims_from_input(image)
        return (_roto_mask(roto_data, N, H, W), image)


class ImageViewerSAM3Collector:
    """SAM3 point and box prompts placed in the viewer.

    Shows its input in a viewer tab of its own and hands back the prompts the
    viewer's SAM3 tools placed over that tab, shaped for ComfyUI-SAM3. All four
    outputs exist from the moment the node is created; an untouched one is
    simply an empty prompt, which SAM3 treats as "no hint of this kind".

    Like the Roto node it has no image output, and its four stores are written
    by the viewer through hidden widgets."""

    @classmethod
    def INPUT_TYPES(s):
        return {
            "required": {
                "image": (IO.ANY, ) if IO is not None else (("IMAGE", "MASK"),),
                # Old name of `group` (see the Roto node).
                "tab_name": ("STRING", {"default": "", "tooltip": "Old name of group."}),
            },
            "optional": {
                "sam3_positive": ("STRING", {"default": "[]", "multiline": False}),
                "sam3_negative": ("STRING", {"default": "[]", "multiline": False}),
                "sam3_box_positive": ("STRING", {"default": "[]", "multiline": False}),
                "sam3_box_negative": ("STRING", {"default": "[]", "multiline": False}),
                "group": ("STRING", {"default": "", "tooltip": _TOOL_GROUP_TIP}),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
            },
        }

    RETURN_TYPES = ("SAM3_POINTS_PROMPT", "SAM3_POINTS_PROMPT",
                    "SAM3_BOXES_PROMPT", "SAM3_BOXES_PROMPT")
    RETURN_NAMES = ("positive_points", "negative_points",
                    "positive_bboxes", "negative_bboxes")
    FUNCTION = "run"
    OUTPUT_NODE = True
    CATEGORY = "image/ComfyUI Image Viewer"

    def run(self, image, tab_name="", sam3_positive="[]", sam3_negative="[]",
            sam3_box_positive="[]", sam3_box_negative="[]", group="", unique_id=None):
        _push_tab(image, tab_name, unique_id, "ImageViewerSAM3Collector", group)
        return (
            _points_prompt(sam3_positive, 1),
            _points_prompt(sam3_negative, 0),
            _boxes_prompt(sam3_box_positive, True),
            _boxes_prompt(sam3_box_negative, False),
        )


class ImageViewerScene3D:
    """A previz scene: several models, cameras and keyframes, laid out in the
    viewer's 3D tab.

    The scene itself lives in `scene_data`, a hidden widget the viewer writes,
    so it travels with the workflow. `render_name` names the folder under
    ./output/previz the viewer renders the shot into, and this node reads that
    folder back as its IMAGE output — so a camera move can drive a workflow.

    An optional `model` input (MESH or 3D file) is pushed to the tab like
    ImageViewerSend does, which adds it to the scene."""

    @classmethod
    def INPUT_TYPES(s):
        return {
            "required": {
                "tab_name": ("STRING", {"default": "Previz"}),
                "render_name": ("STRING", {"default": "shot"}),
            },
            "optional": {
                "model": (IO.ANY, ) if IO is not None else ("MESH", ),
                "scene_data": ("STRING", {"default": "", "multiline": False}),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
            },
        }

    RETURN_TYPES = ("IMAGE", "INT", "FLOAT")
    RETURN_NAMES = ("images", "frame_count", "fps")
    FUNCTION = "run"
    OUTPUT_NODE = False
    CATEGORY = "image/ComfyUI Image Viewer"

    def run(self, tab_name="Previz", render_name="shot", model=None,
            scene_data="", unique_id=None):
        frames = []
        if model is not None and model_writer is not None and model_writer.is_model_input(model):
            try:
                frames = _model_frames(model, tab_name or "previz", unique_id,
                                       folder_paths.get_temp_directory())
            except Exception as e:
                print(f"[91m[ImageViewerScene3D] 3D input failed: {e}[0m")

        # The viewer gets the scene with the tab, so opening a saved workflow
        # rebuilds the shot without a run having to produce anything.
        PromptServer.instance.send_sync("imageviewer.viewer.update", {
            "tabs": {"tab": frames},
            "unique_id": unique_id,
            "scene_data": scene_data or "",
            "render_name": render_name,
        })

        fps = 24.0
        try:
            parsed = json.loads(scene_data) if scene_data else {}
            fps = float(parsed.get("fps", 24.0)) or 24.0
        except Exception:
            pass

        images = None
        if previz is not None:
            try:
                images = previz.load_render(render_name)
            except Exception as e:
                print(f"[91m[ImageViewerScene3D] {e}[0m")
        if images is None:
            print(f"[ImageViewerScene3D] nothing rendered yet for {render_name!r} — "
                  f"press Render in the viewer's previz panel.")
            images = torch.zeros((1, 64, 64, 3), dtype=torch.float32)
        return (images, int(images.shape[0]), fps)


class ImageViewerBodyPose:
    """The first person SAM 3D Body found, handed to the viewer: the end of the graph the Pose
    dialog queues for a pose from a picture (body_pose.graph), and of Motion from video's graphs, one
    per part of the film (body_pose.video_graph: every frame's person as ``frames``). It returns no outputs, only its
    ``ui`` answer (``imageviewer_body``: the people as MediaPipe's 33 landmarks), which the page
    reads off the prompt's ``executed`` message."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"mhr_pose_data": ("MHR_POSE_DATA",)}}

    RETURN_TYPES = ()
    FUNCTION = "hand_over"
    OUTPUT_NODE = True
    CATEGORY = "image/ComfyUI Image Viewer"
    DESCRIPTION = "Hands the poses SAM 3D Body found to the Image Viewer's Pose dialog (a pose from a picture)."

    def hand_over(self, mhr_pose_data):
        from . import body_pose
        return {"ui": {"imageviewer_body": [body_pose.hand_over(mhr_pose_data)]}}


class ImageViewerDestutter:
    """Finds stuttering frames in a film and rebuilds only those (destutter.py)."""

    @classmethod
    def INPUT_TYPES(s):
        methods = list(destutter_mod.METHODS) if destutter_mod else ["auto"]
        return {
            "required": {
                "input": (IO.ANY, ) if IO is not None else ("IMAGE",),
                "sensitivity": ("FLOAT", {"default": 0.5, "min": 0.0, "max": 1.0, "step": 0.05,
                                          "tooltip": "Higher finds smaller stalls. 0.5 catches "
                                                     "repeated frames and clear stalls."}),
                "max_run": ("INT", {"default": 8, "min": 1, "max": 64, "step": 1,
                                    "tooltip": "Longer runs of stalled frames are only reported."}),
                "method": (methods, {"default": "auto", "tooltip":
                           "auto: RIFE or FILM when the Frame Interpolation nodes are installed, "
                           "else optical flow. blend: a plain cross-fade."}),
                "mode": (["rebuild", "find only"], {"default": "rebuild"}),
            },
        }

    RETURN_TYPES = (_ANY, "STRING", "IMAGE")
    RETURN_NAMES = ("output", "report", "stutter_frames")
    FUNCTION = "run"
    CATEGORY = "image/ComfyUI Image Viewer"
    DESCRIPTION = ("Finds frames of a video or image batch whose motion stalls - repeated, or "
                   "barely moving before a jump - and rebuilds only those between the good frames "
                   "before and after them. Frame count and sound stay as they are.")

    def run(self, input, sensitivity=0.5, max_run=8, method="auto", mode="rebuild"):
        out, rep, bad = _destutter_input(input, sensitivity=sensitivity, max_run=max_run,
                                         method=method, rebuild=(mode != "find only"))
        if rep is None:
            text = "Destutter: the input is not a video or an image batch; passed on unchanged."
        else:
            text = destutter_mod.report_text(rep)
        if bad is None:
            bad = torch.zeros((1, 64, 64, 3), dtype=torch.float32)
        return {"ui": {"text": [text]}, "result": (out, text, bad)}


# mapping dictionaries for external use (nodes.py imports these)

NODE_CLASS_MAPPINGS = {
    "ImageViewerSend": ImageViewerSend,
    "ImageViewerRoto": ImageViewerRoto,
    "ImageViewerSAM3Collector": ImageViewerSAM3Collector,
    "ImageViewerScene3D": ImageViewerScene3D,
    "ImageViewerBodyPose": ImageViewerBodyPose,
    "ImageViewerDestutter": ImageViewerDestutter,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ImageViewerSend": "Send To Image Viewer",
    "ImageViewerRoto": "Image Viewer Roto",
    "ImageViewerSAM3Collector": "Image Viewer SAM3 Collector",
    "ImageViewerScene3D": "Image Viewer 3D Scene (Previz)",
    "ImageViewerBodyPose": "Image Viewer Body Pose (from SAM 3D Body)",
    "ImageViewerDestutter": "Image Viewer Destutter",
}

# The ids these nodes had before the viewer was renamed (it was "bEpic" until
# 1.18). Saved workflows and API prompts still name them: each old id runs the
# same node, hidden from the node search (DEPRECATED). The page renames them in
# a workflow as it loads (LEGACY_NODE_TYPES in imageViewer.js), so this is for
# prompts that reach the server without the page - agentY's templates, the API.
LEGACY_NODE_IDS = {
    "bEpicSendToViewer": "ImageViewerSend",
    "bEpicImageViewerRoto": "ImageViewerRoto",
    "bEpicImageViewerSAM3Collector": "ImageViewerSAM3Collector",
    "bEpicScene3D": "ImageViewerScene3D",
}
for _old, _new in LEGACY_NODE_IDS.items():
    NODE_CLASS_MAPPINGS[_old] = type(_old, (NODE_CLASS_MAPPINGS[_new],), {"DEPRECATED": True})
    NODE_DISPLAY_NAME_MAPPINGS[_old] = NODE_DISPLAY_NAME_MAPPINGS[_new] + " (old id)"

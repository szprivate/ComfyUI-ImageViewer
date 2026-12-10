"""One set of rules for everything the viewer writes out.

The viewer grew its exports one feature at a time, and each brought its own
answers: where the file goes, what it is called, what "mov" means, how good
"high" is. This module is the one place those are decided, for every feature
that exports - a previz shot, a cut, an annotation, a frame, a scene.

Two rules:

**What a format is** (:data:`VIDEO`, :func:`video_settings`). A container means
the same codec wherever it is offered, and where a container can hold more than
one the choice is the user's, with one default: MOV is ProRes unless H.264 is
asked for (H.264 is what MP4 is for). Quality has three names, and each encoder
is given its own number for them here rather than wherever it happens to be
called.

**Where a file goes and what it is called** (:func:`target`). With a sequence
and shot in hand - a context node on the canvas - it follows the bEpic layout,
``<Seq>/<Shot>/<kind>/v###/<shot>_v###_<name>.<ext>``, the same one the path
nodes build. Without, ``imageviewer/<kind>/<name>_v###.<ext>``. Both under ComfyUI's
output folder, both versioned: an export never writes over an earlier one, it is
the next version.

**A folder of the user's choosing** (Sebastian 2026-12-03: "file save dialogues
give no option of choosing the path"). The page's save and export dialogs may
name one as ``context["folder"]`` - an absolute path that :mod:`path_access`
allows (ComfyUI's input / output / temp, or a folder the user added). The file
then lies straight in that folder as ``<name>_v###.<ext>``, still versioned, so
an export never writes over an earlier one there either. A folder the viewer may
not open is refused (ValueError), never quietly replaced by the rule.
"""

import os
import re

# ── formats ──────────────────────────────────────────────────────────────────

QUALITIES = ("high", "medium", "low")

# container -> the codecs it is offered with, the first being the default.
VIDEO = {
    "mp4": ("h264",),
    "mov": ("prores", "h264"),
    "webm": ("vp9",),
}

CODEC_LABEL = {"h264": "H.264", "prores": "ProRes 422", "vp9": "VP9"}
CONTAINER_LABEL = {"mp4": "MP4", "mov": "MOV", "webm": "WebM"}

# What each quality name means to each encoder.
#   crf      - libx264 / libvpx-vp9 through PyAV (lower is better)
#   imageio  - imageio's 0-10 scale for libx264 (higher is better)
#   profile  - prores_ks: 3 = 422 HQ, 2 = 422, 1 = 422 LT
_H264 = {"high": {"crf": 16, "imageio": 9}, "medium": {"crf": 20, "imageio": 7},
         "low": {"crf": 26, "imageio": 5}}
_VP9 = {"high": {"crf": 24}, "medium": {"crf": 32}, "low": {"crf": 40}}
_PRORES = {"high": {"profile": 3, "name": "422 HQ"}, "medium": {"profile": 2, "name": "422"},
           "low": {"profile": 1, "name": "422 LT"}}


def codecs_for(container):
    return VIDEO.get(str(container or "").lower(), ())


def video_settings(container="mp4", codec=None, quality="high"):
    """How a video is encoded: ``{"container", "codec", "encoder", "pix_fmt",
    "options", "imageio_quality", "audio", "label"}``.

    An unknown container is ``ValueError``; an unknown or unsuitable codec falls
    back to the container's default, and an unknown quality to ``high`` - a
    setting remembered from an older version must not stop an export.
    """
    container = str(container or "mp4").lower()
    offered = codecs_for(container)
    if not offered:
        raise ValueError(f"unknown video format: {container}")
    codec = str(codec or "").lower()
    if codec not in offered:
        codec = offered[0]
    quality = quality if quality in QUALITIES else "high"
    if codec == "prores":
        q = _PRORES[quality]
        return {"container": container, "codec": codec, "quality": quality,
                "encoder": "prores_ks", "pix_fmt": "yuv422p10le",
                "options": {"profile": str(q["profile"])}, "imageio_quality": None,
                "audio": "pcm_s16le",
                "label": f"{CONTAINER_LABEL[container]} (ProRes {q['name']})"}
    if codec == "vp9":
        q = _VP9[quality]
        return {"container": container, "codec": codec, "quality": quality,
                "encoder": "libvpx-vp9", "pix_fmt": "yuv420p",
                "options": {"crf": str(q["crf"]), "b:v": "0"}, "imageio_quality": None,
                "audio": "libopus", "label": f"{CONTAINER_LABEL[container]} (VP9)"}
    q = _H264[quality]
    return {"container": container, "codec": "h264", "quality": quality,
            "encoder": "libx264", "pix_fmt": "yuv420p",
            "options": {"crf": str(q["crf"]), "preset": "medium"},
            "imageio_quality": q["imageio"], "audio": "aac",
            "label": f"{CONTAINER_LABEL[container]} (H.264)"}


def options(containers=None):
    """The table a format menu is built from, for the containers a feature offers."""
    out = []
    for container in (containers or VIDEO):
        offered = codecs_for(container)
        if not offered:
            continue
        out.append({"format": container, "label": CONTAINER_LABEL[container],
                    "codecs": [{"codec": c, "label": CODEC_LABEL[c]} for c in offered],
                    "default_codec": offered[0]})
    return {"video": out, "qualities": list(QUALITIES)}


# ── where a file goes ────────────────────────────────────────────────────────

# What is being exported -> the folder it belongs in.
KINDS = {
    "image": "images", "frame": "images", "annotation": "images",
    "video": "videos", "matte": "mattes",
    "scene": "scenes", "stage": "scenes",          # a previz scene, a USD stage
    "edit": "edits",                               # a cut: its timeline and its film
    "paint": "paint",                              # a picture in layers (.ora) and what is exported of it
    "comp": "comps",                               # a comp (.comp.json) and what is rendered of it
    "character": "characters",                     # a rigged character exported from the 3D space (FBX, Alembic)
    "matchmove": "matchmove",                      # a matchmove (.mm.json): tracks, lens, solve
    "state": "viewer_states",                      # the viewer's state (History, tabs, layout) as JSON
}
FALLBACK_ROOT = "imageviewer"
_VERSION = re.compile(r"v(\d{3,})$", re.I)


def slug(text, fallback="export"):
    """A name as it may appear in a file name."""
    s = re.sub(r"[^A-Za-z0-9_-]+", "_", str(text or "")).strip("_")
    return s[:80] or fallback


def context_of(ctx):
    """``(sequence, shot)`` from what the page found on the canvas, or None.

    Both are cleaned to plain names: they become folders, and the page is not
    trusted to have kept them inside the output folder.
    """
    if not isinstance(ctx, dict):
        return None
    seq, shot = slug(ctx.get("sequence"), ""), slug(ctx.get("shot"), "")
    return (seq, shot) if shot else None


def chosen_folder(ctx):
    """The folder the user picked in a save / export dialog (``ctx["folder"]``),
    absolute, or None. Raises ValueError for one the viewer may not write into."""
    if not isinstance(ctx, dict) or not ctx.get("folder"):
        return None
    raw = str(ctx.get("folder")).strip()
    if not raw:
        return None
    folder = os.path.abspath(os.path.expanduser(raw))
    if not os.path.isabs(raw) and not raw.startswith("~"):
        raise ValueError("the folder must be a full path")
    try:
        from . import path_access
    except ImportError:                      # imported on its own (a script): no folder may be chosen
        raise ValueError("a folder cannot be chosen here")
    if not path_access.is_allowed(folder):
        raise ValueError(path_access.refusal(folder))
    if os.path.exists(folder) and not os.path.isdir(folder):
        raise ValueError(f"{folder} is a file, not a folder")
    return folder


def comfy_place(path):
    """``{"type", "subfolder"}`` when *path* lies in ComfyUI's input / output /
    temp folder (how ComfyUI's /view names a file), else None."""
    try:
        import folder_paths
    except ImportError:
        return None
    real = os.path.realpath(path)
    for kind, get in (("output", "get_output_directory"), ("input", "get_input_directory"),
                      ("temp", "get_temp_directory")):
        try:
            root = os.path.realpath(getattr(folder_paths, get)())
        except Exception:
            continue
        try:
            if os.path.commonpath([root, real]) == root:
                sub = os.path.relpath(os.path.dirname(real), root).replace("\\", "/")
                return {"type": kind, "subfolder": "" if sub == "." else sub}
        except ValueError:                  # another drive
            continue
    return None


def _used_versions(folder, stem_of):
    """The versions that already have a file in *folder* (see :func:`target`)."""
    used = set()
    try:
        names = os.listdir(folder)
    except OSError:
        return used
    for name in names:
        v = stem_of(name)
        if v:
            used.add(v)
    return used


def target(kind, name, ext, output_dir, context=None, version=None):
    """Where an export goes: ``{"path", "version", "folder", "layout", "relative"}``.

    *version* names one outright (and may then write over it - that is what
    naming it means); without, it is the first that has no file of this name
    yet, in any format, so the film and the timeline of one export share a
    number.
    """
    if kind not in KINDS:
        raise ValueError(f"unknown kind of export: {kind}")
    name = slug(name)
    ext = str(ext or "").lower().lstrip(".")
    if not re.fullmatch(r"[a-z0-9]{1,6}", ext):
        raise ValueError(f"unusable file extension: {ext!r}")
    picked = chosen_folder(context)
    ctx = context_of(context)
    if picked:
        folder = picked
        pattern = re.compile(re.escape(name) + r"_v(\d{3,})(?:[_.]|$)", re.I)
        used = _used_versions(folder, lambda n: int(pattern.match(n).group(1)) if pattern.match(n) else 0)
        v = int(version) if version else (max(used) + 1 if used else 1)
        path = os.path.abspath(os.path.join(folder, f"{name}_v{v:03d}.{ext}"))
        root = os.path.abspath(output_dir)
        try:
            inside = os.path.commonpath([root, path]) == root
        except ValueError:
            inside = False
        return {"path": path, "version": v, "folder": folder, "layout": "folder",
                "relative": os.path.relpath(path, root).replace("\\", "/") if inside else path.replace("\\", "/"),
                "exists": os.path.exists(path), "place": comfy_place(path)}
    if ctx:
        seq, shot = ctx
        base = os.path.join(output_dir, *([seq] if seq else []), shot, KINDS[kind])
        prefix = f"{shot.lower()}_v"
        pattern = re.compile(re.escape(prefix) + r"(\d{3,})_" + re.escape(name) + r"(?:[_.]|$)", re.I)
        used = set()
        try:
            for vdir in os.listdir(base):
                if _VERSION.match(vdir):
                    used |= _used_versions(os.path.join(base, vdir),
                                           lambda n: int(pattern.match(n).group(1)) if pattern.match(n) else 0)
        except OSError:
            pass
        v = int(version) if version else (max(used) + 1 if used else 1)
        folder = os.path.join(base, f"v{v:03d}")
        path = os.path.join(folder, f"{prefix}{v:03d}_{name}.{ext}")
        layout = "shot"
    else:
        folder = os.path.join(output_dir, FALLBACK_ROOT, KINDS[kind])
        pattern = re.compile(re.escape(name) + r"_v(\d{3,})(?:[_.]|$)", re.I)
        used = _used_versions(folder, lambda n: int(pattern.match(n).group(1)) if pattern.match(n) else 0)
        v = int(version) if version else (max(used) + 1 if used else 1)
        path = os.path.join(folder, f"{name}_v{v:03d}.{ext}")
        layout = "plain"
    path = os.path.abspath(path)
    root = os.path.abspath(output_dir)
    if os.path.commonpath([root, path]) != root:
        raise ValueError("the export would land outside the output folder")
    return {"path": path, "version": v, "folder": os.path.dirname(path), "layout": layout,
            "relative": os.path.relpath(path, root).replace("\\", "/"), "exists": os.path.exists(path),
            "place": comfy_place(path)}


def sequence_target(kind, name, ext, output_dir, context=None, version=None):
    """Where a numbered sequence goes: ``{"folder", "stem", "version", "layout",
    "relative"}``; frame *n* is ``<folder>/<stem>.<n, four digits>.<ext>``
    (:func:`sequence_frame`).

    The same rule as one file, :func:`target`, and the same versions. In a shot
    the frames lie in the version's folder, as the path nodes lay them; without
    one they get a folder of their own name, so two sequences do not mix.
    """
    one = target(kind, name, ext, output_dir, context, version)
    stem = os.path.splitext(os.path.basename(one["path"]))[0]
    folder = one["folder"] if one["layout"] == "shot" else os.path.join(one["folder"], stem)
    root = os.path.abspath(output_dir)
    try:
        inside = os.path.commonpath([root, os.path.abspath(folder)]) == root
    except ValueError:
        inside = False
    rel = (os.path.relpath(folder, root) if inside else os.path.abspath(folder)).replace("\\", "/")
    return {"folder": folder, "stem": stem, "ext": ext.lower().lstrip("."), "version": one["version"],
            "layout": one["layout"], "relative": f"{rel}/{stem}.####.{ext.lower().lstrip('.')}"}


def sequence_frame(seq, index):
    return os.path.join(seq["folder"], f"{seq['stem']}.{int(index):04d}.{seq['ext']}")


# Where each kind was written before there was a rule. Nothing is moved out of
# these: they are only still offered, so what was saved earlier stays in reach.
LEGACY = {"scene": "3d_scenes", "stage": "3d_scenes", "video": "previz",
          "frame": "extracted_frames", "annotation": "annotations", "edit": "edits"}


def places(kind, output_dir, context=None):
    """The folders a file of *kind* is looked for in, best first:
    ``[{"label", "path"}]`` - the shot's, the viewer's own, where it used to be
    written, and the output folder itself. Only the ones that exist."""
    if kind not in KINDS:
        raise ValueError(f"unknown kind of export: {kind}")
    out = []
    ctx = context_of(context)
    if ctx:
        seq, shot = ctx
        out.append((f"This shot ({shot})", os.path.join(output_dir, *([seq] if seq else []), shot, KINDS[kind])))
    out.append(("Viewer exports", os.path.join(output_dir, FALLBACK_ROOT, KINDS[kind])))
    if kind in LEGACY:
        out.append((f"Earlier ({LEGACY[kind]})", os.path.join(output_dir, LEGACY[kind])))
    out.append(("Output folder", output_dir))
    return [{"label": label, "path": os.path.abspath(path)} for label, path in out if os.path.isdir(path)]

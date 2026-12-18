"""Previz: scene files and rendered shots for the viewer's 3D scenes.

The scene itself is browser-side data (js/imageViewer_scene3d.js) kept on the
Image Viewer 3D Scene node. This module only deals with what has to live on disk:

  • scene files. They are saved where every export goes (export_rules: the
    shot's folder, or `output/imageviewer/scenes`, versioned); `output/3d_scenes` is
    where they went before that and is still read.
  • rendered shots. The first upload fixes the export version and folder.
    PNG sequences land directly in place. Video frames sit beside the clip
    until encoding succeeds. Older clients still use output/previz/<name>.
    The latest.json pointer lets the node find the finished take.
"""

import uuid
import json
import os
import re

import folder_paths

SCENES_DIRNAME = "3d_scenes"
RENDERS_DIRNAME = "previz"
FRAME_RE = re.compile(r"^frame_(\d+)\.png$")
# The containers a take can be encoded into, first one the default.
VIDEO_FORMATS = ("mp4", "mov", "webm")
VIDEO_QUALITY = ("high", "medium", "low")


def _safe_name(name, fallback="scene"):
    """A file/folder name from user text: no separators, no surprises."""
    out = "".join(c for c in str(name or "") if c.isalnum() or c in "-_ ").strip()
    out = out.replace(" ", "_")
    return out[:64] or fallback


def scenes_dir(create=False):
    path = os.path.join(folder_paths.get_output_directory(), SCENES_DIRNAME)
    if create:
        os.makedirs(path, exist_ok=True)
    return path


def renders_dir(name=None, create=False):
    path = os.path.join(folder_paths.get_output_directory(), RENDERS_DIRNAME)
    if name:
        path = os.path.join(path, _safe_name(name))
    if create:
        os.makedirs(path, exist_ok=True)
    return path


def scene_path(name):
    return os.path.join(scenes_dir(), f"{_safe_name(name)}.json")


def list_scenes():
    try:
        names = os.listdir(scenes_dir())
    except OSError:
        return []
    out = []
    for n in sorted(names):
        if not n.lower().endswith(".json"):
            continue
        full = os.path.join(scenes_dir(), n)
        try:
            st = os.stat(full)
        except OSError:
            continue
        out.append({"name": n[:-5], "path": full, "mtime": st.st_mtime, "size": st.st_size})
    return out


# A scene file: USD (what Save scene writes now, usd_scene) or the older JSON.
SCENE_USD_EXTS = (".usda", ".usdc", ".usd")
SCENE_EXTS = SCENE_USD_EXTS + (".json",)


def is_scene_file(path):
    return os.path.splitext(str(path or ""))[1].lower() in SCENE_EXTS


def save_scene_at(path, scene):
    """Write a scene as JSON to a path the caller has already decided on."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(scene, fh, indent=1)
    return path


def load_scene_at(path):
    with open(path, "r", encoding="utf-8") as fh:
        scene = json.load(fh)
    if not isinstance(scene, dict) or not isinstance(scene.get("items"), list):
        raise ValueError("that file is not a previz scene")
    return scene


_PLAIN_V = re.compile(r"^(?P<name>.+?)_v(?P<v>\d{3,})\.(?P<ext>json|usda|usdc|usd)$", re.I)
_SHOT_V = re.compile(r"^(?P<shot>.+?)_v(?P<v>\d{3,})_(?P<name>.+)\.(?P<ext>json|usda|usdc|usd)$", re.I)
_VDIR = re.compile(r"^v(\d{3,})$", re.I)


def scene_versions(path):
    """Every version of the scene file at *path*, as ``[(version, path)]``, oldest first.

    The export rules number a saved scene two ways (export_rules.target): beside
    each other, ``<name>_v003.json``, or in a shot, ``.../v003/<shot>_v003_<name>.json``
    with a folder per version. A file named neither way has one version: itself.
    """
    path = os.path.abspath(path)
    folder, base = os.path.split(path)
    shot = _SHOT_V.match(base)
    if shot and _VDIR.match(os.path.basename(folder)):
        root = os.path.dirname(folder)
        want = re.compile(re.escape(shot.group("shot")) + r"_v(\d{3,})_" + re.escape(shot.group("name"))
                          + r"\.(?:json|usda|usdc|usd)$", re.I)
        found = []
        try:
            for vdir in os.listdir(root):
                if not _VDIR.match(vdir):
                    continue
                d = os.path.join(root, vdir)
                try:
                    names = os.listdir(d)
                except OSError:
                    continue
                for n in names:
                    m = want.match(n)
                    if m and os.path.isfile(os.path.join(d, n)):
                        found.append((int(m.group(1)), os.path.join(d, n)))
        except OSError:
            pass
        if found:
            return sorted(found)
    plain = _PLAIN_V.match(base)
    if plain:
        want = re.compile(re.escape(plain.group("name")) + r"_v(\d{3,})\.(?:json|usda|usdc|usd)$", re.I)
        found = []
        try:
            for n in os.listdir(folder):
                m = want.match(n)
                if m and os.path.isfile(os.path.join(folder, n)):
                    found.append((int(m.group(1)), os.path.join(folder, n)))
        except OSError:
            pass
        if found:
            return sorted(found)
    return [(None, path)] if os.path.isfile(path) else []


def scene_target(path, new_version):
    """Continue the opened file's numbering, even after changing canvas or shot."""
    folder, base = os.path.split(path)
    shot = _SHOT_V.match(base) if _VDIR.match(os.path.basename(folder)) else None
    match = shot or _PLAIN_V.match(base)
    version = int(match["v"]) if match else None
    if new_version:
        stem, ext = os.path.splitext(base)
        series = path if match else os.path.join(folder, f"{stem}_v001{ext}")
        version = max((v or 0 for v, _ in scene_versions(series)), default=0) + 1
        if shot:
            folder = os.path.join(os.path.dirname(folder), f"v{version:03d}")
            base = f"{shot['shot']}_v{version:03d}_{shot['name']}{ext}"
        else:
            base = f"{match['name'] if match else stem}_v{version:03d}{ext}"
        path = os.path.join(folder, base)
    return {"path": path, "version": version, "relative": path}


def write_scene(path, writer, *args):
    """Build beside the destination so relative payloads resolve and failures leave it intact."""
    temp = os.path.join(os.path.dirname(path), f".{uuid.uuid4().hex}{os.path.splitext(path)[1]}")
    try:
        result = writer(temp, *args)
        os.replace(temp, path)
        return result
    finally:
        if os.path.exists(temp):
            os.remove(temp)


def resolve_reference(path, follow="latest"):
    """The file a reference reads: the newest version of *path*'s scene when
    *follow* is "latest", else *path* itself. ``{"path", "version", "mtime"}``,
    or None when there is no such file."""
    path = os.path.abspath(path)
    if follow == "latest":
        versions = scene_versions(path)
        if versions:
            version, path = versions[-1]
        else:
            version = None
    else:
        m = _SHOT_V.match(os.path.basename(path)) or _PLAIN_V.match(os.path.basename(path))
        version = int(m.group("v")) if m else None
    if not os.path.isfile(path):
        return None
    return {"path": path, "version": version, "mtime": os.path.getmtime(path)}


def save_scene(name, scene):
    """Write a scene as JSON. `scene` is already-parsed data, not a string."""
    os.makedirs(scenes_dir(), exist_ok=True)
    path = scene_path(name)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(scene, fh, indent=1)
    return path


def load_scene(name):
    with open(scene_path(name), "r", encoding="utf-8") as fh:
        return json.load(fh)


def video_path(name, fmt="mp4"):
    """The rendered shot itself: output/previz/<name>.<fmt>."""
    fmt = fmt if fmt in VIDEO_FORMATS else "mp4"
    return os.path.join(renders_dir(), f"{_safe_name(name)}.{fmt}")


def _pointer(name):
    return os.path.join(renders_dir(), f"{_safe_name(name)}.latest.json")


def note_render(name, path=None, folder=None, stem=None):
    """Remember where the finished take of `name` was put (see the module's
    notes): a clip's path, or a sequence's folder and the stem of its frames."""
    note = {"path": path} if path else {"folder": folder, "stem": stem}
    os.makedirs(renders_dir(), exist_ok=True)
    with open(_pointer(name), "w", encoding="utf-8") as fh:
        json.dump(note, fh)


def latest_render(name):
    """What :func:`note_render` wrote, if what it names is still there and still
    inside the output folder - a note is a file, and files get edited."""
    try:
        with open(_pointer(name), "r", encoding="utf-8") as fh:
            note = json.load(fh)
    except (OSError, ValueError):
        return None
    if not isinstance(note, dict):
        return None
    root = os.path.abspath(folder_paths.get_output_directory())
    where = note.get("path") or note.get("folder")
    if not isinstance(where, str):
        return None
    where = os.path.abspath(where)
    try:
        if os.path.commonpath([root, where]) != root:
            return None
    except ValueError:
        return None
    if note.get("path"):
        return {"path": where} if os.path.isfile(where) else None
    if not isinstance(note.get("stem"), str) or not os.path.isdir(where):
        return None
    return {"folder": where, "stem": note["stem"]}


def _noted_frames(note):
    """The frames of a take kept as stills, in order."""
    pattern = re.compile(r"^" + re.escape(note["stem"]) + r"\.(\d+)\.png$", re.I)
    numbered = []
    try:
        names = os.listdir(note["folder"])
    except OSError:
        return []
    for n in names:
        m = pattern.match(n)
        if m:
            numbered.append((int(m.group(1)), os.path.join(note["folder"], n)))
    numbered.sort()
    return [p for _i, p in numbered]


def existing_video(name):
    """Whichever clip a take of `name` was encoded into, or None."""
    note = latest_render(name)
    if note and note.get("path"):
        return note["path"]
    for fmt in VIDEO_FORMATS:
        path = video_path(name, fmt)
        if os.path.isfile(path):
            return path
    return None


class RenderTake:
    """A version reserved by the first uploaded frame, scoped to one render."""

    def __init__(self, name, fmt, context, first):
        from . import export_rules
        self.name, self.fmt = name, fmt
        self.first = self.next_index = first
        self.token = uuid.uuid4().hex
        output = folder_paths.get_output_directory()
        if fmt == "png":
            self.target = export_rules.sequence_target("frame", name, fmt, output, context)
            self.stem = self.target["stem"]
        elif fmt in VIDEO_FORMATS:
            self.target = export_rules.target("video", name, fmt, output, context)
            # The versioned stem also reserves the number for concurrent exports.
            self.stem = os.path.splitext(os.path.basename(self.target["path"]))[0] + ".frames-" + self.token
        else:
            raise ValueError("unknown render format")

    def frame(self, index):
        return os.path.join(self.target["folder"], f"{self.stem}.{index:04d}.png")

    def paths(self):
        return [self.frame(i) for i in range(self.first, self.next_index)]


def frame_path(name, index):
    return os.path.join(renders_dir(name), f"frame_{int(index):04d}.png")


def _clear_frames(name):
    """Drop the loose frames of `name`. Only ever removes `frame_####.png`."""
    folder = renders_dir(name)
    removed = 0
    try:
        names = os.listdir(folder)
    except OSError:
        return 0
    for n in names:
        if not FRAME_RE.match(n):
            continue
        try:
            os.remove(os.path.join(folder, n))
            removed += 1
        except OSError:
            continue
    return removed


def clear_render(name):
    """Drop everything a previous take of `name` left behind — its frames and
    its mp4 alike. A take is cleared before the new one starts uploading, so a
    shorter take can't leave a tail of stale frames behind it, and a take kept
    as stills isn't read back as the clip an earlier take encoded."""
    removed = _clear_frames(name)
    for fmt in VIDEO_FORMATS:
        try:
            os.remove(video_path(name, fmt))
            removed += 1
        except OSError:
            pass
    # A take put away as a version stays where it is - it is an export, and an
    # export is never written over. Only the note that it is the latest goes.
    try:
        os.remove(_pointer(name))
    except OSError:
        pass
    return removed


def render_frames(name):
    """The rendered frames of `name`, in order: the ones still in the working
    folder (a take that was stopped, or one from before takes were put away),
    else the take that was kept as stills."""
    loose = _working_frames(name)
    if loose:
        return loose
    note = latest_render(name)
    return _noted_frames(note) if note and note.get("folder") else []


def _working_frames(name):
    folder = renders_dir(name)
    try:
        names = os.listdir(folder)
    except OSError:
        return []
    numbered = []
    for n in names:
        m = FRAME_RE.match(n)
        if m:
            numbered.append((int(m.group(1)), os.path.join(folder, n)))
    numbered.sort()
    return [p for _i, p in numbered]


def publish_frames(name, seq):
    """Move a take kept as stills out of the working folder to where the rule
    puts it (`seq`: export_rules.sequence_target), keeping each frame's number.
    Returns the new paths."""
    from . import export_rules
    moved = []
    folder = renders_dir(name)
    try:
        names = os.listdir(folder)
    except OSError:
        names = []
    numbered = sorted((int(m.group(1)), n) for n, m in ((n, FRAME_RE.match(n)) for n in names) if m)
    if not numbered:
        raise ValueError("there are no rendered frames to keep")
    os.makedirs(seq["folder"], exist_ok=True)
    for index, n in numbered:
        dst = export_rules.sequence_frame(seq, index)
        os.replace(os.path.join(folder, n), dst)
        moved.append(dst)
    try:
        os.rmdir(folder)
    except OSError:
        pass
    note_render(name, folder=seq["folder"], stem=seq["stem"])
    return moved


def encode_render(name, fps=24.0, fmt="mp4", quality="high", codec=None, out=None, paths=None):
    """Turn the uploaded frames of `name` into a clip: at `out` when the caller
    has decided where (the export rule), else output/previz/<name>.<fmt>.

    `fmt` is one of VIDEO_FORMATS (mp4 and mov are H.264, webm is VP9) and
    `quality` one of VIDEO_QUALITY's names.

    The frames are removed afterwards: the clip is the deliverable, and leaving
    both behind would double the disk cost of every take. Raises with a readable
    message when this install has no encoder.
    """
    legacy = paths is None
    if legacy:
        paths = _working_frames(name)
    if not paths:
        raise ValueError("there are no rendered frames to encode")

    import numpy as np
    from PIL import Image
    from . import comp_io, export_rules

    fmt = fmt if fmt in VIDEO_FORMATS else "mp4"
    placed = bool(out)
    out = out or video_path(name, fmt)
    # Legacy MOV requests without an explicit codec use H.264.
    how = export_rules.video_settings(fmt, codec or "h264", quality)
    writer = None
    try:
        for path in paths:
            with Image.open(path) as im:
                if writer is None:
                    w, h = im.size
                    writer = comp_io.VideoWriter(out, how, float(fps or 24), w + w % 2, h + h % 2)
                elif im.size != (w, h):
                    raise ValueError(f"the rendered frames are not all {w}x{h}")
                rgb = np.asarray(im.convert("RGB"))
                if w % 2 or h % 2:
                    rgb = np.pad(rgb, ((0, h % 2), (0, w % 2), (0, 0)), mode="edge")
                writer.add_rgb8(rgb)
        writer.close()
    except Exception as e:
        if writer is not None:
            writer.close(keep=False)
        raise ValueError(f"could not encode the shot ({e}). Frames kept in {os.path.dirname(paths[0])}.") from e

    # Only remove files belonging to this take, never unrelated PNGs in the export folder.
    for path in paths:
        try:
            os.remove(path)
        except OSError:
            pass
    if legacy:
        for other in VIDEO_FORMATS:
            if other != fmt:
                try:
                    os.remove(video_path(name, other))
                except OSError:
                    pass
        try:
            os.rmdir(renders_dir(name))
        except OSError:
            pass
    if placed:
        note_render(name, path=out)
    return out


def load_render_video(name):
    """The rendered clip as an IMAGE tensor [N,H,W,3], or None when there isn't
    one. Decoded with whatever this install has, like the rest of the viewer."""
    path = existing_video(name)
    if not path:
        return None
    import numpy as np
    import torch

    try:
        import av
        with av.open(path) as container:
            frames = [frame.to_ndarray(format="rgb24") for frame in container.decode(video=0)]
    except Exception:
        frames = []
    if not frames:
        try:
            import cv2
            cap = cv2.VideoCapture(path)
            try:
                while True:
                    ok, bgr = cap.read()
                    if not ok:
                        break
                    frames.append(bgr[:, :, ::-1].copy())
            finally:
                cap.release()
        except Exception:
            frames = []
    if not frames:
        raise ValueError(f"{os.path.basename(path)} is there but nothing on this "
                         f"install could decode it (PyAV / OpenCV)")
    stacked = np.stack(frames).astype(np.float32) / 255.0
    return torch.from_numpy(stacked)


def load_render(name):
    """The rendered shot as an IMAGE tensor [N,H,W,3], or None when there is
    nothing rendered yet.

    The mp4 is what a render asked for as a clip leaves behind; a folder of
    frames is what a render asked for as PNG stills leaves, and what an
    interrupted take leaves before it could be encoded. Either reads back, and
    only one of the two can be there — a new take clears the other."""
    video = load_render_video(name)
    if video is not None:
        return video
    paths = render_frames(name)
    if not paths:
        return None
    import numpy as np
    import torch
    from PIL import Image

    frames = []
    size = None
    for p in paths:
        with Image.open(p) as im:
            im = im.convert("RGB")
            if size is None:
                size = im.size
            elif im.size != size:
                raise ValueError(
                    f"the rendered frames in {os.path.basename(os.path.dirname(p))} are not all "
                    f"{size[0]}x{size[1]} — render the shot again to replace them")
            frames.append(np.asarray(im, dtype=np.float32) / 255.0)
    return torch.from_numpy(np.stack(frames))

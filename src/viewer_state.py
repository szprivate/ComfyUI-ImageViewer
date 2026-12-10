"""The viewer's saved state (History groups and items, tabs, layout) as a file in ComfyUI's user folder.

The page kept it only in the browser's localStorage, which belongs to the page's ORIGIN (scheme, host
and port). A launcher that starts ComfyUI on another port, or opens it in a fresh browser profile,
gives the page an empty store, and the History came back empty after every restart (Sebastian
2026-12-03, ComfyUI started through a launcher on a Mac). The page now also writes its state here and
reads it back at start, taking whichever copy is newer (`savedAt`).

Where: <ComfyUI user directory>/<user>/imageviewer/viewer_state.json (`default` unless ComfyUI runs
with several users). A launcher that hands each project its own --user-directory therefore gets a
History per project.

Writes are atomic (a temp file in the same folder, then os.replace), the copy before is kept as
viewer_state.prev.json, and a read falls back to it when the file is missing or broken.

Per context (Sebastian 2026-12-10): when the workflow holds an AYON Context node or an agentY context
node, the page names that context (`context`, e.g. "ayon:proj|/03_sequences/spec/spec_0210|comp" or
"agenty:characters|male lead") and its state goes to its own file in the SAME folder:
viewer_state.<readable part>-<hash>.json (+ .prev.json). The readable part is only for people looking
in the folder; the hash of the whole key keeps two contexts that clean up alike apart. Without a
context the shared viewer_state.json is used, as before; it is never removed or merged by a context.
"""

import hashlib

import json
import os
import re
import threading

FILE = "viewer_state.json"
PREV = "viewer_state.prev.json"
FOLDER = "imageviewer"
MAX_BYTES = 64 * 1024 * 1024       # a History of thousands of items is a few MB; this is only a fence
_SAFE_USER = re.compile(r"^[A-Za-z0-9_.\-]{1,120}$")
MAX_CONTEXT = 500                  # characters of a context key

_lock = threading.Lock()


def folder(user_root, user="default"):
    """The state's folder for `user` under ComfyUI's user directory `user_root`."""
    user = str(user or "default")
    if not _SAFE_USER.match(user) or user in (".", ".."):
        raise ValueError("not a user name")
    return os.path.join(os.path.abspath(user_root), user, FOLDER)


def names(context=None):
    """(file, copy before) for a context key, or the shared ones for none. Raises ValueError."""
    if context is None or context == "":
        return FILE, PREV
    if not isinstance(context, str) or len(context) > MAX_CONTEXT or any(ord(c) < 32 for c in context):
        raise ValueError("not a context")
    readable = re.sub(r"[^A-Za-z0-9_-]+", "_", context).strip("_")
    readable = re.sub(r"_+", "_", readable)[:60].strip("_") or "context"
    digest = hashlib.sha1(context.encode("utf-8")).hexdigest()[:10]
    stem = f"viewer_state.{readable}-{digest}"
    return f"{stem}.json", f"{stem}.prev.json"


def _read(path):
    with open(path, "rb") as fh:
        raw = fh.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError("too big")
    data = json.loads(raw.decode("utf-8"))
    if not isinstance(data, dict):
        raise ValueError("not an object")
    return raw.decode("utf-8")


def load(where, context=None):
    """The saved state as JSON text, or None. Falls back to the copy before when the file is broken.
    `context`: a context key (see names) for that context's own file."""
    files = names(context)
    with _lock:
        for name in files:
            path = os.path.join(where, name)
            try:
                return _read(path)
            except FileNotFoundError:
                continue
            except Exception as e:
                print(f"[ImageViewer] could not read the viewer state {path}: {e}")
                continue
    return None


def check(text):
    """The page's JSON text, checked: an object with a version. Raises ValueError."""
    if not isinstance(text, str) or not text:
        raise ValueError("empty")
    if len(text.encode("utf-8")) > MAX_BYTES:
        raise ValueError(f"the state is over {MAX_BYTES // (1024 * 1024)} MB")
    try:
        data = json.loads(text)
    except Exception as e:
        raise ValueError(f"not JSON: {e}")
    if not isinstance(data, dict) or "version" not in data:
        raise ValueError("not a viewer state")
    return data


def save(where, text, context=None):
    """Write the page's state (JSON text) atomically; the file before becomes the .prev.json.
    `context`: a context key (see names) for that context's own file. Returns the file's path."""
    check(text)
    file, prev = names(context)
    with _lock:
        os.makedirs(where, exist_ok=True)
        path = os.path.join(where, file)
        tmp = os.path.join(where, f".{file}.{os.getpid()}.{threading.get_ident()}.tmp")
        try:
            with open(tmp, "w", encoding="utf-8") as fh:
                fh.write(text)
                fh.flush()
                try:
                    os.fsync(fh.fileno())
                except OSError:
                    pass
            if os.path.isfile(path):
                try:
                    os.replace(path, os.path.join(where, prev))
                except OSError:
                    pass
            os.replace(tmp, path)
        finally:
            if os.path.exists(tmp):
                try:
                    os.remove(tmp)
                except OSError:
                    pass
    return path


def write_export(path, text):
    """An exported copy of the state (the export rule chose `path`, a new file): the same JSON,
    indented so it reads. Never over a file that is there."""
    data = check(text)
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "x", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    return path

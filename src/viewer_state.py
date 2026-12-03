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
"""

import json
import os
import re
import threading

FILE = "viewer_state.json"
PREV = "viewer_state.prev.json"
FOLDER = "imageviewer"
MAX_BYTES = 64 * 1024 * 1024       # a History of thousands of items is a few MB; this is only a fence
_SAFE_USER = re.compile(r"^[A-Za-z0-9_.\-]{1,120}$")

_lock = threading.Lock()


def folder(user_root, user="default"):
    """The state's folder for `user` under ComfyUI's user directory `user_root`."""
    user = str(user or "default")
    if not _SAFE_USER.match(user) or user in (".", ".."):
        raise ValueError("not a user name")
    return os.path.join(os.path.abspath(user_root), user, FOLDER)


def _read(path):
    with open(path, "rb") as fh:
        raw = fh.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError("too big")
    data = json.loads(raw.decode("utf-8"))
    if not isinstance(data, dict):
        raise ValueError("not an object")
    return raw.decode("utf-8")


def load(where):
    """The saved state as JSON text, or None. Falls back to the copy before when the file is broken."""
    with _lock:
        for name in (FILE, PREV):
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


def save(where, text):
    """Write the page's state (JSON text) atomically; the file before becomes viewer_state.prev.json.
    Returns the file's path."""
    check(text)
    with _lock:
        os.makedirs(where, exist_ok=True)
        path = os.path.join(where, FILE)
        tmp = os.path.join(where, f".{FILE}.{os.getpid()}.{threading.get_ident()}.tmp")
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
                    os.replace(path, os.path.join(where, PREV))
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

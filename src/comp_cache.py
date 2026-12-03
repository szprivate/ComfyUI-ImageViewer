"""The Cache node's disk: frames a comp's Cache node keeps, on the ComfyUI machine.

The page makes the pictures (the preview is drawn there) and keeps them in memory
(js/imageViewer_compCache.js); a Cache node set to "disk" also sends each frame here,
so it outlives a reload and holds more than the page's memory. A frame is an opaque
block of bytes the page packed (a small JSON head, then half or float numbers); this
module only stores, lists and hands them back.

Where: ``~/.comfyui_image_viewer/comp_cache`` (per OS user, like the settings: ComfyUI
empties its own temp folder at every start), or the folder named by
``IMAGE_VIEWER_COMP_CACHE``. One folder per key (a node's frames as its inputs are,
named by the page as ``c<hash>``), one file per frame, ``<frame>.cf``. At most
``IMAGE_VIEWER_COMP_CACHE_GB`` (default 10) are kept: the keys used longest ago go first.

Routes (comp_routes.register):
    GET    /imageviewer/comp_cache?key=            {frames: [...], bytes}
    GET    /imageviewer/comp_cache?key=&frame=     the frame's bytes (404 when not kept)
    POST   /imageviewer/comp_cache?key=&frame=     keep the body (application/octet-stream, same origin)
    DELETE /imageviewer/comp_cache?key=            forget the key's frames (same origin)
"""
import os
import re
import shutil
import threading
import time

try:
    from .legacy_names import user_dir as _user_dir
except ImportError:  # loaded on its own (tests)
    from legacy_names import user_dir as _user_dir

DIR_ENV = "IMAGE_VIEWER_COMP_CACHE"
GB_ENV = "IMAGE_VIEWER_COMP_CACHE_GB"
DEFAULT_GB = 10
SUFFIX = ".cf"
# A frame is at most this big (a 8K picture as float with a few extra channels); anything larger is refused.
MAX_FRAME_BYTES = 1024 * 1024 * 1024
_KEY = re.compile(r"^c[0-9a-z]{1,40}$")
_lock = threading.Lock()
_since_trim = 0


def root():
    """The cache's folder (not made here)."""
    custom = os.environ.get(DIR_ENV)
    if custom:
        return os.path.abspath(os.path.expandvars(os.path.expanduser(custom)))
    return os.path.join(_user_dir(), "comp_cache")


def limit_bytes():
    try:
        gb = float(os.environ.get(GB_ENV) or DEFAULT_GB)
    except ValueError:
        gb = DEFAULT_GB
    return int(max(0.1, gb) * 1024 ** 3)


def clean_key(key):
    """The key as a folder name, or None when it is not one the page makes (no paths, no dots)."""
    key = str(key or "").strip()
    return key if _KEY.match(key) else None


def clean_frame(frame):
    try:
        f = int(str(frame))
    except (TypeError, ValueError):
        return None
    return f if -10_000_000 <= f <= 10_000_000 else None


def _dir(key):
    return os.path.join(root(), key)


def _file(key, f):
    return os.path.join(_dir(key), f"{f}{SUFFIX}")


def frames(key):
    """The frames kept under key, sorted, and their bytes."""
    d = _dir(key)
    out, size = [], 0
    try:
        names = os.listdir(d)
    except OSError:
        return [], 0
    for name in names:
        if not name.endswith(SUFFIX):
            continue
        f = clean_frame(name[: -len(SUFFIX)])
        if f is None:
            continue
        out.append(f)
        try:
            size += os.path.getsize(os.path.join(d, name))
        except OSError:
            pass
    try:
        os.utime(d)   # used: the trim keeps it longer
    except OSError:
        pass
    return sorted(out), size


def read(key, f):
    """The bytes of frame f, or None."""
    try:
        with open(_file(key, f), "rb") as fh:
            return fh.read()
    except OSError:
        return None


def write(key, f, data):
    """Keep `data` as frame f of key (written whole, then moved into place)."""
    global _since_trim
    if not data or len(data) > MAX_FRAME_BYTES:
        raise ValueError("a frame must be between 1 byte and 1 GB")
    d = _dir(key)
    os.makedirs(d, exist_ok=True)
    tmp = os.path.join(d, f".{f}.{os.getpid()}.{threading.get_ident()}.part")
    with open(tmp, "wb") as fh:
        fh.write(data)
    os.replace(tmp, _file(key, f))
    try:
        os.utime(d)
    except OSError:
        pass
    with _lock:
        _since_trim += len(data)
        due = _since_trim > limit_bytes() // 20
        if due:
            _since_trim = 0
    if due:
        trim()


def clear(key):
    shutil.rmtree(_dir(key), ignore_errors=True)


def trim(limit=None):
    """Drop whole keys, the least recently used first, until the cache is within `limit` bytes."""
    limit = limit_bytes() if limit is None else limit
    base = root()
    try:
        keys = [k for k in os.listdir(base) if clean_key(k)]
    except OSError:
        return 0
    info = []
    total = 0
    for k in keys:
        d = os.path.join(base, k)
        size = 0
        try:
            for name in os.listdir(d):
                try:
                    size += os.path.getsize(os.path.join(d, name))
                except OSError:
                    pass
            used = os.path.getmtime(d)
        except OSError:
            continue
        info.append((used, k, size))
        total += size
    dropped = 0
    for used, k, size in sorted(info):
        if total <= limit:
            break
        clear(k)
        total -= size
        dropped += 1
    return dropped


def register(add, web, path_access, prefixes=("/imageviewer", "/api/imageviewer")):
    """The routes, through ``add(method, path, handler)``."""
    import asyncio

    def off(fn, *a):
        return asyncio.get_running_loop().run_in_executor(None, lambda: fn(*a))

    def args(request):
        key = clean_key(request.query.get("key"))
        if not key:
            raise web.HTTPBadRequest(text="key: not a cache key")
        raw = request.query.get("frame")
        f = None if raw is None else clean_frame(raw)
        if raw is not None and f is None:
            raise web.HTTPBadRequest(text="frame: not a whole number")
        return key, f

    async def get(request):
        key, f = args(request)
        if f is None:
            fr, size = await off(frames, key)
            return web.json_response({"frames": fr, "bytes": size}, headers={"Cache-Control": "no-store"})
        data = await off(read, key, f)
        if data is None:
            return web.json_response({"error": "not kept"}, status=404)
        return web.Response(body=data, content_type="application/octet-stream", headers={"Cache-Control": "no-store"})

    async def post(request):
        ok, why = path_access.same_origin(request, "application/octet-stream")
        if not ok:
            raise web.HTTPForbidden(text=why)
        key, f = args(request)
        if f is None:
            raise web.HTTPBadRequest(text="frame: missing")
        if (request.content_length or 0) > MAX_FRAME_BYTES:
            raise web.HTTPRequestEntityTooLarge(max_size=MAX_FRAME_BYTES, actual_size=request.content_length)
        data = await request.read()
        try:
            await off(write, key, f, data)
        except (OSError, ValueError) as e:
            return web.json_response({"error": str(e)}, status=400)
        return web.json_response({"ok": True, "t": time.time()})

    async def delete(request):
        ok, why = path_access.same_origin(request, None)
        if not ok:
            raise web.HTTPForbidden(text=why)
        key, _ = args(request)
        await off(clear, key)
        return web.json_response({"ok": True})

    for prefix in prefixes:
        add("GET", f"{prefix}/comp_cache", get)
        add("POST", f"{prefix}/comp_cache", post)
        add("DELETE", f"{prefix}/comp_cache", delete)

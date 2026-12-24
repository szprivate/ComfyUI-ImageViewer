"""Optional, serial Blender jobs. Only server-owned scripts and output paths."""
import asyncio
import ipaddress
from urllib.parse import urlsplit
from datetime import datetime
import atexit
import subprocess
import json
import os
from pathlib import Path
import shutil
import re
import sys
import tempfile

WORKER = Path(__file__).with_name("blender_worker.py")
LIVE = Path.home() / ".imageviewer" / "live.blend"
SCENES = LIVE.parent / "scenes"
LOCK = asyncio.Lock()
OUTPUT = {"cycles": "frame.png", "eevee": "frame.png", "blend": "scene.blend",
          "live": "scene.blend", "unwrap": "result.json", "smooth": "result.json",
          "inflate": "result.json", "remesh": "result.json", "ao": "result.json"}


OUTPUT.update({op: "result.json" for op in (
    "solve", "stack", "sockets", "assets", "asset", "return", "normal", "diffuse", "cloth", "soft", "rigid")})
OUTPUT["read_material"] = "result.json"
OUTPUT["shader_catalog"] = "result.json"
OUTPUT["shader_preview"] = "frame.png"
OUTPUT["exr"] = "frame.exr"
SESSION = None
IDLE = None


def stop():
    global SESSION, IDLE
    if IDLE:
        IDLE.cancel()
        IDLE = None
    if SESSION:
        SESSION.stdin.close()
        if SESSION.poll() is None:
            SESSION.kill()
        SESSION.wait()
        SESSION = None


atexit.register(stop)


async def execute(binary, root, keep):
    global SESSION, IDLE
    if IDLE:
        IDLE.cancel()
    if SESSION is None or SESSION.poll() is not None or SESSION.args[0] != binary:
        stop()
        SESSION = subprocess.Popen(
            [binary, "-b", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
             "--python", str(WORKER.with_name("blender_session.py").resolve())],
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        SESSION.stdin.write((json.dumps(str(root)) + "\n").encode())
        SESSION.stdin.flush()
        marker = root / "finished"
        while not marker.exists() or not marker.stat().st_size:
            if SESSION.poll() is not None:
                raise RuntimeError("Blender exited unexpectedly")
            await asyncio.sleep(.05)
        if marker.read_text() != "ok":
            raise RuntimeError("Blender could not evaluate this job")
    except BaseException:
        stop()
        raise
    if keep:
        IDLE = asyncio.get_running_loop().call_later(90, stop)
    else:
        stop()


def executable():
    configured = os.getenv("IMAGEVIEWER_BLENDER")
    if configured is not None:
        return shutil.which(os.path.expanduser(configured)) if configured else None
    binary = shutil.which("blender")
    if binary:
        return binary
    for candidate in install_paths():
        binary = shutil.which(str(candidate))
        if binary:
            return binary
    return None


def install_paths():
    if sys.platform == "win32":
        root = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Blender Foundation"
        def version(path):
            return tuple(map(int, re.findall(r"[0-9]+", path.name)))
        for folder in sorted(root.glob("Blender *"), key=version, reverse=True):
            yield folder / "blender.exe"
    elif sys.platform == "darwin":
        for folder in (Path("/Applications"), Path.home() / "Applications"):
            yield folder / "Blender.app/Contents/MacOS/Blender"
    else:
        for folder in ("/usr/bin", "/usr/local/bin", "/snap/bin", "/opt/blender"):
            yield Path(folder) / "blender"


def missing_reason():
    if os.getenv("IMAGEVIEWER_BLENDER") == "":
        return "Blender is disabled. Unset IMAGEVIEWER_BLENDER on the ComfyUI host and restart ComfyUI."
    reason = ("IMAGEVIEWER_BLENDER does not point to a runnable executable." if "IMAGEVIEWER_BLENDER" in os.environ
              else "Blender was not found on the ComfyUI host.")
    return reason + " Set IMAGEVIEWER_BLENDER to the full executable path and restart ComfyUI."


def scene_files():
    return {p.name: p for p in sorted(SCENES.glob("*.blend"), key=lambda p: p.name, reverse=True)
            if not p.is_symlink() and p.is_file()}


def local_request(request):
    try:
        origin = request.headers.get("Origin")
        return (ipaddress.ip_address(request.remote).is_loopback
                and urlsplit("//" + request.host).hostname in ("localhost", "127.0.0.1", "::1")
                and (not origin or urlsplit(origin).netloc == request.host))
    except (ValueError, TypeError):
        return False


async def open_scene(job, geometry=None):
    binary = executable()
    if not binary:
        raise RuntimeError(missing_reason())
    data = await run(dict(job, op="blend"), geometry)
    SCENES.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = SCENES / datetime.now().strftime("Scene-%Y%m%d-%H%M%S-%f.blend")
    with path.open("xb") as dest:
        dest.write(data)
    subprocess.Popen([binary, "--disable-autoexec", str(path)], stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    return path.name


async def run(job, geometry=None):
    binary = executable()
    if not binary:
        raise RuntimeError(missing_reason())
    op = job["op"]
    name = OUTPUT[op]
    if op == "read_material":
        path = scene_files().get(job.get("file"))
        if not path:
            raise RuntimeError("Scene missing. Refresh the list.")
        job = dict(job, file=str(path))
    if op in ("asset", "assets", "sockets", "diffuse") and not os.getenv("IMAGEVIEWER_BLENDER_LIBRARY"):
        raise RuntimeError("Set IMAGEVIEWER_BLENDER_LIBRARY to a trusted .blend on the ComfyUI host.")
    if op == "return":
        path = LIVE.with_name("return.json")
        if not path.is_file():
            raise RuntimeError("Run Send to Image Viewer in Blender first.")
        return path.read_bytes()
    if LOCK.locked():
        raise RuntimeError("Blender busy")
    async with LOCK:
        with tempfile.TemporaryDirectory(prefix="viewer-blender-") as directory:
            root = Path(directory)
            if geometry is not None:
                geometry.replace(root / "geometry.bin")
            (root / "job.json").write_text(json.dumps(job, allow_nan=False), encoding="utf8")
            await asyncio.wait_for(execute(binary, root, job.get("keep", True)), 600)
            if not (root / name).is_file():
                raise RuntimeError("Blender failed to process this scene or engine")
            if op == "read_material":
                result = json.loads((root / name).read_bytes())
                if "error" in result:
                    raise RuntimeError(result["error"])
            if op == "live":
                LIVE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(dir=LIVE.parent, delete=False) as tmp:
                    with (root / name).open("rb") as src:
                        shutil.copyfileobj(src, tmp)
                os.replace(tmp.name, LIVE)
                return b'{}'
            return (root / name).read_bytes()


def comp_file(data):
    """Keep the original multilayer file. Provide conventional RGBA reads for Comp."""
    import folder_paths
    dest = Path(folder_paths.get_output_directory()) / "blender"
    dest.mkdir(parents=True, exist_ok=True)
    directory = Path(tempfile.mkdtemp(dir=dest, prefix="passes_"))
    path = directory / "Multilayer.exr"
    path.write_bytes(data)
    files = {}
    try:
        import OpenEXR
        import numpy as np
        with OpenEXR.File(str(path), separate_channels=True) as src:
            channels = {k: c.pixels for k, c in src.channels().items()}
            for layer, suffixes in (("Combined", "RGBA"), ("Normal", "XYZ"), ("Position", "XYZ"),
                                    ("Depth", "ZZZ"), ("UV", "UVA"), ("Vector", "XYZW"),
                                    ("AO", "RGB"), ("DiffCol", "RGB"), ("DiffDir", "RGB"),
                                    ("GlossDir", "RGB"), ("TransDir", "RGB"), ("Emit", "RGB")):
                keys = [f"ViewLayer.{layer}.{s}" for s in suffixes]
                if not all(k in channels for k in keys):
                    continue
                rgba = {c: channels[k] for c, k in zip("RGBA", keys)}
                if "A" not in rgba:
                    rgba["A"] = np.ones_like(rgba["R"])
                target = directory / (layer + ".exr")
                with OpenEXR.File({}, rgba) as output:
                    output.write(str(target))
                files[layer] = str(target)
    except (ImportError, AttributeError):
        pass
    return {"path": files.pop("Combined", str(path)), "passes": files, "multilayer": str(path)}


def workers():
    """Only admins choose destinations. Clients may select a configured slot."""
    return [s.strip().rstrip("/") for s in os.getenv("IMAGEVIEWER_BLENDER_WORKERS", "").split(",")
            if s.strip().startswith(("http://", "https://"))][:8]


async def remote_frame(job, geometry=None):
    import aiohttp
    targets = workers()
    slot = job.pop("worker")
    if type(slot) is not int or not 0 <= slot < len(targets) or job["op"] not in ("cycles", "eevee"):
        raise ValueError("Invalid render slot")
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=610)) as client:
            payload = {"json": job}
            if geometry is not None:
                form = aiohttp.FormData()
                form.add_field("manifest", json.dumps(job))
                form.add_field("geometry", geometry.open("rb"), filename="geometry.bin")
                payload = {"data": form, "headers": {"X-Viewer-Scene": "1"}}
            async with client.post(targets[slot] + "/imageviewer/blender", **payload, allow_redirects=False) as res:
                if res.status == 200 and res.content_type == "image/png":
                    data = await res.read()
                    if data.startswith(b"\x89PNG\r\n\x1a\n"):
                        return data
    except (aiohttp.ClientError, asyncio.TimeoutError):
        pass
    raise RuntimeError(f"Render worker {slot+1} unavailable")


async def handle(request):
    from aiohttp import web
    if request.method == "GET":
        if executable():
            return web.json_response({"available": True})
        return web.json_response({"available": False, "error": missing_reason()})
    if request.content_type == "multipart/form-data":
        # A plain cross-origin HTML form must not be able to submit Blender jobs.
        if request.headers.get("X-Viewer-Scene") != "1":
            raise web.HTTPForbidden()
        with tempfile.TemporaryDirectory(prefix="viewer-upload-") as directory:
            return await dispatch(request, Path(directory) / "geometry.bin")
    if request.content_type != "application/json":
        raise web.HTTPUnsupportedMediaType()
    return await dispatch(request)


async def receive_scene(request, path):
    reader = await request.multipart()
    manifest = await reader.next()
    if getattr(manifest, "name", None) != "manifest":
        raise ValueError("Missing manifest")
    job = json.loads(await manifest.read())
    if not isinstance(job, dict) or job.get("op") not in ("open_scene", "blend", "live", "cycles", "eevee", "exr"):
        raise ValueError("Invalid scene")
    if job["op"] == "open_scene" and not local_request(request):
        from aiohttp import web
        raise web.HTTPForbidden()
    part = await reader.next()
    if getattr(part, "name", None) != "geometry":
        raise ValueError("Missing geometry")
    with path.open("wb") as file:
        while chunk := await part.read_chunk(1024 * 1024):
            await asyncio.to_thread(file.write, chunk)
    return job


async def dispatch(request, geometry=None):
    from aiohttp import web
    try:
        job = await receive_scene(request, geometry) if geometry else await request.json()
        if not isinstance(job, dict):
            raise ValueError()
        if job.get("op") in ("open_scene", "scene_files", "read_material"):
            if not local_request(request):
                return web.json_response({"error": "Use local ComfyUI for Blender desktop and material access."}, status=403)
            if job["op"] == "open_scene":
                return web.json_response({"file": await open_scene(job, geometry)})
            if job["op"] == "scene_files":
                return web.json_response({"files": list(scene_files())})
        if job.get("op") == "stop":
            if LOCK.locked():
                raise RuntimeError("Blender busy")
            stop()
            return web.json_response({})
        if job.get("op") == "workers":
            return web.json_response({"count": len(workers())})
        if "worker" in job:
            return web.Response(body=await remote_frame(job, geometry), content_type="image/png")
        data = await run(job, geometry)
        if job["op"] == "exr" and job.get("comp"):
            return web.json_response(await asyncio.to_thread(comp_file, data))
        ext = OUTPUT[job["op"]].split(".")[-1]
        return web.Response(body=data, content_type={"png": "image/png", "json": "application/json",
                                                     "blend": "application/octet-stream", "exr": "image/x-exr"}[ext])
    except (ValueError, KeyError, TypeError):
        raise web.HTTPBadRequest()
    except (RuntimeError, OSError, asyncio.TimeoutError) as exc:
        return web.json_response({"error": str(exc) if isinstance(exc, RuntimeError) else "Blender unavailable or timed out"}, status=503)

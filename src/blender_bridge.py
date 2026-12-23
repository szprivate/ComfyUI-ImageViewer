"""Optional, serial Blender jobs. Only server-owned scripts and output paths."""
import asyncio
import json
import os
from pathlib import Path
import shutil
import tempfile

WORKER = Path(__file__).with_name("blender_worker.py")
LIVE = Path.home() / ".imageviewer" / "live.blend"
LOCK = asyncio.Lock()
OUTPUT = {"cycles": "frame.png", "eevee": "frame.png", "blend": "scene.blend",
          "live": "scene.blend", "unwrap": "result.json", "smooth": "result.json",
          "inflate": "result.json", "remesh": "result.json", "ao": "result.json"}


def executable():
    return shutil.which(os.environ.get("IMAGEVIEWER_BLENDER", "blender"))


async def run(job):
    binary = executable()
    if not binary:
        raise RuntimeError("Blender unavailable")
    op = job["op"]
    name = OUTPUT[op]
    if LOCK.locked():
        raise RuntimeError("Blender busy")
    async with LOCK:
        with tempfile.TemporaryDirectory(prefix="viewer-blender-") as directory:
            root = Path(directory)
            (root / "job.json").write_text(json.dumps(job, allow_nan=False), encoding="utf8")
            proc = await asyncio.create_subprocess_exec(
                binary, "-b", "--factory-startup", "--disable-autoexec",
                "--python-exit-code", "1", "--python", str(WORKER.resolve()), "--", directory,
                cwd=directory, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
            try:
                await asyncio.wait_for(proc.wait(), 600)
            finally:
                if proc.returncode is None:
                    proc.kill()
                    await proc.wait()
            if proc.returncode or not (root / name).is_file():
                raise RuntimeError("Blender failed to process this scene or engine")
            if op == "live":
                LIVE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(dir=LIVE.parent, delete=False) as tmp:
                    with (root / name).open("rb") as src:
                        shutil.copyfileobj(src, tmp)
                os.replace(tmp.name, LIVE)
                return b'{}'
            return (root / name).read_bytes()


async def handle(request):
    from aiohttp import web
    if request.method == "GET":
        return web.json_response({"available": bool(executable())})
    if request.content_type != "application/json":
        raise web.HTTPUnsupportedMediaType()
    try:
        job = await request.json()
        data = await run(job)
        ext = OUTPUT[job["op"]].split(".")[-1]
        return web.Response(body=data, content_type={"png": "image/png", "json": "application/json",
                                                     "blend": "application/octet-stream"}[ext])
    except (ValueError, KeyError, TypeError):
        raise web.HTTPBadRequest()
    except (RuntimeError, OSError, asyncio.TimeoutError) as exc:
        return web.json_response({"error": str(exc) if isinstance(exc, RuntimeError) else "Blender unavailable or timed out"}, status=503)

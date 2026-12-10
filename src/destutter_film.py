"""Destutter a film file of the History (destutter.py over a film read with PyAV).

    POST /imageviewer/destutter {source: {path} | {filename, type, subfolder}, sensitivity, max_run,
                                 method, mode: "find" | "rebuild"}
        -> {text, report, path?}  (path: the mended film, in output/destutter/)

``path_access.same_origin`` JSON; the source must be a film the viewer may serve (``may_serve``). The
mended film keeps the frame count, the frame rate and the sound; it is written as the next free
``<stem>_destutter_###.<ext>`` (mp4 / mov / webm as the source was, else mp4) and never over anything.
"""
from __future__ import annotations

import os
import re

import numpy as np

from . import destutter as D

FILM_EXTS = ("mp4", "mov", "webm", "mkv", "avi", "m4v", "gif")
MAX_FRAMES = 3000
MAX_PIXELS = 4096 * 2304


def read_film(path):
    """(frames uint8 [N,H,W,3], fps, audio {waveform [C,N] float32, sample_rate} | None)."""
    import av
    frames = []
    fps = 24.0
    with av.open(path) as box:
        vs = next((s for s in box.streams if s.type == "video"), None)
        if vs is None:
            raise ValueError("the file has no picture")
        if vs.average_rate:
            fps = float(vs.average_rate)
        for f in box.decode(vs):
            if f.width * f.height > MAX_PIXELS:
                raise ValueError(f"{f.width} x {f.height} is too big to destutter here")
            frames.append(f.to_ndarray(format="rgb24"))
            if len(frames) > MAX_FRAMES:
                raise ValueError(f"longer than {MAX_FRAMES} frames")
    audio = None
    try:
        with av.open(path) as box:
            ast = next((s for s in box.streams if s.type == "audio"), None)
            if ast is not None:
                rs = av.AudioResampler(format="fltp", layout="stereo" if (ast.channels or 1) > 1 else "mono",
                                       rate=ast.rate or 48000)
                parts = []
                for af in box.decode(ast):
                    for r in rs.resample(af):
                        parts.append(r.to_ndarray())
                for r in rs.resample(None):
                    parts.append(r.to_ndarray())
                if parts:
                    audio = {"waveform": np.concatenate(parts, axis=1).astype(np.float32),
                             "sample_rate": int(ast.rate or 48000)}
    except Exception as e:  # noqa: BLE001 - the picture still comes
        print(f"[Destutter] the sound could not be read ({e}); the film is written without it")
    if not frames:
        raise ValueError("the film has no frames")
    return np.stack(frames), fps, audio


def target_path(out_dir, source):
    stem = re.sub(r"_destutter_\d{3}$", "", os.path.splitext(os.path.basename(source))[0]) or "film"
    ext = os.path.splitext(source)[1].lower().lstrip(".")
    ext = ext if ext in ("mp4", "mov", "webm") else "mp4"
    folder = os.path.join(out_dir, "destutter")
    os.makedirs(folder, exist_ok=True)
    for k in range(1, 1000):
        p = os.path.join(folder, f"{stem}_destutter_{k:03d}.{ext}")
        if not os.path.exists(p):
            return p, ext
    raise ValueError("no free name left")


def run(path, out_dir, sensitivity=D.SENSITIVITY, max_run=D.MAX_RUN, method="auto", mode="rebuild"):
    from . import file_writer as fw
    frames, fps, audio = read_film(path)
    n = len(frames)

    def get(i):
        return frames[i].astype(np.float32) / 255.0

    rebuild = mode != "find"
    swaps, rep = D.destutter(get, n, sensitivity=float(sensitivity), max_run=int(max_run),
                             method=str(method or "auto"), rebuild=rebuild)
    rep["fps"] = round(fps, 3)
    out = {"text": D.report_text(rep), "report": rep}
    if not rebuild or not swaps:
        return out
    dest, ext = target_path(out_dir, path)
    batch = np.empty(frames.shape, np.float32)
    for i in range(n):
        batch[i] = swaps[i][..., :3] if i in swaps else frames[i] / 255.0
    plan = fw.video_plan(ext, size=(frames.shape[2], frames.shape[1]))
    if audio is not None:
        audio = {"waveform": audio["waveform"][None], "sample_rate": audio["sample_rate"]}
    fw._write_video_av(batch, dest, fps, ext, plan, audio=audio)
    out["path"] = dest
    return out


def register(add, *, web, path_access, folder_paths, resolve):
    import asyncio

    def comfy_ref(ref):
        try:
            base = folder_paths.get_directory_by_type(ref.get("type") or "output")
        except Exception:  # noqa: BLE001
            base = None
        if not base:
            return None
        p = os.path.abspath(os.path.join(base, str(ref.get("subfolder") or ""), str(ref["filename"])))
        return p if path_access.within(p, base) else None

    async def h_destutter(request):
        ok, why = path_access.same_origin(request)
        if not ok:
            raise web.HTTPForbidden(text=why)
        try:
            body = await request.json()
        except Exception:  # noqa: BLE001
            body = None
        if not isinstance(body, dict):
            return web.json_response({"error": "the body must be a JSON object"}, status=400)
        src = body.get("source")
        if isinstance(src, str):
            src = {"path": src}
        path = None
        if isinstance(src, dict):
            if src.get("path"):
                path = resolve(str(src["path"]))
            elif src.get("filename"):
                path = comfy_ref(src)
        if not path or not os.path.isfile(path):
            return web.json_response({"error": "no such film"}, status=404)
        if not path_access.may_serve(path):
            return web.json_response({"error": path_access.serve_refusal(path)}, status=403)
        if os.path.splitext(path)[1].lower().lstrip(".") not in FILM_EXTS:
            return web.json_response({"error": "not a film"}, status=400)
        try:
            sens = min(1.0, max(0.0, float(body.get("sensitivity", D.SENSITIVITY))))
            max_run = min(64, max(1, int(body.get("max_run", D.MAX_RUN))))
        except (TypeError, ValueError):
            return web.json_response({"error": "sensitivity and max_run must be numbers"}, status=400)
        method = body.get("method") if body.get("method") in D.METHODS else "auto"
        mode = "find" if body.get("mode") == "find" else "rebuild"
        try:
            res = await asyncio.get_running_loop().run_in_executor(
                None, lambda: run(path, folder_paths.get_output_directory(), sens, max_run, method, mode))
        except Exception as e:  # noqa: BLE001
            return web.json_response({"error": f"{type(e).__name__}: {e}"}, status=500)
        return web.json_response(res)

    async def h_offer(_request):
        return web.json_response({"methods": list(D.METHODS), "models": D.models_installed(),
                                  "flow": "opencv" if D.has_cv2() else "numpy",
                                  "sensitivity": D.SENSITIVITY, "max_run": D.MAX_RUN})

    for method, route, h in (("POST", "destutter", h_destutter), ("GET", "destutter", h_offer)):
        add(method, "/imageviewer/" + route, h)
        add(method, "/api/imageviewer/" + route, h)

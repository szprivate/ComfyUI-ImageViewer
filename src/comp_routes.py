"""The Comp space's routes: a comp file read and saved, the pixels its Reads name (for the page's preview),
and a render of its Output by the export rule.

    GET  /imageviewer/comp?path=<x.comp.json>            -> {path, comp}
    POST /imageviewer/comp {path, comp}                  save (same_origin, the allowed folders)
    POST /imageviewer/comp_new {name?, context?, width?, height?, fps?, frames?}
                                                          a new comp file by the export rule (kind "comp")
    GET  /imageviewer/comp_source?file=&comp=            what a Read's file is: {kind, first, last, ...}
    GET  /imageviewer/comp_pixels?file=&comp=&frame=&offset=&cs=&max=
                                                          one frame of a Read: float16 premultiplied linear
                                                          RGBA, gzip; X-Comp-W / -H (sent) and -OW / -OH (the file's)
    GET  /imageviewer/comp_deep?file=&comp=&frame=&offset=
                                                          one frame of a DeepRead: counts (uint32) then samples (float32 x 6),
                                                          gzip; X-Comp-W / -H, X-Deep-Samples (comp_deep.encode)
    GET  /imageviewer/comp_camera?file=&comp=            a camera text file (.chan) read: {path, keys: [{f, t, r, vfov?}]}
    GET  /imageviewer/comp_ocio                          the OCIO config: {available, working, colorspaces, displays}
    GET  /imageviewer/comp_lut?src=&dst= | ?src=&display=&view=
                                                          a transform baked for the preview: float32 LUT, gzip;
                                                          X-Lut-Size, X-Lut-Shaper (comp_ocio.bake)
    GET  /imageviewer/comp_lut?file=&comp=                 a LUT node's file read the same way (comp_files.load_lut)
    GET / POST / DELETE /imageviewer/comp_cache?key=&frame=  the Cache nodes' frames on disk (comp_cache.py)
    GET  /imageviewer/comp_cdl?file=&comp=                 a .cc / .cdl / .ccc -> {slope, offset, power, saturation, id}
    POST /imageviewer/comp_cdl {comp, file, values, id?, overwrite?}  writes one (409 {exists} unless overwrite)
    POST /imageviewer/comp_ai {path, comp, node, frame, workflow?, graph?, tune?}
                                                          an AI node's frame as Paint's Generate workflow (comp_ai):
                                                          {job, graphs, output, ...}; 409 {missing}
    POST /imageviewer/comp_vfx {path, comp, node}         a VFX node's run (comp_vfx): clip_vfx's graphs for the page to
                                                          queue, the input prerendered first unless it is off; 409 {missing}
    POST /imageviewer/comp_vfx_finish {job, results: [{filename, subfolder, type}]}
                                                          the outputs moved beside the comp -> the node's results
    POST /imageviewer/comp_ai_place {job, image {filename, subfolder, type}}
                                                          the answer written beside the comp -> {file, frame, node}
    POST /imageviewer/comp_ai_batch {path, comp, node, frames, workflow?, graph?, tune?, models?}
                                                          a frame range as ONE prompt (comp_ai.prepare_batch):
                                                          {run, graph, outputs {frame: node}, skipped}; 409 {missing}
    POST /imageviewer/comp_ai_batch_place {run, images {frame: {filename, subfolder, type}}}
    POST /imageviewer/comp_agent {action: ai_run, path, node, first?, last?} -> {id, state: sent}: the open page runs
                                 the comp's AI node over those frames, saves the comp and reports to
                                 POST /imageviewer/comp_agent_done; GET /imageviewer/comp_agent?id= -> {state, result?}
                                                          the answers as a PNG sequence beside the comp -> {frames}
    POST /imageviewer/comp_grain {path, comp, node, frames}  a Grain / Degrain / Regrain node's grain measured at
                                                          full size (comp_grain.analyse) -> {profile, frames, width, height}
    POST /imageviewer/comp_ai_inspect {graph, name?, source?, path?}   a workflow of the user's own as a node keeps it
                                                          (comp_ai_workflow.make_custom): {custom}
    POST /imageviewer/comp_ai_custom {path, comp, node, frames, models?}   an AI node's own workflow over frames as
                                                          ONE prompt (comp_ai_workflow.prepare): {run, graph, outputs ...}
    POST /imageviewer/comp_ai_custom_place {run, images {output node: [{filename, subfolder, type}]}}
                                                          what came back, beside the comp: {frames, layers, width, height}
    POST /imageviewer/comp_ai_workflows {kind, prompt?}   an AI node's own short list of workflows (comp_ai.workflows_for):
                                                          {kind, action, workflows, choice}
    POST /imageviewer/comp_ai_models {kind, prompt?, workflow?, graph?}  (or {action, ...}: an older page)
                                                          the model files a workflow's inputs can take
    GET  /imageviewer/comp_formats - the Send to Viewer node's formats and per-format options (file_writer)
    POST /imageviewer/comp_render {path, format, options? {bit_depth, compression, quality, compress_level, codec},
                                   first_number?, padding?, first?, last?, name?, context?, display?, view?, views?}
                                                          -> {job}; GET ?job= -> its state; POST {job, cancel}.
                                                          A comp with views: one output per view, <name>_<view>
    POST /imageviewer/comp_export_nuke {path, name?, context?, bake?}
                                                          -> {job}: a .nk by the export rule (kind "comp"), the nodes
                                                          Nuke has none for baked to EXR beside it (comp_nuke);
                                                          GET ?job= -> its state; POST {job, cancel}
    POST /imageviewer/comp_write_3d {job, key, w, h, data, depth?, page?}  a Render3D frame the page drew for a job
    GET  /imageviewer/comp_3d_pending                 the 3D frames jobs no page started are waiting for
    POST /imageviewer/comp_write_plan {path, comp?, writes?, first?, last?, handles?}
                                                          the Write nodes' files, written nothing (comp_write.plan)
    POST /imageviewer/comp_write {path, writes?, first?, last?, handles?}
                                                          -> {job}: every Write writes its own files; GET / cancel
    POST /imageviewer/comp_metadata {path, comp?, node, frame}  what the image carries there (comp_write.metadata_at)
    GET  /imageviewer/comp_autosave?path= / POST {path, comp | drop}
                                                          the page's unsaved comp kept aside (comp_pipeline)
    POST /imageviewer/comp_ops {path | create, ops?}      the agent's edits (comp_api.apply), saved, the tab told
    GET  /imageviewer/comp_summary?path=                  the comp as the agent reads it
    POST /imageviewer/comp_relink {path, folder, ids?}    missing Reads looked for by name under a folder
    POST /imageviewer/comp_localise {path, ids?}          -> {job}: footage copied into input/comp_footage
    POST /imageviewer/comp_farm {path, writes?, ..., chunk, pool, group, priority, dry_run?}
                                                          the Writes as one Deadline job, relayed to agentY's
                                                          /agentY/comp_farm; dry_run answers the request + warnings
    POST /imageviewer/comp_tools {op: list | get | save | delete, ...}
                                                          the tool library (comp_tools.py)

A Read's pixels go through the same reader as the render (``comp_io.Sources``), so the preview shows what the
render will write - EXR and films included, which a browser cannot decode as floats. Everything that hands
back bytes is ``path_access.may_serve``; the comp file itself is not media and only ``is_allowed``. No route
starts a process: films are read and written by PyAV in this process.
"""
from __future__ import annotations

import base64
import gzip
import math
import os
import re
import secrets
import threading
import time

import numpy as np

from . import comp_ai
from . import comp_ai_workflow
from . import comp_vfx
from . import comp_files
from . import comp_io
from . import comp_nuke
from . import comp_track
from . import comp_write as CW
from . import deps_write as DW
from . import comp_pipeline as CP
from . import comp_model as M

MAX_JOBS = 8
WAIT_3D = 60          # seconds a Write job waits for the page to hand over a Render3D frame
WAIT_3D_ANY = 15      # seconds a job no page started waits for ANY viewer page to take its first 3D frame
WAIT_3D_MAX = 300     # the most a caller may ask for (``wait3d``: a headless page takes a while to come up)
PIXEL_MAX = 4096
DEEP_MAX = 24_000_000   # samples the preview takes from one deep frame (about 576 MB as floats)


class _Readers:
    """Readers kept between preview requests (a film is opened once), a few at a time."""

    def __init__(self, allow, keep=6):
        self.allow, self.keep = allow, keep
        self.lock = threading.Lock()
        self.by_comp = {}

    def get(self, comp_path):
        with self.lock:
            src = self.by_comp.pop(comp_path, None) or comp_io.Sources(comp_path, allow=self.allow)
            self.by_comp[comp_path] = src
            while len(self.by_comp) > self.keep:
                old = self.by_comp.pop(next(iter(self.by_comp)))
                old.close()
            return src


def register(add, *, web, path_access, export_rules, folder_paths, resolve=None, send=None):
    """Add the routes through ``add(method, path, handler)``; each under /imageviewer and /api/imageviewer."""
    import asyncio

    readers = _Readers(path_access.may_serve)
    pixel_lock = threading.Lock()
    jobs = {}

    def off(fn, *a, **k):
        return asyncio.get_running_loop().run_in_executor(None, lambda: fn(*a, **k))

    def err(e, status=400):
        return web.json_response({"error": str(e)}, status=status)

    def abspath(p):
        p = str(p or "").strip()
        if resolve and p:
            p = resolve(p) or p
        return os.path.abspath(p) if p else ""

    async def body_of(request):
        ok, why = path_access.same_origin(request)
        if not ok:
            raise web.HTTPForbidden(text=why)
        try:
            body = await request.json()
        except Exception:  # noqa: BLE001
            body = None
        if not isinstance(body, dict):
            raise web.HTTPBadRequest(text="the body must be a JSON object")
        return body

    def comp_path_ok(p):
        if not M.is_comp_path(p):
            return f"not a comp (the file name must end in {M.SUFFIX})"
        if not path_access.is_allowed(p):
            return path_access.refusal(p)
        return None

    # ── the file ─────────────────────────────────────────────────────────────

    async def get_comp(request):
        path = abspath(request.query.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403 if M.is_comp_path(path) else 400)
        if not os.path.isfile(path):
            return err("file not found", 404)
        try:
            comp = await off(comp_io.read, path)
        except (ValueError, OSError) as e:
            return err(e, 422)
        out = {"path": path, "comp": comp}
        rec = await off(CP.recovery, path)
        if rec:
            out["autosave"] = {"time": rec["time"]}
        return web.json_response(out, headers={"Cache-Control": "no-cache"})

    def record_comp_file(path, comp):
        """The comp file's dependency record: every file it reads (deps_write). Best effort."""
        try:
            DW.record([path], CW.upstream_files(M.normalize(comp)[0], path, "all")[1:], "comp", "Comp")
        except Exception:  # noqa: BLE001
            pass

    def save_with_context(path, body):
        comp = body.get("comp")
        if "context" in body:
            CW.bind_context(comp, folder_paths.get_output_directory(), body["context"])
        comp_io.write(path, comp)

    async def save_comp(request):
        body = await body_of(request)
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403 if M.is_comp_path(path) else 400)
        try:
            await off(save_with_context, path, body)
        except ValueError as e:
            return err(e, 422)
        except OSError as e:
            return err(f"not saved: {e}", 500)
        await off(record_comp_file, path, body.get("comp"))
        await off(CP.drop_autosave, path)
        return web.json_response({"ok": True, "path": path})

    def save_as_path(folder, name):
        """``<folder>/<name>.comp.json``: the name keeps no folder of its own and loses what is not a file name's."""
        stem = os.path.basename(str(name or "").strip().replace("\\", "/"))
        for end in (M.SUFFIX, ".json"):
            if stem.lower().endswith(end):
                stem = stem[: -len(end)]
        stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", stem).strip(" .")
        if not stem:
            raise ValueError("give the comp a name")
        folder = abspath(folder)
        if not folder:
            raise ValueError("give a folder")
        return os.path.join(folder, stem + M.SUFFIX)

    async def save_as(request):
        """Save as: the comp written to a new file (409 ``{exists, path}`` when one is there, unless ``overwrite``)."""
        body = await body_of(request)
        try:
            path = save_as_path(body.get("folder"), body.get("name"))
        except ValueError as e:
            return err(e)
        why = comp_path_ok(path)
        if why:
            return err(why, 403)
        if os.path.exists(path) and not body.get("overwrite"):
            return web.json_response({"error": "there is a file of that name", "exists": True, "path": path}, status=409)
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            await off(save_with_context, path, body)
        except ValueError as e:
            return err(e, 422)
        except OSError as e:
            return err(f"not saved: {e}", 500)
        await off(record_comp_file, path, body.get("comp"))
        return web.json_response({"ok": True, "path": path})

    def new_target(name, context):
        t = export_rules.target("comp", name or "comp", "json", folder_paths.get_output_directory(), context)
        path = t["path"][: -len(".json")] + M.SUFFIX
        return path, t["version"]

    async def new_comp(request):
        body = await body_of(request)
        try:
            path, version = new_target(body.get("name"), body.get("context"))
        except ValueError as e:
            return err(e)
        fmt = {k: body[k] for k in ("width", "height", "fps", "frames") if isinstance(body.get(k), (int, float))}
        comp, _ = M.normalize(dict(M.new_comp(), format=dict(M.new_comp()["format"], **fmt)))
        try:
            await off(comp_io.write, path, comp)
        except (ValueError, OSError) as e:
            return err(f"not created: {e}", 500)
        return web.json_response({"path": path, "comp": comp, "version": version})

    # ── what a Read names ────────────────────────────────────────────────────

    def read_node(q):
        node = {"type": "read", "file": q.get("file") or "", "offset": 0, "colorspace": q.get("cs") or "auto",
                "missing": q.get("missing") or "black", "local": q.get("local") or "",
                "alpha": q.get("alpha") or "auto"}
        try:
            node["offset"] = int(q.get("offset") or 0)
        except ValueError:
            pass
        return node

    async def get_source(request):
        comp_path = abspath(request.query.get("comp"))
        node = read_node(request.query)
        src = readers.get(comp_path or None)
        path, info = await off(src.info, node)
        return web.json_response(dict(info, path=path, name=os.path.basename(path)), headers={"Cache-Control": "no-cache"})

    def pixels(comp_path, node, frame, most):
        src = readers.get(comp_path or None)
        # No lock round the read: the page asks for every Read of a frame at once, and they are read side by
        # side (a film keeps a lock of its own; the caches are plain dicts).
        path, info = src.info(node)
        if info.get("kind") == "refused":
            return 403, path_access.serve_refusal(path)
        try:
            img = src(node, frame)
        except comp_io.MissingFrame as e:
            return 404, str(e)
        if img is None:
            return 404, f"{os.path.basename(path) or 'the Read'} has no picture at frame {frame}"
        oh, ow = img.shape[:2]
        k = max(1, -(-max(ow, oh) // most))
        small = comp_io.shrink(img, k)
        return 200, (small, ow, oh)

    async def get_pixels(request):
        q = request.query
        comp_path = abspath(q.get("comp"))
        try:
            frame = int(q.get("frame") or 0)
            most = max(16, min(PIXEL_MAX, int(q.get("max") or PIXEL_MAX)))
        except ValueError:
            return err("frame and max are numbers")
        status, got = await off(pixels, comp_path, read_node(q), frame, most)
        if status != 200:
            return err(got, status)
        img, ow, oh = got
        # Packed for the wire only when it goes over one: on this machine gzip costs more time than it saves.
        local = (request.remote or "") in ("127.0.0.1", "::1", "localhost")
        data = await off(lambda: comp_io.as_f16(img) if local else gzip.compress(comp_io.as_f16(img), 1))
        return web.Response(body=data, content_type="application/octet-stream", headers={
            "X-Comp-W": str(img.shape[1]), "X-Comp-H": str(img.shape[0]), "X-Comp-OW": str(ow), "X-Comp-OH": str(oh),
            "X-ImageViewer-Enc": "none" if local else "gzip", "Cache-Control": "no-cache",
            "Access-Control-Expose-Headers": "X-Comp-W, X-Comp-H, X-Comp-OW, X-Comp-OH, X-ImageViewer-Enc"})

    # ── rendering ────────────────────────────────────────────────────────────

    def run_view(job, comp, sources, spec, name, view):
        """One view of a render (the comp's only one when it has none): its result."""
        fmt, f0, f1 = spec["format"], spec["first"], spec["last"]
        out_dir = folder_paths.get_output_directory()
        writer = None
        try:
            enc = comp_io.display_encoder(spec.get("display"), spec.get("view"))
            frames = range(f0, f1 + 1)
            if fmt in comp_io.VIDEO_FORMATS:
                how = export_rules.video_settings(fmt, spec.get("codec"), comp_io.film_quality(spec.get("quality")))
                t = export_rules.target("comp", name, fmt, out_dir, spec.get("context"))
                size = M.format_at(comp, comp.get("output"))   # a Reformat before the Output changes it
                writer = comp_io.VideoWriter(t["path"], how, comp["format"]["fps"], size["width"], size["height"], enc)
                result = {"kind": "video", "path": t["path"], "relative": t["relative"], "version": t["version"],
                          "label": how["label"]}
            elif len(frames) == 1:
                t = export_rules.target("comp", name, fmt, out_dir, spec.get("context"))
                result = {"kind": "image", "path": t["path"], "relative": t["relative"], "version": t["version"]}
            else:
                seq = export_rules.sequence_target("comp", name, fmt, out_dir, spec.get("context"))
                pad, start = spec["padding"], spec["first_number"]
                hashes = "#" * pad
                result = {"kind": "image", "isSequence": True, "seqDir": seq["folder"], "version": seq["version"],
                          "relative": seq["relative"].replace(".####.", f".{hashes}."), "firstNumber": start}
            if view:
                result["view"] = view
            for f, img in comp_io.render_frames(comp, frames, sources, view=view, close=False):
                if job.get("cancel"):
                    raise InterruptedError
                if writer is not None:
                    writer.add(img)
                elif result.get("isSequence"):
                    # Numbered as the node numbers a sequence: from its first frame number, at its padding.
                    p = os.path.join(seq["folder"], f"{seq['stem']}.{start + f - f0:0{pad}d}.{seq['ext']}")
                    comp_io.write_still(img, p, fmt, enc, spec["options"])
                    result.setdefault("path", p)
                    result.setdefault("paths", []).append(p)
                else:
                    comp_io.write_still(img, result["path"], fmt, enc, spec["options"])
                job["done"] += 1
            if writer is not None:
                writer.close(True)
                writer = None
            result["frames"] = f1 - f0 + 1
            files = result.get("paths") or ([result["path"]] if result.get("path") else [])
            DW.record(files, CW.upstream_files(comp, sources.comp_path, None, view), "comp", "Comp render")
            return result
        finally:
            if writer is not None:
                writer.close(False)

    def run_job(job, comp, comp_path, spec):
        sources = comp_io.Sources(comp_path, allow=path_access.may_serve, allow_lut=path_access.is_allowed)
        sources.render3d = page_3d(job, sources)
        try:
            views = spec.get("views") or [None]
            results = []
            for v in views:
                # Each view its own output by the export rule: <name>_<view>.
                results.append(run_view(job, comp, sources, spec, f"{spec['name']}_{v}" if v else spec["name"], v))
            result = dict(results[0], frames=job["done"], notes=sources.notes)
            if views != [None]:
                result["views"] = results
            job.update(state="done", result=result)
        except InterruptedError:
            job.update(state="stopped")
        except Exception as e:  # noqa: BLE001 - said to the page
            job.update(state="error", error=str(e))
        finally:
            sources.close()
            job["ended"] = time.time()

    async def render(request):
        if request.method == "GET":
            job = jobs.get(request.query.get("job") or "")
            if not job:
                return err("no such render", 404)
            return web.json_response(job_view(job))
        body = await body_of(request)
        if body.get("job"):
            job = jobs.get(str(body["job"]))
            if not job:
                return err("no such render", 404)
            if body.get("cancel"):
                job["cancel"] = True
            return web.json_response({"ok": True})
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403 if M.is_comp_path(path) else 400)
        try:
            comp, _ = M.normalize(await off(comp_io.read, path))
        except (ValueError, OSError) as e:
            return err(e, 422)
        if not comp["output"]:
            return err("the comp has no Output node", 422)
        fmt = str(body.get("format") or "png").lower()
        fmt = comp_io.ALIASES.get(fmt, fmt)
        if fmt not in comp_io.still_formats() + list(comp_io.VIDEO_FORMATS):
            return err(f"this ComfyUI cannot write {fmt}")
        opts = body.get("options") if isinstance(body.get("options"), dict) else {}
        options = {k: opts[k] for k in ("bit_depth", "compression", "quality", "compress_level", "codec") if k in opts}
        try:
            first_number = max(0, int(body.get("first_number", 1001)))
            padding = max(1, min(9, int(body.get("padding", 4))))
        except (TypeError, ValueError):
            return err("first_number and padding are numbers")
        last = comp["format"]["frames"] - 1
        try:
            f0 = max(0, min(last, int(body.get("first", 0))))
            f1 = max(f0, min(last, int(body.get("last", last))))
            handles = max(0, min(1000, int(body.get("handles") or 0)))
        except (TypeError, ValueError):
            return err("first, last and handles are frame numbers")
        f0, f1 = f0 - handles, f1 + handles     # a Read holds its first / last frame out there
        base = os.path.basename(path)[: -len(M.SUFFIX)]
        spec = {"format": fmt, "first": f0, "last": f1, "options": options, "first_number": first_number,
                "padding": padding, "codec": options.get("codec") or body.get("codec"),
                "quality": options.get("quality", body.get("quality")),
                "name": export_rules.slug(body.get("name") or base, "comp"), "context": body.get("context"),
                "display": str(body.get("display") or ""), "view": str(body.get("view") or "")}
        # A comp with views renders every one of them (or the ones asked for), one output each.
        have = M.views_of(comp)
        asked = body.get("views")
        spec["views"] = [v for v in (asked if isinstance(asked, list) else have) if v in have] if have else []
        if have and not spec["views"]:
            return err(f"the comp's views are {', '.join(have)}")
        for k in [k for k, j in jobs.items() if j.get("ended")][: max(0, len(jobs) - MAX_JOBS + 1)]:
            jobs.pop(k, None)
        jid = secrets.token_hex(8)
        job = jobs[jid] = {"state": "running", "done": 0, "total": (f1 - f0 + 1) * max(1, len(spec["views"])),
                           **job_3d(jid, "comp_render", path, body)}
        threading.Thread(target=run_job, args=(job, comp, path, spec), daemon=True, name=f"comp-render-{jid}").start()
        return web.json_response({"job": jid, "total": job["total"]})

    # ── tracking ─────────────────────────────────────────────────────────────

    def run_track(job, comp, comp_path, spec):
        sources = comp_io.Sources(comp_path, allow=path_access.may_serve)
        hook = comp_io.ocio_hook()
        src_id = spec["input"]

        def get(f):
            return M.render_node(comp, src_id, f, sources, 1.0, ocio=hook)

        def progress(i, got):
            job["done"] = i + 1
            job["keys" if spec["kind"] == "points" else "plane"] = got
        try:
            if spec["kind"] == "points":
                got = comp_track.track_points(get, spec["frames"], spec["points"], cancel=lambda: job.get("cancel"), progress=progress)
                job["keys"] = got
            else:
                got = comp_track.track_plane(get, spec["frames"], spec["quad"], cancel=lambda: job.get("cancel"), progress=progress)
                job["plane"] = got
            job.update(state="stopped" if job.get("cancel") else "done", result={"frames": job["done"], "notes": sources.notes})
        except Exception as e:  # noqa: BLE001 - said to the page
            job.update(state="error", error=str(e))
        finally:
            sources.close()
            job["ended"] = time.time()

    def _num_pair(v, lo=None):
        if not isinstance(v, (list, tuple)) or len(v) < 2:
            return None
        try:
            a, b = float(v[0]), float(v[1])
        except (TypeError, ValueError):
            return None
        if not (math.isfinite(a) and math.isfinite(b)):
            return None
        if lo is not None:
            a, b = max(lo, min(1000, a)), max(lo, min(1000, b))
        return [a, b]

    async def track(request):
        """POST {path, comp?, node, from, to, points: [{id, x, y, pattern, search}] | quad: [[x, y] x 4]} starts a
        job; GET ?job= says how far it got with the keys so far; POST {job, cancel} stops it."""
        if request.method == "GET":
            job = jobs.get(request.query.get("job") or "")
            if not job:
                return err("no such track", 404)
            return web.json_response({k: job.get(k) for k in ("state", "done", "total", "keys", "plane", "result", "error")})
        body = await body_of(request)
        if body.get("job"):
            job = jobs.get(str(body["job"]))
            if not job:
                return err("no such track", 404)
            if body.get("cancel"):
                job["cancel"] = True
            return web.json_response({"ok": True})
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403 if M.is_comp_path(path) else 400)
        try:
            raw = body["comp"] if isinstance(body.get("comp"), dict) else await off(comp_io.read, path)
            comp, _ = M.normalize(raw)
        except (ValueError, OSError) as e:
            return err(e, 422)
        comp = M.G.flatten(comp)   # a tracker inside a group is named by its flat id, "<group>/<id>"
        n = M.node_by_id(comp, str(body.get("node") or ""))
        if not n or n.get("type") not in ("tracker", "planartracker"):
            return err("no such Tracker or PlanarTracker in the comp", 422)
        src_id = (n.get("inputs") or [None])[0]
        if not src_id:
            return err("the tracker has nothing coming in to track", 422)
        last = comp["format"]["frames"] - 1
        try:
            f0 = max(0, min(last, int(body.get("from", 0))))
            f1 = max(0, min(last, int(body.get("to", last))))
        except (TypeError, ValueError):
            return err("from and to are frame numbers")
        step = 1 if f1 >= f0 else -1
        spec = {"input": src_id, "frames": list(range(f0, f1 + step, step))}
        if n["type"] == "tracker":
            pts = []
            for p in body.get("points") or []:
                if not isinstance(p, dict):
                    continue
                at = _num_pair([p.get("x"), p.get("y")])
                if not at:
                    continue
                pts.append({"id": str(p.get("id") or len(pts))[:64], "x": at[0], "y": at[1],
                            "pattern": _num_pair(p.get("pattern"), 5) or [21, 21], "search": _num_pair(p.get("search"), 7) or [61, 61]})
            if not pts:
                return err("no points to track (place one on the picture first)")
            spec.update(kind="points", points=pts[:64])
        else:
            quad = [_num_pair(q) for q in (body.get("quad") or [])][:4]
            if len(quad) != 4 or not all(quad):
                return err("the surface needs its four corners")
            spec.update(kind="plane", quad=quad)
        for k in [k for k, j in jobs.items() if j.get("ended")][: max(0, len(jobs) - MAX_JOBS + 1)]:
            jobs.pop(k, None)
        jid = secrets.token_hex(8)
        job = jobs[jid] = {"state": "running", "done": 0, "total": len(spec["frames"])}
        threading.Thread(target=run_track, args=(job, comp, path, spec), daemon=True, name=f"comp-track-{jid}").start()
        return web.json_response({"job": jid, "total": job["total"]})

    # ── Write nodes ──────────────────────────────────────────────────────────

    def write_refusal(plans):
        for p in plans:
            folder = os.path.dirname(p["pattern"])
            if not path_access.is_allowed(folder):
                return f'{p["name"]}: {path_access.refusal(folder)}'
            if not p["film"] and p["type"] not in comp_io.still_formats() and p["type"] != "exr":
                return f'{p["name"]}: this ComfyUI cannot write {p["type"]}'
        return None

    def plan_of(comp, path, body):
        def num(k):
            v = body.get(k)
            return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None
        ids = body.get("writes")
        ids = None if ids in (None, "", "all") else [str(i) for i in ids] if isinstance(ids, list) else [str(ids)]
        if "context" in body:
            CW.bind_context(comp, folder_paths.get_output_directory(), body["context"])
        return CW.plan(comp, path, ids, num("first"), num("last"), num("handles"))

    def public_plan(plans):
        return [{"id": p["id"], "name": p["name"], "pattern": p["pattern"], "type": p["type"], "film": p["film"],
                 "first": p["frames"][0], "last": p["frames"][-1], "count": len(p["frames"]),
                 "first_file": CW.files_of(p)[0], "last_file": CW.files_of(p)[-1]} for p in plans]

    async def write_plan(request):
        """POST {path, comp?, writes?, first?, last?, handles?} -> {writes: [...], refused?}: what a render of the
        Write nodes would write, nothing written. ``comp`` is the page's (unsaved) graph, else the file's."""
        body = await body_of(request)
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403 if M.is_comp_path(path) else 400)
        try:
            comp, _ = M.normalize(body["comp"] if isinstance(body.get("comp"), dict) else await off(comp_io.read, path))
            plans = await off(plan_of, comp, path, body)
        except (ValueError, OSError) as e:
            return err(e, 422)
        return web.json_response({"writes": public_plan(plans), "refused": write_refusal(plans)})

    def wait3d_of(body):
        try:
            return max(0.0, min(float(WAIT_3D_MAX), float(body.get("wait3d", WAIT_3D_ANY))))
        except (TypeError, ValueError):
            return float(WAIT_3D_ANY)

    def job_3d(jid, route, path, body):
        """The fields every render job carries for its Render3D frames (see page_3d)."""
        return {"id": jid, "route": route, "path": path, "page3d": bool(body.get("page3d")), "wait3d": wait3d_of(body),
                "need3d": [], "need3d_since": None, "owner3d": None, "got3d": {}, "cond3d": threading.Condition()}

    def job_view(job):
        out = {k: job.get(k) for k in ("state", "done", "total", "result", "error", "need3d", "owner3d")}
        since = job.get("need3d_since")
        out["waiting3d"] = round(time.time() - since, 1) if since and job.get("need3d") else 0
        return out

    def page_3d(job, sources):
        """Render3D's frames from the page's 3D space while a job runs (no bake step, Sebastian 2026-11-23):
        the job names the frame it needs (``need3d``), the page draws it with the 3D space's renderer and POSTs it
        to comp_write_3d; the job waits for it (``WAIT_3D`` s at most).

        A job the page started (``page3d``) is polled by that page. Any other job (the agent's, a script's) is
        BROKERED: each frame it needs goes out as ``imageviewer.comp.need3d`` and is listed by comp_3d_pending,
        the first viewer page that hands one over serves the rest (``owner3d``), and when none answers within
        ``wait3d`` seconds Comp's own renderer draws the job's frames."""
        cond = job["cond3d"]

        def hook(n, f, view, w, h):
            broker = not job.get("page3d")
            if broker and (send is None or job.get("broker_off")):
                sources.note(f"{n['id']}: drawn by Comp's own renderer (cards and shapes, unlit) - no viewer page "
                             "answered; open ComfyUI in a browser (or let the agent start one) for the 3D space's renderer")
                return None
            key = f"{n['id']}@{f}#{view or ''}:{w}x{h}"
            with cond:
                if key not in job["got3d"]:
                    job["need3d"] = [{"key": key, "node": n["id"], "frame": f, "view": view, "w": w, "h": h}]
                    job["need3d_since"] = time.time()
                    wait = WAIT_3D if (not broker or job.get("owner3d")) else job.get("wait3d", WAIT_3D_ANY)
                    if broker:
                        try:
                            send("imageviewer.comp.need3d", {"job": job["id"], "route": job["route"], "path": job["path"],
                                                             "need": job["need3d"], "owner": job.get("owner3d")})
                        except Exception:  # noqa: BLE001 - comp_3d_pending still lists it
                            pass
                    end = time.time() + wait
                    while key not in job["got3d"] and not job.get("cancel") and time.time() < end:
                        cond.wait(0.25)
                    job["need3d"] = []
                    job["need3d_since"] = None
                got = job["got3d"].pop(key, None)
            if job.get("cancel"):
                raise InterruptedError
            if got is None:
                if broker:
                    job["broker_off"] = True  # nobody (any more): the rest without a page
                    sources.note(f"{n['id']}: no viewer page handed over frame {f}; drawn by Comp's own renderer")
                else:
                    job["page3d"] = False     # it stopped answering: the rest without it
                    job["broker_off"] = True
                    sources.note(f"{n['id']}: the page did not hand over frame {f} in time; drawn by Comp's own renderer")
            return got
        return hook

    async def pending_3d(request):
        """GET -> {jobs: [{job, route, path, need, owner}]}: the frames brokered jobs wait for (a viewer page that
        came up after the event went out, or a headless one, finds its work here)."""
        out = [{"job": j["id"], "route": j["route"], "path": j["path"], "need": j["need3d"], "owner": j.get("owner3d")}
               for j in list(jobs.values())
               if j.get("state") == "running" and "cond3d" in j and not j.get("page3d") and j.get("need3d")]
        return web.json_response({"jobs": out}, headers={"Cache-Control": "no-cache"})

    def run_writes(job, comp, comp_path, plans):
        sources = comp_io.Sources(comp_path, allow=path_access.may_serve)
        sources.render3d = page_3d(job, sources)
        try:
            done = CW.render(comp, comp_path, plans, sources, progress=lambda d, t: job.update(done=d, total=t),
                             cancelled=lambda: job.get("cancel"))
            job.update(state="done", result={"kind": "writes", "writes": done, "notes": sources.notes})
        except InterruptedError:
            job.update(state="stopped")
        except Exception as e:  # noqa: BLE001 - said to the page
            job.update(state="error", error=str(e))
        finally:
            sources.close()
            job["ended"] = time.time()

    async def render_writes(request):
        """POST {path, writes?: "all" | [ids], first?, last?, handles?} -> {job}: the comp file's Write nodes
        rendered (each its own files); GET ?job= -> its state; POST {job, cancel}."""
        if request.method == "GET":
            job = jobs.get(request.query.get("job") or "")
            if not job:
                return err("no such render", 404)
            return web.json_response(job_view(job))
        body = await body_of(request)
        if body.get("job"):
            job = jobs.get(str(body["job"]))
            if not job:
                return err("no such render", 404)
            if body.get("cancel"):
                job["cancel"] = True
            return web.json_response({"ok": True})
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403 if M.is_comp_path(path) else 400)
        try:
            comp, _ = M.normalize(await off(comp_io.read, path))
            plans = await off(plan_of, comp, path, body)
        except (ValueError, OSError) as e:
            return err(e, 422)
        if not plans:
            return err("the comp has no Write node to render (or they are all switched off)", 422)
        why = write_refusal(plans)
        if why:
            return err(why, 403)
        for k in [k for k, j in jobs.items() if j.get("ended")][: max(0, len(jobs) - MAX_JOBS + 1)]:
            jobs.pop(k, None)
        jid = secrets.token_hex(8)
        job = jobs[jid] = {"state": "running", "done": 0, "total": sum(len(p["frames"]) for p in plans),
                           **job_3d(jid, "comp_write", path, body)}
        threading.Thread(target=run_writes, args=(job, comp, path, plans), daemon=True, name=f"comp-write-{jid}").start()
        return web.json_response({"job": jid, "total": job["total"], "writes": public_plan(plans)})

    async def take_3d(request):
        """POST {job, key, w, h, data: base64 float32 rgba (rows top-down, premultiplied, linear), depth?: base64
        float32} -> {ok}: one Render3D frame for a running Write job (see page_3d)."""
        body = await body_of(request)
        job = jobs.get(str(body.get("job") or ""))
        if not job or "cond3d" not in job:
            return err("no such render", 404)
        try:
            w, h = int(body["w"]), int(body["h"])
            img = np.frombuffer(base64.b64decode(body["data"]), np.float32)
            if w < 1 or h < 1 or img.size != w * h * 4:
                raise ValueError("the picture is not w x h x 4 floats")
            img = img.reshape(h, w, 4).copy()
            dep = np.frombuffer(base64.b64decode(body["depth"]), np.float32) if body.get("depth") else np.zeros(w * h, np.float32)
            if dep.size != w * h:
                raise ValueError("the depth is not w x h floats")
            dep = dep.reshape(h, w).copy()
        except (KeyError, TypeError, ValueError) as e:
            return err(e, 422)
        page = str(body.get("page") or "")[:64]
        key = str(body.get("key") or "")
        with job["cond3d"]:
            if not job.get("page3d"):               # a brokered job: the first page to answer serves it
                if job.get("owner3d") and page != job["owner3d"]:
                    return web.json_response({"ok": False, "taken": True})
                if not any(n.get("key") == key for n in job.get("need3d") or []):
                    return web.json_response({"ok": False, "stale": True})
                job["owner3d"] = job.get("owner3d") or page or "page"
            job["got3d"][key] = (img, dep)
            job["cond3d"].notify_all()
        return web.json_response({"ok": True})

    async def get_metadata(request):
        """POST {path, comp, node, frame} -> {metadata}: what node ``node``'s picture carries at ``frame`` (the
        Read's file header, set / removed by Metadata nodes on the way down)."""
        body = await body_of(request)
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403 if M.is_comp_path(path) else 400)
        try:
            comp, _ = M.normalize(body["comp"] if isinstance(body.get("comp"), dict) else await off(comp_io.read, path))
            frame = int(body.get("frame") or 0)
        except (TypeError, ValueError, OSError) as e:
            return err(e, 422)
        src = readers.get(path)

        def go():
            with pixel_lock:
                return CW.metadata_at(comp, str(body.get("node") or ""), frame, src)
        md = await off(go)
        return web.json_response({"metadata": {k: v if isinstance(v, (int, float, str, list)) else str(v) for k, v in md.items()}})

    # ── autosave and recovery ────────────────────────────────────────────────

    async def autosave(request):
        """POST {path, comp} keeps the page's unsaved comp; {path, drop: true} forgets it. GET ?path= -> {time, comp}
        (an autosave newer than the file), 404 when there is none."""
        if request.method == "GET":
            path = abspath(request.query.get("path"))
            why = comp_path_ok(path)
            if why:
                return err(why, 403 if M.is_comp_path(path) else 400)
            rec = await off(CP.recovery, path)
            if not rec:
                return err("no autosave newer than the file", 404)
            return web.json_response(rec, headers={"Cache-Control": "no-cache"})
        body = await body_of(request)
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403 if M.is_comp_path(path) else 400)
        if body.get("drop"):
            return web.json_response({"ok": True, "dropped": await off(CP.drop_autosave, path)})
        try:
            t = await off(CP.autosave, path, body.get("comp"))
        except ValueError as e:
            return err(e, 422)
        except OSError as e:
            return err(f"not kept: {e}", 500)
        return web.json_response({"ok": True, "time": t})

    # ── the agent's edits ────────────────────────────────────────────────────

    async def ops(request):
        """POST {path, ops: [...], create?: {width, height, fps, frames}} -> {path, ids, comp: summary}: operations
        on a comp file (comp_api.Comp.apply), all or nothing, saved; an open tab without changes reads it again."""
        from . import comp_api
        body = await body_of(request)
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403 if M.is_comp_path(path) else 400)

        def go():
            if os.path.isfile(path):
                c = comp_api.Comp.open(path)
            elif isinstance(body.get("create"), dict):
                f = body["create"]
                c = comp_api.Comp.new(**{k: f[k] for k in ("width", "height", "fps", "frames") if isinstance(f.get(k), (int, float))}, path=path)
            else:
                raise FileNotFoundError("no such comp (send create: {...} to make it)")
            got = c.apply(body.get("ops") or [])
            c.save()
            return {"path": c.path, "ids": got["ids"], "comp": c.summary()}
        try:
            out = await off(go)
        except FileNotFoundError as e:
            return err(e, 404)
        except (ValueError, OSError) as e:
            return err(e, 422)
        if send:
            try:
                send("imageviewer.comp.open", {"path": out["path"], "quiet": True})
            except Exception:  # noqa: BLE001 - no page listening
                pass
        return web.json_response(out)

    async def summary(request):
        """GET ?path= -> the comp as the agent reads it (comp_api.Comp.summary)."""
        from . import comp_api
        path = abspath(request.query.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403 if M.is_comp_path(path) else 400)
        try:
            c = await off(comp_api.Comp.open, path)
        except (ValueError, OSError) as e:
            return err(e, 422)
        return web.json_response(c.summary(), headers={"Cache-Control": "no-cache"})

    # ── relinking and localising footage ─────────────────────────────────────

    async def open_dialog(request):
        """POST {start?} -> {path, name, allowed} | {cancelled: true}: the operating system's Open File dialog,
        shown ON THE COMFYUI MACHINE, for a Read's file. Only for the page on that machine itself (loopback or
        the machine's own address, ComfyUI's own Origin, JSON): anyone else gets 403 and the page uses the
        viewer's own file browser. No program is started (native_dialog.py). 501: no dialog can be shown here.
        The path is only named; reading it is still path_access's decision (`allowed`)."""
        ok, why = path_access.same_origin(request)
        if ok and not path_access._is_local(request):
            ok, why = False, "The Open dialog comes up on the ComfyUI machine, so only a page on that machine may ask for it."
        if not ok:
            return err(why, 403)
        from . import native_dialog
        body = await body_of(request)
        start = abspath(body.get("start")) if body.get("start") else ""
        if start and not os.path.isdir(start):
            start = os.path.dirname(start)
        if start and not path_access.is_allowed(start):
            start = ""
        exts = sorted(path_access.MEDIA_EXTS)
        filters = [("Footage", ";".join("*" + e for e in exts) + ";*.comp.json"), ("All files", "*.*")]
        try:
            path = await off(native_dialog.pick_file, start, "Open footage", filters)
        except native_dialog.Busy as e:
            return err(e, 409)
        except native_dialog.Unavailable as e:
            return err(e, 501)
        except Exception as e:      # ctypes / tk trouble: the page falls back to its own browser
            return err(e, 501)
        if not path:
            return web.json_response({"cancelled": True})
        path = os.path.abspath(path)
        return web.json_response({"path": path, "name": os.path.basename(path), "allowed": bool(path_access.is_allowed(path))})

    async def relink(request):
        """POST {path, comp?, folder?} -> {missing: [{id, name, file}], found: {id: new file}}: the Reads whose
        footage is not there, and (with a folder) where files of their names are under it. Nothing is changed:
        the page sets the paths it takes (one undo step)."""
        body = await body_of(request)
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403 if M.is_comp_path(path) else 400)
        folder = abspath(body.get("folder")) if body.get("folder") else ""
        if folder and (not os.path.isdir(folder) or not path_access.is_allowed(folder)):
            return err(path_access.refusal(folder) if os.path.isdir(folder) else "no such folder", 403 if os.path.isdir(folder) else 404)
        try:
            comp, _ = M.normalize(body["comp"] if isinstance(body.get("comp"), dict) else await off(comp_io.read, path))
        except (ValueError, OSError) as e:
            return err(e, 422)

        def go():
            src = comp_io.Sources(path)
            missing = CP.missing_reads(comp, path, src)
            found = CP.search(folder, missing, allow=path_access.is_allowed) if folder and missing else {}
            return {"missing": missing, "found": {k: CP.relative_or_absolute(v, path) for k, v in found.items()}}
        return web.json_response(await off(go))

    def run_localise(job, comp, comp_path, ids, cache):
        sources = comp_io.Sources(comp_path, allow=path_access.may_serve)
        try:
            got = CP.localise(comp, comp_path, sources, cache, ids, progress=lambda d, t: job.update(done=d, total=t),
                              cancelled=lambda: job.get("cancel"))
            job.update(state="done", result=dict(got, notes=sources.notes))
        except InterruptedError:
            job.update(state="stopped")
        except Exception as e:  # noqa: BLE001
            job.update(state="error", error=str(e))
        finally:
            job["ended"] = time.time()

    async def localise(request):
        """POST {path, comp?, ids?} -> {job}: the Reads' footage copied into ComfyUI's input/comp_footage (a copy
        kept up to date by size and time); the result's ``local`` {id: path} is what the page sets as each Read's
        ``local``. GET ?job= / POST {job, cancel} as the render's."""
        if request.method == "GET":
            job = jobs.get(request.query.get("job") or "")
            if not job:
                return err("no such job", 404)
            return web.json_response({k: job.get(k) for k in ("state", "done", "total", "result", "error")})
        body = await body_of(request)
        if body.get("job"):
            job = jobs.get(str(body["job"]))
            if not job:
                return err("no such job", 404)
            if body.get("cancel"):
                job["cancel"] = True
            return web.json_response({"ok": True})
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403 if M.is_comp_path(path) else 400)
        try:
            comp, _ = M.normalize(body["comp"] if isinstance(body.get("comp"), dict) else await off(comp_io.read, path))
        except (ValueError, OSError) as e:
            return err(e, 422)
        ids = [str(i) for i in body.get("ids")] if isinstance(body.get("ids"), list) else None
        cache = os.path.join(folder_paths.get_input_directory(), "comp_footage")
        jid = secrets.token_hex(8)
        job = jobs[jid] = {"state": "running", "done": 0, "total": 1}
        threading.Thread(target=run_localise, args=(job, comp, path, ids, cache), daemon=True, name=f"comp-local-{jid}").start()
        return web.json_response({"job": jid})

    # ── the farm (agentY's Deadline tools) ───────────────────────────────────

    async def farm(request):
        """POST {path, writes?, first?, last?, handles?, chunk?, pool?, group?, priority?, name?, dry_run?} ->
        the job agentY submitted (``/agentY/comp_farm``: core's ``submit_comp``), or with ``dry_run`` what would be
        sent and what may break on the farm. The comp file is what renders: the page saves first."""
        import sys
        body = await body_of(request)
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403 if M.is_comp_path(path) else 400)
        try:
            preview = body.get("comp") if body.get("dry_run") else None
            comp, _ = M.normalize(preview if isinstance(preview, dict) else await off(comp_io.read, path))
            plans = await off(plan_of, comp, path, body)
        except (ValueError, OSError) as e:
            return err(e, 422)
        if not plans:
            return err("the comp has no Write node to render (or they are all switched off)", 422)
        why = write_refusal(plans)
        if why:
            return err(why, 403)
        script = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts", "comp_render.py"))
        try:
            req = CP.farm_request(plans, chunk=body.get("chunk"), pool=body.get("pool"), group=body.get("group"),
                                  priority=body.get("priority"), name=body.get("name"), comp_path=path,
                                  python=sys.executable, script=script)
        except (TypeError, ValueError) as e:
            return err(e)
        warnings = await off(CP.farm_warnings, comp, path, plans, comp_io.Sources(path))
        if body.get("dry_run"):
            return web.json_response({"request": req, "warnings": warnings, "writes": public_plan(plans)})
        from . import atlas_render
        base = f"{request.scheme}://{request.host}"
        try:
            out = await off(atlas_render.call_host, base, "POST", body=req, route="comp_farm", timeout=240.0)
        except atlas_render.RelayError as e:
            return err(e, e.status)
        return web.json_response(dict(out if isinstance(out, dict) else {"result": out}, warnings=warnings))

    # ── Export to Nuke ───────────────────────────────────────────────────────

    def run_nuke(job, comp, comp_path, spec):
        sources = comp_io.Sources(comp_path, allow=path_access.may_serve, allow_lut=path_access.is_allowed)
        try:
            t = export_rules.target("comp", spec["name"], "nk", folder_paths.get_output_directory(), spec.get("context"))
            nk = t["path"]
            stem = os.path.splitext(os.path.basename(nk))[0]
            bake_dir = os.path.join(os.path.dirname(nk), f"{stem}_bake")
            text, plan = comp_nuke.build(comp, info_of=sources.info, nk_path=nk, bake_dir=bake_dir, bake=spec["bake"], comp_path=comp_path)
            frames = range(comp["format"]["frames"])
            job["total"] = len(frames) * len(plan["bake"]) + 1
            hook = comp_io.ocio_hook(comp_path, path_access.is_allowed)
            for f in frames:
                memo = {}
                for b in plan["bake"]:
                    if job.get("cancel"):
                        raise InterruptedError
                    img = M.render_node(comp, b["id"], f, sources, 1.0, memo=memo, ocio=hook)
                    comp_nuke.write_exr(img, os.path.join(b["dir"], f"{b['name']}.{f:04d}.exr"))
                    job["done"] += 1
            os.makedirs(os.path.dirname(nk), exist_ok=True)
            tmp = nk + ".part"
            with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
                fh.write(text)
            os.replace(tmp, nk)
            readme = os.path.join(os.path.dirname(nk), f"{stem}_README.txt")
            with open(readme, "w", encoding="utf-8") as fh:
                fh.write(comp_nuke.readme(plan, os.path.basename(nk)))
            job["done"] += 1
            job.update(state="done", result={"path": nk, "relative": t["relative"], "version": t["version"],
                                             "readme": readme, "bake_dir": bake_dir if plan["bake"] else "",
                                             "baked": [b["name"] for b in plan["bake"]], "notes": plan["notes"] + sources.notes,
                                             "placeholder": plan["placeholder"]})
        except InterruptedError:
            job.update(state="stopped")
        except Exception as e:  # noqa: BLE001 - said to the page
            job.update(state="error", error=str(e))
        finally:
            sources.close()
            job["ended"] = time.time()

    async def export_nuke(request):
        if request.method == "GET":
            job = jobs.get(request.query.get("job") or "")
            if not job:
                return err("no such export", 404)
            return web.json_response({k: job.get(k) for k in ("state", "done", "total", "result", "error")})
        body = await body_of(request)
        if body.get("job"):
            job = jobs.get(str(body["job"]))
            if not job:
                return err("no such export", 404)
            if body.get("cancel"):
                job["cancel"] = True
            return web.json_response({"ok": True})
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403 if M.is_comp_path(path) else 400)
        try:
            comp, _ = M.normalize(await off(comp_io.read, path))
        except (ValueError, OSError) as e:
            return err(e, 422)
        if not comp["output"]:
            return err("the comp has no Output node", 422)
        base = os.path.basename(path)[: -len(M.SUFFIX)]
        spec = {"name": export_rules.slug(body.get("name") or base, "comp"), "context": body.get("context"),
                "bake": body.get("bake") is not False}
        for k in [k for k, j in jobs.items() if j.get("ended")][: max(0, len(jobs) - MAX_JOBS + 1)]:
            jobs.pop(k, None)
        jid = secrets.token_hex(8)
        job = jobs[jid] = {"state": "running", "done": 0, "total": 1}
        threading.Thread(target=run_nuke, args=(job, comp, path, spec), daemon=True, name=f"comp-nuke-{jid}").start()
        return web.json_response({"job": jid})

    # ── OpenColorIO ──────────────────────────────────────────────────────────

    async def get_ocio(request):
        from . import comp_ocio
        try:
            got = await off(comp_ocio.info)
        except Exception as e:  # noqa: BLE001 - no OCIO here: said, not raised
            got = {"available": False, "error": str(e), "colorspaces": [], "displays": []}
        return web.json_response(got, headers={"Cache-Control": "no-cache"})

    async def get_lut(request):
        from . import comp_ocio
        q = request.query
        if q.get("file"):   # a LUT node's file, beside the comp when relative (comp_files)
            path = comp_io.resolve_file(q.get("file"), abspath(q.get("comp")) or None)
            if not path_access.is_allowed(path):
                return err(path_access.refusal(path), 403)
            try:
                got = await off(comp_files.load_lut, path)
            except (comp_files.LutError, OSError) as e:
                return err(f"{os.path.basename(path)}: {e}", 404)
        else:
            spec = {"src": q.get("src") or ""}
            if q.get("display"):
                spec.update(display=q.get("display"), view=q.get("view") or "*")
            else:
                spec["dst"] = q.get("dst") or ""
            try:
                got = await off(comp_ocio.bake, spec)
            except Exception as e:  # noqa: BLE001
                return err(e, 500)
        if got is None:
            return err("the OCIO config cannot do that transform (or OpenColorIO is not installed)", 404)
        size, shaper, data = got
        body = await off(lambda: gzip.compress(np.ascontiguousarray(data, dtype="<f4").tobytes(), 1))
        return web.Response(body=body, content_type="application/octet-stream", headers={
            "X-Lut-Size": str(size), "X-Lut-Shaper": shaper, "X-ImageViewer-Enc": "gzip", "Cache-Control": "max-age=60",
            "Access-Control-Expose-Headers": "X-Lut-Size, X-Lut-Shaper, X-ImageViewer-Enc"})

    # ── deep files and camera files ──────────────────────────────────────────

    def deep_pixels(comp_path, node, frame):
        src = readers.get(comp_path or None)
        with pixel_lock:
            path, info = src.info(node)
            if info.get("kind") == "refused":
                return 403, path_access.serve_refusal(path)
            d = src.deep(node, frame)
        if d is None:
            return 404, f"{os.path.basename(path) or 'the DeepRead'} has no deep picture at frame {frame}"
        if len(d["s"]) > DEEP_MAX:
            return 413, f"{len(d['s'])} deep samples: more than the preview takes ({DEEP_MAX})"
        return 200, d

    async def get_deep(request):
        q = request.query
        comp_path = abspath(q.get("comp"))
        try:
            frame = int(q.get("frame") or 0)
        except ValueError:
            return err("frame is a number")
        status, got = await off(deep_pixels, comp_path, read_node(q), frame)
        if status != 200:
            return err(got, status)
        from . import comp_deep
        data = await off(lambda: gzip.compress(comp_deep.encode(got), 1))
        return web.Response(body=data, content_type="application/octet-stream", headers={
            "X-Comp-W": str(got["w"]), "X-Comp-H": str(got["h"]), "X-Deep-Samples": str(len(got["s"])),
            "X-ImageViewer-Enc": "gzip", "Cache-Control": "no-cache",
            "Access-Control-Expose-Headers": "X-Comp-W, X-Comp-H, X-Deep-Samples, X-ImageViewer-Enc"})

    def camera_file(path):
        if not path or not path.lower().endswith(comp_io.CAMERA_EXTS):
            return 400, f"a camera file is a {' / '.join(comp_io.CAMERA_EXTS)}"
        if not path_access.is_allowed(path):
            return 403, "not in the folders the viewer may read"
        if not os.path.isfile(path):
            return 404, "no such file"
        if os.path.getsize(path) > comp_io.MAX_BYTES:
            return 413, "too big for a camera file"
        with open(path, encoding="utf-8", errors="replace") as fh:
            try:
                return 200, comp_io.parse_camera_text(fh.read())
            except ValueError as e:
                return 422, str(e)

    async def get_camera(request):
        comp_path = abspath(request.query.get("comp"))
        path = comp_io.resolve_file(request.query.get("file"), comp_path)
        status, got = await off(camera_file, path)
        if status != 200:
            return err(got, status)
        return web.json_response({"path": path, "keys": got}, headers={"Cache-Control": "no-cache"})
    # ── CDL files (comp_files): read into a CDL node, written from one ──

    async def cdl(request):
        if request.method == "GET":
            q = request.query
            path = comp_io.resolve_file(q.get("file"), abspath(q.get("comp")) or None)
            if not path.lower().endswith(comp_files.CDL_EXTS):
                return err(f"a CDL file ends in {', '.join(comp_files.CDL_EXTS)}")
            if not path_access.is_allowed(path):
                return err(path_access.refusal(path), 403)
            if not os.path.isfile(path):
                return err("file not found", 404)
            try:
                return web.json_response(dict(await off(comp_files.read_cdl, path), path=path))
            except (comp_files.LutError, OSError) as e:
                return err(e, 422)
        body = await body_of(request)
        path = comp_io.resolve_file(body.get("file"), abspath(body.get("comp")) or None)
        if not path.lower().endswith(comp_files.CDL_EXTS):
            return err(f"a CDL file ends in {', '.join(comp_files.CDL_EXTS)}")
        if not path_access.is_allowed(path):
            return err(path_access.refusal(path), 403)
        if os.path.exists(path) and not body.get("overwrite"):
            return web.json_response({"error": "there is a file of that name", "exists": True, "path": path}, status=409)
        values = body.get("values") if isinstance(body.get("values"), dict) else {}
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            await off(comp_files.write_cdl, path, values, str(body.get("id") or "")[:200])
        except (comp_files.LutError, OSError, TypeError, ValueError) as e:
            return err(f"not written: {e}", 400)
        return web.json_response({"ok": True, "path": path})

    # ── AI nodes (comp_ai): one frame through a ComfyUI workflow, the answer beside the comp ──

    def node_classes():
        try:
            import nodes  # ComfyUI's own: the node classes this server has
            return set(nodes.NODE_CLASS_MAPPINGS)
        except Exception:  # noqa: BLE001 - not inside ComfyUI (the tests): no check
            return None

    async def ai_prepare(request):
        from . import paint_generate as G
        body = await body_of(request)
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403)
        comp = body.get("comp")
        if not isinstance(comp, dict):
            return err("'comp' (the comp as it stands) is needed")
        sources = comp_io.Sources(path, allow=path_access.may_serve, allow_lut=path_access.is_allowed)
        try:
            res = await off(comp_ai.prepare, comp, path, str(body.get("node") or ""), int(body.get("frame") or 0),
                            sources, folder_paths.get_input_directory(),
                            ocio=comp_io.ocio_hook(path, path_access.is_allowed),
                            wid=body.get("workflow") or None, graph=body.get("graph"),
                            tune=body.get("tune") if isinstance(body.get("tune"), dict) else None,
                            folder_paths=folder_paths, node_classes=node_classes(),
                            models=body.get("models") if isinstance(body.get("models"), dict) else None)
        except G.Missing as e:
            return web.json_response({"error": str(e), "missing": e.missing}, status=409)
        except (comp_ai.AiError, G.GenerateError, ValueError, OSError) as e:
            return err(e)
        finally:
            sources.close()
        return web.json_response(res)

    def output_ref(img):
        if not img.get("filename"):
            return None
        try:
            base = folder_paths.get_directory_by_type(img.get("type") or "output")
        except Exception:  # noqa: BLE001
            base = None
        if not base:
            return None
        p = os.path.abspath(os.path.join(base, str(img.get("subfolder") or ""), str(img["filename"])))
        return p if path_access.within(p, base) else None

    async def ai_place(request):
        body = await body_of(request)
        img = body.get("image") if isinstance(body.get("image"), dict) else {}
        path = output_ref(img)
        if not path or not os.path.isfile(path) or not path_access.may_serve(path):
            return err("the workflow's picture was not found", 404)
        try:
            res = await off(comp_ai.place, str(body.get("job") or ""), path)
        except (comp_ai.AiError, ValueError, OSError) as e:
            return err(e)
        if not path_access.is_allowed(res["path"]):
            return err(path_access.refusal(res["path"]), 403)
        return web.json_response(res)

    async def ai_batch(request):
        from . import paint_generate as G
        body = await body_of(request)
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403)
        comp = body.get("comp")
        if not isinstance(comp, dict):
            return err("'comp' (the comp as it stands) is needed")
        frames = body.get("frames")
        if not isinstance(frames, list) or not all(isinstance(f, (int, float)) and not isinstance(f, bool) for f in frames):
            return err("'frames' must be a list of frame numbers")
        sources = comp_io.Sources(path, allow=path_access.may_serve, allow_lut=path_access.is_allowed)
        try:
            res = await off(comp_ai.prepare_batch, comp, path, str(body.get("node") or ""), frames,
                            sources, folder_paths.get_input_directory(),
                            ocio=comp_io.ocio_hook(path, path_access.is_allowed),
                            wid=body.get("workflow") or None, graph=body.get("graph"),
                            tune=body.get("tune") if isinstance(body.get("tune"), dict) else None,
                            folder_paths=folder_paths, node_classes=node_classes(),
                            models=body.get("models") if isinstance(body.get("models"), dict) else None)
        except G.Missing as e:
            return web.json_response({"error": str(e), "missing": e.missing}, status=409)
        except (comp_ai.AiError, G.GenerateError, ValueError, OSError) as e:
            return err(e)
        finally:
            sources.close()
        return web.json_response(res)

    # ── VFX nodes (comp_vfx): LTX-2.5's Convert Footage workflows over the comp's range, the result beside it ──

    async def vfx_prepare(request):
        from . import clip_vfx
        body = await body_of(request)
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403)
        comp = body.get("comp")
        if not isinstance(comp, dict):
            return err("'comp' (the comp as it stands) is needed")
        sources = comp_io.Sources(path, allow=path_access.may_serve, allow_lut=path_access.is_allowed)
        try:
            res = await off(comp_vfx.prepare, comp, path, str(body.get("node") or ""), sources,
                            folder_paths.get_input_directory(), folder_paths.get_output_directory(),
                            ocio=comp_io.ocio_hook(path, path_access.is_allowed), folder_paths=folder_paths,
                            node_classes=node_classes(), may_use=path_access.may_serve)
        except (comp_vfx.VfxNodeError, clip_vfx.VfxError) as e:
            return web.json_response({"error": str(e), **e.extra}, status=e.status)
        except (ValueError, OSError) as e:
            return err(e)
        finally:
            sources.close()
        return web.json_response(res)

    async def ai_batch_place(request):
        body = await body_of(request)
        run = str(body.get("run") or "")
        images = body.get("images") if isinstance(body.get("images"), dict) else {}
        try:
            rec = comp_ai.batch_record(run)
        except comp_ai.AiError as e:
            return err(e)
        target, _rel = comp_ai.sequence_name(rec["comp"], rec["node"], rec["kind"], run, 0)
        if not path_access.is_allowed(target):
            return err(path_access.refusal(target), 403)
        found = {}
        for f, img in images.items():
            p = output_ref(img) if isinstance(img, dict) else None
            if p and os.path.isfile(p) and path_access.may_serve(p):
                try:
                    found[int(f)] = p
                except ValueError:
                    continue
        if not found:
            return err("the workflow's pictures were not found", 404)
        try:
            res = await off(comp_ai.place_batch, run, found)
        except (comp_ai.AiError, ValueError, OSError) as e:
            return err(e)
        res["missing"] = sorted(int(f) for f in images if str(f).lstrip("-").isdigit() and int(f) not in found)
        return web.json_response(res)

    async def ai_inspect(request):
        body = await body_of(request)
        try:
            res = await off(comp_ai_workflow.make_custom, body.get("graph"), str(body.get("name") or ""),
                            str(body.get("source") or "file"), str(body.get("path") or ""))
        except (comp_ai_workflow.WorkflowError, ValueError) as e:
            return err(e)
        return web.json_response({"custom": res})

    async def ai_custom(request):
        from . import paint_generate as G
        body = await body_of(request)
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403)
        comp = body.get("comp")
        if not isinstance(comp, dict):
            return err("'comp' (the comp as it stands) is needed")
        frames = body.get("frames")
        if not isinstance(frames, list) or not all(isinstance(f, (int, float)) and not isinstance(f, bool) for f in frames):
            return err("'frames' must be a list of frame numbers")
        sources = comp_io.Sources(path, allow=path_access.may_serve, allow_lut=path_access.is_allowed)
        try:
            res = await off(comp_ai_workflow.prepare, comp, path, str(body.get("node") or ""), frames, sources,
                            folder_paths.get_input_directory(), ocio=comp_io.ocio_hook(path, path_access.is_allowed),
                            folder_paths=folder_paths, node_classes=node_classes(),
                            models=body.get("models") if isinstance(body.get("models"), dict) else None)
        except G.Missing as e:
            return web.json_response({"error": str(e), "missing": e.missing}, status=409)
        except (comp_ai_workflow.WorkflowError, comp_ai.AiError, G.GenerateError, ValueError, OSError) as e:
            return err(e)
        finally:
            sources.close()
        return web.json_response(res)

    async def ai_custom_place(request):
        body = await body_of(request)
        run = str(body.get("run") or "")
        images = body.get("images") if isinstance(body.get("images"), dict) else {}
        try:
            rec = comp_ai_workflow.run_record(run)
        except comp_ai_workflow.WorkflowError as e:
            return err(e)
        target, _rel = comp_ai_workflow.out_name(rec["comp"], rec["node"], run, "out", 0)
        if not path_access.is_allowed(target):
            return err(path_access.refusal(target), 403)
        found = {}
        for nid, refs in images.items():
            refs = refs if isinstance(refs, list) else [refs]
            got = []
            for img in refs[:comp_ai_workflow.MAX_FILM_FRAMES]:
                p = output_ref(img) if isinstance(img, dict) else None
                if p and os.path.isfile(p) and path_access.may_serve(p):
                    got.append(p)
            if got:
                found[str(nid)] = got
        if not found:
            return err("the workflow's pictures were not found", 404)
        try:
            res = await off(comp_ai_workflow.place, run, found)
        except (comp_ai_workflow.WorkflowError, comp_ai.AiError, ValueError, OSError) as e:
            return err(e)
        try:
            from PIL import Image
            first = next(iter(res["paths"].values()))
            if first.lower().endswith(".exr"):
                px = comp_ai_workflow.P.image_pixels(first)
                res["width"], res["height"] = int(px.shape[1]), int(px.shape[0])
            else:
                with Image.open(first) as im:
                    res["width"], res["height"] = im.size
        except Exception:  # noqa: BLE001 - the size is only a hint
            pass
        return web.json_response(res)

    async def ai_workflows(request):
        from . import paint_generate as G
        body = await body_of(request)
        try:
            res = await off(comp_ai.workflows_for, str(body.get("kind") or ""), str(body.get("prompt") or ""),
                            folder_paths, node_classes())
        except (comp_ai.AiError, G.GenerateError, ValueError, OSError) as e:
            return err(e)
        return web.json_response(res, headers={"Cache-Control": "no-cache"})

    async def ai_models(request):
        from . import paint_generate as G
        body = await body_of(request)
        try:
            res = await off(comp_ai.models_for, str(body.get("action") or ""), folder_paths,
                            wid=body.get("workflow") or None, graph=body.get("graph"),
                            kind=str(body.get("kind") or "") or None, prompt=str(body.get("prompt") or ""),
                            node_classes=node_classes())
        except (comp_ai.AiError, G.GenerateError, ValueError, OSError) as e:
            return err(e)
        return web.json_response(res, headers={"Cache-Control": "no-cache"})

    async def vfx_finish(request):
        from . import clip_vfx
        body = await body_of(request)
        refs = body.get("results")
        if not isinstance(refs, list) or not refs:
            return err("send the results")
        paths = [output_ref(r) if isinstance(r, dict) else None for r in refs[:64]]
        try:
            res = await off(comp_vfx.finish, str(body.get("job") or ""), paths, folder_paths.get_output_directory(),
                            may_use=path_access.may_serve)
        except (comp_vfx.VfxNodeError, clip_vfx.VfxError) as e:
            return web.json_response({"error": str(e), **e.extra}, status=e.status)
        except (ValueError, OSError) as e:
            return err(e)
        return web.json_response(res)

    async def grain(request):
        from . import comp_grain
        body = await body_of(request)
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403)
        comp = body.get("comp")
        if not isinstance(comp, dict):
            return err("'comp' (the comp as it stands) is needed")
        frames = body.get("frames")
        if not isinstance(frames, list) or not all(isinstance(f, (int, float)) and not isinstance(f, bool) for f in frames):
            return err("'frames' must be a list of frame numbers")
        sources = comp_io.Sources(path, allow=path_access.may_serve, allow_lut=path_access.is_allowed)
        try:
            res = await off(comp_grain.analyse, comp, str(body.get("node") or ""), frames, sources,
                            ocio=comp_io.ocio_hook(path, path_access.is_allowed))
        except (comp_grain.GrainError, ValueError, OSError) as e:
            return err(e)
        finally:
            sources.close()
        return web.json_response(res)

    # ── An agent's request the open page carries out (edit_comp's run_ai): run an AI node ──
    # The AI nodes' workflows are made into prompts by ComfyUI's own page, and their results are written into the
    # comp by its editor, so the page does it - as rig_routes' /rig/agent does for the 3D space.
    agent_asks = {}

    async def comp_agent(request):
        body = await body_of(request)
        if body.get("action") != "ai_run":
            return err("action is ai_run")
        path = abspath(body.get("path"))
        why = comp_path_ok(path)
        if why:
            return err(why, 403)
        if not os.path.isfile(path):
            return err("no such comp", 404)
        if not str(body.get("node") or "").strip():
            return err("name the AI node (its id or name)")
        if send is None:
            return err("the viewer's page cannot be reached", 501)
        for old in [k for k, v in agent_asks.items() if v["state"] in ("done", "error")][:max(0, len(agent_asks) - 40)]:
            agent_asks.pop(old, None)
        aid = secrets.token_hex(8)
        args = {"path": path, "node": str(body.get("node")).strip()}
        for k in ("first", "last"):
            if isinstance(body.get(k), int) and not isinstance(body.get(k), bool) and body[k] >= 0:
                args[k] = body[k]
        agent_asks[aid] = {"id": aid, "action": "ai_run", "state": "sent", "sent": time.time()}
        send("imageviewer.comp.agent", {"id": aid, "action": "ai_run", "args": args})
        return web.json_response(agent_asks[aid])

    async def comp_agent_state(request):
        ask = agent_asks.get(request.query.get("id") or "")
        if not ask:
            return err("no such request", 404)
        out = dict(ask)
        if out["state"] == "sent" and time.time() - out["sent"] > 30:
            out["note"] = "no page has taken it yet: is ComfyUI open in a browser with the viewer?"
        return web.json_response(out)

    async def comp_agent_done(request):
        body = await body_of(request)
        ask = agent_asks.get(str(body.get("id") or ""))
        if not ask:
            return err("no such request", 404)
        if body.get("state") not in ("running", "done", "error"):
            return err("state is running, done or error")
        ask["state"] = body["state"]
        for k in ("result", "error", "progress"):
            if k in body:
                ask[k] = body[k]
        return web.json_response({"ok": True})

    async def get_formats(request):
        return web.json_response(comp_io.formats(), headers={"Cache-Control": "no-cache"})

    # The Cache nodes' frames on disk (comp_cache.py).
    from . import comp_cache
    comp_cache.register(add, web, path_access)

    for prefix in ("/imageviewer", "/api/imageviewer"):
        add("GET", f"{prefix}/comp_formats", get_formats)
        add("GET", f"{prefix}/comp_ocio", get_ocio)
        add("GET", f"{prefix}/comp_lut", get_lut)
        add("GET", f"{prefix}/comp_cdl", cdl)
        add("POST", f"{prefix}/comp_cdl", cdl)
        add("POST", f"{prefix}/comp_ai", ai_prepare)
        add("POST", f"{prefix}/comp_ai_place", ai_place)
        add("POST", f"{prefix}/comp_ai_batch", ai_batch)
        add("POST", f"{prefix}/comp_ai_batch_place", ai_batch_place)
        add("POST", f"{prefix}/comp_agent", comp_agent)
        add("GET", f"{prefix}/comp_agent", comp_agent_state)
        add("POST", f"{prefix}/comp_agent_done", comp_agent_done)
        add("POST", f"{prefix}/comp_ai_models", ai_models)
        add("POST", f"{prefix}/comp_ai_workflows", ai_workflows)
        add("POST", f"{prefix}/comp_ai_inspect", ai_inspect)
        add("POST", f"{prefix}/comp_ai_custom", ai_custom)
        add("POST", f"{prefix}/comp_ai_custom_place", ai_custom_place)
        add("POST", f"{prefix}/comp_grain", grain)
        add("POST", f"{prefix}/comp_vfx", vfx_prepare)
        add("POST", f"{prefix}/comp_vfx_finish", vfx_finish)
        add("GET", f"{prefix}/comp", get_comp)
        add("POST", f"{prefix}/comp", save_comp)
        add("POST", f"{prefix}/comp_new", new_comp)
        add("POST", f"{prefix}/comp_save_as", save_as)
        add("GET", f"{prefix}/comp_source", get_source)
        add("GET", f"{prefix}/comp_pixels", get_pixels)
        add("GET", f"{prefix}/comp_deep", get_deep)
        add("GET", f"{prefix}/comp_camera", get_camera)
        add("GET", f"{prefix}/comp_render", render)
        add("POST", f"{prefix}/comp_render", render)
        add("GET", f"{prefix}/comp_track", track)
        add("POST", f"{prefix}/comp_track", track)
        add("GET", f"{prefix}/comp_export_nuke", export_nuke)
        add("POST", f"{prefix}/comp_write_plan", write_plan)
        add("GET", f"{prefix}/comp_write", render_writes)
        add("POST", f"{prefix}/comp_write", render_writes)
        add("POST", f"{prefix}/comp_write_3d", take_3d)
        add("GET", f"{prefix}/comp_3d_pending", pending_3d)
        add("POST", f"{prefix}/comp_metadata", get_metadata)
        add("GET", f"{prefix}/comp_autosave", autosave)
        add("POST", f"{prefix}/comp_autosave", autosave)
        add("POST", f"{prefix}/comp_ops", ops)
        add("GET", f"{prefix}/comp_summary", summary)
        add("POST", f"{prefix}/comp_relink", relink)
        add("POST", f"{prefix}/comp_open_dialog", open_dialog)
        add("GET", f"{prefix}/comp_localise", localise)
        add("POST", f"{prefix}/comp_localise", localise)
        add("POST", f"{prefix}/comp_farm", farm)
        add("POST", f"{prefix}/comp_export_nuke", export_nuke)
    # The tool library: groups saved as tools, per OS user (comp_tools.py).
    from . import comp_tools
    comp_tools.register(add, web=web, path_access=path_access)

"""HTTP routes: what an agent (via agentY or agentY-mcp) and the
viewer use to reach the worlds while ComfyUI is running.

Mounted under /imageviewer/worlds/ and /bepic_worlds/. Reads are GET; anything that makes, changes or
opens something is POST, so a link or an <img> on some page can't. Every world
lives under <output>/worlds, reached only through sanitised names; a reference
image given by path must sit in ComfyUI's input, output or temp folder. No
route starts a process.
"""

import asyncio
import json
import os

import folder_paths
from aiohttp import web
from server import PromptServer

from . import store as store_mod
from . import slots as slots_mod
from .store import WorldStore

_store = None


def store():
    global _store
    root = os.path.join(folder_paths.get_output_directory(), "worlds")
    if _store is None or _store.root != os.path.abspath(root):
        _store = WorldStore(root)
    return _store


def _comfy_dirs():
    out = []
    for get in (folder_paths.get_input_directory, folder_paths.get_output_directory,
                folder_paths.get_temp_directory):
        try:
            out.append(os.path.realpath(get()))
        except Exception:
            pass
    return out


def resolve_image(ref):
    """An image an API caller named: {filename, subfolder, type} as ComfyUI's
    own /view takes it, or a path — either way, inside input/output/temp."""
    if not ref:
        return None
    if isinstance(ref, dict):
        base = {"input": folder_paths.get_input_directory,
                "output": folder_paths.get_output_directory,
                "temp": folder_paths.get_temp_directory}.get(ref.get("type") or "input")
        if base is None:
            raise ValueError("type must be input, output or temp")
        path = os.path.join(base(), ref.get("subfolder") or "", ref.get("filename") or "")
    else:
        path = str(ref)
        if not os.path.isabs(path):
            path = os.path.join(folder_paths.get_input_directory(), path)
    real = os.path.realpath(path)
    for d in _comfy_dirs():
        try:
            if os.path.commonpath([real, d]) == d:
                if not os.path.isfile(real):
                    raise ValueError(f"no such image: {ref}")
                return real
        except ValueError as e:
            if "no such image" in str(e):
                raise
            continue
    raise ValueError("images must be in ComfyUI's input, output or temp folder "
                     "(upload one with /upload/image first)")


def view_ref(path):
    """{filename, subfolder, type} for a file under output — how a remote
    caller fetches it through ComfyUI's /view."""
    if not path:
        return None
    out = os.path.realpath(folder_paths.get_output_directory())
    real = os.path.realpath(path)
    try:
        if os.path.commonpath([real, out]) != out:
            return None
    except ValueError:
        return None
    sub = os.path.relpath(os.path.dirname(real), out)
    return {"filename": os.path.basename(real), "subfolder": "" if sub == "." else sub.replace(os.sep, "/"),
            "type": "output"}


_FILE_KEYS = ("glb", "texture", "albedo", "normal", "roughness", "height", "mask", "panorama", "video", "file")


def resolve_op_files(ops):
    """Edit operations may name files as ComfyUI does ({filename, subfolder,
    type}) — the agent gets those back from its runs. Each becomes a path,
    inside input/output/temp only."""
    if isinstance(ops, dict):
        ops = [ops]
    for op in ops or []:
        if not isinstance(op, dict):
            continue
        for key in _FILE_KEYS:
            v = op.get(key)
            if isinstance(v, dict) or (isinstance(v, str) and v):
                op[key] = resolve_image(v)
    return ops


def _save_to_input(image, subfolder, filename):
    folder = os.path.join(folder_paths.get_input_directory(), subfolder)
    os.makedirs(folder, exist_ok=True)
    image.save(os.path.join(folder, filename))
    return {"filename": filename, "subfolder": subfolder.replace(os.sep, "/"), "type": "input"}


def open_in_viewer(name, version=None, focus=True):
    """Show a world in the Image Viewer viewer: its own tab, replaced if already open.
    `focus` brings the tab forward; a refresh (pins resolved) leaves the user
    where they are."""
    scene = store().scene_for_viewer(name, version)
    PromptServer.instance.send_sync("imageviewer.viewer.update", {
        "tabs": {f"world:{name}": []},
        "unique_id": None,
        "scene_data": json.dumps(scene),
        "scene_replace": True,
        "tab_label": f"World: {name}",
        "focus_tab": bool(focus),
    })
    return {"opened": name, "version": (scene.get("world") or {}).get("version")}


def _feedback_out(entries):
    out = []
    for f in entries:
        f = dict(f)
        f["snapshot_view"] = view_ref(f.get("snapshot"))
        out.append(f)
    return out


def _err(e, status=400):
    return web.json_response({"error": str(e)}, status=status)


async def _json(request):
    try:
        data = await request.json()
    except Exception:
        data = None
    if not isinstance(data, dict):
        raise ValueError("send a JSON object")
    return data


def register():
    routes = PromptServer.instance.routes
    # Keep old workflows and agents working without requiring the standalone pack.
    legacy = {r.path for r in routes if hasattr(r, "path")}
    _register(routes, "/imageviewer/worlds")
    if "/bepic_worlds/info" not in legacy:
        _register(routes, "/bepic_worlds")


def _register(routes, prefix):

    @routes.get(prefix + "/info")
    async def info(_request):
        from . import __version__
        try:
            with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "SCHEMA.md"), encoding="utf-8") as fh:
                schema = fh.read()
        except OSError:
            schema = None
        return web.json_response({"root": store().root, "version": __version__,
                                  "ops": store_mod.OPS, "schema": schema})

    @routes.get(prefix + "/list")
    async def list_worlds(_request):
        s = store()
        return web.json_response({"worlds": [
            {"name": n, "version": s.version(n), "open_feedback": len(s.feedback(n, "open"))}
            for n in s.names()]})

    @routes.get(prefix + "/world")
    async def get_world(request):
        try:
            name = request.query.get("name", "")
            if request.query.get("summary"):
                return web.json_response(store().summary(name))
            v = request.query.get("version")
            return web.json_response(store().load(name, int(v) if v else None))
        except FileNotFoundError as e:
            return _err(e, 404)
        except Exception as e:
            return _err(e)

    @routes.post(prefix + "/create")
    async def create(request):
        try:
            d = await _json(request)
            kwargs = {k: d[k] for k in ("spec", "fov", "world_size", "eye_height", "seed", "pitch") if d.get(k) is not None}
            for k in ("depth", "heightmap", "panorama"):
                if d.get(k):
                    kwargs[k] = resolve_image(d[k])
            out = store().create(resolve_image(d.get("reference")), name=d.get("name") or "world",
                                 overwrite=bool(d.get("overwrite")), note=d.get("note") or "created", **kwargs)
            if d.get("open_in_viewer", True):
                out["viewer"] = open_in_viewer(out["name"])
            return web.json_response(out)
        except Exception as e:
            return _err(e)

    @routes.post(prefix + "/rebuild")
    async def rebuild(request):
        """Make a world again from what it was made from, with some settings
        changed — typically the `pitch` fit_camera measured. Body: {name,
        pitch?, fov?, spec?, world_size?, eye_height?, seed?, depth?, note?}."""
        try:
            d = await _json(request)
            changes = {k: d[k] for k in ("pitch", "fov", "spec", "world_size", "eye_height", "seed") if d.get(k) is not None}
            for k in ("depth", "heightmap", "panorama"):
                if d.get(k):
                    changes[k] = resolve_image(d[k])
            out = store().rebuild(store_mod.safe_name(d.get("name", "")), note=d.get("note") or "rebuilt", **changes)
            if d.get("open_in_viewer", True):
                out["viewer"] = open_in_viewer(out["name"])
            return web.json_response(out)
        except FileNotFoundError as e:
            return _err(e, 404)
        except Exception as e:
            return _err(e)

    @routes.post(prefix + "/edit")
    async def edit(request):
        try:
            d = await _json(request)
            ops = d.get("ops")
            if isinstance(ops, str):
                ops = json.loads(ops)
            # Off the server's loop: placing a scene model fits it to the
            # picture (seconds), and ComfyUI must keep answering meanwhile.
            resolved = resolve_op_files(ops)
            out = await asyncio.get_running_loop().run_in_executor(
                None, lambda: store().edit(d.get("name", ""), resolved, note=d.get("note", "")))
            if d.get("open_in_viewer", True):
                out["viewer"] = open_in_viewer(out["name"])
            return web.json_response(out)
        except FileNotFoundError as e:
            return _err(e, 404)
        except Exception as e:
            return _err(e)

    @routes.post(prefix + "/revert")
    async def revert(request):
        try:
            d = await _json(request)
            out = store().revert(d.get("name", ""), int(d.get("version")), note=d.get("note", ""))
            if d.get("open_in_viewer", True):
                out["viewer"] = open_in_viewer(out["name"])
            return web.json_response(out)
        except Exception as e:
            return _err(e)

    @routes.post(prefix + "/open")
    async def open_route(request):
        try:
            d = await _json(request)
            return web.json_response(open_in_viewer(d.get("name", ""), d.get("version")))
        except FileNotFoundError as e:
            return _err(e, 404)
        except Exception as e:
            return _err(e)

    @routes.post(prefix + "/calibrate")
    async def calibrate(request):
        """Ask the open viewer to match a world to its reference picture. The
        measuring is done there (it renders); the result comes back as a new
        version with the error before and after in its note."""
        try:
            d = await _json(request)
            name = d.get("name", "")
            before = store().version(name)
            open_in_viewer(name)
            PromptServer.instance.send_sync("imageviewer.world.calibrate", {"name": name})
            return web.json_response({"requested": name, "version_before": before,
                                      "note": "the viewer saves the match as the next version"})
        except FileNotFoundError as e:
            return _err(e, 404)
        except Exception as e:
            return _err(e)

    @routes.post(prefix + "/stage_reference")
    async def stage_reference(request):
        """Put a world's reference picture where ComfyUI's LoadImage finds it."""
        try:
            d = await _json(request)
            name = store_mod.safe_name(d.get("name", ""))
            scene = store().load(name)
            cam = next((i for i in scene["items"] if i.get("id") == "refcam"), None)
            src = ((cam or {}).get("reference") or {}).get("src", {}).get("path")
            if not src or not os.path.isfile(src):
                raise FileNotFoundError("this world has no reference picture")
            from PIL import Image
            with Image.open(src) as im:
                ref = _save_to_input(im.convert("RGB"), "worlds_refs", f"{name}.png")
            return web.json_response({"reference": ref, "size": list(Image.open(src).size)})
        except FileNotFoundError as e:
            return _err(e, 404)
        except Exception as e:
            return _err(e)

    @routes.post(prefix + "/object_crops")
    async def object_crops(request):
        """SAM3 masks of one label → the objects, best first (whole, unoccluded,
        big), each with a clean crop for image-to-3D and the RGBA crop that
        textures the result. Body: {name, label, masks: [ComfyUI refs], limit?}."""
        try:
            d = await _json(request)
            name = store_mod.safe_name(d.get("name", ""))
            label = store_mod.safe_name(d.get("label") or "object").lower()
            from . import assets as assetsmod
            paths = [resolve_image(m) for m in d.get("masks") or []]
            found = assetsmod.instances(paths)
            scene = store().load(name)
            cam = next((i for i in scene["items"] if i.get("id") == "refcam"), None)
            ref = ((cam or {}).get("reference") or {}).get("src", {}).get("path")
            out = []
            for i, inst in enumerate(found[: int(d.get("limit") or 12)]):
                entry = {k: inst[k] for k in ("bbox", "area", "solidity", "whole", "clipped", "score")}
                if i < int(d.get("crops") or 1):
                    rgb, rgba, _box = assetsmod.object_crop(ref, inst["path"])
                    entry["crop"] = _save_to_input(rgb, f"worlds_crops/{name}", f"{label}_{i + 1}.png")
                    entry["texture"] = _save_to_input(rgba, f"worlds_crops/{name}", f"{label}_{i + 1}_rgba.png")
                try:
                    entry["placement"] = assetsmod.locate(scene, inst["bbox"])
                except ValueError as e:
                    entry["placement"] = {"error": str(e)}
                out.append(entry)
            return web.json_response({"label": label, "objects": out})
        except Exception as e:
            return _err(e)

    @routes.post(prefix + "/fit_camera")
    async def fit_camera(request):
        """The reference camera's tilt, from objects of known height in the
        picture. Body: {name, objects: [{bbox, height}]}. Changes nothing:
        rebuild the world with the returned `pitch` (create, overwrite) so
        floor, depth, lamps and objects all agree."""
        try:
            d = await _json(request)
            name = store_mod.safe_name(d.get("name", ""))
            meta = store().meta(name)
            scene = store().load(name)
            cam = next((i for i in scene["items"] if i.get("id") == "refcam"), {})
            w, h = cam.get("resolution", [1920, 1080])
            from . import assets as assetsmod
            pitch, each = assetsmod.fit_pitch(d.get("objects") or [], meta.get("fov", cam.get("fov", 50.0)),
                                              meta.get("eye_height", 1.7), w / max(1, h))
            before = (meta.get("analysis") or {}).get("pitch")
            return web.json_response({"pitch": pitch, "per_object": each, "pitch_before": before,
                                      "horizon": round(0.5 + __import__("math").tan(__import__("math").radians(pitch))
                                                       / (2 * __import__("math").tan(__import__("math").radians(meta.get("fov", 50.0)) / 2)), 4)})
        except Exception as e:
            return _err(e)

    @routes.get(prefix + "/slots")
    async def slots(_request):
        """The generative steps of world building and the workflows that fill
        them (slots/slots.json), with the choice made for each."""
        try:
            return web.json_response({"slots": slots_mod.manifest(), "choices": slots_mod.choices(store().root)})
        except Exception as e:
            return _err(e)

    @routes.get(prefix + "/slot_template")
    async def slot_template(request):
        """One of the pack's slot workflows (API format), by name."""
        try:
            return web.json_response(slots_mod.template(request.query.get("name", "")))
        except FileNotFoundError as e:
            return _err(e, 404)
        except Exception as e:
            return _err(e)

    @routes.post(prefix + "/slots")
    async def choose_slot(request):
        """Choose the workflow for a slot: {slot, template} — a slot workflow
        of this pack, or the name of a template from the agent's library (it
        resolves those itself). An empty template goes back to the default."""
        try:
            d = await _json(request)
            return web.json_response({"choices": slots_mod.choose(store().root, d.get("slot", ""), d.get("template") or "")})
        except Exception as e:
            return _err(e)

    @routes.get(prefix + "/hdri_search")
    async def hdri_search(request):
        """HDR environments on Poly Haven that fit: ?query=words&time_of_day=
        &weather=&environment=&urban=true|false&limit= — each with a thumbnail
        to look at before choosing."""
        try:
            from . import hdri as hdrimod
            q = request.query
            urban = q.get("urban")
            args = dict(query=q.get("query", ""), time_of_day=q.get("time_of_day") or None,
                        weather=q.get("weather") or None, environment=q.get("environment") or None,
                        urban=None if urban in (None, "") else urban.lower() in ("1", "true", "yes"),
                        open_sky=str(q.get("open_sky") or "").lower() in ("1", "true", "yes"),
                        limit=int(q.get("limit") or 8))
            hits = await asyncio.get_running_loop().run_in_executor(None, lambda: hdrimod.search(**args))
            return web.json_response({"source": "Poly Haven (CC0)", "matches": hits})
        except Exception as e:
            return _err(e)

    @routes.post(prefix + "/hdri")
    async def hdri_apply(request):
        """Download a Poly Haven HDRI and make it a world's environment, as a
        new version: {name, id, resolution? ('4k'), sun? ('match' | 'keep'),
        lighting? (true), note?}."""
        try:
            from . import hdri as hdrimod
            d = await _json(request)
            name = store_mod.safe_name(d.get("name", ""))
            s = store()
            if not s.exists(name):
                return _err(f"no world '{name}'", 404)
            aid, res = str(d.get("id") or ""), str(d.get("resolution") or "4k")
            loop = asyncio.get_running_loop()
            path = await loop.run_in_executor(None, lambda: hdrimod.fetch(aid, res, os.path.join(s.root, "_hdri")))
            op = {"op": "set_hdri", "file": path, "source": "Poly Haven", "license": "CC0",
                  "url": f"https://polyhaven.com/a/{aid}", "title": aid,
                  "sun": d.get("sun") or "match", "lighting": d.get("lighting", True)}
            out = await loop.run_in_executor(None, lambda: s.edit(
                name, [op], note=d.get("note") or f"environment: Poly Haven HDRI '{aid}' ({res})"))
            if d.get("open_in_viewer", True):
                out["viewer"] = open_in_viewer(out["name"])
            env = next((i for i in s.load(name)["items"] if i.get("id") == "env"), {})
            out["sun"] = env.get("sun")
            out["hdri"] = {"id": aid, "resolution": res, "file": path}
            return web.json_response(out)
        except Exception as e:
            return _err(e)

    @routes.post(prefix + "/cutout")
    async def cutout(request):
        """An object picture + its mask → the crop an image-to-3D model wants
        (on white, square) and the RGBA picture that textures the mesh.
        Body: {name, image, mask, label?}."""
        try:
            d = await _json(request)
            name = store_mod.safe_name(d.get("name", "") or "props")
            label = store_mod.safe_name(d.get("label") or "object").lower()
            from . import assets as assetsmod
            rgb, rgba, _box = assetsmod.object_crop(resolve_image(d.get("image")), resolve_image(d.get("mask")))
            return web.json_response({"crop": _save_to_input(rgb, f"worlds_crops/{name}", f"{label}.png"),
                                      "texture": _save_to_input(rgba, f"worlds_crops/{name}", f"{label}_rgba.png")})
        except Exception as e:
            return _err(e)

    @routes.post(prefix + "/material_crop")
    async def material_crop(request):
        """A tileable patch of a surface in the reference, for a material model.
        Body: {name, box: [x0, y0, x1, y1] (0..1) — or masks: [ComfyUI refs]
        (SAM3's masks of the surface; the clearest near patch is picked) —, label?}."""
        try:
            d = await _json(request)
            name = store_mod.safe_name(d.get("name", ""))
            label = store_mod.safe_name(d.get("label") or "surface").lower()
            from . import assets as assetsmod
            scene = store().load(name)
            cam = next((i for i in scene["items"] if i.get("id") == "refcam"), None)
            ref = ((cam or {}).get("reference") or {}).get("src", {}).get("path")
            if d.get("masks") and not d.get("box"):
                box = assetsmod.surface_box([resolve_image(m) for m in d["masks"]], reference=ref)
            else:
                box = [float(v) for v in d.get("box") or []]
            if len(box) != 4:
                raise ValueError("give box: [x0, y0, x1, y1] in 0..1, or masks of the surface")
            scene = store().load(name)
            cam = next((i for i in scene["items"] if i.get("id") == "refcam"), None)
            ref = ((cam or {}).get("reference") or {}).get("src", {}).get("path")
            patch_im = assetsmod.material_crop(ref, box)
            return web.json_response({"patch": _save_to_input(patch_im, f"worlds_crops/{name}", f"mat_{label}.png"),
                                      "box": box})
        except Exception as e:
            return _err(e)

    @routes.get(prefix + "/feedback")
    async def feedback_list(request):
        try:
            status = request.query.get("status") or None
            return web.json_response({"feedback": _feedback_out(
                store().feedback(request.query.get("name", ""), None if status == "all" else status))})
        except Exception as e:
            return _err(e)

    @routes.post(prefix + "/feedback")
    async def feedback_add(request):
        try:
            d = await _json(request)
            entry = store().add_feedback(d.get("name", ""), d.get("text", ""), point=d.get("point"),
                                         camera=d.get("camera"), snapshot=d.get("snapshot"),
                                         version=d.get("version"), author=d.get("author") or "user")
            return web.json_response(_feedback_out([entry])[0])
        except FileNotFoundError as e:
            return _err(e, 404)
        except Exception as e:
            return _err(e)

    @routes.post(prefix + "/feedback/resolve")
    async def feedback_resolve(request):
        try:
            d = await _json(request)
            out = store().resolve_feedback(d.get("name", ""), d.get("ids") or [],
                                           reply=d.get("reply", ""), version=d.get("version"))
            if out["resolved"]:
                # The pins go from the viewer now, not on the next edit.
                open_in_viewer(d.get("name", ""), focus=False)
            return web.json_response(out)
        except Exception as e:
            return _err(e)

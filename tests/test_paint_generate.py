"""Paint's Generate with ready-made workflows (paint_generate.py) through the REAL routes: the built-in
table, the slots found in a workflow, the missing-model check, the crop and the PNG a workflow loads,
placing the result back as a layer, and the user's own workflow kept in place of a built-in one.

    python -m unittest discover -s tests -p test_paint_generate.py
"""
import asyncio
import importlib
import json
import os
import shutil
import sys
import tempfile
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_edit_takes import _load, web  # noqa: E402

if web is not None:
    from aiohttp.test_utils import TestClient, TestServer


@unittest.skipIf(web is None, "needs aiohttp")
class PaintGenerate(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        cls.flows = os.path.join(cls.tmp, "flows")
        os.environ["IMAGE_VIEWER_PAINT_WORKFLOWS"] = cls.flows
        cls.sent = []
        cls.app, cls.dirs, cls.pkg = _load(cls.tmp, cls.sent)
        cls.G = importlib.import_module(cls.pkg + ".paint_generate")
        cls.P = importlib.import_module(cls.pkg + ".paint_io")
        api = importlib.import_module(cls.pkg + ".viewer_api")
        cls.fp = api.folder_paths
        cls.have = set()
        cls.fp.get_full_path = lambda folder, name: (f"/models/{folder}/{name}" if name in cls.have or "*" in cls.have else None)
        cls.listed = {}
        cls.fp.get_filename_list = lambda folder: list(cls.listed.get(folder, []))
        from PIL import Image
        cls.png = os.path.join(cls.dirs["output"], "pic.png")
        a = np.zeros((100, 200, 4), np.uint8)
        a[..., 2] = 200
        a[..., 3] = 255
        Image.fromarray(a, "RGBA").save(cls.png)

    @classmethod
    def tearDownClass(cls):
        os.environ.pop("IMAGE_VIEWER_PAINT_WORKFLOWS", None)
        for k in [k for k in sys.modules if k == cls.pkg or k.startswith(cls.pkg + ".")]:
            sys.modules.pop(k, None)
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def setUp(self):
        shutil.rmtree(self.flows, ignore_errors=True)
        self.have.clear()
        self.have.add("*")
        self.listed.clear()

    def run_c(self, fn):
        async def go():
            app = web.Application(client_max_size=1 << 28)
            for r in self.app.router.routes():
                app.router.add_route(r.method, r.resource.canonical, r.handler)
            async with TestClient(TestServer(app)) as client:
                return await fn(client)
        return asyncio.run(go())

    @staticmethod
    async def j(c, route, body):
        r = await c.post(route, json=body)
        return r.status, await r.json()

    async def open_with_selection(self, c, rect=(60, 30, 40, 20)):
        st, d = await self.j(c, "/imageviewer/paint/open", {"path": self.png})
        self.assertEqual(st, 200, d)
        tok = d["token"]
        x, y, w, h = rect
        st, d = await self.j(c, "/imageviewer/paint/doc", {"doc": tok, "write": False,
                                                           "ops": [{"op": "select", "mode": "rect", "x": x, "y": y, "w": w, "h": h}]})
        self.assertEqual(st, 200, d)
        return tok

    def fake_result(self, w, h, rgb=(255, 0, 0)):
        from PIL import Image
        folder = os.path.join(self.dirs["output"], "paint", "generate")
        os.makedirs(folder, exist_ok=True)
        a = np.zeros((h, w, 4), np.uint8)
        a[..., :3] = rgb
        a[..., 3] = 255
        Image.fromarray(a, "RGBA").save(os.path.join(folder, "fill_00001_.png"))
        return {"filename": "fill_00001_.png", "subfolder": "paint/generate", "type": "output"}

    def test_every_built_in_workflow_has_its_slots(self):
        for e in self.G.builtins():
            _e, g = self.G._builtin(e["id"])
            if e.get("template") and g is None:
                continue                    # read from ComfyUI's own templates, not installed here
            for a in e["actions"]:
                self.assertIn(a, self.G.ACTIONS)
            if e.get("format") == "ui":
                # Kept as the canvas has it: the slots are titles, at the top or inside a subgraph.
                nodes = list(g["nodes"]) + [n for sg in (g.get("definitions") or {}).get("subgraphs", []) for n in sg["nodes"]]
                titles = {str(n.get("title") or "").lower() for n in nodes}
                self.assertTrue({"paint:image", "paint:output"} <= titles, e["id"])
                if set(e["actions"]) & {"fill", "edit"}:
                    self.assertIn("paint:prompt", titles, e["id"])
                for ref in (e.get("tune") or []) + (e.get("optional") or []):
                    self.assertTrue(str(ref).lower() in titles or any(str(n["id"]) == str(ref) for n in nodes), (e["id"], ref))
                ids = {n["id"] for n in g["nodes"]}
                for L in g.get("links") or []:
                    self.assertTrue(L[1] in ids and L[3] in ids, (e["id"], L))
                continue
            s = self.G.detect_slots(g, e.get("prompt_input"))
            self.assertTrue(s["image"] and s["output"], e["id"])
            if set(e["actions"]) & {"fill", "edit"}:
                self.assertTrue(s["prompt"], e["id"])
            for m in e.get("models") or []:
                if m.get("url"):
                    self.assertTrue(self.G._allowed_url(m["url"]), (e["id"], m["url"]))
        # Every action has a default, the first in the table.
        self.assertEqual(self.G.choices()["fill"], "flux_fill")
        self.assertEqual(self.G.choices()["remove"], "flux_fill")
        self.assertEqual(self.G.choices()["upscale"], "upscale_model")

    def test_a_workflow_whose_nodes_are_not_installed_is_not_offered(self):
        L = self.G.listing(self.fp, {"LoadImage", "SaveImage", "ImageUpscaleWithModel", "UpscaleModelLoader"})
        ids = [w["id"] for w in L["actions"]["upscale"]["workflows"]]
        self.assertIn("upscale_model", ids)
        self.assertNotIn("crystal", ids)                       # its partner node is not here
        self.assertEqual(L["actions"]["select_objects"]["workflows"], [])
        self.assertEqual(L["actions"]["select_objects"]["choice"], "agent")
        # Everything there: every edit model is offered for fill, remove and extend too.
        L = self.G.listing(self.fp, None)
        for a in ("fill", "remove", "extend", "edit"):
            ids = {w["id"] for w in L["actions"][a]["workflows"]}
            self.assertTrue({"flux_kontext_pro", "qwen3_edit", "nano_banana21_edit", "flux2_klein_9b_edit"} <= ids, a)
        bg = {w["id"] for w in L["actions"]["background"]["workflows"]}
        self.assertTrue({"birefnet", "bria_rmbg", "recraft_rmbg", "rmbg2", "rmbg_birefnet_general"} <= bg)
        up = {w["id"] for w in L["actions"]["upscale"]["workflows"]}
        self.assertTrue({"magnific_creative", "magnific_precise", "crystal"} <= up)

    def test_an_edit_model_sees_the_place_as_grey_and_is_told_so(self):
        async def go(c):
            tok = await self.open_with_selection(c)
            st, d = await self.j(c, "/imageviewer/paint/generate",
                                 {"token": tok, "action": "fill", "workflow": "qwen3_edit", "prompt": "a red ball"})
            self.assertEqual(st, 200, d)
            self.assertTrue(d["grey"])
            g = d["graphs"][0]
            words = [v for n in g.values() for k, v in n["inputs"].items() if k in ("prompt", "model.prompt") and v]
            self.assertEqual(len(words), 1)
            self.assertIn("a red ball", words[0])
            self.assertIn("grey", words[0])
            name = next(n["inputs"]["image"] for n in g.values() if n["class_type"] == "LoadImage")
            from PIL import Image
            im = np.asarray(Image.open(os.path.join(self.dirs["input"], name)).convert("RGBA"))
            th, tw = im.shape[:2]
            self.assertEqual(tuple(im[th // 2, tw // 2]), (128, 128, 128, 255))   # the selection: flat grey, opaque
            self.assertEqual(tuple(im[2, 2, :3]), (0, 0, 200))                    # around it: the picture
            # It comes back through the selection all the same.
            st, p = await self.j(c, "/imageviewer/paint/generate_place", {"job": d["job"], "image": self.fake_result(tw, th)})
            self.assertEqual(p["ops"][0]["mask"], "selection")
            # A model that takes a mask gets the mask, not grey.
            st, d = await self.j(c, "/imageviewer/paint/generate",
                                 {"token": tok, "action": "fill", "workflow": "flux_fill", "prompt": "a red ball"})
            self.assertFalse(d["grey"])
        self.run_c(go)

    @staticmethod
    def sam3_prompt():
        """What ComfyUI makes of the SAM3 group on the canvas (its subgraph flattened as "99:<inner>")."""
        return {"79": {"class_type": "LoadImage", "_meta": {"title": "paint:image"}, "inputs": {"image": "x.png", "upload": "image"}},
                "99:77": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "sam3.1_multiplex_fp16.safetensors"}},
                "99:78": {"class_type": "CLIPTextEncode", "_meta": {"title": "paint:prompt"}, "inputs": {"text": "guitar", "clip": ["99:77", 1]}},
                "99:75": {"class_type": "SAM3_Detect", "_meta": {"title": "paint:tune"},
                          "inputs": {"model": ["99:77", 0], "image": ["79", 0], "conditioning": ["99:78", 0],
                                     "bboxes": ["901", 0], "threshold": 0.5, "refine_iterations": 2, "individual_masks": False}},
                "901": {"class_type": "PrimitiveBoundingBox", "_meta": {"title": "paint:box"}, "inputs": {"x": 0, "y": 0, "width": 512, "height": 512}},
                "902": {"class_type": "MaskToImage", "inputs": {"mask": ["99:75", 0]}},
                "903": {"class_type": "SaveImage", "_meta": {"title": "paint:output"}, "inputs": {"images": ["902", 0], "filename_prefix": "x"}}}

    def test_select_objects_by_words_or_by_the_selections_box_with_its_settings(self):
        async def go(c):
            tok = await self.open_with_selection(c)
            # Runs from the canvas: without ComfyUI's prompt of the group it is refused.
            st, d = await self.j(c, "/imageviewer/paint/generate", {"token": tok, "action": "select_objects", "workflow": "sam3", "prompt": "a cup"})
            self.assertEqual(st, 400, d)
            st, d = await self.j(c, "/imageviewer/paint/generate", {"token": tok, "action": "select_objects", "workflow": "sam3",
                                                                    "graph": {"output": self.sam3_prompt()}})
            self.assertEqual(st, 400, d)                          # neither words nor the box
            # By words: the box is left out (and the input it fed), the settings applied.
            st, d = await self.j(c, "/imageviewer/paint/generate", {"token": tok, "action": "select_objects", "workflow": "sam3",
                                                                    "prompt": "a cup", "graph": self.sam3_prompt(),
                                                                    "tune": {"paint:tune": {"threshold": 0.3, "model": "no", "nope": 1}}})
            self.assertEqual(st, 200, d)
            g = d["graphs"][0]
            self.assertEqual(g["99:78"]["inputs"]["text"], "a cup")
            self.assertNotIn("901", g)
            self.assertNotIn("bboxes", g["99:75"]["inputs"])
            self.assertEqual(g["99:75"]["inputs"]["threshold"], 0.3)
            self.assertEqual(g["99:75"]["inputs"]["model"], ["99:77", 0])      # a link is not a setting
            self.assertEqual(d["box"], [0, 0, 200, 100])                       # the whole picture
            # By the box: the selection's box (60, 30, 40 x 20), no words, the text node left out.
            st, d = await self.j(c, "/imageviewer/paint/generate", {"token": tok, "action": "select_objects", "workflow": "sam3",
                                                                    "box": True, "graph": self.sam3_prompt()})
            self.assertEqual(st, 200, d)
            g = d["graphs"][0]
            sx = d["size"][0] / 200
            self.assertEqual(g["901"]["inputs"], {"x": round(60 * sx), "y": round(30 * sx), "width": round(40 * sx), "height": round(20 * sx)})
            self.assertNotIn("99:78", g)
            self.assertNotIn("conditioning", g["99:75"]["inputs"])
            # What came back is the selection; nothing found says so.
            from PIL import Image
            folder = os.path.join(self.dirs["output"], "paint", "generate")
            os.makedirs(folder, exist_ok=True)
            a = np.zeros((100, 200, 3), np.uint8)
            Image.fromarray(a, "RGB").save(os.path.join(folder, "none.png"))
            a[30:50, 60:100] = 255
            Image.fromarray(a, "RGB").save(os.path.join(folder, "cup.png"))
            st, p = await self.j(c, "/imageviewer/paint/generate_place", {"job": d["job"], "image": {"filename": "none.png", "subfolder": "paint/generate", "type": "output"}})
            self.assertEqual(st, 400, p)
            st, p = await self.j(c, "/imageviewer/paint/generate_place", {"job": d["job"], "image": {"filename": "cup.png", "subfolder": "paint/generate", "type": "output"}})
            self.assertEqual(st, 200, p)
            self.assertEqual((p["ops"][0]["op"], p["ops"][0]["mode"]), ("select", "file"))
        self.run_c(go)

    def test_a_matte_is_the_alpha_when_there_is_one_else_the_brightness(self):
        a = np.zeros((4, 4, 4), np.uint8)
        a[..., :3] = 255
        a[..., 3] = 255
        a[0, 0, 3] = 0
        m = self.G.matte_of(a)
        self.assertEqual((m[0, 0], m[1, 1]), (0, 255))
        b = np.zeros((4, 4, 4), np.uint8)
        b[..., 3] = 255
        b[2, 2, :3] = 255
        m = self.G.matte_of(b)
        self.assertEqual((m[0, 0], m[2, 2]), (0, 255))

    def test_model_downloads_only_from_hugging_face_into_the_model_folder(self):
        self.assertTrue(self.G._allowed_url("https://huggingface.co/Comfy-Org/x/resolve/main/a.safetensors"))
        for bad in ("http://huggingface.co/a", "https://evil.example/a", "https://huggingface.co.evil.example/a", "file:///etc/passwd"):
            self.assertFalse(self.G._allowed_url(bad), bad)
        for bad in ("../x.safetensors", "/abs.safetensors", "C:x", "a/../../b"):
            with self.assertRaises(self.G.GenerateError):
                self.G._safe_model_name(bad)
        self.have.clear()
        root = os.path.join(self.tmp, "models")
        old = getattr(self.fp, "get_folder_paths", None)
        self.fp.get_folder_paths = lambda d: [os.path.join(root, d)]
        try:
            plan = self.G.download_plan("sam3", self.fp, sizes=False)
        finally:
            if old is not None:
                self.fp.get_folder_paths = old
        f = plan["files"][0]
        self.assertEqual((f["name"], f["folder"]), ("sam3.1_multiplex_fp16.safetensors", "checkpoints"))
        self.assertTrue(f["url"].startswith("https://huggingface.co/"))
        self.assertEqual(f["to"], os.path.join(root, "checkpoints", "sam3.1_multiplex_fp16.safetensors"))
        self.assertEqual(plan["unknown"], [])

    def test_a_model_download_writes_the_install_log(self):
        import io
        import time as _t
        import urllib.request
        L = importlib.import_module(self.pkg + ".install_log")
        root = os.path.join(self.tmp, "models_log")
        old = getattr(self.fp, "get_folder_paths", None)
        self.fp.get_folder_paths = lambda d: [os.path.join(root, d)]
        data = b"x" * (3 * self.G.CHUNK + 5)

        class Answer(io.BytesIO):
            headers = {"Content-Length": str(len(data))}

        real = urllib.request.urlopen
        urllib.request.urlopen = lambda req, timeout=60: Answer(data)
        try:
            job = self.G.start_file_download([{"name": "w.safetensors", "folder": "detection",
                                               "url": "https://huggingface.co/a/b/resolve/main/w.safetensors"}],
                                              self.fp, "sam3d_body")
            for _ in range(200):
                if self.G.download_status(job)["state"] != "running":
                    break
                _t.sleep(0.02)
        finally:
            urllib.request.urlopen = real
            if old is not None:
                self.fp.get_folder_paths = old
        st = self.G.download_status(job)
        self.assertEqual(st["state"], "done", st)
        self.assertEqual(st["log"], job)                       # the page opens the log window by the job's id
        v = L.get(job).view()
        self.assertEqual(v["state"], "done")
        self.assertEqual(v["kind"], "download")
        text = "\n".join(v["lines"])
        self.assertIn("GET https://huggingface.co/a/b/resolve/main/w.safetensors", text)
        self.assertIn("w.safetensors: done", text)
        self.assertEqual(v["lines"][-1], "-- done --")
        self.assertTrue(os.path.isfile(os.path.join(root, "detection", "w.safetensors")))

    def test_the_install_log_keeps_its_last_lines_and_says_what_it_dropped(self):
        L = importlib.import_module(self.pkg + ".install_log")
        log = L.new("t", "install")
        log.say("a\r\n")
        log.say("50%\r100%")                                  # a progress bar: the text after the last return
        log.say("b\nc")
        self.assertEqual(log.view()["lines"], ["a", "100%", "b", "c"])
        self.assertEqual(log.view(2)["lines"], ["b", "c"])
        for i in range(L.MAX_LINES + 10):
            log.say(str(i))
        v = log.view(0)
        self.assertEqual(len(v["lines"]), L.MAX_LINES)
        self.assertEqual(v["dropped"], 14)
        self.assertEqual(v["next"], L.MAX_LINES + 14)
        self.assertEqual(log.view(v["next"] - 1)["lines"], [str(L.MAX_LINES + 9)])
        self.assertFalse(v["can_stop"])
        log.finish("done")
        self.assertEqual(L.get(log.id).state, "done")
        self.assertFalse(L.stop(log.id))

    def test_slots_found_without_titles(self):
        g = {"3": {"class_type": "KSampler", "inputs": {"seed": 5, "steps": 4}},
             "4": {"class_type": "CLIPTextEncode", "_meta": {"title": "Negative"}, "inputs": {"text": "blurry"}},
             "5": {"class_type": "CLIPTextEncode", "inputs": {"text": "a cat"}},
             "7": {"class_type": "LoadImage", "inputs": {"image": "x.png"}},
             "8": {"class_type": "LoadImageMask", "inputs": {"image": "m.png", "channel": "alpha"}},
             "9": {"class_type": "SaveImage", "inputs": {"filename_prefix": "x"}}}
        s = self.G.detect_slots(g)
        self.assertEqual((s["image"], s["mask"], s["prompt"], s["output"], s["seeds"]),
                         ("7", "8", ["5", "text"], "9", [["3", "seed"]]))

    def test_listing_names_missing_models(self):
        self.have.clear()
        self.have.add("ae.safetensors")
        L = self.G.listing(self.fp, None)
        flux = next(w for w in L["actions"]["fill"]["workflows"] if w["id"] == "flux_fill")
        self.assertIn("flux1-fill-dev.safetensors", [m["what"] for m in flux["missing"]])
        self.assertNotIn("ae.safetensors", [m["what"] for m in flux["missing"]])
        self.assertTrue(any(w["api"] for w in L["actions"]["fill"]["workflows"]))

    def test_split_into_layers_runs_comfyuis_own_template_and_lays_in_every_layer(self):
        import importlib as IL
        pk = os.path.join(self.tmp, "tplpkgs", "comfyui_workflow_templates_fake")
        os.makedirs(os.path.join(pk, "templates"), exist_ok=True)
        open(os.path.join(pk, "__init__.py"), "w").close()
        ui = {"nodes": [{"id": 1, "type": "LoadImage"}, {"id": 2, "type": "GeminiNanoBanana3"},
                        {"id": 3, "type": "SaveImage"}], "links": []}
        with open(os.path.join(pk, "templates", "api_nano_banana_pro_3_layer_split.json"), "w") as fh:
            json.dump(ui, fh)
        sys.path.insert(0, os.path.dirname(pk))
        IL.invalidate_caches()
        try:
            self.assertTrue(self.G.template_path("api_nano_banana_pro_3_layer_split"))
            self.assertIsNone(self.G.template_path("../etc/passwd"))
            L = self.G.listing(self.fp, None)
            ids = [w["id"] for w in L["actions"]["layers"]["workflows"]]
            self.assertEqual(ids, ["nano_banana3_layers"])        # Seedream's template is not installed here
            self.assertEqual(L["actions"]["layers"]["choice"], "nano_banana3_layers")
            self.assertEqual(self.G.workflow_file("nano_banana3_layers")["workflow"], ui)
            # What the page makes of the template (ComfyUI's graphToPrompt), sent along as for every "ui" built-in.
            graph = {"1": {"class_type": "LoadImage", "inputs": {"image": "example.png"}},
                     "2": {"class_type": "GeminiNanoBanana3", "inputs": {"prompt": "split the scene", "seed": 5,
                                                                         "images": ["1", 0]}},
                     "3": {"class_type": "SaveImage", "inputs": {"images": ["2", 0], "filename_prefix": "x"}}}

            async def go(c):
                st, d = await self.j(c, "/imageviewer/paint/open", {"path": self.png})
                tok = d["token"]
                st, d = await self.j(c, "/imageviewer/paint/generate", {"token": tok, "action": "layers", "prompt": "the boat",
                                                                       "workflow": "nano_banana3_layers", "graph": graph,
                                                                       "variations": 3})
                self.assertEqual(st, 200, d)
                self.assertEqual(len(d["graphs"]), 1)               # one split, however many variations
                words = d["graphs"][0]["2"]["inputs"]["prompt"]
                self.assertIn("background plate", words)
                self.assertIn("the boat", words)
                self.assertEqual(d["box"], [0, 0, 200, 100])         # the whole picture
                from PIL import Image
                folder = os.path.join(self.dirs["output"], "paint", "generate")
                os.makedirs(folder, exist_ok=True)
                ops = []
                for n in range(3):
                    a = np.zeros((50, 100, 4), np.uint8)
                    a[..., n % 3] = 255
                    a[..., 3] = 255 if n == 0 else 0
                    if n:
                        a[10:20, 10:20, 3] = 255
                    Image.fromarray(a, "RGBA").save(os.path.join(folder, f"layers_{n}.png"))
                    st, p = await self.j(c, "/imageviewer/paint/generate_place", {
                        "job": d["job"], "n": n,
                        "image": {"filename": f"layers_{n}.png", "subfolder": "paint/generate", "type": "output"}})
                    self.assertEqual(st, 200, p)
                    ops += p["ops"]
                self.assertEqual([o["name"] for o in ops], ["Background plate", "Layer 1", "Layer 2"])
                self.assertTrue(all((o["x"], o["y"]) == (0, 0) for o in ops))
                st, r = await self.j(c, "/imageviewer/paint/doc", {"doc": tok, "ops": ops, "write": False})
                self.assertEqual(st, 200, r)
                names = [L["name"] for L in r["outline"]["layers"]]
                self.assertEqual(names[:3], ["Layer 2", "Layer 1", "Background plate"])   # top first
                top = Image.open(ops[2]["file"])
                alpha = np.asarray(top)[..., 3]
                self.assertEqual(top.size, (200, 100))              # scaled to the canvas
                self.assertEqual((int(alpha[30, 30]), int(alpha[90, 150])), (255, 0))   # its own alpha kept
            self.run_c(go)
        finally:
            sys.path.remove(os.path.dirname(pk))

    def test_fill_cuts_out_the_selection_with_context_and_places_the_result(self):
        async def go(c):
            tok = await self.open_with_selection(c)
            st, d = await self.j(c, "/imageviewer/paint/generate", {"token": tok, "action": "fill"})
            self.assertEqual(st, 400)                   # no prompt
            st, d = await self.j(c, "/imageviewer/paint/generate", {"token": tok, "action": "fill", "prompt": "a red ball", "variations": 2})
            self.assertEqual(st, 200, d)
            # The selection 40x20 at 60,30 with 32 px of context (a quarter of 40 is less), held to the canvas.
            self.assertEqual(d["box"], [28, 0, 104, 82])
            self.assertEqual(len(d["graphs"]), 2)
            g = d["graphs"][0]
            self.assertEqual(g["5"]["inputs"]["text"], "a red ball")
            self.assertNotEqual(g["10"]["inputs"]["seed"], d["graphs"][1]["10"]["inputs"]["seed"])
            name = g["1"]["inputs"]["image"]
            from PIL import Image
            im = np.asarray(Image.open(os.path.join(self.dirs["input"], name)).convert("RGBA"))
            tw, th = d["size"]
            self.assertEqual(im.shape[:2], (th, tw))
            self.assertEqual((tw % 16, th % 16), (0, 0))
            self.assertAlmostEqual(tw * th / 1e6, 1.0, delta=0.1)
            # Alpha = 255 - selection: LoadImage's mask is the place to change.
            self.assertEqual(im[th // 2, tw // 2, 3], 0)
            self.assertEqual(im[2, 2, 3], 255)
            # The result comes back at the box, masked to the selection, as a layer.
            img = self.fake_result(tw, th)
            st, p = await self.j(c, "/imageviewer/paint/generate_place", {"job": d["job"], "image": img})
            self.assertEqual(st, 200, p)
            self.assertEqual(p["token"], tok)
            op = p["ops"][0]
            self.assertEqual((op["op"], op["x"], op["y"], op["mask"]), ("add_layer", 28, 0, "selection"))
            st, r = await self.j(c, "/imageviewer/paint/doc", {"doc": tok, "ops": p["ops"], "write": False})
            self.assertEqual(st, 200, r)
            L = r["outline"]["layers"][0]
            self.assertEqual((L["w"], L["h"], L["x"], L["y"]), (104, 82, 28, 0))
        self.run_c(go)

    def test_the_partner_edit_presets_get_the_words_the_size_and_small_seeds(self):
        names = {e["id"] for e in self.G.builtins()}
        for wid in ("qwen3_edit", "qwen2511_edit", "qwen2511_lightning_edit", "gpt_image_25_edit", "gpt_image_25_inpaint",
                    "seedream5_edit", "nano_banana_pro_edit", "nano_banana21_edit"):
            self.assertIn(wid, names)
        async def go(c):
            tok = await self.open_with_selection(c)
            seen = {}
            for wid in ("qwen3_edit", "seedream5_edit", "nano_banana21_edit", "qwen2511_lightning_edit"):
                st, d = await self.j(c, "/imageviewer/paint/generate",
                                     {"token": tok, "action": "edit", "workflow": wid, "prompt": "make it blue"})
                self.assertEqual(st, 200, (wid, d))
                seen[wid] = d
                g = d["graphs"][0]
                words = [v for n in g.values() for k, v in n["inputs"].items() if k in ("prompt", "model.prompt") and v]
                self.assertEqual(words, ["make it blue"], wid)
                for n in g.values():
                    for k, v in n["inputs"].items():
                        if k in self.G.SEED_INPUTS:
                            self.assertLessEqual(v, 2 ** 31 - 1)
            # Seedream is told the size it is sent, and no side is under 1024.
            sd = seen["seedream5_edit"]
            tw, th = sd["size"]
            self.assertGreaterEqual(min(tw, th), 1024)
            self.assertEqual((sd["graphs"][0]["2"]["inputs"]["model.width"], sd["graphs"][0]["2"]["inputs"]["model.height"]), (tw, th))
        self.run_c(go)

    def test_models_in_subfolders_of_other_model_paths_are_found(self):
        # an extra model path (L:) with the files in folders of their own: ComfyUI lists them as
        # "flux\\flux1-fill-dev.safetensors", and the workflow is pointed at that name
        self.have.clear()
        self.listed.update({"unet": ["FLUX\\Flux1-Fill-Dev.safetensors"],
                            "clip": ["flux/clip_l.safetensors", "t5/t5xxl_fp16.safetensors", "old/deep/clip_l.safetensors"],
                            "vae": ["flux/ae.safetensors"]})
        L = self.G.listing(self.fp, None)
        flux = next(w for w in L["actions"]["fill"]["workflows"] if w["id"] == "flux_fill")
        self.assertEqual(flux["missing"], [])
        async def go(c):
            tok = await self.open_with_selection(c)
            st, d = await self.j(c, "/imageviewer/paint/generate", {"token": tok, "action": "fill", "prompt": "a cat"})
            self.assertEqual(st, 200, d)
            g = d["graphs"][0]
            names = {k: v for n in g.values() for k, v in (n.get("inputs") or {}).items() if k.endswith("_name") or k.startswith("clip_name")}
            self.assertEqual(names["unet_name"], "FLUX\\Flux1-Fill-Dev.safetensors")
            self.assertEqual(names["clip_name1"], "flux/clip_l.safetensors")
            self.assertEqual(names["clip_name2"], "t5/t5xxl_fp16.safetensors")
            self.assertEqual(names["vae_name"], "flux/ae.safetensors")
        self.run_c(go)

    def test_a_missing_model_is_named_before_anything_is_queued(self):
        self.have.clear()
        async def go(c):
            tok = await self.open_with_selection(c)
            st, d = await self.j(c, "/imageviewer/paint/generate", {"token": tok, "action": "fill", "prompt": "x"})
            self.assertEqual(st, 409)
            self.assertIn("flux1-fill-dev.safetensors", [m["what"] for m in d["missing"]])
        self.run_c(go)

    def test_remove_needs_a_selection_and_upscale_grows_the_canvas(self):
        async def go(c):
            st, o = await self.j(c, "/imageviewer/paint/open", {"path": self.png})
            tok = o["token"]
            st, d = await self.j(c, "/imageviewer/paint/generate", {"token": tok, "action": "remove"})
            self.assertEqual(st, 400)
            st, d = await self.j(c, "/imageviewer/paint/generate", {"token": tok, "action": "upscale", "k": 2})
            self.assertEqual(st, 200, d)
            self.assertEqual(d["size"], [200, 100])
            img = self.fake_result(800, 400)
            st, p = await self.j(c, "/imageviewer/paint/generate_place", {"job": d["job"], "image": img})
            st, r = await self.j(c, "/imageviewer/paint/doc", {"doc": tok, "ops": p["ops"], "write": False})
            self.assertEqual(st, 200, r)
            self.assertEqual((r["outline"]["w"], r["outline"]["h"]), (400, 200))
        self.run_c(go)

    def test_the_users_own_workflow_takes_the_place_of_the_built_in_one(self):
        mine = {"1": {"class_type": "LoadImage", "inputs": {"image": "a.png"}},
                "2": {"class_type": "MyInpaint", "inputs": {"image": ["1", 0], "mask": ["1", 1], "prompt": "", "seed": 1}},
                "3": {"class_type": "PreviewImage", "inputs": {"images": ["2", 0]}}}
        async def go(c):
            st, d = await self.j(c, "/imageviewer/paint/workflows", {"action": "fill", "graph": {"nodes": [], "links": []}})
            self.assertEqual(st, 400)
            self.assertIn("API", d["error"])
            st, d = await self.j(c, "/imageviewer/paint/workflows", {"action": "fill", "graph": {"output": mine, "workflow": {}},
                                                                     "name": "Mine", "source": "canvas"})
            self.assertEqual(st, 200, d)
            self.assertEqual(d["actions"]["fill"]["choice"], "custom")
            self.assertEqual(d["actions"]["fill"]["custom"]["name"], "Mine")
            self.assertEqual(d["slots"]["prompt"], ["2", "prompt"])
            self.assertTrue(os.path.isfile(os.path.join(self.flows, "fill.json")))
            tok = await self.open_with_selection(c)
            st, g = await self.j(c, "/imageviewer/paint/generate", {"token": tok, "action": "fill", "prompt": "a boat"})
            self.assertEqual(st, 200, g)
            self.assertEqual(g["graphs"][0]["2"]["inputs"]["prompt"], "a boat")
            self.assertEqual(g["output"], "3")
            # Back to a built-in one, then the user's taken away.
            st, d = await self.j(c, "/imageviewer/paint/workflows", {"action": "fill", "choice": "gpt_image_2_inpaint"})
            self.assertEqual(d["actions"]["fill"]["choice"], "gpt_image_2_inpaint")
            st, d = await self.j(c, "/imageviewer/paint/workflows", {"action": "fill", "graph": None})
            self.assertIsNone(d["actions"]["fill"]["custom"])
            st, d = await self.j(c, "/imageviewer/paint/workflows", {"action": "fill", "choice": "custom"})
            self.assertEqual(st, 400)
            r = await c.get("/imageviewer/paint/workflows")
            self.assertEqual((await r.json())["actions"]["fill"]["choice"], "gpt_image_2_inpaint")
        self.run_c(go)


if __name__ == "__main__":
    unittest.main()

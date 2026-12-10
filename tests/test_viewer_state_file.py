"""The viewer's saved state (History, tabs, layout) as a file in ComfyUI's user folder (src/viewer_state.py,
GET / POST /imageviewer/viewer_state). The page used to keep it in localStorage only, which is per origin: a
launcher starting ComfyUI on another port gave an empty History after every restart (Sebastian 2026-12-03).

viewer_api in a private aiohttp app, ComfyUI's folder_paths and server stubbed (as in test_js_again_route).
Run: python -m unittest tests.test_viewer_state_file
"""
import asyncio
import importlib
import json
import os
import sys
import tempfile
import types
import unittest

try:
    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer
except ImportError:  # pragma: no cover
    web = None

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "src"))
import viewer_state  # noqa: E402

STATE = {"version": 1, "history": {"all": [[{"path": "D:/out/a.png"}]]}, "historyGroupOrder": ["Look dev"],
         "savedAt": 5}


class StateFileTests(unittest.TestCase):
    def test_saved_atomically_with_the_copy_before_kept(self):
        where = viewer_state.folder(tempfile.mkdtemp())
        self.assertIsNone(viewer_state.load(where))
        viewer_state.save(where, json.dumps(STATE))
        second = dict(STATE, savedAt=6)
        path = viewer_state.save(where, json.dumps(second))
        self.assertEqual(json.loads(viewer_state.load(where))["savedAt"], 6)
        with open(os.path.join(where, viewer_state.PREV)) as fh:
            self.assertEqual(json.load(fh)["savedAt"], 5)
        self.assertEqual(sorted(os.listdir(where)), [viewer_state.FILE, viewer_state.PREV], "no temp file left")
        # A broken file falls back to the copy before.
        with open(path, "w") as fh:
            fh.write("{broken")
        self.assertEqual(json.loads(viewer_state.load(where))["savedAt"], 5)

    def test_only_a_viewer_state_is_written(self):
        where = viewer_state.folder(tempfile.mkdtemp())
        for bad in ("", "[1, 2]", "{not json", json.dumps({"no": "version"})):
            with self.assertRaises(ValueError):
                viewer_state.save(where, bad)
        self.assertIsNone(viewer_state.load(where))

    def test_the_folder_is_inside_the_user_directory(self):
        root = tempfile.mkdtemp()
        self.assertEqual(viewer_state.folder(root), os.path.join(root, "default", "imageviewer"))
        for bad in ("..", "../x", "a/b", "a\\b", ""):
            if bad == "":
                self.assertEqual(viewer_state.folder(root, bad), os.path.join(root, "default", "imageviewer"))
                continue
            with self.assertRaises(ValueError):
                viewer_state.folder(root, bad)

    def test_a_context_has_its_own_file_beside_the_shared_one(self):
        """An AYON / agentY context node in the workflow: that context's own file, same folder."""
        where = viewer_state.folder(tempfile.mkdtemp())
        viewer_state.save(where, json.dumps(STATE))
        key = "ayon:proj|/03_sequences/spec/spec_0210|comp"
        file, prev = viewer_state.names(key)
        self.assertTrue(file.startswith("viewer_state.ayon_proj_03_sequences_spec_spec_0210_comp-"), file)
        self.assertTrue(prev.endswith(".prev.json"))
        self.assertIsNone(viewer_state.load(where, key), "a new context starts with nothing, not the shared state")
        viewer_state.save(where, json.dumps(dict(STATE, savedAt=9)), key)
        self.assertEqual(json.loads(viewer_state.load(where, key))["savedAt"], 9)
        self.assertEqual(json.loads(viewer_state.load(where))["savedAt"], 5, "the shared state is untouched")
        # Keys that clean up alike stay apart; odd keys are refused.
        self.assertNotEqual(viewer_state.names("agenty:a b|c"), viewer_state.names("agenty:a_b|c"))
        self.assertEqual(viewer_state.names(""), (viewer_state.FILE, viewer_state.PREV))
        for bad in ("x" * 501, "a\nb", "a\x00b"):
            with self.assertRaises(ValueError):
                viewer_state.names(bad)
        self.assertTrue(all(os.path.dirname(os.path.join(where, n)) == where for n in viewer_state.names("../../etc|x")))


def _load(tmp):
    fp = types.ModuleType("folder_paths")
    fp.base_path = tmp
    dirs = {"output": os.path.join(tmp, "out"), "temp": os.path.join(tmp, "temp"), "input": os.path.join(tmp, "in"),
            "user": os.path.join(tmp, "user")}
    for d in dirs.values():
        os.makedirs(d, exist_ok=True)
    fp.get_output_directory = lambda: dirs["output"]
    fp.get_temp_directory = lambda: dirs["temp"]
    fp.get_input_directory = lambda: dirs["input"]
    fp.get_user_directory = lambda: dirs["user"]
    fp.get_directory_by_type = lambda t: dirs.get(t)
    fp.get_save_image_path = lambda *a, **k: (dirs["output"], "x", 1, "", "x")
    app = web.Application()
    srv = types.ModuleType("server")
    srv.PromptServer = type("PromptServer", (), {"instance": types.SimpleNamespace(app=app)})
    saved = {k: sys.modules.get(k) for k in ("folder_paths", "server")}
    sys.modules.update(folder_paths=fp, server=srv)
    name = "imageviewer_state_file_under_test"
    for k in [k for k in sys.modules if k == name or k.startswith(name + ".")]:
        del sys.modules[k]
    pkg = types.ModuleType(name)
    pkg.__path__ = [os.path.join(ROOT, "src")]
    sys.modules[name] = pkg
    try:
        importlib.import_module(name + ".viewer_api")
    finally:
        for k, v in saved.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v
    return app, dirs


@unittest.skipIf(web is None, "needs aiohttp")
class StateFileRouteTests(unittest.TestCase):
    def test_written_by_the_page_and_read_back(self):
        app, dirs = _load(tempfile.mkdtemp())

        async def go():
            async with TestClient(TestServer(app)) as c:
                first = await c.get("/imageviewer/viewer_state")
                host = f"127.0.0.1:{c.port}"
                plain = await c.post("/imageviewer/viewer_state", data=json.dumps(STATE),
                                     headers={"Content-Type": "text/plain"})
                other = await c.post("/imageviewer/viewer_state", data=json.dumps(STATE),
                                     headers={"Content-Type": "application/json", "Origin": "http://evil.example"})
                bad = await c.post("/imageviewer/viewer_state", data="[]",
                                   headers={"Content-Type": "application/json", "Origin": f"http://{host}"})
                ok = await c.post("/imageviewer/viewer_state", data=json.dumps(STATE),
                                  headers={"Content-Type": "application/json", "Origin": f"http://{host}"})
                back = await c.get("/api/imageviewer/viewer_state")
                return (first.status, plain.status, other.status, bad.status, ok.status, await ok.json(),
                        back.status, await back.json())
        first, plain, other, bad, ok, okj, back, backj = asyncio.run(go())
        self.assertEqual(first, 204)
        self.assertEqual((plain, other, bad), (403, 403, 400))
        self.assertEqual(ok, 200)
        self.assertEqual(okj["file"], os.path.join(dirs["user"], "default", "imageviewer", "viewer_state.json"))
        self.assertEqual((back, backj), (200, STATE))

    def test_a_context_is_named_on_the_route(self):
        app, dirs = _load(tempfile.mkdtemp())
        key = "agenty:characters|male lead"

        async def go():
            async with TestClient(TestServer(app)) as c:
                h = {"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{c.port}"}
                q = {"context": key}
                await c.post("/imageviewer/viewer_state", data=json.dumps(STATE), headers=h)
                ok = await c.post("/imageviewer/viewer_state", params=q, data=json.dumps(dict(STATE, savedAt=7)), headers=h)
                mine = await c.get("/imageviewer/viewer_state", params=q)
                shared = await c.get("/imageviewer/viewer_state")
                other = await c.get("/imageviewer/viewer_state", params={"context": "agenty:x|y"})
                bad = await c.get("/imageviewer/viewer_state", params={"context": "x" * 600})
                return (await ok.json())["file"], await mine.json(), await shared.json(), other.status, bad.status
        file, mine, shared, other, bad = asyncio.run(go())
        self.assertEqual(os.path.dirname(file), os.path.join(dirs["user"], "default", "imageviewer"))
        self.assertEqual(os.path.basename(file), viewer_state.names(key)[0])
        self.assertEqual((mine["savedAt"], shared["savedAt"]), (7, 5))
        self.assertEqual((other, bad), (204, 400))


    def test_the_state_is_exported_as_a_new_version_by_the_export_rule(self):
        app, dirs = _load(tempfile.mkdtemp())

        async def go():
            async with TestClient(TestServer(app)) as c:
                h = {"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{c.port}"}
                body = {"state": json.dumps(STATE), "name": "my state"}
                a = await (await c.post("/imageviewer/viewer_state_export", data=json.dumps(body), headers=h)).json()
                b = await (await c.post("/imageviewer/viewer_state_export", data=json.dumps(body), headers=h)).json()
                shot = dict(body, context={"sequence": "sq010", "shot": "sh020"})
                s = await (await c.post("/imageviewer/viewer_state_export", data=json.dumps(shot), headers=h)).json()
                bad = await c.post("/imageviewer/viewer_state_export",
                                   data=json.dumps({"state": "[1]", "name": "x"}), headers=h)
                foreign = await c.post("/imageviewer/viewer_state_export", data=json.dumps(body),
                                       headers={"Content-Type": "application/json", "Origin": "http://evil.example"})
                return a, b, s, bad.status, foreign.status
        a, b, s, bad, foreign = asyncio.run(go())
        self.assertNotEqual(a["path"], b["path"])
        for got in (a, b):
            self.assertTrue(got["path"].startswith(os.path.join(dirs["output"], "imageviewer", "viewer_states")))
            with open(got["path"], encoding="utf-8") as fh:
                self.assertEqual(json.load(fh)["savedAt"], STATE["savedAt"])
        self.assertIn(os.path.join("sq010", "sh020"), s["path"])
        self.assertEqual((bad, foreign), (400, 403))
        # the user folder's own state is not touched by an export
        self.assertFalse(os.path.exists(os.path.join(dirs["user"], "default", "imageviewer", "viewer_state.json")))


if __name__ == "__main__":
    unittest.main()

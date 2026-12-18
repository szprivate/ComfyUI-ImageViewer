"""Saving into a folder of the user's choosing (Sebastian 2026-12-03: "file save dialogues give
no option of choosing the path (within the constraints of comfyuis folder structure)").

export_rules.target takes ``context["folder"]``: the file lands straight in it as the next
version, only inside what path_access allows; POST /imageviewer/new_folder makes a folder
there and nowhere else. Through the REAL routes, ComfyUI stubbed (as in test_annotation_routes).
Run: python -m unittest tests.test_export_folder
"""
import asyncio
import importlib
import os
import shutil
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


def _load(tmp):
    fp = types.ModuleType("folder_paths")
    fp.base_path = tmp
    dirs = {"output": os.path.join(tmp, "out"), "temp": os.path.join(tmp, "temp"), "input": os.path.join(tmp, "in")}
    for d in dirs.values():
        os.makedirs(d, exist_ok=True)
    fp.get_output_directory = lambda: dirs["output"]
    fp.get_temp_directory = lambda: dirs["temp"]
    fp.get_input_directory = lambda: dirs["input"]
    fp.get_directory_by_type = lambda t: dirs.get(t)
    app = web.Application()
    srv = types.ModuleType("server")
    srv.PromptServer = type("PromptServer", (), {"instance": types.SimpleNamespace(app=app)})
    saved = {k: sys.modules.get(k) for k in ("folder_paths", "server")}
    sys.modules.update(folder_paths=fp, server=srv)
    _load.n = getattr(_load, "n", 0) + 1
    name = f"imageviewer_export_folder_under_test_{_load.n}"   # a fresh copy each time: path_access keeps its roots
    pkg = types.ModuleType(name)
    pkg.__path__ = [os.path.join(ROOT, "src")]
    sys.modules[name] = pkg
    os.environ["IMAGE_VIEWER_ROOTS"] = ""
    os.environ["IMAGE_VIEWER_SETTINGS"] = os.path.join(tmp, "settings.json")
    try:
        importlib.import_module(name + ".viewer_api")
        rules = importlib.import_module(name + ".export_rules")
    finally:
        # export_rules reads folder_paths when it is asked where a file lies in ComfyUI's folders
        for k, v in saved.items():
            if k == "folder_paths":
                continue
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v
    return app, dirs, rules, saved


@unittest.skipIf(web is None, "aiohttp is not installed")
class ExportFolder(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.app, self.dirs, self.rules, self.saved = _load(self.tmp)
        self.outside = os.path.join(self.tmp, "elsewhere")
        os.makedirs(self.outside)

    def tearDown(self):
        v = self.saved.get("folder_paths")
        if v is None:
            sys.modules.pop("folder_paths", None)
        else:
            sys.modules["folder_paths"] = v
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _posts(self, calls):
        """[(route, body, headers)] -> [(status, json)], through one server."""
        async def go():
            out = []
            async with TestClient(TestServer(self.app)) as c:
                for route, body, headers in calls:
                    r = await c.post(route, json=body, headers=headers or {})
                    out.append((r.status, await r.json()))
            return out
        return asyncio.run(go())

    def _post(self, route, body, headers=None):
        return self._posts([(route, body, headers)])[0]

    def test_render_frames_follow_the_export_from_first_upload(self):
        import base64
        import io
        from pathlib import Path
        from PIL import Image

        def image(width=64):
            buf = io.BytesIO()
            Image.new("RGB", (width, 32), "red").save(buf, "PNG")
            return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()

        async def go():
            async with TestClient(TestServer(self.app)) as client:
                async def post(route, status=200, **kw):
                    r = await client.post("/imageviewer/previz_" + route,
                                          json={"name": "shot", "rule": True, **kw})
                    data = await r.json()
                    self.assertEqual(r.status, status, data)
                    return data

                async def start(context, fmt="mp4", status=200):
                    return await post("frame", status, format=fmt, first=True, index=5,
                                      dataurl=image(), context=context)

                folder = Path(self.dirs["input"]) / "picked"
                ctx = {"folder": str(folder)}
                await start({"folder": self.outside}, status=400)
                one, two = await start(ctx), await start(ctx)
                self.assertEqual(Path(one["path"]).parent, folder)
                self.assertTrue(Path(two["path"]).is_file())
                unrelated = folder / "frame_0005.png"
                unrelated.write_bytes(b"keep")
                self.assertFalse((Path(self.dirs["output"]) / "previz").exists())
                await post("frame", index=6, dataurl=image(), take=one["take"])
                movie = await post("encode", take=one["take"], context={"shot": "changed"})
                self.assertEqual(Path(movie["path"]), folder / "shot_v001.mp4")
                self.assertTrue(Path(movie["path"]).is_file())
                self.assertFalse(Path(one["path"]).exists())
                self.assertEqual(unrelated.read_bytes(), b"keep")
                await post("frame", index=6, dataurl=image(80), take=two["take"])
                error = await post("encode", 400, take=two["take"])
                self.assertIn(str(folder), error["error"])
                self.assertTrue(Path(two["path"]).is_file())
                self.assertFalse(list(folder.glob("*.part.*")))
                for context in (ctx, {"sequence": "seq", "shot": "sh010"}, {}):
                    for fmt in ("png", "mp4"):
                        first = await start(context, fmt)
                        final = await post("publish" if fmt == "png" else "encode",
                                           format=fmt, take=first["take"])
                        self.assertEqual(Path(first["path"]).parent, Path(final["path"]).parent)
                        self.assertTrue(Path(final["path"]).is_file())
                        if fmt == "png":
                            self.assertEqual(first["path"], final["path"])
                        if context.get("shot"):
                            self.assertIn("sh010", Path(final["path"]).parts)
        asyncio.run(go())

    def test_a_picked_folder_takes_the_file_as_the_next_version(self):
        folder = os.path.join(self.dirs["input"], "plates")
        os.makedirs(folder)
        t = self.rules.target("video", "shot 10", "mp4", self.dirs["output"], {"folder": folder, "shot": "sh010"})
        self.assertEqual(t["layout"], "folder")
        self.assertEqual(t["path"], os.path.join(folder, "shot_10_v001.mp4"))
        self.assertEqual(t["place"], {"type": "input", "subfolder": "plates"})
        open(t["path"], "wb").close()
        again = self.rules.target("video", "shot 10", "mov", self.dirs["output"], {"folder": folder})
        self.assertEqual(os.path.basename(again["path"]), "shot_10_v002.mov")
        seq = self.rules.sequence_target("frame", "beauty", "png", self.dirs["output"], {"folder": folder})
        self.assertEqual(seq["folder"], os.path.join(folder, "beauty_v001"))

    def test_a_folder_the_viewer_may_not_open_is_refused(self):
        with self.assertRaises(ValueError):
            self.rules.target("video", "x", "mp4", self.dirs["output"], {"folder": self.outside})
        with self.assertRaises(ValueError):
            self.rules.target("video", "x", "mp4", self.dirs["output"], {"folder": "relative/path"})
        # Without a folder: the rule as before.
        t = self.rules.target("video", "x", "mp4", self.dirs["output"], {"shot": "sh010"})
        self.assertEqual(t["layout"], "shot")

    def test_the_export_target_preview_names_the_picked_folder(self):
        folder = os.path.join(self.dirs["output"], "deliveries")
        os.makedirs(folder)
        status, got = self._post("/imageviewer/export_target",
                                 {"kind": "image", "name": "still", "ext": "png", "context": {"folder": folder}})
        self.assertEqual(status, 200, got)
        self.assertEqual(got["layout"], "folder")
        self.assertEqual(got["relative"], "deliveries/still_v001.png")
        self.assertEqual(got["path"], os.path.join(folder, "still_v001.png"))

    def test_new_folder_only_inside_the_allowed_folders(self):
        out = self.dirs["output"]
        bad = ("../escape", ".hidden", "a/b", "")
        calls = [("/imageviewer/new_folder", {"parent": out, "name": "for client"}, None),
                 ("/imageviewer/new_folder", {"parent": out, "name": "for client"}, None)]
        calls += [("/imageviewer/new_folder", {"parent": out, "name": b}, None) for b in bad]
        calls += [("/imageviewer/new_folder", {"parent": self.outside, "name": "nope"}, None),
                  # From another site's page: refused.
                  ("/imageviewer/new_folder", {"parent": out, "name": "x"}, {"Origin": "http://evil.example"})]
        got = self._posts(calls)
        self.assertEqual(got[0][0], 200, got[0])
        self.assertTrue(got[0][1]["made"])
        self.assertTrue(os.path.isdir(os.path.join(out, "for client")))
        self.assertEqual((got[1][0], got[1][1]["made"]), (200, False))
        for b, (status, _) in zip(bad, got[2:2 + len(bad)]):
            self.assertEqual(status, 400, b)
        self.assertEqual(got[-2][0], 403)
        self.assertFalse(os.path.exists(os.path.join(self.outside, "nope")))
        self.assertEqual(got[-1][0], 403)
        self.assertFalse(os.path.exists(os.path.join(out, "x")))

if __name__ == "__main__":
    unittest.main()

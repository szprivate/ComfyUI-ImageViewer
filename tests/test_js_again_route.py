"""The viewer's own scripts again under a fresh address (GET /imageviewer/js-<n>/<name>, viewer_api's
_imageviewer_js_again), which js/imageViewer_boot.js loads when the first load failed in Safari. Only files of
js/ with a web type are served; anything else - another folder, a Python file, a made-up name - is not.

viewer_api in a private aiohttp app, ComfyUI's folder_paths and server stubbed (as in test_annotation_routes).
Run: python -m unittest tests.test_js_again_route
"""
import asyncio
import importlib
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

    def get_save_image_path(prefix, out_dir, w=0, h=0):
        sub, name = os.path.split(prefix)
        folder = os.path.join(out_dir, sub)
        n = len([f for f in os.listdir(folder)]) + 1 if os.path.isdir(folder) else 1
        return folder, name, n, sub, prefix
    fp.get_save_image_path = get_save_image_path
    app = web.Application()
    srv = types.ModuleType("server")
    srv.PromptServer = type("PromptServer", (), {"instance": types.SimpleNamespace(app=app)})
    saved = {k: sys.modules.get(k) for k in ("folder_paths", "server")}
    sys.modules.update(folder_paths=fp, server=srv)
    name = "imageviewer_js_again_under_test"
    # A fresh import each time: the routes are registered onto this app as the module is imported.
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
    return app, dirs, name



@unittest.skipIf(web is None, "needs aiohttp")
class JsAgainRoute(unittest.TestCase):
    def get(self, *paths):
        app, _, _ = _load(tempfile.mkdtemp())

        async def go():
            out = []
            async with TestClient(TestServer(app)) as c:
                for path in paths:
                    r = await c.get(path)
                    out.append((r.status, r.headers.get("Content-Type", ""), r.headers.get("Cache-Control", ""), await r.read()))
            return out
        got = asyncio.run(go())
        return got[0] if len(paths) == 1 else got

    def test_the_viewers_scripts_are_served_under_a_fresh_address(self):
        status, ctype, cache, body = self.get("/imageviewer/js-1abc/imageViewer.js")
        self.assertEqual(status, 200)
        self.assertIn("javascript", ctype)
        self.assertEqual(cache, "no-store")
        with open(os.path.join(ROOT, "js", "imageViewer.js"), "rb") as f:
            self.assertEqual(body, f.read())
        css, html = self.get("/imageviewer/js-2xyz/imageViewer.css", "/imageviewer/js-2xyz/imageViewer.html")
        self.assertEqual((css[0], html[0]), (200, 200))

    def test_nothing_else_is(self):
        paths = ("/imageviewer/js-1/nothere.js", "/imageviewer/js-1/..%2F__init__.py", "/imageviewer/js-1/%2E%2E%2Fsrc%2Fviewer_api.py",
                     "/imageviewer/js-1/__init__.py", "/imageviewer/other/imageViewer.js", "/imageviewer/js-1/../src/viewer_api.py")
        for path, got in zip(paths, self.get(*paths)):
            self.assertEqual(got[0], 404, path)


if __name__ == "__main__":
    unittest.main()

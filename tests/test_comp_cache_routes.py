"""The Cache node's disk (src/comp_cache.py): keep, list, read back, forget, the size limit, the refusals."""
import asyncio
import importlib
import os
import shutil
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "src"))

try:
    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer
except ImportError:  # pragma: no cover
    web = None

comp_cache = importlib.import_module("comp_cache")
# path_access reads ComfyUI's folders at import: a stand-in (only same_origin is used here).
if "folder_paths" not in sys.modules:
    import types
    _fp = types.ModuleType("folder_paths")
    _tmp = tempfile.mkdtemp()
    _fp.base_path = _tmp
    _fp.get_output_directory = _fp.get_temp_directory = _fp.get_input_directory = lambda: _tmp
    _fp.get_directory_by_type = lambda t: _tmp
    sys.modules["folder_paths"] = _fp
path_access = importlib.import_module("path_access")


@unittest.skipIf(web is None, "aiohttp is not installed")
class CacheRoutes(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.old = os.environ.get(comp_cache.DIR_ENV)
        os.environ[comp_cache.DIR_ENV] = self.tmp

    def tearDown(self):
        if self.old is None:
            os.environ.pop(comp_cache.DIR_ENV, None)
        else:
            os.environ[comp_cache.DIR_ENV] = self.old
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_app(self, fn):
        async def go():
            app = web.Application(client_max_size=64 * 1024 * 1024)
            comp_cache.register(lambda m, p, h: app.router.add_route(m, p, h), web, path_access)
            async with TestClient(TestServer(app)) as client:
                await fn(client)
        asyncio.run(go())

    def test_a_frame_is_kept_listed_read_back_and_forgotten(self):
        body = bytes(range(256)) * 64

        async def fn(client):
            bin_ = {"Content-Type": "application/octet-stream"}
            r = await client.post("/imageviewer/comp_cache?key=cabc123&frame=7", data=body, headers=bin_)
            self.assertEqual(r.status, 200, await r.text())
            await client.post("/imageviewer/comp_cache?key=cabc123&frame=-2", data=b"x", headers=bin_)
            r = await client.get("/imageviewer/comp_cache?key=cabc123")
            j = await r.json()
            self.assertEqual(j["frames"], [-2, 7])
            self.assertEqual(j["bytes"], len(body) + 1)
            r = await client.get("/imageviewer/comp_cache?key=cabc123&frame=7")
            self.assertEqual(await r.read(), body)
            r = await client.get("/imageviewer/comp_cache?key=cabc123&frame=8")
            self.assertEqual(r.status, 404)
            r = await client.delete("/imageviewer/comp_cache?key=cabc123")
            self.assertEqual(r.status, 200)
            j = await (await client.get("/imageviewer/comp_cache?key=cabc123")).json()
            self.assertEqual(j["frames"], [])
        self.run_app(fn)

    def test_keys_that_are_not_the_pages_and_other_sites_are_refused(self):
        async def fn(client):
            bin_ = {"Content-Type": "application/octet-stream"}
            for key in ("../etc", "c..", "abc", "c/x", ""):
                r = await client.get(f"/imageviewer/comp_cache?key={key}")
                self.assertEqual(r.status, 400, key)
            r = await client.post("/imageviewer/comp_cache?key=cabc&frame=1", data=b"x", headers={"Content-Type": "text/plain"})
            self.assertEqual(r.status, 403)
            r = await client.post("/imageviewer/comp_cache?key=cabc&frame=1", data=b"x",
                                  headers={**bin_, "Origin": "http://elsewhere.example"})
            self.assertEqual(r.status, 403)
            r = await client.delete("/imageviewer/comp_cache?key=cabc", headers={"Origin": "http://elsewhere.example"})
            self.assertEqual(r.status, 403)
            self.assertEqual(os.listdir(self.tmp), [])
        self.run_app(fn)

    def test_the_keys_used_longest_ago_go_when_over_the_limit(self):
        import time
        for i, k in enumerate(("ca", "cb", "cc")):
            comp_cache.write(k, 0, b"x" * 1000)
            os.utime(os.path.join(self.tmp, k), (time.time() - 100 + i, time.time() - 100 + i))
        comp_cache.frames("ca")   # used now: kept
        dropped = comp_cache.trim(limit=2000)
        self.assertEqual(dropped, 1)
        self.assertEqual(sorted(os.listdir(self.tmp)), ["ca", "cc"])


if __name__ == "__main__":
    unittest.main()

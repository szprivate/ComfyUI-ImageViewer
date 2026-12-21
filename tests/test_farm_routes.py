"""ComfyUI serves Farm directly, even with no agent installed."""
import asyncio
import importlib
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if "imageviewer" not in sys.modules:
    pkg = types.ModuleType("imageviewer")
    pkg.__path__ = [os.path.join(ROOT, "src")]
    sys.modules["imageviewer"] = pkg

from aiohttp import web                                     # noqa: E402
from aiohttp.test_utils import TestClient, TestServer      # noqa: E402

fr = importlib.import_module("imageviewer.farm_routes")


class FakeAccess:
    @staticmethod
    def same_origin(request):
        if request.headers.get("Origin") not in (None, f"http://{request.host}"):
            return False, "Refused: the request did not come from ComfyUI's own page."
        return True, ""


class FarmRouteTests(unittest.TestCase):
    def run_async(self, coro):
        return asyncio.run(coro)

    async def client(self):
        app = web.Application()
        fr.register(lambda m, p, h: app.router.add_route(m, p, h), web=web, path_access=FakeAccess)
        c = TestClient(TestServer(app))
        await c.start_server()
        return c

    def test_clean_request(self):
        self.assertEqual(fr.clean_request({"action": "cancel", "id": "j1", "dest": "C:/Windows"}),
                         {"action": "cancel", "id": "j1"})
        for bad in ({"action": "rm"}, [], {"action": "submit"}):
            with self.assertRaises(ValueError):
                fr.clean_request(bad)

    def test_history_delivery(self):
        server = mock.Mock()
        with mock.patch.dict(sys.modules, {"server": server, "folder_paths": mock.Mock()}):
            fr.deliver({"name": "cars"}, {"i": 2}, ["/out/farm/j/000.png", "/out/farm/j/000.wav"])
        event, data = server.PromptServer.instance.send_sync.call_args.args
        self.assertEqual(event, "imageviewer.viewer.update")
        self.assertEqual(data["tab_name"], "Farm")
        self.assertEqual([frame["label"] for frame in data["tabs"]["tab"]], ["cars #3", "cars #3"])

    def test_local_actions_and_origin(self):
        async def go():
            c = await self.client()
            try:
                state = await (await c.get("/imageviewer/farm")).json()
                self.assertEqual(state["machines"], [])
                self.assertTrue(state["ok"])
                r = await c.post("/api/imageviewer/farm", json={"action": "settings",
                                                               "settings": {"daily_cap_usd": 12}})
                self.assertEqual((await r.json())["state"]["settings"]["daily_cap_usd"], 12)
                for action, status in (("stop", 422), ("format_c", 400), ("reserve_splat", 403)):
                    result = await c.post("/imageviewer/farm", json={"action": action})
                    self.assertEqual(result.status, status)
                r = await c.post("/imageviewer/farm", json={"action": "stop"},
                                 headers={"Origin": "http://evil.example"})
                self.assertEqual(r.status, 403)
            finally:
                await c.close()
        with tempfile.TemporaryDirectory() as root, mock.patch.object(fr, "project_root", return_value=Path(root)):
            fr.pool.set_state_path(Path(root) / "pool.json")
            fr.pool.set_secret_reader(lambda key: "")
            try:
                self.run_async(go())
            finally:
                fr.pool.set_state_path(None)
                fr.pool.set_secret_reader(None)

"""Exercise both Worlds route prefixes with a temporary ComfyUI output directory."""
import importlib
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

from src.worlds import slots


class WorldsTests(unittest.IsolatedAsyncioTestCase):
    def test_workflows(self):
        manifest = slots.manifest()
        self.assertIn("depth", manifest)
        for spec in manifest.values():
            self.assertIn(spec["default"], spec["templates"])
            for name in spec["templates"]:
                self.assertTrue(slots.template(name), name)

    async def test_roundtrip(self):
        with tempfile.TemporaryDirectory() as root:
            Image.new("RGB", (128, 96), "skyblue").save(Path(root) / "sky.png")
            paths = SimpleNamespace(get_input_directory=lambda: root, get_output_directory=lambda: root,
                                    get_temp_directory=lambda: root)
            server = SimpleNamespace(routes=web.RouteTableDef(), send_sync=Mock())
            with patch.dict(sys.modules, folder_paths=paths, server=SimpleNamespace(
                    PromptServer=SimpleNamespace(instance=server))):
                routes = importlib.import_module("src.worlds.server_routes")
                routes.register()
                app = web.Application()
                app.add_routes(server.routes)
                async with TestClient(TestServer(app)) as client:
                    info = await client.get("/imageviewer/worlds/info")
                    self.assertTrue((await info.json())["schema"])
                    result = await client.post("/bepic_worlds/create", json={"reference": "sky.png", "name": "sky"})
                    self.assertEqual(result.status, 200, await result.text())
                    server.send_sync.assert_called_once()
                    self.assertEqual(server.send_sync.call_args.args[0], "imageviewer.viewer.update")
                    saved = await client.get("/imageviewer/worlds/world?name=sky")
                    self.assertEqual((await saved.json())["world"]["name"], "sky")

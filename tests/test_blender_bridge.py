import asyncio
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, AsyncMock
from types import SimpleNamespace

from src import blender_bridge as bridge


# Blender can save uncompressed or Zstandard-compressed files.
BLEND_HEADERS = (b"BLENDER", b"\x28\xb5\x2f\xfd")


class BlenderTests(unittest.TestCase):
    def test_desktop_requires_local_request(self):
        req = SimpleNamespace(remote="127.0.0.1", host="127.0.0.1:8188", headers={})
        self.assertTrue(bridge.local_request(req))
        req.headers["Origin"] = "https://example.org"
        self.assertFalse(bridge.local_request(req))
        req.headers.clear()
        req.remote = "192.0.2.1"
        self.assertFalse(bridge.local_request(req))

    def test_launch_new_copy(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(bridge, "SCENES", Path(tmp)), \
                patch.object(bridge, "executable", return_value="/bin/blender"), \
                patch.object(bridge, "run", AsyncMock(return_value=b"BLENDER")) as run, \
                patch.object(bridge.subprocess, "Popen") as launch:
            name = asyncio.run(bridge.open_scene({"op":"open_scene"}))
            run.assert_awaited_once_with({"op":"blend"}, None)
            self.assertEqual(bridge.scene_files()[name].read_bytes(), b"BLENDER")
            self.assertEqual(launch.call_args.args[0], ["/bin/blender", "--disable-autoexec", str(Path(tmp)/name)])

    @patch.object(bridge, "executable", lambda: "/bin/blender")
    def test_material_path(self):
        with self.assertRaises(RuntimeError):
            asyncio.run(bridge.run({"op":"read_material", "file":"../outside.blend"}))

    def test_detection(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(bridge.sys, "platform", "darwin"):
            with patch.object(bridge.shutil, "which", side_effect=lambda p: p if p.startswith("/Applications/") else None):
                self.assertEqual(bridge.executable(), "/Applications/Blender.app/Contents/MacOS/Blender")
                os.environ["IMAGEVIEWER_BLENDER"] = "/missing"
                self.assertIsNone(bridge.executable())
                self.assertIn("runnable", bridge.missing_reason())
                os.environ["IMAGEVIEWER_BLENDER"] = ""
                self.assertIsNone(bridge.executable())
                self.assertIn("disabled", bridge.missing_reason())

    def test_windows_versions(self):
        with tempfile.TemporaryDirectory() as root, patch.dict(os.environ, ProgramFiles=root):
            base = Path(root) / "Blender Foundation"
            for version in ("4.9", "4.10"):
                (base / ("Blender " + version)).mkdir(parents=True)
            with patch.object(bridge.sys, "platform", "win32"):
                self.assertEqual(next(bridge.install_paths()), base / "Blender 4.10" / "blender.exe")

    def test_absent(self):
        with patch.object(bridge, "executable", return_value=None):
            with self.assertRaises(RuntimeError):
                asyncio.run(bridge.run({"op": "cycles"}))

    @unittest.skipUnless(bridge.executable(), "optional Blender integration")
    def test_worker(self):
        part = dict(v=[[0,0,0], [1,0,0], [0,1,0], [0,0,1]],
                    f=[[0,2,1], [0,1,3], [1,2,3], [2,0,3]],
                    material=dict(color=[1,0,0], opacity=1, roughness=.5, metalness=0, emission=[0]*3))
        camera = dict(matrix=[1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,3,1],
                      near=.01, far=100, ortho=False, x=2, sx=0, sy=0)
        scene = dict(width=32, height=32, meshes=[part], lights=[], camera=dict(camera, focusDistance=3.0, fStop=2.8), samples=1, bounces=2)
        uv = json.loads(asyncio.run(bridge.run(dict(part, op="unwrap"))))
        self.assertEqual([len(face) for face in uv["corners"]], [3]*4)
        with tempfile.TemporaryDirectory() as tmp, patch.object(bridge, "LIVE", Path(tmp)/"live.blend"):
            asyncio.run(bridge.run(dict(scene, op="live")))
            self.assertTrue(bridge.LIVE.read_bytes().startswith(BLEND_HEADERS))
        with tempfile.TemporaryDirectory() as tmp, patch.object(bridge, "SCENES", Path(tmp)):
            part["material"]["map"] = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVR4nGP4DwYMEAoAU7oL9ZisIGcAAAAASUVORK5CYII="
            file = Path(tmp)/"source.blend"
            file.write_bytes(asyncio.run(bridge.run(dict(scene, op="blend", cameras=[dict(camera, name="Second")]))))
            job = dict(op="read_material", file=file.name)
            names = json.loads(asyncio.run(bridge.run(job)))["names"]
            graph = json.loads(asyncio.run(bridge.run(dict(job, material=names[0]))))
            self.assertEqual({n["kind"] for n in graph["nodes"]}, {"OutputMaterial", "BsdfPrincipled", "MixRGB", "TexImage"})
            tex = next(n for n in graph["nodes"] if n["kind"] == "TexImage")
            self.assertEqual(tex["png"], part["material"]["map"])
            self.assertIn(["BSDF", "Surface"], [link[1::2] for link in graph["links"]])
            part["material"]["graph"] = graph
        png = asyncio.run(bridge.run(dict(scene, op="cycles")))
        self.assertTrue(png.startswith(b"\x89PNG"))

    @unittest.skipUnless(bridge.executable(), "optional Blender integration")
    def test_stack_cache_animation_and_exr_in_one_session(self):
        part = dict(v=[[0,0,0], [1,0,0], [0,1,0], [0,0,1]],
                    f=[[0,2,1], [0,1,3], [1,2,3], [2,0,3]],
                    material=dict(color=[1,0,0], opacity=1, roughness=.5, metalness=0, emission=[0]*3))
        camera = dict(matrix=[1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,3,1],
                      near=.01, far=100, ortho=False, x=2, sx=0, sy=0)
        scene = dict(width=32, height=32, meshes=[part], lights=[], camera=camera, samples=1, bounces=2)

        async def jobs():
            stack = [dict(kind="array", amount=2), dict(kind="bevel", amount=.05),
                     dict(kind="scatter", amount=10, seed=3)]
            result = json.loads(await bridge.run(dict(part, op="stack", stack=stack)))
            self.assertGreater(len(result["v"]), 8)
            process = bridge.SESSION
            for op in ("cloth", "soft", "rigid"):
                cache = json.loads(await bridge.run(dict(part, op=op, frames=4)))["frames"]
                self.assertEqual(len(cache), 4)
                self.assertEqual(len(cache[0]), 12)
            self.assertNotEqual(cache[0], cache[-1])
            poses = [dict(matrix=camera["matrix"], v=part["v"]), dict(matrix=camera["matrix"])]
            animated = dict(scene, meshes=[dict(part, frames=poses)], camera=dict(camera, frames=[camera, camera]))
            self.assertTrue((await bridge.run(dict(animated, op="blend"))).startswith(BLEND_HEADERS))
            self.assertIs(bridge.SESSION, process)
            exr = await bridge.run(dict(scene, op="exr", keep=False))
            self.assertIsNone(bridge.SESSION)
            self.assertEqual(exr[:4], b"\x76\x2f\x31\x01")
            for channel in (b"Combined.R", b"CryptoObject", b"Position.X", b"Normal.Z", b"Depth.Z"):
                self.assertIn(channel, exr)

        self.addCleanup(bridge.stop)
        asyncio.run(jobs())

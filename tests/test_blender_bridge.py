import asyncio
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from src import blender_bridge as bridge


class BlenderTests(unittest.TestCase):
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
        scene = dict(width=32, height=32, meshes=[part], lights=[], camera=camera, samples=1, bounces=2)
        uv = json.loads(asyncio.run(bridge.run(dict(part, op="unwrap"))))
        self.assertEqual([len(face) for face in uv["corners"]], [3]*4)
        with tempfile.TemporaryDirectory() as tmp, patch.object(bridge, "LIVE", Path(tmp)/"live.blend"):
            asyncio.run(bridge.run(dict(scene, op="live")))
            self.assertTrue(bridge.LIVE.read_bytes().startswith(b"BLENDER"))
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
            self.assertTrue((await bridge.run(dict(animated, op="blend"))).startswith(b"BLENDER"))
            self.assertIs(bridge.SESSION, process)
            exr = await bridge.run(dict(scene, op="exr", keep=False))
            self.assertIsNone(bridge.SESSION)
            self.assertEqual(exr[:4], b"\x76\x2f\x31\x01")
            for channel in (b"Combined.R", b"CryptoObject", b"Position.X", b"Normal.Z", b"Depth.Z"):
                self.assertIn(channel, exr)

        self.addCleanup(bridge.stop)
        asyncio.run(jobs())

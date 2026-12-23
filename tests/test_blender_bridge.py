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

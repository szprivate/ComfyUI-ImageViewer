"""Integration checks with synthetic track measurements and local render endpoints."""
import asyncio
import json
import math
import os
import random
import unittest
from unittest.mock import patch

from src import blender_bridge as bridge


class BlenderJobs(unittest.TestCase):
    @unittest.skipUnless(bridge.executable(), "requires Blender")
    def test_shader(self):
        self.addCleanup(bridge.stop)
        def run(**job):
            return asyncio.run(bridge.run(job))
        catalog = json.loads(run(op="shader_catalog"))
        self.assertIn("BsdfPrincipled", catalog)
        variants = [dict(id=3, kind="TexNoise", settings={"noise_dimensions": "4D"})]
        schema = json.loads(run(op="shader_catalog", variants=variants))
        self.assertIn("W", [s["id"] for s in schema["3"]["inputs"]])
        graph = dict(nodes=[dict(id=1,kind="BsdfPrincipled",x=0,y=0,values={"Roughness":.25,"Metallic":.6}),
                            dict(id=2,kind="OutputMaterial",x=250,y=0),
                            dict(id=3,kind="TexNoise",x=-500,y=0),
                            dict(id=4,kind="ValToRGB",x=-250,y=0,ramp=[[.4,[.02,.04,.06,1]],[.6,[1,.3,.05,1]]])],
                     links=[[1,"BSDF",2,"Surface"],[3,"Fac",4,"Fac"],[4,"Color",1,"Base Color"]])
        self.assertTrue(run(op="shader_preview", graph=graph).startswith(b"\x89PNG"))

    @unittest.skipUnless(bridge.executable(), "requires Blender")
    def test_libmv(self):
        self.addCleanup(bridge.stop)
        rng = random.Random(3)
        tracks = []
        for i in range(40):
            x, y, z = rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(4, 8)
            keys = [[j, 320 + 600*(x-.06*j)/z, 240 + 600*(y-.15*math.sin(j*.2))/z] for j in range(18)]
            tracks.append(dict(id=str(i), keys=keys))
        result = json.loads(asyncio.run(bridge.run(dict(op="solve", tracks=tracks, width=640, height=480, focal=600))))
        self.assertEqual(len(result["frames"]), 18)
        self.assertEqual(len(result["points"]), 40)
        self.assertLess(result["rms"], .01)
        for point in result["points"]:
            for f, u, v in tracks[int(point["id"])]["keys"]:
                cam = result["frames"][str(f)]
                x, y, z = [sum(a*b for a,b in zip(row, point["X"]))+t for row,t in zip(cam["R"], cam["t"])]
                self.assertAlmostEqual(320+600*x/z, u, delta=.01)
                self.assertAlmostEqual(240+600*y/z, v, delta=.01)

    def test_only_render_operations_and_configured_slots(self):
        with patch.dict(os.environ, IMAGEVIEWER_BLENDER_WORKERS="https://worker.invalid"):
            for job in [dict(worker=0, op="live"), dict(worker=-1, op="cycles"), dict(worker="url", op="eevee")]:
                with self.assertRaises(ValueError):
                    asyncio.run(bridge.remote_frame(job))

    def test_parallel_slots(self):
        from aiohttp import web
        from aiohttp.test_utils import TestServer

        async def run():
            seen = []
            both = asyncio.Event()
            def server(i):
                async def receive(request):
                    body = await request.json()
                    self.assertNotIn("worker", body)
                    seen.append((i, body["frame"]))
                    if len(seen) == 2:
                        both.set()
                    await asyncio.wait_for(both.wait(), 2)
                    return web.Response(body=b"\x89PNG\r\n\x1a\n"+bytes([i]), content_type="image/png")
                app = web.Application()
                app.router.add_post("/imageviewer/blender", receive)
                return TestServer(app)
            async with server(0) as a, server(1) as b:
                urls = ",".join(str(s.make_url("/")) for s in (a,b))
                with patch.dict(os.environ, IMAGEVIEWER_BLENDER_WORKERS=urls):
                    data = await asyncio.gather(*(bridge.remote_frame(dict(worker=i, frame=i+3, op="cycles"))
                                                  for i in range(2)))
                    self.assertEqual([d[-1] for d in data], [0,1])
                    self.assertEqual(sorted(seen), [(0,3),(1,4)])
        asyncio.run(run())

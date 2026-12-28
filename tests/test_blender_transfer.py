"""Exercise the browser serializer, HTTP upload and Blender file round trip."""
import asyncio
import os
from pathlib import Path
import shutil
import tempfile
import unittest

from src import blender_bridge as bridge


@unittest.skipUnless(bridge.executable() and shutil.which("node"), "needs Blender and Node")
class SceneTransfer(unittest.IsolatedAsyncioTestCase):
    async def test_linked_mesh(self):
        await self.round_trip(6)

    @unittest.skipUnless(os.getenv("IV_LARGE_TEST"), "optional large mesh")
    async def test_large_mesh(self):
        await self.round_trip(2000001)

    async def round_trip(self, n):
        from aiohttp import web
        from aiohttp.test_utils import TestServer
        app = web.Application()
        app.router.add_post("/imageviewer/blender", bridge.handle)
        module = Path(__file__).resolve().parents[1] / "js/imageViewer_blender.js"
        source = "\n".join(line for line in module.read_text().splitlines() if not line.startswith("import "))
        script = """
import {writeFile} from "node:fs/promises";
const api = {apiURL: () => process.argv[1]};
const n = Number(process.argv[2]);
class Matrix4 {
    x = 0;
    clone() { return Object.assign(new Matrix4(), this); }
    multiply(m) { this.x += m.x; }
    toArray() { return [1,0,0,0,0,1,0,0,0,0,1,0,this.x,0,0,1]; }
}
class Vector3 {
    fromBufferAttribute() { this.xyz = [0,0,1]; return this; }
    toArray(dst, i) { dst.set(this.xyz, i); }
}
const cam = {matrixWorld:new Matrix4(), projectionMatrix:{elements:new Matrix4().toArray()},
    updateWorldMatrix(){}, near:0.1, far:100};
let frame = 0;
const mesh = {isInstancedMesh:true, count:2, userData:{}, matrixWorld:new Matrix4(),
    getMatrixAt(i, m) { m.x = i * 5; },
    material:{visible:true, color:{toArray:()=>[1,0,0]}, opacity:1},
    geometry:{attributes:{position:{count:n}, normal:{}, uv:{getX:i=>i%3===1, getY:i=>i%3===2}},
        drawRange:{start:0,count:n}},
    getVertexPosition(i, v) { v.xyz = [Math.floor(i/3)*2 + (i%3===1), +(i%3===2), frame > 3 ? frame : frame === 3 ? 0 : Math.min(frame,1)]; return v; }};
const view = {libs:{THREE:{Matrix4,Vector3}}, scene:{updateMatrixWorld(){},traverseVisible(fn){ fn({isLight:true,isPointLight:true,intensity:frame+1,color:mesh.material.color,
        getWorldPosition:()=>({toArray:()=>[frame,0,0]}),getWorldDirection:()=>({toArray:()=>[0,0,-1]})}); }},
    _ptContent:()=>[mesh]};
Object.assign(view, {sceneFrame:3, scene3d:{length:121,fps:24}, activeCameraObject:()=>cam,
    applyFrame(i) { frame = i; cam.matrixWorld.x = i < 2 ? 0 : 4; }});
const scene = n > 6 ? snapshot(view,cam,64,64,false,true) : await animation(view,64,64);
if (scene.meshes[1].source !== 0 || scene.meshes[1].v) throw Error("duplicated mesh");
if (n === 6) {
    const part = scene.meshes[0];
    if (frame !== 3 || part.frames || part.shapes.length !== 118 || part.shapes[0].end !== 3)
        throw Error("incorrect held shape or timeline");
    if (scene.camera.frames.length !== 2) throw Error("expected compact camera keys");
    let reads = 0;
    class Mesh { getVertexPosition(i,v) { reads++; v.xyz = [i,0,0]; return v; } }
    view.libs.THREE.Mesh = Mesh;
    mesh.getVertexPosition = Mesh.prototype.getVertexPosition;
    mesh.geometry.attributes.position.version = 0;
    view.scene3d.length = 1000;
    const rigid = await animation(view,64,64);
    if (reads !== n || rigid.meshes[0].frames || rigid.meshes[0].shapes) throw Error("rebuilt rigid mesh");
    view.applyFrame = i => { frame = i; mesh.geometry.drawRange.count = i === 1 ? 3 : n; };
    await animation(view,64,64).then(() => { throw Error("accepted changing topology"); },
        e => { if (!e.message.includes("topology") || frame !== 3) throw e; });
}
const result = await blenderJob({op:"blend",keep:false,...scene});
await writeFile(process.argv[3],new Uint8Array(await result.arrayBuffer()));
"""
        with tempfile.TemporaryDirectory() as tmp:
            path = str(Path(tmp) / "test.blend")
            async with TestServer(app) as server:
                proc = await asyncio.create_subprocess_exec(
                    "node", "--input-type=module", "-e", source + script,
                    str(server.make_url("/imageviewer/blender")), str(n), path)
                self.assertEqual(await proc.wait(), 0)
            check = f"""
import bpy
a,b = sorted((o for o in bpy.context.scene.objects if o.type=='MESH'), key=lambda o:o.location.x)
assert a.data == b.data and b.location.x == 5
assert len(a.data.vertices) == {n} and len(a.data.polygons) == {n//3}
if {n} == 6:
    assert bpy.context.scene.frame_end == 121
    assert a.data.shape_keys.key_blocks[1].data[0].co.z == 1
    scene = bpy.context.scene
    for i, x, weight in [(1,0,0),(2,0,1),(3,4,1),(4,4,0)]:
        scene.frame_set(i)
        assert scene.camera.location.x == x
        assert next(o for o in scene.objects if o.type == "LIGHT").location.x == i-1
        assert a.data.shape_keys.key_blocks[1].value == weight
    assert a.data.shape_keys.key_blocks[-1].data[0].co.z == 120
assert a.data.has_custom_normals and a.data.uv_layers.active.data[1].uv.x == 1
"""
            proc = await asyncio.create_subprocess_exec(
                bridge.executable(), "-b", "--disable-autoexec", path, "--python-exit-code", "1",
                "--python-expr", check)
            self.assertEqual(await proc.wait(), 0)

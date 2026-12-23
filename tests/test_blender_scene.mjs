import test from "node:test";
import assert from "node:assert/strict";
import { makeMeshItem, parseScene, serializeScene, renderSettings } from "../js/imageViewer_scene3d.js";
import { cleanShade, shadeKey } from "../js/imageViewer_shadeData.js";

test("modifier cage, evaluated result and valid simulation survive scene serialization", () => {
    const mesh = { v: [0,0,0, 1,0,0, 0,1,0], f: [3,0,1,2] };
    const item = makeMeshItem(mesh);
    item.blenderStack = { base: mesh, uv: null, stack: [{kind:"smooth",amount:2}] };
    item.blenderCache = [mesh.v, mesh.v.map(x => x+1)];
    const read = () => parseScene(serializeScene({items:[item]})).items.find(i => i.id === item.id);
    assert.deepEqual(read().blenderStack, item.blenderStack);
    assert.deepEqual(read().blenderCache, item.blenderCache);
    item.blenderCache[1].pop();
    assert.equal(read().blenderCache, undefined);
    assert.deepEqual(read().mesh, mesh);
});

test("extended shader settings and Cycles device choices", () => {
    const shade = cleanShade({ transmission: 2, clearcoat: .5, sheen: -.1 });
    assert.equal(shade.transmission, 1);
    assert.equal(shade.clearcoat, .5);
    assert.notEqual(shadeKey(shade), shadeKey({}));
    const st = renderSettings({render:{renderer:"cycles",device:"auto",denoise:true}});
    assert.equal(st.device, "auto");
    assert.equal(st.denoise, true);
    assert.equal(renderSettings({}).device, "cpu");
});

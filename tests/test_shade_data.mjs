// The simple shader's rules (js/imageViewer_shadeData.js) and parseScene keeping it.
import test from "node:test";
import assert from "node:assert/strict";
import { cleanShade, canShade, setShade, shadeKey, SHADE_DEFAULT, SHADE_PRESETS } from "../js/imageViewer_shadeData.js";
import { parseScene } from "../js/imageViewer_scene3d.js";

test("a shade is held to a colour and two numbers 0..1", () => {
    assert.equal(cleanShade(null), null);
    assert.equal(cleanShade([1]), null);
    assert.deepEqual(cleanShade({ color: "#FF0000", roughness: 3, metalness: -1 }), { color: "#ff0000", roughness: 1, metalness: 0 });
    assert.deepEqual(cleanShade({ color: "red" }), { ...SHADE_DEFAULT });
});

test("only models, shapes and meshes take a shader; a shape's colour follows it", () => {
    assert.equal(canShade({ kind: "camera" }), false);
    const cam = { kind: "camera" };
    assert.equal(setShade(cam, { color: "#00ff00" }), false);
    assert.equal(cam.shade, undefined);
    const box = { kind: "primitive", color: "#123456" };
    assert.equal(setShade(box, { roughness: 0.2 }), true);
    assert.deepEqual(box.shade, { color: "#123456", roughness: 0.2, metalness: 0 });
    setShade(box, { ...SHADE_PRESETS.Gold });
    assert.equal(box.color, SHADE_PRESETS.Gold.color);
    assert.equal(setShade(box, { ...SHADE_PRESETS.Gold }), false, "the same look again changes nothing");
    const model = { kind: "model", src: { path: "/a.usd" } };
    setShade(model, { metalness: 1 });
    assert.equal(model.color, undefined, "a model has no colour of its own to follow");
    assert.equal(setShade(model, null), true);
    assert.equal(model.shade, undefined);
    assert.equal(shadeKey(null), "");
    assert.equal(shadeKey({ color: "#ffffff", roughness: 0.5, metalness: 1 }), "#ffffff|0.500|1.000");
});

test("parseScene keeps a shade on the kinds that take one", () => {
    const s = parseScene({ items: [
        { id: "m", kind: "model", name: "M", src: { path: "/a.usd" }, shade: { color: "#00ff00", roughness: 0.3, metalness: 1 } },
        { id: "c", kind: "camera", name: "C", shade: { color: "#00ff00" } },
    ] });
    const by = Object.fromEntries(s.items.map((it) => [it.id, it]));
    assert.deepEqual(by.m.shade, { color: "#00ff00", roughness: 0.3, metalness: 1 });
    assert.equal(by.c.shade, undefined);
});

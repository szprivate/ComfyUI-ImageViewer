// The Clay look's matcap (imageViewer_clayMatcap.js): shaded from the camera, so faces
// turned different ways read differently with no scene light at all.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clayShade, clayMatcapPixels } from "../js/imageViewer_clayMatcap.js";

const at = (px, size, u, v) => px[(Math.floor(v * size) * size + Math.floor(u * size)) * 4];

test("faces turned up, down, left, right and to the viewer each get their own grey", () => {
    const n = { front: [0, 0, 1], up: [0, 1, 0], down: [0, -1, 0], left: [-1, 0, 0], right: [1, 0, 0] };
    const g = Object.fromEntries(Object.entries(n).map(([k, d]) => [k, clayShade(d)]));
    assert.ok(g.up > g.down + 0.2, "lit from above");
    assert.ok(g.left > g.right + 0.1, "the key is on the left");
    const vals = Object.values(g).sort((a, b) => a - b);
    for (let i = 1; i < vals.length; i++) assert.ok(vals[i] - vals[i - 1] > 0.02, `distinct: ${vals}`);
    for (const v of vals) assert.ok(v > 0.05 && v < 1.0, "never black, never blown out");
});

test("the picture is grey, opaque, and repeats its edge outside the disc", () => {
    const size = 64;
    const px = clayMatcapPixels(size);
    assert.equal(px.length, size * size * 4);
    for (let i = 0; i < px.length; i += 4) {
        assert.equal(px[i], px[i + 1]); assert.equal(px[i], px[i + 2]); assert.equal(px[i + 3], 255);
    }
    // Row 0 is the bottom (v = 0): the top of the sphere is brighter.
    assert.ok(at(px, size, 0.5, 0.9) > at(px, size, 0.5, 0.1) + 40);
    // The corner beyond the disc is the rim's value, not black.
    assert.ok(at(px, size, 0.0, 0.0) > 0);
    assert.equal(at(px, size, 0.0, 0.0), at(px, size, 0.02, 0.02));
});

// The camera icon and frustum as drawn in the 3D view (imageViewer_cameraGlyph.js), and the walk take's
// angle unwrapping (imageViewer_previzWalkRecord.js's pure helper).
import test from "node:test";
import assert from "node:assert/strict";
import {
    cameraDisplayOf, readCameraDisplay, setCameraDisplay, cameraIconSegments, frustumSegments, ICON_UNIT,
} from "../js/imageViewer_cameraGlyph.js";

const pts = (flat) => { const o = []; for (let i = 0; i < flat.length; i += 3) o.push(flat.slice(i, i + 3)); return o; };

test("absent fields are the defaults and only changes are kept", () => {
    assert.deepEqual(cameraDisplayOf({}), { icon: 1, frustum: true, frustumSize: 1 });
    assert.deepEqual(readCameraDisplay({ iconSize: 1, frustumSize: 1 }), {});
    assert.deepEqual(readCameraDisplay({ iconSize: 2.5, frustum: false, frustumSize: "4" }),
                     { iconSize: 2.5, frustum: false, frustumSize: 4 });
    assert.equal(cameraDisplayOf({ iconSize: -3 }).icon, 0.05);
    const item = {};
    setCameraDisplay(item, "iconSize", 3); setCameraDisplay(item, "frustum", false); setCameraDisplay(item, "frustumSize", 0.5);
    assert.deepEqual(item, { iconSize: 3, frustum: false, frustumSize: 0.5 });
    setCameraDisplay(item, "iconSize", 1); setCameraDisplay(item, "frustum", true); setCameraDisplay(item, "frustumSize", 1);
    assert.deepEqual(item, {});
});

test("the icon is a body behind the eye, reels above it and a lens in front", () => {
    const p = pts(cameraIconSegments());
    assert.equal(p.length % 2, 0);
    const zs = p.map((v) => v[2]), ys = p.map((v) => v[1]);
    assert.ok(Math.max(...zs) <= ICON_UNIT + 1e-9 && Math.max(...zs) > ICON_UNIT * 0.9, "body reaches back");
    assert.ok(Math.min(...zs) < 0, "lens points down -Z");
    assert.ok(Math.max(...ys) > ICON_UNIT * 0.5, "reels stand on top");
    assert.ok(Math.min(...ys) > -ICON_UNIT * 0.4, "nothing hangs below the body");
});

test("the frustum reaches its length and opens by the field of view", () => {
    const p = pts(frustumSegments({ fov: 90, aspect: 2, length: 3 }));
    const far = p.filter((v) => Math.abs(v[2] + 3) < 1e-9);
    const maxY = Math.max(...far.filter((v) => Math.abs(v[0]) > 1e-9).map((v) => v[1]));
    assert.ok(Math.abs(Math.max(...far.map((v) => v[0])) - 6) < 1e-9, "half width = tan(45) * 3 * aspect");
    assert.ok(Math.abs(maxY - 3) < 1e-9, "half height = tan(45) * 3");
    assert.ok(p.some((v) => v[0] === 0 && v[1] === 0 && v[2] === 0), "lines start at the eye");
    // Lens shift moves the picture: positive x to the right.
    const s = pts(frustumSegments({ fov: 90, aspect: 1, length: 1, shift: [0.5, 0] }));
    assert.ok(Math.abs(Math.max(...s.map((v) => v[0])) - 2) < 1e-9);
    // Orthographic: a box as wide as the camera's width.
    const o = pts(frustumSegments({ ortho: 4, aspect: 2, length: 5 }));
    assert.ok(Math.abs(Math.max(...o.map((v) => v[0])) - 2) < 1e-9);
    assert.ok(o.some((v) => v[2] === 0 && v[0] === 2));
});

// node --test tests/test_chisel_world.mjs
// "New world from the scene's geometry" (imageViewer_chiselWorld.js): cameras of the ring, the 16:9 fov, the request.
import test from "node:test";
import assert from "node:assert/strict";
import * as W from "../js/imageViewer_chiselWorld.js";

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
// a camera at (0, 1.5, 6) looking down -Z (identity rotation)
const START = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.5, 6, 1];

test("the 16:9 picture holds a wider screen, a gated camera keeps its lens", () => {
    near(W.pictureFov(40, 16 / 9), 40);
    near(W.pictureFov(40, 4 / 3), 40);                       // narrower screen: the same vertical field
    assert.ok(W.pictureFov(40, 2.4) > 40);                   // wider screen: more height to keep the width
    near(W.pictureFov(40, 2.4, true), 40);
    near(W.pictureFov(500, 1), 120);
});

test("ring angles start at the view looked through", () => {
    assert.deepEqual(W.ringAngles(4, 360), [0, 90, 180, 270]);
    const half = W.ringAngles(5, 180);
    assert.equal(half[0], 0);
    assert.deepEqual(half.slice(1).sort((a, b) => a - b), [-90, -45, 45, 90]);
    assert.equal(W.ringAngles(4, 90).length, 4);
});

test("an orbit carries the camera round the point it looks at, still looking at it", () => {
    const ring = W.worldRing({ start: START, fov: 40, layout: "orbit", count: 4, distance: 6 });
    assert.equal(ring.length, 4);
    assert.deepEqual(ring[0].camera_world, START);
    for (const v of ring) {
        const { pos, fwd } = W.cameraPose(v.camera_world);
        near(pos[1], 1.5);
        // pivot (0, 1.5, 0): position + forward * 6 lands on it
        near(pos[0] + fwd[0] * 6, 0); near(pos[2] + fwd[2] * 6, 0);
        near(Math.hypot(pos[0], pos[2]), 6);
        assert.equal(v.fov, 40);
    }
    const quarter = W.cameraPose(ring[1].camera_world).pos;    // 90 degrees: from +X
    near(quarter[0], 6); near(quarter[2], 0);
});

test("turning on the spot keeps the place, cameras come as given", () => {
    const ring = W.worldRing({ start: START, fov: 50, layout: "turn", count: 6 });
    for (const v of ring) assert.deepEqual(W.cameraPose(v.camera_world).pos.map((x) => +x.toFixed(9)), [0, 1.5, 6]);
    const given = [{ camera_world: START, fov: 30, label: "cam1" }];
    assert.deepEqual(W.worldRing({ layout: "cameras", cameras: given }), given);
});

test("the request leaves out cameras that see nothing and checks its words", () => {
    const seen = { w: 4, h: 2, data: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8]) };
    const empty = { w: 4, h: 2, data: new Float32Array(8) };
    const views = [{ camera_world: START, fov: 40, depth: seen }, { camera_world: START, fov: 40, depth: empty },
                   { camera_world: START, fov: 40, depth: seen }];
    const body = W.buildChiselWorldRequest({ name: "court", prompt: " a cloister ", views, voxel: 2, seed: "7", detail: 8 });
    assert.equal(body.views.length, 2);
    assert.equal(body.prompt, "a cloister");
    assert.equal(body.voxel_size, 0.4);
    assert.equal(body.seed, 7);
    assert.equal(body.mesh_detail, 8);
    assert.equal(typeof body.views[0].depth.data, "string");
    assert.match(W.buildChiselWorldRequest({ name: "c", prompt: "", views }).error, /place/);
    assert.match(W.buildChiselWorldRequest({ name: "c", prompt: "x", views: views.slice(0, 2) }).error, /two cameras/);
    assert.match(W.buildChiselWorldRequest({ name: "c", prompt: "x", views, seed: "a" }).error, /seed/);
    near(W.medianDepth(seen), 5);
    near(W.coverage(empty), 0);
});

test("a camera of the ring becomes a scene item's position and XYZ rotation (R = Rx·Ry·Rz) that rebuild it", () => {
    const rad = Math.PI / 180;
    const mul = (a, b) => a.map((row, i) => b[0].map((_, j) => row.reduce((s, _, k) => s + a[i][k] * b[k][j], 0)));
    const Rx = (t) => [[1, 0, 0], [0, Math.cos(t), -Math.sin(t)], [0, Math.sin(t), Math.cos(t)]];
    const Ry = (t) => [[Math.cos(t), 0, Math.sin(t)], [0, 1, 0], [-Math.sin(t), 0, Math.cos(t)]];
    const Rz = (t) => [[Math.cos(t), -Math.sin(t), 0], [Math.sin(t), Math.cos(t), 0], [0, 0, 1]];
    const build = ([a, b, c], p) => {
        const R = mul(mul(Rx(a * rad), Ry(b * rad)), Rz(c * rad));
        return [R[0][0], R[1][0], R[2][0], 0, R[0][1], R[1][1], R[2][1], 0, R[0][2], R[1][2], R[2][2], 0, ...p, 1];
    };
    for (const deg of [0, 45, 135, 270]) {
        const m = W.turnAboutY(START, deg, [0, 0, 0]);
        const pose = W.cameraItemPose(m);
        build(pose.rotation, pose.position).forEach((v, i) => near(v, m[i], 1e-5));
    }
    const m = build([-20, 35, 10], [1, 2, 3]);
    const pose = W.cameraItemPose(m);
    pose.rotation.forEach((v, i) => near(v, [-20, 35, 10][i], 1e-4));
});

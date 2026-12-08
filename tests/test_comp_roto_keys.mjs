// node --test tests/test_comp_roto_keys.mjs
// A Comp Roto node's shape keys as Curve Editor / Dope Sheet channels (imageViewer_compRotoKeys.js).
import test from "node:test";
import assert from "node:assert/strict";
import * as S from "../js/imageViewer_scene3d.js";
import * as A from "../js/imageViewer_animTools.js";
import * as RK from "../js/imageViewer_compRotoKeys.js";

const pts = (x) => [{ x, y: 0.1 }, { x: x + 0.1, y: 0.2 }, { x, y: 0.3 }];
const roto = () => ({
    id: "Roto1", type: "roto",
    tracks: { mix: [{ f: 5, v: 1 }] },
    roto: { version: 1, layers: [
        { id: "L1", name: "Blob", points: pts(0), keyframes: { 0: pts(0), 10: pts(0.5), 30: pts(0.8) },
          tangents: { 10: { ox: 0.3, oy: 0.1, ix: 0.6, iy: 0.9, hold: true } } },
        { id: "L2", name: "Still", points: pts(0.2) },
    ] },
});
const item = (n, cache = new Map()) => RK.rotoItem(n, cache, () => 12);

test("a keyed shape is a track of timing keys beside the node's own", () => {
    const n = roto(), it = item(n);
    assert.deepEqual(RK.rotoParams(n).map(([p]) => p), ["roto:L1", "roto:L2"]);
    assert.deepEqual(S.track(it, "roto:L1").map((k) => [k.f, k.v, k.ease]), [[0, 0, "smooth"], [10, 1, "hold"], [30, 2, "smooth"]]);
    assert.equal(S.isAnimated(it, "roto:L2"), false, "a shape without keys has no track");
    assert.deepEqual(S.track(it, "mix").map((k) => k.f), [5]);
    assert.deepEqual(Object.keys(it.tracks).sort(), ["mix", "roto:L1"]);
    assert.deepEqual(A.keysOf([it], ["mix", "roto:L1"]).map((k) => k.f).sort((a, b) => a - b), [0, 5, 10, 30]);
    assert.deepEqual(Object.keys(n.tracks), ["mix"], "nothing roto is written into node.tracks");
});

test("the timing climbs one per key, a hold key stays until the next", () => {
    const n = roto(), l = n.roto.layers[0];
    assert.equal(RK.rotoTimingAt(l, 0), 0);
    assert.equal(RK.rotoTimingAt(l, 20), 1, "hold");
    assert.equal(RK.rotoTimingAt(l, 30), 2);
    const mid = RK.rotoTimingAt(l, 5);
    assert.ok(mid > 0 && mid < 1, mid);
});

test("moving keys in the editors moves the shape's points and handles", () => {
    const n = roto(), it = item(n);
    const sel = [{ id: "Roto1", prop: "roto:L1", f: 10 }];
    A.moveKeys([it], sel, 5);
    const l = n.roto.layers[0];
    assert.deepEqual(Object.keys(l.keyframes).map(Number).sort((a, b) => a - b), [0, 15, 30]);
    assert.deepEqual(l.keyframes[15], pts(0.5), "the points came along");
    assert.equal(l.tangents[15].hold, true, "the handles came along");
    assert.equal(l.tangents[10], undefined);
    assert.deepEqual(S.track(it, "roto:L1").map((k) => [k.f, k.v]), [[0, 0], [15, 1], [30, 2]]);
});

test("deleting keys; the last one gone leaves the shape where it was", () => {
    const n = roto(), it = item(n);
    A.deleteKeys([it], [{ id: "Roto1", prop: "roto:L1", f: 10 }]);
    assert.deepEqual(Object.keys(n.roto.layers[0].keyframes).map(Number), [0, 30]);
    A.deleteKeys([it], [{ id: "Roto1", prop: "roto:L1", f: 0 }, { id: "Roto1", prop: "roto:L1", f: 30 }]);
    const l = n.roto.layers[0];
    assert.equal(l.keyframes, undefined);
    assert.deepEqual(l.points, pts(0.8), "the last key standing gave its points");
    assert.equal(S.isAnimated(it, "roto:L1"), false);
});

test("an ease set in the editors is the roto tool's preset", () => {
    const n = roto(), cache = new Map(), it = item(n, cache);
    A.setKeysEase([it], [{ id: "Roto1", prop: "roto:L1", f: 10 }, { id: "Roto1", prop: "roto:L1", f: 0 }], "linear");
    RK.rotoFlush(cache, 12);
    const l = n.roto.layers[0];
    assert.equal(RK.rotoEaseName(l, 10), "linear");
    assert.equal(RK.rotoEaseName(l, 0), "linear");
    assert.equal(!!l.tangents[10].hold, false);
});

test("a handle's reach and height are the shape's ease; the other side follows unless broken", () => {
    const n = roto(), l = n.roto.layers[0];
    // Out of key 0 (segment 0..10): 4 frames across, 0.2 up.
    assert.ok(RK.rotoSetHandle(l, 0, "out", 4, 0.2));
    assert.ok(Math.abs(l.tangents[0].ox - 0.4) < 1e-9 && Math.abs(l.tangents[0].oy - 0.2) < 1e-9);
    const h = RK.rotoHandleAt(l, 0, "out");
    assert.ok(Math.abs(h.df - 4) < 1e-9 && Math.abs(h.dv - 0.2) < 1e-9);
    assert.equal(RK.rotoHandleAt(l, 0, "in"), null, "nothing comes into the first key");
    // Into key 30 (segment 10..30, 20 frames): 5 back, 0.3 down; out of 30 there is nothing to follow.
    assert.ok(RK.rotoSetHandle(l, 30, "in", -5, -0.3));
    assert.ok(Math.abs(l.tangents[30].ix - 0.75) < 1e-9 && Math.abs(l.tangents[30].iy - 0.7) < 1e-9);
    // A slope set on key 0's out, both sides of an inner key: smooth through it.
    const m = roto(), k = m.roto.layers[0];
    delete k.tangents;
    RK.rotoSetTangent(k, 10, "out", 0.05);
    assert.ok(Math.abs(RK.rotoTangentAt(k, 10, "out") - 0.05) < 1e-9);
    assert.ok(Math.abs(RK.rotoTangentAt(k, 10, "in") - 0.05) < 1e-9);
});

test("the stand-in is the node for everything else", () => {
    const n = roto(), it = item(n);
    assert.equal(it.id, "Roto1");
    it.mix = 0.5;
    assert.equal(n.mix, 0.5);
    S.setTrack(it, "mix", []);
    assert.equal(n.tracks.mix, undefined);
    assert.equal(JSON.stringify(n).includes("roto:"), false);
});

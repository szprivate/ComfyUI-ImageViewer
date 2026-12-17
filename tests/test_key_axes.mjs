// One component of a key (imageViewer_scene3d.js; Sebastian 2026-12-17, issue #371:
// "change / delete / edit only ONE component of a key (eg ONLY rotate.x on the second key)").
import { test } from "node:test";
import assert from "node:assert/strict";
import * as S from "../js/imageViewer_scene3d.js";

const keyed = () => {
    const it = S.makeModelItem({ filename: "a.glb" }, "a");
    S.setKeyframe(it, "rotation", 0, [0, 0, 0], "linear");
    S.setKeyframe(it, "rotation", 10, [50, 20, 0], "linear");
    S.setKeyframe(it, "rotation", 20, [0, 40, 0], "linear");
    return it;
};
const near = (a, b) => a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < 1e-6, `${a} vs ${b}`));

test("deleting rotate X on the middle key leaves Y keyed there", () => {
    const it = keyed();
    S.setTrack(it, "rotation", S.dropKeyAxes(S.track(it, "rotation"), 10, [0], "rotation"));
    const keys = S.track(it, "rotation");
    assert.equal(keys.length, 3);
    assert.deepEqual(keys[1].skip, [0]);
    // X runs straight from 0 to 0 now; Y still passes through 20 at frame 10.
    near(S.valueAt(it, "rotation", 10), [0, 20, 0]);
    near(S.valueAt(it, "rotation", 5), [0, 10, 0]);
    // The key's own number on X is what the curve passes through.
    assert.equal(keys[1].v[0], 0);
    // Taking every axis out takes the key away.
    S.setTrack(it, "rotation", S.dropKeyAxes(S.track(it, "rotation"), 10, [1, 2], "rotation"));
    assert.deepEqual(S.track(it, "rotation").map((k) => k.f), [0, 20]);
});

test("moving only rotate X of a key in time splits it", () => {
    const it = keyed();
    const moved = S.shiftKeyAxes(S.track(it, "rotation"), new Map([[10, new Set([0])]]), 4, 10, "rotation");
    assert.deepEqual(moved.map((k) => k.f), [0, 10, 14, 20]);
    assert.deepEqual(moved[1].skip, [0]);          // Y and Z stay at 10
    assert.deepEqual(moved[2].skip, [1, 2]);       // X goes to 14, 10 higher
    assert.equal(moved[2].v[0], 60);
    S.setTrack(it, "rotation", moved);
    near(S.valueAt(it, "rotation", 14), [60, 28, 0]);
    near(S.valueAt(it, "rotation", 10), [600 / 14, 20, 0]);
    // Moving it back merges it into the key at 10 again.
    const back = S.shiftKeyAxes(moved, new Map([[14, new Set([0])]]), -4, -10, "rotation");
    assert.deepEqual(back.map((k) => k.f), [0, 10, 20]);
    assert.equal(back[1].skip, undefined);
    near(back[1].v, [50, 20, 0]);
    // Onto a key that already holds X: does not fit.
    assert.equal(S.shiftKeyAxes(moved, new Map([[14, new Set([0])]]), 6, 0, "rotation"), null);
    // The whole key (every axis it holds) moves as before.
    const whole = S.shiftKeyAxes(S.track(keyed(), "rotation"), new Map([[10, new Set([0, 1, 2])]]), 2, 0, "rotation");
    assert.deepEqual(whole.map((k) => k.f), [0, 12, 20]);
    assert.equal(whole[1].skip, undefined);
});

test("an ease on one axis of a key", () => {
    const it = keyed();
    S.setTrack(it, "rotation", S.setKeyAxesEase(S.track(it, "rotation"), 0, [0], "hold", "rotation"));
    const k = S.track(it, "rotation")[0];
    assert.deepEqual(k.axEase, ["hold", null, null]);
    near(S.valueAt(it, "rotation", 5), [0, 10, 0]);   // X holds, Y still linear
    near(S.valueAt(it, "rotation", 9.9), [0, 19.8, 0]);
    // Every axis: the key's own ease.
    S.setTrack(it, "rotation", S.setKeyAxesEase(S.track(it, "rotation"), 0, [0, 1, 2], "smooth", "rotation"));
    assert.equal(S.track(it, "rotation")[0].ease, "smooth");
    assert.equal(S.track(it, "rotation")[0].axEase, undefined);
});

test("a scene keeps keys holding part of their axes", () => {
    const it = keyed();
    S.setTrack(it, "rotation", S.dropKeyAxes(S.track(it, "rotation"), 10, [0], "rotation"));
    S.setTrack(it, "rotation", S.setKeyAxesEase(S.track(it, "rotation"), 0, [1], "hold", "rotation"));
    const scene = S.makeScene({ items: [it] });
    const back = S.parseScene(JSON.parse(S.serializeScene(scene)));
    const keys = back.items.find((i) => i.id === it.id).tracks.rotation;
    assert.deepEqual(keys[1].skip, [0]);
    assert.deepEqual(keys[0].axEase, [null, "hold", null]);
    near(S.valueAt(back.items.find((i) => i.id === it.id), "rotation", 5), [0, 0, 0]);
});

test("a flat handle on one curve of a key is read without recursing (the view went black)", () => {
    const it = { id: "a", kind: "box", tracks: { position: [
        { f: 0, v: [0, 0, 0], ease: "smooth" }, { f: 10, v: [1, 2, -1], ease: "smooth" }, { f: 20, v: [3, 1, 0], ease: "smooth" }] } };
    S.setTangent(it, "position", 10, 0, 0, { side: "out" });
    S.setTrack(it, "position", S.setKeyAxesEase(S.track(it, "position"), 10, [1], "auto", "position"));
    for (let f = 0; f <= 20; f += 2.5) {
        const v = S.valueAt(it, "position", f);
        assert.ok(v.every(Number.isFinite), `finite at ${f}`);
    }
    assert.deepEqual(S.valueAt(it, "position", 10), [1, 2, -1]);
});

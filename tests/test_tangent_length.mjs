// Tangent handles with lengths of their own (Sebastian 2026-12-18: "there's no way to unlock the
// tangents in the curve editor, to change their lengths"). js/imageViewer_scene3d.js: `wi` / `wo`
// (frames), `free`, weightedSegment. Python twin: tests/test_tangent_length.py (the same numbers).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as S from "../js/imageViewer_scene3d.js";

const near = (a, b, msg, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${msg || ""} ${a} != ${b}`);

test("a third of the segment on both sides is the plain curve", () => {
    const keys = [{ f: 0, v: 0, ease: "smooth", to: 2 }, { f: 12, v: 10, ease: "smooth", ti: -1 }];
    const same = keys.map((k, i) => ({ ...k, [i ? "wi" : "wo"]: 4 }));
    for (const f of [0, 1, 3, 6, 9.5, 12]) {
        near(S.keysValueAt(same, "fov", f, 0), S.keysValueAt(keys, "fov", f, 0), `frame ${f}`);
    }
});

test("a longer handle pulls the curve further along before it turns", () => {
    const flat = [{ f: 0, v: 0, ease: "smooth" }, { f: 10, v: 10, ease: "smooth" }];
    const long = [{ f: 0, v: 0, ease: "smooth", wo: 9 }, { f: 10, v: 10, ease: "smooth" }];
    // Flat out of the first key for longer: lower early on, still through both keys.
    assert.ok(S.keysValueAt(long, "fov", 3, 0) < S.keysValueAt(flat, "fov", 3, 0));
    near(S.keysValueAt(long, "fov", 0, 0), 0);
    near(S.keysValueAt(long, "fov", 10, 0), 10);
    // Known numbers (the Python twin checks the same).
    near(S.weightedSegment(0, 10, 0, 0, 9, 10 / 3, 3, 10), 0.4728475012, "weighted", 1e-8);
    near(S.weightedSegment(0, 10, 1.5, -0.5, 1, 8, 6.5, 10), 10.7455994347, "weighted 2", 1e-8);
    // Time never runs back: every length is held to the segment.
    let last = -Infinity;
    for (let f = 0; f <= 10; f += 0.25) {
        const v = S.weightedSegment(0, 10, 0, 0, 50, 50, f, 10);
        assert.ok(v >= last - 1e-9);
        last = v;
    }
});

test("setting, reading, freeing and resetting a key's handle lengths", () => {
    const item = { id: "a", kind: "group", position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
        tracks: { position: [{ f: 0, v: [0, 0, 0], ease: "smooth" }, { f: 10, v: [1, 2, 3], ease: "smooth" }, { f: 30, v: [0, 0, 0], ease: "smooth" }] } };
    near(S.tangentLengthAt(item, "position", 10, 1, "in"), 10 / 3);
    near(S.tangentLengthAt(item, "position", 10, 1, "out"), 20 / 3);
    assert.equal(S.tangentLengthAt(item, "position", 0, 0, "in"), 0, "nothing comes into the first key");
    assert.equal(S.tangentsFree(item, "position", 10), false);
    S.setTangentsFree(item, "position", 10, true);
    assert.equal(S.tangentsFree(item, "position", 10), true);
    S.setTangentLength(item, "position", 10, 1, 12, "out");
    S.setTangentLength(item, "position", 10, 1, 99, "in");     // held to the segment
    const k = item.tracks.position[1];
    assert.deepEqual(k.wo, [null, 12, null]);
    assert.deepEqual(k.wi, [null, 10, null]);
    assert.ok(S.hasTangentLength(item, "position", 10, 1, "out"));
    assert.ok(!S.hasTangentLength(item, "position", 10, 0, "out"));
    // Only Y's curve changes.
    const plain = S.keysValueAt([item.tracks.position[1], item.tracks.position[2]].map((x) => ({ f: x.f, v: x.v, ease: x.ease })), "position", 15, [0, 0, 0]);
    const now = S.valueAt(item, "position", 15);
    near(now[0], plain[0]); near(now[2], plain[2]);
    assert.ok(Math.abs(now[1] - plain[1]) > 1e-3);
    // Saved and read again: lengths and the unlock stay.
    const read = (sc) => S.parseScene(JSON.parse(JSON.stringify(sc))).items.find((x) => x.id === "a");
    const back = read({ items: [item] }).tracks.position[1];
    assert.deepEqual(back.wo, [null, 12, null]);
    assert.equal(back.free, true);
    near(S.valueAt(read({ items: [item] }), "position", 15)[1], now[1]);
    // Locking keeps the lengths; a reset drops them.
    S.setTangentsFree(item, "position", 10, false);
    assert.equal(k.free, undefined);
    assert.deepEqual(k.wo, [null, 12, null]);
    S.clearTangents(item, "position", 10);
    assert.equal(k.wo, undefined);
    assert.equal(k.wi, undefined);
});

test("one curve's key taken out leaves the other curves' lengths", () => {
    const keys = [{ f: 0, v: [0, 0, 0], ease: "smooth", wo: [5, 6, 7] }, { f: 10, v: [1, 1, 1], ease: "smooth" }];
    const out = S.dropKeyAxes(keys, 0, [0], "position");
    assert.deepEqual(out[0].wo, [null, 6, 7]);
    assert.deepEqual(S.axisKeys(out, 2)[0].wo, [7, 7, 7]);
});

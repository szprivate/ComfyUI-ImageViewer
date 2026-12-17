// Bake animation (imageViewer_bakeAnim.js; Sebastian 2026-12-17: "add the option to bake animation").
import { test } from "node:test";
import assert from "node:assert/strict";
import * as S from "../js/imageViewer_scene3d.js";
import "../js/imageViewer_animLayers.js";
import * as B from "../js/imageViewer_bakeAnim.js";

const near = (a, b, e = 1e-6) => [].concat(a).forEach((x, i) => assert.ok(Math.abs(x - [].concat(b)[i]) < e, `${a} vs ${b}`));

const scene = () => {
    const it = S.makeModelItem({ filename: "a.glb" }, "a");
    it.id = "a";
    S.setKeyframe(it, "position", 0, [0, 0, 0], "auto");
    S.setKeyframe(it, "position", 10, [4, 2, 0], "auto");
    S.setKeyframe(it, "position", 20, [1, 5, 3], "smooth");
    return S.bindScene({ items: [it] });
};

test("frames: every step and always the last", () => {
    assert.deepEqual(B.bakeFrames(0, 10, 4), [0, 4, 8, 10]);
    assert.deepEqual(B.bakeFrames(3, 3), [3]);
});

test("a bake keys every frame and plays as before", () => {
    const sc = scene(), it = sc.items[0];
    const before = []; for (let f = 0; f <= 20; f++) before.push(S.valueIn(sc, it, "position", f));
    const res = B.bakeAnimation(sc, ["a"], { from: 0, to: 20 });
    assert.equal(res.keys, 21);
    assert.equal(it.tracks.position.length, 21);
    assert.ok(it.tracks.position.every((k) => k.ease === "linear"));
    for (let f = 0; f <= 20; f++) near(S.valueIn(sc, it, "position", f), before[f]);
});

test("simplify keeps fewer keys within the tolerance; step bakes every nth frame", () => {
    const sc = scene(), it = sc.items[0];
    const before = []; for (let f = 0; f <= 20; f++) before.push(S.valueIn(sc, it, "position", f));
    B.bakeAnimation(sc, ["a"], { from: 0, to: 20, simplify: 0.02 });
    assert.ok(it.tracks.position.length < 21);
    for (let f = 0; f <= 20; f++) near(S.valueIn(sc, it, "position", f), before[f], 0.2);
    const sc2 = scene();
    B.bakeAnimation(sc2, ["a"], { from: 0, to: 20, step: 5 });
    assert.deepEqual(sc2.items[0].tracks.position.map((k) => k.f), [0, 5, 10, 15, 20]);
});

test("an animation layer is folded into the base and taken off the baked channel", () => {
    const sc = scene(), it = sc.items[0];
    sc.animLayers = [{ id: "L1", name: "Layer", mode: "additive", weight: 1 }];
    it.layerTracks = { L1: { position: [{ f: 0, v: [0, 1, 0], ease: "linear" }, { f: 20, v: [0, 3, 0], ease: "linear" }] } };
    S.bindScene(sc);
    const before = []; for (let f = 0; f <= 20; f++) before.push(S.valueIn(sc, it, "position", f));
    B.bakeAnimation(sc, ["a"], { from: 0, to: 20 });
    assert.equal(it.layerTracks.L1.position, undefined);
    for (let f = 0; f <= 20; f++) near(S.valueIn(sc, it, "position", f), before[f]);
});

test("only the channels asked for", () => {
    const sc = scene(), it = sc.items[0];
    S.setKeyframe(it, "rotation", 0, [0, 0, 0], "linear");
    S.setKeyframe(it, "rotation", 20, [0, 90, 0], "linear");
    B.bakeAnimation(sc, ["a"], { from: 0, to: 20, props: { a: ["rotation"] } });
    assert.equal(it.tracks.position.length, 3);
    assert.equal(it.tracks.rotation.length, 21);
});

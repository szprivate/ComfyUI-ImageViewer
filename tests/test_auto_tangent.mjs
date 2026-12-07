// The "auto" tangent: a key's slope from the keys on either side (imageViewer_autoTangent.js), read by
// the 3D space's curves, the Comp's (Motion's interpolation), the Parameter Curves and the Roto timing.
// Python twins: tests/test_auto_tangent.py (the same numbers).
import { test } from "node:test";
import assert from "node:assert/strict";
import { autoKeySlope } from "../js/imageViewer_autoTangent.js";
import * as S from "../js/imageViewer_scene3d.js";
import { valueAt as mgValueAt, tangentAt as mgTangentAt } from "../js/imageViewer_mgScene.js";
import * as P from "../js/imageViewer_paramAnimData.js";

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg || ""} ${a} != ${b}`);
const keys = (vs, ease = "auto", step = 10) => vs.map((v, i) => ({ f: i * step, v, ease }));

test("the slope runs through the key from its neighbours, flat at the ends and on a peak", () => {
    const k = keys([0, 10, 30]);
    near(autoKeySlope(k, 1, (x) => x.v), 1.5);
    near(autoKeySlope(k, 0, (x) => x.v), 0);
    near(autoKeySlope(k, 2, (x) => x.v), 0);
    near(autoKeySlope(keys([0, 10, 0]), 1, (x) => x.v), 0, "a peak is flat");
    // Held to three times the gentler side, so it never overshoots the next key.
    near(autoKeySlope(keys([0, 0.1, 100]), 1, (x) => x.v), 0.03);
    // A stepped segment beside it makes it flat.
    near(autoKeySlope([{ f: 0, v: 0, ease: "hold" }, { f: 10, v: 10, ease: "auto" }, { f: 20, v: 30 }], 1, (x) => x.v), 0);
});

test("the 3D space draws an auto key smoothly and follows a neighbour that moves", () => {
    const item = { id: "a", tracks: { fov: keys([0, 10, 30]) } };
    near(S.keysValueAt(item.tracks.fov, "fov", 15, 0), 21.875);
    near(S.tangentAt(item, "fov", 10, 0, "in"), 1.5);
    near(S.tangentAt(item, "fov", 10, 0, "out"), 1.5);
    item.tracks.fov[2].v = 20;                                   // the next key moved: so does the slope
    near(S.tangentAt(item, "fov", 10, 0, "out"), 1);
    // Smooth keys stay as they were (flat at both ends).
    near(S.keysValueAt(keys([0, 10, 30], "smooth"), "fov", 15, 0), 20);
    // A hand-set handle still wins; dropping it gives the key back to auto.
    const it2 = { id: "b", tracks: { fov: keys([0, 10, 30]) } };
    S.setTangent(it2, "fov", 10, 0, 4);
    near(S.tangentAt(it2, "fov", 10, 0, "out"), 4);
    S.clearTangents(it2, "fov", 10);
    near(S.tangentAt(it2, "fov", 10, 0, "out"), 1.5);
});

test("rotations take the short way round, and a scene keeps the word", () => {
    const rot = [{ f: 0, v: [0, 350, 0], ease: "auto" }, { f: 10, v: [0, 10, 0], ease: "auto" }, { f: 20, v: [0, 30, 0], ease: "auto" }];
    near(S.tangentAt({ tracks: { rotation: rot } }, "rotation", 10, 1, "out"), 2);
    const scene = S.parseScene({ items: [{ id: "c", kind: "group", tracks: { position: [{ f: 0, v: [0, 0, 0], ease: "auto" }] } }] });
    assert.equal(scene.items[0].tracks.position[0].ease, "auto");
});

test("the Comp's keys (Motion's interpolation) agree", () => {
    const layer = { tracks: { opacity: keys([0, 10, 30]) } };
    near(mgValueAt(layer, "opacity", 15), 21.875);
    near(mgTangentAt(layer, "opacity", 10, 0, "out"), 1.5);
});

test("Parameter Curves bake an auto key's slopes for the renderer and redo them when a key moves", () => {
    const k = keys([0, 10, 30]);
    P.bakeAuto(k);
    assert.equal(k[1].baked, true);
    near(k[1].to, 1.5);
    near(P.valueAt(k, 15, 0), 21.875);
    k[2].v = 20;
    P.bakeAuto(k);
    near(k[1].to, 1);
    // Dragged by hand: kept as it is from then on.
    P.setTangent(k, 10, 3, "out", false);
    P.bakeAuto(k);
    near(k[1].to, 3);
    assert.equal(k[1].baked, undefined);
    P.clearTangents(k, 10);
    P.bakeAuto(k);
    near(k[1].to, 1);
});

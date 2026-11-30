// Duplicating and grouping in the 3D space, as data (imageViewer_sceneDuplicate.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as S from "../js/imageViewer_scene3d.js";
import * as D from "../js/imageViewer_sceneDuplicate.js";

function rigged() {
    const model = { ...S.makeModelItem({ filename: "hero.glb" }, "Hero"), id: "mHero" };
    const rig = { ...S.makeGroupItem("Hero rig"), id: "gRig", parent: "mHero", rig: { model: "mHero", humanoid: true, roles: {} } };
    const root = { ...S.makeGroupItem("root_ctrl"), id: "kRoot", kind: "control", parent: "gRig", control: { model: "mHero", type: "root" } };
    const hand = {
        ...S.makeGroupItem("hand_ctrl"), id: "kHand", kind: "control", parent: "kRoot", control: { model: "mHero", type: "fk" },
        constraints: [{ id: "q1", type: "parent", on: true, weight: 1, targets: [{ id: "kRoot", w: 1 }, { id: "gLoc", w: 1 }] }],
        tracks: { "cw:q1:kRoot": [{ f: 0, v: 1 }], "cw:q1:gLoc": [{ f: 0, v: 1 }] },
    };
    const loc = { ...S.makeGroupItem("Locator"), id: "gLoc" };
    const box = { ...S.makeGroupItem("Box"), id: "gBox", position: [1, 2, 3] };
    return S.makeScene({ items: [model, rig, root, hand, loc, box],
                         displayLayers: [{ id: "L1", name: "chars", visible: true, mode: "normal", color: "#fff", members: ["mHero"] }] });
}

test("a copy keeps its place and parent, gets a new id and name, and lands after its original", () => {
    const scene = rigged();
    const done = D.duplicateBranches(scene, ["gBox"]);
    assert.equal(done.tops.length, 1);
    const copy = S.itemById(scene, done.tops[0]);
    assert.notEqual(copy.id, "gBox");
    assert.equal(copy.name, "Box 2");
    assert.deepEqual(copy.position, [1, 2, 3]);
    assert.equal(copy.parent, null);
    assert.equal(scene.items.indexOf(copy), scene.items.findIndex((i) => i.id === "gBox") + 1);
});

test("a control copies its whole character, with the rig pointing at the copy", () => {
    const scene = rigged();
    const done = D.duplicateBranches(scene, ["kHand"]);
    assert.deepEqual(done.from, ["mHero"]);
    const m = done.map;
    const model = S.itemById(scene, m.get("mHero"));
    const rig = S.itemById(scene, m.get("gRig"));
    const hand = S.itemById(scene, m.get("kHand"));
    assert.equal(model.kind, "model");
    assert.equal(rig.parent, model.id);
    assert.equal(rig.rig.model, model.id);
    assert.equal(hand.control.model, model.id);
    assert.equal(hand.parent, m.get("kRoot"));
    // A target inside the branch follows the copy; one outside stays.
    assert.deepEqual(hand.constraints[0].targets.map((t) => t.id), [m.get("kRoot"), "gLoc"]);
    assert.ok(hand.tracks[`cw:q1:${m.get("kRoot")}`]);
    assert.ok(hand.tracks["cw:q1:gLoc"]);
    // The original is untouched.
    assert.equal(S.itemById(scene, "kHand").control.model, "mHero");
    // On the same display layer.
    assert.ok(scene.displayLayers[0].members.includes(model.id));
});

test("an item inside another selected one is not copied twice", () => {
    const scene = rigged();
    const before = scene.items.length;
    const done = D.duplicateBranches(scene, ["mHero", "kRoot", "gBox"]);
    assert.equal(done.tops.length, 2);
    assert.equal(scene.items.length, before + 4 + 1);
});

test("selection tops: controls stand for their character, children of selected items drop out", () => {
    const scene = rigged();
    assert.deepEqual(D.selectionTops(scene, ["kHand", "gBox", "kRoot", "nope"]), ["mHero", "gBox"]);
    assert.equal(D.characterOf(scene, "gRig"), "mHero");
    assert.equal(D.characterOf(scene, "gBox"), "gBox");
});

test("renaming ids touches whole strings and colon parts only", () => {
    const map = new Map([["m1", "m9"]]);
    assert.deepEqual(D.renameIds({ a: "m1", b: "m12", "cw:x:m1": ["m1", 3] }, map), { a: "m9", b: "m12", "cw:x:m9": ["m9", 3] });
});

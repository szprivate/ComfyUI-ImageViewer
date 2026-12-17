// node --test tests/test_picker_layout.mjs
// The Character Picker's sheet (imageViewer_pickerLayout.js): the body from the front, the side
// and the top, each hand's fingers and the face on panels of their own, groups and lines.
import test from "node:test";
import assert from "node:assert/strict";
import { pickerLayout } from "../js/imageViewer_pickerLayout.js";
import * as S from "../js/imageViewer_scene3d.js";
import * as R from "../js/imageViewer_rigData.js";
import * as X from "../js/imageViewer_rigExtras.js";

const t = (p) => R.mat4.compose(p, [0, 0, 0, 1], [1, 1, 1]);

/** A T-posed humanoid with two fingers a hand, and optionally a face board. */
function hero({ face = false, fkOnly = false, names = true } = {}) {
    const scene = S.makeScene();
    const model = S.makeModelItem({ path: "/x/hero.glb" }, "Hero");
    scene.items.push(model);
    const B = [];
    const bone = (name, parent, p) => B.push({ name, parent, world: t(p) });
    bone("Hips", null, [0, 1, 0]);
    bone("Spine", "Hips", [0, 1.15, 0]);
    bone("Chest", "Spine", [0, 1.3, 0]);
    bone("Neck", "Chest", [0, 1.5, 0]);
    bone("Head", "Neck", [0, 1.6, 0]);
    bone("Head_End", "Head", [0, 1.8, 0]);
    for (const [S1, x] of [["Left", 1], ["Right", -1]]) {
        bone(`${S1}Shoulder`, "Chest", [0.05 * x, 1.45, 0]);
        bone(`${S1}Arm`, `${S1}Shoulder`, [0.18 * x, 1.45, 0]);
        bone(`${S1}ForeArm`, `${S1}Arm`, [0.45 * x, 1.45, 0]);
        bone(`${S1}Hand`, `${S1}ForeArm`, [0.7 * x, 1.45, 0]);
        bone(`${S1}HandIndex1`, `${S1}Hand`, [0.8 * x, 1.45, 0.03]);
        bone(`${S1}HandIndex2`, `${S1}HandIndex1`, [0.84 * x, 1.45, 0.03]);
        bone(`${S1}HandIndex3`, `${S1}HandIndex2`, [0.87 * x, 1.45, 0.03]);
        bone(`${S1}HandThumb1`, `${S1}Hand`, [0.74 * x, 1.44, 0.06]);
        bone(`${S1}HandThumb2`, `${S1}HandThumb1`, [0.77 * x, 1.44, 0.08]);
        bone(`${S1}UpLeg`, "Hips", [0.1 * x, 0.95, 0]);
        bone(`${S1}Leg`, `${S1}UpLeg`, [0.1 * x, 0.5, 0.01]);
        bone(`${S1}Foot`, `${S1}Leg`, [0.1 * x, 0.08, 0]);
        bone(`${S1}ToeBase`, `${S1}Foot`, [0.1 * x, 0.02, 0.12]);
    }
    // An auto-rigger's skeleton: names that say nothing (bone_0, bone_1 ...).
    if (!names) { const n = new Map(B.map((b, i) => [b.name, `bone_${i}`])); for (const b of B) { b.name = n.get(b.name); b.parent = b.parent && n.get(b.parent); } }
    const rig = R.buildRig(model, { bones: B }, { size: 1.8, ...(fkOnly ? { humanoid: false } : {}) });
    scene.items.push(rig.group, ...rig.items);
    if (face) {
        const head = rig.items.find((c) => c.control.role === "head");
        const out = X.buildFaceRig(scene, model, ["jawOpen", "eyeBlinkLeft", "eyeBlinkRight", "mouthSmileLeft", "mouthSmileRight", "browInnerUp"],
                                   { parentId: head.id, head: [0, 1.65, 0], height: 1.8 });
        scene.items.push(...out.items);
    }
    return { scene, model };
}

test("the fingers have a panel per hand, the left one on your right, the thumb towards the body", () => {
    const { scene, model } = hero();
    const lay = pickerLayout(scene, model.id, "front");
    assert.equal(lay.buttons.length, R.controlsOf(scene, model.id).length, "every control has a button");
    const hands = lay.panels.filter((p) => p.kind === "hand");
    assert.equal(hands.length, 2);
    const L = hands.find((p) => p.side === "L"), Rr = hands.find((p) => p.side === "R");
    assert.ok(L.x > Rr.x, "the left hand's panel is on your right");
    for (const b of lay.buttons.filter((q) => /Index|Thumb/.test(q.name))) {
        const p = b.name.includes("Left") ? L : Rr;
        assert.ok(b.x >= p.x && b.x <= p.x + p.w && b.y >= p.y && b.y <= p.y + p.h, `${b.name} on its hand's panel`);
        assert.equal(b.region, `hand.${b.name.includes("Left") ? "L" : "R"}`);
    }
    // Seen from above: the fingers point out the way the hand does, the thumb towards you (down).
    const li1 = lay.buttons.find((b) => /LeftHandIndex1/.test(b.name)), li3 = lay.buttons.find((b) => /LeftHandIndex3/.test(b.name));
    const lt = lay.buttons.find((b) => /LeftHandThumb1/.test(b.name));
    assert.ok(li3.x > li1.x, "the left hand's finger points to your right");
    assert.ok(lt.y > li1.y, "the left thumb is towards you");
    const ri1 = lay.buttons.find((b) => /RightHandIndex1/.test(b.name)), ri3 = lay.buttons.find((b) => /RightHandIndex3/.test(b.name));
    const rt = lay.buttons.find((b) => /RightHandThumb1/.test(b.name));
    assert.ok(ri3.x < ri1.x, "the right hand's finger points to your left");
    assert.ok(rt.y > ri1.y, "the right thumb is towards you");
    // Both hands' panels lie inside the body's sheet: nothing beside it.
    const handsX = lay.panels.filter((p) => p.kind === "hand");
    const bodyX = lay.buttons.filter((q) => q.region === "body").map((q) => q.x);
    for (const p of handsX) assert.ok(p.x >= Math.min(...bodyX) - 1e-9 && p.x + p.w <= Math.max(...bodyX) + 1e-9, `${p.side} hand panel inside the body`);
    // Nothing of the body lies on a panel.
    for (const b of lay.buttons.filter((q) => q.region === "body")) {
        for (const p of lay.panels) assert.ok(!(b.x > p.x && b.x < p.x + p.w && b.y > p.y && b.y < p.y + p.h), `${b.name} off the ${p.kind} panel`);
    }
    // Groups and labels.
    const g = Object.fromEntries(lay.groups.map((q) => [q.key, q.ids.length]));
    assert.ok(g.all && g.body && g.spine && g["arm.L"] && g["leg.R"] && g["hand.L"] === 5);
    assert.ok(lay.buttons.some((b) => b.type === "cog" && b.label === "COG"));
    assert.ok(lay.buttons.some((b) => b.type === "root" && b.label === "Root"));
    assert.ok(lay.links.length > 10, "lines along the skeleton");
});

test("a face rig gets its panel; every button stays inside; the body is seen from the front only", () => {
    const { scene, model } = hero({ face: true });
    const lay = pickerLayout(scene, model.id, "top");
    assert.deepEqual(lay, pickerLayout(scene, model.id), "another view asked for is the front");
    assert.equal(lay.buttons.length, R.controlsOf(scene, model.id).length);
    const face = lay.panels.find((p) => p.kind === "face");
    assert.ok(face, "a face panel");
    for (const b of lay.buttons) assert.ok(b.x >= 0 && b.x <= 1 && b.y >= 0 && b.y <= 1 && b.r > 0, `${b.name} inside`);
    for (const b of lay.buttons.filter((q) => q.region === "face")) {
        assert.ok(b.x >= face.x && b.x <= face.x + face.w && b.y >= face.y && b.y <= face.y + face.h, `${b.name} on the face panel`);
    }
    for (let i = 0; i < lay.panels.length; i++) for (let j = i + 1; j < lay.panels.length; j++) {
        const a = lay.panels[i], b = lay.panels[j];
        assert.ok(a.x + a.w <= b.x + 1e-9 || b.x + b.w <= a.x + 1e-9 || a.y + a.h <= b.y + 1e-9 || b.y + b.h <= a.y + 1e-9,
                  `${a.kind} ${a.side} and ${b.kind} ${b.side} apart`);
    }
    assert.ok(lay.groups.find((q) => q.key === "face").ids.length >= 3);
});

test("an FK-only rig gets the same sheet: hand panels, labels, lines and groups", () => {
    for (const names of [true, false]) {
        const { scene, model } = hero({ fkOnly: true, names });
        const ctrls = R.controlsOf(scene, model.id);
        assert.ok(!ctrls.some((c) => c.control.type === "ik" || c.control.type === "cog"), "FK only");
        assert.ok(!ctrls.some((c) => c.control.role && c.control.role !== "root"), "no roles of its own");
        const lay = pickerLayout(scene, model.id);
        assert.equal(lay.buttons.length, ctrls.length);
        const hands = lay.panels.filter((p) => p.kind === "hand");
        assert.equal(hands.length, 2, `a panel per hand (${names ? "named" : "unnamed"} bones)`);
        const L = hands.find((p) => p.side === "L"), Rr = hands.find((p) => p.side === "R");
        assert.ok(L.x > Rr.x, "the left hand's panel is on your right");
        assert.equal(lay.buttons.filter((b) => b.region === "hand.L").length, 5);
        assert.ok(lay.buttons.some((b) => b.label === "Head"));
        assert.ok(lay.buttons.some((b) => b.label === "Root"));
        const g = Object.fromEntries(lay.groups.map((q) => [q.key, q.ids.length]));
        assert.ok(g.spine && g["arm.L"] && g["arm.R"] && g["leg.L"] && g["leg.R"] && g["hand.R"] === 5, JSON.stringify(g));
        for (const b of lay.buttons) assert.ok(b.x >= 0 && b.x <= 1 && b.y >= 0 && b.y <= 1, `${b.name} inside`);
        assert.ok(lay.links.length > 10);
    }
});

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
function hero({ face = false } = {}) {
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
    const rig = R.buildRig(model, { bones: B }, { size: 1.8 });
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
    // Fingers point up the panel; the thumb is on the side towards the body.
    const li1 = lay.buttons.find((b) => /LeftHandIndex1/.test(b.name)), li3 = lay.buttons.find((b) => /LeftHandIndex3/.test(b.name));
    const lt = lay.buttons.find((b) => /LeftHandThumb1/.test(b.name));
    assert.ok(li3.y < li1.y, "the finger points up");
    assert.ok(lt.x < li1.x, "the left thumb is towards the middle (your left)");
    const ri1 = lay.buttons.find((b) => /RightHandIndex1/.test(b.name)), rt = lay.buttons.find((b) => /RightHandThumb1/.test(b.name));
    assert.ok(rt.x > ri1.x, "the right thumb is towards the middle (your right)");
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

test("a face rig gets its panel; side and top views keep every button inside", () => {
    const { scene, model } = hero({ face: true });
    for (const view of ["front", "side", "top"]) {
        const lay = pickerLayout(scene, model.id, view);
        assert.equal(lay.buttons.length, R.controlsOf(scene, model.id).length, view);
        const face = lay.panels.find((p) => p.kind === "face");
        assert.ok(face, `${view}: a face panel`);
        for (const b of lay.buttons) {
            assert.ok(b.x >= 0 && b.x <= 1 && b.y >= 0 && b.y <= 1 && b.r > 0, `${view}: ${b.name} inside`);
        }
        for (const b of lay.buttons.filter((q) => q.region === "face")) {
            assert.ok(b.x >= face.x && b.x <= face.x + face.w && b.y >= face.y && b.y <= face.y + face.h, `${view}: ${b.name} on the face panel`);
        }
        // Panels never overlap.
        for (let i = 0; i < lay.panels.length; i++) for (let j = i + 1; j < lay.panels.length; j++) {
            const a = lay.panels[i], b = lay.panels[j];
            assert.ok(a.x + a.w <= b.x + 1e-9 || b.x + b.w <= a.x + 1e-9 || a.y + a.h <= b.y + 1e-9 || b.y + b.h <= a.y + 1e-9,
                      `${view}: ${a.kind} ${a.side} and ${b.kind} ${b.side} apart`);
        }
    }
    const top = pickerLayout(scene, model.id, "top");
    const toe = top.buttons.find((b) => /LeftToeBase/.test(b.name)), foot = top.buttons.find((b) => b.type === "fk" && b.role === "foot.L");
    assert.ok(toe.y > foot.y, "seen from the top, the toes (forward) are lower down");
    assert.ok(top.groups.find((q) => q.key === "face").ids.length >= 3);
});

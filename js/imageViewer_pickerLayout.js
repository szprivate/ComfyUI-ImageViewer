// imageViewer_pickerLayout.js
// Where a character's controls go on its Character Picker (pure: no DOM, no three.js; tests
// tests/test_picker_layout.mjs). Sebastian 2026-12-09: "a more comprehensive picker" - the body
// seen from the front (only: "I don't need a view from the top and side for the body"), each
// hand's fingers on a panel of their own INSIDE the body's sheet, seen from above (the fingers
// pointing out the way the hand does, the thumb towards you), the face controls on a panel, the
// big controls labelled, lines along the skeleton, and group buttons (spine, an arm, a leg, a
// hand, the face, all). Written from what a picker has to show, no other picker's code.
//
// Everything is laid out in sheet units (the body's larger span = 1, y down) and answered as
// shares: x of the sheet's width, y of its height, r / w / h of its WIDTH (so a button stays
// round whatever the panel's shape - the page sizes them in the stage's cqw).
//
// An FK-only rig (Rig > Add FK controls only) carries no roles: they are read here from its
// bones (`matchHumanoid`, names first, else the skeleton's shape), so its sheet gets the same
// hand panels, labels, lines and groups as a full rig's (Sebastian 2026-12-17).

import { matchHumanoid } from "./imageViewer_rigData.js";

const I4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const mul = (a, b) => {
    const o = new Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
    return o;
};
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

export const PICKER_VIEWS = ["front"];

/** A panel's size, in sheet units. */
const HAND = { w: 0.34, h: 0.26 };
const FACE = { w: 0.27, h: 0.3 };
const HEAD_BAR = 0.05;           // a panel's title strip
const GAP = 0.03;

const SPINE_ROLES = new Set(["hips", "spine", "chest", "upperChest", "neck", "head"]);
const ARM_ROLES = /^(shoulder|upperArm|lowerArm|hand)\.(L|R)$/;
const LEG_ROLES = /^(upperLeg|lowerLeg|foot|toes)\.(L|R)$/;

/** Labels drawn on the big buttons, and their size (sheet units). */
const LABELS = {
    root: { label: "Root", w: 0.2, h: 0.045 },
    cog: { label: "COG", w: 0.13, h: 0.045 },
    head: { label: "Head", w: 0.1, h: 0.065 },
};

/**
 * The sheet for `modelId`'s controls, seen from the front (`view` is kept for older callers). Answers
 * { buttons: [{ id, name, type, side, role, x, y, r, w?, h?, label?, color, region }],
 *   limbs: [{ ik, side, role, x, y }], panels: [{ kind, side, group, label, x, y, w, h }],
 *   links: [[x1, y1, x2, y2]], groups: [{ key, label, ids }], aspect }.
 */
export function pickerLayout(scene, modelId, view = "front") {
    const items = (scene && scene.items) || [];
    const ctrls = items.filter((it) => it.kind === "control" && it.control && it.control.model === modelId);
    const empty = { buttons: [], limbs: [], panels: [], links: [], groups: [], aspect: 1 };
    if (!ctrls.length) return empty;
    view = "front";
    const byId = new Map(ctrls.map((c) => [c.id, c]));
    const world = new Map();
    const at = (c, depth = 0) => {
        if (world.has(c.id)) return world.get(c.id);
        const parent = c.parent && byId.get(c.parent);
        const up = parent && depth < 256 ? at(parent, depth + 1) : I4;
        const m = mul(up, Array.isArray(c.rest) && c.rest.length === 16 ? c.rest : I4);
        world.set(c.id, m);
        return m;
    };
    const pos = (c) => { const m = at(c); return [m[12], m[13], m[14]]; };
    const type = (c) => c.control.type;
    const ancestors = (c) => {
        const out = [];
        for (let p = c.parent && byId.get(c.parent), n = 0; p && n < 256; p = p.parent && byId.get(p.parent), n++) out.push(p);
        return out;
    };

    // Roles: a control's own, else read from the FK controls' bones when the rig has none.
    const inferred = rolesFromBones(ctrls, byId, pos);
    const role = (c) => c.control.role || inferred.get(c.id) || null;

    // Which controls go where: fingers (everything under a hand's FK control) on the hands'
    // panels, face controls on the face's, the rest on the body.
    const hands = {};
    for (const c of ctrls) if (type(c) === "fk" && /^hand\.(L|R)$/.test(role(c) || "")) hands[role(c).slice(-1)] = c;
    const fingerOf = new Map();
    for (const c of ctrls) {
        if (type(c) !== "fk") continue;
        for (const a of ancestors(c)) {
            const s = Object.keys(hands).find((k) => hands[k] === a);
            if (s) { fingerOf.set(c.id, s); break; }
        }
    }
    const face = ctrls.filter((c) => type(c) === "face");
    const faceIds = new Set(face.map((c) => c.id));
    const body = ctrls.filter((c) => !fingerOf.has(c.id) && !faceIds.has(c.id));

    // ── The body ────────────────────────────────────────────────────────────
    const project = (p) => view === "side" ? [-p[2], -p[1]] : view === "top" ? [p[0], p[2]] : [p[0], -p[1]];
    const raw = body.map((c) => {
        const p = pos(c);
        const [u, v] = project(p);
        const sh = c.control.shape || {};
        return { c, u, v, size: Number(sh.size) || 0.05, color: typeof sh.color === "string" ? sh.color : "#ffd24d" };
    });
    const buttons = [];
    const links = [];
    let BW = 1, BH = 1, mid = 0.5;
    const bodyAt = new Map();
    if (raw.length) {
        const us = raw.map((b) => b.u), vs = raw.map((b) => b.v);
        let minU = Math.min(...us), maxU = Math.max(...us), minV = Math.min(...vs), maxV = Math.max(...vs);
        const span = Math.max(1e-6, maxU - minU, maxV - minV);
        const pad = span * 0.08;
        minU -= pad; maxU += pad; minV -= pad; maxV += pad;
        const s = 1 / Math.max(maxU - minU, maxV - minV);
        BW = (maxU - minU) * s; BH = (maxV - minV) * s;
        const radius = (b) => {
            const t = type(b.c);
            return t === "root" ? 0.06 : t === "cog" ? 0.05 : t === "ik" ? 0.035 : t === "pole" ? 0.022
                : Math.min(0.03, Math.max(0.014, (b.size / span) * 0.35));
        };
        for (const b of raw) {
            const c = b.c;
            const U = (b.u - minU) * s, V = (b.v - minV) * s;
            const btn = { id: c.id, name: c.name, type: type(c), side: c.control.side || "C", role: role(c),
                          color: b.color, U, V, rU: radius(b), region: "body" };
            const lab = btn.type === "root" ? LABELS.root : btn.type === "cog" ? LABELS.cog
                : btn.type === "fk" && role(c) === "head" ? LABELS.head : null;
            if (lab) Object.assign(btn, { label: lab.label, wU: lab.w, hU: lab.h });
            bodyAt.set(c.id, [U, V]);
            buttons.push(btn);
        }
        // The root lies under the feet rather than over the COG (seen from the top, where it is).
        if (view !== "top") for (const b of buttons) if (b.type === "root") b.V = Math.max(b.V, BH - 0.035);
        const cog = buttons.find((b) => b.type === "cog");
        mid = cog ? cog.U : BW / 2;
        // The COG's label lies just under the pelvis, which sits on the same spot.
        const hips = buttons.find((b) => b.type === "fk" && b.role === "hips");
        if (cog && hips && view !== "top" && Math.hypot(cog.U - hips.U, cog.V - hips.V) < 0.04) {
            cog.V = hips.V + hips.rU + cog.hU / 2 + 0.01;
            bodyAt.set(cog.id, [cog.U, cog.V]);
        }
        // Lines along the skeleton: every FK control (and the COG) to the nearest one above it.
        for (const b of buttons) {
            if (b.type !== "fk") continue;
            const up = ancestors(byId.get(b.id)).find((a) => bodyAt.has(a.id) && (type(a) === "fk" || type(a) === "cog"));
            if (up) links.push([...bodyAt.get(up.id), b.U, b.V]);
        }
    }
    // An IK control sits where its hand or foot is, on top of that FK button: seen from the
    // front it moves out to the side, beside it. Each limb gets an IK / FK switch beside its IK
    // button, towards the middle (under a hand, over a foot).
    const limbs = [];
    for (const b of buttons) {
        if (b.type !== "ik") continue;
        if (view === "front") b.U = Math.min(BW, Math.max(0, b.U + (b.U >= mid ? 1 : -1) * b.rU * 2.6));
        limbs.push({ ik: b.id, side: b.side, role: b.role, U: b.U,
                     V: b.V + (b.V < BH / 2 ? 1 : -1) * Math.max(b.rU * 2.2, 0.06) });
    }

    // ── The panels: inside the body's own room where it is empty, else beside it ──
    const boxes = [];
    const free = (x0, y0, w, h) => {
        if (x0 < 0 || y0 < 0 || x0 + w > BW || y0 + h > BH) return false;
        const m = 0.012;
        for (const b of buttons) {
            const rw = (b.wU || 2 * b.rU) / 2 + m, rh = (b.hU || 2 * b.rU) / 2 + m;
            if (b.U + rw > x0 && b.U - rw < x0 + w && b.V + rh > y0 && b.V - rh < y0 + h) return false;
        }
        for (const l of limbs) if (l.U + 0.03 > x0 && l.U - 0.03 < x0 + w && l.V + 0.02 > y0 && l.V - 0.02 < y0 + h) return false;
        for (const o of boxes) if (o.x < x0 + w && o.x + o.w > x0 && o.y < y0 + h && o.y + o.h > y0) return false;
        return true;
    };
    const fingers = { L: ctrls.filter((c) => fingerOf.get(c.id) === "L"), R: ctrls.filter((c) => fingerOf.get(c.id) === "R") };
    if (face.length) {
        const [x0, y0] = [mid + 0.1, 0.02];
        if (free(x0, y0, FACE.w, FACE.h)) boxes.push({ kind: "face", side: "C", x: x0, y: y0, w: FACE.w, h: FACE.h });
        else boxes.push({ kind: "face", side: "C", x: BW + GAP, y: 0, w: FACE.w, h: FACE.h });
    }
    // A hand's panel always lies inside the body's sheet (Sebastian 2026-12-09): the first empty place
    // on its side, beside the legs first, else the least crowded one, made smaller where the body is narrow.
    const crowd = (x0, y0, w, h) => {
        let n = 0;
        for (const b of buttons) if (Math.abs(b.U - (x0 + w / 2)) < w / 2 + b.rU && Math.abs(b.V - (y0 + h / 2)) < h / 2 + b.rU) n++;
        return n;
    };
    for (const s of ["L", "R"]) {
        if (!fingers[s].length) continue;
        const right = s === "L";                       // the character's left is on your right
        const w = Math.max(0.12, Math.min(HAND.w, BW / 2 - 0.05)), h = Math.min(HAND.h, w * HAND.h / HAND.w, BH * 0.45);
        const spots = [];
        // Under the hand, beside the legs first; then higher up and in towards the body.
        const fys = [0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.55, 0.5, 0.45];
        for (const fy of fys) {
            for (let fx = 1; fx >= -0.0001; fx -= 0.1) {
                const room = BW / 2 - 0.04 - w;
                const x = right ? mid + 0.04 + fx * Math.max(0, room) : mid - 0.04 - w - fx * Math.max(0, room);
                spots.push([Math.max(0, Math.min(BW - w, x)), Math.max(0, Math.min(BH - h, BH * fy - h / 2))]);
            }
        }
        let at = spots.find(([x, y]) => free(x, y, w, h));
        if (!at) {
            const clear = (x, y) => !boxes.some((o) => o.x < x + w && o.x + o.w > x && o.y < y + h && o.y + o.h > y);
            const ok = spots.filter(([x, y]) => clear(x, y));
            at = (ok.length ? ok : spots).reduce((a, b) => (crowd(...b, w, h) < crowd(...a, w, h) ? b : a));
        }
        boxes.push({ kind: "hand", side: s, right, x: at[0], y: at[1], w, h });
    }

    // ── A hand's fingers, seen from above: pointing out the way the hand points, the thumb towards you ──
    for (const box of boxes.filter((b) => b.kind === "hand")) {
        const hand = hands[box.side], list = fingers[box.side];
        const h0 = pos(hand);
        const ps = list.map(pos);
        const mean = ps.reduce((a, p) => [a[0] + p[0] / ps.length, a[1] + p[1] / ps.length, a[2] + p[2] / ps.length], [0, 0, 0]);
        const d = norm(sub(mean, h0));
        let up = sub([0, 1, 0], d.map((x) => x * d[1]));        // the back of the hand: up, made square to it
        if (len(up) < 0.2) up = sub([0, 0, 1], d.map((x) => x * d[2]));
        up = norm(up);
        const sign = box.right ? 1 : -1;                          // fingers out to your right / left
        const fw = [d[1] * up[2] - d[2] * up[1], d[2] * up[0] - d[0] * up[2], d[0] * up[1] - d[1] * up[0]].map((x) => x * sign);
        const local = (p) => { const q = sub(p, h0); return [sign * dot(q, d), dot(q, fw)]; };
        const pts = list.map((c, i) => ({ c, p: local(ps[i]) }));
        const xs = [0, ...pts.map((q) => q.p[0])], ys = [0, ...pts.map((q) => q.p[1])];
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        const iw = box.w * 0.82, ih = (box.h - HEAD_BAR) * 0.84;
        // Fingers lie close side by side: the panel spreads them apart (up to 3 times more across
        // than along), so every button gets room.
        let kx = iw / Math.max(1e-6, x1 - x0), ky = ih / Math.max(1e-6, y1 - y0);
        kx = Math.min(kx, ky * 3); ky = Math.min(ky, kx * 3);
        const ox = box.x + box.w / 2 - ((x0 + x1) / 2) * kx;
        const oy = box.y + HEAD_BAR + (box.h - HEAD_BAR) / 2 - ((y0 + y1) / 2) * ky;
        let near = Infinity;
        for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
            near = Math.min(near, Math.hypot((pts[i].p[0] - pts[j].p[0]) * kx, (pts[i].p[1] - pts[j].p[1]) * ky));
        }
        const rU = Math.min(0.02, Math.max(0.007, (Number.isFinite(near) ? near : 0.04) * 0.45));
        const placed = new Map();
        for (const { c, p } of pts) {
            const U = ox + p[0] * kx, V = oy + p[1] * ky;
            placed.set(c.id, [U, V]);
            buttons.push({ id: c.id, name: c.name, type: type(c), side: box.side, role: role(c),
                           color: (c.control.shape && c.control.shape.color) || "#ffd24d", U, V, rU, region: `hand.${box.side}` });
        }
        const wrist = [ox, oy];
        for (const c of list) {
            const up = ancestors(c).find((a) => placed.has(a.id));
            links.push([...(up ? placed.get(up.id) : wrist), ...placed.get(c.id)]);
        }
        box.group = `hand.${box.side}`;
        box.label = box.side === "L" ? "Left hand" : "Right hand";
    }

    // ── The face: its controls as seen from the front, the board in a corner ──
    for (const box of boxes.filter((b) => b.kind === "face")) {
        const board = face.find((c) => c.control.face === "board");
        const sticks = face.filter((c) => c !== board);
        const pts = sticks.map((c) => { const p = pos(c); return { c, p: [p[0], -p[1]] }; });
        const xs = pts.map((q) => q.p[0]), ys = pts.map((q) => q.p[1]);
        const cx = pts.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0;
        const cy = pts.length ? (Math.min(...ys) + Math.max(...ys)) / 2 : 0;
        const iw = box.w * 0.78, ih = (box.h - HEAD_BAR) * 0.8;
        const wx = pts.length ? Math.max(...xs) - Math.min(...xs) : 0, wy = pts.length ? Math.max(...ys) - Math.min(...ys) : 0;
        const k = pts.length > 1 ? Math.min(iw / Math.max(1e-6, wx), ih / Math.max(1e-6, wy)) : 0;
        for (const { c, p } of pts) {
            buttons.push({ id: c.id, name: c.name, type: "face", side: c.control.side || "C", role: c.control.face || null,
                           color: (c.control.shape && c.control.shape.color) || "#ffd24d",
                           U: box.x + box.w / 2 + (p[0] - cx) * k,
                           V: box.y + HEAD_BAR + (box.h - HEAD_BAR) / 2 + (p[1] - cy) * k,
                           rU: 0.013, region: "face" });
        }
        if (board) {
            buttons.push({ id: board.id, name: board.name, type: "board", side: "C", role: "board", color: "#8a8a8a",
                           U: box.x + box.w - 0.03, V: box.y + box.h - 0.025, rU: 0.011, label: "Board", wU: 0.05, hU: 0.03, region: "face" });
        }
        box.group = "face";
        box.label = "Face";
    }

    // ── Groups ──
    const ids = (pred) => ctrls.filter(pred).map((c) => c.id);
    const groups = [];
    const add = (key, label, list) => { if (list.length) groups.push({ key, label, ids: list }); };
    add("all", "All", ctrls.map((c) => c.id));
    add("body", "Body", body.map((c) => c.id));
    add("spine", "Spine", ids((c) => type(c) === "cog" || (type(c) === "fk" && SPINE_ROLES.has(role(c)))));
    for (const s of ["R", "L"]) {
        const word = s === "L" ? "L" : "R";
        add(`arm.${s}`, `${word} arm`, ids((c) => !fingerOf.has(c.id) && ((type(c) === "fk" && ARM_ROLES.test(role(c) || "") && role(c).endsWith(s))
            || ((type(c) === "ik" || type(c) === "pole") && role(c) === `arm.${s}`))));
        add(`leg.${s}`, `${word} leg`, ids((c) => (type(c) === "fk" && LEG_ROLES.test(role(c) || "") && role(c).endsWith(s))
            || ((type(c) === "ik" || type(c) === "pole") && role(c) === `leg.${s}`)));
        add(`hand.${s}`, `${word} hand`, fingers[s].map((c) => c.id));
    }
    add("face", "Face", face.filter((c) => c.control.face !== "board").map((c) => c.id));

    // ── Into shares of the sheet ──
    let sx0 = 0, sy0 = 0, sx1 = BW, sy1 = BH;
    for (const b of boxes) { sx0 = Math.min(sx0, b.x); sy0 = Math.min(sy0, b.y); sx1 = Math.max(sx1, b.x + b.w); sy1 = Math.max(sy1, b.y + b.h); }
    const W = Math.max(1e-6, sx1 - sx0), H = Math.max(1e-6, sy1 - sy0);
    const X = (u) => (u - sx0) / W, Y = (v) => (v - sy0) / H;
    return {
        buttons: buttons.map((b) => {
            const o = { id: b.id, name: b.name, type: b.type, side: b.side, role: b.role, color: b.color, region: b.region,
                        x: X(b.U), y: Y(b.V), r: b.rU / W };
            if (b.label) Object.assign(o, { label: b.label, w: b.wU / W, h: b.hU / W });
            return o;
        }),
        limbs: limbs.map((l) => ({ ik: l.ik, side: l.side, role: l.role, x: X(l.U), y: Y(l.V) })),
        panels: boxes.map((b) => ({ kind: b.kind, side: b.side, group: b.group, label: b.label,
                                     x: X(b.x), y: Y(b.y), w: b.w / W, h: b.h / H })),
        links: links.map(([a, b2, c, d]) => [X(a), Y(b2), X(c), Y(d)]),
        groups,
        aspect: W / H,
    };
}

/**
 * Humanoid roles for the FK controls of a rig made without them (FK only): control id -> role.
 * Empty when any control already has a humanoid role, or nothing matches.
 */
function rolesFromBones(ctrls, byId, pos) {
    const fk = ctrls.filter((c) => c.control.type === "fk");
    if (!fk.length || fk.some((c) => c.control.role && c.control.role !== "root")) return new Map();
    const nameOf = new Map(fk.map((c) => [c.id, String(c.control.bone || c.name || c.id)]));
    const fkUp = (c) => {
        for (let p = c.parent && byId.get(c.parent), n = 0; p && n < 256; p = p.parent && byId.get(p.parent), n++) {
            if (nameOf.has(p.id)) return nameOf.get(p.id);
        }
        return null;
    };
    const bones = fk.map((c) => ({ name: nameOf.get(c.id), parent: fkUp(c), head: pos(c) }));
    let roles = {};
    try { roles = matchHumanoid(bones).roles || {}; } catch (_) { roles = {}; }
    const byBone = new Map(fk.map((c) => [nameOf.get(c.id), c.id]));
    const out = new Map();
    for (const [r, bone] of Object.entries(roles)) {
        const id = byBone.get(bone);
        if (id && !out.has(id)) out.set(id, r);
    }
    return out;
}

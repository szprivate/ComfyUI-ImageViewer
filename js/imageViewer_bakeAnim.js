// imageViewer_bakeAnim.js
// Bake animation (Sebastian 2026-12-17: "add the option to bake animation"): what an
// item does on screen, frame by frame, written as plain keys on its base curves -
// animation layers, clips, constraints, auto tangents, infinity and the rest all
// read through `evaluateIn` (and the constraint solver), so the keys show exactly
// what played. Pure (no DOM); the panel glue is imageViewer_previzBake.js.
// Clean-room: written from what a bake has to give back, no code of any program.

import * as S from "./imageViewer_scene3d.js";
import * as C from "./imageViewer_constraints.js";
import { isConstrained } from "./imageViewer_constraintData.js";
import { affectedItems } from "./imageViewer_clipSeqData.js";
import { thinKeys } from "./imageViewer_animLayers.js";

/** Channels a bake never writes: a constraint's own weights. */
const SKIP = /^c[we]:/;

/** Every channel of `item` that moves: keyed in its base or on any layer, or driven by a constraint. */
export function animatedProps(item) {
    const out = new Set();
    const add = (tracks) => {
        for (const [p, keys] of Object.entries(tracks || {})) if (!SKIP.test(p) && Array.isArray(keys) && keys.length) out.add(p);
    };
    add(item && item.tracks);
    for (const lt of Object.values((item && item.layerTracks) || {})) add(lt);
    if (item && isConstrained(item)) for (const p of C.bakedProps(item)) out.add(p);
    return [...out];
}

/** The frames a bake keys: from, from + step, ..., always `to` too. */
export function bakeFrames(from, to, step = 1) {
    const f0 = Math.round(Math.min(from, to)), f1 = Math.round(Math.max(from, to));
    const st = Math.max(1, Math.round(step) || 1);
    const out = [];
    for (let f = f0; f <= f1; f += st) out.push(f);
    if (out[out.length - 1] !== f1) out.push(f1);
    return out;
}

const _clone = (v) => (Array.isArray(v) ? v.slice() : v);
const _span = (keys) => {
    let lo = Infinity, hi = -Infinity;
    for (const k of keys) for (const x of Array.isArray(k.v) ? k.v : [k.v]) { if (x < lo) lo = x; if (x > hi) hi = x; }
    return Number.isFinite(lo) ? hi - lo : 0;
};

/**
 * Bake `ids` in place.
 *   from, to   frames (both keyed); step  every nth frame (the last one always)
 *   props      { id: [props] } to bake only those channels (the Curve Editor's); default every one that moves
 *   flatten    take the baked channels off the item's animation layers (else they would count twice)
 *   constraints  take the constraints off when every channel they drive was baked
 *   simplify   0 = a key every step; else drop keys a straight line already gives, within that share of each channel's range
 * The baked channel's keys are replaced whole (keys outside the range go). Returns
 * { items, keys, from, to, clips: [ids still played by the clip sequencer] }.
 */
export function bakeAnimation(scene, ids, { from = 0, to = 0, step = 1, props = null, flatten = true,
    constraints = true, simplify = 0 } = {}) {
    const frames = bakeFrames(from, to, step);
    const items = (ids || []).map((id) => S.itemById(scene, id)).filter(Boolean);
    const plan = [];
    const played = new Set(scene && scene.sequencer ? affectedItems(scene).map((it) => it.id) : []);
    for (const item of items) {
        let list = (props && props[item.id]) || animatedProps(item);
        // An item the clip sequencer moves may have no keys of its own: its transform is what plays.
        if (!(props && props[item.id]) && played.has(item.id)) list = [...list, "position", "rotation", "scale"];
        list = [...new Set(list)].filter((p) => !SKIP.test(p));
        if (list.length) plan.push({ item, props: list });
    }
    if (!plan.length) return { items: [], keys: 0, from: frames[0], to: frames[frames.length - 1], clips: [] };
    // What the constraints give, read before anything is written (one item may follow another).
    const cons = plan.filter(({ item }) => isConstrained(item)).map(({ item }) => item.id);
    const solved = new Map();
    if (cons.length) {
        const all = C.bakeFrames(scene, cons, frames[0], frames[frames.length - 1]);
        for (const [id, rows] of all) solved.set(id, new Map(rows.map((r) => [r.f, r])));
    }
    const writes = [];
    for (const { item, props: list } of plan) {
        const own = cons.includes(item.id) ? C.bakedProps(item) : [];
        const samples = Object.fromEntries(list.map((p) => [p, []]));
        let near = null;
        for (const f of frames) {
            const at = S.evaluateIn(scene, item, f);
            const row = own.length ? solved.get(item.id)?.get(f) : null;
            for (const p of list) {
                let v = row && own.includes(p) ? row[p] : at[p];
                if (v === undefined) v = S.valueAt(item, p, f);
                if (v === undefined || v === null) continue;
                v = _clone(v);
                if (p === "rotation" && Array.isArray(v) && near) v = v.map((x, i) => x + 360 * Math.round((near[i] - x) / 360));
                if (p === "rotation") near = v;
                samples[p].push({ f, v, ease: step > 1 ? "auto" : "linear" });
            }
        }
        writes.push({ item, samples });
    }
    let keys = 0;
    const clipped = new Set(scene && scene.sequencer ? affectedItems(scene).map((it) => it.id) : []);
    const clips = [];
    for (const { item, samples } of writes) {
        if (!item.tracks) item.tracks = {};
        for (const [p, list0] of Object.entries(samples)) {
            if (!list0.length) continue;
            const list = simplify > 0 ? thinKeys(list0, Math.max(1e-6, simplify * _span(list0))) : list0;
            item.tracks[p] = list;
            keys += list.length;
            if (flatten) for (const lt of Object.values(item.layerTracks || {})) delete lt[p];
        }
        if (constraints && isConstrained(item)) {
            const baked = new Set(Object.keys(samples));
            if (C.bakedProps(item).every((p) => baked.has(p))) {
                delete item.constraints;
                for (const p of Object.keys(item.tracks)) if (SKIP.test(p)) delete item.tracks[p];
            }
        }
        if (clipped.has(item.id)) clips.push(item.id);
    }
    return { items: writes.map((w) => w.item), keys, from: frames[0], to: frames[frames.length - 1], clips };
}

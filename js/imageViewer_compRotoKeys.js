// imageViewer_compRotoKeys.js
// A Comp Roto node's shape keys as channels of the Comp's Curve Editor and Dope Sheet (Sebastian 2026-12-08:
// "merge the Roto Curves editor into the normal Curve Editor", "keys for Roto Curves are displayed in the dope
// sheet as well"). Before, a roto shape's timing had a panel of its own (imageViewer_rotoCurves.js).
//
// A shape is a set of points that morphs from key to key, so its channel is its TIMING, as the Roto Curves
// drew it: the k-th key sits at value k, and between two keys the curve climbs from one to the next as the
// shape travels (the ease the roto tool and roto_raster.py use: a cubic Bezier in the segment's 0..1 square,
// out of key lo by its ox / oy, into key hi by its ix / iy; a Hold key stays until the next one).
//
// The editors work on `item.tracks[prop]` lists of {f, v, ease} (imageViewer_scene3d.js), so a Roto node is
// handed to them as a stand-in (`rotoItem`): a Proxy of the node whose `tracks` also answer `roto:<shape id>`
// with those timing keys. Writing such a track (a move, a delete, an ease) goes straight back into the node's
// `roto` data: each key remembers the roto frame it came from (`_rf`), so a key moved carries its points and
// handles along; one written twice (a copy) copies its points. Nothing named `roto:` is ever stored in
// node.tracks. The handles are the shape's own (`rotoHandleAt` / `rotoSetHandle`: across = how much ease,
// up = speed), so the Curve Editor shapes the ease exactly as the old panel did.
import * as RE from "./imageViewer_rotoEase.js";

export const ROTO_PREFIX = "roto:";
export const isRotoProp = (p) => typeof p === "string" && p.startsWith(ROTO_PREFIX);

const tan = (layer, f) => RE.keyTangent(layer, f);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const clone = (x) => JSON.parse(JSON.stringify(x));

/** The node's roto shapes (none for a node without roto data). */
export function rotoLayers(node) {
    const r = node && node.roto;
    return r && Array.isArray(r.layers) ? r.layers : [];
}

const layerKey = (l, i) => String((l && l.id) || `#${i}`);

/** The channel name of a shape. */
export function rotoProp(layer, index) { return ROTO_PREFIX + layerKey(layer, index); }

/** The shape a `roto:` channel names, or null. */
export function rotoLayerOf(node, prop) {
    if (!isRotoProp(prop)) return null;
    const id = prop.slice(ROTO_PREFIX.length);
    const layers = rotoLayers(node);
    for (let i = 0; i < layers.length; i++) if (layerKey(layers[i], i) === id) return layers[i];
    return null;
}

/** The node's shapes as parameters for the editors: [[prop, {label, kind: "roto", key: true}]]. */
export function rotoParams(node) {
    return rotoLayers(node).map((l, i) => [rotoProp(l, i), { label: `${l.name || "Shape " + (i + 1)} (shape)`, kind: "roto", key: true }]);
}

/** A shape's key frames, sorted. */
export function rotoFrames(layer) {
    if (!layer || !layer.keyframes) return [];
    return Object.keys(layer.keyframes).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
}

/** Every frame the node has a shape key on. */
export function rotoKeyFrames(node) {
    const out = new Set();
    for (const l of rotoLayers(node)) for (const f of rotoFrames(l)) out.add(f);
    return [...out].sort((a, b) => a - b);
}

/** The ease a key shows in the editors' words. */
export function rotoEaseName(layer, f) {
    const t = layer && layer.tangents && layer.tangents[String(f)];
    if (!t) return "smooth";
    if (t.hold) return "hold";
    if (t.auto) return "auto";
    const near = (a, b) => Math.abs((+a) - b) < 1e-6;
    if (near(t.ox, 1 / 3) && near(t.oy, 1 / 3) && near(t.ix, 2 / 3) && near(t.iy, 2 / 3)) return "linear";
    return "smooth";
}

/** The shape's timing at frame f: k at its k-th key, the eased way between. */
export function rotoTimingAt(layer, f) {
    const fr = rotoFrames(layer);
    if (!fr.length) return 0;
    if (f <= fr[0]) return 0;
    if (f >= fr[fr.length - 1]) return fr.length - 1;
    let s = 0;
    while (s < fr.length - 2 && fr[s + 1] <= f) s++;
    const lo = fr[s], hi = fr[s + 1];
    return s + RE.segEase(layer, lo, hi, (f - lo) / ((hi - lo) || 1));
}

/** The timing keys of a shape, as the editors keep keys. */
export function rotoTimingKeys(layer) {
    return rotoFrames(layer).map((f, i) => {
        const ease = rotoEaseName(layer, f);
        return { f, v: i, ease, _rf: f, _e: ease };
    });
}

/** What a shape's key frames and handles are (its timing; not its points). */
export function rotoTimingSig(layer) {
    return JSON.stringify([rotoFrames(layer), (layer && layer.tangents) || null]);
}

/** The segment a key's side shapes: {lo, hi, df} or null (nothing before the first key / after the last). */
function segment(layer, f, side) {
    const fr = rotoFrames(layer);
    const i = fr.indexOf(Math.round(f));
    if (i < 0) return null;
    if (side === "out") return i < fr.length - 1 ? { lo: fr[i], hi: fr[i + 1], df: fr[i + 1] - fr[i] } : null;
    return i > 0 ? { lo: fr[i - 1], hi: fr[i], df: fr[i] - fr[i - 1] } : null;
}

/** Where a key's handle is, from the key: {df frames, dv timing}; null where there is no curve. */
export function rotoHandleAt(layer, f, side) {
    const seg = segment(layer, f, side);
    if (!seg) return null;
    const t = tan(layer, Math.round(f));
    return side === "out" ? { df: t.ox * seg.df, dv: t.oy } : { df: (t.ix - 1) * seg.df, dv: t.iy - 1 };
}

/** The slope (timing per frame) a key has on one side. */
export function rotoTangentAt(layer, f, side) {
    const seg = segment(layer, f, side);
    if (!seg) return 0;
    if (tan(layer, seg.lo).hold) return 0;
    const t = tan(layer, Math.round(f));
    return side === "out" ? t.oy / (Math.max(1e-6, t.ox) * seg.df) : (1 - t.iy) / (Math.max(1e-6, 1 - t.ix) * seg.df);
}

function writeTangent(layer, f, patch) {
    layer.tangents = layer.tangents || {};
    const t = tan(layer, f);
    layer.tangents[String(f)] = Object.assign({ ox: t.ox, oy: t.oy, ix: t.ix, iy: t.iy },
                                              t.hold ? { hold: true } : {}, { auto: false }, patch);
}

/** A slope on one side of a key (both sides unless broken); how far the handle reaches stays. */
export function rotoSetTangent(layer, f, side, slope, { broken = false } = {}) {
    f = Math.round(f);
    if (!layer || !layer.keyframes || !(String(f) in layer.keyframes)) return false;
    let done = false;
    for (const s of broken ? [side] : [side, side === "in" ? "out" : "in"]) {
        const seg = segment(layer, f, s);
        if (!seg) continue;
        const t = tan(layer, f);
        if (s === "out") writeTangent(layer, f, { oy: clamp(slope * t.ox * seg.df, 0, 1) });
        else writeTangent(layer, f, { iy: clamp(1 - slope * (1 - t.ix) * seg.df, 0, 1) });
        done = true;
    }
    return done;
}

/**
 * A handle dragged to (df frames, dv timing) from its key: how far across is how much ease, how high is speed,
 * both inside the segment (the old Roto Curves' handles). Not broken: the other side takes the same slope.
 */
export function rotoSetHandle(layer, f, side, df, dv, { broken = false } = {}) {
    f = Math.round(f);
    const seg = segment(layer, f, side);
    if (!seg) return false;
    if (side === "out") writeTangent(layer, f, { ox: clamp(df / seg.df, 0.02, 0.98), oy: clamp(dv, 0, 1) });
    else writeTangent(layer, f, { ix: clamp(1 + df / seg.df, 0.02, 0.98), iy: clamp(1 + dv, 0, 1) });
    if (!broken) {
        const other = side === "out" ? "in" : "out";
        if (segment(layer, f, other)) rotoSetTangent(layer, f, other, rotoTangentAt(layer, f, side), { broken: true });
    }
    return true;
}

/** The key's handles go back to the default ease. */
export function rotoClearTangents(layer, f) {
    if (layer && layer.tangents) delete layer.tangents[String(Math.round(f))];
}

/**
 * Write a shape's timing keys back into its roto data: each key brings the points and handles of the roto key
 * it came from (`_rf`, else the key its value counts to) to its frame; an ease changed in the editors takes
 * the roto tool's preset of that name. No key left: the shape keeps the points of its key nearest `frameNow`.
 * The keys in `list` are updated in place (their `_rf`, `v`, `_e`) and returned sorted, those kept.
 */
export function rotoApplyTiming(layer, list, frameNow = 0) {
    const oldK = layer.keyframes || {}, oldT = layer.tangents || {};
    const oldFrames = rotoFrames(layer);
    const kf = {}, tg = {}, used = new Set(), byFrame = new Map();
    const sorted = (list || []).slice().sort((a, b) => a.f - b.f);
    for (const k of sorted) {
        let src = Number.isFinite(k._rf) && String(k._rf) in oldK ? k._rf : null;
        if (src == null && Number.isFinite(+k.v)) src = oldFrames[clamp(Math.round(+k.v), 0, oldFrames.length - 1)];
        if (src == null || !(String(src) in oldK)) continue;
        const f = Math.max(0, Math.round(k.f));
        kf[f] = used.has(src) ? clone(oldK[String(src)]) : oldK[String(src)];
        used.add(src);
        let t = oldT[String(src)] ? { ...oldT[String(src)] } : null;
        if (k.ease !== k._e) t = Object.assign(t || {}, RE.easePreset(k.ease || "smooth"));
        if (t) tg[f] = t; else delete tg[f];
        k._rf = f; k.f = f; k._e = k.ease;
        byFrame.set(f, k);           // the later of two on one frame wins
    }
    const keep = [...byFrame.values()].sort((a, b) => a.f - b.f);
    keep.forEach((k, i) => { k.v = i; });
    if (keep.length) {
        layer.keyframes = kf;
        if (Object.keys(tg).length) layer.tangents = tg; else delete layer.tangents;
    } else if (oldFrames.length) {
        let near = oldFrames[0];
        for (const f of oldFrames) if (Math.abs(f - frameNow) < Math.abs(near - frameNow)) near = f;
        layer.points = clone(oldK[String(near)]);
        delete layer.keyframes;
        delete layer.tangents;
    }
    return keep;
}

/**
 * The editors' stand-in for a Roto node: the node itself in every way, except that its `tracks` also hold
 * a `roto:<shape>` track per keyed shape. `cache` (a Map) keeps each shape's keys between draws, so the
 * editors' own key objects stay the same while nothing changes; `frameNow()` is the frame on screen.
 */
export function rotoItem(node, cache, frameNow = () => 0) {
    const keyOf = (prop) => `${node.id}\u0001${prop}`;
    const keysFor = (prop) => {
        const layer = rotoLayerOf(node, prop);
        if (!layer || !rotoFrames(layer).length) { cache.delete(keyOf(prop)); return undefined; }
        const sig = rotoTimingSig(layer);
        const c = cache.get(keyOf(prop));
        if (c && c.sig === sig && c.layer === layer) return c.keys;
        const keys = rotoTimingKeys(layer);
        cache.set(keyOf(prop), { sig, layer, keys, node, prop });
        return keys;
    };
    const write = (prop, list) => {
        const layer = rotoLayerOf(node, prop);
        if (!layer) return;
        const keys = rotoApplyTiming(layer, list, frameNow());
        if (keys.length) cache.set(keyOf(prop), { sig: rotoTimingSig(layer), layer, keys, node, prop });
        else cache.delete(keyOf(prop));
    };
    const rotoKeyed = () => rotoLayers(node).map((l, i) => rotoProp(l, i)).filter((p) => keysFor(p));
    const tracks = new Proxy({}, {
        get(t, prop) {
            if (typeof prop !== "string") return undefined;
            if (isRotoProp(prop)) return keysFor(prop);
            return node.tracks ? node.tracks[prop] : undefined;
        },
        set(t, prop, list) {
            if (isRotoProp(prop)) write(prop, list);
            else (node.tracks || (node.tracks = {}))[prop] = list;
            return true;
        },
        deleteProperty(t, prop) {
            if (isRotoProp(prop)) write(prop, []);
            else if (node.tracks) delete node.tracks[prop];
            return true;
        },
        has(t, prop) { return this.get(t, prop) !== undefined; },
        ownKeys() { return [...Object.keys(node.tracks || {}), ...rotoKeyed()]; },
        getOwnPropertyDescriptor(t, prop) {
            const value = this.get(t, prop);
            return value === undefined ? undefined : { value, writable: true, enumerable: true, configurable: true };
        },
    });
    return new Proxy(node, {
        get(t, k) {
            if (k === "tracks") return node.tracks || rotoKeyed().length ? tracks : undefined;
            if (k === "__rotoNode") return node;
            return Reflect.get(node, k);
        },
        set(t, k, v) {
            if (k !== "tracks") { node[k] = v; return true; }
            if (v === tracks) return true;
            const plain = {};
            for (const [p, list] of Object.entries(v || {})) {
                if (isRotoProp(p)) write(p, list); else plain[p] = list;
            }
            node.tracks = plain;
            return true;
        },
        deleteProperty(t, k) {
            if (k === "tracks") { delete node.tracks; return true; }
            return Reflect.deleteProperty(node, k);
        },
    });
}

/** Keys whose ease was changed in place (the Dope Sheet's Ease, the Curve Editor's Tangents): into the roto data. */
export function rotoFlush(cache, frameNow = 0) {
    for (const [k, c] of [...cache.entries()]) {
        if (!c.keys.some((key) => key.ease !== key._e)) continue;
        const keys = rotoApplyTiming(c.layer, c.keys, frameNow);
        if (keys.length) cache.set(k, { ...c, sig: rotoTimingSig(c.layer), keys });
        else cache.delete(k);
    }
}

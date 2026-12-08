// imageViewer_rotoEase.js
// The ease of a roto shape between its keys, pure (no DOM, no ComfyUI): the Roto tool (imageViewer_roto.js),
// the Comp's Curve Editor / Dope Sheet channels (imageViewer_compRotoKeys.js) and the tests share it.
// Moved out of imageViewer_roto.js unchanged (2026-12-08).
//
// Per-keyframe ease is a cubic-bezier timing curve (like CSS cubic-bezier): the segment between key `lo` and
// key `hi` maps time-fraction x in [0,1] to eased t via control points P1 = (lo.out) and P2 = (hi.in).
// Defaults are (1/3,1/3) and (2/3,2/3), a straight line (linear). This exact math is mirrored in
// roto_raster.py's _seg_ease so the preview matches the rendered mask.
import { autoKeySlope } from "./imageViewer_autoTangent.js";

const num = (v, d = 0) => (isFinite(+v) ? +v : d);

function bezierAxis(t, a1, a2) {          // cubic with P0=0, P3=1
    const mt = 1 - t;
    return 3 * mt * mt * t * a1 + 3 * mt * t * t * a2 + t * t * t;
}
function bezierSolveT(x, p1x, p2x) {
    let t = x;
    for (let i = 0; i < 8; i++) {          // Newton-Raphson
        const err = bezierAxis(t, p1x, p2x) - x;
        if (Math.abs(err) < 1e-5) return t;
        const d = 3 * (1 - t) * (1 - t) * p1x + 6 * (1 - t) * t * (p2x - p1x) + 3 * t * t * (1 - p2x);
        if (Math.abs(d) < 1e-6) break;
        t -= err / d;
    }
    let lo = 0, hi = 1; t = x;             // bisection fallback
    for (let i = 0; i < 24; i++) {
        const xt = bezierAxis(t, p1x, p2x);
        if (Math.abs(xt - x) < 1e-5) break;
        if (xt < x) lo = t; else hi = t;
        t = (lo + hi) / 2;
    }
    return t;
}
export function bezierEase(x, p1x, p1y, p2x, p2y) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    return bezierAxis(bezierSolveT(x, p1x, p2x), p1y, p2y);
}

/**
 * A key's handles: { ox,oy (out control point), ix,iy (in control point) } in the segment's normalized
 * [0,1]^2 time/value space, `hold` (the shape stays as it is until the next key). Absent: derived from the
 * legacy scalar `ease` (0 linear .. 1 smooth).
 */
export function keyTangent(layer, frame) {
    const t = layer && layer.tangents && layer.tangents[String(frame)];
    if (t && t.auto && !t.hold) return Object.assign({ hold: false, auto: true }, autoHandles(layer, frame));
    if (t) return { ox: num(t.ox, 1 / 3), oy: num(t.oy, 1 / 3), ix: num(t.ix, 2 / 3), iy: num(t.iy, 2 / 3),
                    hold: !!t.hold, auto: false };
    const e = Math.max(0, Math.min(1, +((layer || {}).ease) || 0));   // migrate old global ease
    return { ox: 1 / 3, oy: (1 - e) / 3, ix: 2 / 3, iy: 2 / 3 + e / 3, hold: false };
}

/**
 * The ease presets of the key bar's menu, as tangents on one key: how the shape leaves the key and how it
 * arrives at it. The same names as previz's keys, so the one menu means the same thing in both.
 */
export function easePreset(name) {
    if (name === "hold") return { hold: true, auto: false };
    if (name === "auto") return { hold: false, auto: true };          // from the keys on either side
    if (name === "linear") return { ox: 1 / 3, oy: 1 / 3, ix: 2 / 3, iy: 2 / 3, hold: false, auto: false };
    return { ox: 1 / 3, oy: 0, ix: 2 / 3, iy: 1, hold: false, auto: false };   // smooth: ease out and in
}

/**
 * An auto key's handles (imageViewer_autoTangent.js): the shapes' progress is k / (K - 1) at the k-th key, so
 * the slope through the key from its neighbours, put into each segment's 0..1 square, is where the handles go -
 * the timing runs on through the key instead of stopping on it.
 */
export function autoHandles(layer, frame) {
    const frames = Object.keys((layer && layer.keyframes) || {}).map(Number).sort((a, b) => a - b);
    const i = frames.indexOf(Number(frame));
    const tans = (layer && layer.tangents) || {};
    const keys = frames.map((f, k) => ({ f, v: k, ease: tans[String(f)] && tans[String(f)].hold ? "hold" : "smooth" }));
    const m = i < 0 ? 0 : autoKeySlope(keys, i, (k) => k.v);
    const h1 = i > 0 ? frames[i] - frames[i - 1] : 0, h2 = i >= 0 && i < frames.length - 1 ? frames[i + 1] - frames[i] : 0;
    return { ox: 1 / 3, oy: (m * h2) / 3, ix: 2 / 3, iy: 1 - (m * h1) / 3 };
}

/** Eased progress for the segment lo -> hi at time fraction x (0..1). */
export function segEase(layer, lo, hi, x) {
    const a = keyTangent(layer, lo), b = keyTangent(layer, hi);
    if (a.hold) return x >= 1 ? 1 : 0;
    return bezierEase(x, a.ox, a.oy, b.ix, b.iy);
}

// imageViewer_curveFit.js
// What "Fit" frames in the Curve Editor and the Dope Sheet (Sebastian 2026-12-17, issue #379):
// the selected keys when there are any, else the keys of the curves on screen - not the
// timeline's whole range. Pure, so node can test it (tests/test_curve_fit.mjs).

/** The least frames a fitted view spans, so a single key still has room round it. */
export const MIN_FIT_FRAMES = 10;
/** Room left on each side of the keys, as a share of what they span. */
export const FIT_PAD = 0.06;

/**
 * The frames to show for keys on these frames: {f0, f1}, or null without any.
 * At least `min` frames across, centred on the keys, with `pad` of room each side.
 */
export function fitFrames(frames, { pad = FIT_PAD, min = MIN_FIT_FRAMES } = {}) {
    let lo = Infinity, hi = -Infinity;
    for (const f of frames || []) {
        const n = Number(f);
        if (!Number.isFinite(n)) continue;
        if (n < lo) lo = n;
        if (n > hi) hi = n;
    }
    if (!Number.isFinite(lo)) return null;
    let span = hi - lo;
    if (span < min) {
        const m = (lo + hi) / 2;
        lo = m - min / 2;
        hi = m + min / 2;
        span = min;
    }
    const room = span * pad;
    return { f0: lo - room, f1: hi + room };
}

/**
 * The values to show for these numbers: {v0, v1} with `pad` of the band as room, or null
 * without any. A flat band gets one unit round it.
 */
export function fitValues(values, { pad = 0.12 } = {}) {
    let lo = Infinity, hi = -Infinity;
    for (const x of values || []) {
        const n = Number(x);
        if (!Number.isFinite(n)) continue;
        if (n < lo) lo = n;
        if (n > hi) hi = n;
    }
    if (!Number.isFinite(lo)) return null;
    if (hi - lo < 1e-6) { lo -= 0.5; hi += 0.5; }
    const room = (hi - lo) * pad;
    return { v0: lo - room, v1: hi + room };
}

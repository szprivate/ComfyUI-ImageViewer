// imageViewer_autoTangent.js
// The "auto" tangent of a key: a slope worked out from the keys on either side,
// so the curve runs smoothly THROUGH the key instead of stopping on it, and
// follows along when a neighbouring key moves (nothing is stored: every reader
// asks again). Pure; no DOM.
//
// The rule (clean-room, the usual monotone cubic idea):
//   * the first and last key are flat (there is only one side to look at);
//   * a key that is a peak or a dip (the curve turns there) is flat, so the
//     curve never shoots past the key's value;
//   * otherwise the slope of the line from the key before to the key after,
//     held to three times the gentler of the two sides, so the curve does not
//     overshoot the next key either;
//   * a stepped ("hold") segment on either side makes it flat.
//
// The Python twins are comp_model._auto_key_slope and usd_io._auto_key_slope;
// the three must agree (tests/test_auto_tangent.mjs, tests/test_auto_tangent.py).

/** The ease word that marks a key whose tangents are auto. */
export const AUTO = "auto";

/**
 * The auto slope (value per frame) of key `i` in a sorted key list.
 * `valueOf(key)` gives the one number looked at (one axis of the value);
 * `diff(a, b)` how far b is from a (b - a; angles take the short way round).
 */
export function autoKeySlope(keys, i, valueOf, diff = (a, b) => b - a) {
    if (!Array.isArray(keys) || i <= 0 || i >= keys.length - 1) return 0;
    const p = keys[i - 1], k = keys[i], n = keys[i + 1];
    if (p.ease === "hold" || k.ease === "hold") return 0;
    const h1 = k.f - p.f, h2 = n.f - k.f;
    if (!(h1 > 0) || !(h2 > 0)) return 0;
    const v = Number(valueOf(k));
    const d1 = Number(diff(Number(valueOf(p)), v)) / h1;
    const d2 = Number(diff(v, Number(valueOf(n)))) / h2;
    if (!Number.isFinite(d1) || !Number.isFinite(d2) || d1 * d2 <= 0) return 0;
    const m = (h1 * d1 + h2 * d2) / (h1 + h2);
    const cap = 3 * Math.min(Math.abs(d1), Math.abs(d2));
    return Math.sign(m) * Math.min(Math.abs(m), cap);
}

/**
 * The slopes a segment a -> b (keys i and i + 1) starts and ends with, where no
 * handle is hand-set: `fallback(ease)` is what the word means for a key that is
 * not auto (flat for smooth, the straight line for linear). A linear segment
 * stays straight even beside an auto key.
 */
export function segmentSlopes(keys, i, valueOf, fallback, diff) {
    const a = keys[i], b = keys[i + 1];
    const plain = fallback(a.ease);
    if (a.ease === "linear") return [plain, plain];
    const m0 = a.ease === AUTO ? autoKeySlope(keys, i, valueOf, diff) : plain;
    const m1 = b.ease === AUTO ? autoKeySlope(keys, i + 1, valueOf, diff) : plain;
    return [m0, m1];
}

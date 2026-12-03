// imageViewer_keyInfinity.js
// What a keyed number does before its first key and after its last ("infinity"), for keys that are not the
// 3D scene's (imageViewer_scene3d.js has its own, tied to its channels and animation layers): a Comp node's
// parameters (Sebastian 2026-12-03: the Comp's Curve Editor works as the 3D space's, Pre / Post infinity too).
// Pure, imports nothing. Its twin is comp_model._beyond (the render), and the two must agree.
//
// `item.infinity = { param: { pre, post } }`; a missing entry is "constant", the end key's value, which is
// what every comp written before this did. The other words are the 3D space's:
//   linear    - goes on along the end key's tangent
//   cycle     - the keys over again, end to end
//   offset    - cycles, each turn starting where the last one ended
//   oscillate - forwards, then backwards, then forwards

export const INFINITY_MODES = ["constant", "linear", "cycle", "offset", "oscillate"];

/** `{ pre, post }` of one property, "constant" where nothing is set. */
export function infinityOf(item, prop) {
    const own = item && item.infinity && typeof item.infinity === "object" ? item.infinity[prop] : null;
    const pick = (m) => (INFINITY_MODES.includes(m) ? m : "constant");
    return { pre: pick(own && own.pre), post: pick(own && own.post) };
}

/** Set one or both sides; back at constant / constant the entry goes (and an empty `infinity` with it). */
export function setInfinity(item, prop, patch = {}) {
    if (!item || !prop) return item;
    const next = { ...infinityOf(item, prop) };
    for (const side of ["pre", "post"]) {
        if (patch[side] !== undefined) next[side] = INFINITY_MODES.includes(patch[side]) ? patch[side] : "constant";
    }
    if (!item.infinity || typeof item.infinity !== "object") item.infinity = {};
    if (next.pre === "constant" && next.post === "constant") delete item.infinity[prop];
    else item.infinity[prop] = next;
    if (!Object.keys(item.infinity).length) delete item.infinity;
    return item;
}

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
/** A number or a flat list of numbers: what linear and offset can add to. */
const flat = (v) => isNum(v) || (Array.isArray(v) && v.length > 0 && v.every(isNum));
const comp = (v, i) => (Array.isArray(v) ? v[i] : v);

/** The slope a key leaves with on one side: its own handle, else what its segment's ease implies. */
function endSlope(keys, i, side, axis) {
    const key = keys[i];
    const own = side === "in" ? key.ti : key.to;
    if (own !== undefined && own !== null) return Number(comp(own, axis)) || 0;
    const other = side === "in" ? keys[i - 1] : keys[i + 1];
    if (!other) return 0;
    const [a, b] = side === "in" ? [other, key] : [key, other];
    const span = b.f - a.f;
    if (a.ease === "linear" && span > 0) return (Number(comp(b.v, axis)) - Number(comp(a.v, axis))) / span;
    return 0;
}

/**
 * The value at `frame` outside the keys, read through `inf` ({pre, post}); null when the keys say it (inside
 * them, constant, fewer than two keys, or a value the mode cannot work on). `inside(f)` is the keys' own value
 * at a frame between the first and the last.
 */
export function keysBeyond(keys, inf, frame, inside) {
    if (!Array.isArray(keys) || keys.length < 2 || !inf) return null;
    const first = keys[0], last = keys[keys.length - 1];
    const before = frame < first.f;
    if (!before && frame <= last.f) return null;
    const mode = before ? inf.pre : inf.post;
    const span = last.f - first.f;
    if (!mode || mode === "constant" || span <= 0) return null;
    if (mode === "linear") {
        const end = before ? first : last;
        if (!flat(end.v)) return null;
        const i = before ? 0 : keys.length - 1, side = before ? "out" : "in";
        const d = frame - end.f;
        return Array.isArray(end.v) ? end.v.map((x, a) => x + endSlope(keys, i, side, a) * d) : end.v + endSlope(keys, i, side, 0) * d;
    }
    const rel = frame - first.f;
    const turns = Math.floor(rel / span);
    let local = rel - turns * span;                      // 0..span
    if (mode === "oscillate" && (((turns % 2) + 2) % 2) === 1) local = span - local;
    const v = inside(first.f + local);
    if (mode !== "offset") return v;
    if (!flat(v) || !flat(first.v) || !flat(last.v)) return v;
    // Each turn starts where the one before it ended.
    return Array.isArray(v) ? v.map((x, a) => x + (comp(last.v, a) - comp(first.v, a)) * turns)
                            : v + (last.v - first.v) * turns;
}

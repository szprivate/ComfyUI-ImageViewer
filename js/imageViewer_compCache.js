// imageViewer_compCache.js
// The Cache node's store (Sebastian 2026-12-03: "4K video in comp gets quite slow - let's add a caching node").
// A Cache node passes its input on; what it passes is kept here per frame, keyed by everything upstream of it
// (compModel `holdKey`), so a frame seen once comes back without its footage being read again or anything
// above the node being worked. Imports nothing: compModel hands `ctx.hold` this store, the editor fills it
// ahead, the panel lends it a disk (`/imageviewer/comp_cache`).
//
// Pictures are kept as half floats by default (`precision` on the node): half the memory of the float
// pictures the preview works in, at most a 1/2048 step off (a preview, never the render - the render reads
// its footage itself). One store for every comp tab of the page, within `budget` bytes (oldest use first).

// ── half floats ──
let F16 = null;
/** float16 bits -> float32, a table built once. */
export function halfTable() {
    if (F16) return F16;
    F16 = new Float32Array(65536);
    for (let h = 0; h < 65536; h++) {
        const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff;
        F16[h] = e === 0 ? s * m * 2 ** -24 : e === 31 ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * 2 ** (e - 15);
    }
    return F16;
}
let BASE = null, SHIFT = null;
function encodeTables() {
    if (BASE) return;
    BASE = new Uint16Array(512); SHIFT = new Uint8Array(512);
    for (let i = 0; i < 256; i++) {
        const e = i - 127;
        let b, s;
        if (e < -24) { b = 0; s = 24; }                              // too small: 0
        else if (e < -14) { b = 0x0400 >> (-e - 14); s = -e - 1; }   // a subnormal half
        else if (e <= 15) { b = (e + 15) << 10; s = 13; }            // a normal half
        else if (e < 128) { b = 0x7c00; s = 24; }                    // too large: infinity
        else { b = 0x7c00; s = 13; }                                 // infinity and NaN stay what they are
        BASE[i] = b; BASE[i | 0x100] = b | 0x8000;
        SHIFT[i] = s; SHIFT[i | 0x100] = s;
    }
}
/** float32 -> float16 bits, rounded to the nearest (ties up), NaN kept as NaN. */
export function toHalf(f32, out = null) {
    encodeTables();
    const n = f32.length, u = new Uint32Array(f32.buffer, f32.byteOffset, n);
    const h = out || new Uint16Array(n);
    for (let i = 0; i < n; i++) {
        const x = u[i], k = x >>> 23, s = SHIFT[k], m = x & 0x7fffff;
        let v = BASE[k] + (m >> s);
        // Round: the first bit shifted away (not for 0 / infinity, whose shift is 24, nor NaN's payload).
        if (s < 24 && (k & 0xff) !== 0xff && (m >> (s - 1)) & 1) v++;
        h[i] = (k & 0xff) === 0xff && m ? (v | 0x200) : v;
    }
    return h;
}
/** float16 bits -> float32. */
export function fromHalf(h, out = null) {
    const T = halfTable(), n = h.length, f = out || new Float32Array(n);
    for (let i = 0; i < n; i++) f[i] = T[h[i]];
    return f;
}

// ── the store ──
const MB = 1024 * 1024;
export const DEFAULT_BUDGET = 2048 * MB;

/**
 * A store of pictures by key. An entry: {base, f, w, h, bb, half, data (Uint16Array | Float32Array), ex: {name: plane}}.
 * `base` names one Cache node's frames as its inputs are now (compModel holdKey), so `frames(base)` is what is
 * kept of it. Listeners (`onChange`) hear of every put and drop, for the timeline's marks.
 */
export function createHoldStore(budget = DEFAULT_BUDGET) {
    const map = new Map();          // key -> entry, in use order (oldest first)
    const bases = new Map();        // base -> Set of frames
    const listeners = new Set();
    let bytes = 0;
    const tell = () => { for (const fn of listeners) { try { fn(); } catch (_) { /* a listener's own trouble */ } } };
    const index = (base) => { let s = bases.get(base); if (!s) bases.set(base, (s = new Set())); return s; };
    function drop(key) {
        const e = map.get(key);
        if (!e) return;
        map.delete(key); bytes -= e.bytes;
        const s = bases.get(e.base);
        if (s) { s.delete(e.f); if (!s.size) bases.delete(e.base); }
    }
    function trim() {
        while (bytes > budget && map.size > 1) drop(map.keys().next().value);
    }
    const store = {
        has: (key) => map.has(key),
        /** The picture kept under key ({img, ex}, float32 again), or null. */
        get(key) {
            const e = map.get(key);
            if (!e) return null;
            map.delete(key); map.set(key, e);
            const img = { w: e.w, h: e.h, data: e.half ? fromHalf(e.data) : e.data.slice() };
            if (e.bb) img.bb = e.bb.slice();
            const ex = {};
            for (const [k, v] of Object.entries(e.ex)) ex[k] = e.half ? fromHalf(v) : v.slice();
            return { img, ex };
        },
        /** The entry itself (for the disk): its numbers as kept. */
        raw: (key) => map.get(key) || null,
        /** Keep {img, ex} of frame f of `base` under key; `half`: as half floats. */
        put(key, base, f, { img, ex }, half = true) {
            if (!img || !img.data || img.data.length !== img.w * img.h * 4) return false;
            drop(key);
            const enc = (a) => (half ? toHalf(a) : Float32Array.from(a));
            const e = { base, f, w: img.w, h: img.h, bb: img.bb ? img.bb.slice() : null, half: !!half, data: enc(img.data), ex: {} };
            for (const [k, v] of Object.entries(ex || {})) if (v && v.length === img.w * img.h) e.ex[k] = enc(v);
            store.adopt(key, e);
            return true;
        },
        /** Keep an entry as it is (one read back from the disk). */
        adopt(key, e) {
            drop(key);
            e.bytes = e.data.byteLength + Object.values(e.ex).reduce((a, v) => a + v.byteLength, 0);
            map.set(key, e); bytes += e.bytes;
            index(e.base).add(e.f);
            trim();
            tell();
        },
        /** The frames kept of `base`. */
        frames: (base) => new Set(bases.get(base) || []),
        /** The bytes kept of `base` (or of everything). */
        bytesOf(base) {
            if (!base) return bytes;
            let b = 0;
            for (const e of map.values()) if (e.base === base) b += e.bytes;
            return b;
        },
        /** Drop what is kept of `base` (or everything). */
        clear(base) {
            if (!base) { map.clear(); bases.clear(); bytes = 0; tell(); return; }
            for (const [k, e] of [...map]) if (e.base === base) drop(k);
            tell();
        },
        get budget() { return budget; },
        setBudget(b) { budget = Math.max(64 * MB, Number(b) || DEFAULT_BUDGET); trim(); tell(); },
        get bytes() { return bytes; },
        get size() { return map.size; },
        onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    };
    return store;
}

/** The page's one store (every comp tab), its budget from Settings › Comp. */
export const holdStore = createHoldStore();
export function setHoldBudgetMB(mb) { holdStore.setBudget(Math.round(Number(mb) || 2048) * MB); }

// ── the disk's file of a frame: a small JSON head, then the numbers ──
/** One entry as bytes: [u32 head length][head JSON][rgba][each extra plane], head = {w, h, bb, half, ex: [names]}. */
export function packEntry(e) {
    const names = Object.keys(e.ex);
    const head = new TextEncoder().encode(JSON.stringify({ w: e.w, h: e.h, bb: e.bb, half: e.half, ex: names }));
    const pad = (4 - ((4 + head.length) % 4)) % 4;   // the numbers start on a 4-byte boundary
    const parts = [e.data, ...names.map((k) => e.ex[k])];
    const total = 4 + head.length + pad + parts.reduce((a, p) => a + p.byteLength, 0);
    const out = new Uint8Array(total);
    new DataView(out.buffer).setUint32(0, head.length + pad, true);
    out.set(head, 4);
    for (let i = 0; i < pad; i++) out[4 + head.length + i] = 32;
    let at = 4 + head.length + pad;
    for (const p of parts) { out.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), at); at += p.byteLength; }
    return out;
}
/** packEntry's bytes back into an entry (base and f given), or null when they do not add up. */
export function unpackEntry(buf, base, f) {
    try {
        const u8 = new Uint8Array(buf);
        const hl = new DataView(u8.buffer, u8.byteOffset).getUint32(0, true);
        const head = JSON.parse(new TextDecoder().decode(u8.subarray(4, 4 + hl)));
        const { w, h } = head, half = !!head.half, names = head.ex || [];
        const per = half ? 2 : 4, at0 = 4 + hl;
        const need = (w * h * 4 + names.length * w * h) * per;
        if (!(w > 0 && h > 0) || u8.byteLength - at0 !== need) return null;
        const copy = u8.slice(at0).buffer;   // aligned
        const Arr = half ? Uint16Array : Float32Array;
        const data = new Arr(copy, 0, w * h * 4);
        const ex = {};
        names.forEach((k, i) => { ex[k] = new Arr(copy, (w * h * 4 + i * w * h) * per, w * h); });
        return { base, f, w, h, bb: Array.isArray(head.bb) ? head.bb : null, half, data, ex };
    } catch (_) { return null; }
}

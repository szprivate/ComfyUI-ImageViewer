// imageViewer_compChannels.js
// Channels beyond r g b a, as a compositor has them: a picture carries, beside its rgba ({w, h, data}), any
// number of named extra channels ("mask.a", "depth.z", "motion.r" ...: "<layer>.<channel>"), each a
// Float32Array of w*h. renderNode keeps them beside each picture (one object of name -> array per node and
// frame); these are the pure rules for adding, removing, shuffling, writing into and moving them.
//
// src/comp_model.py has the same rules (the "channels" section), name for name and in the same order, so
// tests/test_comp_parity.py can compare the two. Imports nothing.

export const RGBA = ["r", "g", "b", "a"];
const IDX = { r: 0, g: 1, b: 2, a: 3 };
/** What a "pick" may be besides a channel: nothing written ("-"), black, white. */
export const PICK_CONSTANTS = ["-", "0", "1"];

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A channel's name is valid: r g b a, or "<layer>.<channel>" of letters, digits and _ (the layer not "rgba"). */
export function isChannel(s) {
    if (IDX[s] !== undefined) return true;
    const i = typeof s === "string" ? s.indexOf(".") : -1;
    return i > 0 && NAME.test(s.slice(0, i)) && NAME.test(s.slice(i + 1)) && s.slice(0, i) !== "rgba";
}
/** A layer's name is valid: "rgba", or letters, digits and _ (not r g b a, which are channels). */
export function isLayer(s) { return s === "rgba" || (typeof s === "string" && NAME.test(s) && IDX[s] === undefined && s !== "rgb"); }
export const layerOf = (name) => (IDX[name] !== undefined ? "rgba" : name.slice(0, name.indexOf(".")));

/**
 * Layers known before anything is written into them, with the channels each has (a layer of the comp's own,
 * `comp.layers` = {name: [channel, ...]}, made in the New layer dialog, comes first). A layer known to neither
 * is r g b a. A layer's channels are 1 to 4 names of letters, digits and _ ("z", or "u", "v").
 */
export const LAYER_DEFAULTS = { depth: ["z"], motion: ["u", "v"], forward: ["u", "v"], backward: ["u", "v"] };
export const MAX_LAYER_CHANNELS = 4;
/** One layer's channels as they may be kept: names, each once, at most four (null: not a layer's channels). */
export function cleanLayerChannels(list) {
    if (!Array.isArray(list)) return null;
    const out = [];
    for (const c of list) if (typeof c === "string" && NAME.test(c) && !out.includes(c)) out.push(c);
    return out.length && out.length <= MAX_LAYER_CHANNELS ? out : null;
}
/** A comp's own layers as they may be kept ({} for none): valid layer names (not rgba) with valid channels. */
export function cleanLayers(raw) {
    const out = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    for (const [k, v] of Object.entries(raw)) {
        const ch = cleanLayerChannels(v);
        if (k !== "rgba" && k !== "none" && isLayer(k) && ch) out[k] = ch;
    }
    return out;
}
/** Every layer known to a comp: the defaults with its own laid over them. */
export function layerDefs(comp) { return Object.assign({}, LAYER_DEFAULTS, cleanLayers(comp && comp.layers)); }
/** The channels a layer is written as: rgba's own, else its known channels ("depth.z"), else "<layer>.r" ... "<layer>.a". */
export const layerChannels = (layer, defs) => (layer === "rgba" ? RGBA.slice()
    : ((defs && Array.isArray(defs[layer]) && defs[layer].length ? defs[layer] : null) || RGBA).map((c) => `${layer}.${c}`));
/** Which of a picture's r g b a fills the k-th channel of a layer: the one of the same name, else by place. */
const LETTER = { red: 0, green: 1, blue: 2, alpha: 3 };
export function sourceSlot(channel, k) {
    const s = channel.slice(channel.indexOf(".") + 1);
    if (IDX[s] !== undefined) return IDX[s];
    if (LETTER[s] !== undefined) return LETTER[s];
    return Math.min(k, 3);
}

/** The names a text lists (commas or spaces between): each a channel, a layer, "rgb" or "rgba"; the rest left out. */
export function parseChannels(text) {
    const out = [];
    for (const t of String(text || "").split(/[\s,;]+/)) if (t && (isChannel(t) || isLayer(t) || t === "rgb") && !out.includes(t)) out.push(t);
    return out;
}

/**
 * The channels a list names: a channel itself; "rgba" / "rgb" theirs; a layer the channels of it that are
 * there (``have``: the extra channels' names) or, when ``create``, its r g b a where none of it is there yet.
 */
export function expandChannels(tokens, have, create = false, defs = null) {
    const out = [];
    const put = (c) => { if (!out.includes(c)) out.push(c); };
    for (const t of tokens) {
        if (t === "rgba") RGBA.forEach(put);
        else if (t === "rgb") ["r", "g", "b"].forEach(put);
        else if (isChannel(t)) put(t);
        else if (isLayer(t)) {
            const mine = have.filter((n) => layerOf(n) === t);
            (mine.length || !create ? mine : layerChannels(t, defs)).forEach(put);
        }
    }
    return out;
}

/** One channel of a picture with its extras, as numbers per pixel (a copy for rgba; missing: none, null). */
export function channelOf(img, ex, name) {
    if (IDX[name] !== undefined) {
        const k = IDX[name], n = img.w * img.h, out = new Float32Array(n), d = img.data;
        for (let i = 0; i < n; i++) out[i] = d[i * 4 + k];
        return out;
    }
    return (ex && ex[name]) || null;
}

const copyPic = (img) => ({ w: img.w, h: img.h, data: new Float32Array(img.data) });

/** Put ``v`` (an array of w*h, or a number) into channel ``name`` of a copy-on-write picture / extras pair. */
function put(state, name, v) {
    const n = state.img.w * state.img.h;
    if (IDX[name] !== undefined) {
        if (!state.own) { state.img = copyPic(state.img); state.own = true; }
        const k = IDX[name], d = state.img.data;
        if (typeof v === "number") for (let i = 0; i < n; i++) d[i * 4 + k] = v;
        else for (let i = 0; i < n; i++) d[i * 4 + k] = v[i];
    } else {
        const a = new Float32Array(n);
        if (typeof v === "number") a.fill(v); else a.set(v);
        state.ex[name] = a;
    }
}
const start = (img, ex) => ({ img, own: false, ex: Object.assign({}, ex || {}) });

/** Add Channels: each channel the list names that is not there yet, filled with ``value`` (r g b a are always there). */
export function addChannels(img, ex, tokens, value, defs = null) {
    const s = start(img, ex);
    for (const c of expandChannels(tokens, Object.keys(s.ex), true, defs)) if (IDX[c] === undefined && !s.ex[c]) put(s, c, value);
    return [s.img, s.ex];
}

/** Remove Channels: "remove" takes the channels named away, "keep" all others; r g b a cannot go, they turn black. */
export function removeChannels(img, ex, tokens, keep) {
    const s = start(img, ex);
    const named = expandChannels(tokens, Object.keys(s.ex), false);
    const gone = keep ? [...RGBA, ...Object.keys(s.ex)].filter((c) => !named.includes(c)) : named;
    for (const c of gone) { if (IDX[c] !== undefined) put(s, c, 0); else delete s.ex[c]; }
    return [s.img, s.ex];
}

/**
 * Shuffle: the four channels of layer ``out`` ("rgba" or an extra layer) from ``picks``, one per channel:
 * any channel of the input, "0", "1", or "-" (not written: rgba keeps its own, a layer's channel is not made).
 * Every pick reads the input as it came in. A channel picked that is not there reads 0.
 */
export function shuffleChannels(img, ex, out, picks) {
    const s = start(img, ex);
    const read = picks.map((p) => (p === "-" ? null : p === "0" ? 0 : p === "1" ? 1 : channelOf(img, ex, p) || 0));
    const dst = layerChannels(isLayer(out) ? out : "rgba");
    dst.forEach((c, k) => { if (read[k] !== null) put(s, c, read[k]); });
    return [s.img, s.ex];
}

/**
 * Shuffle's routing, as the node draws it: up to two layers read (``in1`` from input B, ``in2`` from input A,
 * "none" for not used), up to two layers written (``out1``, ``out2``), and ``route``: {output channel: source},
 * a source being "B:<channel>", "A:<channel>", "0" or "1". An output channel with no source is not written (B's
 * own passes). An older node (``out`` and one pick per r g b a, all from what comes in) reads as the same routing.
 */
export const SHUFFLE_NONE = "none";
export function shuffleRoute(n) {
    if (n && n.route && typeof n.route === "object" && !Array.isArray(n.route)) {
        const out = {};
        for (const [k, v] of Object.entries(n.route)) if (isChannel(k) && isSource(v)) out[k] = v;
        return out;
    }
    const lay = n && isLayer(n.out) ? n.out : "rgba", dst = layerChannels(lay), out = {};
    RGBA.forEach((k, i) => {
        const p = (n && n[k]) || k;
        if (p === "-") return;
        out[dst[i]] = p === "0" || p === "1" ? p : "B:" + p;
    });
    return out;
}
/** A source of Shuffle's routing: "0", "1", or "B:" / "A:" and a channel. */
export function isSource(v) {
    return v === "0" || v === "1" || (typeof v === "string" && (v.startsWith("B:") || v.startsWith("A:")) && isChannel(v.slice(2)));
}
/** An older Shuffle's settings as the new ones: {in1, in2, out1, out2, route}. */
export function shuffleUpgrade(n) {
    const route = shuffleRoute(n);
    const srcs = Object.values(route).filter((v) => v.length > 2).map((v) => v.slice(2));
    const extra = srcs.find((c) => IDX[c] === undefined);
    return { in1: extra ? layerOf(extra) : "rgba", in2: SHUFFLE_NONE, out1: n && isLayer(n.out) ? n.out : "rgba", out2: SHUFFLE_NONE, route };
}
/**
 * The channels a layer shows in Shuffle's grid: rgba's own, else the channels of it that are there
 * (``have``: extra channels' names), else (a new layer) its r g b a. "none": none.
 */
export function shuffleLayerChannels(layer, have, defs = null) {
    if (!layer || layer === SHUFFLE_NONE || !isLayer(layer)) return [];
    if (layer === "rgba") return RGBA.slice();
    const mine = (have || []).filter((c) => layerOf(c) === layer);
    return mine.length ? mine : layerChannels(layer, defs);
}
/**
 * The routing when one of the four layers changes from channels ``from`` to ``to`` (both lists, in order):
 * every wire keeps its place in the grid (the first channel stays the first ...); a place the new layer
 * does not have loses its wire. ``side``: "B" / "A" for an input layer, "out" for an output layer.
 */
export function shuffleRemap(route, side, from, to) {
    const out = {};
    for (const [k, v] of Object.entries(route || {})) {
        if (side === "out") {
            const i = from.indexOf(k);
            if (i < 0) { if (!out[k]) out[k] = v; continue; }
            if (i < to.length) out[to[i]] = v;
        } else if (v.startsWith(side + ":")) {
            const i = from.indexOf(v.slice(2));
            if (i < 0) out[k] = v;
            else if (i < to.length) out[k] = side + ":" + to[i];
        } else out[k] = v;
    }
    return out;
}
/**
 * Shuffle: every output channel of ``route`` from its source - B's or A's channels as they came in (``A`` /
 * ``aex`` already laid onto B's size; a channel that is not there reads 0), black or white. The rest is B's.
 */
export function shuffleRouted(img, ex, A, aex, route) {
    const s = start(img, ex);
    const read = Object.entries(route).map(([dst, v]) => {
        if (v === "0" || v === "1") return [dst, Number(v)];
        const fromA = v[0] === "A", ch = v.slice(2);
        return [dst, (fromA ? (A ? channelOf(A, aex, ch) : null) : channelOf(img, ex, ch)) || 0];
    });
    for (const [dst, v] of read) put(s, dst, v);
    return [s.img, s.ex];
}

/** What a node writes: "rgba" (its whole picture, as before), one channel, or a layer (all four of it). */
export function isTarget(t) { return isChannel(t) || isLayer(t); }
/**
 * A node that makes something writes it into ``target`` of what comes in (``base``, ``bex``): "rgba" is the
 * node's own picture ``P`` and the input's extras; a layer gets P's r g b a into its channels (those it has, else
 * those ``defs`` know it by: a channel named r g b a / red ... takes that one, any other P's channel in its place -
 * depth.z the red, motion.u / .v red and green); one channel gets P's channel of the same letter (".a" of a
 * layer, r g b a), a channel of a layer ``defs`` know P's channel in its place there (depth.z: red), any other
 * name P's alpha.
 */
export const WRITE_FROM = ["auto", "red", "green", "blue", "alpha", "luminance"];
const FROM_CH = { red: "r", green: "g", blue: "b", alpha: "a" };

/** P's alpha is 1 everywhere: a picture with no alpha of its own (ComfyUI's IMAGE, a grey matte). */
function opaque(P) {
    const d = P.data;
    for (let i = 3; i < d.length; i += 4) if (d[i] !== 1) return false;
    return true;
}

/** P's luminance (Rec. 709), the colour as it stands. */
export function luminanceOf(P) {
    const n = P.w * P.h, d = P.data, out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = d[i * 4] * 0.2126 + d[i * 4 + 1] * 0.7152 + d[i * 4 + 2] * 0.0722;
    return out;
}

/**
 * The node's picture P put into ``target`` of what came in (base, bex). ``from`` says which of P's channels goes
 * there: "auto" (each target channel takes P's channel in its place, an alpha P's alpha - or, when P has no alpha
 * of its own, P's luminance, so a grey picture goes into an alpha as the matte it is), red / green / blue / alpha,
 * or luminance.
 */
export function writeTarget(base, bex, P, target, defs = null, from = "auto") {
    if (!isTarget(target) || target === "rgba") return [P, Object.assign({}, bex || {})];
    const s = start(base, bex);
    let lum = null, flat = null;
    const luma = () => (lum || (lum = luminanceOf(P)));
    const take = (slot) => {
        if (from === "luminance") return luma();
        if (FROM_CH[from]) return channelOf(P, null, FROM_CH[from]);
        if (slot === 3 && (flat === null ? (flat = opaque(P)) : flat)) return luma();
        return channelOf(P, null, RGBA[slot]);
    };
    if (isLayer(target)) {
        // The layer's channels that are there already, else the ones it is known by (a new layer: r g b a).
        const mine = Object.keys(bex || {}).filter((c) => layerOf(c) === target);
        (mine.length ? mine : layerChannels(target, defs)).forEach((c, k) => put(s, c, take(sourceSlot(c, k))));
    }
    else {
        const letter = IDX[target] !== undefined ? target : target.slice(target.indexOf(".") + 1);
        // A channel of a known layer (depth.z) takes P's channel in its place there; another name P's alpha.
        const known = IDX[letter] === undefined && defs ? layerChannels(layerOf(target), defs).indexOf(target) : -1;
        put(s, target, take(IDX[letter] !== undefined ? IDX[letter] : known >= 0 ? sourceSlot(target, known) : 3));
    }
    return [s.img, s.ex];
}

/** The extras put through a picture operation ``fn`` (rgba picture -> rgba picture), four at a time. */
export function mapExtras(ex, w, h, fn) {
    const names = Object.keys(ex || {});
    if (!names.length) return {};
    const out = {};
    for (let g = 0; g < names.length; g += 4) {
        const grp = names.slice(g, g + 4), pic = { w, h, data: new Float32Array(w * h * 4) };
        grp.forEach((nm, k) => { const a = ex[nm]; for (let i = 0; i < w * h; i++) pic.data[i * 4 + k] = a[i]; });
        const r = fn(pic);
        grp.forEach((nm, k) => { const a = new Float32Array(r.w * r.h); for (let i = 0; i < r.w * r.h; i++) a[i] = r.data[i * 4 + k]; out[nm] = a; });
    }
    return out;
}

/** Both inputs' extras: B's, and A's that B has not. */
export function unionExtras(bex, aex) {
    const out = Object.assign({}, bex || {});
    for (const [k, v] of Object.entries(aex || {})) if (!(k in out)) out[k] = v;
    return out;
}

/** Two frames' extras mixed as their pictures are (a channel only one has: the other's is 0). */
export function mixExtras(ax, bx, t, n) {
    const out = {};
    const zero = new Float32Array(n);
    for (const k of [...new Set([...Object.keys(ax || {}), ...Object.keys(bx || {})])]) {
        const x = (ax && ax[k]) || zero, y = (bx && bx[k]) || zero, o = new Float32Array(n);
        for (let i = 0; i < n; i++) o[i] = x[i] + (y[i] - x[i]) * t;
        out[k] = o;
    }
    return out;
}

/** A layer of a picture as a picture to look at: rgba itself, or the layer's channels in r g b a (one channel: grey, opaque). */
export function layerPicture(img, ex, layer) {
    if (!layer || layer === "rgba") return img;
    const names = Object.keys(ex || {}).filter((n) => layerOf(n) === layer);
    const n = img.w * img.h, out = { w: img.w, h: img.h, data: new Float32Array(n * 4) }, d = out.data;
    if (names.length === 1) {
        const a = ex[names[0]];
        for (let i = 0; i < n; i++) { d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = a[i]; d[i * 4 + 3] = 1; }
        return out;
    }
    const others = names.filter((nm) => !RGBA.includes(nm.slice(layer.length + 1)));
    RGBA.forEach((c, k) => {
        const a = (ex[`${layer}.${c}`]) || (k < 3 ? ex[others[k]] : null);
        if (a) for (let i = 0; i < n; i++) d[i * 4 + k] = a[i];
        else if (k === 3) for (let i = 0; i < n; i++) d[i * 4 + 3] = 1;
    });
    return out;
}

/**
 * The channels `layerPicture` puts in the r g b a slots, by name and in that order (null where the layer has
 * none) - a layer's channels as the viewer can look at them one by one. rgba is its own four; a one-channel
 * layer is shown grey, so its one name stands in all three of r g b.
 */
export function viewChannels(names, layer) {
    if (!layer || layer === "rgba") return RGBA.slice();
    const have = (names || []).filter((n) => layerOf(n) === layer);
    if (have.length === 1) return [have[0], have[0], have[0], null];
    const others = have.filter((nm) => !RGBA.includes(nm.slice(layer.length + 1)));
    return RGBA.map((c, k) => (have.includes(`${layer}.${c}`) ? `${layer}.${c}` : k < 3 ? others[k] || null : null));
}

/** The layers among extra channels' names, each once, in order. */
export function layersOf(names) {
    const out = [];
    for (const n of names) { const l = layerOf(n); if (l !== "rgba" && !out.includes(l)) out.push(l); }
    return out;
}

/**
 * The Roto node: matte ``m`` (w*h numbers) written into ``target`` of what comes in (``src`` - or nothing -
 * with its extras ``sex``). The shapes' own picture is white cut by the matte. "rgba": with an input, premult
 * on cuts it by the matte (all four), off draws the white shapes over it (rgba = m + in x (1 - m)); without
 * one, the white shapes. Any other target: the matte goes into it (writeTarget), and premult on multiplies what comes
 * in's rgb by the matte first.
 */
export function rotoWrite(m, w, h, src, sex, target, premult, defs = null) {
    const n = w * h;
    const P = { w, h, data: new Float32Array(n * 4) };
    for (let i = 0; i < n; i++) { const v = m[i]; P.data[i * 4] = v; P.data[i * 4 + 1] = v; P.data[i * 4 + 2] = v; P.data[i * 4 + 3] = v; }
    const ex = Object.assign({}, sex || {});
    if (!isTarget(target) || target === "rgba") {
        if (!src) return [P, ex];
        const out = { w, h, data: new Float32Array(n * 4) }, s = src.data, o = out.data;
        for (let i = 0; i < n; i++) {
            const v = m[i], j = i * 4;
            if (premult) { o[j] = s[j] * v; o[j + 1] = s[j + 1] * v; o[j + 2] = s[j + 2] * v; o[j + 3] = s[j + 3] * v; }
            else { const k = 1 - v; o[j] = v + s[j] * k; o[j + 1] = v + s[j + 1] * k; o[j + 2] = v + s[j + 2] * k; o[j + 3] = v + s[j + 3] * k; }
        }
        return [out, ex];
    }
    let base = src || { w, h, data: new Float32Array(n * 4) };
    if (src && premult) {
        const out = { w, h, data: new Float32Array(src.data) }, o = out.data;
        for (let i = 0; i < n; i++) { const v = m[i], j = i * 4; o[j] = o[j] * v; o[j + 1] = o[j + 1] * v; o[j + 2] = o[j + 2] * v; }
        base = out;
    }
    return writeTarget(base, ex, P, target, defs);
}

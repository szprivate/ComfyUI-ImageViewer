// node --test tests/test_comp_model.mjs
// The comp document's edits and the Layers panel's reading of the graph (js/imageViewer_compModel.js).
// The pixels are compared with the Python render in tests/test_comp_parity.py.
import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../js/imageViewer_compModel.js";
import * as Mo from "../js/imageViewer_mgModel.js";

const read = (comp, file) => C.makeNode(comp, "read", { file });

test("a new comp is a Constant into an Output, and normalises to itself", () => {
    const c = C.newComp({ width: 640, height: 360, fps: 25, frames: 10 });
    assert.deepEqual(c.nodes.map((n) => n.type), ["constant", "output"]);
    assert.equal(c.output, "Output1");
    assert.deepEqual(C.nodeById(c, "Output1").inputs, ["Constant1"]);
    const { comp, errors } = C.normalizeComp(JSON.parse(JSON.stringify(c)));
    assert.deepEqual(errors, []);
    assert.deepEqual(comp, c);
});

test("normalise drops unknown nodes, dangling inputs and loops, and finds the Output", () => {
    const { comp, errors } = C.normalizeComp({ comp: 1, format: { width: 10, height: 10 }, nodes: [
        { id: "A", type: "grade", inputs: ["B"] }, { id: "B", type: "blur", inputs: ["A"] },
        { id: "X", type: "nonsense" }, { id: "O", type: "output", inputs: ["Nope"] }] });
    assert.equal(comp.nodes.length, 3);
    assert.equal(comp.output, "O");
    assert.deepEqual(C.nodeById(comp, "O").inputs, [null]);
    const loops = [C.nodeById(comp, "A").inputs[0], C.nodeById(comp, "B").inputs[0]];
    assert.equal(loops.filter(Boolean).length, 1, "one of the two inputs that made the loop is gone");
    assert.ok(errors.length >= 2);
});

test("connect refuses a loop; delete reconnects through the first input", () => {
    const c = C.newComp();
    const r = C.addNode(c, read(c, "a.png"));
    const g = C.insertNode(c, "grade", r.id);
    const b = C.insertNode(c, "blur", g.id);
    assert.deepEqual(b.inputs, [g.id, null], "src, then the mask");
    assert.equal(C.connect(c, r.id === "Read1" ? g.id : g.id, 0, b.id), false, "blur -> grade would loop");
    C.removeNodes(c, [g.id]);
    assert.deepEqual(C.nodeById(c, b.id).inputs, [r.id, null]);
});

test("insertNode after a node takes over what read it", () => {
    const c = C.newComp();
    const g = C.insertNode(c, "grade", "Constant1");
    assert.deepEqual(C.nodeById(c, "Output1").inputs, [g.id]);
    assert.deepEqual(g.inputs, ["Constant1", null]);
    assert.ok(C.nodeById(c, "Output1").y > g.y, "the Output moved down to make room");
});

test("the Layers panel reads the B pipe as a stack, top first", () => {
    const c = C.newComp();
    const r1 = read(c, "D:/plates/bg.exr");
    C.addLayer(c, r1);
    const r2 = read(c, "fg.####.png");
    const { merge: m2 } = C.addLayer(c, r2);
    C.insertNode(c, "grade", r2.id);
    const L = C.layerStack(c);
    assert.deepEqual(L.map((l) => [l.kind, l.name]), [["layer", "fg.####.png"], ["layer", "bg.exr"], ["background", "Background"]]);
    assert.equal(L[0].merge, m2.id);
    assert.deepEqual(L[0].chain.map((id) => C.nodeById(c, id).type), ["grade", "read"]);
    assert.equal(L[0].source, r2.id);
});

test("moving a layer swaps the Merges' A branches and settings; removing one keeps the pipe", () => {
    const c = C.newComp();
    const a = read(c, "a.png"); const { merge: ma } = C.addLayer(c, a);
    const b = read(c, "b.png"); const { merge: mb } = C.addLayer(c, b);
    C.nodeById(c, mb.id).operation = "screen";
    assert.equal(C.moveLayer(c, 0, 1), true);
    let L = C.layerStack(c);
    assert.deepEqual(L.map((l) => l.name), ["a.png", "b.png", "Background"]);
    assert.equal(C.nodeById(c, L[1].merge).operation, "screen", "the setting went with the picture");
    assert.equal(C.moveLayer(c, 1, 1), false, "the background is not a layer that moves");
    assert.equal(C.removeLayer(c, 0), true);
    L = C.layerStack(c);
    assert.deepEqual(L.map((l) => l.name), ["b.png", "Background"]);
    assert.equal(C.nodeById(c, "a.png") || c.nodes.find((n) => n.file === "a.png"), undefined, "its Read went too");
    void ma;
});

test("a Merge inside an A input makes that layer a group", () => {
    const c = C.newComp();
    const x = read(c, "x.png");
    const { merge } = C.addLayer(c, x);
    const inner = C.addNode(c, C.makeNode(c, "merge", { inputs: [x.id, null, null] }));
    C.connect(c, merge.id, 1, inner.id);
    assert.equal(C.layerStack(c)[0].kind, "group");
});

test("keys: Motion's stopwatch and interpolation work on a node's param", () => {
    const c = C.newComp();
    const t = C.addNode(c, C.makeNode(c, "transform"));
    const host = { comp: { width: 1920, height: 1080 } };
    Mo.toggleAnimated(host, t, "rotate", 0);
    Mo.setProp(host, t, "rotate", 90, 10);
    assert.equal(C.paramAt(t, "rotate", 5), 45);
    assert.deepEqual(C.nodeKeyFrames(t), [0, 10]);
    Mo.setProp(host, t, "mix", 2, 0);
    const m = C.addNode(c, C.makeNode(c, "merge"));
    m.tracks = { mix: [{ f: 0, v: 0 }, { f: 4, v: 2, ease: "linear" }] };
    assert.equal(C.paramAt(m, "mix", 4), 1, "held to its range");
});

test("sourceFrame slides and holds", () => {
    const n = { offset: 2 };
    assert.equal(C.sourceFrame(n, { kind: "sequence", first: 1001, last: 1010 }, 0), 1001, "held at the first before it starts");
    assert.equal(C.sourceFrame(n, { kind: "sequence", first: 1001, last: 1010 }, 5), 1004);
    assert.equal(C.sourceFrame(n, { kind: "sequence", first: 1001, last: 1010 }, 50), 1010);
    assert.equal(C.sourceFrame(n, { kind: "still" }, 5), null);
});

test("the screen shows premultiplied colour over black in sRGB; A shows the alpha", () => {
    const img = { w: 1, h: 1, data: Float32Array.from([0.5 * 0.5, 0, 0, 0.5]) };
    const out = C.encode8(img, new Uint8ClampedArray(4));
    assert.equal(out[0], Math.round(C.linearToSrgb(0.25) * 255));
    assert.equal(C.encode8(img, new Uint8ClampedArray(4), { alpha: true })[0], Math.round(C.linearToSrgb(0.5) * 255));
});

test("the viewer's exposure and channels change only what is shown", () => {
    const img = { w: 1, h: 1, data: Float32Array.from([0.1, 0.2, 0.05, 0.5]) };
    const px = (o) => Array.from(C.viewEncode(img, new Uint8ClampedArray(4), o)).slice(0, 3);
    const s = (v) => Math.round(C.linearToSrgb(v) * 255);
    assert.deepEqual(px({ gain: 4 }), [s(0.4), s(0.8), s(0.2)]);                 // +2 stops
    assert.deepEqual(px({ channel: "g" }), [s(0.2), s(0.2), s(0.2)]);            // green as grey
    assert.deepEqual(px({ channel: "r", gain: 2 }), [s(0.2), s(0.2), s(0.2)]);
    assert.deepEqual(px({ channel: "a", gain: 8 }), [s(0.5), s(0.5), s(0.5)]);   // the alpha takes no exposure
    // Through a display transform: the colour after the exposure goes into it.
    assert.deepEqual(px({ gain: 2, color: (r, g, b) => [r, g, b] }), [51, 102, 26]);
    assert.deepEqual(img.data, Float32Array.from([0.1, 0.2, 0.05, 0.5]));        // the picture itself untouched
    assert.deepEqual(C.VIEW_CHANNELS.map((c) => c[0]), ["rgb", "r", "g", "b", "a"]);
});

test("a node with nothing to hang under goes right of the others, not on top of one", () => {
    const comp = C.newComp();
    const r = C.insertNode(comp, "read", null);
    const bg = comp.nodes.find((n) => n.type === "constant");
    assert.ok(r.x >= bg.x + C.NODE_W, `${r.x}`);
    assert.equal(r.y, Math.min(...comp.nodes.map((n) => n.y)));
});

// ── the nodes added after the first seven ───────────────────────────────────
import * as O from "../js/imageViewer_compOps.js";

const solid = (w, h, rgba) => { const p = C.blank(w, h); for (let i = 0; i < w * h * 4; i += 4) p.data.set(rgba, i); return p; };
/** A smooth pattern moved by (dx, dy) a frame. */
const pattern = (w, h, f, dx, dy) => {
    const p = C.blank(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const u = (x - dx * f) / 7, v = (y - dy * f) / 9;
        const g = 0.5 + 0.25 * Math.sin(u) * Math.cos(v) + 0.2 * Math.sin(u * 0.37 + v * 0.71);
        p.data.set([g, g * 0.8, g * 0.6, 1], (y * w + x) * 4);
    }
    return p;
};

test("the optical flow finds a picture moving by a pixel and a half to the right and one up", () => {
    const w = 64, h = 48;
    const g0 = O.greyOf(pattern(w, h, 0, 1.5, -1)), g1 = O.greyOf(pattern(w, h, 1, 1.5, -1));
    const { u, v } = O.opticalFlow(g0, g1, w, h);
    let su = 0, sv = 0, n = 0;
    for (let y = 8; y < h - 8; y++) for (let x = 8; x < w - 8; x++) { su += u[y * w + x]; sv += v[y * w + x]; n++; }
    assert.ok(Math.abs(su / n - 1.5) < 0.2, `u ${su / n}`);
    assert.ok(Math.abs(sv / n + 1) < 0.2, `v ${sv / n}`);
});

test("Vectors and MotionBlur read the frames around the playhead; a Retime reads the frame it maps to", () => {
    const comp = C.newComp({ width: 8, height: 8 });
    const r = C.addNode(comp, read(comp, "a.mov"));
    const v = C.addNode(comp, C.makeNode(comp, "vectors", { inputs: [r.id] }));
    const t = C.addNode(comp, C.makeNode(comp, "retime", { inputs: [r.id], speed: 2, start: 1 }));
    const mb = C.addNode(comp, C.makeNode(comp, "motionblur", { inputs: [r.id, null] }));
    assert.deepEqual(C.sourceNeeds(comp, v.id, 5).map((x) => x.frame), [4, 5, 6]);
    assert.deepEqual(C.sourceNeeds(comp, mb.id, 5).map((x) => x.frame), [4, 5, 6]);
    assert.deepEqual(C.sourceNeeds(comp, t.id, 5).map((x) => x.frame), [9]);
    t.blend = "mix"; t.speed = 0.5;
    assert.deepEqual(C.sourceNeeds(comp, t.id, 4).map((x) => x.frame), [2, 3], "1 + 3 x 0.5 = 2.5: frames 2 and 3");
    const seen = [];
    C.renderNode(comp, t.id, 4, { scale: 1, source: (n, f) => { seen.push(f); return solid(8, 8, [f / 10, 0, 0, 1]); } });
    assert.deepEqual(seen.sort(), [2, 3]);
    const img = C.renderNode(comp, t.id, 4, { scale: 1, source: (n, f) => solid(8, 8, [f / 10, 0, 0, 1]) });
    assert.ok(Math.abs(img.data[0] - 0.25) < 1e-6, "half way between frame 2 and 3");
});

test("a heavy node's result is kept between renders and taken again while nothing upstream changed", () => {
    const comp = C.newComp({ width: 16, height: 16 });
    const r = C.addNode(comp, read(comp, "a.png"));
    const d = C.addNode(comp, C.makeNode(comp, "depthblur", { inputs: [r.id, r.id] }));
    const g = C.addNode(comp, C.makeNode(comp, "grade", { inputs: [d.id] }));
    const cache = new Map();
    const pic = pattern(16, 16, 0, 0, 0);
    const source = () => pic;
    C.renderNode(comp, g.id, 0, { scale: 1, source, cache });
    const kept = [...cache.values()][0];
    assert.equal(cache.size, 1, "only the heavy node is kept by default");
    g.gain = 2;
    C.renderNode(comp, g.id, 0, { scale: 1, source, cache });
    assert.equal(cache.size, 1, "the depth blur came from the cache");
    assert.equal([...cache.values()][0], kept);
    d.focus = 0.1;
    C.renderNode(comp, g.id, 0, { scale: 1, source, cache });
    assert.equal(cache.size, 2, "its own setting changed: made again");
    C.renderNode(comp, g.id, 0, { scale: 1, source: () => pattern(16, 16, 0, 0, 0), cache });
    assert.equal(cache.size, 3, "other pixels from the Read: made again");
});

test("with cacheAll every node is kept, within a byte budget, and the keys used are told", () => {
    const comp = C.newComp({ width: 16, height: 16 });
    const r = C.addNode(comp, read(comp, "a.png"));
    const g = C.addNode(comp, C.makeNode(comp, "grade", { inputs: [r.id] }));
    const b = C.addNode(comp, C.makeNode(comp, "blur", { inputs: [g.id], size: 2 }));
    const pic = pattern(16, 16, 0, 0, 0), cache = new Map(), keysUsed = new Map();
    const one = C.renderNode(comp, b.id, 0, { scale: 1, source: () => pic, cache, cacheAll: true, keysUsed });
    assert.equal(cache.size, 3, "read, grade, blur");
    assert.ok(keysUsed.get(`${b.id}@0`));
    b.size = 3;
    let made = 0;
    const two = C.renderNode(comp, b.id, 0, { scale: 1, source: () => { made++; return pic; }, cache, cacheAll: true });
    assert.notEqual(one, two);
    assert.equal(cache.size, 4, "only the blur made again");
    const small = new Map();
    for (let f = 0; f < 6; f++) C.renderNode(comp, b.id, f, { scale: 1, source: () => pic, cache: small, cacheAll: true, cacheBytes: 16 * 16 * 16 * 4 });
    assert.ok(small.__bytes <= 16 * 16 * 16 * 4 && small.size === 4, "the oldest go first");
    const only = new Map();
    C.renderNode(comp, b.id, 0, { scale: 1, source: () => pic, cache: only, cacheIds: new Set([b.id]) });
    assert.deepEqual([...only.keys()].length, 1);
    assert.notEqual(C.upstreamHash(comp, b.id), C.upstreamHash(comp, g.id));
});

test("the keyer takes the screen out and keeps the rest; despill takes green out of an edge", () => {
    const p = { mode: "chroma", screen: [0.1, 0.8, 0.1, 1], tolerance: 0.2, softness: 0.3, despill: 1 };
    const img = C.blank(3, 1);
    img.data.set([0.1, 0.8, 0.1, 1, 0.6, 0.3, 0.2, 1, 0.4, 0.5, 0.35, 1]);
    const out = O.keyImage(img, p);
    assert.ok(out.data[3] < 1e-6, "the screen is gone");
    assert.ok(out.data[7] > 0.99, "a skin tone stays");
    assert.ok(out.data[9] <= 0.4 * out.data[11] + 1e-6 || out.data[9] < 0.5, "green pulled down to the larger of red and blue");
    const luma = O.keyImage(img, { ...p, mode: "luma", tolerance: 0.2, softness: 0.1 });
    assert.ok(luma.data[3] > 0.99 && luma.data[7] > 0.99);
});

test("crop, shuffle, copy, premult and unpremult", () => {
    const img = solid(4, 2, [0.2, 0.4, 0.6, 0.5]);
    const cr = O.cropImage(img, 1, 0, 2.5, 2, 0);
    assert.deepEqual([cr.data[0], cr.data[4 * 1 + 3], cr.data[4 * 2 + 3]].map((x) => Math.round(x * 1e6) / 1e6), [0, 0.5, 0.25]);
    const sh = O.shuffleImage(img, ["a", "a", "a", "1"]);
    assert.deepEqual(Array.from(sh.data.slice(0, 4)), [0.5, 0.5, 0.5, 1]);
    const cp = O.copyImage(img, solid(4, 2, [1, 1, 1, 0.25]), ["B", "B", "0", "A.a"]);
    assert.deepEqual(Array.from(cp.data.slice(0, 4)).map((x) => Math.round(x * 1e6) / 1e6), [0.2, 0.4, 0, 0.25]);
    const back = O.premultImage(O.unpremultImage(img));
    for (let k = 0; k < 4; k++) assert.ok(Math.abs(back.data[k] - img.data[k]) < 1e-6);
});

test("depth blur leaves the focus sharp and blurs what is far from it", () => {
    const w = 24, h = 8;
    const img = C.blank(w, h), depth = C.blank(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4, on = x % 2 ? 1 : 0;
        img.data.set([on, on, on, 1], i);
        const z = x < 12 ? 0.5 : 1;
        depth.data.set([z, z, z, 1], i);
    }
    const out = O.depthBlurImage(img, depth, { channel: "r", focus: 0.5, dof: 0.1, falloff: 0.3, size: 6, layers: 6 });
    const at = (x) => out.data[(4 * w + x) * 4];
    assert.ok(Math.abs(at(3) - 1) < 1e-6 && Math.abs(at(4)) < 1e-6, "in focus: the stripes stay");
    assert.ok(Math.abs(at(19) - 0.5) < 0.15 && Math.abs(at(20) - 0.5) < 0.15, "out of focus: the stripes are grey");
});

test("defocus spreads a point into its aperture, keeping its energy", async () => {
    const O = await import("../js/imageViewer_compOps.js");
    const w = 41, h = 41, img = O.blank(w, h);
    const c = (20 * w + 20) * 4;
    img.data[c] = 1; img.data[c + 3] = 1;
    const sum = (im) => { let s = 0; for (let i = 0; i < w * h; i++) s += im.data[i * 4]; return s; };
    const disc = O.defocusImage(img, { size: 16, shape: "disc", blades: 6, rotation: 0, aspect: 1, bloom: 0, threshold: 1 });
    assert.ok(Math.abs(sum(disc) - 1) < 1e-5);
    const at = (im, x, y) => im.data[(y * w + x) * 4];
    assert.ok(at(disc, 20, 20) > 0 && at(disc, 27, 20) > 0 && at(disc, 30, 20) === 0);
    // A hexagon with a corner up reaches further up than sideways.
    const hex = O.defocusImage(img, { size: 16, shape: "polygon", blades: 6, rotation: 0, aspect: 1, bloom: 0, threshold: 1 });
    assert.ok(at(hex, 20, 28) > 0 && at(hex, 28, 20) === 0);
    // Bloom brightens a highlight's bokeh.
    const bl = O.defocusImage(img, { size: 16, shape: "disc", blades: 6, rotation: 0, aspect: 1, bloom: 2, threshold: 0.1 });
    assert.ok(Math.abs(sum(bl) - (1 + 2 * (0.2126 - 0.1))) < 1e-4);
    // A heavy node: its result is kept between renders.
    assert.ok(C.NODE_TYPES.defocus && C.HEAVY.has("defocus"));
});

const zdParams = (over = {}) => {
    const p = {};
    for (const [k, d] of Object.entries(C.NODE_TYPES.zdefocus.params)) p[k] = d.def;
    return Object.assign(p, over);
};

test("zdefocus leaves the focus sharp and defocuses what is far from it", () => {
    const w = 24, h = 8;
    const img = C.blank(w, h), z = new Float64Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4, on = x % 2 ? 1 : 0;
        img.data.set([on, on, on, 1], i);
        z[y * w + x] = x < 12 ? 0.5 : 1;
    }
    const p = zdParams({ math: "far = 1", focus: 0.5, dof: 0.1, size: 20, maximum: 6, blur_inside: "off" });
    const out = O.zDefocusImage(img, z, p);
    const at = (x) => out.data[(4 * w + x) * 4];
    assert.ok(Math.abs(at(3) - 1) < 1e-6 && Math.abs(at(4)) < 1e-6, "in focus: the stripes stay");
    assert.ok(Math.abs(at(19) - 0.5) < 0.15 && Math.abs(at(20) - 0.5) < 0.15, "out of focus: the stripes are grey");
    // Everything in focus: the picture as it is.
    const flat = O.zDefocusImage(img, new Float64Array(w * h).fill(0.5), p);
    assert.deepEqual(Array.from(flat.data), Array.from(img.data));
    assert.ok(C.NODE_TYPES.zdefocus && C.HEAVY.has("zdefocus") && C.MASKABLE.has("zdefocus"));
});

test("zdefocus maths: depth, 1 / distance, 0..1 and direct give the blur its sign and size", () => {
    const coc = (math, v, over = {}) => O.zDefocusCoc(new Float64Array([v]), zdParams({ math, size: 10, maximum: 50, blur_inside: "off", ...over })).coc[0];
    // depth: the distance; behind the focus grows towards size, in front beyond it.
    assert.ok(Math.abs(coc("depth", 4, { focus: 2 }) - 5) < 1e-9);
    assert.ok(Math.abs(coc("depth", 1, { focus: 2 }) + 10) < 1e-9);
    assert.ok(Math.abs(coc("depth", 0, { focus: 2 }) - 10) < 1e-9, "0: nothing there, as far as can be");
    // far = 0: 1 / distance, so 0.25 is the distance 4: the same blur as depth's.
    assert.ok(Math.abs(coc("far = 0", 0.25, { focus: 0.5 }) - 5) < 1e-9);
    assert.ok(Math.abs(coc("far = -0", -0.25, { focus: -0.5 }) - 5) < 1e-9);
    assert.ok(Math.abs(coc("-depth", -4, { focus: -2 }) - 5) < 1e-9);
    assert.ok(Math.abs(coc("far = 1", 0.7, { focus: 0.5 }) - 2) < 1e-9);
    assert.ok(Math.abs(coc("direct", 0.5) - 5) < 1e-9 && Math.abs(coc("-direct", 0.5) + 5) < 1e-9);
    // The depth of field: sharp inside it, the blur measured from its edge outside it; clamped to maximum.
    const r = O.zDefocusCoc(new Float64Array([2.4, 4]), zdParams({ math: "depth", focus: 2, dof: 1, size: 10, maximum: 3, blur_inside: "off" }));
    assert.equal(r.coc[0], 0); assert.equal(r.sharp[0], 1);
    assert.equal(r.coc[1], 3); assert.equal(r.sharp[1], 0);
    // Blur inside: a little blur within the depth of field too.
    const b = O.zDefocusCoc(new Float64Array([2.4]), zdParams({ math: "depth", focus: 2, dof: 1, size: 10, maximum: 30 }));
    assert.ok(b.coc[0] > 0 && b.sharp[0] === 1);
});

test("zdefocus's focal plane setup colours the depth of field without blurring", () => {
    const w = 3, h = 1, img = C.blank(w, h);
    img.data.fill(0.5);
    const z = new Float64Array([1, 2, 4]);
    const out = O.zDefocusImage(img, z, zdParams({ math: "depth", focus: 2, dof: 0.2, size: 10, maximum: 10, output: "focal plane setup", show_image: "off" }));
    const px = (i) => Array.from(out.data.slice(i * 4, i * 4 + 4));
    assert.ok(px(0)[0] > 0.9 && px(0)[1] === 0 && px(0)[2] === 0, "in front: red");
    assert.deepEqual(px(1), [0, 1, 0, 1], "in focus: green");
    assert.ok(px(2)[2] > 0.25 && px(2)[0] === 0 && px(2)[1] === 0, "behind: blue");
    const over = O.zDefocusImage(img, z, zdParams({ math: "depth", focus: 2, dof: 0.2, output: "focal plane setup" }));
    assert.ok(over.data[4] > 0 && over.data[5] < 1, "show image: the picture under the colours");
});

test("zdefocus: a blurred foreground spreads over what is behind it, a blurred background not over a sharp foreground", () => {
    const w = 40, h = 1, img = C.blank(w, h), z = new Float64Array(w);
    for (let x = 0; x < w; x++) { const fg = x < 20; img.data.set(fg ? [1, 0, 0, 1] : [0, 0, 1, 1], x * 4); z[x] = fg ? 1 : 10; }
    // Focus on the near (red) half: the far (blue) half blurs but stays off the red.
    const a = O.zDefocusImage(img, z, zdParams({ math: "depth", focus: 1, size: 12, maximum: 12, blur_inside: "off" }));
    assert.ok(a.data[18 * 4 + 2] < 1e-6, "no blue on the sharp red edge");
    // Focus on the far half: the near red blurs over the blue.
    const b = O.zDefocusImage(img, z, zdParams({ math: "depth", focus: 10, size: 12, maximum: 12, blur_inside: "off" }));
    assert.ok(b.data[22 * 4] > 0.05, "red over the blue beside it");
});

test("an older zdefocus is read as today's with the same circles of confusion", () => {
    const comp = { comp: 1, format: { width: 8, height: 8 }, nodes: [{ id: "ZDefocus1", type: "zdefocus", inputs: [null], channel: "depth.z",
        focus: 0.5, dof: 0.05, falloff: 0.3, size: 20, layers: 6, shape: "polygon", blades: 6, rotation: 0, aspect: 1, threshold: 1, bloom: 0 }], output: null };
    const n = C.normalizeComp(comp).comp.nodes[0];
    assert.equal(n.math, "far = 1"); assert.equal(n.maximum, 20); assert.ok(Math.abs(n.size - 20 / 0.3) < 1e-3);
    assert.equal(n.filter, "bladed"); assert.equal(n.layers, 5); assert.equal(n.falloff, undefined); assert.equal(n.shape, undefined);
    const z = new Float64Array([0.5, 0.6, 0.9]);
    const c = O.zDefocusCoc(z, zdParams(n)).coc;
    const old = (v) => Math.min(1, Math.max(0, (Math.abs(v - 0.5) - 0.025) / 0.3)) * 20;
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(c[i] - old(z[i])) < 1e-3, `${z[i]}: ${c[i]} vs ${old(z[i])}`);
});

test("keyers, erode / dilate, laplacian and channel ops", async () => {
    const K = await import("../js/imageViewer_compMatte.js");
    const px = (...v) => ({ w: v.length / 4, h: 1, data: Float32Array.from(v) });
    // ChromaKeyer: the screen goes, a grey stays, spill on the subject is held to its other channels.
    const ck = K.chromaKeyImage(px(0.1, 0.55, 0.1, 1, 0.4, 0.4, 0.4, 1, 0.5, 0.6, 0.3, 1),
        { screen: [0.1, 0.55, 0.1, 1], screen_gain: 1, clip_black: 0, clip_white: 1, despill: 1, despill_limit: "max", output: "premultiplied" });
    assert.equal(ck.data[3], 0);
    assert.equal(ck.data[7], 1);
    assert.ok(Math.abs(ck.data[9] - ck.data[8] * 1) < 1e-6 || ck.data[9] <= ck.data[8] + 1e-6, "green held to red");
    // LumaKeyer: dark goes, bright stays.
    const lk = K.lumaKeyImage(px(0.05, 0.05, 0.05, 1, 0.8, 0.8, 0.8, 1), { source: "luminance", low: 0.2, low_soft: 0.1, high: 10, high_soft: 0, clip_black: 0, clip_white: 1, output: "premultiplied" });
    assert.deepEqual([lk.data[3], lk.data[7]], [0, 1]);
    // Erode / dilate: a lone white pixel grows to 3 wide, a white row loses its ends.
    const dot = { w: 5, h: 1, data: new Float32Array(20) };
    dot.data[2 * 4 + 3] = 1;
    const grown = K.erodeImage(dot, { size: 1, shape: "box", channels: "alpha" });
    assert.deepEqual(Array.from({ length: 5 }, (_, i) => grown.data[i * 4 + 3]), [0, 1, 1, 1, 0]);
    const shrunk = K.erodeImage(grown, { size: -1, shape: "box", channels: "alpha" });
    assert.deepEqual(Array.from({ length: 5 }, (_, i) => shrunk.data[i * 4 + 3]), [0, 0, 1, 0, 0]);
    // Laplacian of a flat picture is 0 (+ offset); high pass the same.
    const flat = px(0.3, 0.3, 0.3, 1, 0.3, 0.3, 0.3, 1, 0.3, 0.3, 0.3, 1);
    assert.ok(Math.abs(K.laplacianImage(flat, { mode: "laplacian", size: 0, gain: 1, offset: 0.5 }).data[4] - 0.5) < 1e-6);
    // ChannelMerge: A's alpha stencils B's.
    const cm = K.channelMergeImage(px(1, 1, 1, 1), px(0, 0, 0, 0.25), { a_channel: "a", b_channel: "a", operation: "stencil", output: "a", mix: 1 });
    assert.equal(cm.data[3], 0.75);
    assert.equal(K.channelMathImage(px(0.2, 0.4, 0.6, 1), { operation: "invert", value: 1, channels: "rgb", mix: 1 }).data[0], Float32Array.of(0.8)[0]);
});

test("glow spreads only what is bright; a lens flare lights round its light and its ghosts lie along the axis", async () => {
    const LT = await import("../js/imageViewer_compLight.js");
    const O = await import("../js/imageViewer_compOps.js");
    const w = 41, h = 21, img = O.blank(w, h);
    const put = (x, y, v) => { const i = (y * w + x) * 4; img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 1; };
    put(10, 10, 4); put(30, 10, 0.3);
    const g = LT.glowImage(img, { threshold: 0.8, softness: 0, size: 6, steps: 3, intensity: 1, tint: [1, 1, 1, 1], source: "luminance", effect_only: "on" });
    const at = (im, x, y) => im.data[(y * w + x) * 4];
    assert.ok(at(g, 13, 10) > 0, "the bright one glows");
    assert.equal(at(g, 33, 10), 0, "the dim one does not");
    // The same seed, the same ghosts; another seed, others.
    const p = { seed: 3, ghost_count: 5, ghost_spread: 1, color: [1, 1, 1, 1] };
    assert.deepEqual(LT.flareGhosts(p), LT.flareGhosts({ ...p }));
    assert.notDeepEqual(LT.flareGhosts(p), LT.flareGhosts({ ...p, seed: 4 }));
    const P = Object.fromEntries(Object.entries(C.NODE_TYPES.lensflare.params).map(([k, d]) => [k, d.def]));
    const f = LT.flareImage(null, null, { ...P, position: [10, 10] }, 64, 40, 1);
    const fa = (x, y) => f.data[(y * 64 + x) * 4];
    assert.ok(fa(10, 10) > fa(20, 10) && fa(20, 10) > 0, "brightest at the light");
    assert.ok(f.data[(10 * 64 + 10) * 4 + 3] > 0, "alone, its brightness is its alpha");
    // Dirt from the seed is only there with dirt_amount.
    const d0 = LT.flareImage(null, null, { ...P, position: [10, 10], glow_amount: 0, streak_amount: 0, halo_amount: 0, ghost_amount: 0 }, 64, 40, 1);
    assert.ok(d0.data.every((v) => v === 0));
    const d1 = LT.flareImage(null, null, { ...P, position: [10, 10], glow_amount: 0, streak_amount: 0, halo_amount: 0, ghost_amount: 0, dirt_amount: 1 }, 64, 40, 1);
    assert.ok(d1.data.some((v) => v > 0));
});

test("reformat makes a picture of its own size: fit, turned, flopped, scaled, at the bottom left", () => {
    const comp = { comp: 1, format: { width: 40, height: 20, fps: 24, frames: 1 }, output: "Output1", nodes: [
        { id: "Constant1", type: "constant", inputs: [], color: [1, 1, 1, 1] },
        { id: "Reformat1", type: "reformat", inputs: ["Constant1"], width: 20, height: 20 },
        { id: "Output1", type: "output", inputs: ["Reformat1"] }] };
    const a = (img, x, y) => img.data[(y * img.w + x) * 4 + 3];
    const fit = C.renderNode(comp, "Output1", 0, {});
    assert.deepEqual([fit.w, fit.h], [20, 20]);          // the new size, not the comp's with black around
    assert.deepEqual(C.formatAt(comp, "Output1"), { width: 20, height: 20 });
    assert.equal(a(fit, 10, 10), 1);                    // a 40 x 20 picture fit into 20 x 20: 20 x 10 in the middle
    assert.equal(a(fit, 10, 2), 0);
    assert.equal(a(fit, 10, 17), 0);
    // At half the proxy scale the pixels halve too.
    const half = C.renderNode(comp, "Output1", 0, { scale: 0.5 });
    assert.deepEqual([half.w, half.h], [10, 10]);
    // Turned anticlockwise: a mark at the right ends up at the top.
    comp.nodes[0] = { id: "Constant1", type: "crop", inputs: ["C0"], topleft: [30, 0], bottomright: [40, 20] };
    comp.nodes.push({ id: "C0", type: "constant", inputs: [], color: [1, 1, 1, 1] });
    Object.assign(comp.nodes[1], { width: 20, height: 20, turn: "on" });   // turned: 20 x 40, fit into 20 x 20 = 10 x 20
    const t = C.renderNode(comp, "Output1", 0, {});
    assert.equal(a(t, 10, 2), 1);
    assert.equal(a(t, 10, 17), 0);
    assert.equal(a(t, 2, 2), 0);
    comp.nodes[1].flip = "on";
    assert.equal(a(C.renderNode(comp, "Output1", 0, {}), 10, 17), 1);
    // scale mode: the size that comes in times scale, the whole picture in it.
    const s = { ...comp, nodes: [{ id: "C0", type: "constant", inputs: [], color: [1, 1, 1, 1] },
        { id: "Reformat1", type: "reformat", inputs: ["C0"], mode: "scale", scale: 0.5 },
        { id: "Output1", type: "output", inputs: ["Reformat1"] }] };
    const sc = C.renderNode(s, "Output1", 0, {});
    assert.deepEqual([sc.w, sc.h], [20, 10]);
    assert.ok(sc.data.every((v) => v === 1));
    // center off, resize none: the picture's bottom left on the new one's bottom left.
    s.nodes[1] = { id: "Reformat1", type: "reformat", inputs: ["C0"], width: 50, height: 30, resize: "none", center: "off" };
    const bl = C.renderNode(s, "Output1", 0, {});
    assert.deepEqual([bl.w, bl.h], [50, 30]);
    assert.equal(a(bl, 1, 28), 1); assert.equal(a(bl, 39, 11), 1); assert.equal(a(bl, 41, 28), 0); assert.equal(a(bl, 1, 8), 0);
});

test("a smaller picture is laid at the bottom left of the one it meets: merge, transform about its own middle", () => {
    const comp = { comp: 1, format: { width: 40, height: 20, fps: 24, frames: 1 }, output: "Output1", nodes: [
        { id: "B", type: "constant", inputs: [], color: [0, 0, 1, 1] },
        { id: "A", type: "constant", inputs: [], color: [1, 0, 0, 1] },
        { id: "Small", type: "reformat", inputs: ["A"], width: 10, height: 4, resize: "distort" },
        { id: "Merge1", type: "merge", inputs: ["B", "Small", null] },
        { id: "Output1", type: "output", inputs: ["Merge1"] }] };
    const px = (img, x, y) => Array.from(img.data.slice((y * img.w + x) * 4, (y * img.w + x) * 4 + 4));
    const m = C.renderNode(comp, "Output1", 0, {});
    assert.deepEqual([m.w, m.h], [40, 20]);
    assert.deepEqual(px(m, 2, 18), [1, 0, 0, 1]);       // A at the bottom left
    assert.deepEqual(px(m, 12, 18), [0, 0, 1, 1]);
    assert.deepEqual(px(m, 2, 14), [0, 0, 1, 1]);
    // Merged the other way round, B decides the size.
    comp.nodes[3].inputs = ["Small", "B", null];
    assert.deepEqual(C.formatAt(comp, "Output1"), { width: 10, height: 4 });
    assert.deepEqual([C.renderNode(comp, "Output1", 0, {}).w, C.renderNode(comp, "Output1", 0, {}).h], [10, 4]);
    // A Transform lays the smaller picture into the comp's size (so a move does not cut it) and turns it about its
    // own middle there.
    comp.nodes.push({ id: "T", type: "transform", inputs: ["Small"], rotate: 180 });
    comp.output = "T";
    assert.deepEqual(C.formatAt(comp, "T"), { width: 40, height: 20 });
    const t = C.renderNode(comp, "T", 0, {});
    assert.deepEqual([t.w, t.h], [40, 20]);
    for (let y = 0; y < 20; y++) for (let x = 0; x < 40; x++) {
        const inside = x < 10 && y >= 16;
        const want = inside ? [1, 0, 0, 1] : [0, 0, 0, 0];
        assert.ok(px(t, x, y).every((v, i) => Math.abs(v - want[i]) < 1e-6), `${x},${y}`);
    }
});

test("no node parameter takes a name the node itself uses", () => {
    const own = new Set(["id", "type", "name", "x", "y", "disable", "inputs", "tracks"]);
    for (const [t, d] of Object.entries(C.NODE_TYPES)) for (const p of Object.keys(d.params)) assert.ok(!own.has(p), `${t}.${p}`);
});

test("the graph's grid: snapping and lining nodes up", () => {
    assert.equal(C.snapTo(22), 15);
    assert.equal(C.snapTo(23), 30);
    assert.equal(C.snapTo(-8), -15);
    const comp = { comp: 1, format: {}, output: "c", nodes: [
        { id: "a", type: "constant", x: 7, y: 101, inputs: [] },
        { id: "b", type: "constant", x: 52, y: 40, inputs: [] },
        { id: "c", type: "output", x: 160, y: 250, inputs: [] }] };
    const at = () => comp.nodes.map((n) => [n.x, n.y]);
    const copy = JSON.stringify(comp);
    assert.equal(C.alignNodes(comp, ["a", "b", "c"], "left"), 2);
    assert.deepEqual(at().map((p) => p[0]), [7, 7, 7]);
    assert.equal(C.alignNodes(comp, ["a", "b"], "middle"), 2);
    assert.deepEqual(at().slice(0, 2).map((p) => p[1]), [71, 71]);         // (101 + 40) / 2, rounded
    assert.equal(C.alignNodes(comp, ["a"], "top"), 0, "one node has nothing to line up with");
    C.alignNodes(comp, ["a", "b", "c"], "grid");
    for (const [x, y] of at()) { assert.equal(x % 15, 0); assert.equal(Math.abs(y % 15), 0); }
    // Spread: the first and last stay, the one between goes halfway.
    const sp = JSON.parse(copy);
    sp.nodes[1].y = 40; sp.nodes[0].y = 101; sp.nodes[2].y = 250;
    assert.equal(C.alignNodes(sp, ["a", "b", "c"], "vspace"), 1);
    assert.deepEqual(sp.nodes.map((n) => n.y), [145, 40, 250]);
    // With snapping on, an aligned column lands on the grid as well.
    const sn = JSON.parse(copy);
    C.alignNodes(sn, ["a", "b", "c"], "right", { snap: true });
    assert.deepEqual(sn.nodes.map((n) => n.x), [165, 165, 165]);
});

test("a free node dropped on a wire goes into it; never into its own wires or into a loop", () => {
    const comp = { comp: 1, format: {}, output: "Out", nodes: [
        { id: "A", type: "constant", x: 0, y: 0, inputs: [] },
        { id: "Out", type: "output", x: 0, y: 300, inputs: ["A"] },
        { id: "B", type: "blur", x: 300, y: 0, inputs: [null] },
        { id: "M", type: "merge", x: 600, y: 0, inputs: [null, null, null] }] };
    const w = C.wires(comp);
    assert.equal(w.length, 1);
    const mid = [C.NODE_W / 2, 150 + 15];                   // about halfway down A -> Out
    assert.ok(C.wireDistance(w[0].curve, mid[0], 165) < 2);
    assert.equal(C.wireUnder(comp, "B", mid[0] + 40, mid[1], 10), null, "too far");
    const hit = C.wireUnder(comp, "B", mid[0] + 4, mid[1], 10);
    assert.deepEqual([hit.src, hit.dst, hit.port], ["A", "Out", 0]);
    assert.ok(C.spliceNode(comp, "B", hit));
    assert.deepEqual(C.nodeById(comp, "B").inputs, ["A"]);
    assert.deepEqual(C.nodeById(comp, "Out").inputs, ["B"]);
    // B is in use now: it does not go into another wire.
    assert.equal(C.canSplice(comp, "B"), false);
    // A node whose first input is taken does not either.
    C.nodeById(comp, "M").inputs[0] = "A";
    assert.equal(C.canSplice(comp, "M"), false);
});

test("the Transform jack: move, the centre alone, scale, turn and skew as its handles are dragged", async () => {
    const J = await import("../js/imageViewer_compJack.js");
    const v = { t: [10, 0], r: 0, s: [1, 1], k: [0, 0], c: [100, 50] };
    const g = J.jackGeom(v, 1);
    assert.deepEqual(g.O, [110, 50]);
    assert.deepEqual(J.jackDrag("move", v, [110, 50], [130, 45], 1), { translate: [30, -5] });
    assert.deepEqual(J.jackDrag("move", v, [110, 50], [130, 45], 1, { shift: true }), { translate: [30, 0] });
    // The ring: twice as far from the middle is twice the size; a square scales its axis only.
    assert.deepEqual(J.jackDrag("ring", v, g.e, [g.O[0] + 2 * g.R0, g.O[1]], 1).scale, [2, 2]);
    assert.deepEqual(J.jackDrag("e", v, g.e, [g.O[0] + 1.5 * g.R0, g.O[1] + 9], 1).scale, [1.5, 1]);
    assert.deepEqual(J.jackDrag("n", v, g.n, [g.O[0], g.O[1] - 0.5 * g.R0], 1).scale, [1, 0.5]);
    // The bar: a quarter turn clockwise on screen (y down) is +90.
    assert.ok(Math.abs(J.jackDrag("rot", v, g.rot, [g.O[0], g.O[1] + 50], 1).rotate - 90) < 1e-9);
    // The centre alone: the picture stays - the matrix maps every point where it did.
    const turned = { t: [10, 4], r: 30, s: [1.5, 0.8], k: [0.2, 0], c: [100, 50] };
    const p = J.jackDrag("centre", turned, [0, 0], [17, -9], 1);
    const map = (q, x) => { const A = J.linearPart(q.r, q.s, q.k), d = [x[0] - q.c[0], x[1] - q.c[1]];
        return [A[0] * d[0] + A[2] * d[1] + q.c[0] + q.t[0], A[1] * d[0] + A[3] * d[1] + q.c[1] + q.t[1]]; };
    const moved = { ...turned, c: p.center, t: p.translate };
    for (const x of [[0, 0], [200, 30], [55, 99]]) {
        const a = map(turned, x), b = map(moved, x);
        assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9);
    }
    const O2 = [p.center[0] + p.translate[0], p.center[1] + p.translate[1]];
    assert.ok(Math.hypot(O2[0] - 127, O2[1] - 45) < 1e-9, "the jack follows the pointer");
    // Skew: the top bar dragged to the right by its height shears x by -1 of y... i.e. kx -1.
    const top = g.skew;
    const k = J.jackDrag("skew", v, top, [top[0] + (g.O[1] - top[1]), top[1]], 1).skew;
    assert.ok(Math.abs(k[0] + 1) < 1e-9 && k[1] === 0);
    // The linear part is the comp's: rotate, scale, then skew.
    const C = await import("../js/imageViewer_compModel.js");
    const m = C.transformMatrix({ type: "transform", rotate: 30, scale: [1.5, 0.8], skew: [0.2, -0.1], center: [0, 0] }, 0, { width: 10, height: 10 });
    const A = J.linearPart(30, [1.5, 0.8], [0.2, -0.1]);
    for (let i = 0; i < 4; i++) assert.ok(Math.abs(m[i] - A[i]) < 1e-12);
});

test("moving a Transform's pivot keeps an animated picture where it was on every key's frame", async () => {
    const J = await import("../js/imageViewer_compJack.js");
    const map = (q, x) => { const A = J.linearPart(q.r, q.s, q.k), d = [x[0] - q.c[0], x[1] - q.c[1]];
        return [A[0] * d[0] + A[2] * d[1] + q.c[0] + q.t[0], A[1] * d[0] + A[3] * d[1] + q.c[1] + q.t[1]]; };
    const c = [100, 50], qv = [-30, 12];   // the pivot moves by qv; rotate and scale differ per key (a match-move)
    for (const key of [{ t: [0, 0], r: 0, s: [1, 1], k: [0, 0] }, { t: [12, -4], r: 25, s: [1.2, 1.2], k: [0, 0] }, { t: [40, 9], r: -60, s: [0.7, 0.9], k: [0.1, 0] }]) {
        const before = { ...key, c }, after = { ...key, c: [c[0] + qv[0], c[1] + qv[1]], t: J.pivotTranslate(key.t, qv, key.r, key.s, key.k) };
        for (const x of [[0, 0], [300, 20], [80, 140]]) {
            const a = map(before, x), b = map(after, x);
            assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9);
        }
    }
    // The same answer as dragging the centre on that frame.
    const v = { t: [12, -4], r: 25, s: [1.2, 1.2], k: [0, 0], c };
    const d = J.jackDrag("centre", v, [0, 0], [7, 3], 1), q = [d.center[0] - c[0], d.center[1] - c[1]];
    const t2 = J.pivotTranslate(v.t, q, v.r, v.s, v.k);
    assert.ok(Math.hypot(t2[0] - d.translate[0], t2[1] - d.translate[1]) < 1e-9);
});

test("the Crop box: an edge, a corner and the inside", async () => {
    const J = await import("../js/imageViewer_compJack.js");
    assert.deepEqual(J.cropDrag("l", [10, 10], [50, 40], [5, 3]), { topleft: [15, 10], bottomright: [50, 40] });
    assert.deepEqual(J.cropDrag("br", [10, 10], [50, 40], [5, 3]), { topleft: [10, 10], bottomright: [55, 43] });
    assert.deepEqual(J.cropDrag("tr", [10, 10], [50, 40], [5, 3]), { topleft: [10, 13], bottomright: [55, 40] });
    assert.deepEqual(J.cropDrag("inside", [10, 10], [50, 40], [5, 3]), { topleft: [15, 13], bottomright: [55, 43] });
});

test("the layout gesture lays the picked nodes in a row or a column, in the order they were picked", () => {
    const items = [{ id: "c", x: 400, y: 10, batch: 1 }, { id: "a", x: 0, y: 200, batch: 2 }, { id: "b", x: 100, y: 50, batch: 2 }];
    const row = C.layoutTargets(items, "h");
    assert.deepEqual(row.map((p) => p.id), ["c", "a", "b"], "batch first, then left to right inside a batch");
    assert.deepEqual(row.map((p) => [p.x, p.y]), [[0, 10], [C.NODE_W + C.LAYOUT_GAP, 10], [2 * (C.NODE_W + C.LAYOUT_GAP), 10]]);
    const col = C.layoutTargets(items, "v");
    assert.deepEqual(col.map((p) => p.id), ["c", "b", "a"], "inside a batch top to bottom for a column");
    assert.deepEqual(col.map((p) => p.y), [10, 10 + C.NODE_H + C.LAYOUT_GAP, 10 + 2 * (C.NODE_H + C.LAYOUT_GAP)]);
    assert.equal(C.layoutAxis(3, 2), null);
    assert.equal(C.layoutAxis(30, -10), "h");
    assert.equal(C.layoutAxis(5, -40), "v");
});

test("a stroke across wires cuts the ones it crosses", () => {
    const c = C.newComp({ width: 64, height: 32, fps: 24, frames: 1 });
    const r = C.addNode(c, read(c, "a.png"));
    r.x = 0; r.y = 0;
    const b = C.addNode(c, C.makeNode(c, "blur", { x: 0, y: 200 }));
    b.inputs[0] = r.id;
    const crossed = C.wiresCrossed(c, [-50, 120], [200, 120]);
    assert.ok(crossed.some((w) => w.src === r.id && w.dst === b.id));
    assert.equal(C.wiresCrossed(c, [-50, -40], [200, -40]).filter((w) => w.dst === b.id).length, 0);
    assert.equal(C.cutWires(c, crossed.filter((w) => w.dst === b.id)), 1);
    assert.equal(b.inputs[0], null);
});

test("channelsAt follows the graph: added, shuffled, written into, merged and removed channels", () => {
    const c = C.newComp({ width: 64, height: 32, fps: 24, frames: 1 });
    const r = C.addNode(c, read(c, "a.png"));
    const add = C.addNode(c, C.makeNode(c, "addchannels", { channels: "mask.a, depth.z", inputs: [r.id] }));
    const key = C.addNode(c, C.makeNode(c, "keyer", { write: "matte", inputs: [add.id] }));
    const sh = C.addNode(c, C.makeNode(c, "shuffle", { out1: "lay", route: { "lay.g": "B:a", "lay.b": "0", "lay.a": "1" }, inputs: [key.id] }));
    const rm = C.addNode(c, C.makeNode(c, "removechannels", { channels: "matte, depth", inputs: [sh.id] }));
    assert.deepEqual(C.channelsAt(c, add.id), ["mask.a", "depth.z"]);
    assert.deepEqual(C.channelsAt(c, key.id), ["mask.a", "depth.z", "matte.r", "matte.g", "matte.b", "matte.a"]);
    assert.deepEqual(C.channelsAt(c, sh.id).slice(-3), ["lay.g", "lay.b", "lay.a"]);
    assert.deepEqual(C.channelsAt(c, rm.id), ["mask.a", "lay.g", "lay.b", "lay.a"]);
    rm.operation = "keep";
    assert.deepEqual(C.channelsAt(c, rm.id), ["depth.z", "matte.r", "matte.g", "matte.b", "matte.a"]);
});

test("channel rules: names, lists, a write into one channel or a layer, the Roto node's premult", () => {
    const { CH } = C;
    assert.ok(CH.isChannel("mask.a") && CH.isChannel("a") && !CH.isChannel("rgba.a") && !CH.isChannel("mask"));
    assert.ok(CH.isLayer("mask") && CH.isLayer("rgba") && !CH.isLayer("a") && !CH.isLayer("rgb"));
    assert.deepEqual(CH.parseChannels("mask.a, depth.z;; bad! rgb"), ["mask.a", "depth.z", "rgb"]);
    assert.deepEqual(CH.expandChannels(["mask"], [], true), ["mask.r", "mask.g", "mask.b", "mask.a"]);
    assert.deepEqual(CH.expandChannels(["depth"], ["depth.z"], true), ["depth.z"]);
    // What the channel menu offers is what layerPicture puts in r g b a, by name.
    assert.deepEqual(CH.viewChannels([], "rgba"), ["r", "g", "b", "a"]);
    assert.deepEqual(CH.viewChannels(["m.r", "m.b"], "m"), ["m.r", null, "m.b", null]);
    assert.deepEqual(CH.viewChannels(["depth.z"], "depth"), ["depth.z", "depth.z", "depth.z", null], "one channel is shown grey");
    const two = { "norm.X": Float32Array.from([0.1]), "norm.Y": Float32Array.from([0.2]) };
    assert.deepEqual(CH.viewChannels(Object.keys(two), "norm"), ["norm.X", "norm.Y", null, null]);
    assert.deepEqual(Array.from(CH.layerPicture({ w: 1, h: 1, data: Float32Array.from([1, 1, 1, 1]) }, two, "norm").data)
        .map((v) => +v.toFixed(3)), [0.1, 0.2, 0, 1]);
    const P = { w: 1, h: 1, data: Float32Array.from([0.1, 0.2, 0.3, 0.4]) };
    const base = { w: 1, h: 1, data: Float32Array.from([1, 1, 1, 1]) };
    let [img, ex] = CH.writeTarget(base, {}, P, "a");
    assert.deepEqual(Array.from(img.data).map((v) => +v.toFixed(3)), [1, 1, 1, 0.4]);
    [img, ex] = CH.writeTarget(base, {}, P, "m.g");
    assert.equal(+ex["m.g"][0].toFixed(3), 0.2);
    assert.equal(img, base, "the picture is untouched when only an extra channel is written");
    [img, ex] = CH.writeTarget(base, {}, P, "m.z");
    assert.equal(+ex["m.z"][0].toFixed(3), 0.4, "a channel of another letter takes the alpha");
    const src = { w: 1, h: 1, data: Float32Array.from([0.8, 0.6, 0.4, 1]) };
    [img] = CH.rotoWrite(Float64Array.from([0.5]), 1, 1, src, {}, "rgba", true);
    assert.deepEqual(Array.from(img.data).map((v) => +v.toFixed(3)), [0.4, 0.3, 0.2, 0.5]);
    [img] = CH.rotoWrite(Float64Array.from([0.5]), 1, 1, src, {}, "rgba", false);
    assert.deepEqual(Array.from(img.data).map((v) => +v.toFixed(3)), [0.9, 0.8, 0.7, 1], "premult off: the white shape is drawn over what comes in, all four channels");
    [img, ex] = CH.rotoWrite(Float64Array.from([0.5]), 1, 1, src, {}, "mask.a", false);
    assert.deepEqual(Array.from(img.data).map((v) => +v.toFixed(3)), [0.8, 0.6, 0.4, 1]);
    assert.equal(ex["mask.a"][0], 0.5);
    // A new Roto leaves the colour alone (premult off); one saved before the switch was kept still cuts out.
    const rc = C.newComp();
    assert.equal(C.makeNode(rc, "roto").premult, "off");
    const raw = { comp: 1, nodes: [{ id: "Roto1", type: "roto", inputs: [null] }, { id: "Roto2", type: "roto", inputs: [null], premult: "off" }] };
    const norm = C.normalizeComp(raw).comp;
    assert.equal(C.nodeById(norm, "Roto1").premult, "on");
    assert.equal(C.nodeById(norm, "Roto2").premult, "off");
});

// ── a layer's length and its keys on the Layers timeline ─────────────────────
import * as KL from "../js/imageViewer_keyLanes.js";

function twoLayerComp() {
    const c = C.newComp();
    c.format.frames = 40;
    const { merge, source } = C.addLayer(c, C.makeNode(c, "read", { file: "a.mov" }));
    const t = C.insertNode(c, "transform", source.id, {});
    t.tracks = { rotate: [{ f: 4, v: 0 }, { f: 12, v: 90 }] };
    merge.tracks = { mix: [{ f: 8, v: 1 }] };
    return { c, merge, source, t };
}

test("a Merge passes B outside its in / out; set, slide and normalise keep whole frames", () => {
    const { c, merge, source, t } = twoLayerComp();
    assert.equal(C.mergeLive(merge, 0), true);
    C.setLayerRange(c, merge.id, 5, 20);
    assert.deepEqual([merge.in, merge.out], [5, 20]);
    assert.deepEqual([C.mergeLive(merge, 4), C.mergeLive(merge, 5), C.mergeLive(merge, 19), C.mergeLive(merge, 20)], [false, true, true, false]);
    C.setLayerRange(c, merge.id, 0, 40);   // the comp's own ends are written as nothing
    assert.equal("in" in merge, false); assert.equal("out" in merge, false);
    C.setLayerRange(c, merge.id, 5, 20);
    const L = C.layerStack(c)[0];
    assert.equal(C.layerKeys(c, L).length, 3);
    C.slideLayer(c, L, 10);
    assert.deepEqual([merge.in, merge.out, source.offset], [15, 30, 10]);
    assert.deepEqual(t.tracks.rotate.map((k) => k.f), [14, 22]);
    assert.deepEqual(merge.tracks.mix.map((k) => k.f), [18]);
    C.slideLayer(c, L, -10);
    assert.equal("offset" in source, false);
    const raw = JSON.parse(JSON.stringify(c));
    raw.nodes.find((n) => n.id === merge.id).in = 7.4;
    raw.nodes.find((n) => n.id === merge.id).out = 3;
    raw.nodes.find((n) => n.id === source.id).in = 3;   // only a Merge has one
    const { comp: n2, errors } = C.normalizeComp(raw);
    const m2 = n2.nodes.find((n) => n.id === merge.id);
    assert.deepEqual([m2.in, m2.out], [7, undefined]);
    assert.equal("in" in n2.nodes.find((n) => n.id === source.id), false);
    assert.equal(errors.length, 1);
});

test("a layer's length goes with it when layers swap places", () => {
    const c = C.newComp();
    const a = C.addLayer(c, C.makeNode(c, "constant", { name: "A" }));
    const b = C.addLayer(c, C.makeNode(c, "constant", { name: "B" }));
    C.setLayerRange(c, b.merge.id, 3, 9);
    assert.equal(C.layerStack(c)[0].source, b.source.id);
    C.moveLayer(c, 0, 1);
    const L = C.layerStack(c);
    assert.equal(L[1].source, b.source.id);
    assert.deepEqual(C.layerRange(c, L[1].merge), { in: 3, out: 9 });
    assert.deepEqual(C.layerRange(c, L[0].merge), { in: 0, out: c.format.frames });
    void a;
});

test("a Merge out of its range renders as its B", () => {
    const c = C.newComp();
    c.format.width = 4; c.format.height = 2;
    c.nodes[0].color = [0, 0, 1, 1];
    const { merge } = C.addLayer(c, C.makeNode(c, "constant", { color: [1, 0, 0, 1] }));
    C.setLayerRange(c, merge.id, 2, 4);
    const px = (f) => Array.from(C.renderNode(c, c.output, f, {}).data.slice(0, 4)).map((v) => Math.round(v * 100) / 100);
    assert.deepEqual(px(1), [0, 0, 1, 1]);
    assert.deepEqual(px(2), [1, 0, 0, 1]);
    assert.deepEqual(px(4), [0, 0, 1, 1]);
});

test("the timeline's shared arithmetic: bar edits, picking with modifiers, moving keys of several nodes", () => {
    assert.deepEqual(KL.barEdit({ in: 5, out: 20 }, "move", 3), { in: 8, out: 23 });
    assert.deepEqual(KL.barEdit({ in: 5, out: 20 }, "in", 30), { in: 19, out: 20 });
    assert.deepEqual(KL.barEdit({ in: 5, out: 20 }, "out", 30, { hi: 24 }), { in: 5, out: 24 });
    assert.deepEqual(KL.barEdit({ in: 5, out: 20 }, "in", -9, { lo: 0 }), { in: 0, out: 20 });
    assert.deepEqual([KL.barPart(2, 100), KL.barPart(50, 100), KL.barPart(98, 100), KL.barPart(3, 8)], ["in", "move", "out", "in"]);
    assert.equal(KL.pickMode({ shiftKey: true }), "toggle");
    assert.equal(KL.pickMode({ ctrlKey: true, shiftKey: true }), "add");
    const a = { id: "n1", prop: "rotate", f: 4 }, b = { id: "n2", prop: "mix", f: 4 };
    let sel = KL.pickKeys([], [a], "replace");
    sel = KL.pickKeys(sel, [b], "toggle");
    assert.equal(sel.length, 2);
    assert.equal(KL.allPicked(sel, [a, b]), true);
    sel = KL.pickKeys(sel, [a, b], "toggle");   // a diamond whose keys are all picked lets them go
    assert.equal(sel.length, 0);
    sel = KL.pickKeys([a, b], [a], "remove");
    assert.deepEqual(sel, [b]);
    const { c, merge, t } = twoLayerComp();
    const moved = Mo.moveKeysMany((id) => C.nodeById(c, id), [{ id: t.id, prop: "rotate", f: 12 }, { id: merge.id, prop: "mix", f: 8 }], 5);
    assert.deepEqual(moved.map((k) => [k.id, k.f]), [[t.id, 17], [merge.id, 13]]);
    assert.deepEqual(t.tracks.rotate.map((k) => k.f), [4, 17]);
    // the last key of a param taken away: the param keeps that value, no longer animated
    Mo.removeKeysMany((id) => C.nodeById(c, id), [{ id: merge.id, prop: "mix", f: 13 }]);
    assert.equal(merge.tracks, undefined);
    assert.equal(merge.mix, 1);
});

test("a MASKABLE node has a mask input last, a mix, and the mask holds it back", () => {
    assert.deepEqual(C.NODE_TYPES.blur.inputs, ["src", "mask"]);
    assert.equal(C.maskIndex("blur"), 1);
    assert.equal(C.maskIndex("merge"), -1, "Merge has its own mask");
    assert.ok(C.NODE_TYPES.blur.params.mix && C.NODE_TYPES.blur.params.mask_channel);
    const src = { w: 2, h: 1, data: Float32Array.from([1, 1, 1, 1, 0, 0, 0, 0]) };
    const img = { w: 2, h: 1, data: Float32Array.from([0, 0, 0, 1, 1, 1, 1, 1]) };
    const [o, ex] = C.maskMix(src, { "z.a": Float32Array.from([0, 0]) }, img, {}, Float32Array.from([0.5, 1]), 0.5, false);
    assert.deepEqual(Array.from(o.data), [0.75, 0.75, 0.75, 1, 0.5, 0.5, 0.5, 0.5]);
    assert.deepEqual(Array.from(ex["z.a"]), [0, 0]);
    const [oi] = C.maskMix(src, {}, img, {}, Float32Array.from([1, 0]), 1, true);
    assert.deepEqual(Array.from(oi.data), [1, 1, 1, 1, 1, 1, 1, 1]);
});

test("with nothing in the mask input, a channel of what comes in is the mask (mask_in)", () => {
    const comp = C.newComp({ width: 2, height: 1 });
    const g = C.addNode(comp, C.makeNode(comp, "grade", { gain: 3 }));
    assert.equal(g.mask_in, "none", "no mask by default");
    const src = { w: 2, h: 1, data: Float32Array.from([0.2, 0.2, 0.2, 1, 0.1, 0.1, 0.1, 0]) };
    const rd = C.addNode(comp, read(comp, "a.png"));
    g.inputs = [rd.id, null];
    const run = () => Array.from(C.renderNode(comp, g.id, 0, { scale: 1, source: () => src }).data).map((x) => Math.round(x * 1000) / 1000);
    const all = run();
    g.mask_in = "a";
    const masked = run();
    assert.deepEqual(masked.slice(0, 4), all.slice(0, 4), "graded where the alpha is 1");
    assert.deepEqual(masked.slice(4), [0.1, 0.1, 0.1, 0], "left as it came where the alpha is 0");
    g.mask_invert = "on";
    assert.deepEqual(run().slice(0, 4), [0.2, 0.2, 0.2, 1]);
    // A mask input wired in wins over mask_in.
    g.mask_invert = "off";
    const k = C.addNode(comp, C.makeNode(comp, "constant", { color: [0, 0, 0, 1] }));
    g.inputs = [rd.id, k.id];
    assert.deepEqual(run(), all);
});

test("a picture with no alpha of its own goes into an alpha as its luminance; write_from picks a channel", () => {
    const comp = C.newComp({ width: 2, height: 1 });
    const rd = C.addNode(comp, read(comp, "matte.png"));
    // A grey IMAGE as a workflow saves it: no alpha (1 everywhere), the matte in the colour.
    const src = { w: 2, h: 1, data: Float32Array.from([0.8, 0.8, 0.8, 1, 0.25, 0.5, 0, 1]) };
    const g = C.addNode(comp, C.makeNode(comp, "grade", { inputs: [rd.id, null], write: "a" }));
    assert.equal(g.write_from, "auto");
    const run = (id = g.id) => { const r = C.renderNode(comp, id, 0, { scale: 1, source: () => src }); return { px: Array.from(r.data).map((x) => Math.round(x * 1000) / 1000), ch: r.ch }; };
    assert.deepEqual(run().px, [0.8, 0.8, 0.8, 0.8, 0.25, 0.5, 0, 0.411], "auto: the luminance into the alpha");
    g.write_from = "red";
    assert.deepEqual(run().px.filter((_, i) => i % 4 === 3), [0.8, 0.25]);
    g.write_from = "alpha";
    assert.deepEqual(run().px.filter((_, i) => i % 4 === 3), [1, 1], "the result's own alpha, as before");
    g.write_from = "luminance";
    g.write = "mask.a";
    assert.deepEqual(Array.from(run().ch["mask.a"]).map((x) => Math.round(x * 1000) / 1000), [0.8, 0.411]);
    // A result with an alpha of its own keeps giving it under auto.
    src.data[3] = 0.5;
    g.write_from = "auto";
    g.write = "a";
    assert.deepEqual(run().px.filter((_, i) => i % 4 === 3), [0.5, 1]);
});

test("bounding boxes: a small thing carries its box through transform, blur and merge, and the numbers stay", () => {
    const comp = C.newComp({ width: 40, height: 30 });
    const r = C.addNode(comp, read(comp, "a.png"));
    const t = C.addNode(comp, C.makeNode(comp, "transform", { inputs: [r.id], translate: [0.125, 0.1] }));   // 5px, 3px of a 40x30 picture
    const b = C.addNode(comp, C.makeNode(comp, "blur", { inputs: [t.id], size: 3 }));
    const bg = C.addNode(comp, C.makeNode(comp, "constant", { color: [0.2, 0.3, 0.4, 1] }));
    const m = C.addNode(comp, C.makeNode(comp, "merge", { inputs: [bg.id, b.id] }));
    const pic = { w: 40, h: 30, data: new Float32Array(40 * 30 * 4) };
    for (let y = 10; y < 14; y++) for (let x = 12; x < 16; x++) for (let k = 0; k < 4; k++) pic.data[(y * 40 + x) * 4 + k] = 0.5;
    const memo = new Map();
    const ctx = { scale: 1, source: () => pic, memo };
    const out = C.renderNode(comp, m.id, 0, ctx);
    const read0 = memo.get(`${r.id}@0`), blur0 = memo.get(`${b.id}@0`);
    assert.deepEqual(read0.bb, [12, 10, 16, 14]);
    assert.ok(blur0.bb && blur0.bb[0] > 0 && blur0.bb[2] < 40, `the blur's box: ${blur0.bb}`);
    // The same comp without boxes (the full arithmetic) gives the same picture.
    const full = { ...pic, data: pic.data };
    const ctx2 = { scale: 1, source: () => full, memo: new Map() };
    const strip = (img) => { delete img.bb; return img; };
    const plain = C.renderNode(comp, m.id, 0, { ...ctx2, source: () => strip({ w: 40, h: 30, data: pic.data }) });
    let d = 0;
    for (let i = 0; i < out.data.length; i++) d = Math.max(d, Math.abs(out.data[i] - plain.data[i]));
    assert.ok(d < 1e-6, `same numbers: ${d}`);
});

test("Shuffle: two inputs routed through a grid, constants, and an older node read as the same routing", () => {
    const { CH } = C;
    // An older node: its `out` and picks.
    assert.deepEqual(CH.shuffleRoute({ out: "lay", r: "-", g: "a", b: "0", a: "depth.z" }), { "lay.g": "B:a", "lay.b": "0", "lay.a": "B:depth.z" });
    assert.deepEqual(CH.shuffleRoute({}), { r: "B:r", g: "B:g", b: "B:b", a: "B:a" });
    assert.deepEqual(CH.shuffleRoute({ route: { r: "A:g", "bad name": "B:r", g: "C:r", b: "1" } }), { r: "A:g", b: "1" });
    assert.deepEqual(CH.shuffleUpgrade({ g: "mask.a" }).in1, "mask");
    // A layer change keeps each wire in its place in the grid.
    const r0 = { r: "B:r", g: "A:g", a: "1" };
    assert.deepEqual(CH.shuffleRemap(r0, "B", ["r", "g", "b", "a"], ["depth.z"]), { r: "B:depth.z", g: "A:g", a: "1" });
    assert.deepEqual(CH.shuffleRemap(r0, "A", ["r", "g", "b", "a"], ["m.r", "m.g"]), { r: "B:r", g: "A:m.g", a: "1" });
    assert.deepEqual(CH.shuffleRemap(r0, "out", ["r", "g", "b", "a"], ["o.r", "o.g", "o.b"]), { "o.r": "B:r", "o.g": "A:g" });
    assert.deepEqual(CH.shuffleLayerChannels("depth", ["depth.z", "mask.a"]), ["depth.z"]);
    assert.deepEqual(CH.shuffleLayerChannels("new", []), ["new.r", "new.g", "new.b", "new.a"]);
    assert.deepEqual(CH.shuffleLayerChannels("none", []), []);
    // The render: A's green into red, white into alpha, B's blue kept, a layer of A's into an extra layer.
    const c = C.newComp({ width: 2, height: 1, fps: 24, frames: 1 });
    const b = C.addNode(c, C.makeNode(c, "constant", { color: [0.1, 0.2, 0.3, 0.4] }));
    const a = C.addNode(c, C.makeNode(c, "constant", { color: [0.5, 0.6, 0.7, 0.8] }));
    const sh = C.addNode(c, C.makeNode(c, "shuffle", { inputs: [b.id, a.id], in2: "rgba", out2: "keep", route: { r: "A:g", a: "1", "keep.a": "A:a", "keep.r": "B:r" } }));
    const res = C.renderNode(c, sh.id, 0, { scale: 1, source: () => null });
    assert.deepEqual(Array.from(res.data.slice(0, 4)).map((v) => +v.toFixed(3)), [0.48, 0.08, 0.12, 1]);   // constants are premultiplied
    assert.ok(Math.abs(res.ch["keep.a"][0] - 0.8) < 1e-6 && Math.abs(res.ch["keep.r"][1] - 0.04) < 1e-6);
    assert.deepEqual(C.channelsAt(c, sh.id), ["keep.a", "keep.r"]);
    // An older saved node comes in upgraded, its mask moved past input A.
    const { comp } = C.normalizeComp({ comp: 1, format: { width: 2, height: 1 }, nodes: [
        { id: "K", type: "constant" }, { id: "M", type: "constant" },
        { id: "S", type: "shuffle", out: "lay", r: "a", g: "-", b: "0", a: "1", inputs: ["K", "M"] }] });
    const s2 = comp.nodes.find((n) => n.id === "S");
    assert.deepEqual(s2.inputs, ["K", null, "M"]);
    assert.deepEqual(s2.route, { "lay.r": "B:a", "lay.b": "0", "lay.a": "1" });
    assert.equal(s2.out1, "lay"); assert.equal(s2.r, undefined);
    // ... and once upgraded it stays as it is.
    assert.deepEqual(C.normalizeComp(comp).comp.nodes.find((n) => n.id === "S").inputs, ["K", null, "M"]);
});

test("a chain drag carries every node upstream (Ctrl) or downstream (Shift) of the pressed one", () => {
    const c = C.newComp({ width: 64, height: 32, fps: 24, frames: 1 });
    const bg = c.nodes.find((n) => n.type === "constant"), out = c.nodes.find((n) => n.type === "output");
    const r = C.addNode(c, read(c, "a.png"));
    const b = C.addNode(c, C.makeNode(c, "blur", { inputs: [r.id] }));
    const m = C.addNode(c, C.makeNode(c, "merge", { inputs: [bg.id, b.id] }));
    out.inputs[0] = m.id;
    const lone = C.addNode(c, C.makeNode(c, "blur"));
    assert.deepEqual([...C.chainOf(c, [m.id], "up")].sort(), [bg.id, b.id, r.id].sort());
    assert.deepEqual([...C.chainOf(c, [b.id], "down")].sort(), [m.id, out.id].sort());
    assert.deepEqual([...C.chainOf(c, [r.id], "down")].sort(), [b.id, m.id, out.id].sort());
    assert.equal(C.chainOf(c, [lone.id], "up").size, 0);
    assert.ok(!C.chainOf(c, [m.id], "up").has(m.id), "the pressed node is not in its own chain");
});

test("viewEncode puts the sRGB curve on a transform that ends in linear Rec.709", () => {
    const img = { w: 1, h: 1, data: new Float32Array([0.18, 0.5, 0.04, 1]) };
    const same = (r, g, b) => [r, g, b];
    const plain = Array.from(C.viewEncode(img, new Uint8ClampedArray(4))).slice(0, 3);
    const curved = Array.from(C.viewEncode(img, new Uint8ClampedArray(4), { color: same, curve: true })).slice(0, 3);
    const straight = Array.from(C.viewEncode(img, new Uint8ClampedArray(4), { color: same })).slice(0, 3);
    assert.deepEqual(curved, plain, "linear 709 through the curve = the plain sRGB view");
    assert.deepEqual(straight, [46, 128, 10], "without curve the transform's values are display values");
});

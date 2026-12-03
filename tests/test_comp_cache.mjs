// node --test tests/test_comp_cache.mjs
// The Cache node (js/imageViewer_compCache.js, renderNode's ctx.hold in js/imageViewer_compModel.js).
import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../js/imageViewer_compModel.js";
import { createHoldStore, toHalf, fromHalf, packEntry, unpackEntry } from "../js/imageViewer_compCache.js";

const solid = (w, h, rgba) => { const p = C.blank(w, h); for (let i = 0; i < w * h * 4; i += 4) p.data.set(rgba, i); return p; };

/** Read -> Grade -> Cache -> Blur -> Output, 16 x 8. */
function graph() {
    const c = C.newComp({ width: 16, height: 8, fps: 24, frames: 10 });
    const r = C.addNode(c, C.makeNode(c, "read", { file: "plate.####.exr" }));
    const g = C.insertNode(c, "grade", r.id);
    const k = C.insertNode(c, "cache", g.id);
    const b = C.insertNode(c, "blur", k.id);
    C.connect(c, c.output, 0, b.id);
    return { c, r, g, k, b };
}

test("half floats come back within a half step, keep 0, 1, infinity and NaN", () => {
    const xs = new Float32Array([0, 1, -1, 0.5, 0.333333, 1e-3, 1e-6, 65504, 1e6, -Infinity, NaN, 2.71828, 1234.5]);
    const back = fromHalf(toHalf(xs));
    for (let i = 0; i < xs.length; i++) {
        const x = xs[i], y = back[i];
        if (Number.isNaN(x)) { assert.ok(Number.isNaN(y)); continue; }
        if (!Number.isFinite(x) || Math.abs(x) > 65504) { assert.equal(y, x > 0 ? Infinity : -Infinity); continue; }
        assert.ok(Math.abs(y - x) <= Math.max(Math.abs(x) / 2048, 6e-8), `${x} -> ${y}`);
    }
    assert.deepEqual([...fromHalf(toHalf(new Float32Array([0, 1, 0.5, 2])))], [0, 1, 0.5, 2]);
});

test("the store keeps within its budget, oldest use first, and counts frames per base", () => {
    const st = createHoldStore(64 * 1024 * 1024);
    const pic = (v) => ({ img: solid(512, 512, [v, v, v, 1]), ex: {} });   // 2 MB as half floats
    for (let f = 0; f < 40; f++) st.put(`b#${f}`, "b", f, pic(f / 40));
    assert.ok(st.bytes <= 64 * 1024 * 1024);
    assert.ok(st.frames("b").size < 40 && st.frames("b").size > 20);
    assert.ok(!st.has("b#0"), "the first frame went first");
    const got = st.get("b#39");
    assert.ok(Math.abs(got.img.data[0] - 39 / 40) < 1e-3);
    st.clear("b");
    assert.equal(st.size, 0);
    assert.equal(st.bytes, 0);
});

test("a packed frame unpacks to the same numbers, extra channels too", () => {
    const st = createHoldStore();
    const img = solid(5, 3, [0.25, 0.5, 0.75, 1]);
    img.bb = [0, 0, 5, 3];
    st.put("k#2", "k", 2, { img, ex: { "depth.z": new Float32Array(15).fill(3) } });
    const e = unpackEntry(packEntry(st.raw("k#2")).buffer, "k", 2);
    st.adopt("k#2", e);
    const got = st.get("k#2");
    assert.deepEqual([...got.img.data.slice(0, 4)], [0.25, 0.5, 0.75, 1]);
    assert.deepEqual(got.img.bb, [0, 0, 5, 3]);
    assert.equal(got.ex["depth.z"][7], 3);
    assert.equal(unpackEntry(new Uint8Array([1, 2, 3]).buffer, "k", 2), null);
});

test("a Cache node passes its input on and keeps it: the footage is not read again", () => {
    const { c, k, b } = graph();
    const hold = createHoldStore();
    let reads = 0;
    const ctx = () => ({ scale: 1, hold, source: () => { reads++; return solid(16, 8, [0.2, 0.4, 0.6, 1]); } });
    const plain = C.renderNode(c, c.output, 3, { scale: 1, source: () => solid(16, 8, [0.2, 0.4, 0.6, 1]) });
    const first = C.renderNode(c, c.output, 3, ctx());
    const n0 = reads;
    assert.ok(n0 >= 1);
    assert.deepEqual([...first.data], [...plain.data], "the first time it is the picture itself");
    assert.ok(hold.has(C.holdKey(c, k.id, 3, { scale: 1 }).key));
    // Now the frame needs no footage: sourceNeeds stops at the Cache node.
    const needs = C.sourceNeeds(c, c.output, 3, null, C.heldBy(c, { scale: 1, hold }));
    assert.deepEqual(needs.map((x) => [x.node.id, !!x.held]), [[k.id, true]]);
    const again = C.renderNode(c, c.output, 3, { scale: 1, hold, source: () => { reads++; return null; } });
    assert.equal(reads, n0, "not read again");
    for (let i = 0; i < plain.data.length; i++) assert.ok(Math.abs(again.data[i] - plain.data[i]) < 1e-3);
    // Below the node: kept. Above it: a new set of frames.
    C.nodeById(c, b.id).size = 9;
    assert.ok(C.heldBy(c, { scale: 1, hold })(C.nodeById(c, k.id), 3, null));
    const g = C.nodeById(c, C.nodeById(c, k.id).inputs[0]);
    const was = JSON.stringify(g);
    g.gain = 2;
    assert.ok(!C.heldBy(c, { scale: 1, hold })(C.nodeById(c, k.id), 3, null));
    // Its own settings do not: memory or disk keep the same frames.
    Object.assign(g, JSON.parse(was)); if (!("gain" in JSON.parse(was))) delete g.gain;
    C.nodeById(c, k.id).store = "disk";
    assert.ok(C.heldBy(c, { scale: 1, hold })(C.nodeById(c, k.id), 3, null));
});

test("a frame made without its footage, at another size, or held off is not kept", () => {
    const { c, k } = graph();
    const hold = createHoldStore();
    C.renderNode(c, c.output, 1, { scale: 1, hold, source: () => null });
    assert.equal(hold.size, 0, "no footage yet: not kept");
    C.renderNode(c, c.output, 1, { scale: 1, hold, holdPut: false, source: () => solid(16, 8, [1, 1, 1, 1]) });
    assert.equal(hold.size, 0, "holdPut false (the smaller picture while moving)");
    C.renderNode(c, c.output, 1, { scale: 0.5, hold, source: () => solid(8, 4, [1, 1, 1, 1]) });
    assert.equal(hold.size, 1);
    assert.ok(!hold.has(C.holdKey(c, k.id, 1, { scale: 1 }).key), "kept per scale");
    // Switched off: passes through, keeps nothing.
    C.nodeById(c, k.id).disable = true;
    C.renderNode(c, c.output, 2, { scale: 1, hold, source: () => solid(16, 8, [1, 1, 1, 1]) });
    assert.equal(hold.size, 1);
});

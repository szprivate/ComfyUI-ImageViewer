// imageViewer_keyInfinity.js and the Comp's paramAt reading it (Sebastian 2026-12-03: the Comp's Curve Editor works
// as the 3D space's, Pre / Post infinity too).
import test from "node:test";
import assert from "node:assert/strict";
import { infinityOf, setInfinity, keysBeyond } from "../js/imageViewer_keyInfinity.js";
import * as C from "../js/imageViewer_compModel.js";

const lin = (keys) => (f) => {
    let i = 0;
    while (i < keys.length - 2 && keys[i + 1].f <= f) i++;
    const a = keys[i], b = keys[i + 1];
    return a.v + ((b.v - a.v) * (f - a.f)) / (b.f - a.f);
};

test("constant is the default and setting it back removes the entry", () => {
    const n = {};
    assert.deepEqual(infinityOf(n, "x"), { pre: "constant", post: "constant" });
    setInfinity(n, "x", { post: "cycle" });
    assert.deepEqual(n.infinity, { x: { pre: "constant", post: "cycle" } });
    setInfinity(n, "x", { post: "constant" });
    assert.equal(n.infinity, undefined);
    setInfinity(n, "x", { pre: "nonsense", post: "linear" });
    assert.deepEqual(infinityOf(n, "x"), { pre: "constant", post: "linear" });
});

test("every mode outside the keys", () => {
    const keys = [{ f: 0, v: 0, ease: "linear" }, { f: 10, v: 5, ease: "linear" }];
    const at = (mode, f) => keysBeyond(keys, { pre: mode, post: mode }, f, lin(keys));
    assert.equal(at("cycle", 5), null);                 // inside: the keys say it
    assert.equal(at("constant", 15), null);
    assert.equal(at("linear", 15), 7.5);
    assert.equal(at("linear", -4), -2);
    assert.equal(at("cycle", 13), 1.5);
    assert.equal(at("cycle", -3), 3.5);
    assert.equal(at("offset", 13), 6.5);
    assert.equal(at("offset", -3), -1.5);
    assert.equal(at("oscillate", 13), 3.5);
    assert.equal(at("oscillate", 23), 1.5);
});

test("the comp's paramAt reads a node's infinity", () => {
    const n = { id: "Transform1", type: "transform", inputs: [null],
        tracks: { rotate: [{ f: 0, v: 0, ease: "linear" }, { f: 10, v: 30, ease: "linear" }] } };
    assert.equal(C.paramAt(n, "rotate", 20), 30);
    setInfinity(n, "rotate", { post: "offset" });
    assert.equal(C.paramAt(n, "rotate", 20), 60);
    setInfinity(n, "rotate", { post: "cycle" });
    assert.ok(Math.abs(C.paramAt(n, "rotate", 15) - 15) < 1e-9);
});

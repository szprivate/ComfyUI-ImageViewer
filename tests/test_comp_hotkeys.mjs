// The Comp graph's single-key node hotkeys (js/imageViewer_compHotkeys.js): node --test tests/test_comp_hotkeys.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as HK from "../js/imageViewer_compHotkeys.js";
import { NODE_TYPES } from "../js/imageViewer_compModel.js";

const key = (k, mods = {}) => Object.assign({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }, mods);

test("every hotkey names a node type that exists, and no key is used twice", () => {
    const seen = new Set();
    for (const r of HK.NODE_KEYS) {
        assert.ok(NODE_TYPES[r.type], r.type);
        const id = HK.keyLabel(r);
        assert.ok(!seen.has(id), "twice: " + id);
        seen.add(id);
    }
});

test("the common nodes are on their letters", () => {
    const want = { m: "merge", c: "colorcorrect", g: "grade", b: "blur", t: "transform", r: "read", w: "write", o: "roto", p: "paint" };
    for (const [k, t] of Object.entries(want)) assert.equal(HK.nodeTypeForKey(key(k), NODE_TYPES), t, k);
    // Shift gives the second of a letter; as printed, Shift makes it a capital.
    assert.equal(HK.nodeTypeForKey(key("R", { shiftKey: true }), NODE_TYPES), "reformat");
    assert.equal(HK.keyForType("reformat"), "Shift+R");
    assert.equal(HK.keyForType("merge"), "M");
    assert.equal(HK.keyForType("output"), "");
});

test("modifiers and the graph's own keys are left alone", () => {
    for (const m of ["ctrlKey", "metaKey", "altKey"]) assert.equal(HK.nodeTypeForKey(key("m", { [m]: true })), null, m);
    // A / Y (held gestures), D (disable), F (frame all), S (snap), Tab, the digits and Shift+B / Shift+G stay the graph's.
    for (const k of ["a", "y", "d", "f", "s", "1", "2", ".", "Tab", "Delete"]) assert.equal(HK.nodeTypeForKey(key(k)), null, k);
    for (const k of ["B", "G", "D"]) assert.equal(HK.nodeTypeForKey(key(k, { shiftKey: true })), null, "Shift+" + k);
    // A type missing from the table given is skipped.
    assert.equal(HK.nodeTypeForKey(key("m"), { grade: {} }), null);
});

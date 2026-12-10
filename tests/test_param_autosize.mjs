// The Parameters panel's multiline fields fit their text (imageViewer_paramAutoSize.js). Run: node --test tests/test_param_autosize.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { fitHeight, maxHeightFor, isManualResize, MIN_PX, MAX_PX } from "../js/imageViewer_paramAutoSize.js";

test("a field fits its text between the minimum and the cap", () => {
    assert.equal(fitHeight(0, 2), null);                 // not laid out yet
    assert.equal(fitHeight(20, 2), MIN_PX);              // one short line: the minimum
    assert.equal(fitHeight(150.4, 2), 153);              // borders added, rounded up
    assert.equal(fitHeight(5000, 2), MAX_PX);            // long prompt: capped, then it scrolls
    assert.equal(fitHeight(300, 2, { max: 200 }), 200);
});

test("the cap follows the panel's height but never goes under the minimum", () => {
    assert.equal(maxHeightFor(0), MAX_PX);               // hidden / unknown panel
    assert.equal(maxHeightFor(400), 280);                // 70 %
    assert.equal(maxHeightFor(2000), MAX_PX);
    assert.equal(maxHeightFor(50), MIN_PX);
});

test("only a real change of height under a press is a resize by hand", () => {
    assert.equal(isManualResize(100, 101), false);
    assert.equal(isManualResize(100, 140), true);
    assert.equal(isManualResize(0, 140), false);
});

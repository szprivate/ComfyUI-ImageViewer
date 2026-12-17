// node --test tests/test_view3d_backdrop.mjs
// The 3D view's background: grey (ComfyUI's colour), black or a gradient (imageViewer_view3dBackdrop.js).
import test from "node:test";
import assert from "node:assert/strict";
import * as B from "../js/imageViewer_view3dBackdrop.js";

test("a kept background reads as one of the three, grey by default", () => {
    assert.equal(B.cleanBackdrop("black"), "black");
    assert.equal(B.cleanBackdrop("Gradient"), "gradient");
    assert.equal(B.cleanBackdrop(undefined), "grey");
    assert.equal(B.cleanBackdrop("purple"), "grey");
});

test("the clear colour: ComfyUI's grey, black, the gradient's foot", () => {
    assert.equal(B.backdropClear("grey", "#303030"), "303030");
    assert.equal(B.backdropClear("black", "303030"), "000000");
    assert.equal(B.backdropClear("gradient", "303030"), B.GRADIENT_BOTTOM.slice(1));
});

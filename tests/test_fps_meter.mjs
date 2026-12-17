// The effective frame rate of the 3D info overlay (issue #379).
import test from "node:test";
import assert from "node:assert/strict";
import { makeFpsMeter, fpsLabel } from "../js/imageViewer_fpsMeter.js";

test("a steady 24 fps reads 24", () => {
    const m = makeFpsMeter();
    for (let i = 0; i < 60; i++) m.tick(i * (1000 / 24));
    assert.ok(Math.abs(m.fps() - 24) < 0.01);
});

test("frames that come late read lower, and a stop reads nothing", () => {
    const m = makeFpsMeter();
    for (let i = 0; i < 40; i++) m.tick(i * 80);
    assert.ok(Math.abs(m.fps() - 12.5) < 0.01);
    assert.equal(m.fps(40 * 80 + 5000), null, "nothing shown for seconds");
});

test("the label", () => {
    assert.equal(fpsLabel(23.84, 24), "Frame rate: 23.8 fps (24 set)");
    assert.equal(fpsLabel(null, 24), "Frame rate: - fps (24 set)");
});

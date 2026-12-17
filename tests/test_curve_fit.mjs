// What Fit frames in the Curve Editor and the Dope Sheet (issue #379).
import test from "node:test";
import assert from "node:assert/strict";
import { fitFrames, fitValues, MIN_FIT_FRAMES } from "../js/imageViewer_curveFit.js";

test("fit frames spans the keys with a little room", () => {
    const r = fitFrames([10, 40, 25]);
    assert.ok(r.f0 < 10 && r.f0 > 7);
    assert.ok(r.f1 > 40 && r.f1 < 43);
});

test("one key still gets room round it", () => {
    const r = fitFrames([12]);
    assert.ok(r.f1 - r.f0 >= MIN_FIT_FRAMES);
    assert.equal((r.f0 + r.f1) / 2, 12);
});

test("nothing to fit is null", () => {
    assert.equal(fitFrames([]), null);
    assert.equal(fitValues([NaN]), null);
});

test("fit values pads the band, a flat one gets a unit", () => {
    const r = fitValues([0, 10]);
    assert.ok(r.v0 < 0 && r.v1 > 10);
    const f = fitValues([3, 3]);
    assert.ok(f.v1 - f.v0 >= 1);
});

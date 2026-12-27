import { test } from "node:test";
import assert from "node:assert/strict";
import { engineSettings } from "../js/imageViewer_scene3d.js";
import { lensSettings, shutterFrames, renderExposure } from "../js/imageViewer_renderOptics.js";

test("saved camera aperture survives until the render overrides it", () => {
    const saved = { fStop: 4, focusDistance: 3 };
    assert.deepEqual(lensSettings(engineSettings(), saved), saved);
    assert.equal(lensSettings(engineSettings({ depthOfField: false }), saved), null);
    const lens = lensSettings(engineSettings({ depthOfField: true, apertureBlades: 2, apertureRotation: 90 }), saved);
    assert.equal(lens.apertureBlades, 0);
    assert.equal(lens.apertureRotation, Math.PI / 2);
    assert.equal(lens.fStop, 2.8);
});

test("shutter samples are centered in bins and held at the edges of a shot", () => {
    const opts = engineSettings({ motionBlur: true, shutterAngle: 180, temporalSamples: 2 });
    assert.deepEqual(shutterFrames(4, 10, opts), [3.875, 4.125]);
    assert.deepEqual(shutterFrames(4, 10, { ...opts, shutterPosition: 0 }), [4.125, 4.375]);
    assert.deepEqual(shutterFrames(4, 10, { ...opts, shutterPosition: 1 }), [3.625, 3.875]);
    assert.deepEqual(shutterFrames(0, 10, opts), [0, 0.125]);
    assert.deepEqual(shutterFrames(9, 10, opts), [8.875, 9]);
    assert.deepEqual(shutterFrames(4, 10, { ...opts, shutterAngle: 0 }), [4]);
});

test("motion exposure preserves color across transparent edges and restores the frame", async () => {
    let frame, pixels;
    const ctx = { clearRect() {}, drawImage() {}, putImageData(p) { pixels = p.data; },
        getImageData() { return { data: new Uint8ClampedArray(frame < 1 ? [255, 0, 0, 255] : [0, 0, 0, 0]) }; } };
    const view = { scene3d: { length: 4 }, applyFrame(f) { frame = f; },
        doc: { createElement: () => ({ getContext: () => ctx, decode() {}, toDataURL: () => "result" }) } };
    const options = engineSettings({ motionBlur: true, temporalSamples: 2 });
    await renderExposure(view, 1, 1, 1, options, f => { frame = f; return "png"; });
    assert.deepEqual([...pixels], [255, 0, 0, 128]);
    assert.equal(frame, 1);
    await assert.rejects(renderExposure(view, 1, 1, 1, options, f => { frame = f; throw Error("failed"); }));
    assert.equal(frame, 1);
});

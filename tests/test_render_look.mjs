// The renderers a 3D render offers, and how each one draws (Sebastian 2026-12-01: Clay as a renderer).
import test from "node:test";
import assert from "node:assert/strict";
import { RENDERERS, renderLook, renderSettings } from "../js/imageViewer_scene3d.js";

test("clay is one of the renderers and survives the settings", () => {
    assert.deepEqual(RENDERERS, ["raster", "clay", "pathtraced", "cycles", "eevee"]);
    assert.equal(renderSettings({ render: { renderer: "clay" } }).renderer, "clay");
    assert.equal(renderSettings({ render: { renderer: "nonsense" } }).renderer, "raster");
});

test("each renderer's look", () => {
    assert.deepEqual(renderLook({ renderer: "raster", shading: "original_wire" }), { traced: false, shading: "original_wire" });
    assert.deepEqual(renderLook({ renderer: "clay", shading: "original" }), { traced: false, shading: "clay" });
    assert.deepEqual(renderLook({ renderer: "clay", shading: "clay_wire" }), { traced: false, shading: "clay_wire" });
    assert.deepEqual(renderLook({ renderer: "pathtraced", shading: "clay" }), { traced: true, shading: "original" });
});

test("Blender engines preserve original materials and survive save settings", () => {
    for (const renderer of ["cycles", "eevee"]) {
        const settings = renderSettings({ render: { renderer, shading: "clay" } });
        assert.equal(settings.renderer, renderer);
        assert.deepEqual(renderLook(settings), { traced: false, shading: "original" });
    }
});

test("Blender sample limits and old EEVEE shots", () => {
    const old = renderSettings({ render: { renderer: "eevee", samples: 73 } });
    assert.equal(old.eeveeSamples, 73);
    const st = renderSettings({ render: { ...old, eeveeSamples: 2048, previewSamples: -2,
        adaptive: false, noiseThreshold: 0.003 } });
    assert.equal(st.samples, 73);
    assert.equal(st.eeveeSamples, 1024);
    assert.equal(st.previewSamples, 1);
    assert.equal(st.adaptive, false);
    assert.equal(st.noiseThreshold, 0.003);
    assert.deepEqual(renderSettings({ render: st }), st);
});

test("engine controls preserve independent settings and discard unknown properties", () => {
    const { engineSettings } = renderSettings({ render: { engineSettings: {
        transmissiveBounces: 7, transmission_bounces: 12, stableNoise: true, use_shadows: false,
        exposure: -100, gamma: NaN, seed: -2, custom: "ignored",
    } } });
    assert.equal(engineSettings.transmissiveBounces, 7);
    assert.equal(engineSettings.transmission_bounces, 12);
    assert.equal(engineSettings.exposure, -32);
    assert.equal(engineSettings.gamma, 1);
    assert.equal(engineSettings.seed, 0);
    assert.equal(engineSettings.stableNoise, true);
    assert.equal(engineSettings.use_shadows, false);
    assert.ok(!("custom" in engineSettings));
    assert.deepEqual(renderSettings({ render: { renderer: "eevee", engineSettings } }).engineSettings, engineSettings);
});

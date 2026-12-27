// The 3D space's five shading modes and how older values read (imageViewer_shadingModes.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { SHADING_MODES, cleanShading, hasWire, baseLook, shadingLabel, RENDER_SHADING, SHADING_CMDS,
         isShadingMode } from "../js/imageViewer_shadingModes.js";

test("the menu is exactly the eight modes, in order", () => {
    assert.deepEqual(SHADING_MODES.map(([, l]) => l),
        ["Standard", "Standard + Wireframe", "Clay", "Clay + Wireframe", "Wireframe", "Pathtracer", "Blender Cycles", "Blender EEVEE"]);
    assert.deepEqual(RENDER_SHADING.map(([v]) => v), ["original", "original_wire", "clay", "clay_wire", "wireframe"]);
    for (const [v] of SHADING_MODES) assert.ok(SHADING_CMDS[v], v);
});

test("older values read as the nearest mode", () => {
    assert.equal(cleanShading("original"), "original");
    assert.equal(cleanShading("normal"), "original");
    assert.equal(cleanShading("wireframe"), "wireframe");
    assert.equal(cleanShading("pathtraced"), "pathtraced");
    assert.equal(cleanShading("Clay + Wireframe"), "clay_wire");
    assert.equal(cleanShading("standard"), "original");
    assert.equal(cleanShading("standard_wire"), "original_wire");
    assert.equal(cleanShading("bogus"), "original");
    assert.equal(cleanShading("bogus", null), null);
    assert.equal(cleanShading(undefined, "clay"), "clay");
    // A render may still ask for the normals look; nothing else may.
    assert.equal(cleanShading("normal", "original", { render: true }), "normal");
    assert.ok(!isShadingMode("normal"));
});

test("a wire mode draws its base look with the edges over it", () => {
    assert.equal(baseLook("clay_wire"), "clay");
    assert.equal(baseLook("original_wire"), "original");
    assert.equal(baseLook("pathtraced"), "pathtraced");
    assert.ok(hasWire("clay_wire") && hasWire("original_wire"));
    assert.ok(!hasWire("clay") && !hasWire("pathtraced") && !hasWire("original") && !hasWire("wireframe"));
    assert.equal(baseLook("wireframe"), "wireframe");
    assert.equal(shadingLabel("clay_wire"), "Clay + Wireframe");
});

test("a scene's render settings saved with Normals read as Standard", async () => {
    const S = await import("../js/imageViewer_scene3d.js");
    assert.equal(S.renderSettings({ render: { shading: "wireframe" } }).shading, "wireframe");
    assert.equal(S.renderSettings({ render: { shading: "normal" } }).shading, "original");
    assert.equal(S.renderSettings({ render: { shading: "clay_wire" } }).shading, "clay_wire");
    // The tracer is the Renderer row, not a shading.
    assert.equal(S.renderSettings({ render: { shading: "pathtraced" } }).shading, "original");
});

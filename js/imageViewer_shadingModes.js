// The 3D space's shading modes. Pure: no DOM, no three.js (tests/test_shading_modes.mjs).
//
// As Sebastian listed them (2026-11-30): Standard (the scene's own
// materials), Standard + Wireframe, Clay (imageViewer_clayMatcap.js), Clay +
// Wireframe, plain Wireframe (asked back the same day) and Pathtracer
// (imageViewer_view3dPathTrace.js). A "+ Wireframe"
// mode draws the base look, then the meshes' edges over it
// (imageViewer_view3dWire.js).
//
// The values stay what they were where a mode stayed ("original", "clay",
// "wireframe", "pathtraced"), so settings, panes and scenes saved before still
// read. The look that went - Normals - is read as Standard (`cleanShading`). "normal" is still a look a render can
// ask for (the Render panel's normals pass), never one of the menu's.

export const SHADING_MODES = [
    ["original", "Standard"],
    ["original_wire", "Standard + Wireframe"],
    ["clay", "Clay"],
    ["clay_wire", "Clay + Wireframe"],
    ["wireframe", "Wireframe"],
    ["pathtraced", "Pathtracer"],
    ["cycles", "Blender Cycles"],
    ["eevee", "Blender EEVEE"],
];

const VALUES = SHADING_MODES.map(([v]) => v);

// Values written before the list was this one, and what they are read as.
export const OLD_SHADING = {
    normal: "original",
    normals: "original",
    wire: "wireframe",
    standard: "original",
    standard_wire: "original_wire",
    path_traced: "pathtraced",
    pathtracer: "pathtraced",
};

// Looks a render may ask for that the menu does not offer.
export const RENDER_ONLY_LOOKS = ["normal"];

/**
 * A kept or asked-for shading value made one of the modes; `fallback` when it
 * names none. `{render: true}` lets the render-only looks through.
 */
export function cleanShading(v, fallback = "original", { render = false } = {}) {
    if (typeof v !== "string") return fallback;
    const s = v.trim().toLowerCase().replace(/[\s+-]+/g, "_").replace(/_+/g, "_");
    if (VALUES.includes(s)) return s;
    if (render && RENDER_ONLY_LOOKS.includes(s)) return s;
    if (s === "standard_wireframe" || s === "original_wireframe") return "original_wire";
    if (s === "clay_wireframe") return "clay_wire";
    return OLD_SHADING[s] || fallback;
}

/** Is a mode one of the menu's (no migration)? */
export function isShadingMode(v) {
    return VALUES.includes(v);
}

/** Does a mode draw the edges over its look? */
export function hasWire(mode) {
    return mode === "original_wire" || mode === "clay_wire";
}

/** The material look under a mode: "original", "clay", "normal" or "pathtraced". */
export function baseLook(mode) {
    if (mode === "cycles" || mode === "eevee") return "original";
    if (mode === "original_wire") return "original";
    if (mode === "clay_wire") return "clay";
    return mode;
}

/** The label of a mode ("Clay + Wireframe"). */
export function shadingLabel(mode) {
    const hit = SHADING_MODES.find(([v]) => v === mode);
    return hit ? hit[1] : mode === "normal" ? "Normals" : String(mode || "");
}

/** The modes a render's Shading row offers: the raster ones (the tracer is the Renderer row). */
export const RENDER_SHADING = SHADING_MODES.filter(([v]) => v !== "pathtraced" && v !== "cycles" && v !== "eevee");

/** The keymap action of each mode (the menus show its key). */
export const SHADING_CMDS = {
    original: "View3DOriginal",
    original_wire: "View3DStandardWire",
    clay: "View3DClay",
    clay_wire: "View3DClayWire",
    wireframe: "View3DWireframe",
    pathtraced: "View3DPathtraced",
    cycles: "View3DCycles",
    eevee: "View3DEevee",
};

import { readCarRig, followCar, playDrive } from "./imageViewer_car.js";
// imageViewer_scene3d.js
// The previz scene: what a 3D tab holds when it is more than one model.
//
// Plain data and pure functions only — no three.js, no DOM. The view
// (imageViewer_model3d.js) builds three objects from this, the node stores it
// as JSON, and a scene file is exactly this shape. Keeping it separate is what
// makes the animation testable without a browser.
//
// A scene is { fps, length, items[], activeCamera }. Every item — model,
// camera or group — carries a static transform plus optional animation
// `tracks`. A track is a sorted list of keyframes { f, v, ease }: `f` is a
// frame number on the viewer's own timeline, `v` the value at that frame
// ([x,y,z], or a number for fov), and `ease` how it leaves that key ("smooth"
// or "linear"). A property with no track holds its static value for the whole
// shot.
//
// TANGENTS
// A key may also carry `ti` and `to`: the slope of the curve coming in and
// going out, in value-units per frame, shaped like `v` (three numbers, or one
// for fov). They are what the curve editor's handles set, and they are
// OPTIONAL — a key without them behaves exactly as its `ease` says, because
// the ease shapes are the same cubic with the tangents those words imply:
// "smooth" is flat at both ends, "linear" is the straight line between the
// keys, "hold" is not a curve at all; "auto" is a slope read off the keys on
// either side (imageViewer_autoTangent.js), worked out afresh whenever the
// curve is read, so it follows when a neighbour moves. So dragging a handle does not switch a
// scene into some other mode; it writes down the number the word was standing
// in for.
//
// TANGENT LENGTHS
// A key may also carry `wi` and `wo`: how long its incoming / outgoing handle
// is, in frames, shaped like `v` (null on an axis = the usual length). The usual
// length is a third of the segment, which is exactly the cubic above; a longer
// handle pulls the curve further along before it turns (a weighted Bezier in
// time and value). `free: true` on a key means its lengths are unlocked: the
// curve editor's handle drag then changes the length as well as the angle
// (Sebastian 2026-12-18). Locking again keeps the lengths it has.
//
// THE PIVOT
// `pivot` is the point rotation and scale happen about, in the item's own
// space. It is a channel like any other — keyable, and on the curve editor's
// list — and the transform it stands for is
//     T(position) · T(pivot) · R · S · T(-pivot)
// which is what every DCC means by one: move the pivot and the object stays
// where it is, then turns around somewhere else.
//
// FROZEN TRANSFORMS
// `offset`, when present, is a 4x4 matrix (16 numbers, three.js column-major
// order) that sits under everything above:
//     T(position) · T(pivot) · R · S · T(-pivot) · offset
// Freeze Transformations is what writes it. Maya bakes a frozen transform into
// the vertices; a previz item points at a file it must not rewrite, so the
// transform is kept here instead, and the channels go back to zero with the
// item exactly where it was. It is not a channel and never animates.
//
// CAMERAS
// A camera's `resolution` is the [width, height] of the picture it takes. Its
// `fov` is the vertical field of view of THAT picture — the gate — whatever
// shape the viewport happens to be.
//
// THE HIERARCHY
// `items` stays a flat list — it is what a JSON widget, an undo snapshot and a
// diff all want — and the tree is carried by one field: `parent`, the id of the
// item this one hangs under, or null at the top. A transform is LOCAL to that
// parent, exactly as in USD or any DCC, so moving a group moves what is inside
// it and a child's numbers stay the numbers you typed. (Changing an item's
// parent in the outliner rewrites its numbers so it stays put in the world —
// that is the mixin's job, _previzKeepWorld; nothing here moves anything.) A `group` item is a
// transform and nothing else: it draws no geometry and exists to hold others,
// which is what a USD Xform or an assembly comes in as.
//
// ANIMATION LAYERS
// A scene may carry `animLayers` (bottom first) above the item's own tracks,
// which are the BASE layer. Each layer is {id, name, mode: "additive" |
// "override", weight, mute, solo, lock, tracks: {weight: keys}} and an item's
// keys on it are `item.layerTracks[layerId][prop]`, shaped as `item.tracks`.
// `scene.activeLayer` (an id, or null for the base) is where keys go: every
// key-editing function below (track, setKeyframe, removeKeyframe, the
// tangents) works on the active layer of the scene the item is bound to
// (bindScene). Evaluation is explicit: evaluate() is the base alone,
// evaluateIn(scene, …) the whole stack (imageViewer_animLayers.js blends it).
//
// Nothing here walks the tree to place an item — the view parents three.js
// objects the same way and lets the engine compose the matrices.

import { WORLD_KINDS, readWorldItem, referenceSettings, walkSettings, worldInfo } from "./imageViewer_worldData.js";
import { readRigFields, tidyControlScale } from "./imageViewer_rigData.js";
import { readItemRef, readSceneLayers } from "./imageViewer_sceneLayers.js";
import { pruneConstraints, readConstraints, readWeightStatic, writeWeightStatic } from "./imageViewer_constraintData.js";
import { readDrivers } from "./imageViewer_rigDrivers.js";
import { readAim, readAimStatic, writeAimStatic } from "./imageViewer_cameraAim.js";
import { readUsdFields } from "./imageViewer_usdData.js";
import { validGraph } from "./imageViewer_shaderGraph.js";
import { cleanShade, SHADED_KINDS } from "./imageViewer_shadeData.js";
import { readCameraMask, readLensFields } from "./imageViewer_cameraLens.js";
import { readCameraDisplay } from "./imageViewer_cameraGlyph.js";
import { cleanMesh, meshFromPrimitive } from "./imageViewer_meshData.js";
import { segmentSlopes } from "./imageViewer_autoTangent.js";
import { cleanSubdiv, cleanUv } from "./imageViewer_meshModel.js";
import { cleanShading, RENDER_SHADING } from "./imageViewer_shadingModes.js";

/** The words a key's `ease` may be (see TANGENTS above). */
export const KEY_EASES = ["smooth", "linear", "hold", "auto"];

export const SCENE_VERSION = 1;
export const DEFAULT_RESOLUTION = [1920, 1080];

/** The picture a camera takes, as [width, height] — never missing, never zero. */
export function cameraResolution(item) {
    const r = item && Array.isArray(item.resolution) ? item.resolution : null;
    const ok = r && r.length === 2 && r.every((v) => Number.isFinite(Number(v)) && Number(v) >= 1);
    return ok ? r.map((v) => Math.round(Number(v))) : DEFAULT_RESOLUTION.slice();
}

// ── Render settings ───────────────────────────────────────────────────────────
// What the render dialog last used, kept on the scene so it travels with the
// workflow. `camera` is an item id, "" for the free view, or null for "the
// camera being looked through, else the first one"; `end` null is the last
// frame of the shot; `fps` null is the shot's own rate.
export const RENDER_FORMATS = ["mp4", "mov", "webm", "png"];
export const RENDERERS = ["raster", "clay", "pathtraced", "cycles", "eevee"];

/**
 * How a render draws with these settings: the shading the frames use, and whether they are
 * path traced. "clay" is a raster render in the Clay look, whatever the Shading row says
 * (Sebastian 2026-12-01: Clay as a renderer of its own); Clay + Wireframe stays Clay +
 * Wireframe.
 */
export function renderLook(s) {
    const r = s && s.renderer;
    if (r === "cycles" || r === "eevee") return { traced: false, shading: "original" };
    if (r === "pathtraced") return { traced: true, shading: "original" };
    if (r === "clay") return { traced: false, shading: s.shading === "clay_wire" ? "clay_wire" : "clay" };
    return { traced: false, shading: (s && s.shading) || "original" };
}
export const RENDER_DEFAULTS = {
    camera: null, useCameraRes: true, width: 1920, height: 1080, scale: 100,
    start: 0, end: null, fps: null,
    format: "mp4", quality: "high",
    shading: "original", background: "viewer", color: "#282828",
    aa: 2, grid: false, helpers: false, addNode: true,
    // "raster" (the viewport's look), "clay" (raster in the Clay look) or "pathtraced"
    // (imageViewer_view3dPathTrace.js),
    // with the samples per frame and bounces a traced frame takes.
    renderer: "raster", samples: 256, bounces: 6, eeveeSamples: 64, previewSamples: 16, adaptive: true, noiseThreshold: 0.01,
};

// The render dialog's starting point for a shot that has never been rendered,
// from Settings → ComfyUI Image Viewer. Only the look-and-output fields: range and
// camera belong to the shot.
const _RENDER_FACTORY = { ...RENDER_DEFAULTS };
export function setRenderDefaults(patch = {}) {
    Object.assign(RENDER_DEFAULTS, _RENDER_FACTORY);     // a bad value falls back to the factory's
    const merged = renderSettings({ render: { ..._RENDER_FACTORY, ...patch } });
    for (const k of ["format", "quality", "scale", "aa", "background", "color"]) RENDER_DEFAULTS[k] = merged[k];
}

// Keep engine-specific values when changing renderer. The same label can have
// different units or semantics in Cycles and three-gpu-pathtracer.
export const ENGINE_CONTROLS = [
    // renderer, section, property, label, default, min, max, step
    ["optics", "Depth of Field", "depthOfField", "Enable depth of field", false],
    ["optics", "Depth of Field", "focusDistance", "Focus distance", 5, 0.001, 1000000, 0.001],
    ["optics", "Depth of Field", "fStop", "F-stop", 2.8, 0.1, 128, 0.1],
    ["optics", "Depth of Field", "apertureBlades", "Blades (0 = round)", 0, 0, 16],
    ["optics", "Depth of Field", "apertureRotation", "Rotation (°)", 0, -180, 180, 0.1],
    ["optics", "Depth of Field", "apertureRatio", "Aperture ratio", 1, 0.01, 100, 0.01],
    ["optics", "Motion Blur", "motionBlur", "Enable motion blur", false],
    ["optics", "Motion Blur", "shutterAngle", "Shutter angle (°)", 180, 0, 360],
    ["optics", "Motion Blur", "shutterPosition", "Shutter position", 0.5, 0, 1, 0.5],
    ["optics", "Motion Blur", "temporalSamples", "Temporal samples", 4, 2, 32],
    ["cycles", "Sampling", "adaptive_min_samples", "Minimum samples", 0, 0, 1024],
    ["cycles", "Sampling", "seed", "Seed", 0, 0, 2147483647],
    ["cycles", "Light Paths", "diffuse_bounces", "Diffuse", 4, 0, 32],
    ["cycles", "Light Paths", "glossy_bounces", "Glossy", 4, 0, 32],
    ["cycles", "Light Paths", "transmission_bounces", "Transmission", 12, 0, 32],
    ["cycles", "Light Paths", "transparent_max_bounces", "Transparent", 8, 0, 32],
    ["cycles", "Light Paths", "volume_bounces", "Volume", 0, 0, 32],
    ["cycles", "Clamping", "sample_clamp_direct", "Direct light", 0, 0, 100000, 0.1],
    ["cycles", "Clamping", "sample_clamp_indirect", "Indirect light", 10, 0, 100000, 0.1],
    ["cycles", "Caustics", "blur_glossy", "Filter glossy", 1, 0, 10, 0.1],
    ["cycles", "Caustics", "caustics_reflective", "Reflective", true],
    ["cycles", "Caustics", "caustics_refractive", "Refractive", true],
    ["cycles", "Film", "filter_width", "Filter width (px)", 1.5, 0.01, 10, 0.01],
    ["cycles", "Film", "film_transparent_glass", "Transparent glass", false],
    ["cycles", "Film", "film_transparent_roughness", "Roughness limit", 0.1, 0, 1, 0.01],
    ["eevee", "Shadows", "use_shadows", "Shadows", true],
    ["eevee", "Shadows", "shadow_ray_count", "Rays", 1, 1, 4],
    ["eevee", "Shadows", "shadow_step_count", "Steps per ray", 6, 1, 16],
    ["eevee", "Shadows", "shadow_resolution_scale", "Resolution scale", 1, 0.01, 1, 0.01],
    ["eevee", "Ray Tracing", "use_raytracing", "Ray tracing (EEVEE Next)", false],
    ["eevee", "Volumes", "volumetric_samples", "Steps", 64, 1, 256],
    ["eevee", "Volumes", "use_volumetric_shadows", "Volumetric shadows", false],
    ["blender", "Color Management", "exposure", "Exposure (stops)", 0, -32, 32, 0.1],
    ["blender", "Color Management", "gamma", "Gamma", 1, 0.01, 5, 0.01],
    ["pathtraced", "Sampling", "stableNoise", "Stable noise", false],
    ["pathtraced", "Sampling", "multipleImportanceSampling", "Multiple importance sampling", true],
    ["pathtraced", "Light Paths", "transmissiveBounces", "Transmission", 10, 0, 32],
    ["pathtraced", "Light Paths", "filterGlossyFactor", "Filter glossy", 0.5, 0, 1, 0.01],
];

export function engineSettings(raw = {}) {
    const out = {};
    for (const [, , key, , fallback, min, max, step = 1] of ENGINE_CONTROLS) {
        const value = raw?.[key];
        if (typeof fallback === "boolean") out[key] = typeof value === "boolean" ? value : fallback;
        else out[key] = Number.isFinite(value)
            ? Math.min(max, Math.max(min, step === 1 ? Math.round(value) : value)) : fallback;
    }
    if (typeof raw?.depthOfField !== "boolean") out.depthOfField = null;
    if (out.apertureBlades < 3) out.apertureBlades = 0;
    return out;
}

/** The scene's render settings, every field present and sane. */
export function renderSettings(scene) {
    const raw = (scene && scene.render && typeof scene.render === "object") ? scene.render : {};
    const d = RENDER_DEFAULTS;
    const int = (v, lo, hi, dflt) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : dflt);
    const pick = (v, list, dflt) => (list.includes(v) ? v : dflt);
    return {
        camera: typeof raw.camera === "string" ? raw.camera : null,
        useCameraRes: raw.useCameraRes !== false,
        width: int(raw.width, 16, 8192, d.width),
        height: int(raw.height, 16, 8192, d.height),
        scale: int(raw.scale, 10, 400, d.scale),
        start: int(raw.start, 0, 99999, d.start),
        end: raw.end === null || raw.end === undefined ? null : int(raw.end, 0, 99999, null),
        fps: raw.fps === null || raw.fps === undefined || !(Number(raw.fps) > 0) ? null : Number(raw.fps),
        format: pick(raw.format, RENDER_FORMATS, d.format),
        quality: pick(raw.quality, ["high", "medium", "low"], d.quality),
        // What a MOV is written with (the viewer-wide rule: ProRes unless H.264 is picked).
        codec: pick(raw.codec, ["prores", "h264"], "prores"),
        // Normals / Wireframe from before the five modes read as Standard / Standard + Wireframe.
        shading: pick(cleanShading(raw.shading, d.shading), RENDER_SHADING.map(([v]) => v), d.shading),
        background: pick(raw.background, ["viewer", "color", "transparent"], d.background),
        color: typeof raw.color === "string" && /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color : d.color,
        aa: pick(Number(raw.aa), [1, 2, 4], d.aa),
        grid: !!raw.grid,
        helpers: !!raw.helpers,
        addNode: raw.addNode !== false,
        renderer: pick(raw.renderer, RENDERERS, d.renderer),
        engineSettings: engineSettings(raw.engineSettings),
        device: raw.device === "auto" ? "auto" : "cpu",
        denoise: !!raw.denoise,
        eeveeSamples: int(raw.eeveeSamples ?? (raw.renderer === "eevee" ? raw.samples : undefined), 1, 1024, d.eeveeSamples),
        previewSamples: int(raw.previewSamples, 1, 1024, d.previewSamples),
        adaptive: raw.adaptive !== false,
        noiseThreshold: Number.isFinite(raw.noiseThreshold) ? Math.min(1, Math.max(0, raw.noiseThreshold)) : d.noiseThreshold,
        samples: int(raw.samples, 1, 16384, d.samples),
        bounces: int(raw.bounces, 1, 32, d.bounces),
    };
}

/** A valid frozen-transform matrix, or null (none, or not 16 finite numbers). */
export function offsetOf(item) {
    const m = item && item.offset;
    return Array.isArray(m) && m.length === 16 && m.every((v) => Number.isFinite(Number(v)))
        ? m.map(Number) : null;
}
export const DEFAULT_FPS = 24;
export const DEFAULT_LENGTH = 120;

// What a NEW shot and a new camera start with — the DEFAULT_* above stay what a
// saved scene missing a field is read as. Set from Settings → ComfyUI Image Viewer
// (setNewSceneDefaults); this module itself stays free of ComfyUI.
const NEW_SCENE = { fps: DEFAULT_FPS, length: DEFAULT_LENGTH, resolution: DEFAULT_RESOLUTION.slice() };

export function setNewSceneDefaults({ fps, length, resolution } = {}) {
    NEW_SCENE.fps = Number(fps) > 0 ? Number(fps) : DEFAULT_FPS;
    NEW_SCENE.length = Number(length) >= 1 ? Math.round(Number(length)) : DEFAULT_LENGTH;
    NEW_SCENE.resolution = Array.isArray(resolution) && resolution.length === 2 && resolution.every((v) => v > 0)
        ? resolution.map((v) => Math.round(v)) : DEFAULT_RESOLUTION.slice();
}
export const TRACKS = ["position", "rotation", "scale", "pivot", "fov", "ortho", "ikfk", "space"];
// Channels that hold one number rather than [x, y, z]: a camera's field of
// view, an orthographic camera's width, an IK control's IK/FK blend and a
// control's space (imageViewer_rigData.js, imageViewer_rigExtras.js).
export const SCALAR_TRACKS = ["fov", "ortho", "ikfk", "space"];
const _isScalar = (prop) => SCALAR_TRACKS.includes(prop) || isExtraProp(prop);

// EXTRA TRACKS
// Channels other features hang on an item without this module knowing them:
// a constraint's weights ("cw:<constraint>:<target>", "ce:<constraint>",
// imageViewer_constraintData.js), and anything else spelled "<kind>:<name>".
// Every one is a single number, keyed like any other channel. Where its value
// lives when it is NOT animated is the owner's business: it registers a reader
// (and a writer) here, so this module never has to import it.
export function isExtraProp(prop) {
    return typeof prop === "string" && /^[A-Za-z][\w]*:[^|]+$/.test(prop);
}
const _staticReaders = [];
const _staticWriters = [];
/** fn(item, prop) -> the channel's static value, or undefined when it is not yours. */
export function addStaticReader(fn) { if (!_staticReaders.includes(fn)) _staticReaders.push(fn); }
/** fn(item, prop, value) -> true when it took the value. */
export function addStaticWriter(fn) { if (!_staticWriters.includes(fn)) _staticWriters.push(fn); }
// A constraint's weights (imageViewer_constraintData.js) are the first extra channels.
addStaticReader(readWeightStatic);
addStaticWriter(writeWeightStatic);
// A camera's look-at target, "aim:x" / "aim:y" / "aim:z" (imageViewer_cameraAim.js).
addStaticReader(readAimStatic);
addStaticWriter(writeAimStatic);
function _extraStatic(item, prop) {
    for (const fn of _staticReaders) {
        const v = fn(item, prop);
        if (v !== undefined) return v;
    }
    return 0;
}
/** Set a channel's value where it lives when it does not animate. */
export function setStaticValue(item, prop, value) {
    if (!item) return item;
    if (isExtraProp(prop)) {
        for (const fn of _staticWriters) if (fn(item, prop, value)) return item;
        return item;
    }
    item[prop] = Array.isArray(value) ? value.slice() : value;
    return item;
}
/** Every channel this item can have keys on: the fixed ones, then its extra ones. */
export function trackProps(item) {
    // (Also the extras keyed on the animation layer being edited.)
    const sets = [item && item.tracks, _readSet(item)].filter(Boolean);
    const extra = [...new Set(sets.flatMap((t) => Object.keys(t).filter(isExtraProp)))];
    return extra.length ? [...TRACKS, ...extra] : TRACKS;
}
export const setStatic = setStaticValue;
/** Whether `prop` names a channel that can carry keys. */
export function isTrackProp(prop) {
    return TRACKS.includes(prop) || isExtraProp(prop);
}

// The rig's own extra channels (imageViewer_rigExtras.js):
//   "attr:<name>"  a custom attribute of a rig control (item.attrs[name] = { value, min, max })
//   "bs:<morph>"   a blendshape (morph target) weight of a model (item.blendshapes[morph] = 0..1)
// The rig's own extra channels: custom attributes and blendshape weights.
/** The range a rig extra channel is held to. */
export function extraRange(item, prop) {
    if (prop.startsWith("bs:")) return [0, 1];
    const a = prop.startsWith("attr:") && item && item.attrs && item.attrs[prop.slice(5)];
    return [a && Number.isFinite(a.min) ? a.min : -Infinity, a && Number.isFinite(a.max) ? a.max : Infinity];
}
addStaticReader((item, prop) => {
    if (prop.startsWith("attr:")) {
        const a = item.attrs && item.attrs[prop.slice(5)];
        return a && Number.isFinite(a.value) ? a.value : 0;
    }
    if (prop.startsWith("bs:")) {
        const w = item.blendshapes && item.blendshapes[prop.slice(3)];
        return Number.isFinite(w) ? w : 0;
    }
    return undefined;
});
addStaticWriter((item, prop, value) => {
    if (!prop.startsWith("attr:") && !prop.startsWith("bs:")) return false;
    const [lo, hi] = extraRange(item, prop);
    const v = Math.max(lo, Math.min(hi, Number(value) || 0));
    if (prop.startsWith("attr:")) {
        const name = prop.slice(5);
        if (!item.attrs) item.attrs = {};
        item.attrs[name] = { ...(item.attrs[name] || {}), value: v };
    } else {
        if (!item.blendshapes) item.blendshapes = {};
        item.blendshapes[prop.slice(3)] = v;
    }
    return true;
});

// Blocking shapes the viewer can make on its own — no file, no loader. Each is
// built at unit size and placed by its transform, so the gizmo's scale handles
// are also its size handles. `scale` is the default the item is created with.
export const PRIMITIVES = [
    { type: "box",      label: "Box",      scale: [1, 1, 1] },
    { type: "sphere",   label: "Sphere",   scale: [1, 1, 1] },
    { type: "plane",    label: "Plane",    scale: [10, 1, 10] },   // lies flat, as a floor
    { type: "cylinder", label: "Cylinder", scale: [1, 1, 1] },
    { type: "cone",     label: "Cone",     scale: [1, 1, 1] },
    { type: "torus",    label: "Torus",    scale: [1, 1, 1] },
];

const PRIMITIVE_TYPES = new Set(PRIMITIVES.map((p) => p.type));
export const DEFAULT_COLOR = "#9a9a9a";

let _seq = 0;

export function newId(prefix = "i") {
    _seq += 1;
    return `${prefix}${Date.now().toString(36)}${_seq.toString(36)}`;
}

/** An empty transform others hang under: a USD Xform, or a folder you made. */
export function makeGroupItem(name) {
    return {
        id: newId("g"),
        kind: "group",
        name: name || "Group",
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
        pivot: [0, 0, 0],
        visible: true,
        tracks: {},
        parent: null,
    };
}

/**
 * A locator (a null): a transform with nothing in it, drawn as a cross in the
 * view - to aim at, to parent to, to key, to hang things under. It is a group
 * with `locator: {size}` (the cross's half length, in scene units), so it
 * saves, parents, keys and exports (a USD Xform) as a group does.
 */
export const LOCATOR_MAX = 1e6;

export function locatorSize(item) {
    const v = item && item.locator ? Number(item.locator.size) : NaN;
    return Number.isFinite(v) && v > 0 ? Math.min(LOCATOR_MAX, v) : 1;
}

export const isLocator = (item) => !!(item && item.kind === "group" && item.locator);

export function makeLocatorItem(name, size = 1) {
    const item = makeGroupItem(name || "Locator");
    item.id = newId("l");
    item.locator = { size: locatorSize({ locator: { size } }) };
    return item;
}

export function makeScene(patch = {}) {
    const scene = {
        version: SCENE_VERSION,
        fps: NEW_SCENE.fps,
        length: NEW_SCENE.length,
        items: [],
        activeCamera: null,      // item id, or null for the free camera
        // Whether the length above was chosen rather than defaulted. A model's
        // own clip may stretch a shot nobody has set a length for; once it has
        // been set — here, or by a stage that carries a range — it stands.
        lengthSet: false,
        ...patch,
    };
    // A scene nobody filled starts with the default view cameras; one read from
    // somewhere brings its items and is seeded in parseScene instead.
    if (!("items" in patch)) seedDefaultCameras(scene);
    return scene;
}

/** What File > Import takes, and what Comp's SceneFile opens as a model (imageViewer_comp3dEngine.js). */
export const MODEL_IMPORT_EXTS = [".glb", ".gltf", ".fbx", ".obj", ".stl", ".ply", ".usd", ".usda", ".usdc", ".usdz", ".abc",
    ".spz", ".splat", ".ksplat", ".sog"];

export function makeModelItem(src, name) {
    return {
        id: newId("m"),
        kind: "model",
        name: name || (src && (src.name || src.filename)) || "model",
        src: src || null,
        position: [0, 0, 0],
        rotation: [0, 0, 0],     // degrees, XYZ order
        scale: [1, 1, 1],
        pivot: [0, 0, 0],
        visible: true,
        tracks: {},
        parent: null,
    };
}

/**
 * NEW THINGS COME IN AT THE WORLD ORIGIN, standing on the grid, their pivot at
 * the origin (Sebastian 2026-11-12: a plane came in a few units up, because new
 * shapes and planes landed at the orbit centre, which is a model's middle
 * after Frame all). A shape or picture whose geometry is centred - a box, a
 * sphere, a card - is lifted onto the grid by its `offset` (the frozen
 * transform under everything, see FROZEN TRANSFORMS above), so its translate
 * reads 0 0 0, its pivot is the middle of its base, and scaling grows it up
 * from the floor. The Channel Box does not call that offset "frozen".
 */
export const GROUND_LIFT = 0.5;

export function groundOffset() {
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, GROUND_LIFT, 0, 1];
}

/** Whether an item's offset is only the lift a new item came in with. */
export function isGroundOffset(item) {
    const m = offsetOf(item);
    if (!m) return false;
    const g = groundOffset();
    return m.every((v, i) => Math.abs(v - g[i]) < 1e-9);
}

/**
 * An editable polygon mesh (imageViewer_meshData.js): its vertices and faces
 * live in the item itself, packed, so it saves, undoes and goes to USD with
 * the scene. `smooth` draws it with vertex normals instead of flat faces.
 */
export function makeMeshItem(mesh, name = "Mesh") {
    return {
        id: newId("pm"),
        kind: "mesh",
        name,
        mesh: cleanMesh(mesh) || cleanMesh(meshFromPrimitive("box")),
        color: DEFAULT_COLOR,
        smooth: false,
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
        pivot: [0, 0, 0],
        visible: true,
        tracks: {},
        parent: null,
    };
}

/** A built-in shape made an editable mesh in place: same id, transform, offset, colour and keys. */
export function primitiveToMesh(item) {
    if (!item || item.kind !== "primitive") return false;
    const type = (item.primitive && item.primitive.type) || "box";
    item.kind = "mesh";
    item.mesh = cleanMesh(meshFromPrimitive(type));
    item.smooth = type === "sphere" || type === "torus";
    delete item.primitive;
    return true;
}

export function makePrimitiveItem(type, name) {
    const spec = PRIMITIVES.find((p) => p.type === type) || PRIMITIVES[0];
    const item = {
        id: newId("p"),
        kind: "primitive",
        name: name || spec.label,
        primitive: { type: spec.type },
        color: DEFAULT_COLOR,
        position: [0, 0, 0],     // at the origin; a solid stands on the grid (groundOffset)
        rotation: [0, 0, 0],
        scale: spec.scale.slice(),
        pivot: [0, 0, 0],
        visible: true,
        tracks: {},
        parent: null,
    };
    if (spec.type !== "plane") item.offset = groundOffset();
    return item;
}

/**
 * A picture standing in the scene: a card showing an image.
 *
 * It is a scene item like any other — moved, parented, keyed — and its
 * geometry is a unit-height card whose width comes from the picture, so a
 * scale of 1 means "one unit tall". Parent one to a camera and it becomes
 * that camera's backplate; stand one behind the set and it is a matte
 * painting; put one beside the model and it is the reference you are
 * matching.
 */
export function makeImagePlaneItem(src, name) {
    return {
        id: newId("ip"),
        kind: "imageplane",
        name: name || (src && (src.name || src.filename)) || "Image plane",
        src: src || null,
        plane: { opacity: 1, lit: false, doubleSided: true },
        // Standing on the grid with its pivot at the middle of its lower edge,
        // on the origin: turning it about Y spins it in place, scaling grows
        // it up from the floor (groundOffset).
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
        pivot: [0, 0, 0],
        offset: groundOffset(),
        visible: true,
        tracks: {},
        parent: null,
    };
}

/** An image plane's own settings, every field present and sane. */
export function planeSettings(item) {
    const raw = (item && item.plane && typeof item.plane === "object") ? item.plane : {};
    const opacity = Number(raw.opacity);
    return {
        opacity: Number.isFinite(opacity) ? Math.min(1, Math.max(0, opacity)) : 1,
        lit: !!raw.lit,
        doubleSided: raw.doubleSided !== false,
        // Frames the plane's film or plate starts later (a negative one: earlier); whole frames.
        offset: Number.isFinite(Number(raw.offset)) ? Math.round(Number(raw.offset)) : 0,
    };
}

/** What an image plane's Path row shows: its file's path, or the ComfyUI file it names. */
export function planePath(item) {
    const src = item && item.src;
    if (!src) return "";
    if (src.path) return String(src.path);
    if (src.filename) return [src.type || "output", src.subfolder, src.filename].filter(Boolean).join("/");
    return "";
}

export function makeCameraItem(name, patch = {}) {
    return {
        id: newId("c"),
        kind: "camera",
        name: name || "Camera",
        position: [5, 5, 5],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
        fov: 35,
        resolution: NEW_SCENE.resolution.slice(),
        pivot: [0, 0, 0],
        visible: true,
        tracks: {},
        parent: null,
        ...patch,
    };
}

// ── The default view cameras ─────────────────────────────────────────────────
// The main perspective view's camera is a NORMAL scene camera (Sebastian
// 2026-11-22): every scene starts with it, the Outliner lists it (hidden, as
// view furniture), USD keeps it, and navigating the view moves it like any
// other camera. The `view` flag says which view an item is the default camera
// of; nothing else is special about it - it keys, parents, renames and deletes
// like any camera. The extra perspective views keep cameras of their own in
// the viewer until one is chosen for them (imageViewer_view3dPanes.js).
export const DEFAULT_VIEW_CAMERAS = [
    { view: "persp", name: "Perspective", from: [1, 0.55, 1] },
    // The flat views, as the panes have always laid them out (dir: where the
    // view stands, up: which way is up in it). Orthographic scene cameras like
    // any other (Sebastian 2026-11-22). A new scene gets these four (Sebastian
    // 2026-11-25: "perspective, top, front, right").
    { view: "top", name: "Top", from: [0, 1, 0], up: [0, 0, -1] },
    { view: "front", name: "Front", from: [0, 0, 1], up: [0, 1, 0] },
    { view: "right", name: "Right", from: [1, 0, 0], up: [0, 1, 0] },
];

// The three flat views no scene is seeded with any more. A pane can still be
// turned to them (the axes gizmo does it) and an older scene may hold their
// default cameras, which stay recognised; panes use these as the layout.
export const EXTRA_FLAT_VIEWS = [
    { view: "bottom", name: "Bottom", from: [0, -1, 0], up: [0, 0, 1] },
    { view: "back", name: "Back", from: [0, 0, -1], up: [0, 1, 0] },
    { view: "left", name: "Left", from: [-1, 0, 0], up: [0, 1, 0] },
];
const ALL_VIEW_SPECS = [...DEFAULT_VIEW_CAMERAS, ...EXTRA_FLAT_VIEWS];

/** The item that is the default camera of view `view`, or null. */
export function defaultViewCamera(scene, view) {
    return (scene && scene.items || []).find((it) => it && it.kind === "camera" && it.view === view) || null;
}

const _norm3 = (v) => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
};

/**
 * The rotation (degrees, XYZ order, as an item's rotation) that makes a camera
 * at `pos` look at `target` with +Y up. The same numbers three's lookAt would
 * leave behind, worked out here so this module stays free of three.
 */
export function lookRotation(pos, target, up = [0, 1, 0]) {
    const z = _norm3([pos[0] - target[0], pos[1] - target[1], pos[2] - target[2]]);
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    let x = cross(up, z);
    if (Math.hypot(x[0], x[1], x[2]) < 1e-9) x = cross([0, 0, 1], z);   // straight up or down
    x = _norm3(x);
    const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    const D = 180 / Math.PI;
    // Euler XYZ out of the matrix whose columns are x, y, z (three's order).
    return [Math.atan2(-z[1], z[2]) * D, Math.asin(Math.min(1, Math.max(-1, z[0]))) * D,
            Math.atan2(-y[0], x[0]) * D];
}

/** A default view camera, framed on an empty scene from its own side. Hidden:
 *  it is the view's furniture, not content - the Outliner's eye shows it off
 *  until somebody wants it in the shot. A flat view's camera is orthographic
 *  and stands far off, since its distance does not scale what it sees. */
export function makeDefaultViewCamera(spec) {
    const center = [0, 1, 0];
    const dir = _norm3(spec.from);
    const ortho = !!spec.up;
    const reach = ortho ? 100 : 2 * 2.4;      // the empty scene's box, as the panes frame it
    const position = [center[0] + dir[0] * reach, center[1] + dir[1] * reach, center[2] + dir[2] * reach];
    return makeCameraItem(spec.name, {
        position, rotation: lookRotation(position, center, spec.up || [0, 1, 0]),
        view: spec.view, visible: false,
        ...(ortho ? { projection: "orthographic", ortho: 4 } : {}),
    });
}

/** Whether `item` still stands exactly where its default view camera was seeded. */
export function untouchedDefaultViewCamera(item) {
    const spec = ALL_VIEW_SPECS.find((s) => s.view === (item && item.view));
    if (!spec) return false;
    const seeded = makeDefaultViewCamera(spec);
    const close = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6);
    return close(item.position || [], seeded.position) && close(item.rotation || [], seeded.rotation)
        && Math.abs(Number(item.ortho || 0) - Number(seeded.ortho || 0)) < 1e-6;
}

/**
 * Give the scene the default view cameras it lacks - a new scene all four, an
 * older or imported one the ones missing. They come in LAST, after everything
 * the scene already holds: what somebody put in a scene is its content, the
 * view cameras are its furniture.
 */
export function seedDefaultCameras(scene) {
    if (!scene) return scene;
    const have = new Set((scene.items || []).map((it) => (it && it.view) || ""));
    const add = DEFAULT_VIEW_CAMERAS.filter((s) => !have.has(s.view)).map(makeDefaultViewCamera);
    if (add.length) scene.items = [...(scene.items || []), ...add];
    return scene;
}

/**
 * Whether the scene holds nothing but its default view cameras - what "an empty
 * scene" means since every scene is seeded with them (2026-11-22). The first
 * model into such a scene is what the view should frame; testing
 * `items.length === 0` never held any more, so a Mixamo character dropped in
 * stayed unframed, 100x too big around the camera (Sebastian 2026-12-06).
 */
export function isEmptyScene(scene) {
    return !(scene && scene.items || []).some((it) => it && !(it.kind === "camera" && it.view));
}

export function itemById(scene, id) {
    if (!scene || !id) return null;
    return (scene.items || []).find((it) => it && it.id === id) || null;
}

export function cameras(scene) {
    return (scene.items || []).filter((it) => it && it.kind === "camera");
}

export function models(scene) {
    return (scene.items || []).filter((it) => it && it.kind === "model");
}

/** Everything that is drawn: loaded files and built-in shapes alike. */
export function geometry(scene) {
    return (scene.items || []).filter((it) => it && it.kind !== "camera" && it.kind !== "group");
}

export function groups(scene) {
    return (scene.items || []).filter((it) => it && it.kind === "group");
}

/** The items hanging directly under `id` (or at the top, for null), in order. */
export function childrenOf(scene, id) {
    return (scene.items || []).filter((it) => it && (it.parent || null) === (id || null));
}

/** Everything under `id`, at any depth — what deleting a group takes with it. */
export function descendantsOf(scene, id) {
    const out = [];
    const walk = (parentId) => {
        for (const child of childrenOf(scene, parentId)) {
            out.push(child);
            walk(child.id);
        }
    };
    walk(id);
    return out;
}

/** How deep an item sits, for the outliner's indent. */
export function depthOf(scene, item) {
    let depth = 0;
    let node = item;
    const seen = new Set();
    while (node && node.parent && !seen.has(node.id)) {
        seen.add(node.id);
        node = itemById(scene, node.parent);
        if (node) depth += 1;
    }
    return depth;
}

/**
 * May `id` be moved under `parentId`? Not into itself, and not into its own
 * descendants — that would cut the branch off the tree and lose it.
 */
export function canParent(scene, id, parentId) {
    if (!id || id === parentId) return false;
    if (!parentId) return true;
    const target = itemById(scene, parentId);
    if (!target) return false;
    let node = target;
    const seen = new Set();
    while (node && !seen.has(node.id)) {
        if (node.id === id) return false;
        seen.add(node.id);
        node = node.parent ? itemById(scene, node.parent) : null;
    }
    return true;
}

/**
 * Put `id` under `parentId` (null for the top), keeping the flat list in tree
 * order: an item sits directly after its parent, ahead of the next branch. The
 * order matters — the outliner reads the list as it stands, and so does an
 * export.
 */
export function setParent(scene, id, parentId) {
    const item = itemById(scene, id);
    if (!item || !canParent(scene, id, parentId)) return false;
    item.parent = parentId || null;
    const moving = [item, ...descendantsOf(scene, id)];
    const rest = (scene.items || []).filter((it) => !moving.includes(it));
    const at = parentId ? rest.findIndex((it) => it.id === parentId) + 1 : rest.length;
    rest.splice(at, 0, ...moving);
    scene.items = rest;
    return true;
}

/**
 * Put `id` under `parentId` (null for the top) and among its new siblings
 * just before `beforeId` — or last, when `beforeId` is null or isn't one of
 * them. Its descendants come along. The flat list stays in tree order, so
 * the outliner, an export and a reload all see the same order.
 */
export function moveItem(scene, id, parentId, beforeId = null) {
    const item = itemById(scene, id);
    if (!item || !canParent(scene, id, parentId)) return false;
    const moving = [item, ...descendantsOf(scene, id)];
    if (beforeId && moving.some((it) => it.id === beforeId)) return false;
    item.parent = parentId || null;
    const rest = (scene.items || []).filter((it) => !moving.includes(it));
    const before = beforeId ? rest.find((it) => it.id === beforeId) : null;
    let at;
    if (before && (before.parent || null) === (parentId || null)) {
        at = rest.indexOf(before);
    } else if (parentId) {
        // Last child: after the parent and everything already under it.
        const tail = [itemById(scene, parentId), ...descendantsOf(scene, parentId)]
            .filter((it) => rest.includes(it));
        at = Math.max(...tail.map((it) => rest.indexOf(it))) + 1;
    } else {
        at = rest.length;
    }
    rest.splice(at, 0, ...moving);
    scene.items = rest;
    return true;
}

/** A name no other item carries, so the outliner never shows two the same. */
export function uniqueName(scene, wanted, exceptId = null) {
    // `exceptId` is the item being renamed: its own current name is not in
    // the way, or keeping a name would turn "Box" into "Box 2".
    const taken = new Set((scene.items || [])
        .filter((it) => it.id !== exceptId).map((it) => it.name));
    if (!taken.has(wanted)) return wanted;
    const base = wanted.replace(/\s+\d+$/, "");
    for (let n = 2; ; n++) {
        const candidate = `${base} ${n}`;
        if (!taken.has(candidate)) return candidate;
    }
}

// ── Keyframes ────────────────────────────────────────────────────────────────

const _clone = (v) => (Array.isArray(v) ? v.slice() : v);

/** Read one component of a key's value or tangent — vec3 or a lone number. */
export function componentOf(value, axis) {
    return Array.isArray(value) ? value[axis] : value;
}

/** Write one component back, in whatever shape the value has. */
function _withComponent(value, axis, x) {
    if (!Array.isArray(value)) return x;
    const out = value.slice();
    out[axis] = x;
    return out;
}

// ── One component of a key (Sebastian 2026-12-17, issue #371) ──────────────
//
// A key holds every axis of its property (one key, [x, y, z]). A key can lose
// some of them: `skip` lists the axes it holds NO key on (its `v` there is
// only what the curve passes through, for readers that do not know `skip`),
// `axEase` gives an axis an ease of its own ([e0, e1, e2], null = the key's),
// and a hand-set handle `ti` / `to` may be null on an axis (that axis's handle
// follows the ease). Each axis is then its own curve through the keys that
// hold it: `axisKeys(keys, axis)` is that curve's key list in the plain shape
// every evaluator reads. Keys without any of these evaluate as before.

/** Whether a key holds `axis`. */
export function keyHasAxis(k, axis) {
    return !(k && Array.isArray(k.skip) && k.skip.includes(axis));
}

/** The axes a key holds: [0] for a lone number, else the ones not skipped. */
export function keyAxes(k) {
    const n = k && Array.isArray(k.v) ? k.v.length : 1;
    const out = [];
    for (let a = 0; a < n; a++) if (keyHasAxis(k, a)) out.push(a);
    return out;
}

/** The ease `axis` of a key moves with. */
export function keyAxisEase(k, axis) {
    const e = k && Array.isArray(k.axEase) ? k.axEase[axis] : null;
    return KEY_EASES.includes(e) ? e : (k && k.ease) || "smooth";
}

/** A key's per-axis handle fields: slopes (`ti` / `to`) and lengths in frames (`wi` / `wo`). */
const HANDLE_FIELDS = ["ti", "to", "wi", "wo"];

const _holesIn = (t) => Array.isArray(t) && t.some((x) => x === null || x === undefined);

/** Whether a key list needs reading axis by axis (any key holds part of its axes, or eases / handles by axis). */
export function keysSplitByAxis(keys) {
    return Array.isArray(keys) && keys.some((k) => k && (Array.isArray(k.skip) || Array.isArray(k.axEase) || _holesIn(k.ti) || _holesIn(k.to) || _holesIn(k.wi) || _holesIn(k.wo)));
}

/** One axis's own curve: the keys holding it, each with that axis's ease and handles, in the plain shape. */
export function axisKeys(keys, axis) {
    const out = [];
    for (const k of Array.isArray(keys) ? keys : []) {
        if (!k || !keyHasAxis(k, axis)) continue;
        const c = { ...k };
        delete c.skip;
        delete c.axEase;
        c.ease = keyAxisEase(k, axis);
        for (const side of HANDLE_FIELDS) {
            if (!Array.isArray(k[side])) continue;
            const t = k[side][axis];
            // This axis's handle only, on every place: a hole left for another axis made the copy
            // look split again, and reading it recursed without end (the view went black).
            if (t === null || t === undefined) delete c[side];
            else c[side] = k[side].map(() => t);
        }
        out.push(c);
    }
    return out;
}

/** A key copied deep enough to edit (its arrays its own). */
function _keyCopy(k) {
    const c = { ...k };
    for (const f of ["v", ...HANDLE_FIELDS, "skip", "axEase"]) if (Array.isArray(k[f])) c[f] = k[f].slice();
    return c;
}

/** Tidy a key list after axes were taken out: keys holding no axis go, empty fields go, `v` on a skipped axis follows the curve. */
function _tidyAxes(list, prop) {
    const out = list.filter((k) => keyAxes(k).length > 0);
    for (const k of out) {
        if (Array.isArray(k.skip)) {
            k.skip = [...new Set(k.skip)].sort((a, b) => a - b);
            if (!k.skip.length) delete k.skip;
        }
        if (Array.isArray(k.axEase)) {
            k.axEase = k.axEase.map((e, a) => (KEY_EASES.includes(e) && e !== k.ease && keyHasAxis(k, a) ? e : null));
            if (k.axEase.every((e) => e === null)) delete k.axEase;
        }
        for (const side of HANDLE_FIELDS) {
            if (Array.isArray(k[side]) && k[side].every((x) => x === null || x === undefined)) delete k[side];
        }
    }
    out.sort((a, b) => a.f - b.f);
    // What the curve passes through where a key holds no key: read by anything that does not know `skip`.
    for (const k of out) {
        if (!Array.isArray(k.skip) || !Array.isArray(k.v)) continue;
        for (const a of k.skip) {
            const own = axisKeys(out, a);
            if (own.length) k.v[a] = componentOf(keysValueAt(own, prop, k.f, k.v), a);
        }
    }
    return out;
}

/** A key list tidied after hand edits of `skip` / `axEase` / per-axis handles (a copy). */
export function tidyKeyAxes(keys, prop) {
    return _tidyAxes((Array.isArray(keys) ? keys : []).map(_keyCopy), prop);
}

/**
 * The key list with `axes` taken out of the key at `frame` (the key goes when it
 * holds none after). A copy; the list given is not changed.
 */
export function dropKeyAxes(keys, frame, axes, prop) {
    const f = Math.round(frame);
    const list = (Array.isArray(keys) ? keys : []).map(_keyCopy);
    const k = list.find((x) => x.f === f);
    if (!k) return list;
    const take = new Set(axes);
    if (!Array.isArray(k.v) || keyAxes(k).every((a) => take.has(a))) return _tidyAxes(list.filter((x) => x !== k), prop);
    k.skip = [...(k.skip || []), ...[...take].filter((a) => a < k.v.length)];
    for (const side of HANDLE_FIELDS) if (Array.isArray(k[side])) for (const a of take) k[side][a] = null;
    return _tidyAxes(list, prop);
}

/**
 * Move keys in time (`df` frames) and value (`dv` on the moved axes), axis by axis.
 * `moves` maps a key's frame to the axes that move. A key whose every held axis
 * moves moves whole (as before); one that moves only some of them is split: the
 * moved axes become a key of their own at the new frame and the rest stays. A
 * moved piece landing on a key merges into it when that key does not hold those
 * axes; landing on one that does gives null (the move does not fit). A copy.
 */
export function shiftKeyAxes(keys, moves, df, dv = 0, prop) {
    const list = (Array.isArray(keys) ? keys : []).map(_keyCopy);
    const pieces = [];
    for (const [frame, axesIn] of moves) {
        const k = list.find((x) => x.f === frame);
        if (!k) continue;
        const axes = axesIn instanceof Set ? axesIn : new Set(axesIn);
        const held = keyAxes(k);
        const moving = held.filter((a) => axes.has(a));
        if (!moving.length) continue;
        let piece;
        if (moving.length === held.length || !Array.isArray(k.v)) {
            list.splice(list.indexOf(k), 1);
            piece = k;
        } else {
            piece = _keyCopy(k);
            piece.skip = [...(k.skip || []), ...held.filter((a) => !axes.has(a))];
            k.skip = [...(k.skip || []), ...moving];
            for (const side of HANDLE_FIELDS) {
                if (Array.isArray(k[side])) for (const a of moving) k[side][a] = null;
                if (Array.isArray(piece[side])) for (const a of piece.skip) piece[side][a] = null;
            }
        }
        piece.f = frame + df;
        if (dv) {
            if (Array.isArray(piece.v)) for (const a of moving) piece.v[a] = Number(piece.v[a]) + dv;
            else piece.v = Number(piece.v) + dv;
        }
        pieces.push({ piece, moving });
    }
    for (const { piece, moving } of pieces) {
        const host = list.find((x) => x.f === piece.f);
        if (!host) { list.push(piece); continue; }
        if (!Array.isArray(host.v) || moving.some((a) => keyHasAxis(host, a))) return null;
        const eases = host.v.map((_, a) => keyAxisEase(host, a));
        for (const a of moving) {
            host.v[a] = piece.v[a];
            eases[a] = keyAxisEase(piece, a);
            for (const side of HANDLE_FIELDS) {
                const t = Array.isArray(piece[side]) ? piece[side][a] : null;
                if (t !== null && t !== undefined) {
                    if (!Array.isArray(host[side])) host[side] = host.v.map(() => null);
                    host[side][a] = t;
                } else if (Array.isArray(host[side])) host[side][a] = null;
            }
        }
        host.skip = (host.skip || []).filter((a) => !moving.includes(a));
        host.axEase = eases;
    }
    return _tidyAxes(list, prop);
}

/**
 * Give `axes` of the key at `frame` an ease of their own; their hand-set handles
 * go. The whole key's ease when it covers every axis the key holds. A copy.
 */
export function setKeyAxesEase(keys, frame, axes, ease, prop) {
    const list = (Array.isArray(keys) ? keys : []).map(_keyCopy);
    const k = list.find((x) => x.f === Math.round(frame));
    if (!k || !KEY_EASES.includes(ease)) return list;
    const take = new Set(axes);
    if (!Array.isArray(k.v) || keyAxes(k).every((a) => take.has(a))) {
        k.ease = ease;
        delete k.axEase;
        delete k.ti;
        delete k.to;
        delete k.wi;
        delete k.wo;
        return _tidyAxes(list, prop);
    }
    k.axEase = k.v.map((_, a) => (take.has(a) ? ease : keyAxisEase(k, a)));
    for (const side of HANDLE_FIELDS) if (Array.isArray(k[side])) for (const a of take) k[side][a] = null;
    return _tidyAxes(list, prop);
}

// ── Which layer an edit goes to ─────────────────────────────────────────────

// Items know their scene only through this map (bindScene), so a scene without
// layers costs nothing and a stray item edits its base keys, as it always did.
const _SCENE_OF = new WeakMap();

/** Tell the key-editing functions which scene (and so which active layer) each item is in. */
export function bindScene(scene) {
    if (scene && Array.isArray(scene.items)) for (const it of scene.items) if (it && typeof it === "object") _SCENE_OF.set(it, scene);
    return scene;
}

export function sceneOf(item) {
    return (item && _SCENE_OF.get(item)) || null;
}

/** The layer keys of `scene` go to (null = the base). */
export function activeLayerOf(scene) {
    if (!scene || !scene.activeLayer || !Array.isArray(scene.animLayers)) return null;
    return scene.animLayers.find((l) => l.id === scene.activeLayer) || null;
}

/** The layer an item's key edits go to: its scene's active layer, or null for the base. */
export function editLayer(item) {
    return activeLayerOf(sceneOf(item));
}

/** The track set edits of this item read: the active layer's keys, else its own. */
function _readSet(item) {
    if (!item) return null;
    const layer = editLayer(item);
    if (!layer) return item.tracks || null;
    return (item.layerTracks && item.layerTracks[layer.id]) || null;
}

/** The track set an edit writes into, made when missing; null when the active layer is locked. */
function _writeSet(item) {
    if (!item) return null;
    const layer = editLayer(item);
    if (!layer) {
        if (!item.tracks) item.tracks = {};
        return item.tracks;
    }
    if (layer.lock) return null;
    if (!item.layerTracks) item.layerTracks = {};
    if (!item.layerTracks[layer.id]) item.layerTracks[layer.id] = {};
    return item.layerTracks[layer.id];
}

/** Whether a key edit of this item would be refused (its active layer is locked). */
export function editLocked(item) {
    const layer = editLayer(item);
    return !!(layer && layer.lock);
}

/** Keyframes of one property on the layer being edited, oldest first. Never null. */
export function track(item, prop) {
    // Extra channels (constraint weights, …) are read by their owners from the
    // base: they stay there whatever layer is edited.
    const set = isExtraProp(prop) ? (item && item.tracks) : _readSet(item);
    const t = set && set[prop];
    return Array.isArray(t) ? t : [];
}

/** Keyframes of one property on the base layer, whatever layer is being edited. */
export function baseTrack(item, prop) {
    const t = item && item.tracks && item.tracks[prop];
    return Array.isArray(t) ? t : [];
}

/** Replace a whole track on the layer being edited (an empty list drops it). */
export function setTrack(item, prop, keys) {
    const set = isExtraProp(prop) ? (item.tracks || (item.tracks = {})) : _writeSet(item);
    if (!set) return item;
    if (Array.isArray(keys) && keys.length) set[prop] = keys.slice().sort((a, b) => a.f - b.f);
    else delete set[prop];
    return item;
}

export function isAnimated(item, prop) {
    return track(item, prop).length > 0;
}

/** Every frame this item has a key on (on the layer being edited), sorted, without duplicates. */
export function keyframeFrames(item) {
    const out = new Set();
    for (const prop of trackProps(item)) for (const k of track(item, prop)) out.add(k.f);
    return [...out].sort((a, b) => a - b);
}

/** Every frame any of `items` has a key on (on the layer being edited), sorted, without duplicates. */
export function keyframesOfItems(items) {
    const out = new Set();
    for (const item of items || []) if (item) for (const f of keyframeFrames(item)) out.add(f);
    return [...out].sort((a, b) => a - b);
}

/** Every frame this item has a key on, on ANY layer (the base, every layer). */
export function allKeyframeFrames(item) {
    const out = new Set();
    const sets = [item && item.tracks, ...Object.values((item && item.layerTracks) || {})];
    for (const set of sets) {
        if (!set) continue;
        for (const prop of Object.keys(set)) for (const k of Array.isArray(set[prop]) ? set[prop] : []) out.add(k.f);
    }
    return [...out].sort((a, b) => a - b);
}

/**
 * Put a key on `prop` at `frame`. Replacing an existing key at that frame keeps
 * its easing unless a new one is given. Returns the scene item for chaining.
 */
export function setKeyframe(item, prop, frame, value, ease) {
    if (!item || !(TRACKS.includes(prop) || isExtraProp(prop))) return item;
    const f = Math.round(frame);
    const set = isExtraProp(prop) ? (item.tracks || (item.tracks = {})) : _writeSet(item);
    if (!set) return item;          // a locked layer takes no keys
    const list = Array.isArray(set[prop]) ? set[prop] : [];
    const at = list.findIndex((k) => k.f === f);
    const key = { f, v: _clone(value), ease: ease || (at >= 0 ? list[at].ease : "smooth") };
    // Moving a key keeps the shape its handles were given; only the editor's
    // tangent drag rewrites those.
    if (at >= 0 && list[at].ti !== undefined) key.ti = _clone(list[at].ti);
    if (at >= 0 && list[at].to !== undefined) key.to = _clone(list[at].to);
    if (at >= 0 && list[at].wi !== undefined) key.wi = _clone(list[at].wi);
    if (at >= 0 && list[at].wo !== undefined) key.wo = _clone(list[at].wo);
    if (at >= 0 && list[at].free) key.free = true;
    if (at >= 0) list[at] = key;
    else list.push(key);
    list.sort((a, b) => a.f - b.f);
    set[prop] = list;
    return item;
}

/**
 * Set one component of a key's tangent.
 *
 * `side` is "in" or "out". Handles are unified unless `broken` says otherwise:
 * a curve with a kink in it is something you ask for, not something a drag
 * gives you by accident.
 */
export function setTangent(item, prop, frame, axis, slope, { side = "out", broken = false } = {}) {
    if (editLocked(item)) return null;
    const key = track(item, prop).find((k) => k.f === Math.round(frame));
    if (!key) return null;
    const blank = Array.isArray(key.v) ? key.v.map(() => 0) : 0;
    const put = (which) => {
        const base = key[which] !== undefined ? key[which] : _clone(blank);
        key[which] = _withComponent(base, axis, slope);
    };
    put(side === "in" ? "ti" : "to");
    if (!broken) put(side === "in" ? "to" : "ti");
    return key;
}

/** Back to what the key's ease says — the handles stop being hand-set. */
export function clearTangents(item, prop, frame) {
    if (editLocked(item)) return null;
    const key = track(item, prop).find((k) => k.f === Math.round(frame));
    if (!key) return null;
    delete key.ti;
    delete key.to;
    delete key.wi;
    delete key.wo;
    return key;
}

/**
 * Set how long one side of a key's handle is, in frames (one component; the
 * lengths of the two sides are their own even when the angles are unified).
 * Held to the segment on that side, so the curve never runs back in time.
 */
export function setTangentLength(item, prop, frame, axis, frames, side = "out") {
    if (editLocked(item)) return null;
    const keys = track(item, prop);
    const i = keys.findIndex((k) => k.f === Math.round(frame));
    if (i < 0) return null;
    const key = keys[i];
    const other = side === "in" ? keys[i - 1] : keys[i + 1];
    const span = other ? Math.abs(key.f - other.f) : 0;
    if (!(span > 0)) return null;
    const w = Math.max(span * MIN_LENGTH_SHARE, Math.min(span, Math.abs(Number(frames)) || 0));
    const which = side === "in" ? "wi" : "wo";
    if (Array.isArray(key.v)) {
        const base = Array.isArray(key[which]) ? key[which].slice() : key.v.map(() => null);
        base[axis] = w;
        key[which] = base;
    } else key[which] = w;
    return key;
}

/**
 * How long one side of a key's handle is, in frames: its own length, else the
 * usual third of the segment on that side (0 where there is no segment).
 */
export function tangentLengthAt(item, prop, frame, axis, side = "out") {
    let keys = track(item, prop);
    if (keysSplitByAxis(keys)) keys = axisKeys(keys, axis);
    const i = keys.findIndex((k) => k.f === Math.round(frame));
    if (i < 0) return 0;
    const other = side === "in" ? keys[i - 1] : keys[i + 1];
    if (!other) return 0;
    const span = Math.abs(keys[i].f - other.f);
    const own = _lengthOf(keys[i][side === "in" ? "wi" : "wo"], axis);
    return own === null ? span / 3 : Math.max(span * MIN_LENGTH_SHARE, Math.min(span, own));
}

/** Whether one side of a key has a handle length of its own. */
export function hasTangentLength(item, prop, frame, axis, side = "out") {
    const key = track(item, prop).find((k) => k.f === Math.round(frame));
    return !!key && _lengthOf(key[side === "in" ? "wi" : "wo"], axis) !== null;
}

/** Whether a key's handle lengths are unlocked (a drag changes them). */
export function tangentsFree(item, prop, frame) {
    const key = track(item, prop).find((k) => k.f === Math.round(frame));
    return !!(key && key.free);
}

/** Unlock (`free` true) or lock a key's handle lengths. Locking keeps the lengths it has. */
export function setTangentsFree(item, prop, frame, free) {
    if (editLocked(item)) return null;
    const key = track(item, prop).find((k) => k.f === Math.round(frame));
    if (!key) return null;
    if (free) key.free = true;
    else delete key.free;
    return key;
}

/** The shortest handle, as a share of its segment. */
const MIN_LENGTH_SHARE = 0.01;

/** One component of a handle length, or null when it has none. */
function _lengthOf(w, axis) {
    if (w === undefined || w === null) return null;
    const x = Array.isArray(w) ? w[axis] : w;
    return x === null || x === undefined || !Number.isFinite(Number(x)) ? null : Number(x);
}

/**
 * The slope a key actually has on one side, hand-set or implied by its ease.
 * What the editor draws its handles from.
 */
export function tangentAt(item, prop, frame, axis, side = "out") {
    return _keysTangent(track(item, prop), frame, axis, side, prop);
}

/** tangentAt on a key list of its own (the base's, for infinity, whatever layer is edited). */
function _keysTangent(keys, frame, axis, side = "out", prop) {
    if (keysSplitByAxis(keys)) keys = axisKeys(keys, axis);
    const i = keys.findIndex((k) => k.f === Math.round(frame));
    if (i < 0) return 0;
    const key = keys[i];
    const own = side === "in" ? key.ti : key.to;
    if (own !== undefined) return componentOf(own, axis);
    // Implied: read it off the segment this side of the key.
    const other = side === "in" ? keys[i - 1] : keys[i + 1];
    if (!other) return 0;
    const j = side === "in" ? i - 1 : i;
    const [m0, m1] = segmentSlopes(keys, j, (k) => componentOf(k.v, axis),
        (ease) => _autoSlope(ease, componentOf(keys[j].v, axis), componentOf(keys[j + 1].v, axis), keys[j + 1].f - keys[j].f),
        prop === "rotation" ? _angleDelta : undefined);
    return side === "in" ? m1 : m0;
}

/** Drop the key at `frame` (all properties when `prop` is omitted). */
export function removeKeyframe(item, frame, prop) {
    if (!item) return item;
    const f = Math.round(frame);
    for (const p of prop ? [prop] : trackProps(item)) {
        // Extra channels live on the base; the rest on the layer being edited.
        const set = isExtraProp(p) ? item.tracks : (_readSet(item) ? _writeSet(item) : null);
        const list = set && set[p];
        if (!Array.isArray(list)) continue;
        const left = list.filter((k) => k.f !== f);
        if (left.length) set[p] = left;
        else delete set[p];
    }
    return item;
}

/** Forget an item's animation, leaving it wherever it is at `frame`. */
export function clearTracks(item, frame) {
    if (!item) return item;
    if (frame !== undefined) {
        // Where it is on screen, every layer counted.
        const at = evaluateIn(sceneOf(item), item, frame);
        item.position = at.position;
        item.rotation = at.rotation;
        item.scale = at.scale;
        if (item.kind === "camera") item.fov = at.fov;
    }
    item.tracks = {};
    delete item.layerTracks;
    return item;
}

// Ease shapes the segment AFTER a key: "linear" holds a constant speed,
// "smooth" (the default) eases out of it and into the next, and "hold" keeps
// the value until the next key, for stepped moves.
//
// Written as the tangents each word means, so one cubic draws every case and a
// hand-set handle is the same curve with a different number in it:
//   smooth → flat at both ends (which IS smoothstep)
//   linear → the straight line's own slope at both ends
function _autoSlope(ease, from, to, span) {
    if (ease === "linear" && span > 0) return (to - from) / span;
    return 0;
}

/**
 * One component of a segment, as a cubic Hermite.
 * `t` is 0..1 across the segment; the tangents are in value-units per frame,
 * so they are scaled by the segment's length to become the Hermite's.
 */
function _hermite(p0, p1, m0, m1, t, span) {
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * p0
         + (t3 - 2 * t2 + t) * span * m0
         + (-2 * t3 + 3 * t2) * p1
         + (t3 - t2) * span * m1;
}

/**
 * One component of a segment whose handles have lengths of their own: a cubic
 * Bezier in time and value, from (0, p0) over (w0, p0 + m0 w0) and
 * (span - w1, p1 - m1 w1) to (span, p1), read at `local` frames into the
 * segment. Each length is held to (0, span], which keeps time running forward;
 * a third of the span on both sides is the plain cubic Hermite. Its twin is
 * auto_tangent.weighted_segment.
 */
export function weightedSegment(p0, p1, m0, m1, w0, w1, local, span) {
    if (!(span > 0)) return p0;
    w0 = Math.max(span * MIN_LENGTH_SHARE, Math.min(span, Math.abs(w0)));
    w1 = Math.max(span * MIN_LENGTH_SHARE, Math.min(span, Math.abs(w1)));
    const x1 = w0, x2 = span - w1;
    const xAt = (u) => { const v = 1 - u; return 3 * v * v * u * x1 + 3 * v * u * u * x2 + u * u * u * span; };
    const x = Math.max(0, Math.min(span, local));
    let lo = 0, hi = 1, u = x / span;
    for (let n = 0; n < 60; n++) {
        const at = xAt(u);
        if (Math.abs(at - x) < 1e-9 * span) break;
        if (at < x) lo = u; else hi = u;
        u = (lo + hi) / 2;
    }
    const v = 1 - u;
    const y1 = p0 + m0 * w0, y2 = p1 - m1 * w1;
    return v * v * v * p0 + 3 * v * v * u * y1 + 3 * v * u * u * y2 + u * u * u * p1;
}

// Rotations are kept in degrees, and two keys 350° apart really mean 10° the
// other way. Without this a turn would spin the long way round.
function _angleDelta(a, b) {
    let d = (b - a) % 360;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    return d;
}

function _lerpAngle(a, b, t) {
    return a + _angleDelta(a, b) * t;
}

function _lerp(a, b, t, angles) {
    if (Array.isArray(a) && Array.isArray(b)) {
        return a.map((v, i) => (angles ? _lerpAngle(v, b[i], t) : v + (b[i] - v) * t));
    }
    return a + (b - a) * t;
}

// ── Before the first key and after the last ("infinity") ──────────────────────
//
// What a track does outside its keys is set per item and property:
// `item.infinity = { position: { pre: "constant", post: "cycle" }, ... }`.
// A missing entry is "constant" - the value of the end key, which is what
// every scene written before this did. The other words are the usual ones:
//   linear    - goes on along the end key's tangent
//   cycle     - the keys over again, end to end
//   offset    - cycles, each turn starting where the last one ended
//               (a walk that keeps walking)
//   oscillate - forwards, then backwards, then forwards
// It applies to the BASE layer's keys (an animation layer's curve holds its ends).
export const INFINITY_MODES = ["constant", "linear", "cycle", "offset", "oscillate"];

/** `{ pre, post }` of one property, "constant" where nothing is set. */
export function infinityOf(item, prop) {
    const own = item && item.infinity && item.infinity[prop];
    const pick = (m) => (INFINITY_MODES.includes(m) ? m : "constant");
    return { pre: pick(own && own.pre), post: pick(own && own.post) };
}

/** Set one or both sides; back at constant / constant the entry goes. */
export function setInfinity(item, prop, patch = {}) {
    if (!item || !TRACKS.includes(prop)) return item;
    const next = { ...infinityOf(item, prop) };
    for (const side of ["pre", "post"]) {
        if (patch[side] !== undefined) next[side] = INFINITY_MODES.includes(patch[side]) ? patch[side] : "constant";
    }
    if (!item.infinity) item.infinity = {};
    if (next.pre === "constant" && next.post === "constant") delete item.infinity[prop];
    else item.infinity[prop] = next;
    if (!Object.keys(item.infinity).length) delete item.infinity;
    return item;
}

/** Does any property of this item go on past its keys? (Baking then needs the whole shot.) */
export function hasInfinity(item) {
    return TRACKS.some((p) => {
        const inf = infinityOf(item, p);
        return baseTrack(item, p).length > 1 && (inf.pre !== "constant" || inf.post !== "constant");
    });
}

const _addV = (a, b, k) => (Array.isArray(a) ? a.map((x, i) => x + componentOf(b, i) * k) : a + b * k);
const _subV = (a, b) => (Array.isArray(a) ? a.map((x, i) => x - componentOf(b, i)) : a - b);

/** `frame` outside the (base) keys, read through the infinity mode. Null when the keys say it. */
function _beyond(item, prop, keys, frame) {
    const first = keys[0], last = keys[keys.length - 1];
    const before = frame < first.f;
    if (!before && frame <= last.f) return null;
    const mode = infinityOf(item, prop)[before ? "pre" : "post"];
    const span = last.f - first.f;
    if (mode === "constant" || span <= 0) return null;
    if (mode === "linear") {
        const end = before ? first : last;
        const side = before ? "out" : "in";
        const slope = Array.isArray(end.v)
            ? end.v.map((_, a) => _keysTangent(keys, end.f, a, side))
            : _keysTangent(keys, end.f, 0, side);
        return _addV(_clone(end.v), slope, frame - end.f);
    }
    const rel = frame - first.f;
    const turns = Math.floor(rel / span);
    let local = rel - turns * span;                  // 0..span
    if (mode === "oscillate" && (((turns % 2) + 2) % 2) === 1) local = span - local;
    const v = _inside(item, prop, keys, first.f + local);
    if (mode !== "offset") return v;
    // Each turn starts where the one before it ended.
    return _addV(v, _subV(last.v, first.v), turns);
}

/** The item's own (static) value of a property: what it holds without keys. */
export function staticValue(item, prop) {
    // A scene written before pivots existed simply has none, which is the
    // same thing as one at the origin.
    return prop === "fov" ? (item.fov ?? 35)
         : prop === "ikfk" ? (item.ikfk ?? 1)
         : prop === "space" ? (item.space ?? 0)
         : prop === "pivot" ? _clone(item.pivot || [0, 0, 0])
         : isExtraProp(prop) ? _extraStatic(item, prop)
         : _clone(item[prop]);
}

/** The value of one property at `frame` on the BASE layer, animated or not. */
export function valueAt(item, prop, frame) {
    const keys = baseTrack(item, prop);
    // Keys holding only some axes: every axis its own curve (and its own ends for infinity).
    if (keysSplitByAxis(keys) && Array.isArray(keys[0].v)) {
        return keys[0].v.map((_, a) => componentOf(_valueOfKeys(item, prop, axisKeys(keys, a), frame), a));
    }
    return _valueOfKeys(item, prop, keys, frame);
}

function _valueOfKeys(item, prop, keys, frame) {
    if (keys.length > 1) {
        const out = _beyond(item, prop, keys, frame);
        // The IK / FK blend stays a blend however far a line runs on.
        if (out !== null) return prop === "ikfk" ? Math.max(0, Math.min(1, out)) : out;
    }
    return _inside(item, prop, keys, frame);
}

/** valueAt without the infinity: what the keys themselves say. */
function _inside(item, prop, keys, frame) {
    return keysValueAt(keys, prop, frame, staticValue(item, prop));
}

/**
 * The value of the layer being edited at `frame`: the base's for the base, a
 * layer's own curve for a layer (its offset on an additive one). What the curve
 * editor draws.
 */
export function editValueAt(item, prop, frame) {
    const layer = editLayer(item);
    if (!layer) return valueAt(item, prop, frame);
    const rest = layer.mode === "additive" ? layerIdentity(prop, item) : valueAt(item, prop, frame);
    return keysValueAt(track(item, prop), prop, frame, rest);
}

/** What an additive layer adds when it holds nothing: zero, or 1 for scale. */
export function layerIdentity(prop, item) {
    if (prop === "scale") return [1, 1, 1];
    if (_isScalar(prop)) return 0;
    const v = item ? staticValue(item, prop) : null;
    return Array.isArray(v) ? v.map(() => 0) : [0, 0, 0];
}

/** A key list's value at `frame` — the curve itself; `stat` when there are no keys. */
export function keysValueAt(keys, prop, frame, stat) {
    keys = Array.isArray(keys) ? keys : [];
    if (keys.length && keysSplitByAxis(keys) && Array.isArray(keys[0].v)) {
        return keys[0].v.map((_, a) => componentOf(keysValueAt(axisKeys(keys, a), prop, frame,
            Array.isArray(stat) ? stat : keys[0].v), a));
    }
    if (keys.length === 0) return _clone(stat);
    if (frame <= keys[0].f) return _clone(keys[0].v);
    const last = keys[keys.length - 1];
    if (frame >= last.f) return _clone(last.v);
    let i = 0;
    while (i < keys.length - 1 && keys[i + 1].f <= frame) i++;
    const a = keys[i], b = keys[i + 1];
    const span = b.f - a.f;
    if (a.ease === "hold" || span <= 0) return _clone(a.v);
    const t = (frame - a.f) / span;
    const angles = prop === "rotation";
    const each = (axis) => {
        const p0 = componentOf(a.v, axis);
        // The short way round for angles: the segment is drawn to the nearer
        // turn, so 350° to 10° is 20° rather than 340°.
        const p1 = angles ? p0 + _angleDelta(p0, componentOf(b.v, axis))
                          : componentOf(b.v, axis);
        let m0, m1;
        if (a.to === undefined || b.ti === undefined) {
            [m0, m1] = segmentSlopes(keys, i, (k) => componentOf(k.v, axis),
                (ease) => _autoSlope(ease, p0, p1, span), angles ? _angleDelta : undefined);
        }
        if (a.to !== undefined) m0 = componentOf(a.to, axis);
        if (b.ti !== undefined) m1 = componentOf(b.ti, axis);
        const w0 = _lengthOf(a.wo, axis), w1 = _lengthOf(b.wi, axis);
        if (w0 === null && w1 === null) return _hermite(p0, p1, m0, m1, t, span);
        return weightedSegment(p0, p1, m0, m1, w0 === null ? span / 3 : w0, w1 === null ? span / 3 : w1, frame - a.f, span);
    };
    return Array.isArray(a.v) ? a.v.map((_, axis) => each(axis)) : each(0);
}

/** Everything the view needs to place one item at `frame`. */
export function evaluate(item, frame) {
    const at = {
        position: valueAt(item, "position", frame),
        rotation: valueAt(item, "rotation", frame),
        scale: valueAt(item, "scale", frame),
        pivot: valueAt(item, "pivot", frame),
        fov: item.kind === "camera" ? valueAt(item, "fov", frame) : undefined,
        ortho: item.kind === "camera" ? valueAt(item, "ortho", frame) : undefined,
        ikfk: item.kind === "control" && item.control && item.control.type === "ik"
            ? valueAt(item, "ikfk", frame) : undefined,
    };
    // A control's space and the named channels (custom attributes, blendshapes):
    // only where the item has them, so an ordinary item evaluates as before.
    if (item.kind === "control" && ((item.control && item.control.spaces && item.control.spaces.length) || isAnimated(item, "space"))) {
        at.space = valueAt(item, "space", frame);
    }
    for (const prop of namedProps(item)) at[prop] = valueAt(item, prop, frame);
    return at;
}

/** Every named channel an item has: its custom attributes, its blendshapes, and any keyed. */
export function namedProps(item) {
    const out = new Set();
    for (const n of Object.keys((item && item.attrs) || {})) out.add(`attr:${n}`);
    for (const n of Object.keys((item && item.blendshapes) || {})) out.add(`bs:${n}`);
    for (const p of Object.keys((item && item.tracks) || {})) if (isExtraProp(p)) out.add(p);
    return [...out];
}

// ── Scene-level evaluators (clip sequencer, animation layers) ──
const _SCENE_EVALUATORS = [];
export function registerSceneEvaluator(name, order, fn) {
    const i = _SCENE_EVALUATORS.findIndex((e) => e.name === name);
    if (i >= 0) _SCENE_EVALUATORS.splice(i, 1);
    _SCENE_EVALUATORS.push({ name, order, fn });
    _SCENE_EVALUATORS.sort((a, b) => a.order - b.order);
}
export function evaluateIn(scene, item, frame) {
    let at = evaluate(item, frame);
    if (!scene) return at;
    for (const e of _SCENE_EVALUATORS) at = e.fn(scene, item, frame, at) || at;
    if (item.carRig?.take) return playDrive(item.carRig,frame,at);
    if (item.carRig?.target) {
        const target = itemById(scene,item.carRig.target);
        if (isLocator(target) && target.parent === item.parent)
            return followCar(scene,item,target,frame,at,f => evaluateIn(scene,target,f).position);
    }
    return at;
}
export function valueIn(scene, item, prop, frame) {
    return evaluateIn(scene, item, frame)[prop];
}

/** valueIn, falling back to the base value for a prop the item's kind does not evaluate. */
export function currentValue(scene, item, prop, frame) {
    const v = valueIn(scene, item, prop, frame);
    return v !== undefined ? v : valueAt(item, prop, frame);
}

/**
 * What to key on the layer being edited at `frame` so that the WHOLE stack
 * shows `wanted` there - a pose made with the gizmo or the Channel Box lands
 * where it was made, whatever layers lie above or below.
 *
 * Every blend is affine in the edited layer's value (additive adds, override
 * mixes, scale multiplies), so two probes give the line and one more corrects
 * whatever is not quite (a clamp, a sequencer's blend). A layer that cannot move
 * the result (weight 0, muted, overridden from above) is keyed with `wanted`.
 */
export function solvePose(scene, item, prop, frame, wanted) {
    if (!scene || !_SCENE_EVALUATORS.length || !item) return _clone(wanted);
    const f = Math.round(frame);
    const layer = activeLayerOf(scene);
    const probe = (x) => {
        const copy = { ...item };
        const one = [{ f, v: _clone(x), ease: "hold" }];
        if (layer) {
            const lt = { ...(item.layerTracks || {}) };
            lt[layer.id] = { ...(lt[layer.id] || {}), [prop]: one };
            copy.layerTracks = lt;
        } else {
            copy.tracks = { ...(item.tracks || {}), [prop]: one };
        }
        return currentValue(scene, copy, prop, f);
    };
    const vec = Array.isArray(wanted);
    const at = (v, i) => (vec ? v[i] : v);
    const n = vec ? wanted.length : 1;
    const fill = (fn) => (vec ? wanted.map((_, i) => fn(i)) : fn(0));
    // Pairs of probe values, tried in turn per component until one moves the
    // result (a clamp, e.g. ikfk's 0..1, can hide the first pair's effect).
    const pairs = [[0, 1], [-1, 0], [(i) => at(wanted, i) - 1, (i) => at(wanted, i)], [-2, -1], [1, 2]];
    const xa = new Array(n), slope = new Array(n).fill(0), ca = new Array(n);
    for (const [pa, pb] of pairs) {
        const va = fill((i) => (typeof pa === "function" ? pa(i) : pa));
        const vb = fill((i) => (typeof pb === "function" ? pb(i) : pb));
        const ra = probe(va), rb = probe(vb);
        let open = false;
        for (let i = 0; i < n; i++) {
            if (Math.abs(slope[i]) >= 1e-9) continue;
            const a = (at(rb, i) - at(ra, i)) / ((at(vb, i) - at(va, i)) || 1);
            xa[i] = at(va, i); ca[i] = at(ra, i); slope[i] = a;
            if (Math.abs(a) < 1e-9) open = true;
        }
        if (!open) break;
    }
    const out = [];
    for (let i = 0; i < n; i++) {
        out.push(Math.abs(slope[i]) < 1e-9 ? at(wanted, i) : xa[i] + (at(wanted, i) - ca[i]) / slope[i]);
    }
    // One correction for anything not quite affine (a sequencer's blend).
    const check = probe(vec ? out : out[0]);
    for (let i = 0; i < n; i++) {
        const err = at(wanted, i) - at(check, i);
        if (Math.abs(slope[i]) >= 1e-9 && Math.abs(err) > 1e-7) out[i] += err / slope[i];
    }
    return vec ? out : out[0];
}

/** Key `prop` on the layer being edited so the stack shows `wanted` at `frame`. */
export function keyPose(scene, item, prop, frame, wanted, ease) {
    const kept = keepLocked(scene, item, prop, frame, wanted);
    if (kept === LOCKED) return undefined;
    return setKeyframe(item, prop, frame, solvePose(scene, item, prop, frame, kept), ease);
}

// ── Locked channels (the Channel Box's Lock Selected, Sebastian 2026-11-19) ──
// `item.locked` lists channel ids as the Channel Box names them: "position.0"
// for Translate X, "fov" for a lone number. A locked channel keeps its value:
// setPose / keyPose - the road of every edit, the gizmo's, the Channel Box's
// and the agent's - put its own value back in what they are handed, and a
// lone locked number is not written at all.

const LOCKED = Symbol("locked");

/** The item's locked channel ids. */
export function lockedChannels(item) {
    return Array.isArray(item && item.locked) ? item.locked : [];
}

/** Is channel `prop` (component `comp`, or null for the whole / a lone number) locked on `item`? */
export function isChannelLocked(item, prop, comp = null) {
    const list = lockedChannels(item);
    if (!list.length) return false;
    if (comp === null || comp === undefined) return list.includes(prop);
    return list.includes(`${prop}.${comp}`);
}

/** Lock (`on`) or unlock the channel ids `ids` on `item`. */
export function setChannelsLocked(item, ids, on) {
    if (!item) return;
    const set = new Set(lockedChannels(item));
    for (const id of ids || []) if (typeof id === "string" && id) (on ? set.add(id) : set.delete(id));
    if (set.size) item.locked = [...set].sort();
    else delete item.locked;
}

/** What may be written of `wanted` for `prop`: locked components back at their value, or LOCKED for nothing. */
function keepLocked(scene, item, prop, frame, wanted) {
    const list = lockedChannels(item);
    if (!list.length) return wanted;
    if (!Array.isArray(wanted)) return list.includes(prop) ? LOCKED : wanted;
    const locked = wanted.map((_, i) => list.includes(`${prop}.${i}`));
    if (!locked.some(Boolean)) return wanted;
    if (locked.every(Boolean)) return LOCKED;
    const now = currentValue(scene, item, prop, frame);
    return wanted.map((v, i) => (locked[i] && Array.isArray(now) ? now[i] : v));
}

/** The locked channel ids a scene file holds for an item, cleaned. */
export function readLocked(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const out = [...new Set(list.filter((x) => typeof x === "string" && /^[A-Za-z][\w:.-]{0,80}$/.test(x)))].slice(0, 200);
    return out.length ? out.sort() : null;
}

/**
 * Put `prop` where `wanted` says at `frame`: a key when `key` is asked for, the
 * property is keyed on the layer being edited, or that layer is not the base
 * (a layer holds animation only); else the item's own static value.
 */
export function setPose(scene, item, prop, frame, wanted, { key = false, ease } = {}) {
    const kept = keepLocked(scene, item, prop, frame, wanted);
    if (kept === LOCKED) return undefined;
    wanted = kept;
    if (key || isAnimated(item, prop) || activeLayerOf(scene)) return keyPose(scene, item, prop, frame, wanted, ease);
    return setStaticValue(item, prop, solvePose(scene, item, prop, frame, wanted));
}

/** Frames where anything in the scene has a key — the timeline's tick marks. */
export function sceneKeyframes(scene) {
    const out = new Set();
    for (const it of (scene && scene.items) || []) for (const f of allKeyframeFrames(it)) out.add(f);
    return [...out].sort((a, b) => a - b);
}

export function isAnimatedScene(scene) {
    return sceneKeyframes(scene).length > 0 || !!scene?.items?.some(it => it.carRig?.take?.length > 1);
}

// ── Serialization ────────────────────────────────────────────────────────────

export const LAYER_MODES = ["additive", "override"];

/** The animation layers a scene file holds, cleaned: bottom first, unique ids, weights 0..1. */
export function readAnimLayers(data) {
    const list = data && Array.isArray(data.animLayers) ? data.animLayers : [];
    const out = [];
    const seen = new Set();
    for (const raw of list) {
        if (!raw || typeof raw !== "object") continue;
        const id = typeof raw.id === "string" && raw.id && !seen.has(raw.id) ? raw.id : newId("L");
        seen.add(id);
        const w = Number(raw.weight);
        const layer = {
            id,
            name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 80) : `AnimLayer${out.length + 1}`,
            mode: LAYER_MODES.includes(raw.mode) ? raw.mode : "additive",
            weight: Number.isFinite(w) ? Math.max(0, Math.min(1, w)) : 1,
            mute: raw.mute === true,
            solo: raw.solo === true,
            lock: raw.lock === true,
            tracks: {},
        };
        const wk = raw.tracks && Array.isArray(raw.tracks.weight) ? raw.tracks.weight : [];
        const keys = [];
        for (const k of wk) {
            if (!k || !Number.isFinite(Number(k.f)) || !Number.isFinite(Number(k.v))) continue;
            keys.push({ f: Math.round(Number(k.f)), v: Math.max(0, Math.min(1, Number(k.v))),
                        ease: KEY_EASES.includes(k.ease) ? k.ease : "smooth" });
        }
        if (keys.length) layer.tracks.weight = keys.sort((a, b) => a.f - b.f);
        out.push(layer);
    }
    return out;
}


/**
 * A scene read from a file, a node widget or an older viewer state, with
 * everything missing filled in. Anything unreadable comes back as an empty
 * scene rather than throwing, so a damaged widget can't take the viewer down.
 */
export function parseScene(raw) {
    let data = raw;
    if (typeof raw === "string") {
        if (!raw.trim()) return makeScene();
        try {
            data = JSON.parse(raw);
        } catch (e) {
            console.warn("[ImageViewer] could not read the scene", e);
            return makeScene();
        }
    }
    if (!data || typeof data !== "object") return makeScene();

    const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
    const vec = (v, d) => (Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(Number(x)))
        ? v.map(Number) : d.slice());

    const items = [];
    for (const raw of Array.isArray(data.items) ? data.items : []) {
        if (!raw || typeof raw !== "object") continue;
        const isCam = raw.kind === "camera";
        const isPrim = raw.kind === "primitive";
        // An editable polygon mesh (imageViewer_meshData.js); unreadable data falls back to a model.
        const isMesh = raw.kind === "mesh" && !!cleanMesh(raw.mesh);
        const isGroup = raw.kind === "group";
        const isPlane = raw.kind === "imageplane";
        // A character rig's control (imageViewer_rigData.js): a transform
        // with a rest matrix above its channels and the bone it drives.
        const isCtrl = raw.kind === "control";
        // Worlds (imageViewer_worldData.js): an environment, a terrain, a
        // scatter or a depth mesh carries its own settings block and no src.
        const isWorld = WORLD_KINDS.includes(raw.kind);
        const item = {
            id: typeof raw.id === "string" && raw.id ? raw.id
                : newId(isCam ? "c" : isPrim ? "p" : isMesh ? "pm" : isGroup ? "g" : isPlane ? "ip" : isCtrl ? "k" : "m"),
            kind: isCam ? "camera" : isPrim ? "primitive" : isMesh ? "mesh" : isGroup ? "group"
                : isPlane ? "imageplane" : isWorld ? raw.kind : isCtrl ? "control" : "model",
            name: typeof raw.name === "string" && raw.name ? raw.name
                : (isCam ? "Camera" : isPrim ? "Shape" : isMesh ? "Mesh" : isGroup ? "Group"
                   : isPlane ? "Image plane" : isWorld ? raw.kind : isCtrl ? "control" : "model"),
            parent: typeof raw.parent === "string" && raw.parent ? raw.parent : null,
            position: vec(raw.position, [0, 0, 0]),
            rotation: vec(raw.rotation, [0, 0, 0]),
            scale: vec(raw.scale, [1, 1, 1]),
            pivot: vec(raw.pivot, [0, 0, 0]),
            visible: raw.visible !== false,
            tracks: {},
        };
        if (item.kind === "model" && raw.carRig) {
            const rig = readCarRig(raw.carRig);
            if (rig) item.carRig = rig;
        }
        // Brought in from another scene file (imageViewer_sceneLayers.js).
        const ref = readItemRef(raw.ref);
        if (ref) item.ref = ref;
        // Channels locked in the Channel Box (setChannelsLocked).
        const locked = readLocked(raw.locked);
        if (locked) item.locked = locked;
        if (isCam) {
            item.fov = num(raw.fov, 35);
            for (const prop of ["focusDistance", "fStop"]) if (Number.isFinite(raw[prop]) && raw[prop] > 0) item[prop] = raw[prop];
            item.resolution = cameraResolution(raw);
            // An orthographic camera (the flat views' defaults, or one the user
            // switched): `ortho` is the width of its view in world units, the
            // height following the picture's shape, as the fov follows it for a
            // perspective lens. Absent means perspective.
            if (raw.projection === "orthographic") {
                item.projection = "orthographic";
                item.ortho = Number(raw.ortho) > 0 ? Number(raw.ortho) : 4;
            }
            // Which view this is the default camera of; where two claim one,
            // the first in the list keeps the flag and the other is a camera.
            if (ALL_VIEW_SPECS.some((s) => s.view === raw.view)
                && !items.some((it) => it.view === raw.view)) item.view = raw.view;
            // The picture this camera's view has to match (a world's reference).
            const ref = referenceSettings(raw);
            if (ref) item.reference = ref;
            // Its look-at target, off unless switched on (imageViewer_cameraAim.js).
            const aim = readAim(raw.aim);
            if (aim) item.aim = aim;
            // Its film back, film fit and clipping (imageViewer_cameraLens.js), and its own framing mask.
            Object.assign(item, readLensFields(raw));
            // How it is drawn in the view: icon size, frustum on / off and its length (imageViewer_cameraGlyph.js).
            Object.assign(item, readCameraDisplay(raw));
            const mask = readCameraMask(raw.frameMask);
            if (mask) item.frameMask = mask;
            // Made from an Atlas world's view (imageViewer_previzAtlasViews.js): that view's row in the Outliner is it.
            if (raw.atlasView && typeof raw.atlasView === "object" && typeof raw.atlasView.world === "string"
                && raw.atlasView.id != null && raw.atlasView.id !== "") {
                item.atlasView = { world: raw.atlasView.world, id: String(raw.atlasView.id) };
            }
        } else if (offsetOf(raw)) {
            item.offset = offsetOf(raw);
        }
        if (isCam) {
            // (the camera's fields are read above)
        } else if (isGroup) {
            // A group is its transform - and, for a rig's group, which character it rigs.
            readRigFields(item, raw);
            // A locator is a group drawn as a cross (makeLocatorItem).
            if (raw.locator && typeof raw.locator === "object") item.locator = { size: locatorSize(raw) };
        } else if (isCtrl) {
            readRigFields(item, raw);
        } else if (isWorld) {
            readWorldItem(item, raw);
        } else if (isPrim) {
            const type = raw.primitive && PRIMITIVE_TYPES.has(raw.primitive.type)
                ? raw.primitive.type : "box";
            item.primitive = { type };
            item.color = typeof raw.color === "string" && /^#[0-9a-f]{6}$/i.test(raw.color)
                ? raw.color : DEFAULT_COLOR;
        } else if (isMesh) {
            item.mesh = cleanMesh(raw.mesh);
            const stack = raw.blenderStack;
            if (stack && cleanMesh(stack.base) && Array.isArray(stack.stack) && stack.stack.length <= 16)
                item.blenderStack = { base: cleanMesh(stack.base), uv: cleanUv(stack.uv), stack: stack.stack };
            const cache = raw.blenderCache;
            if (Array.isArray(cache) && cache.length && cache.length <= 120 &&
                cache.every(f => Array.isArray(f) && f.length === item.mesh.v.length && f.every(Number.isFinite)))
                item.blenderCache = cache;
            item.smooth = raw.smooth === true;
            // Drawn subdivided (the cage is what is kept and edited) and with a UV projection.
            if (cleanSubdiv(raw.subdiv)) item.subdiv = cleanSubdiv(raw.subdiv);
            if (cleanUv(raw.uv)) item.uv = cleanUv(raw.uv);
            item.color = typeof raw.color === "string" && /^#[0-9a-f]{6}$/i.test(raw.color)
                ? raw.color : DEFAULT_COLOR;
        } else if (isPlane) {
            item.src = raw.src && typeof raw.src === "object" ? raw.src : null;
            item.plane = planeSettings(raw);
        } else {
            item.src = raw.src && typeof raw.src === "object" ? raw.src : null;
            // What the Outliner changed inside its asset (imageViewer_usdData.js).
            const usd = readUsdFields(raw.usd);
            if (usd) item.usd = usd;
            // An Atlas world set upright: with how many of its cameras (imageViewer_previzAtlasOrient.js).
            if (raw.atlasOrient && Number.isFinite(Number(raw.atlasOrient.frames))) {
                item.atlasOrient = { frames: Math.max(0, Math.round(Number(raw.atlasOrient.frames))) };
            }
            // How an Atlas world is shown (imageViewer_atlas3d.js): as a point cloud, and with its views.
            if (raw.atlasPoints === true) item.atlasPoints = true;
            // Its skeleton deleted in the Outliner: drawn as plain meshes in the bind pose, no bones, no clip.
            if (raw.noSkeleton === true) item.noSkeleton = true;
            if (raw.atlasViews === false) item.atlasViews = false;
            // Single views of the world hidden from the Outliner (their frustum and picture not drawn).
            if (Array.isArray(raw.atlasHiddenViews)) {
                const hid = [...new Set(raw.atlasHiddenViews.filter((x) => x != null && x !== "").map(String))].slice(0, 2000);
                if (hid.length) item.atlasHiddenViews = hid;
            }
            // Where single poses started from (imageViewer_previzRigPose.js): frame -> [base heading, posed heading].
            if (raw.rigPoseBase && typeof raw.rigPoseBase === "object" && !Array.isArray(raw.rigPoseBase)) {
                const kept = {};
                for (const [f, v] of Object.entries(raw.rigPoseBase).slice(0, 500)) {
                    if (Array.isArray(v) && v.length === 2 && v.every((x) => Number.isFinite(Number(x)))) kept[f] = [Number(v[0]), Number(v[1])];
                }
                if (Object.keys(kept).length) item.rigPoseBase = kept;
            }
        }

        // A simple shader in place of its own materials (imageViewer_shadeData.js).
        const shade = SHADED_KINDS.includes(item.kind) ? cleanShade(raw.shade) : null;
        if (shade) item.shade = shade;
        if (SHADED_KINDS.includes(item.kind) && validGraph(raw.blenderGraph)) item.blenderGraph = raw.blenderGraph;

        // Custom attributes (on controls) and blendshape weights (on models).
        if (raw.attrs && typeof raw.attrs === "object" && !Array.isArray(raw.attrs)) {
            const attrs = {};
            for (const [n, a] of Object.entries(raw.attrs).slice(0, 500)) {
                if (!n || n.length > 190 || !a || typeof a !== "object") continue;
                const lo = Number.isFinite(Number(a.min)) && a.min !== null ? Number(a.min) : undefined;
                const hi = Number.isFinite(Number(a.max)) && a.max !== null ? Number(a.max) : undefined;
                attrs[n] = { value: num(a.value, 0) };
                if (lo !== undefined) attrs[n].min = lo;
                if (hi !== undefined) attrs[n].max = hi;
            }
            if (Object.keys(attrs).length) item.attrs = attrs;
        }
        if (raw.blendshapes && typeof raw.blendshapes === "object" && !Array.isArray(raw.blendshapes)) {
            const bs = {};
            for (const [n, w] of Object.entries(raw.blendshapes).slice(0, 2000)) {
                if (n && n.length <= 190 && Number.isFinite(Number(w))) bs[n] = Math.max(0, Math.min(1, Number(w)));
            }
            if (Object.keys(bs).length) item.blendshapes = bs;
        }
        if (Number.isFinite(Number(raw.space)) && Number(raw.space) > 0) item.space = Math.round(Number(raw.space));
        if (Array.isArray(raw.drivers)) item.drivers = readDrivers(raw.drivers);
        if (!item.drivers || !item.drivers.length) delete item.drivers;

        const readSet = (tracks, onLayer = false) => {
            const out = {};
            tracks = tracks && typeof tracks === "object" ? tracks : {};
            for (const prop of [...TRACKS, ...Object.keys(tracks).filter(isExtraProp)]) {
                const list = Array.isArray(tracks[prop]) ? tracks[prop] : null;
                if (!list) continue;
                const keys = [];
                for (const k of list) {
                    if (!k || !Number.isFinite(Number(k.f))) continue;
                    const v = prop === "fov" ? num(k.v, item.fov ?? 35)
                        : prop === "ikfk" ? Math.max(onLayer ? -1 : 0, Math.min(1, num(k.v, onLayer ? 0 : (item.ikfk ?? 1))))
                        : prop === "space" ? Math.max(0, Math.round(num(k.v, 0)))
                        : isExtraProp(prop) ? num(k.v, 0)
                        : vec(k.v, item[prop]);
                    const key = { f: Math.round(Number(k.f)), v,
                                  ease: KEY_EASES.includes(k.ease) ? k.ease : "smooth" };
                    // Hand-set tangents, in the same shape as the value. Anything
                    // else is left off, and the ease speaks for the key again.
                    const zero = _isScalar(prop) ? 0 : [0, 0, 0];
                    for (const side of HANDLE_FIELDS) {
                        if (k[side] === undefined) continue;
                        const t = _isScalar(prop) ? num(k[side], undefined) : vec(k[side], zero);
                        if (!(_isScalar(prop) ? Number.isFinite(t) : Array.isArray(t))) continue;
                        // An axis whose handle follows the ease is null (issue #371).
                        if (Array.isArray(t) && Array.isArray(k[side])) k[side].forEach((x, a) => { if (x === null && a < t.length) t[a] = null; });
                        key[side] = t;
                    }
                    // Axes the key holds none of, and eases of their own (issue #371).
                    if (Array.isArray(v) && Array.isArray(k.skip)) {
                        const skip = [...new Set(k.skip.map(Number).filter((a) => Number.isInteger(a) && a >= 0 && a < v.length))].sort((a, b) => a - b);
                        if (skip.length >= v.length) continue;            // a key holding nothing
                        if (skip.length) key.skip = skip;
                    }
                    if (Array.isArray(v) && Array.isArray(k.axEase) && k.axEase.some((e) => KEY_EASES.includes(e))) {
                        key.axEase = v.map((_, a) => (KEY_EASES.includes(k.axEase[a]) ? k.axEase[a] : null));
                    }
                    // Handle lengths unlocked (Sebastian 2026-12-18).
                    if (k.free === true) key.free = true;
                    keys.push(key);
                }
                if (keys.length) {
                    keys.sort((a, b) => a.f - b.f);
                    out[prop] = keys;
                }
            }
            return out;
        };
        item.tracks = readSet(raw.tracks);
        // Keys on animation layers: the same shapes, one set per layer id
        // (layers that are not in the scene are dropped below).
        if (raw.layerTracks && typeof raw.layerTracks === "object") {
            const lt = {};
            for (const [lid, set] of Object.entries(raw.layerTracks)) {
                if (typeof lid !== "string" || !lid) continue;
                const one = readSet(set, true);
                if (Object.keys(one).length) lt[lid] = one;
            }
            if (Object.keys(lt).length) item.layerTracks = lt;
        }
        if (raw.infinity && typeof raw.infinity === "object") {
            for (const prop of TRACKS) {
                const inf = raw.infinity[prop];
                if (inf && typeof inf === "object") setInfinity(item, prop, { pre: inf.pre, post: inf.post });
            }
        }
        // A model (or an image plane) with no file left to point at is
        // dropped: it would show as an invisible row the user can't fix. A
        // shape carries its own geometry, so it has nothing to lose.
        if (!isCam && !isPrim && !isMesh && !isGroup && !isWorld && !isCtrl && !item.src) continue;
        // A rig control scales only as its root, uniformly (imageViewer_rigData.js).
        if (isCtrl) tidyControlScale(item);
        // Constraints (imageViewer_constraintData.js) ride on the item they move.
        const cons = readConstraints(raw.constraints, item.kind);
        if (cons.length) item.constraints = cons;
        items.push(item);
    }

    const scene = makeScene({
        fps: Math.max(0.1, num(data.fps, DEFAULT_FPS)),
        length: Math.max(1, Math.round(num(data.length, DEFAULT_LENGTH))),
        lengthSet: !!data.lengthSet,
        items,
        activeCamera: typeof data.activeCamera === "string" ? data.activeCamera : null,
    });
    if (data.render && typeof data.render === "object") scene.render = renderSettings(data);
    // Each Render panel's AI workflow (imageViewer_previzRenderPanel.js): {panel id: {custom, values, last}}.
    if (data.renderAi && typeof data.renderAi === "object" && !Array.isArray(data.renderAi))
        scene.renderAi = JSON.parse(JSON.stringify(data.renderAi));
    // A world: where walking starts, and which world (and version) this is.
    if (data.walk && typeof data.walk === "object") scene.walk = walkSettings(data);
    const world = worldInfo(data);
    if (world) scene.world = world;
    // The studio lights: left out = "auto" (imageViewer_worldData.js studioLightsOn).
    if (data.defaultLights === "on" || data.defaultLights === "off") scene.defaultLights = data.defaultLights;
    // The clip sequencer's tracks and sources (imageViewer_clipSeqData.js tidies them).
    if (data.sequencer && typeof data.sequencer === "object") scene.sequencer = JSON.parse(JSON.stringify(data.sequencer));
    // The matchmove this scene was built from: only its file (imageViewer_previzMatchmove.js keeps the rest there).
    if (data.matchmove && typeof data.matchmove === "object" && typeof data.matchmove.file === "string")
        scene.matchmove = { file: data.matchmove.file, ...(typeof data.matchmove.group === "string" ? { group: data.matchmove.group } : {}) };
    if (scene.activeCamera && !itemById(scene, scene.activeCamera)) scene.activeCamera = null;
    // An older scene, or a stage saved before the default view cameras were
    // scene cameras, gets the ones it lacks (they keep their view flags).
    // The extra flat views (bottom, back, left) were default cameras once; an untouched one nobody uses
    // is dropped (Sebastian 2026-11-30: a scene made before showed seven cameras).
    scene.items = (scene.items || []).filter((it) => {
        if (!it || it.kind !== "camera" || !EXTRA_FLAT_VIEWS.some((v) => v.view === it.view)) return true;
        if (!untouchedDefaultViewCamera(it) || scene.activeCamera === it.id) return true;
        return scene.items.some((o) => o !== it && (o.parent === it.id || JSON.stringify(o.constraints || "").includes(it.id)));
    });
    seedDefaultCameras(scene);
    // Animation layers (imageViewer_animLayers.js blends them).
    const layers = readAnimLayers(data);
    if (layers.length) {
        scene.animLayers = layers;
        if (typeof data.activeLayer === "string" && layers.some((l) => l.id === data.activeLayer)) {
            scene.activeLayer = data.activeLayer;
        }
    }
    const known = new Set(layers.map((l) => l.id));
    for (const it of items) {
        if (!it.layerTracks) continue;
        for (const lid of Object.keys(it.layerTracks)) if (!known.has(lid)) delete it.layerTracks[lid];
        if (!Object.keys(it.layerTracks).length) delete it.layerTracks;
    }
    repairTree(scene);
    // Display layers, selection sets and references, their members held to the items there are.
    readSceneLayers(scene, data);
    pruneConstraints(scene);
    bindScene(scene);
    return scene;
}

/**
 * Make the tree true: a parent that isn't there, or a loop made by hand-editing
 * a widget, would otherwise hide items from the outliner for good. Both are
 * fixed by lifting the item back to the top rather than dropping it.
 */
export function repairTree(scene) {
    const byId = new Map((scene.items || []).map((it) => [it.id, it]));
    for (const item of scene.items || []) {
        if (item.parent && !byId.has(item.parent)) item.parent = null;
    }
    for (const item of scene.items || []) {
        const seen = new Set([item.id]);
        let node = item.parent ? byId.get(item.parent) : null;
        while (node) {
            if (seen.has(node.id)) { item.parent = null; break; }
            seen.add(node.id);
            node = node.parent ? byId.get(node.parent) : null;
        }
    }
    return scene;
}

export function serializeScene(scene) {
    return JSON.stringify(scene || makeScene());
}

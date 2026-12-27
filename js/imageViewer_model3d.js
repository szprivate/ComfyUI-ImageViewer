import { resetWheels, poseCar } from "./imageViewer_car.js";
// imageViewer_model3d.js
// The 3D view behind a model tab (glb / gltf / fbx / obj / stl / ply).
//
// It follows ComfyUI's own Load 3D / Save 3D Model viewer (frontend
// src/extensions/core/load3d): the same three.js revision (r180), the same
// six-light rig, a 20-unit grid, a 35° camera placed off the model's bounding
// box, orbit controls with damping, and the Original / Clay / Normal /
// Wireframe material modes. Background colour, grid and light intensity come
// from ComfyUI's Load 3D settings, so both viewers look alike.
//
// three.js is not bundled with this file: ComfyUI imports every .js under js/
// at startup, and a megabyte of it has no business loading for users who never
// open a model. It lives in vendor/three and is imported on first use.
//
// Rendering is on demand. A still model costs nothing once drawn; the loop only
// runs while the camera is settling or an animation plays.
import { api } from "../../scripts/api.js";
import { pref, PREF } from "./imageViewer_settings.js";
import { app } from "../../scripts/app.js";
import { blenderEngine, previewBlender, clearBlenderPreviews } from "./imageViewer_blender.js";
import { renderSettings, evaluateIn, cameraResolution, offsetOf, planeSettings, locatorSize } from "./imageViewer_scene3d.js";
import { clipOf, gateShown, shiftOf, shiftTerms } from "./imageViewer_cameraLens.js";
import { clayMatcapPixels, CLAY_GREY, CLAY_FILL } from "./imageViewer_clayMatcap.js";
import { SHADING_MODES, cleanShading, baseLook } from "./imageViewer_shadingModes.js";
import { View3DWireMixin } from "./imageViewer_view3dWire.js";
// The clip sequencer registers itself with the scene model on import (evaluateIn plays its clips).
import "./imageViewer_clipSeqData.js";
// Animation layers register their blend with the scene model on import.
import "./imageViewer_animLayers.js";
import { WorldViewMixin } from "./imageViewer_world3d.js";
import { bustUrl } from "./imageViewer_atlasRender.js";
import { WorldMatchMixin } from "./imageViewer_worldMatch.js";
import { Rig3DMixin } from "./imageViewer_rig3d.js";
import { Rig3DExtrasMixin } from "./imageViewer_rig3dExtras.js";
import { View3DToolsMixin } from "./imageViewer_view3dTools.js";
import { View3DIsolateMixin } from "./imageViewer_view3dIsolate.js";
import { View3DBackdropMixin } from "./imageViewer_view3dBackdrop.js";
import { View3DChiselCloudMixin } from "./imageViewer_view3dChiselCloud.js";
import { View3DPanesMixin, PANE_LAYOUTS } from "./imageViewer_view3dPanes.js";
import { View3DGridMixin } from "./imageViewer_view3dGrid.js";
import { View3DUsdMixin } from "./imageViewer_view3dUsd.js";
import { Atlas3DMixin } from "./imageViewer_atlas3d.js";
import { View3DPathTraceMixin } from "./imageViewer_view3dPathTrace.js";
import { CameraAim3DMixin } from "./imageViewer_cameraAim3d.js";
import { View3DVideoPlaneMixin, isVideoSrc, isPlateSrc } from "./imageViewer_view3dVideoPlane.js";
import { ScatterPaint3DMixin } from "./imageViewer_scatterPaint3d.js";
import { TerrainBrush3DMixin } from "./imageViewer_terrainBrush3d.js";
import { TerrainErode3DMixin } from "./imageViewer_terrainErode3d.js";
import { displayStates, isPickable } from "./imageViewer_sceneLayers.js";
import { constrainedLocals } from "./imageViewer_constraints.js";
import { View3DSnapMixin } from "./imageViewer_view3dSnap.js";
import { View3DMeasureMixin } from "./imageViewer_view3dMeasure.js";
import { View3DPickPointMixin } from "./imageViewer_view3dPickPoint.js";
import { View3DMeshEditMixin } from "./imageViewer_view3dMeshEdit.js";
import { View3DMeshToolsMixin } from "./imageViewer_view3dMeshTools.js";
import { View3DAltDupMixin } from "./imageViewer_view3dAltDup.js";
import { View3DShadeMixin } from "./imageViewer_view3dShade.js";
import { makeCameraGlyph } from "./imageViewer_view3dCameraGlyph.js";
// A selection box stands this share of the object's size outside it (imageViewer_model3d.js _refreshAlsoBoxes).
const BOX_PAD = 0.03;


let _libsPromise = null;

function loadLibs() {
    if (!_libsPromise) {
        const base = api.apiURL("/imageviewer/lib/three/");
        const load = (name) => import(base + name);
        _libsPromise = Promise.all([
            load("three.module.js"), load("OrbitControls.js"), load("GLTFLoader.js"),
            load("FBXLoader.js"), load("OBJLoader.js"), load("STLLoader.js"), load("PLYLoader.js"),
            load("TransformControls.js"),
        ]).then(([THREE, orbit, gltf, fbx, obj, stl, ply, gizmo]) => ({
            THREE,
            OrbitControls: orbit.OrbitControls,
            TransformControls: gizmo.TransformControls,
            GLTFLoader: gltf.GLTFLoader,
            FBXLoader: fbx.FBXLoader,
            OBJLoader: obj.OBJLoader,
            STLLoader: stl.STLLoader,
            PLYLoader: ply.PLYLoader,
        })).catch((e) => { _libsPromise = null; throw e; });
    }
    return _libsPromise;
}

// Gaussian splats: drawn by Spark (World Labs, MIT; vendor/three/spark.module.js),
// fetched the first time a scene has one. A .ply can be either a splat or a
// mesh / point cloud; its header decides (isSplatPly).
let _sparkPromise = null;
function loadSpark() {
    if (!_sparkPromise) {
        _sparkPromise = import(api.apiURL("/imageviewer/lib/three/spark.module.js"))
            .catch((e) => { _sparkPromise = null; throw e; });
    }
    return _sparkPromise;
}

export const SPLAT_FORMATS = ["spz", "splat", "ksplat", "sog"];
/**
 * An FBX file's GlobalSettings UnitScaleFactor (centimetres per unit: 1 for a file in
 * centimetres, 100 in metres), read from the bytes - binary or ASCII - or null.
 */
export function fbxUnitScaleFactor(buffer) {
    const bytes = new Uint8Array(buffer);
    const head = new TextDecoder("latin1").decode(bytes.subarray(0, 21));
    if (head.startsWith("Kaydara FBX Binary")) {
        // The property's name as a binary string record: 'S', its length (15), the name.
        const key = [0x53, 15, 0, 0, 0, ...Array.from("UnitScaleFactor", (c) => c.charCodeAt(0))];
        outer: for (let i = 0; i + key.length < bytes.length; i++) {
            for (let j = 0; j < key.length; j++) if (bytes[i + j] !== key[j]) continue outer;
            // Then 'S' "double", 'S' "Number", 'S' "", and the value as 'D' + float64.
            let k = i + key.length;
            for (let n = 0; n < 3 && k < bytes.length; n++) {
                if (bytes[k] !== 0x53) return null;
                k += 5 + new DataView(bytes.buffer, bytes.byteOffset + k + 1, 4).getUint32(0, true);
            }
            if (bytes[k] === 0x44 && k + 9 <= bytes.length) return new DataView(bytes.buffer, bytes.byteOffset + k + 1, 8).getFloat64(0, true);
            if (bytes[k] === 0x46 && k + 5 <= bytes.length) return new DataView(bytes.buffer, bytes.byteOffset + k + 1, 4).getFloat32(0, true);
            return null;
        }
        return null;
    }
    const text = new TextDecoder("utf-8").decode(bytes.subarray(0, Math.min(bytes.length, 1 << 20)));
    const m = text.match(/"UnitScaleFactor"\s*,\s*"[^"]*"\s*,\s*"[^"]*"\s*,\s*"[^"]*"\s*,\s*([-+0-9.eE]+)/);
    return m ? Number(m[1]) : null;
}

export const MODEL_FORMATS = ["glb", "gltf", "fbx", "obj", "stl", "ply",
                               "usd", "usda", "usdc", "usdz", "abc", ...SPLAT_FORMATS];
const _MODEL_RE = /\.(glb|gltf|fbx|obj|stl|ply|usda|usdc|usdz|usd|abc|spz|splat|ksplat|sog)$/i;

/**
 * Whether a .ply holds Gaussian splats rather than a mesh or a point cloud:
 * its vertices carry a scale and a rotation per point — the rule ComfyUI's own
 * 3D viewer uses (isGaussianSplatPLY), so a file opens the same way in both.
 */
export function isSplatPly(buffer) {
    const head = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 65536));
    const text = new TextDecoder("latin1").decode(head);
    const end = text.indexOf("end_header");
    if (!text.startsWith("ply") || end < 0) return false;
    const props = new Set();
    let inVertex = false;
    for (const line of text.slice(0, end).split(/\r?\n/)) {
        const w = line.trim().split(/\s+/);
        if (w[0] === "element") inVertex = w[1] === "vertex";
        else if (w[0] === "property" && inVertex) props.add(w[w.length - 1]);
    }
    return ["scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"].every((p) => props.has(p));
}

/** The 3D format of a viewer frame, or "" when it isn't a model. */
export function modelFormatOf(frame) {
    if (!frame) return "";
    if (frame.kind === "model" && frame.format) return String(frame.format).toLowerCase();
    const m = _MODEL_RE.exec(frame.path || frame.name || frame.filename || "");
    return m ? m[1].toLowerCase() : (frame.kind === "model" ? "glb" : "");
}

// Resources a model names relative to itself (a .gltf's .bin, an fbx's
// textures) are requested under this prefix; the view's resolver maps them to
// a real URL next to the model.
const RES_PREFIX = "imageviewer-res/";

// A locator's cross, and the same while it is selected.
const LOCATOR_COLOR = 0x6fd0ff;
const LOCATOR_SELECTED = 0xffffff;

// Standard, Standard + Wireframe, Clay, Clay + Wireframe, Pathtracer (imageViewer_shadingModes.js).
export const MATERIAL_MODES = SHADING_MODES;

function setting(id, fallback) {
    try {
        const v = app.extensionManager.setting.get(id);
        return v === undefined || v === null ? fallback : v;
    } catch (e) {
        return fallback;
    }
}

export class Model3DView {
    /**
     * @param {HTMLElement} host   the viewport the view is laid over
     * @param {object} hooks
     *   resolveResource(name, frame) → URL for a file the model references
     *   onLoaded(frame, stats), onError(frame, message), onThumbnail(frame, dataUrl)
     */
    constructor(host, hooks = {}) {
        this.host = host;
        this.hooks = hooks;
        this.root = null;
        this.libs = null;
        this.stats = null;
        // Settings → ComfyUI Image Viewer; the grid can follow ComfyUI's own 3D setting.
        // A setting kept from before the five modes reads as the nearest one (Normal -> Standard ...).
        this.materialMode = cleanShading(pref(PREF.material3d));
        this._backdrop = pref(PREF.background3d);          // grey / black / gradient (imageViewer_view3dBackdrop.js)
        const grid = pref(PREF.grid3d);
        this.showGrid = grid === "on" ? true : grid === "off" ? false
            : !!setting("Comfy.Load3D.ShowGrid", true);
        this.exposure = 1;
        this.channelFilter = "";
        this._loadId = 0;
        this._raf = 0;
        this._originals = new Map();
        // Previz scene: item id -> { item, root, key, mixer, clips, camera, helper }
        this._entries = new Map();
        this.scene3d = null;          // the scene data this view is showing
        this.sceneFrame = 0;          // where the timeline is (frames, not a media frame)
        this.selected = null;
        this._thumbId = 0;
        this.gizmoMode = "translate";
        // Local by default: a shape you have turned should move along its own
        // axes, which is what "forward" means once something is placed.
        this.gizmoSpace = "local";
    }

    get doc() { return this.host.ownerDocument; }
    get win() { return this.doc.defaultView || window; }

    // ── DOM ──────────────────────────────────────────────────────────────────

    _buildDom() {
        const d = this.doc;
        const el = (tag, cls, text) => {
            const n = d.createElement(tag);
            if (cls) n.className = cls;
            if (text !== undefined) n.textContent = text;
            return n;
        };
        const root = el("div", "model-view");
        root.id = "model-view";

        // A menu bar across the top (Maya's panel menus, Blender's header): the
        // panel fills its menus in (hooks.buildMenuBar), the view keeps the
        // shading, grid, display and layout controls at its right end. Below it
        // the stage: the canvas, the gate and the panes of a multi-view
        // (imageViewer_view3dPanes.js). The gizmo tools are a column at the
        // stage's left edge, as Maya's and Blender's toolboxes are.
        const menubar = el("div", "model-menubar");
        const menus = el("div", "model-mb-menus");
        const look = el("div", "model-mb-right");
        menubar.append(menus, look);
        const stage = el("div", "model-stage");
        const tools = el("div", "model-toolcol");
        const modeSel = el("select", "model-mode");
        modeSel.title = "Shading";
        for (const [value, label] of MATERIAL_MODES) {
            const o = el("option", "", label);
            o.value = value;
            modeSel.appendChild(o);
        }
        modeSel.onchange = () => this.setMaterialMode(modeSel.value);

        const gridBtn = el("button", "model-btn model-grid-btn", "Grid");
        gridBtn.title = "Show / hide the grid";
        gridBtn.onclick = () => this.setGrid(!this.showGrid);
        // Its options (size, spacing, major lines) open from the caret beside it.
        const gridMoreBtn = el("button", "model-btn model-grid-more", "▾");
        gridMoreBtn.title = "Grid options: size, spacing, major lines";
        gridMoreBtn.onclick = (e) => { e.stopPropagation(); this.toggleGridMenu(); };

        const displayBtn = this._dispBuildButton(el);
        // Houdini's viewport layouts: ONE button that toggles between one view and the split layout used last
        // (Sebastian 2026-11-19), its caret the View > Layout menu (every layout).
        const layoutBtn = el("button", "model-btn model-icon-btn model-layout-btn", "1");
        layoutBtn.onclick = () => this.togglePaneLayout();
        const layoutMoreBtn = el("button", "model-btn model-layout-more", "▾");
        layoutMoreBtn.title = "Layout: one view, two side by side, two stacked, one big and two small, four views";
        layoutMoreBtn.onclick = (e) => {
            e.stopPropagation();
            if (this.hooks.openLayoutMenu) this.hooks.openLayoutMenu(layoutMoreBtn);
        };
        look.append(modeSel, gridBtn, gridMoreBtn, displayBtn, layoutBtn, layoutMoreBtn);

        // The gizmo tools, beside the object they act on, with the same keys (Q / W / E / R / X).
        const toolBtns = {};
        for (const [mode, label, key, icon] of [
            ["select", "Select", "Q", "icon-pointer"],
            ["translate", "Move", "W", "icon-move3d"],
            ["rotate", "Rotate", "E", "icon-rotate3d"],
            ["scale", "Scale", "R", "icon-scale3d"],
        ]) {
            const b = el("button", "model-btn model-icon-btn", label);
            b.title = mode === "select"
                ? "Select: click or drag a box, no gizmo (Q) - Shift toggles, Ctrl takes out, Ctrl+Shift adds"
                : `${label} the selected item (${key})`;
            b.dataset.tool = mode;
            b.onclick = () => this.setGizmoMode(mode);
            if (this.hooks.setIcon) this.hooks.setIcon(b, icon);
            toolBtns[mode] = b;
            tools.append(b);
        }
        // Measure distances and angles (imageViewer_view3dMeasure.js); a tool of its own, so the gizmo steps aside.
        const measureBtn = el("button", "model-btn model-icon-btn model-measure-btn", "Measure");
        measureBtn.dataset.tool = "measure";
        measureBtn.onclick = () => this.toggleMeasure();
        if (this.hooks.setIcon) this.hooks.setIcon(measureBtn, "icon-ruler");
        tools.append(measureBtn);
        tools.append(el("div", "model-toolcol-sep"));
        const spaceBtn = el("button", "model-btn model-icon-btn", "World");
        spaceBtn.dataset.tool = "space";
        spaceBtn.onclick = () => this.setGizmoSpace(this.gizmoSpace === "local" ? "world" : "local");
        tools.append(spaceBtn);
        // Move the pivot instead of the item (Maya's Insert): the gizmo then
        // drags the point the item turns about, and the item stays where it is.
        const pivotBtn = el("button", "model-btn model-icon-btn", "Pivot");
        pivotBtn.dataset.tool = "pivot";
        pivotBtn.onclick = () => {
            if (this.hooks.onPivotMode) this.hooks.onPivotMode(); else this.setPivotMode(!this.pivotMode);
        };
        if (this.hooks.setIcon) this.hooks.setIcon(pivotBtn, "icon-axis3d");
        tools.append(pivotBtn);
        // Snapping (imageViewer_view3dSnap.js): on / off, and what to snap to from its caret or a right-click.
        tools.append(this._snapBuildButton(el));
        // Walk (or fly) through the world. Shown only where the scene can be moved
        // through (hooks.canWalk); the same switch as Shift+J, so it lights up however walking was started.
        const walkBtn = el("button", "model-btn model-icon-btn", "Walk");
        walkBtn.dataset.tool = "walk";
        walkBtn.onclick = () => { if (this.hooks.onWalkToggle) this.hooks.onWalkToggle(); else this.walkToggle(); };
        if (this.hooks.setIcon) this.hooks.setIcon(walkBtn, "icon-footprints");
        tools.append(walkBtn);

        const status = el("div", "model-status");

        // The resolution gate: the picture the camera you are looking through
        // actually takes, with the rest of the view dimmed around it — Maya's
        // gate mask. Four shades and a frame; none of it takes the mouse.
        const gate = el("div", "model-gate");
        const shades = ["top", "bottom", "left", "right"].map((side) => {
            const n = el("div", `model-gate-shade ${side}`);
            gate.append(n);
            return n;
        });
        const gateFrame = el("div", "model-gate-frame");
        const gateLabel = el("div", "model-gate-label");
        gateFrame.append(gateLabel);
        gate.append(gateFrame);

        stage.append(gate);
        root.append(menubar, stage, tools, status);
        this.root = root;
        this.stage = stage;
        this.ui = { menubar, menus, look, displayBtn, modeSel, gridBtn, gridMoreBtn, layoutBtn, layoutMoreBtn, toolBtns, tools, measureBtn, spaceBtn, pivotBtn, walkBtn, status,
                    gate, shades, gateFrame, gateLabel };
        if (this.hooks.buildMenuBar) this.hooks.buildMenuBar(menus, this);
        this._paneBuild();
        this._syncToolbar();
        this.host.appendChild(root);
    }

    _syncToolbar() {
        if (!this.ui) return;
        this.ui.modeSel.value = this.materialMode;
        this.ui.gridBtn.classList.toggle("active", this.showGrid);
        if (this._dispMenuSync) this._dispMenuSync();
        if (this.ui.layoutBtn && this._panes) {
            // The button shows the layout that is up, and says what a click goes to.
            const b = this.ui.layoutBtn;
            const single = this._panes.layout === "single";
            const to = single ? (this._panes.lastSplit || "quad") : "single";
            const name = (PANE_LAYOUTS.find(([l]) => l === to) || [, to])[1].toLowerCase();
            if (b.dataset.layout !== this._panes.layout) {
                b.dataset.layout = this._panes.layout;
                b.textContent = single ? "1" : "4";
                if (this.hooks.setIcon) this.hooks.setIcon(b, single ? "icon-square" : "icon-layout-grid");
            }
            b.title = `${single ? "One view" : "Split views"} - click for ${name} (the caret: every layout)`;
            b.classList.toggle("active", !single);
        }
        for (const [mode, btn] of Object.entries(this.ui.toolBtns || {})) {
            btn.classList.toggle("active", mode === this.gizmoMode && !this._msOn && !(this._me && this._me.tool));
        }
        if (this._mtToolsSync) this._mtToolsSync();
        if (this.ui.measureBtn) {
            const on = !!this._msOn;
            this.ui.measureBtn.classList.toggle("active", on);
            this.ui.measureBtn.title = on
                ? "Measuring: click points for distances and angles, drag one to move it, Esc to clear - click (or Q / W / E / R) to stop (M)"
                : "Measure distances and angles: click points in the view (M)";
        }
        if (this._snapSyncButton) this._snapSyncButton();
        const space = this.ui.spaceBtn;
        if (space) {
            const local = this.gizmoSpace === "local";
            space.textContent = local ? "Local" : "World";
            space.classList.toggle("active", local);
            space.title = local
                ? "Gizmo axes: the item's own — click for the world's (X)"
                : "Gizmo axes: the world's — click for the item's own (X)";
            if (this.hooks.setIcon) this.hooks.setIcon(space, local ? "icon-globe-off" : "icon-globe");
        }
        if (this.ui.pivotBtn) {
            this.ui.pivotBtn.classList.toggle("active", !!this.pivotMode);
            this.ui.pivotBtn.title = this.pivotMode
                ? "Moving the pivot: the gizmo drags the point the item turns about - click to move the item again (Insert)"
                : "Move the pivot: drag the point the selected item turns about, the item stays where it is (Insert)";
        }
        const walk = this.ui.walkBtn;
        if (walk) {
            const on = !!this._walk;
            walk.classList.toggle("active", on);
            walk.style.display = !on && this.hooks.canWalk && !this.hooks.canWalk() ? "none" : "";
            walk.title = on
                ? "Walking: hold the left mouse button and drag to look, W A S D to move - click to stop (Shift+J, Esc)"
                : "Walk through the world: hold the left mouse button and drag to look, W A S D to move (Shift+J)";
        }
    }

    /** Light the panel buttons from the dock, which is what actually knows. */
    setPanelStates(states) {
        // The panel toggles are the menu bar's Windows menu now, which asks the dock when it opens.
        this._panelStates = states || null;
    }

    _setStatus(text, isError = false) {
        if (!this.ui) return;
        this.ui.status.textContent = text || "";
        this.ui.status.classList.toggle("error", !!isError);
        this.ui.status.style.display = text ? "block" : "none";
    }

    // ── Renderer ─────────────────────────────────────────────────────────────

    _initScene() {
        const { THREE } = this.libs;
        const scene = new THREE.Scene();

        // ComfyUI's LightingManager rig, intensities scaled by its setting.
        const intensity = Number(setting("Comfy.Load3D.LightIntensity", 3)) || 3;
        this.lights = [];
        const add = (light, mult, pos) => {
            if (pos) light.position.set(...pos);
            light.userData.mult = mult;
            light.intensity = intensity * mult;
            scene.add(light);
            this.lights.push(light);
        };
        add(new THREE.AmbientLight(0xffffff), 0.5);
        add(new THREE.DirectionalLight(0xffffff), 0.8, [0, 10, 10]);
        add(new THREE.DirectionalLight(0xffffff), 0.5, [0, 10, -10]);
        add(new THREE.DirectionalLight(0xffffff), 0.3, [-10, 0, 0]);
        add(new THREE.DirectionalLight(0xffffff), 0.3, [10, 0, 0]);
        add(new THREE.DirectionalLight(0xffffff), 0.2, [0, -10, 0]);

        // Size, spacing and major lines from the grid options (imageViewer_view3dGrid.js).
        this.grid = this._gridMake(THREE);
        this.grid.visible = this.showGrid;
        scene.add(this.grid);
        this.scene = scene;
        // The world origin's marker, beside the grid (imageViewer_view3dGrid.js).
        this._gridOriginSync();

        this.camera = new THREE.PerspectiveCamera(35, 1, 0.01, 10000);
        this.camera.position.set(10, 10, 10);
        this.camera.lookAt(0, 0, 0);
        this.scene = scene;
        // "+ Wireframe" shading draws the edges after the scene (imageViewer_view3dWire.js).
        this._wireInstall();

        this.materials = {
            // A grey override: the scene's lights shade it, and a soft fill from the camera
            // (imageViewer_clayMatcap.js) keeps the shapes readable where they do not reach.
            clay: this._clayMaterial(THREE),
            // Not a shading mode any more: the Render panel's normals pass asks for it.
            normal: new THREE.MeshNormalMaterial({ side: THREE.DoubleSide }),
            wireframe: new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true }),
            // What STL and face-less PLY geometry is drawn with; neither format
            // carries a material of its own.
            plain: new THREE.MeshStandardMaterial({ color: 0x808080, metalness: 0.1, roughness: 0.8, side: THREE.DoubleSide }),
        };
        this.clock = new THREE.Clock();
    }

    _clayMaterial(THREE, flat = false) {
        if (!this._clayMatcap) {
            const size = 128;
            const tex = new THREE.DataTexture(clayMatcapPixels(size), size, size, THREE.RGBAFormat);
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.magFilter = THREE.LinearFilter;
            tex.minFilter = THREE.LinearFilter;
            tex.needsUpdate = true;
            this._clayMatcap = tex;
        }
        const mat = new THREE.MeshStandardMaterial({
            color: CLAY_GREY, roughness: 0.85, metalness: 0, side: THREE.DoubleSide, flatShading: flat,
        });
        mat.name = flat ? "clay-flat" : "clay";
        const matcap = this._clayMatcap;
        // One value for both clay materials: the fill is on only while the default lights
        // are (`_lightsFrame`), so a scene with lights of its own is lit by them alone.
        if (!this._clayFill) this._clayFill = { value: CLAY_FILL };
        const fill = this._clayFill;
        // The camera-relative fill, added as light the surface gives off: what a matcap
        // material looks up, from the same normal the lights shade with.
        mat.onBeforeCompile = (shader) => {
            shader.uniforms.ivClayMatcap = { value: matcap };
            shader.uniforms.ivClayFill = fill;
            shader.fragmentShader = shader.fragmentShader
                .replace("void main() {", "uniform sampler2D ivClayMatcap;\nuniform float ivClayFill;\nvoid main() {")
                .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
                {
                    vec3 ivDir = normalize( vViewPosition );
                    vec3 ivX = normalize( vec3( ivDir.z, 0.0, - ivDir.x ) );
                    vec3 ivY = cross( ivDir, ivX );
                    vec2 ivUv = vec2( dot( ivX, normal ), dot( ivY, normal ) ) * 0.495 + 0.5;
                    totalEmissiveRadiance += ivClayFill * texture2D( ivClayMatcap, ivUv ).rgb;
                }`);
        };
        mat.customProgramCacheKey = () => "imageviewer-clay";
        return mat;
    }

    /**
     * The look's material for this mesh. A mesh without normals (a USD layout's display copy
     * carries none) gets a variant that works them out per face: with none, every pixel of
     * it was the same grey (Sebastian 2026-12-01, a warehouse in Clay).
     */
    _lookMaterial(look, mesh) {
        const mat = this.materials && this.materials[look];
        if (!mat) return null;
        const g = mesh.geometry;
        if (!g || !g.getAttribute || g.getAttribute("normal")) return mat;
        this._flatLooks = this._flatLooks || {};
        if (!this._flatLooks[look]) {
            const THREE = this.libs.THREE;
            this._flatLooks[look] = look === "clay" ? this._clayMaterial(THREE, true)
                : Object.assign(mat.clone(), { flatShading: true });
        }
        return this._flatLooks[look];
    }

    // The canvas and everything bound to it. Rebuilt after the viewer moves
    // between windows: WebGL, rAF and ResizeObserver all belong to one document.
    _initRenderer() {
        const { THREE, OrbitControls } = this.libs;
        if (this._frameCopy) { this._frameCopy.remove(); this._frameCopy = null; }
        const canvas = this.doc.createElement("canvas");
        canvas.className = "model-canvas";
        this.stage.insertBefore(canvas, this.stage.firstChild);
        this._paneHookCanvas(canvas);

        // alpha: a render can be asked for with a transparent background. The
        // clear colour is opaque otherwise, so the view looks the same.
        const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
        renderer.setPixelRatio(this.win.devicePixelRatio || 1);
        // Linear tone mapping at exposure 1 is the same picture as none at all,
        // and it is what lets the viewer's exposure slider work on a model.
        renderer.toneMapping = THREE.LinearToneMapping;
        renderer.toneMappingExposure = this.exposure;
        const bg = String(setting("Comfy.Load3D.BackgroundColor", "282828")).replace(/^#/, "");
        renderer.setClearColor(new THREE.Color("#" + bg));
        this._backdropGrey = bg;           // "Grey" is ComfyUI's own colour; black / gradient: _backdropSync
        this._backdropClear = null;
        this.renderer = renderer;
        this.canvas = canvas;
        canvas.style.filter = this.channelFilter;
        this._ensureSpark();               // splats already in the scene need one for this renderer

        // Alt+RMB is a navigation drag, not a place to open a menu.
        canvas.addEventListener("contextmenu", (e) => e.preventDefault());
        // Capture phase: the orbit controls also listen for pointerdown, and
        // which of them may have the drag is decided here first.
        canvas.addEventListener("pointerdown", (e) => this._onPointerDown(e), true);
        canvas.addEventListener("pointerup", (e) => this._onPointerUp(e));
        canvas.addEventListener("pointermove", (e) => this._tumbleMove(e));
        // Where the pointer is, read before the gizmo moves anything (snapping, imageViewer_view3dSnap.js).
        canvas.addEventListener("pointermove", (e) => this._snapTrackPointer(e), true);
        canvas.addEventListener("pointercancel", (e) => this._tumbleEnd(e));
        // Alt can be pressed or let go while the pointer just sits there.
        canvas.addEventListener("pointermove", (e) => {
            if (!!e.altKey !== this.root.classList.contains("navigating")) this._applyNavButtons(e.altKey);
        });

        const controls = new OrbitControls(this.activeCameraObject(), canvas);
        controls.enableDamping = true;
        if (this._target) controls.target.copy(this._target);
        // Navigating while looking through a scene camera IS moving that camera.
        // The scene takes every step of it (`live`, so the panel's numbers
        // follow the tumble) and the full update — panel, node widget, saved
        // state — lands once the drag ends.
        const reportCamera = (live) => {
            // The scene camera the active pane looks through; a flat view's camera is its own.
            const id = this.paneThroughId();
            if (!id || !this.hooks.onCameraMoved) return;
            const entry = this._entries.get(id);
            if (!entry || !entry.camera) return;
            this.hooks.onCameraMoved(id, this._aimReported(id, this.readTransform(this.activeCameraObject(),
                                                            entry.item)), live);
        };
        this._reportCamera = reportCamera;
        controls.addEventListener("change", () => {
            // The controls looked at their centre: a scene camera's roll goes back on.
            if (this._navigating) { this._navMoved = true; this._aimNavChange(); reportCamera(true); }
            this.requestRender();
        });
        controls.addEventListener("start", () => {
            this._navigating = true;
            this._navMoved = false;
            // Their centre onto the camera's view axis, or its target (imageViewer_cameraAim3d.js).
            this._aimNavStart();
        });
        controls.addEventListener("end", () => {
            this._navigating = false;
            // A gesture that moved nothing (a click, a gizmo drag the orbit
            // controls only touched) reports nothing: a snapshot for nothing
            // would sit in the undo line in front of the edit the user means.
            if (this._navMoved) reportCamera(false);
            this._navMoved = false;
            if (this._paneCamMoved) this._paneCamMoved();
        });
        controls.update();
        this.controls = controls;
        this._applyNavButtons(false);

        const RO = this.win.ResizeObserver;
        if (RO) {
            this._ro = new RO(() => this._resize());
            this._ro.observe(this.root);
        }
        this._resize();
    }

    /**
     * Maya's navigation: nothing moves the camera unless Alt is held, and then
     *   Alt + left   tumbles (orbit)
     *   Alt + middle tracks  (pan)
     *   Alt + right  dollies (zoom)
     * The wheel always zooms, as it does everywhere.
     *
     * With Alt up, the left button belongs to the scene — picking an object and
     * dragging the gizmo — so orbiting is Alt+left, as in Maya. Every 3D tab is
     * a scene, so there is no second mapping to remember.
     */
    _applyNavButtons(alt) {
        // Alt is the navigation modifier, so it is also what turns the pointer
        // into a hand; without it the pointer picks and drags like any other.
        if (this.root) this.root.classList.toggle("navigating", !!alt);
        if (!this.controls || !this.libs) return;
        const { THREE } = this.libs;
        const M = THREE.MOUSE;
        if (alt) {
            // Tumbling is done here rather than by the orbit controls, which
            // can only turn around the point they look at (see _tumbleStart).
            // A flat view does not tumble: Alt+left pans it.
            this.controls.mouseButtons = { LEFT: this._paneOrthoActive() ? M.PAN : null, MIDDLE: M.PAN, RIGHT: M.DOLLY };
            this.controls.enabled = true;
            return;
        }
        this.controls.mouseButtons = {
            // Nothing: the left button picks, and drags the gizmo. Orbiting is
            // Alt+left, as in Maya — the same everywhere, on one model or fifty.
            LEFT: null,
            MIDDLE: M.PAN,
            RIGHT: M.PAN,
        };
        this.controls.enabled = true;
    }

    // Click to select, drag to navigate: which one is decided by Alt, and a
    // click only counts as a pick when the pointer stayed put.
    _onPointerDown(e) {
        this._applyNavButtons(e.altKey);
        // A point asked for on the geometry (Matchmove's pins) has the left button first (Alt still navigates).
        if (this._pp && this._ppDown(e)) {
            this._downAt = null;
            e.stopImmediatePropagation();
            e.preventDefault();
            return;
        }
        // The measure tool has the left button while it is on (Alt still navigates).
        if (this._msOn && this._msDown(e)) {
            this._downAt = null;
            e.stopImmediatePropagation();
            e.preventDefault();
            return;
        }
        // Editing a mesh: a press picks its vertices, edges or faces (Alt still navigates).
        if (this._me && this._meDown(e)) {
            this._downAt = null;
            e.stopImmediatePropagation();
            e.preventDefault();
            return;
        }
        // The scatter brush has the left button while it is on (Alt still navigates).
        if ((this._sp && this._spDown(e)) || (this._tb && this._tbDown(e))) {
            this._downAt = null;
            e.stopImmediatePropagation();
            e.preventDefault();
            return;
        }
        this._downAt = { x: e.clientX, y: e.clientY, button: e.button, alt: e.altKey };
        this._mqJustBoxed = false;
        // K held: the drag scrubs the timeline, and nothing else may have it.
        if (!e.altKey && this._kscrubDown(e)) {
            this._downAt = null;
            e.stopImmediatePropagation();
            e.preventDefault();
            return;
        }
        // Alt on a gizmo handle: the drag moves a copy (imageViewer_view3dAltDup.js); elsewhere Alt+left tumbles.
        if (this._altDupDown(e)) return;
        if (e.altKey && e.button === 0) { if (!this._paneOrthoActive()) this._tumbleStart(e); }
        else if (this.scene3d && this._mqDown(e) && this.gizmoMode === "select") {
            // The Select tool has no gizmo to hand the press to.
            e.stopImmediatePropagation();
        }
    }

    // ── Tumbling about what is under the cursor ──────────────────────────────

    /**
     * Maya's "tumble on object": Alt+left turns the camera about the point of
     * the object under the cursor, so whatever you pressed on stays where it
     * is on screen while the view swings around it. Pressed on empty space, it
     * turns about the orbit centre as before.
     *
     * Orbit controls can only circle the point they look at, and making them
     * look at the object would jerk the view over to it. So the camera is
     * turned here, rigidly about the pivot: a yaw about the world's up axis and
     * a pitch about the camera's own right, both through the pivot — the view
     * never rolls. The orbit centre is moved onto the view axis at the
     * object's depth, which changes nothing on screen and means a dolly
     * afterwards heads for the object too. Works on the free camera and on
     * any scene camera you are looking through.
     */
    _tumbleStart(e) {
        if (!this.controls || !this.libs || !this.canvas) return;
        const { THREE } = this.libs;
        const cam = this.activeCameraObject();
        const hit = this._surfaceUnder(e);
        const pos = cam.getWorldPosition(new THREE.Vector3());
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.getWorldQuaternion(new THREE.Quaternion()));
        // A scene camera: the orbit centre on its view axis first; one with a
        // look-at target tumbles about that target, whatever is under the cursor.
        this._aimNavStart();
        const aimed = this._aimNav && this._entries.get(this._aimNav.id) && this._entries.get(this._aimNav.id).aimTarget;
        let pivot;
        if (hit && !aimed) {
            pivot = hit.clone();
            // The orbit centre onto the view axis, at the hit's depth: nothing
            // on screen moves, and the controls stay consistent.
            const depth = Math.max(1e-3, pivot.clone().sub(pos).dot(fwd));
            this.controls.target.copy(pos).addScaledVector(fwd, depth);
        } else {
            pivot = this.controls.target.clone();
        }
        this._tumble = { pivot, x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
        try { this.canvas.setPointerCapture(e.pointerId); } catch (_) { /* synthetic */ }
    }

    /** The world point of visible geometry under the pointer, or null. */
    _surfaceUnder(e) {
        const { THREE } = this.libs;
        const rect = this.canvas.getBoundingClientRect();
        const ndc = new THREE.Vector2(
            ((e.clientX - rect.left) / rect.width) * 2 - 1,
            -((e.clientY - rect.top) / rect.height) * 2 + 1);
        const ray = new THREE.Raycaster();
        ray.setFromCamera(ndc, this.activeCameraObject());
        const roots = [];
        for (const entry of this._entries.values()) {
            if (entry.object && entry.root.visible) roots.push(entry.root);
        }
        const shown = (node) => {
            for (let n = node; n; n = n.parent) if (n.visible === false) return false;
            return true;
        };
        for (const hit of ray.intersectObjects(roots, true)) {
            if ((hit.object.isMesh || hit.object.isPoints) && shown(hit.object)) return hit.point;
        }
        return null;
    }

    _tumbleMove(e) {
        const t = this._tumble;
        if (!t || e.pointerId !== t.id || !this.libs) return;
        const dx = e.clientX - t.x, dy = e.clientY - t.y;
        if (!dx && !dy) return;
        t.x = e.clientX; t.y = e.clientY;
        const { THREE } = this.libs;
        const cam = this.activeCameraObject();
        const h = Math.max(1, this.canvas.clientHeight);
        // The same rate as the orbit controls: a drag the height of the view
        // is a full turn.
        const yaw = -2 * Math.PI * dx / h * this.controls.rotateSpeed;
        let pitch = -2 * Math.PI * dy / h * this.controls.rotateSpeed;

        const up = new THREE.Vector3(0, 1, 0);
        const q = cam.quaternion;
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
        // Stop short of looking straight up or down, where "up" stops meaning
        // anything and the view would flip.
        const polar = Math.acos(Math.min(1, Math.max(-1, fwd.dot(up))));
        const LIMIT = 0.01;
        pitch = Math.min(Math.max(pitch, -(polar - LIMIT)), Math.PI - LIMIT - polar);
        const turn = new THREE.Quaternion().setFromAxisAngle(up, yaw)
            .multiply(new THREE.Quaternion().setFromAxisAngle(right, pitch));

        const about = (p) => p.sub(t.pivot).applyQuaternion(turn).add(t.pivot);
        about(cam.position);
        cam.quaternion.premultiply(turn);
        about(this.controls.target);
        cam.updateMatrixWorld();
        if (!t.moved) { t.moved = true; this._navigating = true; }
        if (this._reportCamera) this._reportCamera(true);
        this.requestRender();
    }

    _tumbleEnd(e) {
        const t = this._tumble;
        if (!t || (e && e.pointerId !== t.id)) return;
        this._tumble = null;
        try { this.canvas.releasePointerCapture(t.id); } catch (_) { /* gone */ }
        if (t.moved) {
            this._navigating = false;
            if (this._reportCamera) this._reportCamera(false);
        }
    }

    _onPointerUp(e) {
        this._tumbleEnd(e);
        // An Alt press on a handle that never became a drag.
        if (!this._altDupOn) this._altDupArmed = false;
        const d = this._downAt;
        this._downAt = null;
        // A right click that did not drag (a drag pans): the context menu for what is under it.
        if (d && d.button === 2 && !d.alt && this.scene3d && this.hooks.onContextMenu && !this._walk
            && Math.abs(e.clientX - d.x) <= 4 && Math.abs(e.clientY - d.y) <= 4) {
            const hit = this._me ? null : this._pick(e);
            this.hooks.onContextMenu({ id: hit, x: e.clientX, y: e.clientY, meshEditing: !!this._me });
            return;
        }
        if (!d || d.button !== 0 || d.alt || !this.scene3d) return;
        if (this._me) return;
        if (this._mqJustBoxed) { this._mqJustBoxed = false; return; }
        if (Math.abs(e.clientX - d.x) > 3 || Math.abs(e.clientY - d.y) > 3) return;
        if (this.gizmo && this.gizmo.dragging) return;
        // A press on a camera target's gizmo is that gizmo's, not a pick.
        if (this._aimGizmoHot()) return;
        if (this._walk) return;
        const pin = this.pickFeedbackPin(e);
        if (pin && this.hooks.onPinClick) { this.hooks.onPinClick(pin); return; }
        if (this._placingNote && this.hooks.onFeedbackRequest) {
            this._placingNote = false;
            this.root.classList.remove("placing-note");
            this.hooks.onFeedbackRequest(this.worldPointAt(e), this.feedbackView());
            return;
        }
        const hit = this._pick(e);
        // Maya's modifiers: Shift toggles, Ctrl takes out, Ctrl+Shift adds -
        // all clear of Alt, which is navigation's.
        const mode = e.ctrlKey || e.metaKey ? (e.shiftKey ? "add" : "remove") : e.shiftKey ? "toggle" : "replace";
        if (this.hooks.onMarquee) this.hooks.onMarquee(hit ? [hit] : [], mode);
        else if (this.hooks.onPick) this.hooks.onPick(hit, !!e.shiftKey);
    }

    /** Why an item has nothing on screen, or "" when it is fine. */
    itemError(id) {
        const entry = this._entries.get(id);
        return (entry && entry.error) || "";
    }

    /** The scene item under the pointer, or null. */
    _pick(e) {
        if (!this.libs || !this.canvas) return null;
        const { THREE } = this.libs;
        const rect = this.canvas.getBoundingClientRect();
        const ndc = new THREE.Vector2(
            ((e.clientX - rect.left) / rect.width) * 2 - 1,
            -((e.clientY - rect.top) / rect.height) * 2 + 1);
        const ray = new THREE.Raycaster();
        ray.setFromCamera(ndc, this.activeCameraObject());
        const roots = [];
        for (const entry of this._entries.values()) {
            if (entry.object) roots.push(entry.root);
            // A camera has no geometry; its frustum lines are what you click.
            if (entry.helper && entry.helper.visible) roots.push(entry.helper);
        }
        const pc = this.activeCameraObject();
        ray.params.Line.threshold = pc.isOrthographicCamera
            ? (pc.top - pc.bottom) / (pc.zoom || 1) * 0.01
            : 0.05 * (pc.position.length() || 1);
        // What the Display menu hides cannot be clicked either.
        ray.layers.mask = this._dispMask();
        // A template or a reference layer's items are seen through: the click
        // goes on to whatever is behind them.
        const layers = this._layerStates || null;
        const hits = ray.intersectObjects(roots, true).filter((hit) => {
            // Three's raycaster does not ask `visible`: a hidden control (a limb's
            // unused IK or FK side, _rigSyncIdle) is not there to click.
            if (hit.object.isLine && hit.object.visible === false) return false;
            // Nor does it ask the parents': a hidden item (its eye off, a hidden
            // parent, a prim switched off inside it) is not there to click either.
            // A splat's bounds box is invisible on purpose and stands for the splat.
            const proxy = hit.object.name === "splatbounds"
                || (hit.object.userData && hit.object.userData.imageViewerSplatBounds);
            if (proxy ? !this._shownUp(hit.object.parent) : !this._shownUp(hit.object)) return false;
            let node = hit.object;
            while (node && !node.userData.imageViewerItemId) node = node.parent;
            return !node || isPickable(layers, node.userData.imageViewerItemId);
        });
        if (!hits.length) return null;
        const idOf = (hit) => {
            let node = hit.object;
            while (node && !node.userData.imageViewerItemId) node = node.parent;
            return node ? node.userData.imageViewerItemId : null;
        };
        // Rig controls are drawn over the character, so they win the click
        // even when the body is nearer.
        for (const hit of hits) {
            const id = idOf(hit);
            const e = id && this._entries.get(id);
            if (e && e.isControl && e.root.visible) return id;
        }
        return idOf(hits[0]);
    }

    _disposeRenderer() {
        // Walking is bound to this canvas and its document; a rebuilt one
        // starts standing still.
        if (this._walk) this.walkExit();
        // So is the scatter brush.
        if (this._sp) this.scatterPaintEnd();
        if (this._tb) this.terrainBrushEnd();
        // An erosion's render targets belong to this renderer.
        if (this._te) this.terrainErodeEnd(false);
        if (this._raf && this._rafWin) {
            try { this._rafWin.cancelAnimationFrame(this._raf); } catch (e) {}
        }
        this._raf = 0;
        if (this._ro) { this._ro.disconnect(); this._ro = null; }
        // The path tracer's buffers belong to this renderer's context.
        this._ptDispose();
        // The gizmo listens on the canvas. Keeping it across a rebuild left its
        // handles bound to a canvas that no longer exists — they drew, and
        // dragging them did nothing. It is rebuilt by _syncSelection below.
        if (this.gizmo) {
            this.gizmo.detach();
            this.gizmo.dispose();
            this.gizmo = null;
        }
        if (this.gizmoHelper) {
            this.scene.remove(this.gizmoHelper);
            this.gizmoHelper = null;
        }
        // The camera target's gizmo is bound to the canvas too.
        this._aimDisposeGizmo();
        // Spark's renderer belongs to the WebGL renderer it was made with; the
        // rebuilt one gets its own (_ensureSpark, from _initRenderer).
        if (this._spark) {
            this.scene.remove(this._spark);
            this._spark = null;
        }
        if (this._paneSparksDrop) this._paneSparksDrop();
        if (this.controls) {
            this._target = this.controls.target.clone();
            this.controls.dispose();
            this.controls = null;
        }
        if (this.renderer) {
            this.renderer.dispose();
            this.renderer = null;
        }
        clearBlenderPreviews(this);
        if (this.canvas) { this.canvas.remove(); this.canvas = null; }
    }

    _resize() {
        if (!this.renderer || !this.root) return;
        const w = Math.max(1, this.stage.clientWidth);
        const h = Math.max(1, this.stage.clientHeight);
        this.renderer.setSize(w, h, false);
        this._worldResize(w, h);
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
        // A scene camera's lens depends on the viewport too, when you are
        // looking through it: the gate is fitted inside, and the view around it.
        for (const entry of this._entries.values()) {
            if (entry.camera) {
                const at0 = evaluateIn(this.scene3d, entry.item, this.sceneFrame);
                this._applyLens(entry, at0.fov, at0.ortho);
            }
        }
        this._syncGate();
        this._panePlace();
        this.requestRender();
    }

    _sceneCameraObjects() {
        const out = [];
        for (const e of this._entries.values()) if (e.camera) out.push(e.camera);
        return out;
    }

    /**
     * Point the orbit controls and the gizmo at whatever camera the viewport is
     * rendering through.
     *
     * Binding this once, when the camera is chosen, was not enough: a camera
     * added and looked through in the same breath has no 3D object yet, so the
     * controls fell back to the free camera and stayed there — tumbling moved a
     * camera nobody was looking through, and the scene camera never changed.
     * Checked whenever the scene or the frame changes; it is an identity test.
     */
    _syncControlsCamera() {
        if (!this.controls) return;
        const cam = this.activeCameraObject();
        if (this.controls.object === cam) return;
        this._bindControls(cam, this.controls.target.clone());
    }

    /**
     * The orbit controls go over to `cam`, circling `target`. Nothing on screen
     * may move by that: OrbitControls.update() makes its camera look at the
     * centre, so a centre off the camera's own view axis turned the camera
     * towards it - a scene camera looked through jumped whenever the controls
     * came back to it (the pointer crossing into its pane, a reload, Look
     * through), and lost its roll (Sebastian 2026-11-19: "camera constantly
     * jumps"). So a perspective camera's centre goes onto its view axis at the
     * target's depth, and a scene camera is not update()d at all (its place is
     * the scene's; the controls update it on each step of a drag).
     */
    _bindControls(cam, target) {
        if (!this.controls) return;
        const { THREE } = this.libs;
        const t = target.clone();
        if (cam.isPerspectiveCamera) {
            cam.updateMatrixWorld();
            const pos = cam.getWorldPosition(new THREE.Vector3());
            const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.getWorldQuaternion(new THREE.Quaternion()));
            let d = t.clone().sub(pos).dot(fwd);
            if (!(d > 1e-3)) d = Math.max(1, t.distanceTo(pos));
            t.copy(pos).addScaledVector(fwd, d);
        }
        this.controls.object = cam;
        this.controls.target.copy(t);
        if (!this._isSceneCamera(cam)) this.controls.update();
        if (this.gizmo) {
            this.gizmo.camera = cam;
            this._syncCameraGizmo(cam);
        }
    }

    // Keep the camera attached for other panes. Only the active view handles input.
    _syncCameraGizmo(cam) {
        const g = this.gizmo;
        if (!g || this._walk) return;
        g.enabled = !g.object || g.object !== cam;
        if (!g.enabled) g.axis = null;
        if (g.object && this.gizmoHelper) this.gizmoHelper.visible = g.enabled;
    }

    /** A scene camera's object (one the scene places), not the free camera or a pane's own. */
    _isSceneCamera(cam) {
        return !!(cam && cam !== this.camera && cam.userData && cam.userData.imageViewerItemId);
    }

    /**
     * The camera the mouse works through: the active pane's (a flat view's
     * own, imageViewer_view3dPanes.js), else the perspective one.
     */
    activeCameraObject() {
        // A flat view's, or an extra perspective view's (its own, or the scene camera it looks through).
        if (this.libs && this._paneOwnCamActive && this._paneOwnCamActive()) return this._paneCamera(this.paneActiveKind());
        return this._perspCameraObject();
    }

    /** The perspective view's camera: a scene camera looked through, or the free one. */
    /** The scene camera the main perspective looks through: the scene's own, unless a hook chooses one. */
    _throughCam() {
        if (!this.scene3d) return null;
        if (this.hooks.perspThrough) return this.hooks.perspThrough(this.scene3d) || null;
        return this.scene3d.activeCamera || null;
    }

    /**
     * The scene camera the main perspective draws through: the one looked through,
     * else the view's own default camera (a scene camera like any other), else
     * null - a view whose default was deleted draws through the free camera.
     * Everything that has to agree with what is on screen reads this: the drawn
     * camera, the gate, the lens, the gizmo, the aim target (imageViewer_view3dPanes.js).
     */
    _mainThroughId() {
        return this.paneThroughId ? this.paneThroughId("persp") : this._throughCam();
    }

    _perspCameraObject() {
        if (this._walk) return this.camera;
        const id = this._mainThroughId();
        const entry = id ? this._entries.get(id) : null;
        return (entry && entry.camera) || this.camera;
    }

    requestRender() {
        if (this._raf || !this.renderer) return;
        this._rafWin = this.win;
        this._raf = this._rafWin.requestAnimationFrame(() => this._tick());
    }

    _previewPane(cam, mode, pane) {
        if (!blenderEngine(mode)) return;
        previewBlender(this, cam, mode, pane || {
            slot: 0, x: 0, y: 0, w: this.stage.clientWidth, h: this.stage.clientHeight,
        }, renderSettings(this.scene3d));
    }

    _tick() {
        this._raf = 0;
        if (!this.renderer) return;
        // A render (the Render panel's, the dialog's) owns the canvas and its size until endRender: the viewport
        // is not drawn into it meanwhile (it was: the path tracer's samples showed in the 3D pane, squeezed).
        if (this._rendering) return;
        const dt = this.clock.getDelta();
        let again = false;
        // Clips are not played here: the timeline owns the clock and applyFrame
        // sets each mixer to the frame, so scrubbing and playing agree.
        // update() reports whether damping moved the camera; keep going until
        // it has settled.
        //
        // Not while they drive a scene camera looked through: update() makes
        // the camera look at the controls' centre, and doing that every frame
        // is what made every camera look at a target, its own rotation and
        // roll overruled (Sebastian 2026-11-12). The controls still update it
        // on each step of a drag, which _aimNavStart / _aimNavChange keep
        // true to the camera (imageViewer_cameraAim3d.js); no damping there,
        // since a coast after the drag would move the camera unreported.
        const sceneCam = !!(this.controls && this.controls.object && this.controls.object !== this.camera
            && this.controls.object.userData && this.controls.object.userData.imageViewerItemId);
        if (this.controls) this.controls.enableDamping = !sceneCam;
        if (this.controls && this.controls.enabled && !sceneCam && this.controls.update(dt)) again = true;
        // Wind and walking run the loop for as long as they last.
        if (this._worldTick(dt)) again = true;
        this._ptSplit = false;
        this._ptMore = false;
        // The studio lights, the shadow map and shadow casters follow the scene's own lights (imageViewer_world3d.js).
        if (this._lightsFrame) this._lightsFrame();
        this._backdropSync();
        this._blenderPreviews?.forEach(state => { state.used = false; });
        if (!this._paneRenderAll()) {
            const cam = this.activeCameraObject();
            this._dispApply(cam);
            // Path traced shading draws the view itself, sample by sample; null = draw it raster.
            const traced = this._ptViewportTick(cam);
            if (traced === null) this._worldRender(cam);
            else if (traced) again = true;
            this._previewPane(cam, this.materialMode);
        } else if (this._ptMore) {
            // Split views: the active pane is traced (_paneRenderAll), the others are raster.
            again = true;
        }
        clearBlenderPreviews(this, true);
        this._paneAxesDraw();
        this._paneLabelsSync();
        if (this._msBox) this._msPlace();
        if (this._me) this._meTick();
        if (this._keepFrame) this._frameKeep();
        this._vcamDraw?.();
        if (again) this.requestRender();
    }

    /** The viewport as last drawn, copied (the drawing buffer is not kept) so a render can stand it in for the canvas. */
    _frameKeep() {
        const c = this.canvas;
        if (!c || !c.width || !c.height) return;
        if (!this._frameCopy) {
            const cv = this.doc.createElement("canvas");
            cv.className = "model-frame-copy";
            Object.assign(cv.style, { position: "absolute", inset: "0", width: "100%", height: "100%", display: "none", pointerEvents: "none" });
            c.parentNode && c.parentNode.insertBefore(cv, c.nextSibling);
            this._frameCopy = cv;
        }
        const cv = this._frameCopy;
        if (cv.width !== c.width || cv.height !== c.height) { cv.width = c.width; cv.height = c.height; }
        try { cv.getContext("2d").drawImage(c, 0, 0); this._frameCopyOk = true; } catch (_e) { this._frameCopyOk = false; }
    }

    /** A render takes the canvas: the last viewport frame stays on screen in its place. */
    _renderFreeze(on) {
        const c = this.canvas;
        if (!c) return;
        if (on) {
            const cv = this._frameCopy;
            if (cv && this._frameCopyOk) cv.style.display = "";
            c.style.visibility = "hidden";
        } else {
            c.style.visibility = "";
            if (this._frameCopy) this._frameCopy.style.display = "none";
        }
    }

    async ensure() {
        if (!this.root) this._buildDom();
        this.root.style.display = "block";
        if (!this.libs) {
            this._setStatus("Loading the 3D viewer…");
            this.libs = await loadLibs();
            this._setStatus("");
            this._initScene();
        }
        if (!this.renderer) this._initRenderer();
    }

    /** Re-create the canvas in whatever document the host now lives in. */
    rebind() {
        if (!this.root) return;
        if (!this.renderer) return;
        this._disposeRenderer();
        this._initRenderer();
        this._syncSelection();
    }

    hide() {
        if (!this.root) return;
        this.root.style.display = "none";
    }

    /**
     * Put an already-built view back on screen after hide() — coming back to a
     * 3D tab whose scene hasn't changed, so there is nothing to load. The
     * viewport may have been resized while this was hidden, and a hidden canvas
     * is never painted, so it is measured and drawn again here.
     */
    reveal() {
        if (!this.root || !this.renderer) return false;
        this.root.style.display = "block";
        this._resize();
        this.requestRender();
        return true;
    }

    get visible() {
        return !!(this.root && this.root.style.display !== "none");
    }

    // ── Loading ──────────────────────────────────────────────────────────────

    async _load(frame, url, format) {
        const { THREE, GLTFLoader, FBXLoader, OBJLoader, STLLoader, PLYLoader } = this.libs;
        // A USD stage is composed on the server — layers, references, payloads
        // and all — and handed over as a GLB. three.js has no USD crate reader
        // (its USDCParser is a stub), so this is the only honest way to show one.
        // Both arrive as a GLB the server flattened for us.
        if (format.startsWith("usd") || format === "abc") format = "glb";
        const res = await fetch(url);
        if (!res.ok) throw new Error(`the server answered ${res.status}`);

        const manager = new THREE.LoadingManager();
        manager.setURLModifier((u) => {
            if (!u.startsWith(RES_PREFIX)) return u;
            const name = decodeURIComponent(u.slice(RES_PREFIX.length));
            return (this.hooks.resolveResource && this.hooks.resolveResource(name, frame)) || u;
        });
        // An FBX's textures (a Mixamo character's are embedded, 2-4k each) are decoded AFTER the model is
        // in the scene, and the view draws only when asked: without a frame on their arrival the model
        // stayed black until the view was moved (Sebastian 2026-12-06).
        manager.onProgress = () => this.requestRender();
        manager.onLoad = () => this.requestRender();

        if (format === "obj") {
            const group = new OBJLoader(manager).parse(await res.text());
            return { object: group, animations: [] };
        }
        const buffer = await res.arrayBuffer();
        if (SPLAT_FORMATS.includes(format) || (format === "ply" && isSplatPly(buffer))) {
            return this._loadSplat(buffer, frame, format);
        }
        if (format === "glb" || format === "gltf") {
            const gltf = await new GLTFLoader(manager).parseAsync(buffer, RES_PREFIX);
            gltf.scene.traverse((c) => {
                // A GLB without normals (Save 3D Model writes none unless the mesh
                // has them) is shaded flat, as glTF requires and ComfyUI shows it.
                if (c.isSkinnedMesh) c.frustumCulled = false;
            });
            return { object: gltf.scene, animations: gltf.animations || [] };
        }
        if (format === "fbx") {
            const fbx = new FBXLoader(manager).parse(buffer, RES_PREFIX);
            fbx.traverse((c) => { if (c.isSkinnedMesh) c.frustumCulled = false; });
            // Its unit (centimetres = 1, metres = 100): three.js keeps it only when the file's top is not one group.
            const usf = fbxUnitScaleFactor(buffer);
            return { object: fbx, animations: fbx.animations || [],
                     unitScaleFactor: usf != null ? usf : (fbx.userData && fbx.userData.unitScaleFactor) };
        }
        if (format === "stl") {
            const geom = new STLLoader(manager).parse(buffer);
            geom.computeVertexNormals();
            const group = new THREE.Group();
            group.add(new THREE.Mesh(geom, this.materials.plain));
            return { object: group, animations: [] };
        }
        if (format === "ply") {
            const geom = new PLYLoader(manager).parse(buffer);
            const group = new THREE.Group();
            const colors = !!geom.getAttribute("color");
            if (geom.index) {
                if (!geom.getAttribute("normal")) geom.computeVertexNormals();
                const mat = colors
                    ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide })
                    : this.materials.plain;
                group.add(new THREE.Mesh(geom, mat));
            } else {
                // A point cloud. Point size follows the cloud's extent.
                geom.computeBoundingBox();
                const size = geom.boundingBox.getSize(new THREE.Vector3()).length() || 1;
                group.add(new THREE.Points(geom, new THREE.PointsMaterial({
                    size: size / 200, vertexColors: colors, color: colors ? 0xffffff : 0xcccccc,
                })));
            }
            return { object: group, animations: [] };
        }
        throw new Error(`.${format} files can't be shown`);
    }

    /**
     * A Gaussian splat, as an ordinary object in the scene: Spark draws it
     * (one SparkRenderer per view, added with the first splat), sorted
     * together with every other splat and mixed with the meshes. Turned over
     * about X the way ComfyUI's 3D viewer turns it — splat files are mostly in
     * OpenCV's axes, Y down. A hidden box the size of the splat stands beside
     * it: framing and picking measure geometry, which a splat has none of in
     * three's sense, so the box is what they see.
     */
    async _loadSplat(buffer, frame, format) {
        const { THREE } = this.libs;
        this._sparkLib = await loadSpark();
        const { SplatMesh } = this._sparkLib;
        this._ensureSpark();
        const name = (frame && (frame.name || frame.filename || frame.path)) || `splat.${format}`;
        const splat = new SplatMesh({ fileBytes: new Uint8Array(buffer), fileName: String(name).split(/[\\/]/).pop() });
        await splat.initialized;
        splat.quaternion.set(1, 0, 0, 0);
        splat.userData.imageViewerSplat = true;
        const group = new THREE.Group();
        group.add(splat);
        const box = splat.getBoundingBox(false);
        if (!box.isEmpty()) {
            const size = box.getSize(new THREE.Vector3());
            const bounds = new THREE.Mesh(
                new THREE.BoxGeometry(Math.max(size.x, 1e-6), Math.max(size.y, 1e-6), Math.max(size.z, 1e-6)),
                new THREE.MeshBasicMaterial({ visible: false }));
            box.getCenter(bounds.position);
            bounds.position.applyQuaternion(splat.quaternion);
            bounds.quaternion.copy(splat.quaternion);
            bounds.name = "splatbounds";
            bounds.userData.imageViewerSplatBounds = true;
            group.add(bounds);
        }
        this.requestRender();
        return { object: group, animations: [] };
    }

    /** The view's SparkRenderer, once Spark is loaded and there is a renderer. */
    _ensureSpark() {
        if (this._spark || !this._sparkLib || !this.renderer) return;
        this._spark = this._newSpark();
        this._spark.name = "imageviewer-spark";
        this.scene.add(this._spark);
    }

    /**
     * A SparkRenderer for this view. Spark builds and sorts the splats AFTER the
     * frame that asked for it (a timer, then a worker) and says so through
     * `onDirty`; Spark's own demos draw every frame, this view draws only when
     * asked, so without a redraw here the frame drawn mid-update stayed on screen
     * - the splats black after an edit until the timeline moved (Sebastian
     * 2026-12-18). Not a loop: a frame with nothing new for Spark sets nothing dirty.
     */
    _newSpark() {
        return new this._sparkLib.SparkRenderer({ renderer: this.renderer, onDirty: () => this.requestRender() });
    }

    /**
     * A stand-in object spanning everything in the scene that has geometry, so
     * resetView can frame the lot. resetView measures with Box3.setFromObject,
     * which reads geometry — hence a box mesh rather than an empty group.
     */
    _sceneBoundsSubject() {
        const { THREE } = this.libs;
        const box = new THREE.Box3();
        let any = false;
        for (const entry of this._entries.values()) {
            if (!entry.object || entry.item.kind === "scatter") continue;
            box.expandByObject(entry.root);
            any = true;
        }
        if (!any || box.isEmpty()) return null;
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(
            Math.max(size.x, 1e-6), Math.max(size.y, 1e-6), Math.max(size.z, 1e-6)));
        mesh.position.copy(center);
        mesh.updateMatrixWorld(true);
        return mesh;
    }

    _disposeObject(object) {
        const shared = new Set(Object.values(this.materials || {}));
        object.traverse((c) => {
            if (c.userData && c.userData.imageViewerSplat && c.dispose) { c.dispose(); return; }
            if (c.geometry) c.geometry.dispose();
            const mats = Array.isArray(c.material) ? c.material : [c.material];
            for (const m of mats) {
                if (!m || shared.has(m) || (m.userData && m.userData.ivShade)) continue;
                for (const v of Object.values(m)) {
                    if (v && v.isTexture) v.dispose();
                }
                m.dispose();
            }
        });
    }

    // ── View controls ────────────────────────────────────────────────────────

    /** Frame the model the way ComfyUI's CameraManager.setupForModel does. */
    resetView(subject) {
        if (!this.libs) return;
        const { THREE } = this.libs;
        const box = new THREE.Box3();
        const target = subject || this._sceneBoundsSubject();
        if (target) box.setFromObject(target);
        if (box.isEmpty()) box.set(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 2, 1));
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z) || 1;
        const distance = (Math.max(size.x, size.z) || maxDim) * 2;

        // A flat view keeps its direction and only fits the box.
        if (this._paneOrthoActive()) {
            this._paneFrameOrtho(box);
            return;
        }
        const cam = this.activeCameraObject();
        cam.near = Math.min(0.01, maxDim / 1000);
        cam.far = Math.max(10000, maxDim * 100);
        cam.position.set(center.x + distance, center.y + maxDim, center.z + distance);
        cam.lookAt(center);
        cam.updateProjectionMatrix();
        // Reframing through a scene camera moves that camera, so the scene has
        // to hear about it.
        const throughId = this.paneThroughId();
        if (throughId && this.hooks.onCameraMoved) {
            const moved = this._entries.get(throughId);
            const t = this.readTransform(cam, moved && moved.item);
            // A camera with a look-at target now looks at the middle of the scene.
            if (moved && moved.aimTarget) t.aimTarget = center.toArray();
            this.hooks.onCameraMoved(throughId, t);
        }

        // ComfyUI's grid is a fixed 20 units. Scaled by powers of ten here, so a
        // model in millimetres or kilometres still sits on a readable grid.
        // With "Scale with the model" off in the grid options it stays as set.
        const scale = Math.pow(10, Math.round(Math.log10(maxDim / 5)));
        this._gridSetAutoScale(scale);
        this._gridMenuSync();

        this._target = center.clone();
        if (this.controls) {
            this.controls.target.copy(center);
            this.controls.update();
        }
        this.requestRender();
    }

    /** The shading modes, as [value, label] (the panes' menus read them). */
    materialModes() {
        return MATERIAL_MODES;
    }

    setMaterialMode(mode) {
        // An old name reads as the nearest, and a render may ask for "normal".
        this.materialMode = cleanShading(mode, "original", { render: !!this._rendering });
        for (const [mesh, original] of this._originals) this._lookOn(mesh, original);
        this._lookApplied = this.materialMode;
        // In a split layout this is the active pane's shading (imageViewer_view3dPanes.js).
        if (this._paneShadeSet) this._paneShadeSet(this.materialMode);
        if (this._ptModeChanged) this._ptModeChanged();
        this._syncToolbar();
        this.requestRender();
    }

    /**
     * A mesh in the look chosen (clay, normals ...), its own material kept as the original. Every mesh made
     * while a look is on goes through here: a terrain rebuilt during a clay render was drawn in its textures
     * (promo run 2026-11-15).
     */
    _keepOriginal(mesh, material) {
        this._originals.set(mesh, material);
        this._lookOn(mesh, material);
    }

    _lookOn(mesh, original, mode = this.materialMode) {
        // An image plane keeps its picture: clay or normals would show
        // something that is not the picture, which is the whole point of it.
        // A splat's bounds box stays unseen whatever the look.
        if (mesh.name === "imageplane" || mesh.name === "splatbounds") return;
        // A templated item keeps its wire, whatever the look of the rest.
        if (this._templated && this._templated.has(mesh)) return;
        const look = this._lookMaterial(baseLook(mode), mesh);
        mesh.material = look || original;      // original, path traced, or no look made yet
    }

    setGrid(on) {
        this.showGrid = !!on;
        if (this.grid) this.grid.visible = this.showGrid;
        this._gridOriginSync();
        this._syncToolbar();
        this._gridMenuSync();
        this.requestRender();
    }

    /** The viewer's exposure (EV) and channel filter, applied to the render. */
    setLook(ev, channelFilter) {
        this.exposure = Math.pow(2, Number.isFinite(ev) ? ev : 0);
        this.channelFilter = channelFilter || "";
        if (this.renderer) this.renderer.toneMappingExposure = this.exposure;
        this._worldSyncRender();
        if (this.canvas) this.canvas.style.filter = this.channelFilter;
        this.requestRender();
    }

    // ── Previz scene ─────────────────────────────────────────────────────────
    //
    // setScene is a reconcile, not a rebuild: items already on screen keep
    // their loaded geometry, new ones are fetched, removed ones are disposed.
    // That is what lets the outliner, the gizmo and the timeline all just hand
    // the scene back after every edit.

    /** Count a load in flight, so whenLoaded() can tell when the scene is all here. */
    _tracked(promise) {
        this._inflight = (this._inflight || 0) + 1;
        const done = () => { this._inflight = Math.max(0, (this._inflight || 1) - 1); };
        promise.then(done, done);
        return promise;
    }

    /**
     * Resolves true once nothing is loading (held for a moment, so the setScene
     * a tab switch starts is counted), false after `timeoutMs`. A render waits
     * on this: drawing a shot before its model arrives films an empty set.
     */
    async whenLoaded(timeoutMs = 120000) {
        const t0 = Date.now();
        let quiet = 0;
        while (Date.now() - t0 < timeoutMs) {
            quiet = this._inflight ? 0 : quiet + 1;
            if (quiet >= 4) return true;
            await new Promise((r) => setTimeout(r, 100));
        }
        return false;
    }

    async setScene(scene, frame = this.sceneFrame) {
        await this.ensure();
        this.scene3d = scene;
        this.sceneFrame = frame;

        const wanted = new Set();
        const pending = [];
        for (const item of scene.items || []) {
            wanted.add(item.id);
            const entry = this._entries.get(item.id);
            if (!entry) {
                pending.push(this._tracked(this._addEntry(item)));
                continue;
            }
            entry.item = item;
            this._reparent(entry);
            // A model whose file changed is reloaded; everything else is a
            // transform, which applyFrame picks up.
            if (item.kind === "model" && entry.key !== this._modelKey(item)) {
                this._disposeEntry(entry, false);
                entry.oversKey = null;
                pending.push(this._tracked(this._loadEntry(entry, item)));
            } else if (item.kind === "camera" && entry.cameraType !== (item.projection || "perspective")) {
                // The projection switched: the three camera is the other kind now.
                this._disposeEntry(entry, false);
                this._entries.delete(item.id);
                pending.push(this._tracked(this._addEntry(item)));
            } else if (item.kind === "model") {
                this.usdSyncOvers(entry, item);
            } else if (item.kind === "imageplane" && entry.key !== this._srcKey(item.src)) {
                // A new picture for the plane (its Path in the Channel Box): made again.
                this._disposeEntry(entry, false);
                pending.push(this._tracked(this._buildImagePlane(entry, item)));
            } else if (this._isWorldKind(item)) {
                // A world item rebuilds when its settings change; a scatter
                // also when the ground it grows on does.
                if (entry.key !== this._worldKey(item)) {
                    this._worldDispose(entry);
                    pending.push(this._tracked(this._worldBuild(entry, item)));
                }
            } else if (item.kind === "control") {
                if (entry.key !== JSON.stringify(item.control && item.control.shape)) {
                    this._disposeEntry(entry, false);
                    this._rigBuildControl(entry, item);
                }
            } else if (item.kind === "primitive") {
                const type = (item.primitive && item.primitive.type) || "box";
                if (entry.key !== type) {
                    this._disposeEntry(entry, false);
                    this._buildPrimitive(entry, item);
                } else if (entry.material && entry.color !== item.color) {
                    entry.material.color.set(item.color || "#9a9a9a");
                    entry.color = item.color;
                }
            } else if (item.kind === "mesh") {
                if (this._meshStale(entry, item)) {
                    this._disposeEntry(entry, false);
                    this._buildMesh(entry, item);
                } else if (entry.material && entry.color !== item.color) {
                    entry.material.color.set(item.color || "#9a9a9a");
                    entry.color = item.color;
                }
            }
        }
        for (const [id, entry] of [...this._entries]) {
            if (wanted.has(id)) continue;
            this._disposeEntry(entry, true);
            this._entries.delete(id);
        }

        this.applyFrame(frame);
        this._syncSelection();
        this.requestRender();
        await Promise.all(pending);
        // Children can arrive before their parents; one pass once they are all
        // here puts every object under the right one.
        this._reparentAll();
        this._syncControlsCamera();          // the active camera's object exists now
        this.syncFeedbackPins();
        this._worldSyncStudio();
        // The world is complete: take its reflections now, not piece by piece.
        if (this._envDirty) this._worldCaptureEnv();
        this.applyFrame(this.sceneFrame);
        this._updateSceneStats();
        this._captureThumbnailSoon(this.hooks.thumbFrame && this.hooks.thumbFrame());
        if (this._me) this._meAfterScene();
        this.requestRender();
    }

    _srcKey(src) {
        if (!src) return "";
        const base = src.path || src.url || [src.type, src.subfolder, src.filename].filter(Boolean).join("/");
        // A plate is read again when its lens changes (its pictures are undistorted by it).
        const lens = src.kind === "plate" && src.lens ? `|lens:${JSON.stringify(src.lens)}` : "";
        return (src.prim ? `${base}|${src.prim}` : base) + lens;
    }

    /**
     * Geometry for a built-in shape, at unit size: a 1-unit box, a half-unit
     * radius, a 1×1 plane lying flat. Size is the item's scale, so the gizmo's
     * scale handles are the shape's size handles.
     */
    _primitiveGeometry(type) {
        const { THREE } = this.libs;
        switch (type) {
            case "sphere":   return new THREE.SphereGeometry(0.5, 32, 16);
            case "plane":    return new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
            case "cylinder": return new THREE.CylinderGeometry(0.5, 0.5, 1, 32);
            case "cone":     return new THREE.ConeGeometry(0.5, 1, 32);
            case "torus":    return new THREE.TorusGeometry(0.35, 0.15, 16, 48);
            default:         return new THREE.BoxGeometry(1, 1, 1);
        }
    }

    _buildPrimitive(entry, item) {
        const { THREE } = this.libs;
        const type = (item.primitive && item.primitive.type) || "box";
        const geometry = this._primitiveGeometry(type);
        const material = new THREE.MeshStandardMaterial({
            color: new THREE.Color(item.color || "#9a9a9a"),
            roughness: 0.85, metalness: 0.0,
            // A plane has no back, and a previz floor is looked at from below
            // often enough that a single-sided one reads as a hole.
            side: type === "plane" ? THREE.DoubleSide : THREE.FrontSide,
        });
        const mesh = new THREE.Mesh(geometry, material);
        const group = new THREE.Group();
        group.add(mesh);
        this._bodyOf(entry).add(group);
        entry.object = group;
        entry.material = material;
        entry.color = item.color;
        entry.key = type;
        entry.stats = this._statsOf(group, type);
        this._keepOriginal(mesh, material);
        return entry;
    }

    /**
     * Hang an entry's object where the item says it belongs.
     *
     * Groups and geometry are parented in three, so the engine composes the
     * matrices and moving a group moves everything under it. A camera is the
     * exception: it stays at the top of the 3D scene and gets its world
     * transform written into it (see applyFrame), because OrbitControls and
     * TransformControls both treat the camera they drive as living in world
     * space — under a moved group, tumbling would fight the parent.
     */
    _reparent(entry) {
        const item = entry.item;
        const wanted = (item.kind !== "camera" && item.parent && this._entries.get(item.parent))
            ? this._bodyOf(this._entries.get(item.parent))
            : this.scene;
        // A rig control hangs under its rest node (imageViewer_rig3d.js).
        const node = entry.top || entry.root;
        if (node.parent !== wanted) wanted.add(node);
    }

    /** Place every entry — after an add, or when a parent has changed. */
    _reparentAll() {
        for (const entry of this._entries.values()) this._reparent(entry);
    }

    /**
     * The matrix the item's parent imposes, or null at the top. Only a camera
     * needs it: everything else is parented, so three has already applied it.
     */
    _parentWorld(item) {
        const parent = item && item.parent ? this._entries.get(item.parent) : null;
        if (!parent) return null;
        const body = this._bodyOf(parent);
        body.updateWorldMatrix(true, false);
        return body.matrixWorld;
    }

    /**
     * Where an entry's geometry and children hang.
     *
     * An item's transform is T(position)*T(pivot)*R*S*T(-pivot) — the pivot is
     * the point it turns about — so the root carries position+pivot, R and S,
     * and everything inside it sits in a body node offset by -pivot. Children
     * go in the body too, so a parent turning about its pivot carries them
     * round with it rather than about some other point.
     */
    _bodyOf(entry) {
        return (entry && entry.inner) || (entry && entry.body) || (entry && entry.root) || null;
    }

    async _addEntry(item) {
        const { THREE } = this.libs;
        // A camera IS its own root, so the gizmo and the orbit controls move the
        // camera itself and its transform is the one the scene stores.
        const root = item.kind === "camera"
            ? (item.projection === "orthographic"
                ? new THREE.OrthographicCamera(-2, 2, 2, -2, 0.01, 10000)
                : new THREE.PerspectiveCamera(item.fov || 35, this._aspect(), 0.1, 10000))
            : new THREE.Group();
        root.name = item.name;
        root.userData.imageViewerItemId = item.id;
        this.scene.add(root);
        const entry = { item, root, key: "", mixer: null, clips: [], camera: null, helper: null, stats: null,
                        // A camera's three object is its projection's kind; switching
                        // the projection in the Channel Box rebuilds the entry.
                        cameraType: item.kind === "camera" ? (item.projection || "perspective") : null };
        if (item.kind === "control") {
            // Its rest matrix sits ABOVE its channels: the gizmo moves the root
            // inside this node, so the channels it writes read zero at rest.
            entry.top = new THREE.Group();
            entry.top.name = "rest";
            entry.top.matrixAutoUpdate = false;
            if (Array.isArray(item.rest)) entry.top.matrix.fromArray(item.rest);
            this.scene.add(entry.top);
            entry.top.add(root);
        }
        // A camera IS its root, so it has no body to offset; nothing hangs
        // inside one anyway.
        if (item.kind !== "camera") {
            entry.body = new THREE.Group();
            entry.body.name = "body";
            root.add(entry.body);
            // Under the body sits the frozen transform (scene3d's `offset`),
            // and under that everything the item holds — geometry and
            // children alike. The body itself stays the pivot's space, which
            // is what the pivot maths reads.
            entry.inner = new THREE.Group();
            entry.inner.name = "offset";
            entry.inner.matrixAutoUpdate = false;
            entry.body.add(entry.inner);
        }
        this._entries.set(item.id, entry);
        this._reparent(entry);

        if (item.kind === "group" && item.locator) {
            // A locator: a cross of three lines to see and to click, sized by
            // its Size (applyFrame) and not by its scale, which its children take.
            this._buildLocator(entry, item);
            return entry;
        }

        if (item.kind === "group") {
            // Something to see and to grab: a small set of axes, the size of
            // the grid's cell, shown only while the group is selected.
            const axes = new THREE.AxesHelper(0.75);
            axes.visible = false;
            axes.userData.imageViewerItemId = item.id;
            entry.body.add(axes);
            entry.axes = axes;
            return entry;
        }

        if (item.kind === "primitive") {
            this._buildPrimitive(entry, item);
            return entry;
        }

        if (item.kind === "mesh") {
            this._buildMesh(entry, item);
            return entry;
        }

        if (item.kind === "control") {
            this._rigBuildControl(entry, item);
            return entry;
        }

        if (item.kind === "imageplane") {
            await this._buildImagePlane(entry, item);
            return entry;
        }

        if (this._isWorldKind(item)) {
            await this._worldBuild(entry, item);
            return entry;
        }

        if (item.kind === "camera") {
            entry.camera = root;
            // Every camera but the one being looked through is drawn as a camera icon with its frustum, so
            // a shot can be lined up from outside it — and clicked (imageViewer_view3dCameraGlyph.js; the
            // sizes and the frustum's visibility are the camera's own, Sebastian 2026-12-17).
            entry.helper = makeCameraGlyph(THREE, root, () => entry.item,
                                           () => (this.gridOptions && this.gridOptions().auto ? (this._gridAutoScale || 1) : 1));
            entry.helper.userData.imageViewerItemId = item.id;
            this.scene.add(entry.helper);
            return entry;
        }
        await this._loadEntry(entry, item);
        return entry;
    }

    /**
     * An image plane: a card showing a picture.
     *
     * One unit tall and as wide as the picture is — the shape of the image is
     * the card's, so scaling the item keeps it. The picture is drawn as it is
     * (no tone mapping, no lighting) unless the item asks to be lit, which is
     * what makes it usable as a backplate behind a lit set.
     */
    async _buildImagePlane(entry, item) {
        const { THREE } = this.libs;
        // A plate (a sequence or a film read frame by frame) asks for its pictures itself.
        const plate = isPlateSrc(item.src);
        const url = plate ? "plate" : (this.hooks.srcUrl && this.hooks.srcUrl(item.src));
        entry.key = this._srcKey(item.src);
        const opts = planeSettings(item);
        const geometry = new THREE.PlaneGeometry(1, 1);
        const material = new THREE.MeshBasicMaterial({
            color: 0xffffff, transparent: true, opacity: opts.opacity,
            side: opts.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
            toneMapped: !!opts.lit, depthWrite: opts.opacity >= 1,
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.userData.imageViewerItemId = item.id;
        mesh.name = "imageplane";
        this._bodyOf(entry).add(mesh);
        entry.object = mesh;
        entry.plane = mesh;
        entry.stats = { meshes: 1, vertices: 4, triangles: 2 };
        if (!url) {
            entry.error = "this image plane has no picture to show";
            return entry;
        }
        try {
            // A film is a plane too, its frame the scene's (imageViewer_view3dVideoPlane.js).
            const film = !plate && isVideoSrc(item.src);
            const texture = plate ? await this._loadPlateTexture(entry, item)
                : film ? await this._loadVideoTexture(url) : await this._loadTexture(url);
            if (!this._entries.has(item.id) || entry.plane !== mesh) {
                if (film) { const v = texture.userData.imageViewerVideo; try { v.removeAttribute("src"); v.load(); } catch (_) {} }
                if (plate) this._platePlaneDrop(texture.userData.plate);
                texture.dispose();
                return entry;
            }
            if (plate) {
                this._plateAdopt(entry, texture);
                this._platePlaneSeek(entry, item, this.sceneFrame || 0);
            }
            if (film) {
                entry.video = texture.userData.imageViewerVideo;
                // What the browser holds of the film is the timeline's cache marks.
                entry.video.addEventListener("progress", () => this._planeCacheChanged());
                entry.video.addEventListener("seeked", () => this._planeCacheChanged());
                this._planeCacheChanged();
                this._videoPlaneSeek(entry, item, this.sceneFrame || 0);
            }
            texture.colorSpace = THREE.SRGBColorSpace;
            material.map = texture;
            material.needsUpdate = true;
            const pi = plate ? entry.plateInfo : null;
            const w = (pi && pi.width) || (texture.image && (texture.image.width || texture.image.videoWidth)) || 1;
            const h = (pi && pi.height) || (texture.image && (texture.image.height || texture.image.videoHeight)) || 1;
            // The card takes the picture's shape: a unit tall, as wide as it is.
            mesh.scale.set(w / h, 1, 1);
            entry.error = "";
        } catch (e) {
            entry.error = (e && e.message) || "that picture could not be loaded";
        }
        this.requestRender();
        return entry;
    }

    _loadTexture(url) {
        const { THREE } = this.libs;
        return new Promise((resolve, reject) => {
            new THREE.TextureLoader().load(
                url, resolve, undefined,
                () => reject(new Error("that picture could not be loaded")));
        });
    }

    /** Re-read an image plane's own settings (opacity, lighting, sides). */
    syncImagePlane(item) {
        const entry = this._entries.get(item.id);
        const mesh = entry && entry.plane;
        if (!mesh) return;
        const { THREE } = this.libs;
        const opts = planeSettings(item);
        mesh.material.opacity = opts.opacity;
        mesh.material.transparent = true;
        mesh.material.depthWrite = opts.opacity >= 1;
        mesh.material.side = opts.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
        mesh.material.toneMapped = !!opts.lit;
        mesh.material.needsUpdate = true;
        this.requestRender();
    }

    /** True for an item whose geometry is a cache: one shape per frame. */
    _isCache(item) {
        const src = (item && item.src) || null;
        if (!src) return false;
        return String(src.format || "").toLowerCase() === "abc"
            || /\.abc$/i.test(String(src.path || src.name || ""));
    }

    /**
     * The URL an item's geometry comes from. A cache names the frame it is
     * wanted at; everything else is the same file whatever the playhead says.
     */
    _srcUrlFor(item) {
        if (!this.hooks.srcUrl || !item.src) return null;
        // An unloaded payload (the Outliner's Unload) draws nothing.
        if (item.kind === "model" && item.usd && item.usd.unloaded) return null;
        if (!this._isCache(item)) {
            const url = this.hooks.srcUrl(item.kind === "model" ? this._usdSrcForUrl(item) : item.src);
            const entry = this._entries.get(item.id);
            return entry && entry.bust ? bustUrl(url, entry.bust) : url;
        }
        const frame = Math.max(0, Math.round(this.sceneFrame || 0));
        return this.hooks.srcUrl({ ...item.src, frame });
    }

    /**
     * Re-read a cache's geometry for the frame now showing.
     *
     * Coalesced, because scrubbing walks a lot of frames and each one is a
     * request and a parse; the server keeps the frames it has already built,
     * so a second pass over the same range is quick.
     */
    _queueCacheReload(entry, item) {
        const frames = this._cacheReload || (this._cacheReload = new Map());
        frames.set(item.id, item);
        if (this._cacheTimer) this.win.clearTimeout(this._cacheTimer);
        this._cacheTimer = this.win.setTimeout(async () => {
            this._cacheTimer = null;
            const wanted = [...frames.values()];
            frames.clear();
            for (const one of wanted) {
                const e = this._entries.get(one.id);
                if (!e || e.cacheFrame === Math.round(this.sceneFrame || 0)) continue;
                if (e.object) {
                    this._bodyOf(e).remove(e.object);
                    this._disposeObject(e.object);
                    e.object = null;
                }
                await this._loadEntry(e, one);
            }
            this.applyFrame(this.sceneFrame);
        }, 140);
    }

    /**
     * Read a model item's file again, in place: the same item, the same transform, the camera, the
     * selection and the rest of the scene untouched. For a file rewritten under the same name (an Atlas
     * world whose mesh was rebuilt). Answers whether the item was found.
     */
    async reloadModel(itemId) {
        const entry = this._entries.get(itemId);
        if (!entry || !entry.item || entry.item.kind !== "model") return false;
        entry.bust = Date.now();
        entry.error = null;
        this._disposeEntry(entry, false);
        await this._tracked(this._loadEntry(entry, entry.item));
        this.applyFrame(this.sceneFrame);
        this._updateSceneStats();
        this.requestRender();
        return !entry.error;
    }

    async _loadEntry(entry, item) {
        // A load starts clean: an error left by an earlier file (a refused path, a
        // typo) must not outlive it and be read as this load's failure.
        entry.error = null;
        // Loads of one entry can overlap (a scene swapped while the first file, a 3M-splat ply, is
        // still arriving). Only the newest may land: an older one finishing late used to add its
        // model on top of the new one, so a render showed both - or the old one alone.
        const seq = entry.loadSeq = (entry.loadSeq || 0) + 1;
        const url = this._srcUrlFor(item);
        entry.key = this._modelKey(item);
        entry.cacheFrame = this._isCache(item) ? Math.max(0, Math.round(this.sceneFrame || 0)) : null;
        if (!url) return entry;
        const format = modelFormatOf(item.src) || "glb";
        try {
            const loaded = await this._load(item.src, url, format);
            // The scene may have moved on while this was in flight.
            if (!this._entries.has(item.id) || entry.loadSeq !== seq) { this._disposeObject(loaded.object); return entry; }
            this._bodyOf(entry).add(loaded.object);
            entry.object = loaded.object;
            entry.unitScaleFactor = loaded.unitScaleFactor != null ? Number(loaded.unitScaleFactor) : null;
            // Its skeleton deleted in the Outliner: plain meshes, no bones, no clip to play.
            const noSkeleton = !!item.noSkeleton && this.usdStripSkeleton(loaded.object);
            if (noSkeleton) loaded.animations = [];
            entry.stats = this._statsOf(loaded.object, format);
            // Its bones as the file has them: the rest pose a rig is built on.
            this._rigCapture(entry);
            loaded.object.traverse((c) => { if (c.isMesh) this._keepOriginal(c, c.material); });
            // The nodes the Outliner hid inside it (imageViewer_view3dUsd.js).
            entry.oversKey = null;
            this.usdSyncOvers(entry, item);
            if (loaded.animations && loaded.animations.length) {
                const { THREE } = this.libs;
                entry.mixer = new THREE.AnimationMixer(loaded.object);
                entry.clips = loaded.animations;
                entry.mixer.clipAction(loaded.animations[0]).play();
                // A clip has a length of its own, and the timeline is what plays
                // it now: the shot is told, and decides whether to grow.
                const fps = (this.scene3d && this.scene3d.fps) || 24;
                const frames = Math.ceil(loaded.animations[0].duration * fps);
                if (frames > 1 && this.hooks.onClipFrames) this.hooks.onClipFrames(item.id, frames);
            }
            this.setMaterialMode(this.materialMode);
            // Told once the model is in place (an Atlas world is set upright then, imageViewer_previzAtlasOrient.js).
            if (this.hooks.onModelLoaded) {
                const id = item.id;
                Promise.resolve().then(() => this.hooks.onModelLoaded(id)).catch(() => {});
            }
        } catch (e) {
            if (entry.loadSeq !== seq) return entry;         // superseded: its failure is not the entry's
            console.warn(`[ImageViewer] could not load ${item.name}`, e);
            entry.error = (e && e.message) || String(e);
            if (this.hooks.onError) this.hooks.onError(item.src, entry.error);
        }
        return entry;
    }

    /**
     * Pose a model by its file's animations as the clip sequencer weighs them:
     * [{ clip (index), frame (in the clip, scene frames), weight }]. What the
     * weights leave over is the model's rest pose. With no clip any more, the
     * file's first animation plays along the timeline again, as before.
     */
    _seqDriveMixer(entry, list, fps) {
        const mixer = entry.mixer;
        const clips = entry.clips || [];
        if (!list.length) {
            if (entry.seqDriven) {
                entry.seqDriven = false;
                mixer.stopAllAction();
                if (clips[0]) mixer.clipAction(clips[0]).play();
            }
            mixer.setTime(Math.max(0, (this.sceneFrame || 0) / fps));
            return;
        }
        entry.seqDriven = true;
        const want = new Map();
        for (const x of list) if (clips[x.clip]) want.set(x.clip, x);
        clips.forEach((clip, i) => {
            const action = mixer.clipAction(clip);
            const x = want.get(i);
            if (!x) { if (action.isScheduled()) action.stop(); return; }
            if (!action.isScheduled()) action.play();
            action.enabled = true;
            action.setEffectiveTimeScale(0);
            action.setEffectiveWeight(Math.max(0, Math.min(1, x.weight)));
            action.time = Math.max(0, Math.min(clip.duration, x.frame / fps));
        });
        mixer.update(0);
    }

    _disposeEntry(entry, full) {
        if (entry.video) this._videoPlaneDrop(entry);
        if (entry.plateCache) this._platePlaneDrop(entry);
        if (entry.mixer) { entry.mixer.stopAllAction(); entry.mixer = null; }
        if (entry.worldExtras || entry.envApplied || entry.terrain || entry.motion) this._worldDispose(entry);
        if (entry.object) {
            this._bodyOf(entry).remove(entry.object);
            this._disposeObject(entry.object);
            for (const mesh of [...this._originals.keys()]) {
                if (!mesh.parent) this._originals.delete(mesh);
            }
            entry.object = null;
            entry.stats = null;
            entry.material = null;      // a shape's own material went with it
        }
        if (!full) return;
        if (entry.axes) { this._bodyOf(entry).remove(entry.axes); entry.axes.dispose && entry.axes.dispose(); entry.axes = null; }
        if (entry.helper) { this.scene.remove(entry.helper); entry.helper.dispose(); entry.helper = null; }
        this._aimDrop(entry);
        if (this.gizmo && this.gizmo.object === entry.root) this.gizmo.detach();
        // It may hang under a group rather than at the top of the scene.
        const top = entry.top || entry.root;
        if (top.parent) top.parent.remove(top);
        else this.scene.remove(top);
    }

    _aspect() {
        const w = this.stage ? this.stage.clientWidth : 1;
        const h = this.stage ? this.stage.clientHeight : 1;
        return (w && h) ? w / h : 1;
    }

    _setLocalPose(root, at) {
        const D = Math.PI / 180;
        const pv = at.pivot || [0, 0, 0];
        root.position.set(at.position[0] + pv[0], at.position[1] + pv[1], at.position[2] + pv[2]);
        root.rotation.set(at.rotation[0] * D, at.rotation[1] * D, at.rotation[2] * D);
        root.scale.set(...at.scale);
    }

    /** Place every item as it stands at `frame`, animation included. */
    applyFrame(frame) {
        if (!this.scene3d || !this.libs) return;
        this.sceneFrame = frame;
        this._syncControlsCamera();
        const { THREE } = this.libs;
        const activeId = this._mainThroughId();
        const fps = this.scene3d.fps || 24;
        // Display layers (imageViewer_sceneLayers.js): hidden, template, reference.
        const layers = displayStates(this.scene3d);
        this._layerStates = layers;
        for (const item of this.scene3d.items || []) {
            const entry = this._entries.get(item.id);
            if (!entry) continue;
            if (entry.editMesh && (item.blenderCache || entry.simVertices)) this._meshSimulation(entry, item, frame);
            // Set-driven keys add to the channels, and a model's blendshapes go on (imageViewer_rig3dExtras.js).
            const base = evaluateIn(this.scene3d, item, frame);
            const at = this._rigDriven ? this._rigDriven(item, base, frame, entry) : base;
            entry.at = at;
            // The root sits at position+pivot — which IS where the pivot point
            // ends up, whatever R and S do — and the body takes it back off.
            const pv = at.pivot || [0, 0, 0];
            if (entry.body) entry.body.position.set(-pv[0], -pv[1], -pv[2]);
            if (entry.top && Array.isArray(item.rest)) {
                entry.top.matrix.fromArray(item.rest);
                entry.top.matrixWorldNeedsUpdate = true;
            }
            if (entry.inner) {
                const off = offsetOf(item);
                if (off) entry.inner.matrix.fromArray(off);
                else entry.inner.matrix.identity();
                entry.inner.matrixWorldNeedsUpdate = true;
            }
            this._setLocalPose(entry.root, at);
            if (entry.camera && !item.parent) this._aimApply(entry);
            if (entry.locator) entry.locator.scale.setScalar(locatorSize(item));
            const shownByLayer = !(layers.get(item.id) && !layers.get(item.id).visible);
            entry.root.visible = item.visible !== false && this._visibleInTree(item) && shownByLayer;
            if (entry.camera) {
                this._applyLens(entry, at.fov, at.ortho);
                // Drawing the camera you are looking through would put its own
                // frustum lines across the shot.
                const active = item.id === activeId;
                if (entry.helper) {
                    // Split panes show it in every pane but the one looking through it (_paneRenderAll).
                    // The camera being recorded by the walk is where the eye is: its icon would fill the view.
                    entry.helperShown = item.visible !== false && shownByLayer && this._walkRecId !== item.id;
                    entry.helper.visible = !active && entry.helperShown;
                    if (!item.parent) entry.helper.update();
                }
            }
            if (entry.carWheels) resetWheels(entry);
            // Clips are scrubbed, not played, so a frame always looks the same
            // whether it was reached by playing or by dragging the timeline.
            // A rigged character is posed by its controls instead.
            if (entry.mixer && !(entry.bones && entry.bones.size && this._rigged(item.id))) {
                // The sequencer may play the file's own animations, weighted (imageViewer_clipSeqData.js).
                if (at.fileClips || entry.seqDriven) this._seqDriveMixer(entry, at.fileClips || [], fps);
                else entry.mixer.setTime(Math.max(0, frame / fps));
            }
            // A film on an image plane is sought to the frame, never played.
            if (entry.video) this._videoPlaneSeek(entry, item, frame);
            // A plate's picture is the frame's, from the server.
            if (entry.plateTex) this._platePlaneSeek(entry, item, frame);
            // A cache holds a different shape per frame, so it is re-read.
            if (this._isCache(item) && entry.cacheFrame !== Math.round(frame)) {
                this._queueCacheReload(entry, item);
            }
        }
        if (this._shadeSync) this._shadeSync();
        this._syncTemplates(layers);
        // Constraints (imageViewer_constraints.js) move their items now that
        // everything they follow has its own channels in place.
        this._applyConstraints(frame);
        // Controls in another space follow it; then characters with controls: pose their bones.
        if (this._rigApplySpaces) this._rigApplySpaces(frame);
        this._rigApplyAll();
        this._poseCars();
        this._poseGroupedCameras();
        // The gizmo is a controller, not an object; its handles live in the
        // helper, which has to be told the item moved under it.
        if (this.gizmoHelper && this.gizmo && this.gizmo.object) this.gizmoHelper.updateMatrixWorld();
        this._refreshAlsoBoxes();
        this._syncPivotMark();
        this._syncGate();
        // An Atlas world's views and point cloud (imageViewer_atlas3d.js).
        this._atlasSync();
        // Cameras' look-at targets: the cross, the line, the selected one's gizmo.
        this._aimSync();
        this.requestRender();
    }

    // Cameras live at scene level for OrbitControls. Wait until all ancestors
    // have their current pose, even when the camera precedes them in the outliner.
    _poseGroupedCameras(moved = null) {
        for (const entry of this._entries.values()) {
            const { camera, item, at, root } = entry;
            if (!camera || !item.parent || !at) continue;
            if (moved) {
                let node = this._entries.get(item.parent);
                let remaining = this._entries.size;
                while (node && node !== moved && remaining-- > 0) node = this._entries.get(node.item.parent);
                if (node !== moved) continue;
            }
            // A constrained camera already received its solved world matrix.
            if (!this._constrainedNow?.has(item.id)) {
                // Start from local channels on every drag event to avoid accumulating motion.
                if (moved) this._setLocalPose(root, at);
                const parent = this._parentWorld(item);
                if (parent) root.applyMatrix4(parent);
                this._aimApply(entry);
            }
            root.updateMatrixWorld(true);
            if (entry.helper) entry.helper.update();
        }
    }

    // Run after all terrain and parent transforms, independent of outliner order.
    // Sculpt and erosion previews also call this without advancing the timeline.
    _poseCars(refreshGround = false) {
        for (const entry of this._entries.values()) {
            const rig = entry.item.carRig;
            if (!entry.at || !(rig || entry.carWheels)) continue;
            if (refreshGround) {
                if (!rig?.terrain) continue;
                resetWheels(entry);
            }
            const ground = rig?.terrain ? (x,z) => this._carGround(rig.terrain,x,z) : null;
            poseCar(this.libs.THREE,entry,this._bodyOf(entry),this.sceneFrame,ground);
        }
    }

    /**
     * Put every constrained item where its constraints say. The solver works
     * on the scene data with the same transform chain this view builds, so
     * it only hands back channels: written into the root here (a camera,
     * which lives at the top in world space, gets its world matrix).
     */
    _applyConstraints(frame) {
        const locals = this.scene3d ? constrainedLocals(this.scene3d, frame) : new Map();
        this._constrainedNow = locals;
        if (!locals.size) return;
        const { THREE } = this.libs;
        const D = Math.PI / 180;
        for (const [id, ch] of locals) {
            const entry = this._entries.get(id);
            if (!entry) continue;
            if (entry.camera) {
                new THREE.Matrix4().fromArray(ch.root).decompose(entry.root.position, entry.root.quaternion, entry.root.scale);
                continue;
            }
            const pv = ch.pivot || [0, 0, 0];
            entry.root.position.set(ch.position[0] + pv[0], ch.position[1] + pv[1], ch.position[2] + pv[2]);
            entry.root.rotation.set(ch.rotation[0] * D, ch.rotation[1] * D, ch.rotation[2] * D);
            entry.root.scale.set(...ch.scale);
        }
        this.scene.updateMatrixWorld(true);
    }

    // ── Cameras: the lens and the gate ───────────────────────────────────────

    /**
     * Where the gate sits in the viewport, in CSS pixels, when looking through
     * `item`: the camera's picture, fitted inside with a margin around it so
     * the edges of the shot can be seen — Maya's overscan.
     */
    _gateRect(item) {
        const w = Math.max(1, this.stage ? this.stage.clientWidth : 1);
        const h = Math.max(1, this.stage ? this.stage.clientHeight : 1);
        const [rw, rh] = cameraResolution(item);
        const ar = rw / rh;
        const OVERSCAN = 1.15;
        const gh = Math.min(h, w / ar) / OVERSCAN;
        const gw = gh * ar;
        return { x: (w - gw) / 2, y: (h - gh) / 2, w: gw, h: gh, vw: w, vh: h };
    }

    /**
     * A scene camera's projection. `fov` is the vertical field of view of the
     * camera's own picture, so:
     *   - looking through it, the view is wider than the shot by the overscan,
     *     and the gate drawn over it is exactly what renders;
     *   - otherwise it has the shape of its picture, so the frustum drawn for
     *     it in the scene is the shot's.
     * Rendering sets its own lens (renderToDataURL).
     */
    _applyLens(entry, fov, ortho) {
        const cam = entry.camera;
        if (!cam || this._sizeBackup) return;
        const item = entry.item;
        const f = fov || 35;
        const active = this._mainThroughId() === item.id;
        // The picture's own lens, for the frustum lines (the view's may be overscanned around the gate).
        {
            const [rw, rh] = cameraResolution(item);
            cam.userData.itemFov = f;
            cam.userData.itemAspect = rw / rh;
        }
        let share = [1, 1];
        if (cam.isOrthographicCamera) {
            // An orthographic camera's `ortho` is the width of its picture in world
            // units; the view around it widens that by the overscan, as it widens a
            // lens's field - and off the gate it keeps the picture's own shape.
            const w = Number(ortho) > 0 ? Number(ortho) : 4;
            let halfW = w / 2, aspect = 16 / 9;
            if (active) {
                const g = this._gateRect(item);
                share = [g.w / g.vw, g.h / g.vh];
                halfW = (w / 2) / share[0];
                aspect = g.vw / g.vh;
            } else {
                const [rw, rh] = cameraResolution(item);
                aspect = rw / rh;
            }
            const halfH = halfW / aspect;
            cam.left = -halfW; cam.right = halfW; cam.top = halfH; cam.bottom = -halfH;
            // The wheel zooms an orthographic camera through cam.zoom; the scene
            // keeps the width, so the item's own width rides along for the report
            // that turns a zoom back into an `ortho` (readTransform).
            cam.userData.orthoItem = w;
            cam.zoom = 1;
            const [cn, cf] = clipOf(item);
            cam.near = cn; cam.far = cf;
            cam.updateProjectionMatrix();
            if (entry.helper) entry.helper.update();
            return;
        }
        if (active) {
            const g = this._gateRect(item);
            share = [g.w / g.vw, g.h / g.vh];
            const half = Math.tan((f * Math.PI / 180) / 2) * (g.vh / g.h);
            cam.fov = 2 * Math.atan(half) * 180 / Math.PI;
            cam.aspect = g.vw / g.vh;
        } else {
            const [rw, rh] = cameraResolution(item);
            cam.fov = f;
            cam.aspect = rw / rh;
        }
        // Its clipping planes (the Channel Box's Near / Far Clip; 0.1 / 10000 when not set).
        const [near, far] = clipOf(item);
        cam.near = near;
        cam.far = far;
        this._lensProject(cam, item, share[0], share[1]);
        if (entry.helper) entry.helper.update();
    }

    /**
     * An orthographic scene camera rendering its picture at W x H: the width is
     * the item's `ortho`, the height follows the picture's shape - no overscan,
     * a render is exactly the shot.
     */
    /**
     * A region render (beginRender's `region`: [x0, y0, x1, y1], shares of the whole picture, y down): the
     * width x height asked for is the REGION's, so the camera keeps the whole picture's aspect and its
     * projection is narrowed onto the box (a window in clip space), as a renderer's crop window does.
     */
    _renderRegion() {
        const g = this._rendering && this._rendering.opts && this._rendering.opts.region;
        if (!Array.isArray(g) || g.length !== 4 || !g.every(Number.isFinite)) return null;
        const [x0, y0, x1, y1] = g;
        return x1 - x0 > 1e-4 && y1 - y0 > 1e-4 ? g : null;
    }

    /** The whole picture's size for a render of `w` x `h` (the region's size during a region render). */
    _renderFull(w, h) {
        const g = this._renderRegion();
        return g ? [w / (g[2] - g[0]), h / (g[3] - g[1])] : [w, h];
    }

    _renderAspect(w, h) {
        const [W, H] = this._renderFull(w, h);
        return W / H;
    }

    /** Narrow `cam`'s projection onto the region (after the lens is set; no-op without one). */
    _renderRegionApply(cam) {
        const g = this._renderRegion();
        if (!g) return;
        const [x0, y0, x1, y1] = g;
        const l = x0 * 2 - 1, rr = x1 * 2 - 1, t = 1 - y0 * 2, b = 1 - y1 * 2;
        const sx = 2 / (rr - l), tx = -(rr + l) / (rr - l), sy = 2 / (t - b), ty = -(t + b) / (t - b);
        const e = cam.projectionMatrix.elements;
        for (let j = 0; j < 4; j++) {
            const w = e[j * 4 + 3];
            e[j * 4] = sx * e[j * 4] + tx * w;
            e[j * 4 + 1] = sy * e[j * 4 + 1] + ty * w;
        }
        cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    }

    _renderOrtho(cam, item, W, H) {
        const ortho = Number(evaluateIn(this.scene3d, item, this.sceneFrame).ortho) || 4;
        const halfW = ortho / 2, halfH = halfW * (H / W);
        cam.left = -halfW; cam.right = halfW; cam.top = halfH; cam.bottom = -halfH;
        const [n, f] = clipOf(item);
        cam.near = n; cam.far = f;
        cam.zoom = 1;
        cam.updateProjectionMatrix();
    }

    /**
     * Make `cam`'s projection with a scene camera's clipping and lens shift (the Channel Box's
     * Near / Far Clip, Lens Shift X / Y). `fx`, `fy`: the share of the view the camera's picture takes
     * (1 when the view is the picture; the gate's share while looked through with overscan).
     */
    _lensProject(cam, item, fx = 1, fy = 1) {
        if (item && item.kind === "camera") {
            const [near, far] = clipOf(item);
            cam.near = near;
            cam.far = far;
        }
        cam.updateProjectionMatrix();
        const s = item && item.kind === "camera" ? shiftOf(item) : null;
        if (!s || (!s[0] && !s[1])) return;
        const [a, b] = shiftTerms(s, fx, fy);
        cam.projectionMatrix.elements[8] += a;
        cam.projectionMatrix.elements[9] += b;
        cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    }

    /** Show the gate while looking through a camera, and only then. */
    _syncGate() {
        const ui = this.ui;
        if (!ui || !ui.gate) return;
        const id = this._mainThroughId();
        const entry = id && !this._walk ? this._entries.get(id) : null;
        // The gate is drawn over the whole stage: only with one perspective view on it.
        if (!entry || !entry.camera || !this._panePlain()) {
            ui.gate.style.display = "none";
            this._syncReference(null, null);
            this._gateTell(null);
            return;
        }
        const g = this._gateRect(entry.item);
        this._gateTell(g, entry.item);
        this._syncReference(entry, g);
        const [rw, rh] = cameraResolution(entry.item);
        const px = (v) => `${Math.round(v)}px`;
        // A camera whose Framing Mask is "off" (or a default view camera, whose mask is off unless set)
        // shows no gate at all - no dimmed surround, no frame, no name (Sebastian 2026-11-30).
        ui.gate.style.display = gateShown(entry.item) ? "block" : "none";
        const [top, bottom, left, right] = ui.shades;
        Object.assign(top.style, { left: "0", top: "0", width: "100%", height: px(g.y) });
        Object.assign(bottom.style, { left: "0", top: px(g.y + g.h), width: "100%", height: px(g.vh - g.y - g.h) });
        Object.assign(left.style, { left: "0", top: px(g.y), width: px(g.x), height: px(g.h) });
        Object.assign(right.style, { left: px(g.x + g.w), top: px(g.y), width: px(g.vw - g.x - g.w), height: px(g.h) });
        Object.assign(ui.gateFrame.style, { left: px(g.x), top: px(g.y), width: px(g.w), height: px(g.h) });
        ui.gateLabel.textContent = `${entry.item.name}  ${rw} × ${rh}`;
    }

    /**
     * Tell the panel what a framing mask (imageViewer_frameMasks.js) masks: the
     * gate `g` while looking through a camera, else the whole stage with one
     * view on it, else (split panes) nothing.
     */
    _gateTell(g, item = null) {
        if (!this.hooks.onGate) return;
        // The camera looked through goes along: it may have a framing mask of its own (`item.frameMask`).
        const of = (it) => ({ camera: it ? it.id : null, mask: it && it.frameMask ? it.frameMask : null });
        let list = [];
        if (g) list = [{ x: g.x, y: g.y, w: g.w, h: g.h, ...of(item) }];
        else if (this.stage && this._panePlain()) list = [{ x: 0, y: 0, w: this.stage.clientWidth, h: this.stage.clientHeight, camera: null, mask: null }];
        else if (this._paneGates) {
            // Split panes: the gate of each pane looking through a scene camera.
            list = this._paneGates().map((p) => {
                const e = this._entries && this._entries.get(p.id);
                return { x: p.x, y: p.y, w: p.w, h: p.h, ...of(e && e.item) };
            });
        }
        const sig = list.map((r) => `${r.x}|${r.y}|${r.w}|${r.h}|${r.camera || ""}|${r.mask ? JSON.stringify(r.mask) : ""}`).join(";");
        if (sig === this._gateTellSig) return;
        this._gateTellSig = sig;
        // A single rectangle (or null) as before; a list only for several panes.
        this.hooks.onGate(list.length > 1 ? list : list[0] || null);
    }

    // ── The pivot ────────────────────────────────────────────────────────────

    /**
     * Move the pivot instead of the object.
     *
     * Maya's Insert key. The gizmo then drags the pivot point, and the item's
     * position is adjusted so that nothing on screen moves: a pivot is where a
     * thing turns, not where it is.
     */
    setPivotMode(on) {
        this.pivotMode = !!on;
        this._syncSelection();
        this._syncPivotMark();
        this._syncToolbar();
        this.requestRender();
    }

    /** The object the gizmo drags while the pivot is being moved. */
    _pivotHandle(entry) {
        const { THREE } = this.libs;
        if (!this._pivotHandleObj) {
            this._pivotHandleObj = new THREE.Object3D();
            this._pivotHandleObj.name = "PivotHandle";
        }
        const handle = this._pivotHandleObj;
        const parent = entry.root.parent || this.scene;
        if (handle.parent !== parent) parent.add(handle);
        handle.position.copy(entry.root.position);
        handle.quaternion.identity();
        handle.scale.setScalar(1);
        handle.userData.imageViewerItemId = entry.item.id;
        return handle;
    }

    /** The little cross that says where the pivot is, on the selected item. */
    _syncPivotMark() {
        if (!this.libs) return;
        const { THREE } = this.libs;
        const entry = this.selected ? this._entries.get(this.selected) : null;
        const want = !!(this.pivotMode && entry && !entry.camera);
        if (want && !this._pivotMark) {
            const mark = new THREE.AxesHelper(0.6);
            mark.name = "PivotMark";
            this._pivotMark = mark;
            this.scene.add(mark);
        }
        if (!this._pivotMark) return;
        this._pivotMark.visible = want;
        if (!want) return;
        entry.root.updateWorldMatrix(true, false);
        // The root's own origin is the pivot point: position+pivot, which R and
        // S leave alone.
        this._pivotMark.position.setFromMatrixPosition(entry.root.matrixWorld);
        this._pivotMark.quaternion.identity();
    }

    /**
     * Where the pivot would go to sit in the middle of the item, and the
     * position that keeps the item where it is once it does.
     */
    pivotCentre(id) {
        const entry = this._entries.get(id);
        if (!entry || !this.libs || !entry.body) return null;
        const { THREE } = this.libs;
        const box = new THREE.Box3();
        let any = false;
        entry.body.traverse((c) => {
            if (!c.isMesh && !c.isPoints) return;
            const b = new THREE.Box3().setFromObject(c);
            if (b.isEmpty()) return;
            if (any) box.union(b); else box.copy(b);
            any = true;
        });
        if (!any) return null;
        // Into the item's own space, which is what the pivot is written in.
        const centre = box.getCenter(new THREE.Vector3());
        entry.body.updateWorldMatrix(true, false);
        centre.applyMatrix4(new THREE.Matrix4().copy(entry.body.matrixWorld).invert());
        const at = evaluateIn(this.scene3d, entry.item, this.sceneFrame);
        const pv = at.pivot || [0, 0, 0];
        return this._pivotShiftLocal(at, centre.clone().sub(new THREE.Vector3(...pv)));
    }

    /** R*S for an item's values — the part of its transform that isn't a move. */
    _rotScale(at) {
        const { THREE } = this.libs;
        const D = Math.PI / 180;
        return new THREE.Matrix4().compose(
            new THREE.Vector3(),
            new THREE.Quaternion().setFromEuler(new THREE.Euler(
                at.rotation[0] * D, at.rotation[1] * D, at.rotation[2] * D, "XYZ")),
            new THREE.Vector3(...at.scale));
    }

    /**
     * position and pivot after shifting the pivot by `e` in the ITEM's own
     * space, with the item left exactly where it was.
     *
     * An item's placement is T(position + pivot - R*S*pivot)*R*S, so moving the
     * pivot by e and the position by R*S*e - e leaves that expression alone —
     * the object does not budge, only the point it turns about.
     */
    _pivotShiftLocal(at, e) {
        const pv = at.pivot || [0, 0, 0];
        const moved = e.clone().applyMatrix4(this._rotScale(at)).sub(e);
        return {
            pivot: [pv[0] + e.x, pv[1] + e.y, pv[2] + e.z],
            position: [at.position[0] + moved.x, at.position[1] + moved.y, at.position[2] + moved.z],
        };
    }

    /**
     * The same, for a drag of `d` in the item's PARENT space — which is where
     * the gizmo works, and where the pivot marker has to follow the pointer.
     *
     * The marker sits at position+pivot, so it moves by d exactly when the
     * pivot moves by (R*S)^-1 * d in the item's own space.
     */
    _pivotShiftWorld(at, d) {
        const { THREE } = this.libs;
        const inv = new THREE.Matrix4().copy(this._rotScale(at)).invert();
        return this._pivotShiftLocal(at, d.clone().applyMatrix4(inv));
    }

    /**
     * Draw the items on a template layer as a wire in the layer's colour (grey
     * without one) and the rest as the look says. Only an item's OWN meshes
     * are touched: what hangs under it is another item, with its own state.
     * `_templated` maps mesh -> the colour it was given, so a change of colour
     * or of look is put right and nothing is redone every frame.
     */
    _syncTemplates(layers) {
        const { THREE } = this.libs;
        const now = this._templated || (this._templated = new Map());
        const want = new Map();
        for (const [id, st] of layers) {
            if (!st.visible || st.mode !== "template") continue;
            const entry = this._entries.get(id);
            if (!entry || entry.isControl || entry.camera) continue;
            const color = st.color || "#8a8a8a";
            const walk = (node) => {
                for (const child of node.children) {
                    const owner = child.userData && child.userData.imageViewerItemId;
                    if (owner && owner !== id) continue;            // another item's
                    if (child.isMesh && this._originals.has(child)) want.set(child, color);
                    walk(child);
                }
            };
            walk(entry.root);
        }
        let changed = false;
        for (const [mesh] of now) {
            if (want.has(mesh)) continue;
            const original = this._originals.get(mesh);
            now.delete(mesh);
            if (original) this._lookOn(mesh, original);
            changed = true;
        }
        const mats = this._templateMats || (this._templateMats = new Map());
        for (const [mesh, color] of want) {
            if (now.get(mesh) === color) continue;
            if (!mats.has(color)) {
                mats.set(color, new THREE.MeshBasicMaterial({
                    color: new THREE.Color(color), wireframe: true, transparent: true, opacity: 0.45, depthWrite: false }));
            }
            mesh.material = mats.get(color);
            now.set(mesh, color);
            changed = true;
        }
        if (changed) this.requestRender();
    }

    /** Is a mesh drawn as a template now? (For tests and the render.) */
    isTemplated(id) {
        for (const mesh of (this._templated || new Map()).keys()) {
            let node = mesh;
            while (node && !(node.userData && node.userData.imageViewerItemId)) node = node.parent;
            if (node && node.userData.imageViewerItemId === id) return true;
        }
        return false;
    }

    /**
     * A hidden group hides what it holds. three does this for parented objects
     * on its own; a camera is not parented, so it is asked here — and the
     * answer is the same either way, which keeps the two in step.
     */
    _visibleInTree(item) {
        let node = item;
        const seen = new Set();
        while (node && node.parent && !seen.has(node.id)) {
            seen.add(node.id);
            const parent = this._entries.get(node.parent);
            node = parent ? parent.item : null;
            if (node && node.visible === false) return false;
        }
        return true;
    }

    _statsOf(object, format) {
        let vertices = 0, triangles = 0, points = 0, meshes = 0, splats = 0;
        object.traverse((c) => {
            if (c.userData && c.userData.imageViewerSplat) {
                splats += c.numSplats || (c.packedSplats && c.packedSplats.numSplats) || 0;
            } else if (c.userData && c.userData.imageViewerSplatBounds) {
                // not a mesh anyone made
            } else if (c.isMesh) {
                meshes++;
                const pos = c.geometry && c.geometry.getAttribute("position");
                if (pos) {
                    vertices += pos.count;
                    triangles += Math.floor((c.geometry.index ? c.geometry.index.count : pos.count) / 3);
                }
            } else if (c.isPoints) {
                const pos = c.geometry && c.geometry.getAttribute("position");
                if (pos) points += pos.count;
            }
        });
        return { vertices, triangles, points, meshes, splats, format };
    }

    _updateSceneStats() {
        if (!this.scene3d) return;
        const total = { vertices: 0, triangles: 0, points: 0, meshes: 0, splats: 0, objects: 0, cameras: 0, shapes: 0, format: "scene" };
        for (const entry of this._entries.values()) {
            if (entry.camera) { total.cameras++; continue; }
            if (entry.item && entry.item.kind === "group") continue;
            if (entry.item && (entry.item.kind === "primitive" || entry.item.kind === "mesh")) total.shapes++;
            total.objects++;
            if (!entry.stats) continue;
            total.vertices += entry.stats.vertices;
            total.triangles += entry.stats.triangles;
            total.points += entry.stats.points;
            total.splats += entry.stats.splats || 0;
            total.meshes += entry.stats.meshes;
        }
        this.stats = total;
        if (this.hooks.onLoaded) this.hooks.onLoaded(null, total);
    }

    // ── Selection and the gizmo ──────────────────────────────────────────────

    select(id) {
        this.selected = id || null;
        this._syncSelection();
        this.requestRender();
    }

    /**
     * The rest of a multiple selection.
     *
     * The gizmo belongs to one object — three's TransformControls takes one —
     * so the others are outlined instead. That is enough to see what a Group
     * is about to swallow, which is what selecting several is for.
     */
    setAlsoSelected(ids) {
        const wanted = new Set(ids || []);
        wanted.delete(this.selected);
        // The Select tool shows no gizmo, so the primary is boxed like the rest.
        if (this.gizmoMode === "select" && this.selected) wanted.add(this.selected);
        this._alsoIds = new Set(wanted);
        this._alsoIds.delete(this.selected);
        if (!this.libs) { this._alsoWanted = wanted; return; }
        const { THREE } = this.libs;
        if (!this._alsoBoxes) this._alsoBoxes = new Map();
        for (const [id, box] of [...this._alsoBoxes]) {
            if (wanted.has(id) && this._entries.has(id)) continue;
            this.scene.remove(box);
            box.geometry && box.geometry.dispose();
            this._alsoBoxes.delete(id);
        }
        for (const id of wanted) {
            const entry = this._entries.get(id);
            // A control lights up instead (_rigSyncHighlight): a box round
            // every one of forty selected controls would hide the character.
            if (!entry || entry.isControl || this._alsoBoxes.has(id)) continue;
            const box = new THREE.BoxHelper(entry.root, 0xff8a00);
            box.userData.imageViewerItemId = id;
            this.scene.add(box);
            this._alsoBoxes.set(id, box);
        }
        this._refreshAlsoBoxes();
        this._rigSyncHighlight();
        this.requestRender();
    }

    _refreshAlsoBoxes() {
        if (!this._alsoBoxes) return;
        for (const [id, box] of this._alsoBoxes) {
            const entry = this._entries.get(id);
            if (!entry) continue;
            box.setFromObject(entry.root);
            // Drawn a little outside the object, so it never sits on its edges and reads as
            // an edge selection; and not at all while a mesh is edited (its own overlay shows that).
            const pos = box.geometry.attributes.position;
            if (pos && pos.count === 8) {
                const a = pos.array;
                let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
                for (let i = 0; i < 24; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], a[i + k]); hi[k] = Math.max(hi[k], a[i + k]); }
                if (Number.isFinite(lo[0])) {
                    const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
                    const pad = size * BOX_PAD;
                    for (let i = 0; i < 24; i += 3) for (let k = 0; k < 3; k++) {
                        const mid = (lo[k] + hi[k]) / 2;
                        a[i + k] += a[i + k] >= mid ? pad : -pad;
                    }
                    pos.needsUpdate = true;
                    box.geometry.computeBoundingSphere();
                }
            }
            box.visible = entry.root.visible && !this._me;
        }
    }

    setGizmoMode(mode) {
        if (this._msOn) this.setMeasure(false);
        // A gizmo tool puts a modeling tool down (imageViewer_view3dMeshTools.js).
        if (this._me && this._me.tool) this._me.tool = null;
        this.gizmoMode = ["select", "translate", "rotate", "scale"].includes(mode) ? mode : "translate";
        if (this.gizmo && this.gizmoMode !== "select") this.gizmo.setMode(this.gizmoMode);
        this._syncSelection();
        this.setAlsoSelected([...(this._alsoIds || [])]);
        this._syncToolbar();
        this.requestRender();
    }

    /**
     * Whether the gizmo's handles follow the world axes or the item's own.
     * three always scales along the item's axes, so "world" there is a no-op —
     * the same as every other 3D app. Editing a mesh, "local" (the item's own)
     * is the selection's normal instead (imageViewer_view3dMeshEdit.js).
     */
    setGizmoSpace(space) {
        this.gizmoSpace = space === "world" ? "world" : "local";
        if (this.gizmo) this.gizmo.setSpace(this.gizmoSpace);
        // Editing a mesh: the handle's turn depends on the space, so work out
        // where the gizmo goes again rather than wait for the next selection.
        if (this._me) this._syncSelection();
        this._syncToolbar();
        this.requestRender();
    }

    _ensureGizmo() {
        if (this.gizmo || !this.libs || !this.renderer) return;
        const { TransformControls } = this.libs;
        const gizmo = new TransformControls(this.activeCameraObject(), this.canvas);
        gizmo.setMode(this.gizmoMode === "select" ? "translate" : this.gizmoMode);
        gizmo.setSpace(this.gizmoSpace || "local");
        gizmo.addEventListener("change", () => this.requestRender());
        // The orbit controls and the gizmo both want the drag; the gizmo wins
        // while one of its handles is held.
        gizmo.addEventListener("dragging-changed", (e) => {
            if (this.controls) this.controls.enabled = !e.value;
            // Where the pivot drag started. The scene is only told the numbers
            // mid-drag — nothing re-places the objects until it ends — so the
            // handle has to be measured against the state it set off from, or
            // every mouse move would add the whole journey again.
            const entry = this.selected && this._entries.get(this.selected);
            this._pivotDragFrom = (e.value && entry && this.pivotMode && entry.body)
                ? { root: entry.root.position.clone(), at: evaluateIn(this.scene3d, entry.item, this.sceneFrame) }
                : null;
            this._snapDragStart(e.value);
            // Alt+drag duplicates: told before the drag moves anything, and the copies made as it ends.
            this._altDupDragging(e.value);
            // A mesh's components being moved: the edit mode takes the drag.
            if (this._meGizmoDragging(e.value)) return;
            if (!e.value && this.hooks.onTransformEnd) this.hooks.onTransformEnd(this.selected);
        });
        gizmo.addEventListener("objectChange", () => {
            // Snapping first: it moves the dragged object onto its target, and what follows reads it from there.
            this._snapApply();
            if (this._meGizmoMove()) return;
            const entry = this.selected && this._entries.get(this.selected);
            // Pivot mode: the handle moved, so the pivot moves with it and the
            // position takes up the slack.
            if (entry && this.pivotMode && this._pivotHandleObj && gizmo.object === this._pivotHandleObj) {
                const from = this._pivotDragFrom
                    || { root: entry.root.position.clone(), at: evaluateIn(this.scene3d, entry.item, this.sceneFrame) };
                const at = from.at;
                const d = this._pivotHandleObj.position.clone().sub(from.root);
                if (this.hooks.onTransform) {
                    this.hooks.onTransform(this.selected, this._pivotShiftWorld(at, d), true,
                                           ["position", "pivot"]);
                }
                this._syncPivotMark();
                this.requestRender();
                return;
            }
            // `live`: the object is already where the gizmo put it, so the scene
            // only has to take the numbers — rebuilding the panel and rewriting
            // the node's widget on every mouse move is what that would cost.
            // A camera with a look-at target keeps facing it while it is moved;
            // the Rotate tool turns only its roll, which goes to its Roll channel.
            let aimRoll = null;
            if (entry && entry.camera && entry.aimTarget) {
                if (this.gizmoMode === "rotate") entry.aimRoll = this._aimRollOf(entry.root.quaternion);
                this._aimOrient(entry.root, entry.aimTarget, entry.aimRoll ?? null);
                if (this.gizmoMode === "rotate") aimRoll = entry.aimRoll * 180 / Math.PI;
            }
            if (entry && this.hooks.onTransform) {
                const t = this.readTransform(entry.root, entry.item);
                if (aimRoll !== null) t.aimRoll = aimRoll;
                this.hooks.onTransform(this.selected, t, true);
            }
            if (entry) this._poseGroupedCameras(entry);
            if (entry && entry.aimTarget) this._aimSync();
            if (entry && entry.helper) entry.helper.update();
            // A control (or the rig group above them) poses its character while
            // it is dragged, not only when the mouse lets go.
            // Whatever it drives (set-driven keys: a facial control's blendshapes) follows too.
            if (this._rigDriveLive) this._rigDriveLive();
            if (entry && entry.item && (entry.item.kind === "control" || entry.item.rig) && this._rigApplyAll) {
                this.scene.updateMatrixWorld(true);
                this._rigApplyAll();
            }
            this.requestRender();
        });
        const helper = gizmo.getHelper ? gizmo.getHelper() : gizmo;
        helper.name = "GizmoTransformControls";
        this.scene.add(helper);
        this.gizmo = gizmo;
        this.gizmoHelper = helper;
    }

    /** A locator's cross: three lines through its middle, a short tick on each positive end. */
    _buildLocator(entry, item) {
        const { THREE } = this.libs;
        const pts = [];
        const seg = (a, b) => pts.push(new THREE.Vector3(...a), new THREE.Vector3(...b));
        seg([-1, 0, 0], [1, 0, 0]);
        seg([0, -1, 0], [0, 1, 0]);
        seg([0, 0, -1], [0, 0, 1]);
        // A small diamond round the middle, so it reads as a point from any side.
        const d = 0.18;
        for (const [a, b] of [[[d, 0, 0], [0, d, 0]], [[0, d, 0], [-d, 0, 0]], [[-d, 0, 0], [0, -d, 0]], [[0, -d, 0], [d, 0, 0]],
                              [[0, 0, d], [0, d, 0]], [[0, d, 0], [0, 0, -d]], [[0, 0, -d], [0, -d, 0]], [[0, -d, 0], [0, 0, d]]]) seg(a, b);
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        const mat = new THREE.LineBasicMaterial({ color: LOCATOR_COLOR, toneMapped: false, fog: false });
        const glyph = new THREE.LineSegments(geo, mat);
        glyph.name = "locator";
        glyph.userData.imageViewerItemId = item.id;
        glyph.userData.imageViewerLocator = true;
        glyph.userData.imageViewerNoShadow = true;
        glyph.scale.setScalar(locatorSize(item));
        this._bodyOf(entry).add(glyph);
        entry.object = glyph;
        entry.locator = glyph;
        entry.stats = { format: "locator" };
    }

    _syncSelection() {
        const entry = this.selected ? this._entries.get(this.selected) : null;
        // A group has nothing to draw, so its axes stand in for it — and only
        // while it is the thing being moved.
        for (const e of this._entries.values()) {
            if (e.axes) e.axes.visible = (e === entry);
            // A locator lights up while it is selected.
            if (e.locator) e.locator.material.color.set(e === entry ? LOCATOR_SELECTED : LOCATOR_COLOR);
        }
        this._rigSyncHighlight();
        // No scene, or nothing selected: no gizmo to show.
        if (!entry || !this.scene3d) {
            if (this.gizmo) this.gizmo.detach();
            this._aimSync();
            return;
        }
        this._ensureGizmo();
        if (!this.gizmo) return;
        this.gizmo.camera = this.activeCameraObject();
        // Editing a mesh: the gizmo moves the selected components, not the item.
        if (this._me && this._meSyncGizmo()) { this._aimSync(); return; }
        if (this.gizmoMode === "select" || this._msOn) this.gizmo.detach();
        else if (this.pivotMode && entry.body) {
            // A stand-in at the pivot point: dragging the item's own root would
            // move the item, which is the one thing moving a pivot must not do.
            this.gizmo.setMode("translate");
            this.gizmo.attach(this._pivotHandle(entry));
        } else {
            this.gizmo.setMode(this.gizmoMode);
            this.gizmo.attach(entry.root);
        }
        this._syncCameraGizmo(this.gizmo.camera);
        this._gizmoLockSync(entry);
        // The look-at target's gizmo follows the selection.
        this._aimSync();
    }

    /**
     * A channel locked in the Channel Box (scene3d.setChannelsLocked) has no
     * handle: the gizmo's axis of it is hidden (and with it the planes through
     * that axis). The edit itself is held by setPose either way.
     */
    _gizmoLockSync(entry) {
        if (!this.gizmo) return;
        const item = entry && entry.item;
        const prop = this.pivotMode ? "pivot" : { translate: "position", rotate: "rotation", scale: "scale" }[this.gizmoMode];
        const list = (item && Array.isArray(item.locked)) ? item.locked : [];
        // A rig control is never scaled by hand: the root's one Scale row in the
        // Channel Box scales the character uniformly (Sebastian 2026-12-17).
        const noScale = prop === "scale" && item && item.kind === "control";
        const show = (i) => !noScale && !(prop && list.includes(`${prop}.${i}`));
        this.gizmo.showX = show(0);
        this.gizmo.showY = show(1);
        this.gizmo.showZ = show(2);
    }

    /** The transform of a three object, in the scene's own units (degrees). */
    readTransform(object, item = null) {
        const R = 180 / Math.PI;
        // An orthographic camera's zoom IS its width in world units (the wheel
        // writes zoom; the scene keeps `ortho`), taken back out of the frustum
        // _applyLens / _paneFitCam set from the item.
        const ortho = object.isOrthographicCamera
            ? (object.userData && object.userData.orthoItem ? object.userData.orthoItem : (object.right - object.left))
              / (object.zoom || 1) : undefined;
        const withOrtho = (t) => (ortho === undefined ? t : { ...t, ortho });
        // The root sits at position+pivot (see applyFrame), so what the scene
        // stores is what the gizmo left MINUS the pivot. Without this the item
        // jumps by its pivot the moment anything is dragged.
        const entry = item ? this._entries.get(item.id) : null;
        if (entry && entry.body && object === entry.root) {
            const pv = evaluateIn(this.scene3d, item, this.sceneFrame).pivot || [0, 0, 0];
            return withOrtho({
                position: [object.position.x - pv[0], object.position.y - pv[1], object.position.z - pv[2]],
                rotation: [object.rotation.x * R, object.rotation.y * R, object.rotation.z * R],
                scale: object.scale.toArray(),
            });
        }
        // A camera inside a group is driven in world space (see _reparent), so
        // what the scene stores has to be taken back out of its parent.
        const parentWorld = (item && item.kind === "camera") ? this._parentWorld(item) : null;
        if (parentWorld) {
            const { THREE } = this.libs;
            const world = new THREE.Matrix4().compose(
                object.position.clone(), object.quaternion.clone(), object.scale.clone());
            const local = new THREE.Matrix4().copy(parentWorld).invert().multiply(world);
            const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
            local.decompose(p, q, s);
            const e = new THREE.Euler().setFromQuaternion(q, "XYZ");
            return withOrtho({
                position: p.toArray(),
                rotation: [e.x * R, e.y * R, e.z * R],
                scale: s.toArray(),
            });
        }
        return withOrtho({
            position: object.position.toArray(),
            rotation: [object.rotation.x * R, object.rotation.y * R, object.rotation.z * R],
            scale: object.scale.toArray(),
        });
    }

    /** The point the view is looking at — where a new shape should land. */
    viewFocus() {
        if (!this.controls) return null;
        return this.controls.target.toArray();
    }

    /** Where the free camera is now — for "add a camera from this view". */
    viewTransform() {
        const R = 180 / Math.PI;
        const cam = this.activeCameraObject();
        return {
            position: cam.position.toArray(),
            rotation: [cam.rotation.x * R, cam.rotation.y * R, cam.rotation.z * R],
            fov: cam.isPerspectiveCamera ? cam.fov : 35,
        };
    }

    /**
     * Look through a scene camera (or the free one when `id` is null). Orbiting
     * then drives that camera, and every move is reported so the scene keeps it.
     */
    setActiveCamera(id) {
        if (!this.scene3d) return;
        this.scene3d.activeCamera = id || null;
        const cam = this.activeCameraObject();
        if (this.controls) {
            // Looking through a camera, the orbit pivot sits in front of it, so
            // dragging turns the shot rather than swinging it around the origin.
            // A camera with a look-at target orbits that target.
            const aimEntry = id ? this._entries.get(id) : null;
            let at = this.controls.target.clone();
            if (aimEntry && aimEntry.aimTarget) {
                at = aimEntry.aimTarget.clone();
            } else if (id) {
                const dir = new this.libs.THREE.Vector3(0, 0, -1).applyQuaternion(cam.getWorldQuaternion(new this.libs.THREE.Quaternion()));
                at = cam.getWorldPosition(new this.libs.THREE.Vector3()).add(dir.multiplyScalar(5));
            }
            this._bindControls(cam, at);
        }
        this.applyFrame(this.sceneFrame);
        this._syncSelection();
        this.requestRender();
    }

    /** Frame the selected item, or the whole scene when nothing is selected. */
    frameSelected() {
        const ids = [...(this._alsoIds || []), this.selected].filter(Boolean);
        if (!ids.length || !this.frameItems(ids)) this.resetView();
    }

    // ── Thumbnail ────────────────────────────────────────────────────────────

    /**
     * A tile for the history strip, taken once the scene has settled.
     *
     * It used to be captured when a lone model finished loading. A scene has no
     * such moment — items arrive one at a time — so it is asked for after a
     * reconcile and coalesced: the last call within the delay wins, and a view
     * that is off screen (a hidden tab paints nothing) is skipped.
     */
    _captureThumbnailSoon(frame) {
        if (!this.hooks.onThumbnail || !frame) return;
        const id = ++this._thumbId;
        this.win.setTimeout(() => {
            if (id !== this._thumbId || !this.renderer || !this.visible) return;
            const url = this.captureThumbnail(256);
            if (url) this.hooks.onThumbnail(frame, url);
        }, 400);
    }

    // ── Rendering a shot ─────────────────────────────────────────────────────
    //
    // beginRender(opts) → renderFrame(frame, w, h) per frame → endRender().
    // Between the first and the last the view is set up for the picture, not
    // for working in: the camera chosen, the helpers hidden, the shading and
    // background asked for. endRender puts every one of them back.

    /**
     * Set the view up for a render.
     *   camera     scene camera id, "" for the free view, undefined for the
     *              camera being looked through (the viewport's own)
     *   shading    "original" | "original_wire" | "clay" | "clay_wire" | "wireframe" (imageViewer_shadingModes.js),
     *              or "normal" (the Render panel's normals pass); older names read as the nearest
     *   background "viewer" | "color" | "transparent", with `color` for "color"
     *   grid       keep the grid in the picture
     *   helpers    keep camera frustums, group axes and the like
     *   aa         supersampling factor: 1, 2 or 4
     */
    beginRender(opts = {}) {
        if (!this.renderer || !this.canvas || this._rendering) return false;
        const { THREE } = this.libs;
        const r = this._rendering = { opts, restore: [] };
        const keep = (obj, key) => { if (obj) r.restore.push([obj, key, obj[key]]); };

        let cam = this.activeCameraObject();
        let item = null;
        if (opts.camera === "") cam = this.camera;
        else if (opts.camera) {
            const entry = this._entries.get(opts.camera);
            if (entry && entry.camera) { cam = entry.camera; item = entry.item; }
        } else {
            const id = this.scene3d && this.scene3d.activeCamera;
            const entry = id ? this._entries.get(id) : null;
            if (entry && entry.camera === cam) item = entry.item;
        }
        r.cam = cam;
        r.item = item;
        keep(cam, "fov"); keep(cam, "aspect");
        // The Display menu is for working: a render sees every layer.
        keep(cam.layers, "mask");
        cam.layers.enableAll();

        this._sizeBackup = { w: this.canvas.width, h: this.canvas.height, ratio: this.renderer.getPixelRatio() };
        r.clear = this.renderer.getClearColor(new THREE.Color());
        r.clearAlpha = this.renderer.getClearAlpha();
        r.material = this.materialMode;
        if (opts.shading) {
            const look = cleanShading(opts.shading, this.materialMode, { render: true });
            if (look !== this.materialMode) this.setMaterialMode(look);
        }
        // The gradient backdrop is the viewer's background: a transparent or coloured render goes without it.
        if ((opts.background === "transparent" || (opts.background === "color" && opts.color))
            && this._backdropIsOwn(this.scene.background)) {
            keep(this.scene, "background");
            this.scene.background = null;
        }
        if (opts.background === "transparent") this.renderer.setClearColor(r.clear, 0);
        else if (opts.background === "color" && opts.color) this.renderer.setClearColor(new THREE.Color(opts.color), 1);
        this._renderHideOverlays();
        this._renderFreeze(true);
        return true;
    }

    /** Everything that is there to work with rather than to be looked at. */
    _renderHideOverlays() {
        const r = this._rendering;
        if (!r) return;
        const hide = (obj) => { if (obj && obj.visible) { r.restore.push([obj, "visible", true]); obj.visible = false; } };
        if (!r.opts.grid) { hide(this.grid); hide(this.gridOrigin); }
        hide(this.gizmoHelper);
        hide(this._aimGizmoHelper);
        hide(this._pivotMark);
        // Cameras' look-at targets are handles, never in a picture.
        for (const entry of this._entries.values()) hide(entry.aimViz);
        hide(this._pinGroup);           // feedback pins are notes, not part of the shot
        hide(this._spGroup);            // the scatter brush's wash and ring are for painting
        hide(this._spRing);
        hide(this._meGroup);            // the mesh edit mode's points, edges and faces
        hide(this._tbRing);
        hide(this._msGroup);            // measurements are a tool
        hide(this._cwPoints);           // the world dialog's point cloud is a preview
        for (const box of (this._alsoBoxes || new Map()).values()) hide(box);
        for (const j of (this._joints || new Map()).values()) hide(j.group);
        // An Atlas world's views are there to see where its pictures were taken, never in a picture.
        for (const st of (this._atlasViewsShown || new Map()).values()) hide(st.group);
        if (!r.opts.helpers) {
            for (const entry of this._entries.values()) {
                hide(entry.helper);
                hide(entry.axes);
                // A locator is a handle: only in a render that keeps the helpers.
                hide(entry.locator);
                // A light's glyph is for finding it; its light is what the picture gets.
                if (entry.item && entry.item.kind === "light" && entry.object) {
                    for (const c of entry.object.children) if (c.userData.imageViewerLightGlyph) hide(c);
                }
            }
        }
        // Rig controls are for the animator, never in the picture.
        for (const entry of this._entries.values()) if (entry.isControl) hide(entry.top || entry.root);
        // Nor is a template: it is there to be worked against.
        for (const mesh of (this._templated || new Map()).keys()) hide(mesh);
    }

    /**
     * One frame, `width` x `height`, as a PNG data URL. Rendered `aa` times
     * as large and scaled down, which is what smooths the edges of a still
     * that will be looked at far longer than a viewport ever is.
     */
    renderFrame(frame, width, height) {
        const r = this._rendering;
        if (!r) return null;
        if (frame !== undefined && frame !== null) this.applyFrame(frame);
        // applyFrame shows the helpers again as it places things.
        this._renderHideOverlays();
        if (this._lightsFrame) this._lightsFrame();
        const cam = r.cam;
        const max = (this.renderer.capabilities && this.renderer.capabilities.maxTextureSize) || 8192;
        let aa = Math.max(1, Math.min(4, Math.round(r.opts.aa || 1)));
        while (aa > 1 && Math.max(width, height) * aa > max) aa--;
        const W = Math.round(width * aa), H = Math.round(height * aa);
        this.renderer.setPixelRatio(1);
        this.renderer.setSize(W, H, false);
        cam.aspect = this._renderAspect(width, height);
        // A scene camera renders its gate: its own lens or width, not the
        // overscanned one the viewport shows around it.
        if (r.item && cam.isOrthographicCamera) this._renderOrtho(cam, r.item, ...this._renderFull(W, H));
        else if (r.item) cam.fov = evaluateIn(this.scene3d, r.item, this.sceneFrame).fov || 35;
        if (r.item && !cam.isOrthographicCamera) this._lensProject(cam, r.item); else cam.updateProjectionMatrix();
        this._renderRegionApply(cam);
        // Rendered as the viewport draws it: bloom and tone mapping included.
        this._worldResize(W, H);
        this._worldRender(cam);
        try {
            if (aa === 1) return this.canvas.toDataURL("image/png");
            const out = this.doc.createElement("canvas");
            out.width = width; out.height = height;
            const ctx = out.getContext("2d");
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = "high";
            ctx.drawImage(this.canvas, 0, 0, W, H, 0, 0, width, height);
            return out.toDataURL("image/png");
        } catch (e) {
            console.warn("[ImageViewer] could not read the render back", e);
            return null;
        }
    }

    /**
     * The scene's depth at `width` x `height`, through the render's camera:
     * {w, h, data} with data a Float32Array, row 0 at the top, holding each
     * pixel's distance along the camera's view axis in scene units (planar
     * depth), 0 where nothing is. Only solid geometry counts: meshes, not
     * splats, helpers, lines or the hidden boxes that stand in for splats.
     * Called inside beginRender … endRender. Null if the graphics card
     * cannot render to float.
     */
    renderDepth(width, height) {
        const r = this._rendering;
        if (!r || !this.renderer) return null;
        const { THREE } = this.libs;
        this._renderHideOverlays();
        const cam = r.cam;
        const W = Math.max(1, Math.round(width)), H = Math.max(1, Math.round(height));
        cam.aspect = this._renderAspect(W, H);
        if (r.item && cam.isOrthographicCamera) this._renderOrtho(cam, r.item, ...this._renderFull(W, H));
        else if (r.item) cam.fov = evaluateIn(this.scene3d, r.item, this.sceneFrame).fov || 35;
        if (r.item && !cam.isOrthographicCamera) this._lensProject(cam, r.item); else cam.updateProjectionMatrix();
        this._renderRegionApply(cam);

        // A world shown as points is measured by its meshes.
        const atlasBack = this._atlasDepthBegin();
        const hidden = [];
        const hide = (obj) => { hidden.push(obj); obj.visible = false; };
        const invisible = (m) => (Array.isArray(m) ? m.every((x) => x && x.visible === false) : m && m.visible === false);
        this.scene.traverse((obj) => {
            if (!obj.visible || obj === this.scene) return;
            if (obj.userData && (obj.userData.imageViewerSplat || obj.userData.imageViewerSplatBounds)) return hide(obj);
            if (obj.name === "splatbounds" || obj.name === "imageplane") return hide(obj);
            if (obj === this._spark) return hide(obj);
            if (obj.isMesh) { if (invisible(obj.material)) hide(obj); return; }
            if (obj.isLine || obj.isPoints || obj.isSprite) hide(obj);     // helpers, gizmos, labels
        });

        const material = new THREE.ShaderMaterial({
            side: THREE.DoubleSide,
            vertexShader: "varying float vDepth;\nvoid main() {\n  vec4 mv = modelViewMatrix * vec4(position, 1.0);\n  vDepth = -mv.z;\n  gl_Position = projectionMatrix * mv;\n}",
            fragmentShader: "varying float vDepth;\nvoid main() { gl_FragColor = vec4(vDepth, 0.0, 0.0, 1.0); }",
        });
        const target = new THREE.WebGLRenderTarget(W, H, {
            type: THREE.FloatType, format: THREE.RGBAFormat,
            minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true,
        });
        const background = this.scene.background, override = this.scene.overrideMaterial;
        const clear = this.renderer.getClearColor(new THREE.Color()), clearAlpha = this.renderer.getClearAlpha();
        const before = this.renderer.getRenderTarget();
        let out = null;
        try {
            this.scene.background = null;
            this.scene.overrideMaterial = material;
            this.renderer.setRenderTarget(target);
            this.renderer.setClearColor(0x000000, 0);
            this.renderer.clear(true, true, true);
            this.renderer.render(this.scene, cam);
            const px = new Float32Array(W * H * 4);
            this.renderer.readRenderTargetPixels(target, 0, 0, W, H, px);
            const data = new Float32Array(W * H);
            for (let y = 0; y < H; y++) {
                const src = (H - 1 - y) * W;            // GL rows run bottom-up
                for (let x = 0; x < W; x++) {
                    const z = px[(src + x) * 4];
                    data[y * W + x] = Number.isFinite(z) && z > 0 ? z : 0;
                }
            }
            out = { w: W, h: H, data };
        } catch (e) {
            console.warn("[ImageViewer] could not render depth", e);
        } finally {
            this.renderer.setRenderTarget(before);
            this.renderer.setClearColor(clear, clearAlpha);
            this.scene.background = background;
            this.scene.overrideMaterial = override;
            for (const obj of hidden) obj.visible = true;
            atlasBack();
            target.dispose();
            material.dispose();
        }
        return out;
    }

    /** The vertical fov a scene camera renders its gate with, at the frame shown. */
    _renderGateFov(item) {
        return evaluateIn(this.scene3d, item, this.sceneFrame).fov || 35;
    }

    /** Put the view back the way it was before beginRender. */
    endRender() {
        const r = this._rendering;
        if (!r) return;
        this._rendering = null;
        this._renderFreeze(false);
        for (let i = r.restore.length - 1; i >= 0; i--) {
            const [obj, key, value] = r.restore[i];
            obj[key] = value;
        }
        if (r.cam && r.cam.updateProjectionMatrix) r.cam.updateProjectionMatrix();
        this.renderer.setClearColor(r.clear, r.clearAlpha);
        if (r.material !== this.materialMode) this.setMaterialMode(r.material);
        this.restoreSize();
        this.applyFrame(this.sceneFrame);
        this._ptSig = null;
        this._ptBadge();
    }

    /**
     * Render the current frame at an exact size through the viewport's camera
     * and hand back a PNG data URL — one frame of what beginRender sets up.
     * restoreSize() (or endRender) puts the view back.
     */
    renderToDataURL(width, height) {
        if (!this._rendering && !this.beginRender({ grid: true, helpers: true })) return null;
        return this.renderFrame(null, width, height);
    }

    /** Undo renderToDataURL's resize. */
    restoreSize() {
        if (this._rendering) { this.endRender(); return; }
        if (!this._sizeBackup || !this.renderer) return;
        const b = this._sizeBackup;
        this._sizeBackup = null;
        this.renderer.setPixelRatio(b.ratio);
        this._resize();
        this.requestRender();
    }

    /**
     * A square PNG data URL of the current view, `size` px wide.
     *
     * Drawn through the camera the main view looks through, then the viewport is
     * drawn again: it used to draw through the hidden free camera into the
     * visible canvas and leave that picture there, so 0.4 s after any edit (the
     * History tile is taken then) the view jumped somewhere else, as if the
     * camera had moved, until the next redraw (Sebastian 2026-12-18).
     */
    captureThumbnail(size = 256) {
        if (!this.renderer) return null;
        const r = this.renderer;
        const cam = this._perspCameraObject();
        const aspect = cam.aspect;
        try {
            const W = Math.max(1, this.canvas.width / r.getPixelRatio()), H = Math.max(1, this.canvas.height / r.getPixelRatio());
            r.setScissorTest(false);
            r.setViewport(0, 0, W, H);
            if (cam.isPerspectiveCamera && Math.abs(cam.aspect - W / H) > 1e-6) {
                cam.aspect = W / H;
                cam.updateProjectionMatrix();
            }
            r.render(this.scene, cam);
            const src = this.canvas;
            const out = this.doc.createElement("canvas");
            out.width = out.height = size;
            const ctx = out.getContext("2d");
            ctx.fillStyle = "#" + String(setting("Comfy.Load3D.BackgroundColor", "282828")).replace(/^#/, "");
            ctx.fillRect(0, 0, size, size);
            // Centre square crop of the viewport.
            const side = Math.min(src.width, src.height);
            ctx.drawImage(src, (src.width - side) / 2, (src.height - side) / 2, side, side, 0, 0, size, size);
            return out.toDataURL("image/png");
        } catch (e) {
            return null;
        } finally {
            if (cam.isPerspectiveCamera && cam.aspect !== aspect) {
                cam.aspect = aspect;
                cam.updateProjectionMatrix();
            }
            this.requestRender();
        }
    }

    dispose() {
        this.shaderDock?.close(true);
        this._vcamStop?.();
        this._loadId++;
        if (this._walk) this.walkExit();
        for (const [id, entry] of [...this._entries]) { this._disposeEntry(entry, true); this._entries.delete(id); }
        if (this.gizmo) { this.gizmo.dispose(); this.gizmo = null; }
        this._disposeRenderer();
        if (this.materials) Object.values(this.materials).forEach((m) => m.dispose());
        if (this.root) this.root.remove();
        this.root = null;
    }
}

// Worlds (imageViewer_world3d.js). Copied as descriptors, not with
// Object.assign, because the mixin has a getter (`walking`).
Object.defineProperties(Model3DView.prototype, Object.getOwnPropertyDescriptors(WorldViewMixin));
Object.assign(Model3DView.prototype, WorldMatchMixin);
Object.assign(Model3DView.prototype, Rig3DMixin);
Object.assign(Model3DView.prototype, Rig3DExtrasMixin);
Object.assign(Model3DView.prototype, View3DToolsMixin);
Object.assign(Model3DView.prototype, View3DIsolateMixin);
Object.assign(Model3DView.prototype, View3DBackdropMixin);
Object.assign(Model3DView.prototype, View3DChiselCloudMixin);
Object.assign(Model3DView.prototype, View3DAltDupMixin);
Object.assign(Model3DView.prototype, View3DPanesMixin);
Object.assign(Model3DView.prototype, View3DGridMixin);
Object.assign(Model3DView.prototype, View3DUsdMixin);
Object.assign(Model3DView.prototype, Atlas3DMixin);
Object.assign(Model3DView.prototype, View3DPathTraceMixin);
Object.assign(Model3DView.prototype, CameraAim3DMixin);
Object.assign(Model3DView.prototype, View3DVideoPlaneMixin);
Object.assign(Model3DView.prototype, ScatterPaint3DMixin);
Object.assign(Model3DView.prototype, TerrainBrush3DMixin);
Object.assign(Model3DView.prototype, TerrainErode3DMixin);
Object.assign(Model3DView.prototype, View3DSnapMixin);
Object.assign(Model3DView.prototype, View3DMeasureMixin);
Object.assign(Model3DView.prototype, View3DPickPointMixin);
Object.assign(Model3DView.prototype, View3DMeshEditMixin);
Object.assign(Model3DView.prototype, View3DMeshToolsMixin);
Object.assign(Model3DView.prototype, View3DWireMixin);
Object.assign(Model3DView.prototype, View3DShadeMixin);

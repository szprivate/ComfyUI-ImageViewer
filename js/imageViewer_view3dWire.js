// "Standard + Wireframe" and "Clay + Wireframe": the meshes' edges drawn over
// their look (imageViewer_shadingModes.js). Clean-room.
//
// The edges are a second pass of the same draw: `scene.onAfterRender` runs once
// three.js has drawn the scene (viewport, each pane, a render's frame, through
// bloom too, as it draws into the composer's target with its depth) and draws
// the shaded meshes again with one wire material as `overrideMaterial`, on a
// layer of their own so nothing else (grid, gizmos, splats, helpers) comes
// along. The override keeps each mesh's skinning, morphs and instances, so a
// rig's edges move with it. The look of the pass is the look on the meshes
// (`_lookApplied`), which is each pane's in a split layout.

import { hasWire } from "./imageViewer_shadingModes.js";

// The layer the pass draws (the display kinds use 1..9).
const WIRE_LAYER = 30;
const WIRE_COLOR = 0x111111;
const WIRE_OPACITY = 0.55;

export const View3DWireMixin = {

    /** Hook the pass onto the scene (once per scene made). */
    _wireInstall() {
        const scene = this.scene;
        if (!scene || scene._ivWire) return;
        scene._ivWire = true;
        const before = scene.onAfterRender;
        scene.onAfterRender = (renderer, sc, camera) => {
            if (typeof before === "function") before.call(sc, renderer, sc, camera);
            this._wirePass(renderer, sc, camera);
        };
    },

    _wireMaterial() {
        if (!this._wireMat) {
            const { THREE } = this.libs;
            this._wireMat = new THREE.MeshBasicMaterial({
                color: WIRE_COLOR, wireframe: true, transparent: true, opacity: WIRE_OPACITY,
                depthWrite: false, fog: false, toneMapped: false,
            });
        }
        return this._wireMat;
    },

    /** The meshes whose edges are drawn: the shaded ones the camera sees. */
    _wireMeshes(camera) {
        const out = [];
        for (const mesh of (this._originals || new Map()).keys()) {
            if (!mesh.parent || !mesh.isMesh) continue;
            if (mesh.name === "imageplane" || mesh.name === "splatbounds") continue;
            if (this._templated && this._templated.has(mesh)) continue;
            const mat = mesh.material;
            if (!mat || mat.visible === false || mat.colorWrite === false) continue;
            if (!mesh.layers.test(camera.layers)) continue;     // a display kind switched off
            out.push(mesh);
        }
        return out;
    },

    _wirePass(renderer, scene, camera) {
        if (this._wireBusy || !camera || !camera.layers) return;
        // A pass of its own (the depth render, the tracer's depth-only pass) is left alone.
        if (scene.overrideMaterial) return;
        const mode = this._lookApplied || this.materialMode;
        if (!hasWire(mode)) return;
        const meshes = this._wireMeshes(camera);
        if (!meshes.length) return;
        this._wireBusy = true;
        const masks = meshes.map((m) => m.layers.mask);
        const camMask = camera.layers.mask;
        const autoClear = renderer.autoClear;
        const bg = scene.background, env = scene.environment;
        try {
            for (const m of meshes) m.layers.enable(WIRE_LAYER);
            camera.layers.set(WIRE_LAYER);
            scene.overrideMaterial = this._wireMaterial();
            scene.background = null;
            renderer.autoClear = false;
            renderer.render(scene, camera);
        } catch (e) {
            if (!this._wireWarned) { this._wireWarned = true; console.warn("[ImageViewer] wireframe pass failed", e); }
        } finally {
            renderer.autoClear = autoClear;
            scene.background = bg;
            scene.environment = env;
            scene.overrideMaterial = null;
            camera.layers.mask = camMask;
            meshes.forEach((m, i) => { m.layers.mask = masks[i]; });
            this._wireBusy = false;
        }
    },
};

import { addRecentDoc } from "./imageViewer_recentDocs.js";
// imageViewer_mixinPreviz.js
// The previz side of a 3D tab: several models in one scene, a transform gizmo,
// cameras you can look through, and keyframes on the viewer's own timeline.
//
// A 3D tab starts as a plain model tab (one model, as it always was). Turning
// previz on gives that tab a scene — `scene3d.js` data, shown by the scene half
// of `Model3DView`, edited through the panel built here.
//
// While previz is on, the tab's timeline is the SHOT's timeline: frame 0..length
// of the scene, not the tab's media frames. Keyframe ticks share the strip the
// Roto tool uses (#kf-ticks); a 3D tab has no roto, so they can't collide.
import { api } from "../../scripts/api.js";
import { app } from "../../scripts/app.js";
import * as S from "./imageViewer_scene3d.js";
import * as L from "./imageViewer_sceneLayers.js";
import * as D from "./imageViewer_sceneDuplicate.js";
import { pruneConstraints } from "./imageViewer_constraintData.js";
import { AIM_CHANNELS, AIM_PROPS, ROLL_PROP, aimOn } from "./imageViewer_cameraAim.js";
import { bakedCopy } from "./imageViewer_constraints.js";
import * as Q from "./imageViewer_clipSeqData.js";
// Registers the layers' blend with the scene model (evaluateIn).
import "./imageViewer_animLayers.js";
import { pref, PREF } from "./imageViewer_settings.js";
import { viewerActionKeyLabel } from "./imageViewer_keymap.js";
import { PrevizOutlinerMixin } from "./imageViewer_previzOutliner.js";
import { createOutlinerInstance } from "./imageViewer_previzOutlinerInstance.js";
import { PrevizUsdMixin } from "./imageViewer_previzUsd.js";
import { PrevizShadeMixin } from "./imageViewer_previzShade.js";
import { initVirtualCamera } from "./imageViewer_virtualCamera.js";
import { PrevizWalkRecordMixin } from "./imageViewer_previzWalkRecord.js";
import { notice, canvasContext, openExportDialog, openFilePicker, shownWhere } from "./imageViewer_exportUI.js";

/** The scale that makes an FBX in `unitScaleFactor` cm units metres (1 when it already is, or says nothing). */
export function fbxMetreScale(unitScaleFactor) {
    const u = Number(unitScaleFactor);
    if (!Number.isFinite(u) || u <= 0) return 1;
    const k = u / 100;
    return Math.abs(k - 1) < 1e-6 ? 1 : k;
}

// What File > Import… offers: the model formats the 3D view reads (MODEL_FORMATS in imageViewer_model3d.js).
const MODEL_IMPORT_EXTS = S.MODEL_IMPORT_EXTS;

// Maya's manipulator keys, which is what the hotkeys below bind to.
export const PrevizMixin = {
    initVirtualCamera() { initVirtualCamera(this); },

    // ── Scene per tab ────────────────────────────────────────────────────────

    previzScene(key = this.activeTab) {
        const scene = (this._scenes && this._scenes[key]) || null;
        // Key edits go to the scene's active animation layer; the items have to
        // know their scene for that (scene3d.bindScene). Nothing to do without layers.
        if (scene && scene.animLayers && scene.animLayers.length) S.bindScene(scene);
        return scene;
    },

    isPrevizTab(key = this.activeTab) {
        return !!this.previzScene(key);
    },

    /**
     * The Viewer tab is made into a scene when it shows a 3D model (an Atlas world's world.glb lands there).
     * That scene is only the model's: once the tab shows a picture or a film, it goes, or every History item
     * opened there would come up in the 3D view (Sebastian 2026-11-11). Answers whether it went.
     */
    _viewerTabDropScene(key = this.activeTab) {
        if (key !== "folder_history" || !this.previzScene(key)) return false;
        const frames = this.allTabs && this.allTabs[key];
        const list = Array.isArray(frames) ? frames : frames ? [frames] : [];
        if (!list.length || list.some((f) => f && this._frameIsModel(f))) return false;
        this._setScene(key, null);
        if (this._exitModelMode) this._exitModelMode();
        if (this._previzRenderPanel) this._previzRenderPanel();
        if (this.queuePersistViewerState) this.queuePersistViewerState();
        return true;
    },

    /** Frames the timeline covers while previz is on. */
    previzFrameCount(key = this.activeTab) {
        const scene = this.previzScene(key);
        return scene ? Math.max(1, scene.length) : 0;
    },

    _setScene(key, scene, keepFile = false) {
        this._sceneFiles ??= new Map();
        if (!keepFile) this._sceneFiles.delete(key);
        if (!this._scenes) this._scenes = {};
        if (scene) this._scenes[key] = scene;
        else delete this._scenes[key];
    },

    /**
     * Make this tab's scene, if it hasn't got one.
     *
     * Called from the 3D view's own entry point, so opening a model IS opening
     * a scene that holds it. Building needs the server (a dropped file has to
     * be resolved to something the scene can point at), so it runs in the
     * background and hands back nothing; the reload at the end comes back
     * through here with the scene in place.
     */
    _previzBuildForTab(key = this.activeTab) {
        const scene = this.previzScene(key);
        if (scene) return scene;
        if (!this._previzBuilding) this._previzBuilding = {};
        if (this._previzBuilding[key]) return null;
        this._previzBuilding[key] = true;
        this.enterPreviz(key).finally(() => { delete this._previzBuilding[key]; });
        return null;
    },

    /**
     * Turn the current 3D tab into a scene. Whatever the tab is showing becomes
     * its first object, so the scene starts from the model already on screen.
     */
    async enterPreviz(key = this.activeTab) {
        if (this.previzScene(key)) return this.previzScene(key);
        const scene = S.makeScene();
        const frames = (this.allTabs[key] || []).filter((f) => this._frameIsModel(f));
        for (const frame of frames) {
            const item = S.makeModelItem(await this._previzSrcFor(frame), frame.name || frame.filename);
            item.name = S.uniqueName(scene, item.name);
            item.fromTab = true;             // replaced when the node sends new media
            scene.items.push(item);
        }
        this._setScene(key, scene);
        this._previzSelection = scene.items.length ? scene.items[0].id : null;
        // The scene first, so the frame change below shows it instead of racing
        // a second load against it.
        await this.previzChanged({ reload: true });
        this.applyTimelineBounds();
        this.setFrame(0);
        return scene;
    },

    /**
     * Open (or build) a scene node's previz tab and show it — what the node's
     * "Open in Image Viewer" button calls. The tab normally appears only once
     * the node has run; here it is made from the node itself, so a shot can be
     * built before anything is queued.
     */
    openPrevizForNode(node, { key, label, sceneData, renderName } = {}) {
        if (!key) return null;
        if (!this.allTabs[key]) {
            this.allTabs[key] = [];
            this.tabLabels[key] = label || key;
            if (node && node.id != null) this.tabSourceNodeIds[key] = node.id;
            if (!this.tabOrder.includes(key)) this.tabOrder.push(key);
            this._rebuildTabBar(null);
        } else if (node && node.id != null) {
            this.tabSourceNodeIds[key] = node.id;
        }
        if (renderName) {
            if (!this._previzRenderNames) this._previzRenderNames = {};
            this._previzRenderNames[key] = renderName;
        }
        this.previzAdoptSceneData(key, sceneData || "", { always: true });
        this.requestPanelOpen();
        this.switchTab(key);
        return this.previzScene(key);
    },

    /** What a scene item needs to find a model file again. */
    _srcOfFrame(frame) {
        if (!frame) return null;
        const src = { name: frame.name || frame.filename || "model", format: frame.format || null };
        if (frame.path) { src.path = frame.path; src.external = !!frame.external; }
        // A file dropped from the desktop lives on a blob: URL and ALSO carries
        // a made-up filename (see _frameForDroppedFile). Asking the server for
        // that name fetches nothing, which left an empty object with only its
        // gizmo on screen — the blob is the real source.
        else if (frame.url) src.url = frame.url;
        else if (frame.filename) {
            src.filename = frame.filename;
            src.subfolder = frame.subfolder || "";
            src.type = frame.type || "output";
        }
        return src;
    },

    /**
     * A source the scene can still find later. A blob: URL dies with the page,
     * so a dropped model is copied into ./input/3d first — where the Load 3D
     * node reads from too. The blob is kept when that fails, so the model at
     * least shows for this session.
     */
    async _previzSrcFor(frame) {
        const src = this._srcOfFrame(frame);
        if (!src || !src.url) return src;
        try {
            const res = await fetch(src.url);
            if (!res.ok) throw new Error(`fetch ${res.status}`);
            const blob = await res.blob();
            const name = this._basename(frame.name || frame.filename || "model.glb");
            const body = new FormData();
            body.append("image", new File([blob], name, { type: "application/octet-stream" }), name);
            body.append("subfolder", "3d");
            body.append("type", "input");
            body.append("overwrite", "true");
            const up = await api.fetchApi("/upload/image", { method: "POST", body });
            if (up.status !== 200) throw new Error(`upload ${up.status}`);
            const data = await up.json();
            return {
                name: src.name, format: src.format,
                filename: data.name, subfolder: data.subfolder || "3d",
                type: data.type || "input",
            };
        } catch (e) {
            console.warn("[ImageViewer] could not copy the dropped model into ./input/3d", e);
            return src;
        }
    },

    // ── Editing ──────────────────────────────────────────────────────────────

    /**
     * Push the scene into the view and the UI after any edit.
     * `reload` re-reconciles the three objects (an item was added or removed);
     * without it only the transforms are re-applied, which is what dragging the
     * gizmo or scrubbing the timeline needs.
     */
    previzChanged({ reload = false, persist = true, light = false } = {}) {
        const scene = this.previzScene();
        if (!scene) return Promise.resolve();
        const view = this._modelView();
        const done = reload ? view.setScene(scene, this.currentFrame || 0)
                            : (view.applyFrame(this.currentFrame || 0), Promise.resolve());
        // Adding, duplicating or deleting an item moves the selection; without
        // this the gizmo stayed on whatever was selected before, so dragging it
        // moved something other than the item the panel was showing.
        if (view.selected !== this._previzSelection) view.select(this._previzSelection);
        // `light` is for the middle of a drag: rebuilding the outliner on every
        // mouse move is a lot of DOM for something that hasn't changed.
        if (light) this._previzRefreshFields();
        else this._previzRenderPanel();
        this._previzRenderTicks();
        this.previzRefreshCurves();
        if (this.previzRefreshClips && !light) this.previzRefreshClips();
        if (persist) {
            this.previzPersist();
            this.queuePersistViewerState();
        }
        // The scatter brush follows an undo, another tab, a deleted scatter.
        if (view.scatterPainting && view.scatterPainting() && this._previzScatterPaintCheck) this._previzScatterPaintCheck();
        if (view.terrainBrushing && view.terrainBrushing() && this._previzTerrainBrushCheck) this._previzTerrainBrushCheck();
        if (view.terrainEroding && view.terrainEroding() && this._previzTerrainErodeCheck) this._previzTerrainErodeCheck();
        // Comp's SceneFile nodes reading this tab follow it live.
        if (this.compScenesChanged) this.compScenesChanged();
        return done;
    },

    /** Gizmo mode from a hotkey (W / E / R), and Q for the Select tool (no gizmo). */
    previzSetGizmoMode(mode) {
        if (!this.isPrevizTab()) return;
        const view = this._modelView();
        view.setGizmoMode(mode === "none" ? "select" : mode);
        this._previzRenderPanel();
    },

    /** Snapping on / off (imageViewer_view3dSnap.js). */
    previzToggleSnap() {
        if (!this.isPrevizTab()) return;
        this._modelView().toggleSnap();
    },

    /** The measure tool on / off (imageViewer_view3dMeasure.js). */
    previzToggleMeasure() {
        if (!this.isPrevizTab()) return;
        this._modelView().toggleMeasure();
    },

    previzToggleGizmoSpace() {
        if (!this.isPrevizTab()) return;
        const view = this._modelView();
        view.setGizmoSpace(view.gizmoSpace === "local" ? "world" : "local");
        this._previzRenderPanel();
    },

    /**
     * Select an item — or, with `add`, take it into the selection alongside
     * whatever is already there.
     *
     * One of them is the primary: it wears the gizmo, fills the transform
     * fields and draws its curves, and it is the one you clicked last. The
     * rest are along for what acts on a group of things — Group, Delete,
     * Duplicate.
     */
    previzSelect(id, { add = false } = {}) {
        // A part inside a model (its Skeleton, its Contents, a prim) is selected on top of this; any other pick ends it.
        this._olPart = null;
        if (this._model3d && this._model3d._atlasPicked) this._model3d.atlasPickView(null);
        const also = this._previzAlso || (this._previzAlso = new Set());
        if (!id) {
            also.clear();
            this._previzSelection = null;
        } else if (!add) {
            also.clear();
            this._previzSelection = id;
        } else if (this.previzIsSelected(id)) {
            // Shift-clicking something already in takes it out again.
            also.delete(id);
            if (this._previzSelection === id) {
                const rest = [...also];
                this._previzSelection = rest.length ? rest.pop() : null;
                if (this._previzSelection) also.delete(this._previzSelection);
            }
        } else {
            if (this._previzSelection) also.add(this._previzSelection);
            this._previzSelection = id;
        }
        if (this._model3d) {
            this._model3d.select(this._previzSelection);
            this._model3d.setAlsoSelected([...also]);
        }
        this._previzRenderPanel();
        this._previzRenderTicks();
        this.previzRefreshCurves();
    },

    previzIsSelected(id) {
        return !!id && (id === this._previzSelection || !!(this._previzAlso && this._previzAlso.has(id)));
    },

    /** Everything selected, the primary last — the order Group reads them in. */
    previzSelectedIds() {
        const also = [...(this._previzAlso || [])].filter((id) => S.itemById(this.previzScene(), id));
        return this._previzSelection ? [...also, this._previzSelection] : also;
    },

    previzSelectedItem() {
        return S.itemById(this.previzScene(), this._previzSelection);
    },

    /**
     * Rename an item. Names stay unique, the way the rest of the scene keeps
     * them — a clash becomes "Box 2" — and a blank name keeps the old one.
     * One undo step. Returns the name it got, or null if nothing changed.
     */
    previzRename(id, wanted) {
        const scene = this.previzScene();
        const item = S.itemById(scene, id);
        if (!item) return null;
        const text = String(wanted == null ? "" : wanted).trim();
        if (!text || text === item.name) { this._previzRenderPanel(); return null; }
        const refused = this._plRefusal ? this._plRefusal([item.id], "rename") : "";
        if (refused) { notice("info", "Not renamed", refused); this._previzRenderPanel(); return null; }
        const name = S.uniqueName(scene, text, item.id);
        this.previzSnapshot(`rename ${item.name}`);
        item.name = name;
        this.previzChanged();
        this.previzRefreshCurves();
        return name;
    },

    /** Edit a name in place in the outliner — the selected item's by default. `st` is the view whose row it is. */
    previzBeginRename(id = this._previzSelection, st = this) {
        const item = S.itemById(this.previzScene(), id);
        if (!item) return false;
        if (!this.previzIsSelected(id)) this.previzSelect(id);
        // Collapsed parents would hide the row being edited.
        let up = item.parent;
        while (up) {
            if (st._previzCollapsed) st._previzCollapsed.delete(up);
            up = (S.itemById(this.previzScene(), up) || {}).parent;
        }
        st._previzRenaming = { id, value: item.name, fresh: true };
        if (st === this && !this.isPanelDocked("previz")) this.setPanelDocked("previz", true);
        this._previzRenderPanel();
        return true;
    },

    /**
     * The name field over a row. It survives the tree being redrawn — which
     * playback does every frame — because what was typed is kept on
     * `_previzRenaming` and the field is put back on the new row.
     */
    _previzMountRename(row, nameEl, item, st = this) {
        const state = st._previzRenaming;
        const doc = row.ownerDocument;
        const input = doc.createElement("input");
        input.className = "previz-rename";
        input.value = state.value;
        input.spellcheck = false;
        row.draggable = false;
        nameEl.replaceWith(input);

        let done = false;
        const finish = (commit) => {
            if (done) return;
            done = true;
            st._previzRenaming = null;
            if (commit) this.previzRename(item.id, input.value);
            else this._previzRenderPanel();
        };
        state.input = input;
        const keep = () => {
            state.value = input.value;
            state.sel = [input.selectionStart, input.selectionEnd];
        };
        input.oninput = keep;
        input.onkeyup = keep;
        input.onselect = keep;
        input.addEventListener("keydown", (e) => {
            // Nothing typed here is a hotkey — not the viewer's (it skips
            // inputs already) and not ComfyUI's, which only sees the panel.
            e.stopPropagation();
            if (e.key === "Enter") { e.preventDefault(); finish(true); }
            else if (e.key === "Escape") { e.preventDefault(); finish(false); }
        });
        // A redraw removes the field, and a browser may call that a blur. Only
        // a blur that leaves this very field still the one being edited is
        // the user clicking away — a redraw has mounted a new one by then.
        input.onblur = () => {
            (doc.defaultView || window).setTimeout(() => {
                if (st._previzRenaming === state && state.input === input) finish(true);
            }, 0);
        };
        for (const type of ["click", "pointerdown", "mousedown", "dblclick"]) {
            input.addEventListener(type, (e) => e.stopPropagation());
        }
        const focus = () => {
            if (!input.isConnected) return;
            input.focus();
            if (state.fresh) { input.select(); state.fresh = false; keep(); }
            else if (state.sel) input.setSelectionRange(state.sel[0], state.sel[1]);
        };
        // After the row is in the document.
        (doc.defaultView || window).requestAnimationFrame(focus);
    },

    /** Everything in the scene, selected. */
    previzSelectAll() {
        const scene = this.previzScene();
        if (!scene) return;
        // What the eye hides is furniture or put away: Select all reaches what
        // the view shows - which keeps the hidden default camera out of it.
        const ids = (scene.items || []).filter((it) => it.visible !== false).map((it) => it.id);
        if (!ids.length) return;
        this._previzAlso = new Set(ids.slice(0, -1));
        this._previzSelection = ids[ids.length - 1];
        if (this._model3d) {
            this._model3d.select(this._previzSelection);
            this._model3d.setAlsoSelected([...this._previzAlso]);
        }
        this._previzRenderPanel();
        this._previzRenderTicks();
        this.previzRefreshCurves();
    },

    /** Show or hide the selection — all of it the same way, following the primary. */
    previzToggleVisibility(id = null) {
        const scene = this.previzScene();
        const ids = this._previzIdList(id);
        if (!scene || !ids.length) return;
        const lead = S.itemById(scene, ids[ids.length - 1]);
        const show = !!lead && lead.visible === false;
        this.previzSnapshot(show ? "show" : "hide");
        for (const one of ids) {
            const item = S.itemById(scene, one);
            if (item) item.visible = show;
        }
        this.previzChanged();
    },

    /** Look through the selected camera — or, looking through one, step back out. */
    previzLookThroughSelected() {
        const scene = this.previzScene();
        if (!scene) return;
        const now = this.previzLookingThrough();
        if (now) { this.previzLookThrough(now); return; }
        const item = this.previzSelectedItem();
        const cam = item && item.kind === "camera" ? item
            : (scene.items || []).find((it) => it.kind === "camera");
        if (cam) this.previzLookThrough(cam.id);
    },

    previzToggleAutokey() {
        this._previzAutokey = !this._previzAutokey;
        this._previzRenderPanel();
        return this._previzAutokey;
    },

    /** How new keys leave their frame: smooth, auto, linear or hold. */
    previzSetEase(ease) {
        this._previzEase = ease;
        const bar = this._previzKeyBar;
        if (bar && bar.ease) {
            bar.ease.value = ease;
            bar.ease.onchange();
        }
    },

    previzSetMaterialMode(mode) {
        const view = this._model3d;
        if (view) view.setMaterialMode(mode);
    },

    previzCycleMaterialMode() {
        const view = this._model3d;
        if (!view) return;
        // The raster modes; the tracer is picked on purpose, never cycled into.
        const modes = ["original", "original_wire", "clay", "clay_wire", "wireframe"];
        view.setMaterialMode(modes[(modes.indexOf(view.materialMode) + 1) % modes.length]);
    },

    previzToggleGrid() {
        const view = this._model3d;
        if (view) view.setGrid(!view.showGrid);
    },

    async previzAddModels(items) {
        const scene = this.previzScene();
        if (!scene || !items || !items.length) return 0;
        this.previzSnapshot(items.length > 1 ? "add models" : "add model");
        const wasEmpty = S.isEmptyScene(scene);
        let added = 0;
        for (const it of items) {
            const src = await this._previzSrcFor(it);
            if (!src || (!src.path && !src.filename && !src.url)) continue;
            const item = S.makeModelItem(src, src.name);
            item.name = S.uniqueName(scene, item.name);
            scene.items.push(item);
            this._previzSelection = item.id;
            this._previzFbxUnitMark(item, src, wasEmpty);
            added++;
        }
        if (!added) return 0;
        await this.previzChanged({ reload: true });
        this._previzFbxUnitsNow();
        // The first model in an empty scene is what the camera should frame.
        if (wasEmpty && this._model3d) this._model3d.resetView();
        return added;
    },

    /** An FBX says what its unit is: once it has loaded, one in centimetres is scaled to metres
     *  (previzFbxUnitMaybe) - from File > Import and from a drop alike. */
    _previzFbxUnitMark(item, src, wasEmpty) {
        const s = src || {};
        if (!/\.fbx$/i.test(String(s.path || s.filename || s.name || s.url || ""))
            && String(s.format || "").toLowerCase() !== "fbx") return;
        (this._previzUnitPending || (this._previzUnitPending = new Map())).set(item.id, wasEmpty);
    },

    /** The FBX models already loaded get their unit now; the rest when they load (onModelLoaded). */
    _previzFbxUnitsNow() {
        if (this._previzUnitPending) for (const id of [...this._previzUnitPending.keys()]) this.previzFbxUnitMaybe(id);
    },

    /**
     * A model just imported from an FBX in other units than the scene's metres (a Mixamo
     * download, a Maya file: centimetres) gets the scale that makes it metres, once, when
     * it has loaded: 1 cm units → scale 0.01. It is the item's own scale, so it shows in
     * the Channel Box and can be set back. Models already in a scene are never changed.
     */
    previzFbxUnitMaybe(itemId) {
        const pending = this._previzUnitPending;
        if (!pending || !pending.has(itemId)) return;
        const view = this._model3d;
        const entry = view && view._entries && view._entries.get(itemId);
        if (!entry || (!entry.object && !entry.error)) return;      // not loaded yet: onModelLoaded comes back
        const wasEmpty = pending.get(itemId);
        pending.delete(itemId);
        const scene = this.previzScene();
        const item = scene && S.itemById(scene, itemId);
        const usf = Number(entry.unitScaleFactor);
        const k = fbxMetreScale(usf);
        if (!item || k === 1 || !(item.scale || []).every((v) => v === 1)) return;
        item.scale = [k, k, k];
        this.previzChanged({ reload: false });
        if (wasEmpty && view.resetView) view.resetView();
        notice("info", `${item.name} scaled to metres`,
               `The file is in ${usf === 1 ? "centimetres" : `units of ${usf} cm`}: scale ${+k.toPrecision(6)} in the Channel Box makes it metres.`);
    },

    /**
     * Add a blocking shape: at the world origin, standing on the grid, its
     * pivot at the origin (scene3d's groundOffset). It used to land at the
     * orbit centre, which after Frame all is a model's middle - so it came in
     * floating above the grid.
     */
    async previzAddPrimitive(type) {
        const scene = this.previzScene();
        if (!scene) return null;
        this.previzSnapshot(`add ${type}`);
        const wasEmpty = S.isEmptyScene(scene);
        const item = S.makePrimitiveItem(type);
        item.name = S.uniqueName(scene, item.name);
        scene.items.push(item);
        this._previzSelection = item.id;
        await this.previzChanged({ reload: true });
        if (wasEmpty && this._model3d) this._model3d.resetView();
        return item;
    },

    /** A camera where the viewport is looking right now. */
    previzAddCamera() {
        const scene = this.previzScene();
        if (!scene) return null;
        this.previzSnapshot("add camera");
        const view = this._modelView();
        const at = view.viewTransform();
        const item = S.makeCameraItem(S.uniqueName(scene, "Camera"), {
            position: at.position, rotation: at.rotation, fov: at.fov,
        });
        scene.items.push(item);
        this._previzSelection = item.id;
        this.previzChanged({ reload: true });
        return item;
    },

    /**
     * Copy items (Ctrl+D): each with everything under it, one undo step for
     * the lot. Takes one id, several, or none for whatever is selected. A rig
     * control or rig group copies its whole character (imageViewer_sceneDuplicate.js),
     * and the copies are what is selected afterwards, so a move goes to them.
     * Answers the copies' top ids.
     */
    previzDuplicate(id = null, { snapshot = true, reload = true } = {}) {
        const scene = this.previzScene();
        if (!scene) return [];
        const ids = this._previzIdList(id);
        const tops = D.selectionTops(scene, ids);
        if (!tops.length) return [];
        if (snapshot) {
            const one = S.itemById(scene, tops[0]);
            this.previzSnapshot(tops.length > 1 ? `duplicate ${tops.length} items` : `duplicate ${one.name}`);
        }
        const primary = D.characterOf(scene, this._previzSelection);
        const done = D.duplicateBranches(scene, tops);
        // A folded branch (a rig) is folded in the copy too.
        const folded = this._previzCollapsed;
        if (folded) for (const [a, b] of done.map) if (folded.has(a)) folded.add(b);
        this._previzSelectCopies(done, primary);
        if (reload) this.previzChanged({ reload: true });
        return done.tops;
    },

    /** The copies selected, the primary's copy primary. */
    _previzSelectCopies(done, primary) {
        const first = done.map.get(primary) && done.tops.includes(done.map.get(primary))
            ? done.map.get(primary) : done.tops[done.tops.length - 1];
        this._previzSelection = first || null;
        if (!this._previzAlso) this._previzAlso = new Set();
        this._previzAlso.clear();
        for (const one of done.tops) if (one !== first) this._previzAlso.add(one);
    },

    /** One id, several, or the current selection — as a plain list of ids. */
    _previzIdList(id) {
        if (Array.isArray(id)) return id.filter(Boolean);
        if (id) return [id];
        return this.previzSelectedIds();
    },

    /**
     * Alt held as a gizmo drag starts (imageViewer_model3d.js): the drag moves
     * copies and the originals stay. The view moves what it already has while
     * the drag runs, so the copies are made when it ends - from where the
     * originals were taken - and the originals put back where they started.
     * One undo step with the drag.
     */
    previzAltDupStart() {
        const scene = this.previzScene();
        if (!scene) return false;
        const tops = D.selectionTops(scene, this.previzSelectedIds());
        if (!tops.length) return false;
        this.previzBeginDrag(tops.length > 1 ? `duplicate ${tops.length} items` : `duplicate ${S.itemById(scene, tops[0]).name}`);
        // Each top's state as the drag starts; what is under it does not move.
        this._previzAltDup = { tops, before: new Map(tops.map((id) => [id, JSON.stringify(S.itemById(scene, id))])) };
        return true;
    },

    /** The Alt drag ended: copies where the originals went, the originals back. Answers the copies' ids. */
    previzAltDupEnd() {
        const st = this._previzAltDup;
        this._previzAltDup = null;
        const scene = this.previzScene();
        if (!st || !scene) return [];
        const moved = st.tops.filter((id) => {
            const it = S.itemById(scene, id);
            return it && JSON.stringify(it) !== st.before.get(id);
        });
        // A press that moved nothing copies nothing.
        if (!moved.length) return [];
        const primary = D.characterOf(scene, this._previzSelection);
        const done = D.duplicateBranches(scene, st.tops);
        for (const id of st.tops) {
            const item = S.itemById(scene, id);
            const was = JSON.parse(st.before.get(id));
            for (const k of Object.keys(item)) delete item[k];
            Object.assign(item, was);
        }
        const folded = this._previzCollapsed;
        if (folded) for (const [a, b] of done.map) if (folded.has(a)) folded.add(b);
        this._previzSelectCopies(done, primary);
        return done.tops;
    },

    /**
     * Delete an item — a group takes what it holds with it.
     * Takes one id, several, or none for whatever is selected.
     */
    previzDelete(id = null) {
        const scene = this.previzScene();
        if (!scene) return;
        // A Skeleton, Contents or prim row is selected: Delete takes that out of the model, not the model.
        const part = this._olPart;
        if (part && this.previzDeletePart && part.model === this._previzSelection && S.itemById(scene, part.model)) {
            const want = id == null ? [] : Array.isArray(id) ? id : [id];
            if (!want.length || (want.length === 1 && want[0] === part.model)) { this.previzDeletePart(part); return; }
        }
        let ids = this._previzIdList(id);
        // A referenced item belongs to its file: it goes with its reference, not on its own.
        const refused = this._plRefusal ? this._plRefusal(ids, "delete") : "";
        if (refused) {
            ids = ids.filter((one) => !(S.itemById(scene, one) || {}).ref);
            notice("info", ids.length ? "Some were not deleted" : "Not deleted", refused);
        }
        const gone = new Set();
        for (const one of ids) {
            const item = S.itemById(scene, one);
            if (!item) continue;
            gone.add(item);
            for (const child of S.descendantsOf(scene, item.id)) gone.add(child);
        }
        if (!gone.size) return;
        const first = S.itemById(scene, ids[0]);
        const label = ids.length > 1 ? `delete ${ids.length} items`
            : (gone.size > 1 ? `delete ${first.name} and ${gone.size - 1} inside it`
                             : `delete ${first.name}`);
        this.previzSnapshot(label);
        // An object taken out of a USD model: the model shows that prim again.
        if (this._previzUsdShowTaken) this._previzUsdShowTaken(gone);
        scene.items = scene.items.filter((it) => !gone.has(it));
        L.pruneMembers(scene);
        // Constraints on what is left lose the targets that went.
        pruneConstraints(scene);
        if ([...gone].some((it) => it.id === scene.activeCamera)) scene.activeCamera = null;
        this._previzSelection = scene.items.length ? scene.items[0].id : null;
        if (this._previzAlso) this._previzAlso.clear();
        this.previzChanged({ reload: true });
        if (this._model3d) this._model3d.setActiveCamera(scene.activeCamera);
    },

    /**
     * Insert, as in Maya: the gizmo drags the pivot instead of the object.
     * It is a mode of the view, not of the scene, so it goes away with the tab.
     */
    previzTogglePivotMode(on) {
        this._previzPivotMode = on === undefined ? !this._previzPivotMode : !!on;
        const view = this._modelView();
        if (view.setPivotMode) view.setPivotMode(this._previzPivotMode);
        this._previzRenderPanel();
        return this._previzPivotMode;
    },

    /** Move an item's pivot without moving the item. */
    previzSetPivot(id, pivot) {
        const item = S.itemById(this.previzScene(), id);
        const view = this._modelView();
        if (!item || !view._pivotShiftLocal || !view.libs) return;
        const frame = Math.round(this.currentFrame || 0);
        const at = S.evaluateIn(this.previzScene(), item, frame);
        const { THREE } = view.libs;
        const now = at.pivot || [0, 0, 0];
        const e = new THREE.Vector3(pivot[0] - now[0], pivot[1] - now[1], pivot[2] - now[2]);
        this.previzApplyTransform(id, view._pivotShiftLocal(at, e), ["position", "pivot"]);
    },

    /** The pivot into the middle of the thing, which is where it usually wants
     *  to be — and nothing moves. */
    previzCentrePivot(id = null) {
        const view = this._modelView();
        if (!view.pivotCentre) return;
        const ids = this._previzIdList(id);
        if (!ids.length) return;
        this.previzSnapshot(ids.length > 1 ? `centre ${ids.length} pivots` : "centre pivot");
        for (const one of ids) {
            const next = view.pivotCentre(one);
            if (next) this.previzApplyTransform(one, next, ["position", "pivot"]);
        }
        this.previzChanged();
    },

    /** Look through camera `id` (null: the free camera) - set, never toggled. */
    previzLookThroughSet(id) {
        const scene = this.previzScene();
        if (!scene || (scene.activeCamera || null) === (id || null)) return;
        scene.activeCamera = id || null;
        if (this._model3d) this._model3d.setActiveCamera(scene.activeCamera);
        this.previzChanged();
    },

    /**
     * Look through camera `id` - or, looking through it already, step back out -
     * in the view one works in: the ACTIVE pane. The scene's camera (activeCamera)
     * is only the main perspective view's; another pane (Perspective 2-4, a flat
     * view) takes it as the pane menu's Look through does. Sebastian 2026-12-17:
     * the Outliner's button set the main view's camera while he looked at
     * another pane, so nothing happened.
     */
    previzLookThrough(id) {
        const scene = this.previzScene();
        if (!scene) return;
        const next = this.previzLookingThrough() === (id || null) ? null : (id || null);
        this.previzLookThroughHere(next);
    },

    /** The camera the active pane looks through (null: its own free camera). */
    previzLookingThrough() {
        const scene = this.previzScene();
        const view = this._model3d;
        if (view && view.paneActiveKind && view.paneThroughId && view.paneActiveKind() !== "persp") {
            const id = view.paneThroughId();
            const it = id && S.itemById(scene, id);
            return it && !it.view ? id : null;
        }
        return (scene && scene.activeCamera) || null;
    },

    /** Let the active pane look through camera `id` (null: its free camera) - set, never toggled. */
    previzLookThroughHere(id) {
        const view = this._model3d;
        if (view && view.paneActiveKind && view.paneLookThrough && view.paneActiveKind() !== "persp") {
            if (view.paneLookThrough(view._paneState().active, id || null)) {
                if (this._previzRenderPanel) this._previzRenderPanel();
                return;
            }
        }
        const scene = this.previzScene();
        if (!scene) return;
        scene.activeCamera = id || null;
        if (view) view.setActiveCamera(scene.activeCamera);
        this.previzChanged();
    },

    /**
     * Write a transform onto the selected item. A property that is already
     * animated — or autokey being on — puts a key at the current frame instead
     * of moving the item for the whole shot, which is what would silently undo
     * the animation.
     */
    previzApplyTransform(id, transform, props, { live = false, solo = false } = {}) {
        const scene = this.previzScene();
        const item = S.itemById(scene, id);
        if (!item) return;
        // One step per drag, taken as the drag starts; a typed-in number is an
        // edit of its own and gets its own step.
        if (live) this.previzBeginDrag(`move ${item.name}`);
        else if (!this._previzDragging) this.previzSnapshot(`move ${item.name}`);
        // A layer that does not show here would swallow the move: say so (throttled).
        if (this._previzLayerWarnUnseen) this._previzLayerWarnUnseen(S.activeLayerOf(scene));
        const frame = Math.round(this.currentFrame || 0);
        // Through the animation layers: what is keyed (or set) is what makes the
        // whole stack show `value` here (scene3d.setPose).
        const write = (target, prop, value) => {
            // A rig control takes no scale from the gizmo (the root's Scale row does it, uniformly).
            if (prop === "scale" && target.kind === "control") return;
            S.setPose(scene, target, prop, frame, value, { key: this._previzAutokey });
        };
        // Everything else that is selected comes along, by the same amount -
        // unless the move is solo: a view navigating its camera reports through
        // here too, and the selection must not tumble along with the view
        // (Sebastian 2026-11-22).
        // Anything inside a selected group is left out: its parent is already
        // carrying it, and moving both would move it twice.
        const others = solo ? [] : this.previzSelectedIds().filter((x) => x !== id);
        const carried = new Set();
        for (const one of [id, ...others]) {
            for (const child of S.descendantsOf(scene, one)) carried.add(child.id);
        }
        const movers = others.filter((x) => !carried.has(x)).map((x) => S.itemById(scene, x)).filter(Boolean);

        for (const prop of props || ["position", "rotation", "scale"]) {
            const value = transform[prop];
            if (value === undefined) continue;
            if (movers.length && Array.isArray(value) && prop !== "pivot") {
                const before = S.currentValue(scene, item, prop, frame);
                for (const other of movers) {
                    const ov = S.currentValue(scene, other, prop, frame);
                    // Scale is a ratio — adding it would make a small thing
                    // huge and a huge thing wrong.
                    const next = prop === "scale"
                        ? ov.map((v, i) => (before[i] ? v * (value[i] / before[i]) : v))
                        : ov.map((v, i) => v + (value[i] - before[i]));
                    write(other, prop, next);
                }
            }
            write(item, prop, value);
        }
        // Navigating through a camera with a look-at target moves the target too.
        if (Array.isArray(transform.aimTarget) && aimOn(item)) {
            AIM_PROPS.forEach((p, i) => write(item, p, transform.aimTarget[i]));
        }
        // The Rotate tool on a look-at camera turns its roll.
        if (Number.isFinite(transform.aimRoll) && aimOn(item)) write(item, ROLL_PROP, transform.aimRoll);
        // Mid-drag the scene only needs the numbers; the panel, the node widget
        // and the saved state catch up when the drag ends (onTransformEnd).
        if (live) this._previzRefreshFields();
        else this.previzChanged();
    },

    /**
     * Re-read the selection's numbers into the transform fields, without
     * rebuilding the panel — cheap enough to run on every mouse move while a
     * gizmo or the camera is being dragged.
     */
    _previzRefreshFields() {
        // The Channel Box only writes values into rows it already has, and
        // leaves alone the one being typed in.
        if (this._previzRenderChannels) this._previzRenderChannels();
        // The Anim Layers panel's weights at this frame.
        if (this._alRefreshValues) this._alRefreshValues();
    },

    /** Key every animatable property of the selection at the current frame. */
    /** Key everything selected — one key press, one step, however many items. */
    previzKeyAll(prop) {
        const scene = this.previzScene();
        const items = this.previzSelectedIds()
            .map((id) => S.itemById(scene, id)).filter(Boolean);
        if (!items.length) return;
        if (this.previzLayerRefuseLocked && this.previzLayerRefuseLocked()) return;
        this.previzSnapshot(prop ? `key ${prop}` : "key");
        const frame = Math.round(this.currentFrame || 0);
        for (const item of items) {
            const props = prop ? [prop] : (item.kind === "camera"
                ? ["position", "rotation", "fov", ...(aimOn(item) ? AIM_CHANNELS : [])]
                : item.kind === "control"
                    ? (item.control && item.control.type === "ik" ? ["position", "rotation", "ikfk"]
                        : item.control && item.control.type === "root" ? ["position", "rotation", "scale"] : ["position", "rotation"])
                    : ["position", "rotation", "scale"]);
            for (const p of props) {
                // What is on screen, keyed on the layer being edited.
                S.keyPose(scene, item, p, frame, S.currentValue(scene, item, p, frame), this._previzEase || "smooth");
            }
        }
        this.previzChanged();
    },

    previzDeleteKey() {
        const items = this.previzSelectedIds()
            .map((id) => S.itemById(this.previzScene(), id)).filter(Boolean);
        if (!items.length) return;
        if (this.previzLayerRefuseLocked && this.previzLayerRefuseLocked()) return;
        this.previzSnapshot("delete key");
        const frame = Math.round(this.currentFrame || 0);
        for (const item of items) S.removeKeyframe(item, frame);
        this.previzChanged();
    },

    /**
     * Show the shot's frame rate and length in the timeline's own fields.
     *
     * The previz panel used to carry a second pair, which then had to be kept
     * in step with the transport's — two places saying the same thing, and one
     * of them lying whenever the other was used. The timeline owns both now:
     * the fps box plays the shot AND sets its rate, and the frame counter at
     * the end of the slider is the last frame of the shot.
     */
    /**
     * The keying controls, in the transport beside the timeline.
     *
     * They used to sit at the foot of the previz panel, which put the thing
     * you press while watching the playhead a rail away from the playhead.
     * Built once and shown only while a 3D tab is up, since keying an image
     * means nothing.
     */
    previzEnsureKeyBar() {
        const host = this.container;
        if (!host || !host.querySelector) return null;
        if (this._previzKeyBar && this._previzKeyBar.bar.isConnected) return this._previzKeyBar;
        const transport = host.querySelector(".transport");
        if (!transport) return null;
        const doc = transport.ownerDocument;

        const bar = doc.createElement("div");
        bar.className = "previz-keybar";
        const button = (icon, fallback, title, run) => {
            const b = doc.createElement("button");
            b.className = "previz-keybtn sprite-icon";
            b.textContent = fallback;
            b.title = title;
            this._setIcon(b, icon);
            b.onclick = run;
            bar.append(b);
            return b;
        };
        // The same three buttons key a previz scene and the roto tool's shapes;
        // _keyBarAct sends each press to whichever is up (see keyBarSync).
        const key = button("icon-circle-plus", "+", "Key the selected item's transform here",
                           () => this._keyBarAct("key"));
        const del = button("icon-circle-x", "\u00d7", "Remove the key under the playhead",
                           () => this._keyBarAct("del"));
        const auto = button("icon-circle", "\u25cb", "Autokey: every move sets a key at this frame",
                            () => this._keyBarAct("auto"));
        const ease = doc.createElement("select");
        ease.className = "previz-sel previz-ease";
        for (const [v, label] of [["smooth", "Smooth"], ["auto", "Auto"], ["linear", "Linear"], ["hold", "Hold"]]) {
            ease.append(Object.assign(doc.createElement("option"), { value: v, textContent: label }));
        }
        ease.title = "How new keys leave their frame";
        ease.onchange = () => {
            if (this._keyBarContext() === "roto") { this._rotoApplyEase(ease.value); return; }
            if (this._keyBarContext() === "params") { this.paramAnimSetEase(ease.value); return; }
            this._previzEase = ease.value;
            // Re-ease the keys the selection has at this frame, so the menu
            // also works as "change the key I am standing on".
            const frame = Math.round(this.currentFrame || 0);
            for (const id of this.previzSelectedIds()) {
                const item = S.itemById(this.previzScene(), id);
                if (!item) continue;
                for (const prop of S.trackProps(item)) {
                    for (const k of S.track(item, prop)) if (k.f === frame) k.ease = ease.value;
                }
            }
            this.previzChanged();
        };
        bar.append(ease);

        const fps = transport.querySelector("#fps-in");
        transport.insertBefore(bar, fps || transport.firstChild);
        this._previzKeyBar = { bar, key, del, auto, ease };
        return this._previzKeyBar;
    },

    /**
     * Who the key bar is keying right now: a previz scene on a 3D tab, the
     * roto tool's shapes while that tool is on, the animatable node in an open
     * Parameters panel (ParamAnimMixin), or nothing (the bar hides).
     */
    _keyBarContext() {
        if (this.isPrevizTab && this.isPrevizTab() && this.previzScene && this.previzScene()) return "previz";
        if (this._toolState && this._toolState.active === "roto" && this._toolState.node && this._roto) return "roto";
        if (this.paramAnimNode && this.isPanelDocked && this.isPanelDocked("params") && this.paramAnimNode()) return "params";
        return null;
    },

    _keyBarAct(what) {
        const ctx = this._keyBarContext();
        if (ctx === "params") {
            // No Autokey here: an animated parameter keys itself when edited.
            if (what === "key") this.paramAnimKeyAll();
            else if (what === "del") this.paramAnimDeleteKeys();
        } else if (ctx === "roto") {
            if (what === "key") this._rotoSetKey();
            else if (what === "del") this._rotoDelKey();
            else this._roto.autokey = !this._roto.autokey;
        } else if (ctx === "previz") {
            if (what === "key") this.previzKeyAll();
            else if (what === "del") this.previzDeleteKey();
            else { this._previzAutokey = !this._previzAutokey; this._previzRenderPanel(); }
        }
        this.keyBarSync();
    },

    /** Show the key bar for whoever it keys, lit and titled for them. */
    keyBarSync() {
        const keys = this.previzEnsureKeyBar();
        if (!keys) return;
        const ctx = this._keyBarContext();
        keys.bar.style.display = ctx ? "flex" : "none";
        // The node's key ticks come and go with the bar.
        this.paramAnimRenderTicks?.();
        if (!ctx) return;
        const frame = Math.round(this.currentFrame || 0);
        keys.auto.style.display = ctx === "params" ? "none" : "";
        if (ctx === "params") {
            keys.key.title = `Key every animated parameter at frame ${frame}`;
            keys.del.title = `Remove this node's keys at frame ${frame}`;
            const ease = this._paramEase || "smooth";
            if (keys.ease.value !== ease) keys.ease.value = ease;
            return;
        }
        const roto = ctx === "roto";
        const auto = roto ? !!this._roto.autokey : !!this._previzAutokey;
        const what = roto ? "the selected shape" : "the selected item's transform";
        keys.key.title = `Key ${what} at frame ${frame}`;
        keys.del.title = roto ? `Remove the selected shape's key at frame ${frame}`
                              : "Remove the key under the playhead";
        keys.auto.classList.toggle("on", auto);
        keys.auto.title = auto ? "Autokey is on: every move sets a key at this frame"
                               : "Autokey: every move sets a key at this frame";
        const ease = (roto ? this._roto.ease : this._previzEase) || "smooth";
        if (keys.ease.value !== ease) keys.ease.value = ease;
    },

    previzSyncTimelineFields() {
        // Through the container, like every other reader of these two: the
        // popout moves the whole tree into another document and this still
        // finds them there.
        const host = this.container;
        if (!host || !host.querySelector) return;
        const scene = this.previzScene();
        const fpsEl = host.querySelector("#fps-in");
        const endEl = host.querySelector("#total-f");
        const doc = (endEl || fpsEl || host).ownerDocument;
        const previz = !!scene;
        if (fpsEl && previz && doc.activeElement !== fpsEl) fpsEl.value = String(scene.fps);
        // The keying controls belong to the same band as the timeline.
        this.keyBarSync();
        if (!endEl) return;
        // A plain readout everywhere else: the length of a clip or a batch is
        // what it is, and only a shot you are building can be told how long.
        endEl.readOnly = !previz;
        endEl.classList.toggle("editable", previz);
        endEl.title = previz ? "The shot's last frame — type to make it longer or shorter"
                             : "Last frame";
        if (previz && doc.activeElement !== endEl) endEl.value = String(Math.max(1, scene.length) - 1);
    },

    /**
     * Make room for a model's own animation.
     *
     * A clip used to play in real time, off to one side of the timeline. Now
     * the timeline scrubs it, so a 300-frame walk cycle in a 120-frame shot
     * would simply stop halfway. An untouched shot grows to fit it; one that
     * has been keyed, or whose length was set by hand, is left alone — the
     * length is then a decision, not a default.
     */
    previzFitClipLength(frames) {
        const scene = this.previzScene();
        if (!scene || !(frames > scene.length)) return;
        if (scene.lengthSet || S.isAnimatedScene(scene)) return;
        scene.length = Math.round(frames);
        this.applyTimelineBounds();
        this.previzSyncTimelineFields();
        this.previzChanged({ persist: true, light: true });
    },

    previzSetSceneField(field, value) {
        const scene = this.previzScene();
        if (!scene) return;
        this.previzSnapshot(field === "fps" ? "frame rate" : "shot length");
        if (field === "fps") scene.fps = Math.max(0.1, Number(value) || S.DEFAULT_FPS);
        if (field === "length") {
            scene.length = Math.max(1, Math.round(Number(value) || S.DEFAULT_LENGTH));
            scene.lengthSet = true;          // said out loud: don't grow it for me
            this.applyTimelineBounds();
        }
        this.previzChanged();
    },

    // ── Persistence ──────────────────────────────────────────────────────────

    /** Keep the scene on its Image Viewer 3D Scene node, so it travels with the graph. */
    previzPersist(key = this.activeTab) {
        const scene = this.previzScene(key);
        if (!scene) return;
        const nodeId = this.tabSourceNodeIds && this.tabSourceNodeIds[key];
        if (nodeId == null) return;
        try {
            const node = app.graph.getNodeById(nodeId);
            const widget = node && (node.widgets || []).find((w) => w && w.name === "scene_data");
            if (!widget) return;
            const json = S.serializeScene(scene);
            if (widget.value === json) return;
            widget.value = json;
            if (app.graph) app.graph.setDirtyCanvas(true, false);
        } catch (e) {
            console.warn("[ImageViewer] could not store the scene on its node", e);
        }
    },

    /**
     * Scene JSON a Image Viewer 3D Scene node sent with its tab. `always` makes the tab
     * a previz tab even when the scene is empty, which is what a freshly dropped
     * node needs: something to open the 3D view and its panel on.
     */
    previzAdoptSceneData(key, raw, { always = false, replace = false } = {}) {
        const incoming = S.parseScene(raw);
        const current = this.previzScene(key);
        // A world sent again is a new version of it: it replaces this one,
        // keeping what was selected if it is still there.
        if (replace && incoming.items.length) {
            if (current && this._model3d && this._model3d.walking && this.activeTab === key) {
                this._model3d.walkExit();
            }
            this._setScene(key, incoming);
            if (!incoming.items.some((i) => i.id === this._previzSelection)) {
                this._previzSelection = incoming.items[0].id;
            }
            return incoming;
        }
        // The node is the source of truth only when the viewer has nothing yet:
        // otherwise a re-run would throw away edits made since.
        if (current && current.items.length) return current;
        if (!incoming.items.length && !always) return current;
        this._setScene(key, incoming);
        this._previzSelection = incoming.items.length ? incoming.items[0].id : null;
        return incoming;
    },

    // ── Timeline ─────────────────────────────────────────────────────────────

    /**
     * Keyframe ticks for EVERY selected item (Sebastian 2026-12-17, issue #371:
     * not only the primary's), the whole scene's with nothing selected, on the
     * strip Roto also uses. A double-click deletes that frame's keys on all of them.
     */
    _previzRenderTicks() {
        const host = this.container && this.container.querySelector("#kf-ticks");
        if (!host) return;
        // The strip is shared with the Roto tool. Off a 3D tab, only ticks
        // this drew are taken down — Roto's are Roto's to manage.
        if (!this.isPrevizTab()) {
            if (host.dataset.owner === "previz") { host.innerHTML = ""; delete host.dataset.owner; }
            return;
        }
        const scene = this.previzScene();
        const items = this.previzSelectedIds().map((id) => S.itemById(scene, id)).filter(Boolean);
        const frames = items.length ? S.keyframesOfItems(items) : S.sceneKeyframes(scene);
        const bounds = this.getTimelineBounds();
        const span = Math.max(1, bounds.max - bounds.min);
        const cur = Math.round(this.currentFrame || 0);
        // The same ticks as drawn: only the current one changes. Drawing them again on
        // every frame took the tick from under a click, so a double-click never came.
        const sig = JSON.stringify([frames, bounds.min, bounds.max]);
        if (host.dataset.owner === "previz" && host._previzTickSig === sig) {
            for (const t of host.querySelectorAll(".kf-tick[data-frame]")) t.classList.toggle("cur", Number(t.dataset.frame) === cur);
            return;
        }
        host.dataset.owner = "previz";
        host._previzTickSig = sig;
        host.innerHTML = "";
        const doc = host.ownerDocument;
        for (const f of frames) {
            if (f < bounds.min || f > bounds.max) continue;
            const tick = doc.createElement("div");
            tick.className = "kf-tick" + (f === cur ? " cur" : "");
            tick.style.left = `${((f - bounds.min) / span) * 100}%`;
            tick.dataset.frame = String(f);
            tick.title = `Keyframe ${f} — click to go there, double-click to delete`;
            tick.onmousedown = (e) => { e.preventDefault(); e.stopPropagation(); this.setFrame(f); };
            host.appendChild(tick);
        }
        // The double-click is the strip's: its first press goes to the frame, which draws
        // the ticks again, so the second lands on a new tick and the tick's own handler
        // never hears it.
        host.ondblclick = (e) => {
            if (host.dataset.owner !== "previz") return;
            // The press and the release can land on different ticks (the strip was drawn
            // again between them), so the event may come to the strip itself: the tick
            // is then the one under the pointer.
            let t = e.target && e.target.closest ? e.target.closest(".kf-tick[data-frame]") : null;
            if (!t) {
                let best = 5;
                for (const c of host.querySelectorAll(".kf-tick[data-frame]")) {
                    const r = c.getBoundingClientRect();
                    const d = Math.abs((r.left + r.right) / 2 - e.clientX);
                    if (d <= best) { best = d; t = c; }
                }
            }
            if (!t) return;
            e.preventDefault(); e.stopPropagation();
            const sc = this.previzScene();
            const sel = this.previzSelectedIds().map((id) => S.itemById(sc, id)).filter(Boolean);
            if (!sel.length) return;
            for (const it of sel) S.removeKeyframe(it, Number(t.dataset.frame));
            this.previzChanged();
        };
    },

    // ── Panel ────────────────────────────────────────────────────────────────

    /**
     * Put the panel away. The body it built stays with it, so turning previz
     * back on picks up the outliner, the fields and the scroll position it had.
     */
    _previzHidePanel() {
        this._previzPanelOn = false;
        this._previzCloseAddMenu();
        this._previzRenaming = null;
        if (this._previzUI && this._previzUI.root) this._previzUI.root.style.display = "none";
        if (this.isPanelDocked("previz")) this.setPanelDocked("previz", false);
        // The Channel Box is the same scene's numbers, so it goes too.
        if (this._previzHideChannels) this._previzHideChannels();
        // Layers and the Character Picker too, to come back with the next 3D tab.
        if (this._plHide) this._plHide();
        // The matchmove guide and plate, the same way.
        if (this._mmHide) this._mmHide();
        // And the scene's animation layers.
        if (this._previzHideLayers) this._previzHideLayers();
        // And the Render panel.
        if (this._r3Hide) this._r3Hide();
        // The curves describe the same scene, so they go with it.
        if (this._previzHideCurves) this._previzHideCurves();
        if (this._previzHideClips) this._previzHideClips();
        // And the timeline's last-frame box goes back to being a readout.
        this.previzSyncTimelineFields();
    },

    /**
     * Fill the dock panel in.
     *
     * The panel element itself comes from the markup and is owned by the dock
     * (rail, width, title bar, dragging); previz only puts a body inside it, so
     * an undocked viewer takes the whole thing with it and nothing here needs
     * to know which window it ended up in.
     *
     * The first Outliner keeps its state on the viewer (st === this), so every
     * older caller of this._previzUI / this._previzCollapsed still reads it; the
     * build and the draw live in the factory (imageViewer_previzOutlinerInstance.js).
     */
    _previzBuildPanel() {
        const host = this.previzPanel;
        if (!host) return null;
        this._previzOutlinerRegisterMaker();
        if (!this._previzOutlinerInst || this._previzOutlinerInst.el !== host) {
            this._previzOutlinerInst = createOutlinerInstance(this, host, this, null);
            return this._previzUI;
        }
        return this._previzOutlinerInst.build();
    },

    /** Every further Outliner: a panel of its own, showing the same scene, with search, filter and folds of its own. */
    _previzOutlinerRegisterMaker() {
        if (!this._dockMakers || this._dockMakers().previz) return;
        this._dockMakers().previz = (v, id, saved) => {
            const doc = (v._dockRootEl && v._dockRootEl.ownerDocument)
                || (v.previzPanel && v.previzPanel.ownerDocument);
            if (!doc) return null;
            const host = doc.createElement("div");
            host.className = "previz-panel";
            return createOutlinerInstance(v, host, {}, saved);
        };
    },

    /**
     * The "+" menu: a model, a camera, or a shape to block the scene out.
     *
     * It hangs off .main-area rather than the panel because the panel clips its
     * own overflow, and it is built on demand so the listeners that close it
     * come from whichever document the viewer is living in.
     */
    /**
     * The panel's menus — the "+" list, and an item's right-click list.
     *
     * Hung off .panel-container rather than the panel: a panel clips its own
     * overflow, and it can be docked anywhere, including the bottom rail. The
     * container is the one element that is always an ancestor and is already
     * positioned, so the arithmetic below works from wherever the panel is.
     */
    _previzMenuHost() {
        const p = this.previzPanel;
        if (!p) return null;
        return p.closest(".panel-container") || p.closest(".main-area") || p.parentNode;
    },

    /**
     * Put `entries` on screen at (x, y) in client coordinates.
     * An entry is { label, run, disabled }, the string "-" for a separator, or { head } for a heading.
     * `anchor`, when given, is the button that opened it: a press on it closes
     * the menu rather than immediately reopening it.
     */
    _previzOpenMenu(entries, x, y, anchor = null) {
        this._previzCloseAddMenu();
        const host = this._previzMenuHost();
        if (!host) return null;
        const doc = host.ownerDocument;

        const menu = doc.createElement("div");
        menu.className = "previz-menu";
        // An entry with `sub` (a list of entries) is a submenu: it opens beside its row, on hover or a click.
        const fill = (box, list) => {
            for (let e of list) {
                // A submenu given as a function is made when its menu opens (the Mesh menu's).
                // (Only on an entry object: "-".sub is String.prototype.sub, which made every separator an empty row.)
                if (e && typeof e === "object" && typeof e.sub === "function") e = { ...e, sub: e.sub() || [] };
                if (e === "-") {
                    box.append(Object.assign(doc.createElement("div"), { className: "previz-menu-sep" }));
                    continue;
                }
                if (e && e.head !== undefined) {
                    box.append(Object.assign(doc.createElement("div"), { className: "previz-menu-head", textContent: e.head }));
                    continue;
                }
                const b = doc.createElement("button");
                b.className = "previz-menu-item";
                b.textContent = e.label;
                if (e.title) b.title = e.title;
                // Its key at the row's right: `cmd` names a keymap action (so a key the user
                // rebound shows), `keys` is one written out (Shift+1, which goes by the key's place).
                const keyLabel = e.keys || (e.cmd ? viewerActionKeyLabel(e.cmd) : "");
                if (keyLabel && !Array.isArray(e.sub)) b.dataset.key = keyLabel;
                if (!Array.isArray(e.sub)) {
                    b.addEventListener("mouseenter", () => {
                        for (const o of box.querySelectorAll(":scope > .previz-menu-subwrap.open")) o.classList.remove("open");
                    });
                }
                if (Array.isArray(e.sub)) {
                    const wrap = doc.createElement("div");
                    wrap.className = "previz-menu-subwrap";
                    b.classList.add("has-sub");
                    const sub = doc.createElement("div");
                    sub.className = "previz-menu previz-submenu";
                    fill(sub, e.sub);
                    const open = () => {
                        for (const o of box.querySelectorAll(":scope > .previz-menu-subwrap.open")) if (o !== wrap) o.classList.remove("open");
                        wrap.classList.add("open");
                        // Beside the row, on the side with room; pulled up if it would run past the bottom.
                        sub.classList.remove("left");
                        sub.style.top = "";
                        const h = host.getBoundingClientRect();
                        // A long list (no submenus of its own) scrolls within the viewer's height.
                        if (!sub.querySelector(":scope > .previz-menu-subwrap")) {
                            sub.style.maxHeight = "";
                            if (sub.scrollHeight > h.height - 20) { sub.style.maxHeight = `${Math.max(120, h.height - 20)}px`; sub.classList.add("scroll"); }
                        }
                        const r = sub.getBoundingClientRect();
                        if (r.right > h.right - 4) sub.classList.add("left");
                        if (r.bottom > h.bottom - 12) sub.style.top = `${Math.max(h.top + 4 - wrap.getBoundingClientRect().top, Math.min(0, h.bottom - 12 - r.bottom))}px`;
                    };
                    wrap.addEventListener("mouseenter", open);
                    b.onclick = (ev) => { ev.stopPropagation(); open(); };
                    wrap.append(b, sub);
                    box.append(wrap);
                    continue;
                }
                // An entry that cannot run now still answers a click: it says why, so nothing is silent.
                if (e.disabled) {
                    b.classList.add("off");
                    b.setAttribute("aria-disabled", "true");
                    b.onclick = () => {
                        this._previzCloseAddMenu();
                        notice("info", `${e.label.trim().replace(/^\u2713\s*/, "").replace(/\u2026$/, "")} is not available`, e.title || "Not for what is selected.");
                    };
                    box.append(b);
                    continue;
                }
                b.onclick = () => {
                    this._previzCloseAddMenu();
                    // A command that fails says so, instead of nothing happening.
                    Promise.resolve().then(() => e.run()).catch((err) => {
                        console.error(`[ImageViewer] ${e.label}:`, err);
                        notice("error", `${e.label.replace(/\u2026$/, "")} did not work`, String((err && err.message) || err));
                    });
                };
                box.append(b);
            }
        };
        fill(menu, entries);
        host.appendChild(menu);

        // Where it was asked for, then pulled back inside the viewer.
        const h = host.getBoundingClientRect();
        menu.style.left = `${x - h.left}px`;
        menu.style.top  = `${y - h.top}px`;
        // A long list (no submenus, which a scrolling box would clip) scrolls within the viewer's height.
        if (!menu.querySelector(":scope > .previz-menu-subwrap") && menu.scrollHeight > h.height - 20) {
            menu.style.maxHeight = `${Math.max(120, h.height - 20)}px`;
            menu.classList.add("scroll");
        }
        const m = menu.getBoundingClientRect();
        // (A little short of the edge: the viewer's resize strip lies over its last pixels.)
        if (m.bottom > h.bottom - 12) menu.style.top  = `${Math.max(0, y - h.top - m.height)}px`;
        if (m.right  > h.right)  menu.style.left = `${Math.max(0, h.width - m.width - 4)}px`;

        // composedPath, because a listener on the document sees every event from
        // inside the shadow root retargeted to the host element.
        this._previzAddMenu = menu;
        this._previzAddMenuAway = (ev) => {
            if (ev.type === "keydown") { if (ev.key === "Escape") this._previzCloseAddMenu(); return; }
            const path = ev.composedPath ? ev.composedPath() : [];
            if (path.includes(menu) || (anchor && path.includes(anchor))) return;
            this._previzCloseAddMenu();
        };
        // Kept, rather than read back off the menu later: undocking moves the
        // menu into another document, and the listeners stay on this one.
        this._previzAddMenuDoc = doc;
        doc.addEventListener("pointerdown", this._previzAddMenuAway, true);
        doc.addEventListener("keydown", this._previzAddMenuAway, true);
        return menu;
    },

    /** What changes an item without adding or removing anything. */
    _previzToggleEditMenu(anchor) {
        if (this._previzAddMenu) { this._previzCloseAddMenu(); return; }
        const a = anchor.getBoundingClientRect();
        this._previzOpenMenu(this._previzEditMenuEntries(), a.left, a.bottom + 2, anchor);
    },

    _previzEditMenuEntries() {
        const ids = this.previzSelectedIds();
        const frozen = this._previzFreezable(ids);
        return [
            { label: "Centre Pivot", cmd: "PrevizCentrePivot", disabled: !ids.length, run: () => this.previzCentrePivot() },
            { label: (this._previzPivotMode ? "\u2713 " : "") + "Move Pivot", cmd: "PivotMode",
              disabled: !ids.length && !this._previzPivotMode, run: () => this.previzTogglePivotMode() },
            "-",
            { label: "Freeze Transformations", cmd: "PrevizFreeze", disabled: !frozen.ok.length,
              run: () => this.previzFreezeTransforms() },
        ];
    },

    /**
     * Which of `ids` can be frozen, and why the rest can't. A camera's
     * transform IS where it looks from, and an animated channel would need
     * every key rewritten — both are refused, as Maya refuses the second.
     */
    _previzFreezable(ids) {
        const scene = this.previzScene();
        const ok = [], skipped = [];
        for (const id of ids) {
            const item = S.itemById(scene, id);
            if (!item) continue;
            if (item.kind === "camera") { skipped.push([item, "a camera"]); continue; }
            if (["position", "rotation", "scale", "pivot"].some((p) => S.isAnimated(item, p))) {
                skipped.push([item, "animated"]);
                continue;
            }
            ok.push(item);
        }
        return { ok, skipped };
    },

    /**
     * Freeze Transformations: the item stays exactly where it is, and its
     * translate, rotate and scale go back to 0, 0 and 1.
     *
     * The transform they held moves into the item's `offset` (see scene3d),
     * under everything, so geometry and children keep their place. The pivot
     * stays where it was in the world, as Maya keeps it.
     */
    previzFreezeTransforms(ids = null) {
        const view = this._modelView();
        if (!view || !view.libs || !view._rotScale) return 0;
        const { THREE } = view.libs;
        const list = ids ? this._previzIdList(ids) : this.previzSelectedIds();
        const { ok, skipped } = this._previzFreezable(list);
        if (!ok.length) {
            if (skipped.length && view._setStatus) {
                view._setStatus("Nothing to freeze: " + skipped.map(([it, why]) => `${it.name} is ${why}`).join(", ") + ".");
                (this._viewerWindow()).setTimeout(() => view._setStatus(""), 3000);
            }
            return 0;
        }
        this.previzSnapshot(ok.length > 1 ? `freeze ${ok.length} items` : `freeze ${ok[0].name}`);
        const frame = Math.round(this.currentFrame || 0);
        for (const item of ok) {
            const at = S.evaluateIn(this.previzScene(), item, frame);
            const pv = at.pivot || [0, 0, 0];
            // T(position + pivot) · R · S · T(-pivot): the local matrix the
            // channels stand for, now handed to the offset.
            const local = new THREE.Matrix4()
                .makeTranslation(at.position[0] + pv[0], at.position[1] + pv[1], at.position[2] + pv[2])
                .multiply(view._rotScale(at))
                .multiply(new THREE.Matrix4().makeTranslation(-pv[0], -pv[1], -pv[2]));
            const before = new THREE.Matrix4();
            const off = S.offsetOf(item);
            if (off) before.fromArray(off);
            const next = local.multiply(before).toArray().map((v) => (Math.abs(v) < 1e-12 ? 0 : v));
            item.offset = next;
            // The pivot keeps its place in the world: with no rotation or
            // scale left, the pivot's space is the parent's.
            item.pivot = [at.position[0] + pv[0], at.position[1] + pv[1], at.position[2] + pv[2]];
            item.position = [0, 0, 0];
            item.rotation = [0, 0, 0];
            item.scale = [1, 1, 1];
        }
        this.previzChanged();
        if (skipped.length && view._setStatus) {
            view._setStatus("Not frozen: " + skipped.map(([it, why]) => `${it.name} (${why})`).join(", ") + ".");
            (this._viewerWindow()).setTimeout(() => view._setStatus(""), 3000);
        }
        return ok.length;
    },

    /**
     * Files dropped on the Outliner go into the scene - the same payload the
     * Edit panel and the viewport take (rows of the file browser, history
     * thumbs): a model as a model, a picture as an image plane.
     */
    _previzBindDrops(host) {
        if (!host || host._imageViewerDrops) return;
        host._imageViewerDrops = true;
        const TYPE = "application/x-imageviewer-history";
        const carries = (e) => !this._previzDragItem && e.dataTransfer
            && [...(e.dataTransfer.types || [])].includes(TYPE);
        host.addEventListener("dragover", (e) => {
            if (!carries(e)) return;
            e.preventDefault();
            try { e.dataTransfer.dropEffect = "copy"; } catch (_) {}
        });
        host.addEventListener("drop", (e) => {
            if (!carries(e)) return;
            e.preventDefault();
            e.stopPropagation();
            let payload = null;
            try { payload = JSON.parse(e.dataTransfer.getData(TYPE)); } catch (_) {}
            this.previzAddDropped((payload && payload.items) || []);
        });
    },

    /**
     * Put dropped files into the scene; says what it left out (Sebastian
     * 2026-11-12): a model, a splat or a 3D file is imported as File > Import
     * Model does it, a picture or a film becomes an image plane with it as
     * the texture, shaped to it. History items that only name a ComfyUI file
     * (filename / subfolder / type) come in as they are; a desktop file the
     * History holds on a blob: URL is copied into ./input/3d first, so the
     * scene can find it after a reload. A sequence comes in as a plate that
     * plays with the timeline (imageViewer_view3dVideoPlane.js). One undo step
     * for the lot.
     */
    async previzAddDropped(items) {
        const scene = this.previzScene();
        if (!scene) return 0;
        const list = (items || []).filter(Boolean);
        const usable = (it) => !!(it.path || it.filename || it.url);
        const models = list.filter((it) => usable(it) && this._frameIsModel(it));
        const planes = list.filter((it) => usable(it) && !this._frameIsModel(it)
            && it.kind !== "audio");
        if (models.length || planes.length) {
            const n = models.length + planes.length;
            this.previzSnapshot(n > 1 ? `add ${n} items` : (models.length ? "add model" : "add image plane"));
        }
        const wasEmpty = S.isEmptyScene(scene);
        let added = 0, last = null;
        for (const it of models) {
            const src = await this._previzSrcFor(it);
            if (!src || (!src.path && !src.filename && !src.url)) continue;
            const item = S.makeModelItem(src, src.name);
            item.name = S.uniqueName(scene, item.name);
            scene.items.push(item);
            this._previzFbxUnitMark(item, src, wasEmpty);
            last = item; added++;
        }
        const view = this._modelView();
        // Sized to the scene: the grid's power of ten after Frame all (100 beside
        // a character in centimetres), never below a unit - framing one small
        // plane puts the grid at 0.1, and the next plane would shrink with it.
        const size = Math.max(1, (view && Number(view._gridAutoScale)) || 1);
        for (const it of planes) {
            // A numbered sequence plays on the plane: a plate, read frame by frame (one frame names it).
            const src = it.isSequence && it.path ? { path: it.path, kind: "plate" }
                : it.url && !it.path ? await this._previzSrcFor(it) : this._srcOfFrame(it);
            if (!src || (!src.path && !src.filename && !src.url)) continue;
            if (src.kind !== "plate" && this._frameIsVideo(it)) src.kind = "video";
            const name = it.filename || it.name || (it.path ? this._basename(it.path) : "") || "Image plane";
            src.name = src.name || name;
            const item = S.makeImagePlaneItem(src, S.uniqueName(scene, this._basename(name)));
            // At the origin standing on the grid, pivot at its foot; several side by side.
            item.position = this._previzPlaneSpot(scene, size);
            item.scale = [size, size, size];
            scene.items.push(item);
            last = item; added++;
        }
        if (last) this._previzSelection = last.id;
        if (added) {
            await this.previzChanged({ reload: true });
            this._previzFbxUnitsNow();
            if (wasEmpty && this._model3d) this._model3d.resetView();
        }
        const left = list.length - added;
        if (left > 0) {
            notice("warn", "Not everything was added",
                   `${left} item${left === 1 ? "" : "s"} left out: a scene takes models, splats, pictures and films.`);
        }
        return added;
    },

    /**
     * Where the next image plane stands: the world origin, or - when a plane
     * stands there already - the next free place along +X, two plane heights
     * apart, on the grid (y 0: its pivot is its foot). Only top-level planes
     * count; one parented to a camera is a backplate somewhere else.
     */
    _previzPlaneSpot(scene, size = 1) {
        const taken = (x) => scene.items.some((i) => i.kind === "imageplane" && !i.parent
            && Array.isArray(i.position) && Math.abs(i.position[0] - x) < size
            && Math.abs(i.position[1]) < size && Math.abs(i.position[2]) < size);
        let k = 0;
        while (taken(k * 2 * size) && k < 1000) k++;
        return [k * 2 * size, 0, 0];
    },

    /** Everything that puts something INTO the scene, under one button. */
    _previzToggleAddMenu(anchor) {
        if (this._previzAddMenu) { this._previzCloseAddMenu(); return; }
        const a = anchor.getBoundingClientRect();
        this._previzOpenMenu(this._previzAddMenuEntries(), a.left, a.bottom + 2, anchor);
    },

    _previzAddMenuEntries() {
        const entries = [
            // Models come in through File > Import… (Sebastian 2026-11-12).
            { label: "Camera", cmd: "PrevizAddCamera", run: () => this.previzAddCamera() },
            { label: "Image plane\u2026", cmd: "PrevizAddImagePlane", run: () => this.previzAddImagePlane() },
            { label: "Group", cmd: "PrevizAddGroup", run: () => this.previzAddGroup() },
            { label: "Locator", cmd: "PrevizAddLocator", run: () => this.previzAddLocator() },
            "-",
        ];
        for (const spec of S.PRIMITIVES) {
            entries.push({ label: spec.label, cmd: `PrevizAdd${spec.label}`, run: () => this.previzAddPrimitive(spec.type) });
        }
        entries.push("-");
        // Lights (imageViewer_worldData.js LIGHT_TYPES): plain three.js lights, so a path tracer can read them too.
        if (this._previzLightMenuEntries) entries.push({ label: "Light", sub: this._previzLightMenuEntries() });
        // The world items as one submenu; opening and referencing scenes is File's.
        entries.push({ label: "World", sub: this._previzWorldMenuEntries().map((e) => ({ ...e, label: e.label.replace(/^World: /, "") })) });
        return entries;
    },

    /** The Outliner's right-click on empty space: Create ▸ and Import…. */
    _previzOutlinerSpaceMenuEntries() {
        return [
            { label: "Create", sub: this._previzAddMenuEntries() },
            { label: "Import\u2026", cmd: "PrevizAddModel", run: () => this.previzImportModel() },
        ];
    },

    /** ...and everything that takes something OUT of it. */
    _previzToggleExportMenu(anchor) {
        if (this._previzAddMenu) { this._previzCloseAddMenu(); return; }
        const a = anchor.getBoundingClientRect();
        this._previzOpenMenu([
            { label: "Save scene", run: () => this.previzSaveScene() },
            { label: "Save scene as new version…", run: () => this.previzSaveScene(true) },
            { label: "Save scene as\u2026", run: () => this.previzSaveSceneFile() },
            "-",
            { label: "Render\u2026", run: () => this.previzRenderDialog() },
        ], a.left, a.bottom + 2, anchor);
    },

    /**
     * Empty the scene and start again.
     *
     * Not a question: it is one undo step like any other, and asking "are you
     * sure" about something Ctrl+Z takes back is noise.
     */
    previzNewScene() {
        const scene = this.previzScene();
        if (!scene) return;
        this.previzSnapshot("new scene");
        scene.items = [];
        S.seedDefaultCameras(scene);        // a new scene keeps its view cameras
        scene.activeCamera = null;
        delete scene.displayLayers;
        delete scene.selectionSets;
        delete scene.references;
        this._previzSelection = null;
        if (this._previzCollapsed) this._previzCollapsed.clear();
        this.previzChanged({ reload: true });
    },

    /**
     * Right-click on a row in the outliner.
     *
     * A row that is part of the current selection keeps it, so a menu opened
     * on one of five acts on all five; a row outside it selects itself first,
     * because acting on something you cannot see selected is a nasty surprise.
     */
    _previzItemMenu(id, ev, st = this) {
        ev.preventDefault();
        ev.stopPropagation();
        if (!this.previzIsSelected(id)) this.previzSelect(id);
        const item = S.itemById(this.previzScene(), id);
        if (!item) return;
        const ids = this.previzSelectedIds();
        const many = ids.length > 1;
        const count = `${ids.length} items`;
        this._previzOpenMenu([
            { label: "Rename", disabled: many, run: () => this.previzBeginRename(id, st) },
            { label: "Select hierarchy", run: () => this.previzSelectHierarchy() },
            "-",
            { label: many ? `Group ${count}` : "Group", run: () => this.previzGroupSelection() },
            "-",
            { label: many ? `Duplicate ${count}` : "Duplicate", run: () => this.previzDuplicate(ids) },
            { label: many ? `Delete ${count}` : "Delete", run: () => this.previzDelete(ids) },
            ...this._previzShadeMenuEntries(ids),
            ...this._previzUsdMenuEntries(ids),
        ], ev.clientX, ev.clientY);
    },

    /**
     * Put everything selected into a new group.
     *
     * The group is made at the origin with no transform of its own, so nothing
     * moves: each item keeps the local numbers it had, and they are now read
     * against a parent that is the identity. Anything whose own parent is also
     * in the selection is left where it is — it is already coming along.
     */
    previzGroupSelection() {
        const scene = this.previzScene();
        const ids = this.previzSelectedIds();
        if (!scene || !ids.length) return null;
        // A rig control stands for its character; anything already inside a
        // selected item comes along with it (imageViewer_sceneDuplicate.js).
        const tops = D.selectionTops(scene, ids);
        if (!tops.length) return null;
        this.previzSnapshot(tops.length > 1 ? `group ${tops.length} items` : "group");
        const group = S.makeGroupItem(S.uniqueName(scene, "Group"));
        // Where the group lands in the tree: with the items it takes in, when
        // they share a parent, so grouping inside a set stays inside that set.
        const parents = new Set(tops.map((id) => S.itemById(scene, id).parent || null));
        group.parent = parents.size === 1 ? [...parents][0] : null;
        scene.items.push(group);
        for (const id of tops) {
            // The group sits at the identity, so only an item coming from a
            // different parent has anything to make up.
            this._previzKeepWorld(scene, id, group.id);
            S.setParent(scene, id, group.id);
        }
        this._previzSelection = group.id;
        if (this._previzAlso) this._previzAlso.clear();
        this.previzChanged({ reload: true });
        return group;
    },

    _previzCloseAddMenu() {
        if (!this._previzAddMenu) return;
        const doc = this._previzAddMenuDoc;
        doc.removeEventListener("pointerdown", this._previzAddMenuAway, true);
        doc.removeEventListener("keydown", this._previzAddMenuAway, true);
        this._previzAddMenu.remove();
        this._previzAddMenu = null;
        this._previzAddMenuAway = null;
        this._previzAddMenuDoc = null;
    },

    _previzRenderPanel() {
        // Registered even while the panel is put away, so the dock's + menu offers another Outliner.
        this._previzOutlinerRegisterMaker();
        if (!this.isPrevizTab()) { this._previzHidePanel(); return; }
        const ui = (this._previzUI && this._previzUI.root && this._previzUI.root.isConnected)
            ? this._previzUI : this._previzBuildPanel();
        if (!ui) return;
        ui.root.style.display = "flex";
        const world = this.previzHasWorld();
        if (ui.walkBtn) {
            ui.walkBtn.style.display = this.previzCanMove() ? "" : "none";
            ui.noteBtn.style.display = world ? "" : "none";
            ui.matchBtn.style.display = world ? "" : "none";
            ui.walkBtn.classList.toggle("active", !!(this._model3d && this._model3d.walking));
        }
        // The menu bar's World menu is lit while an Atlas world is open.
        if (this._previzMenuBarSync) this._previzMenuBarSync();
        // Previz coming on is what opens the panel. After that the dock owns
        // it, so one put away by hand stays away — and stays undrawn, which is
        // worth having while playback calls through here every frame.
        if (!this._previzPanelOn) {
            this._previzPanelOn = true;
            this.setPanelDocked("previz", true);
            // The Parameters panel, which is the Channel Box on a 3D tab.
            this.setPanelDocked("params", true);
            if (this._plRestore) this._plRestore();
            if (this._mmRestore) this._mmRestore();
            if (this._r3Restore) this._r3Restore();
        }
        // Before the early return below: the timeline's fields and the keying
        // buttons belong to the tab, and a previz panel put away by hand must
        // not take them with it.
        this.previzSyncTimelineFields();
        // The Channel Box: the Parameters panel's body on a 3D tab, open or shut with it.
        if (this._previzRenderChannels) this._previzRenderChannels();
        // Layers and the picker, each open or shut on its own; references are looked at.
        if (this._plRender) this._plRender();
        if (this._pkRender) this._pkRender();
        if (this._plMaybeCheck) this._plMaybeCheck();
        // So is Anim Layers (imageViewer_animLayersPanel.js).
        if (this._alRender) this._alRender();
        // And the Render panels (imageViewer_previzRenderPanel.js).
        if (this._r3Refresh) this._r3Refresh();
        // Every further Outliner in front draws its own view of the same scene, whether or not the first is up.
        if (this._dockInstancesOf) {
            for (const { inst } of this._dockInstancesOf("previz")) inst.refresh();
        }
        if (!this.isPanelDocked("previz")) return;

        this._previzRefreshUndoButtons();

        // Outliner: the tree as the search and the filter have it (imageViewer_previzOutlinerInstance.js).
        if (this._previzOutlinerInst) this._previzOutlinerInst.refresh();
    },


    _previzClearDropMarks(ui = this._previzUI) {
        if (!ui || !ui.list) return;
        ui.list.querySelectorAll(".drop-into, .drop-before, .drop-after")
            .forEach((n) => n.classList.remove("drop-into", "drop-before", "drop-after"));
        ui.list.classList.remove("drop-into");
    },

    /**
     * Where a drop over `row` would put things: the top quarter of a row is
     * "above it", the bottom quarter "below it", and the middle "inside it" —
     * the three places an outliner offers. Below a row whose children are
     * showing means first among them, which is where the line is drawn.
     * Null when the drop would put something inside itself.
     */
    _previzDropFor(row, item, e, scene, st = this) {
        const ids = this._previzDragIds();
        if (!ids.length || ids.includes(item.id)) return null;
        const r = row.getBoundingClientRect();
        const y = (e.clientY - r.top) / Math.max(1, r.height);
        const parent = item.parent || null;
        const siblings = S.childrenOf(scene, parent);
        const kids = S.childrenOf(scene, item.id);
        const open = kids.length && !(st._previzCollapsed && st._previzCollapsed.has(item.id));
        let drop;
        if (y < 0.25) drop = { zone: "before", parent, before: item.id };
        else if (y > 0.75) {
            drop = open
                ? { zone: "after", parent: item.id, before: kids[0].id }
                : { zone: "after", parent, before: (siblings[siblings.indexOf(item) + 1] || {}).id || null };
        } else drop = { zone: "into", parent: item.id, before: null };
        return ids.every((id) => S.canParent(scene, id, drop.parent)) ? drop : null;
    },

    /** What a drag carries: the selection's top items, in outliner order. */
    _previzDragIds() {
        const scene = this.previzScene();
        const lead = this._previzDragItem;
        if (!scene || !lead) return [];
        const picked = this.previzIsSelected(lead) ? new Set(this.previzSelectedIds()) : new Set([lead]);
        // Something whose parent is also being dragged is already coming along.
        const inside = new Set();
        for (const id of picked) for (const d of S.descendantsOf(scene, id)) inside.add(d.id);
        return scene.items.map((it) => it.id).filter((id) => picked.has(id) && !inside.has(id));
    },

    /**
     * Move items to `parentId` (null: the top), just before `beforeId` among
     * their new siblings, or last. They keep their order and their own local
     * numbers, and the whole move is one undo step.
     */
    previzMoveItems(ids, parentId, beforeId, st = this) {
        const scene = this.previzScene();
        const list = (ids || []).filter((id) => S.itemById(scene, id));
        if (!scene || !list.length) return false;
        if (!list.every((id) => S.canParent(scene, id, parentId))) return false;
        if (beforeId && list.includes(beforeId)) return false;
        // Inside a reference the file says what hangs where; only its top items can be put elsewhere.
        const inner = list.map((id) => S.itemById(scene, id)).find((it) => it.ref && it.ref.base && it.ref.base.parent);
        if (inner) {
            notice("info", "Not moved", `${inner.name} is inside a reference: change its place in the reference's own file.`);
            this._previzRenderPanel();
            return false;
        }
        const into = parentId ? S.itemById(scene, parentId) : null;
        const what = list.length > 1 ? `${list.length} items` : S.itemById(scene, list[0]).name;
        // Tried on a copy first: dropped where it already was, nothing
        // changes, and there should be no undo step for it.
        const shape = (sc) => sc.items.map((it) => `${it.id}<${it.parent || ""}`).join();
        const trial = { items: scene.items.map((it) => ({ ...it })) };
        for (const id of list) S.moveItem(trial, id, parentId, beforeId);
        if (shape(trial) === shape(scene)) { this._previzRenderPanel(); return false; }
        this.previzSnapshot(into ? `move ${what} into ${into.name}` : `move ${what}`);
        for (const id of list) {
            this._previzKeepWorld(scene, id, parentId);
            S.moveItem(scene, id, parentId, beforeId);
        }
        // Showing where it went: a folded parent opens.
        if (parentId && st._previzCollapsed) st._previzCollapsed.delete(parentId);
        this.previzChanged({ reload: true });
        return true;
    },

    // ── Keeping the world place across a reparent ────────────────────────────

    /**
     * An item's own matrix at `frame`, as scene3d defines it:
     *     T(position + pivot) · R · S · T(-pivot) · offset
     * Anything hanging under the item is placed by this, times its parents'.
     */
    _previzLocalMatrix(item, frame) {
        const view = this._modelView();
        const { THREE } = view.libs;
        const at = S.evaluateIn(this.previzScene(), item, frame);
        const pv = at.pivot || [0, 0, 0];
        const m = new THREE.Matrix4()
            .makeTranslation(at.position[0] + pv[0], at.position[1] + pv[1], at.position[2] + pv[2])
            .multiply(view._rotScale(at))
            .multiply(new THREE.Matrix4().makeTranslation(-pv[0], -pv[1], -pv[2]));
        const off = S.offsetOf(item);
        if (off) m.multiply(new THREE.Matrix4().fromArray(off));
        // A rig control's rest sits above its channels.
        if (Array.isArray(item.rest)) m.premultiply(new THREE.Matrix4().fromArray(item.rest));
        return m;
    },

    /** Where `parentId`'s children live, in world space, at `frame`. */
    _previzParentMatrix(scene, parentId, frame) {
        const { THREE } = this._modelView().libs;
        const chain = [];
        for (let p = parentId ? S.itemById(scene, parentId) : null; p; p = p.parent ? S.itemById(scene, p.parent) : null) {
            chain.unshift(p);
        }
        const m = new THREE.Matrix4();
        for (const p of chain) m.multiply(this._previzLocalMatrix(p, frame));
        return m;
    },

    /**
     * The channel values that put `item` where `local` says, keeping its
     * pivot and frozen offset. Rotations are picked close to `near` (degrees)
     * so keys don't spin the long way round.
     */
    _previzValuesFromMatrix(item, local, frame, near) {
        const { THREE } = this._modelView().libs;
        const pv = S.evaluateIn(this.previzScene(), item, frame).pivot || [0, 0, 0];
        const k = local.clone();
        if (Array.isArray(item.rest)) k.premultiply(new THREE.Matrix4().fromArray(item.rest).invert());
        const off = S.offsetOf(item);
        if (off) k.multiply(new THREE.Matrix4().fromArray(off).invert());
        k.multiply(new THREE.Matrix4().makeTranslation(pv[0], pv[1], pv[2]));
        const t = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
        k.decompose(t, q, s);
        const e = new THREE.Euler().setFromQuaternion(q, "XYZ");
        const R = 180 / Math.PI;
        const tidy = (v) => (Math.abs(v) < 1e-9 ? 0 : v);
        const rot = [e.x * R, e.y * R, e.z * R].map((v, i) =>
            tidy(near ? v + 360 * Math.round((near[i] - v) / 360) : v));
        return {
            position: [t.x - pv[0], t.y - pv[1], t.z - pv[2]].map(tidy),
            rotation: rot,
            scale: [s.x, s.y, s.z].map(tidy),
        };
    },

    /**
     * Before `id` moves under `newParentId`: rewrite its channels so it stays
     * exactly where it is in the world — what Maya's outliner does. A channel
     * that isn't animated is made up at the current frame; one that is has
     * every key made up at that key's own frame, so the motion stays where it
     * was too. Its pivot and frozen transform are left as they are.
     */
    _previzKeepWorld(scene, id, newParentId) {
        const item = S.itemById(scene, id);
        const view = this._modelView();
        if (!item || !view || !view.libs || !view._rotScale) return;
        if ((item.parent || null) === (newParentId || null)) return;
        const now = Math.round(this.currentFrame || 0);
        const oldParent = item.parent || null;
        const redo = (frame) => {
            const world = this._previzParentMatrix(scene, oldParent, frame)
                .multiply(this._previzLocalMatrix(item, frame));
            const local = this._previzParentMatrix(scene, newParentId, frame).invert().multiply(world);
            return this._previzValuesFromMatrix(item, local, frame, S.valueAt(item, "rotation", frame));
        };
        const props = item.kind === "camera" ? ["position", "rotation"] : ["position", "rotation", "scale"];
        // Work everything out first: writing one key changes what the next
        // frame evaluates to.
        const writes = [];
        const still = redo(now);
        for (const prop of props) {
            if (!S.isAnimated(item, prop)) { writes.push([prop, null, still[prop]]); continue; }
            for (const key of S.track(item, prop)) writes.push([prop, key, redo(key.f)[prop]]);
        }
        for (const [prop, key, value] of writes) {
            if (!key) { item[prop] = value.slice(); continue; }
            key.v = value.slice();
            // A hand-set tangent was shaped for the old numbers; the ease
            // speaks for the key again.
            delete key.ti; delete key.to; delete key.wi; delete key.wo;
        }
    },

    /** Move an item under a group — or out of every group, for a null parent. */
    previzReparent(id, parentId) {
        const scene = this.previzScene();
        if (!scene || !id) return false;
        const item = S.itemById(scene, id);
        if (!item || (item.parent || null) === (parentId || null)) return false;
        if (!S.canParent(scene, id, parentId)) return false;
        const into = parentId ? S.itemById(scene, parentId) : null;
        this.previzSnapshot(into ? `move ${item.name} into ${into.name}` : `move ${item.name} out`);
        this._previzKeepWorld(scene, id, parentId || null);
        S.setParent(scene, id, parentId || null);
        this.previzChanged({ reload: true });
        return true;
    },

    /** A new, empty group — what a USD Xform comes in as, and a folder to fill. */
    previzAddGroup() {
        const scene = this.previzScene();
        if (!scene) return null;
        this.previzSnapshot("add group");
        const item = S.makeGroupItem(S.uniqueName(scene, "Group"));
        // Made where the selection is, so grouping what you are looking at does
        // not move it across the shot.
        const selected = this.previzSelectedItem();
        if (selected) item.parent = selected.parent || null;
        scene.items.push(item);
        this._previzSelection = item.id;
        this.previzChanged({ reload: true });
        return item;
    },

    /**
     * A new locator (a null, Sebastian 2026-11-17): at the world origin, at the
     * scene's size, selected - to parent to, aim at, key and hang things under.
     */
    previzAddLocator() {
        const scene = this.previzScene();
        if (!scene) return null;
        this.previzSnapshot("add locator");
        const view = this._modelView();
        const size = Math.max(1, (view && Number(view._gridAutoScale)) || 1);
        const item = S.makeLocatorItem(S.uniqueName(scene, "Locator"), size);
        scene.items.push(item);
        this._previzSelection = item.id;
        this.previzChanged({ reload: true });
        return item;
    },

    /** The selected locators' Size (the cross's half length). */
    previzSetLocatorSize(size, { live = false } = {}) {
        const scene = this.previzScene();
        const items = this._previzIdList(null).map((id) => S.itemById(scene, id)).filter(S.isLocator);
        const v = Number(size);
        if (!items.length || !(v > 0)) return;
        if (live) this.previzBeginDrag("locator size");
        else if (!this._previzDragging) this.previzSnapshot("locator size");
        for (const item of items) item.locator = { size: S.locatorSize({ locator: { size: v } }) };
        this.previzChanged(live ? { light: true, persist: false } : {});
    },

    // ── Rendering the shot ───────────────────────────────────────────────────
    // The dialog and the render itself: imageViewer_previzRender.js.

    previzRenderName(key = this.activeTab) {
        return (this._previzRenderNames && this._previzRenderNames[key]) || "shot";
    },

    /**
     * Put a finished render on the ComfyUI canvas as a loader node.
     *
     * The same road a history frame takes when it is dragged onto the graph
     * (imageViewer_mixinDnD.js): a VHS "(Path)" loader that reads the file
     * where it lies when VHS is installed, and one of ComfyUI's own loaders
     * over an uploaded copy when it is not. A render that produced no path —
     * an older server, a failed encode — is simply not dropped.
     */
    async previzNodeForRender(payload) {
        if (!payload || (!payload.path && !payload.seqDir)) return null;
        if (!this._createLoaderForPayload) return null;
        try {
            await this._createLoaderForPayload(payload, null, [0, 0]);
            if (app.graph) app.graph.setDirtyCanvas(true, false);
            return payload.kind === "video" ? "video" : (payload.isSequence ? "image sequence" : "image");
        } catch (e) {
            console.warn("[ImageViewer] could not put the render on the graph", e);
            return null;
        }
    },

    // ── Scene files ──────────────────────────────────────────────────────────

    /**
     * What the server needs to write the scene as USD (usd_scene.save): the scene
     * as kept, the same with constraints and clips baked into keys (what other
     * applications see move), and the meshes only the page has - a terrain, a
     * scatter, a depth mesh, an image plane's card, a model the server cannot
     * read (imageViewer_view3dUsd.js).
     */
    _previzUsdBody(scene) {
        const view = this._model3d;
        let geometry = {}, skipped = [];
        if (view && view.usdCollectGeometry) {
            const ids = scene.items.filter((it) => view.usdNeedsPageMesh(it)).map((it) => it.id);
            ({ geometry, skipped } = view.usdCollectGeometry(ids));
        }
        return { body: { scene, baked: bakedCopy(Q.withClipsBaked(scene)), geometry }, skipped };
    },

    /**
     * Write the scene out as `name` in `format`, using the current path or the rules for where
     * every export goes. Answers { ok, message, notes } as the export dialog's onExport wants.
     */
    async _previzSaveSceneWrite(scene, name, format, context, current, newVersion = false) {
        const key = this.activeTab;
        const usd = ["usd", "usda", "usdc"].includes(format);
        const extra = usd ? this._previzUsdBody(scene) : { body: { scene }, skipped: [] };
        const res = await fetch(api.apiURL("/imageviewer/scene"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...extra.body, name, format, rule: true, context, current, newVersion }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, message: `Could not save: ${data.error || res.status}` };
        if (this.previzScene(key) === scene && data.path) {
            this._sceneFiles ??= new Map();
            this._sceneFiles.set(key, data.path);
            addRecentDoc("3d", data.path);
        }
        const notes = [...(data.notes || []), ...extra.skipped.map((n) => `${n}: too big to send, kept as a path only`)];
        return { ok: true, where: shownWhere(data.relative || data.name), notes };
    },

    // A first save allocates a version. Later saves follow this tab's file.
    async previzSaveScene(newVersion = false) {
        const scene = this.previzScene();
        if (!scene) return;
        const current = this._sceneFiles?.get(this.activeTab);
        const format = current ? current.split(".").pop().toLowerCase() : this._previzSaveFormat?.format || "usda";
        const done = await this._previzSaveSceneWrite(scene, this.previzRenderName(), format, canvasContext(), current, newVersion);
        if (!done.ok) { notice("error", "Scene not saved", done.message); return; }
        notice("success", "Scene saved", done.where);
        if (done.notes.length) notice("info", "Saved, with notes", done.notes.join("\n"));
    },

    /**
     * Save the scene as a file: a new version each time, where every export goes.
     * A USD scene by default (Sebastian 2026-11-17): every mesh referenced from it,
     * converted into assets/ beside it when it is not USD already; the older JSON
     * is still offered and still opens.
     */
    async previzSaveSceneFile() {
        const scene = this.previzScene();
        if (!scene) return;
        await openExportDialog(this.container, {
            title: "Save scene as",
            kind: "scene",
            name: this.previzRenderName(),
            fixed: [{ value: "usda", label: "USD scene (.usda)" }, { value: "usdc", label: "USD scene, binary (.usdc)" },
                    { value: "json", label: "Older JSON scene (.json, no meshes)" }],
            values: this._previzSaveFormat,
            go: "Save",
            note: "Save as creates a new version. Save scene then updates that file. "
                + "Meshes are referenced from the scene, never written into it: one that is not USD is converted "
                + "once into assets/ beside it. Open scene\u2026 reads any of them back.",
            onExport: async (v) => {
                this._previzSaveFormat = { format: v.format };
                const done = await this._previzSaveSceneWrite(scene, v.name, v.format, v.context);
                if (!done.ok) return done;
                notice("success", "Scene saved", done.where);
                if (done.notes.length) notice("info", "Saved, with notes", done.notes.join("\n"));
                return { ok: true };
            },
        });
    },

    /** Put a scene read from a file in this tab, in place of the one there. */
    _previzOpenScene(data) {
        const scene = S.parseScene(data);
        if (!scene.items.length) throw new Error("that file has nothing this viewer can place");
        this._setScene(this.activeTab, scene);
        this._previzSelection = scene.items[0].id;
        this.applyTimelineBounds();
        this.setFrame(0);
        return scene;
    },

    async previzLoadSceneFile() {
        await openFilePicker(this.container, {
            id: "scene",
            title: "Open scene",
            kind: "scene",
            // A scene is USD (or an older JSON one); a packed .usdz and an Alembic cache open here too,
            // read as a stage (the route usd_import) - there is no separate "Open USD" any more.
            exts: [".usda", ".usdc", ".usd", ".usdz", ".abc", ".json"],
            go: "Open",
            note: "Replaces the scene in this tab.",
            onPick: ([file]) => this.previzOpenScenePath(file.path),
        });
    },

    async previzOpenScenePath(path) {
        const file = { path, name: path.split(/[\\/]/).pop() };
        if (/\.(usdz|abc)$/i.test(file.path)) return this._previzOpenStage(file);
        const res = await fetch(api.apiURL(`/imageviewer/scene?path=${encodeURIComponent(file.path)}`));
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, message: `Could not open ${file.name}: ${data.error || res.status}` };
        this._previzOpenScene(data.scene);
        if (data.editable) this._sceneFiles.set(this.activeTab, data.path);
        this.previzChanged({ reload: true });
        addRecentDoc("3d", file.path);
        notice("info", "Scene opened", file.name);
        return { ok: true };
    },

    /** A packed .usdz or an Alembic cache, opened from File > Open scene… as the scene of this tab. */
    async _previzOpenStage(file) {
        const res = await fetch(api.apiURL(`/imageviewer/usd_import?path=${encodeURIComponent(file.path)}`));
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, message: `Could not open ${file.name}: ${data.error || res.status}` };
        const scene = this._previzOpenScene(data.scene);
        await this.previzChanged({ reload: true });
        if (this._model3d) this._model3d.resetView();
        addRecentDoc("3d", file.path);
        notice("info", "Scene opened", `${file.name}: ${scene.items.length} item${scene.items.length === 1 ? "" : "s"}`);
        return { ok: true };
    },

    /**
     * File > Import…: the File Browser's selected models go in at once,
     * else a file picker for one or more model files.
     */
    async previzImportModel() {
        const picked = this._selectedBrowserFiles ? (this._selectedBrowserFiles() || []) : [];
        const models = picked.filter((f) => f && f.kind === "model");
        if (models.length) {
            // `external`: an absolute path the user picked, served by view_file. Without it
            // the URL went to raw_view, which serves temp and output only - a model from
            // input or an added folder (a Mixamo download) answered 403 and never drew.
            return this.previzAddModels(models.map((f) => ({ path: f.path, name: f.name, kind: "model", external: true })));
        }
        await openFilePicker(this.container, {
            id: "model",
            title: "Import",
            kind: "character",
            exts: MODEL_IMPORT_EXTS,
            multiple: true,
            go: "Import",
            note: "Adds the models to the scene in this tab. Ctrl or Shift + click picks several.",
            onPick: async (files) => {
                const n = await this.previzAddModels(files.map((f) => ({ path: f.path, name: f.name, kind: "model", external: true })));
                if (!n) return { ok: false, message: "None of these could be added to the scene." };
                return { ok: true };
            },
        });
        return 0;
    },

    /**
     * An image plane from the picture in hand: the file browser's selection,
     * else the frame on screen in another tab.
     *
     * It lands a unit tall, standing on the grid at the world origin with its
     * pivot at the middle of its lower edge (scene3d's groundOffset); several
     * stand side by side along X (`_previzPlaneSpot`), as dropped ones do.
     */
    previzAddImagePlane(src = null) {
        const scene = this.previzScene();
        if (!scene) return null;
        const picked = src ? [src] : this._previzPictures();
        if (!picked.length) {
            if (this.setPanelDocked) this.setPanelDocked("browser", true);
            const view = this._modelView();
            view._setStatus("Pick an image in the File Browser, then choose Image plane again — "
                            + "or drag one into the view.");
            const win = this._viewerWindow();
            win.setTimeout(() => view._setStatus(""), 6000);
            return null;
        }
        this.previzSnapshot(picked.length > 1 ? `add ${picked.length} image planes` : "add image plane");
        let last = null;
        for (const one of picked) {
            const item = S.makeImagePlaneItem(one, S.uniqueName(scene, one.name || "Image plane"));
            item.position = this._previzPlaneSpot(scene, 1);
            scene.items.push(item);
            last = item;
        }
        if (last) this._previzSelection = last.id;
        this.previzChanged({ reload: true });
        return last;
    },

    /** Pictures to make a plane from: the browser's selection, else the frame
     *  on screen in the tab you came from. */
    _previzPictures() {
        const picked = this._selectedBrowserFiles ? (this._selectedBrowserFiles() || []) : [];
        const images = picked.filter((f) => f && f.kind === "image");
        if (images.length) {
            return images.map((f) => ({ path: f.path, name: f.name, external: true }));
        }
        // Whatever another tab is showing: the plate you are matching to.
        for (const key of this.tabOrder || []) {
            if (key === this.activeTab || this.isPrevizTab(key)) continue;
            const frames = this.allTabs[key] || [];
            const frame = frames[Math.min(frames.length - 1, Math.max(0, Math.round(this.currentFrame || 0)))];
            const src = frame && this._srcOfFrame ? this._srcOfFrame(frame) : null;
            if (src && !this._frameIsModel(frame) && !this._frameIsVideo(frame)) return [src];
        }
        return [];
    },

    /** An image plane's own settings — opacity, lighting, which sides show. */
    previzSetPlane(id, patch, { live = false } = {}) {
        const scene = this.previzScene();
        const ids = this._previzIdList(id);
        const planes = ids.map((one) => S.itemById(scene, one))
            .filter((it) => it && it.kind === "imageplane");
        if (!planes.length) return;
        // A drag of the Opacity row's name is one undo step (previzEndDrag at its end).
        if (live) this.previzBeginDrag("image plane");
        else if (!this._previzDragging) this.previzSnapshot("image plane");
        const view = this._modelView();
        for (const item of planes) {
            item.plane = S.planeSettings({ plane: { ...S.planeSettings(item), ...patch } });
            if (view && view.syncImagePlane) view.syncImagePlane(item);
        }
        this.previzChanged(live ? { light: true, persist: false } : {});
    },

    /**
     * A new picture for image planes (the Channel Box's Path row; Sebastian 2026-11-19: "change to another plate,
     * the path should be in the parameters"): a film, a still, or a numbered sequence (one frame of it, or its
     * pattern - shot.####.exr, shot.%04d.exr). It is read as a plate (imageViewer_view3dVideoPlane.js), frame by
     * frame on the server, so it follows the timeline; a lens on the old one (Matchmove's undistortion) is kept.
     */
    async previzSetPlanePath(id, path) {
        const scene = this.previzScene();
        let clean = String(path || "").trim().replace(/^["']|["']$/g, "");
        if (!scene || !clean) return { ok: false, message: "No path given." };
        const planes = this._previzIdList(id).map((one) => S.itemById(scene, one))
            .filter((it) => it && it.kind === "imageplane");
        if (!planes.length) return { ok: false, message: "No image plane is selected." };
        // Asked first, so a typo is said rather than drawn as an empty plane; one frame of a sequence names it.
        if (this.plateInfo) {
            try {
                const info = await this.plateInfo({ path: clean });
                if (info && info.path) clean = info.path;
            } catch (e) {
                const message = (e && e.message) || "that file could not be read";
                notice("error", "Image plane not changed", message);
                return { ok: false, message };
            }
        }
        this.previzSnapshot("image plane path");
        for (const item of planes) {
            const old = item.src || {};
            const name = clean.split(/[\\/]/).pop() || "Plate";
            item.src = { path: clean, name, kind: "plate", ...(old.kind === "plate" && old.lens ? { lens: old.lens } : {}) };
        }
        this.previzChanged({ reload: true });
        return { ok: true };
    },

    previzAddFromBrowser() {
        const picked = this._selectedBrowserFiles ? (this._selectedBrowserFiles() || []) : [];
        const models = picked.filter((f) => f && f.kind === "model");
        if (models.length) {
            this.previzAddModels(models.map((f) => ({ path: f.path, name: f.name, kind: "model" })));
            return;
        }
        if (this.setPanelDocked) this.setPanelDocked("browser", true);
        const view = this._modelView();
        view._setStatus("Pick a model in the File Browser, then choose Import… again — or drag it in here.");
        const win = this._viewerWindow();
        win.setTimeout(() => view._setStatus(""), 6000);
    },
};

// The Outliner's tree, search and filter live in their own file.
Object.assign(PrevizMixin, PrevizOutlinerMixin);
Object.assign(PrevizMixin, PrevizUsdMixin);
Object.assign(PrevizMixin, PrevizShadeMixin);
Object.assign(PrevizMixin, PrevizWalkRecordMixin);

// imageViewer_atlasChiselWorld.js
// "New world from the scene's geometry" in the 3D space (the Atlas menu): block a place out with boxes, shapes or
// rough models, say what it is, and World Labs Atlas Chisel paints the blockout from several cameras in ONE task.
// The pictures and the depth Atlas answers become an ordinary Atlas world (its own 3D tab), standing exactly where
// the blockout stands, so Render view, Chisel this view, the views and the splat export all work on it after.
//
// The depth of the solid meshes is rendered here from each camera (`Model3DView.renderDepth`, the free camera
// moved to each place in turn, inside one beginRender / endRender); the cameras are a ring round what the camera
// looks at, a turn on the spot, or the scene's own cameras (imageViewer_chiselWorld.js, tested under node).
// No agent turn: POST /imageviewer/atlas_chisel_world -> the agentY host's /agentY/atlas_create (engine "chisel",
// core's atlas_chisel_world), which opens the world in the 3D space; polled through GET /imageviewer/atlas_create.
import { api } from "../../scripts/api.js";
import { notice } from "./imageViewer_exportUI.js";
import * as A from "./imageViewer_atlasRender.js";
import * as W from "./imageViewer_chiselWorld.js";
import * as S from "./imageViewer_scene3d.js";
import { floatDialog } from "./imageViewer_atlasDrops.js";

async function asJson(res) {
    let body = {};
    try { body = await res.json(); } catch (_) { /* not JSON */ }
    if (!res.ok) throw new Error(body.error || `the viewer server answered ${res.status}`);
    return body;
}

const postWorld = async (body) => asJson(await api.fetchApi("/imageviewer/atlas_chisel_world", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
}));
const getWorld = async (id) => asJson(await api.fetchApi(`/imageviewer/atlas_create?id=${encodeURIComponent(id)}`));

const LAYOUT_KEY = "imageviewer.viewer.chiselWorldRing";

function savedRing() {
    try {
        const v = JSON.parse(localStorage.getItem(LAYOUT_KEY) || "{}");
        return v && typeof v === "object" ? v : {};
    } catch (_) { return {}; }
}
function saveRing(v) {
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(v)); } catch (_) { /* private window */ }
}

export const AtlasChiselWorldMixin = {

    /** The camera you look through: its matrix and the vertical fov of the 16:9 picture Atlas paints. */
    _chiselWorldStart() {
        const view = this._modelView();
        if (!view) throw new Error("the 3D view is not up");
        const cam = view.activeCameraObject();
        if (!cam || !cam.isPerspectiveCamera) throw new Error("look through a perspective view (not a flat one)");
        cam.updateMatrixWorld(true);
        const active = view.scene3d && view.scene3d.activeCamera;
        const entry = active ? view._entries.get(active) : null;
        const through = !!(entry && entry.camera === cam && !view._walk);
        let fov = cam.fov, aspect = cam.aspect;
        if (through && entry.item) {
            const res = entry.item.resolution;
            if (Array.isArray(res) && res[0] > 0 && res[1] > 0) aspect = res[0] / res[1];
            if (entry.item.fov) fov = entry.item.fov;
        }
        const gated = through && Math.abs(aspect - W.WORLD_ASPECT) < 0.02;
        return { camera_world: Array.from(cam.matrixWorld.elements), fov: W.pictureFov(fov, aspect, gated) };
    },

    /**
     * The ring's cameras put into the scene as real cameras (1280 x 720, the fov Atlas paints), under one group
     * "Chisel cameras", so they can be moved by hand and then used through "The scene's cameras". One undo step.
     */
    async chiselWorldPlaceCameras(views) {
        const scene = this.previzScene ? this.previzScene() : null;
        if (!scene) throw new Error("open a 3D tab first");
        const list = (views || []).filter((v) => v && Array.isArray(v.camera_world));
        if (!list.length) throw new Error("there are no cameras to place");
        this.previzSnapshot(`place ${list.length} chisel cameras`);
        const group = S.makeGroupItem(S.uniqueName(scene, "Chisel cameras"));
        scene.items.push(group);
        const ids = [];
        list.forEach((v, k) => {
            const cam = S.makeCameraItem(S.uniqueName(scene, `Chisel cam ${k + 1}`), {
                ...W.cameraItemPose(v.camera_world),
                fov: Math.round((Number(v.fov) || 50) * 100) / 100,
                resolution: [1280, 720],
                parent: group.id,
            });
            scene.items.push(cam);
            ids.push(cam.id);
        });
        if (this.previzSelectMany) this.previzSelectMany(ids, "replace");
        await this.previzChanged({ reload: true });
        return { group: group.id, cameras: ids };
    },

    /** The scene's own perspective cameras (not the default view cameras) as views. */
    _chiselWorldSceneCameras() {
        const view = this._modelView();
        const sc = this.previzScene ? this.previzScene() : null;
        if (!view || !sc) return [];
        const out = [];
        for (const it of sc.items || []) {
            if (it.kind !== "camera" || it.view) continue;
            const entry = view._entries.get(it.id);
            const cam = entry && entry.camera;
            if (!cam || !cam.isPerspectiveCamera) continue;
            cam.updateMatrixWorld(true);
            const res = Array.isArray(it.resolution) && it.resolution[0] > 0 ? it.resolution[0] / it.resolution[1] : W.WORLD_ASPECT;
            const fov = view._renderGateFov ? view._renderGateFov(it) : (it.fov || cam.fov);
            out.push({ camera_world: Array.from(cam.matrixWorld.elements), fov: W.pictureFov(fov, res, false),
                       label: it.name || "Camera" });
        }
        return out;
    },

    /**
     * Run `fn(depthAt)` inside ONE beginRender: `depthAt(view)` moves the free camera to the view's matrix and fov
     * and renders the depth of the solid meshes there ({w, h, data}, scene units). The camera is put back after.
     */
    _chiselWorldDepthPass(fn) {
        const view = this._modelView();
        if (!view || !view.renderDepth) throw new Error("the 3D view is not up");
        const { THREE } = view.libs || {};
        if (!THREE) throw new Error("the 3D view is not loaded yet");
        if (!view.beginRender({ camera: "", grid: false, helpers: false })) throw new Error("the 3D view is busy (a render is running)");
        const cam = view._rendering.cam;
        const keep = { pos: cam.position.clone(), quat: cam.quaternion.clone(), scale: cam.scale.clone() };
        const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
        const parentInv = cam.parent ? new THREE.Matrix4().copy(cam.parent.matrixWorld).invert() : null;
        const depthAt = (v) => {
            m.fromArray(v.camera_world);
            if (parentInv) m.premultiply(parentInv);
            m.decompose(p, q, s);
            cam.position.copy(p);
            cam.quaternion.copy(q);
            cam.scale.set(1, 1, 1);
            cam.fov = v.fov;
            cam.updateMatrixWorld(true);
            return view.renderDepth(W.DEPTH_W, W.DEPTH_H);
        };
        try {
            return fn(depthAt);
        } finally {
            cam.position.copy(keep.pos);
            cam.quaternion.copy(keep.quat);
            cam.scale.copy(keep.scale);
            cam.updateMatrixWorld(true);
            view.endRender();
        }
    },

    /** Each view's coverage and depth range, after its depth was rendered. */
    _chiselWorldMeasure(views) {
        for (const v of views) {
            v.coverage = W.coverage(v.depth);
            if (v.depth) {
                let lo = Infinity, hi = 0;
                for (const z of v.depth.data) if (z > 0) { if (z < lo) lo = z; if (z > hi) hi = z; }
                v.depth.zmin = lo; v.depth.zmax = hi;
            }
        }
        return views;
    },

    /**
     * The views with the depth of the solid meshes from each ({w, h, data}, scene units). With `orbit` the ring is
     * placed from the start view's own depth (round the median distance it sees).
     */
    _chiselWorldViews({ layout, count, arc }) {
        const start = layout === "cameras" ? null : this._chiselWorldStart();
        const views = this._chiselWorldDepthPass((depthAt) => {
            if (layout === "cameras") {
                const list = W.worldRing({ layout, cameras: this._chiselWorldSceneCameras() });
                for (const v of list) v.depth = depthAt(v);
                return list;
            }
            const first = { ...start, label: "This view" };
            first.depth = depthAt(first);
            const list = W.worldRing({ start: start.camera_world, fov: start.fov, layout, count, arc,
                                       distance: W.medianDepth(first.depth) });
            list[0].depth = first.depth;
            for (const v of list) if (!v.depth) v.depth = depthAt(v);
            return list;
        });
        return this._chiselWorldMeasure(views);
    },

    /** The same cameras' depth rendered again (the geometry changed; a ring stays where it was placed). */
    _chiselWorldRedepth(views) {
        this._chiselWorldDepthPass((depthAt) => { for (const v of views) v.depth = depthAt(v); });
        return this._chiselWorldMeasure(views);
    },

    /**
     * What the dialog's cameras and depth hang on, as a string that changes when they do: every scene item's place
     * (and a camera's fov), what is drawn for it, and which items there are. Read twice a second while the dialog is
     * open; a change renders the depth again (the scene's cameras: read again, so added / removed ones count).
     */
    _chiselWorldSignature() {
        const view = this._model3d;
        if (!view || !view._entries) return "";
        const parts = [];
        const r = (x) => Math.round(x * 1e4);
        for (const [id, e] of view._entries) {
            const obj = e.camera || e.root;
            if (!obj || !obj.matrixWorld) continue;
            parts.push(id, obj.visible ? 1 : 0, e.object ? e.object.uuid : "", ...Array.from(obj.matrixWorld.elements, r));
            if (e.camera && e.camera.isPerspectiveCamera) parts.push(r(e.camera.fov || 0));
            if (e.item && e.item.kind === "camera" && e.item.resolution) parts.push(String(e.item.resolution));
        }
        return parts.join(",");
    },

    /** Open the dialog (the Atlas menu's "New world from the scene's geometry…"). */
    atlasChiselWorldDialog() {
        if (this._atlasChiselWorldDlg && this._atlasChiselWorldDlg.isConnected) {
            if (!this._atlasChiselWorldBusy) {
                if (this._atlasChiselWorldClose) this._atlasChiselWorldClose(); else this._atlasChiselWorldDlg.remove();
            }
            return;
        }
        const host = this.container;
        if (!host) return;
        if (!(this.isPrevizTab && this.isPrevizTab())) {
            notice("warn", "New world from geometry", "Open a 3D tab and block the place out with boxes or models first.");
            return;
        }
        const doc = host.ownerDocument;
        const el = (tag, cls, text) => {
            const n = doc.createElement(tag);
            if (cls) n.className = cls;
            if (text !== undefined) n.textContent = text;
            return n;
        };
        const choice = (cls, title, list, value) => {
            const n = el("select", `rd-in ${cls}`);
            n.title = title;
            for (const [v, label] of list) n.append(Object.assign(el("option"), { value: String(v), textContent: label }));
            n.value = String(value);
            return n;
        };
        const ring = { layout: "orbit", count: 8, arc: 360, show: "geometry", ...savedRing() };
        let views = [], style = null;

        const shade = el("div", "rd-shade atlas-dlg atlas-chisel-world");
        const box = el("div", "rd-box atlas-chisel-world-box");
        box.setAttribute("role", "dialog");
        box.setAttribute("aria-label", "New world from the scene's geometry");
        const head = el("div", "rd-head");
        const x = el("button", "rd-x", "✕");
        x.title = "Close (Esc)";
        head.append(el("span", "rd-title", "New world from the scene's geometry"), x);

        // The cameras and what each of them sees of the blockout.
        const layoutSel = choice("cw-layout", "Where the cameras stand", W.RING_LAYOUTS, ring.layout);
        const countSel = choice("cw-count", "How many cameras (pictures Atlas paints)", W.VIEW_COUNTS.map((n) => [n, `${n} cameras`]), ring.count);
        const arcSel = choice("cw-arc", "How far round the cameras go", W.RING_ARCS, ring.arc);
        const again = el("button", "rd-btn", "From this view");
        again.title = "Place the cameras again from the view you look through now";
        const putIn = el("button", "rd-btn cw-put-in", "Put in the scene");
        putIn.title = "Make these cameras real scene cameras you can move by hand; the dialog then uses the scene's cameras";
        const camRow = el("div", "rd-row cw-cams");
        camRow.append(el("span", "rd-label", "Cameras"), layoutSel, countSel, arcSel, again, putIn);
        const strip = el("div", "cw-strip");
        const seen = el("div", "rd-hint cw-seen", "");
        // The blockout as it is, or as the cameras see it (Sebastian 2026-12-17): their depth as one point cloud,
        // redrawn live whenever a camera or the geometry changes.
        const showSel = choice("cw-show", "How the 3D view shows the blockout while this dialog is open",
                               [["geometry", "Geometry"], ["cloud", "Point cloud (what the cameras see)"]],
                               ring.show === "cloud" ? "cloud" : "geometry");
        const legend = el("span", "rd-sub cw-legend", "");
        const showRow = el("div", "rd-row cw-show-row");
        showRow.append(el("span", "rd-label", "Show"), showSel, legend);

        const prompt = el("textarea", "rd-in atlas-prompt cw-prompt");
        prompt.rows = 3;
        prompt.placeholder = "What the place is: materials, era, light — e.g. a sunlit cloister of weathered sandstone with ivy";
        const nameIn = el("input", "rd-in atlas-name cw-name");
        nameIn.placeholder = "world name";
        let nameTouched = false;
        nameIn.oninput = () => { nameTouched = true; };
        prompt.addEventListener("input", () => { if (!nameTouched) nameIn.value = A.worldNameFrom(prompt.value); refresh(); });
        const nameRow = el("div", "rd-row");
        nameRow.append(el("span", "rd-label", "Name"), nameIn);

        const voxel = el("input", "atlas-voxel cw-voxel");
        voxel.type = "range"; voxel.min = "0"; voxel.max = "0.4"; voxel.step = "0.01"; voxel.value = "0.1";
        voxel.title = "Loosen: how roughly Atlas reads the blockout (0 = exactly, higher = simplified first)";
        const voxelVal = el("span", "rd-sub", "0.10");
        voxel.oninput = () => { voxelVal.textContent = Number(voxel.value).toFixed(2); };
        const detail = choice("cw-detail", "How fine the world's mesh is", A.CREATE_DETAILS, 4);
        const seed = el("input", "rd-in cw-seed");
        seed.placeholder = "random";
        seed.title = "Seed (a whole number for the same result again)";
        const enhance = el("input");
        enhance.type = "checkbox"; enhance.checked = true;
        const enhanceLab = el("label", "rd-check");
        enhanceLab.append(enhance, doc.createTextNode(" Let Atlas expand the prompt"));
        const optRow = el("div", "rd-row cw-opts");
        optRow.append(el("span", "rd-label", "Loosen"), voxel, voxelVal, detail, enhanceLab, el("span", "rd-sub", "Seed"), seed);

        const styleChip = el("div", "atlas-pic atlas-style-chip cw-style", "No style picture");
        const styleBtn = el("button", "rd-btn", "Style from History");
        styleBtn.title = "Match the look of the picture selected in the History strip (optional)";
        const styleClear = el("button", "rd-btn", "✕");
        styleClear.title = "No style picture";
        const styleRow = el("div", "rd-row");
        styleRow.append(el("span", "rd-label", "Style"), styleChip, styleBtn, styleClear);

        const hint = el("div", "rd-hint", "");
        const message = el("div", "rd-message");
        const progress = el("div", "rd-progress");
        const bar = el("div", "rd-bar");
        progress.append(bar);
        const cancel = el("button", "rd-btn", "Close");
        const go = el("button", "rd-btn rd-go", "Make the world");
        const foot = el("div", "rd-row export-foot");
        foot.append(cancel, go);
        box.append(head, camRow, strip, seen, showRow, prompt, nameRow, optRow, styleRow, hint, progress, message, foot);
        shade.append(box);
        floatDialog(shade, box, head);
        host.append(shade);
        this._atlasChiselWorldDlg = shade;

        const used = () => views.filter((v) => v.coverage >= W.MIN_COVERAGE);
        const refresh = () => {
            const n = used().length;
            arcSel.disabled = layoutSel.value === "cameras" || !!this._atlasChiselWorldBusy;
            countSel.disabled = layoutSel.value === "cameras" || !!this._atlasChiselWorldBusy;
            again.textContent = layoutSel.value === "cameras" ? "Read them again" : "From this view";
            putIn.disabled = layoutSel.value === "cameras" || !views.length || !!this._atlasChiselWorldBusy;
            seen.textContent = !views.length ? "No cameras." : `${n} of ${views.length} cameras see the geometry`
                + (n < views.length ? " (the others are left out)." : ".");
            seen.classList.toggle("warn", n < views.length);
            hint.textContent = "Atlas paints the blockout from every camera in one billed World Labs task "
                + `(${n} pictures of 1280 × 720) and the depth it answers becomes the world's mesh, standing where `
                + "the blockout stands. The shapes give the layout; the words give the look. Overlapping cameras mesh best.";
            go.disabled = !!this._atlasChiselWorldBusy || n < W.MIN_VIEWS || !prompt.value.trim();
            styleChip.textContent = style ? style.name : "No style picture";
            styleClear.disabled = !style || !!this._atlasChiselWorldBusy;
        };
        const drawStrip = () => {
            strip.textContent = "";
            for (const v of views) {
                const cell = el("div", "cw-view");
                const c = el("canvas", "cw-depth");
                if (v.depth && v.coverage > 0) {
                    c.width = v.depth.w; c.height = v.depth.h;
                    c.getContext("2d").putImageData(new ImageData(A.depthPreviewPixels(v.depth), v.depth.w, v.depth.h), 0, 0);
                } else { c.width = 64; c.height = 36; }
                cell.classList.toggle("empty", !(v.coverage >= W.MIN_COVERAGE));
                cell.title = v.coverage >= W.MIN_COVERAGE ? `${v.label}: sees ${Math.round(v.coverage * 100)} % geometry`
                    : `${v.label}: sees no geometry - left out`;
                cell.append(c, el("div", "cw-view-label", v.label));
                strip.append(cell);
            }
        };
        let cloudShare = null;
        const showCloud = () => {
            const view = this._model3d;
            cloudShare = null;
            if (!view || !view.chiselCloudShow) return;
            if (showSel.value !== "cloud") { view.chiselCloudShow(null); legend.textContent = ""; return; }
            const cloud = W.mergeCloud(views);
            view.chiselCloudShow(cloud);
            cloudShare = cloud.positions.length ? W.cloudOverlap(cloud) : null;
            const pc = (x) => `${Math.round(x * 100)} %`;
            legend.textContent = cloudShare
                ? `seen by 1 camera (red) ${pc(cloudShare.one)} · 2 (yellow) ${pc(cloudShare.two)} · 3+ (green) ${pc(cloudShare.more)}`
                : "no camera sees the geometry";
        };
        showSel.onchange = () => {
            ring.show = showSel.value;
            saveRing(ring);
            showCloud();
        };
        const place = () => {
            message.classList.remove("error");
            message.textContent = "";
            ring.layout = layoutSel.value; ring.count = Number(countSel.value); ring.arc = Number(arcSel.value);
            saveRing(ring);
            try {
                views = this._chiselWorldViews(ring);
                if (ring.layout === "cameras" && !views.length) {
                    message.textContent = "The scene has no cameras of its own. Create > Camera, or use a ring.";
                }
            } catch (e) {
                views = [];
                message.classList.add("error");
                message.textContent = String(e && e.message || e);
            }
            drawStrip();
            refresh();
            showCloud();
        };
        // Live: the cameras and the geometry are watched while the dialog is open; a change renders the depth again
        // (the scene's cameras are read again, so a camera added, moved or deleted counts), and the thumbnails and the
        // point cloud follow. A ring placed from the view stays where it was placed.
        let lastSig = null;
        const live = () => {
            if (!shade.isConnected) return;
            if (this._atlasChiselWorldBusy) return;
            const sig = this._chiselWorldSignature();
            if (lastSig === null || sig === lastSig) { lastSig = sig; return; }
            try {
                views = layoutSel.value === "cameras" ? this._chiselWorldViews(ring) : this._chiselWorldRedepth(views);
            } catch (_) { return; }            // a render is running: try again on the next look
            lastSig = this._chiselWorldSignature();
            drawStrip();
            refresh();
            showCloud();
        };
        layoutSel.onchange = place;
        countSel.onchange = place;
        arcSel.onchange = place;
        again.onclick = place;
        putIn.onclick = async () => {
            message.classList.remove("error");
            try {
                const got = await this.chiselWorldPlaceCameras(views);
                layoutSel.value = "cameras";
                place();
                message.textContent = `${got.cameras.length} cameras are in the scene under "Chisel cameras". Move them `
                    + "as you like (look through one to frame it), then press Read them again.";
            } catch (e) {
                message.classList.add("error");
                message.textContent = String(e && e.message || e);
            }
        };
        styleBtn.onclick = () => {
            const got = this._atlasCreateFromHistory ? this._atlasCreateFromHistory() : [];
            if (!got.length) { notice("info", "Style picture", "Select a picture in the History strip first."); return; }
            style = got[0];
            refresh();
        };
        styleClear.onclick = () => { style = null; refresh(); };

        const win = this._viewerWindow ? this._viewerWindow() : window;
        const onKey = (e) => {
            if (e.key === "Escape") { e.stopPropagation(); close(); }
            else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.stopPropagation(); go.click(); }
        };
        const liveTimer = win.setInterval(live, 500);
        this._atlasChiselWorldLive = live;            // tests step it without waiting
        const close = () => {
            shade.remove();
            win.removeEventListener("keydown", onKey, true);
            win.clearInterval(liveTimer);
            if (this._model3d && this._model3d.chiselCloudShow) this._model3d.chiselCloudShow(null);
        };
        win.addEventListener("keydown", onKey, true);
        this._atlasChiselWorldClose = close;
        x.onclick = close;
        cancel.onclick = close;
        place();
        setTimeout(() => { try { prompt.focus(); } catch (_) { /* gone */ } }, 0);

        go.onclick = async () => {
            if (this._atlasChiselWorldBusy) return;
            const ref = style ? A.pictureRef(style._obj || style) : null;
            const body = W.buildChiselWorldRequest({ name: nameIn.value, prompt: prompt.value, views,
                                                     voxel: voxel.value, seed: seed.value, enhance: enhance.checked,
                                                     detail: detail.value, style: ref });
            if (body.error) { message.classList.add("error"); message.textContent = body.error; return; }
            this._atlasChiselWorldBusy = true;
            const inputs = [go, prompt, nameIn, layoutSel, countSel, arcSel, again, putIn, voxel, detail, seed, enhance, styleBtn];
            for (const n of inputs) n.disabled = true;
            box.classList.add("rendering");
            message.classList.remove("error");
            message.textContent = "Sending it to agentY… (you can close this; a notice says when the world is open)";
            bar.style.width = "15%";
            try {
                const state = await A.runAtlasRender({
                    post: postWorld, get: getWorld, request: body, pollMs: 3000, timeoutMs: 40 * 60 * 1000,
                    onState: (s) => {
                        message.textContent = A.createProgress(s);
                        bar.style.width = s.phase && /Opening/.test(s.phase) ? "90%" : "50%";
                    },
                });
                bar.style.width = "100%";
                if (state.message) notice("warn", "World from geometry made", state.message);
                else notice("success", "World from geometry ready", `"${state.name}" is open in the 3D space, standing `
                    + "where the blockout stands: fly it (Alt + mouse, W S E Q), Render view or Chisel this view.");
                close();
            } catch (e) {
                if (!shade.isConnected) notice("error", "World from geometry", A.explainError(e));
                message.classList.add("error");
                message.textContent = A.explainError(e);
                box.classList.remove("rendering");
                for (const n of inputs) n.disabled = false;
            } finally {
                this._atlasChiselWorldBusy = false;
                refresh();
            }
        };
    },
};

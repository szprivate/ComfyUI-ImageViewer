// imageViewer_previzAtlasViews.js
// The panel side of how an Atlas world is shown (the drawing is imageViewer_atlas3d.js):
//   - the world's views, read from world.json whenever the world (re)loads - so a render added to the world
//     shows up as a new camera with its picture once the world is reloaded after it;
//   - "Show views" / "Show as point cloud" in the Atlas menu (kept on the world item);
//   - "Camera from view ▸": a scene camera exactly where Atlas has that view, to look through or render from;
//   - the views as rows in the Outliner, under the world ("Atlas views"): a click picks one (its frustum
//     drawn white), a double-click or its look button looks through it, a drag onto a pane looks through it
//     there, its eye hides it, Delete hides it, its menu makes it a scene camera. Looking through a view makes
//     its scene camera (once; `atlasView` {world, id} on the camera ties them), so it can be moved, keyed,
//     rendered from like any camera, and the row then stands for that camera;
//   - "Rebuild mesh": world.glb made again from the depth maps on disk with the cleaned meshes (no spikes at
//     silhouettes), by the agentY host; free, a few seconds.
import { api } from "../../scripts/api.js";
import { notice } from "./imageViewer_exportUI.js";
import * as S from "./imageViewer_scene3d.js";
import { matchRange } from "./imageViewer_outlinerData.js";

async function jsonOf(res) {
    let body = {};
    try { body = await res.json(); } catch (_) { /* not JSON */ }
    if (!res.ok) throw new Error(body.error || `the viewer server answered ${res.status}`);
    return body;
}

/** Euler XYZ degrees of a rotation matrix with these columns (right, up, back). */
function eulerXYZ(r, u, b) {
    // m = [r u b] column-major; three's Euler XYZ from a rotation matrix.
    const m11 = r[0], m12 = u[0], m13 = b[0];
    const m22 = u[1], m23 = b[1];
    const m32 = u[2], m33 = b[2];
    const y = Math.asin(Math.max(-1, Math.min(1, m13)));
    let x, z;
    if (Math.abs(m13) < 0.9999999) {
        x = Math.atan2(-m23, m33);
        z = Math.atan2(-m12, m11);
    } else {
        x = Math.atan2(m32, m22);
        z = 0;
    }
    const deg = 180 / Math.PI;
    return [x * deg, y * deg, z * deg];
}

/** The loose camera agentY opens a new Atlas world with (agentY-core atlas_render.world_scene). */
const AGENT_CAMERA = "atlascam";

export const PrevizAtlasViewsMixin = {

    /** Read the world's views and hand them to the 3D view. Answers them (or [] when they cannot be read). */
    async previzAtlasLoadViews(item) {
        if (!item || !item.src || !item.src.path) return [];
        try {
            const info = await jsonOf(await api.fetchApi(`/imageviewer/atlas_world?path=${encodeURIComponent(item.src.path)}`));
            const views = Array.isArray(info.views) ? info.views : [];
            this._atlasViewList = { id: item.id, views };
            (this._atlasViewLists || (this._atlasViewLists = new Map())).set(item.id, views);
            const view = this._modelView && this._modelView();
            if (view && view.atlasSetViews) view.atlasSetViews(item.id, views);
            if (this._previzRenderPanel) this._previzRenderPanel();
            await this._previzAtlasFirstCamera(item, views);
            return views;
        } catch (_) {
            return [];
        }
    },

    /**
     * A world just made opens looking through ITS FIRST VIEW's camera (Sebastian 2026-12-17: "in a newly
     * created Atlas world, the active look-through camera right after creation should be the first created
     * camera"). agentY opens a new world with a loose "Atlas camera" (id atlascam) looked through; that is
     * the sign of a new world. It is replaced by the first view's camera (parented to the world, tied to the
     * view): made, looked through, and the loose one taken out unless somebody keyed it. One undo step.
     * Nothing happens once the world has a view camera or another camera is looked through.
     */
    async _previzAtlasFirstCamera(item, views) {
        const scene = this.previzScene && this.previzScene();
        if (!scene || !views || !views.length || !(scene.items || []).includes(item)) return null;
        if (scene.activeCamera !== AGENT_CAMERA) return null;
        if (scene.items.some((it) => it.kind === "camera" && it.atlasView && it.atlasView.world === item.id)) return null;
        const loose = S.itemById(scene, AGENT_CAMERA);
        if (loose && S.allKeyframeFrames(loose).length) return null;
        // Auto-orient carries loose cameras along; let it finish first.
        const win = (this._viewerWindow && this._viewerWindow()) || window;
        for (let i = 0; i < 200 && this._atlasOrienting; i++) await new Promise((r) => win.setTimeout(r, 25));
        if (scene !== this.previzScene() || scene.activeCamera !== AGENT_CAMERA) return null;
        const first = views.slice().sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0))[0];
        const made = this._previzAtlasViewCameraMake(first, item);
        if (!made) return null;
        if (loose && !scene.items.some((it) => it.parent === loose.id)) {
            scene.items = scene.items.filter((it) => it !== loose);
        }
        scene.activeCamera = made.cam.id;
        await this.previzChanged({ reload: true });
        if (this._model3d) this._model3d.setActiveCamera(made.cam.id);
        if (this._previzRenderPanel) this._previzRenderPanel();
        return made.cam;
    },

    async _previzAtlasSet(field, value, label) {
        const item = this.previzAtlasItem && this.previzAtlasItem();
        if (!item) return;
        this.previzSnapshot(label);
        if (value) item[field] = field === "atlasViews" ? undefined : true;
        else if (field === "atlasViews") item.atlasViews = false;
        else delete item[field];
        if (item.atlasViews === undefined) delete item.atlasViews;
        await this.previzChanged();
        if (field === "atlasViews" && value && !(this._atlasViewList && this._atlasViewList.id === item.id)) {
            await this.previzAtlasLoadViews(item);
        }
    },

    previzAtlasToggleViews() {
        const item = this.previzAtlasItem && this.previzAtlasItem();
        if (item) return this._previzAtlasSet("atlasViews", item.atlasViews === false, "show / hide the world's views");
    },

    previzAtlasTogglePoints() {
        const item = this.previzAtlasItem && this.previzAtlasItem();
        if (item) return this._previzAtlasSet("atlasPoints", item.atlasPoints !== true, "world as point cloud");
    },

    /** A scene camera where Atlas has this view: parented to the world, so it moves with it. */
    async previzAtlasCameraFromView(v, world = null, { quiet = false } = {}) {
        const made = this._previzAtlasViewCameraMake(v, world);
        if (!made) return null;
        if (!made.fresh) { if (this.previzSelect) this.previzSelect(made.cam.id); return made.cam; }
        if (this.previzSelect) this.previzSelect(made.cam.id);
        await this.previzChanged({ reload: true });
        if (!quiet) notice("info", "Camera from Atlas view", `"${made.cam.name}" stands where Atlas has that view; look through it to see the picture's framing.`);
        return made.cam;
    },

    /** The scene camera made from a world's view, or null. */
    previzAtlasViewCamera(world, viewId, scene = this.previzScene()) {
        if (!world || !scene) return null;
        return (scene.items || []).find((it) => it.kind === "camera" && it.atlasView
            && it.atlasView.world === world.id && it.atlasView.id === String(viewId)) || null;
    },

    /** The camera of a view, made now when there is none (one undo step); {cam, fresh} or null. No redraw. */
    _previzAtlasViewCameraMake(v, world = null) {
        const item = world || (this.previzAtlasItem && this.previzAtlasItem());
        if (!item || !v) return null;
        const scene = this.previzScene();
        const had = this.previzAtlasViewCamera(item, v.id, scene);
        if (had) return { cam: had, fresh: false };
        this.previzSnapshot("camera from Atlas view");
        const back = v.fwd.map((x) => -x);
        const cam = S.makeCameraItem(`Atlas view ${v.id}`, {
            position: v.pos.slice(),
            rotation: eulerXYZ(v.right, v.up, back),
            fov: Math.round((Number(v.fov) || 50) * 100) / 100,
            parent: item.id,
        });
        // The camera's gate is the picture's shape.
        const a = Number(v.aspect) || 16 / 9;
        const w = Array.isArray(cam.resolution) ? cam.resolution[0] : 1280;
        cam.resolution = [w, Math.max(2, Math.round(w / a / 2) * 2)];
        cam.atlasView = { world: item.id, id: String(v.id) };
        scene.items.push(cam);
        return { cam, fresh: true };
    },

    /** The views of a world as read last ([] when not read yet). */
    previzAtlasViewsOf(world) {
        const got = world && this._atlasViewLists && this._atlasViewLists.get(world.id);
        if (got) return got;
        return (world && this._atlasViewList && this._atlasViewList.id === world.id) ? this._atlasViewList.views : [];
    },

    _previzAtlasView(world, viewId) {
        return this.previzAtlasViewsOf(world).find((v) => String(v.id) === String(viewId)) || null;
    },

    /** Look through a world's view (its camera made when there is none); in pane `slot` when given. */
    async previzAtlasLookThroughView(world, viewId, { slot = null } = {}) {
        const v = this._previzAtlasView(world, viewId);
        const made = v && this._previzAtlasViewCameraMake(v, world);
        if (!made) return null;
        const id = made.cam.id;
        const view = this._model3d;
        if (slot != null && view && view.paneLookThrough) {
            if (made.fresh) await this.previzChanged({ reload: true });
            // The new camera is in the view once the scene has been drawn again.
            const win = (this._viewerWindow && this._viewerWindow()) || window;
            for (let i = 0; i < 60 && !(view._entries.get(id) || {}).camera; i++) {
                await new Promise((r) => win.setTimeout(r, 25));
            }
            view.paneLookThrough(slot, id);
        } else {
            if (made.fresh) await this.previzChanged({ reload: true });
            // In the pane one works in (a pane needs the camera's entry first).
            const win = (this._viewerWindow && this._viewerWindow()) || window;
            for (let i = 0; i < 60 && view && view._entries && !(view._entries.get(id) || {}).camera; i++) {
                await new Promise((r) => win.setTimeout(r, 25));
            }
            this.previzLookThroughHere(id);
        }
        this._previzRenderPanel && this._previzRenderPanel();
        return made.cam;
    },

    /** Hide / show single views of a world (their frustum and picture); one undo step. */
    previzAtlasSetViewsHidden(world, viewIds, hidden) {
        if (!world || !viewIds || !viewIds.length) return false;
        const now = new Set(world.atlasHiddenViews || []);
        const want = viewIds.map(String).filter((id) => now.has(id) !== !!hidden);
        if (!want.length) return false;
        this.previzSnapshot(hidden ? "hide Atlas view" : "show Atlas view");
        for (const id of want) { if (hidden) now.add(id); else now.delete(id); }
        if (now.size) world.atlasHiddenViews = [...now];
        else delete world.atlasHiddenViews;
        if (hidden && this._olPart && this._olPart.kind === "atlasview" && want.includes(this._olPart.rel)) {
            if (this._model3d && this._model3d.atlasPickView) this._model3d.atlasPickView(null);
        }
        this.previzChanged();
        return true;
    },

    /** Pick a view in the Outliner: the world selected, the view's frustum drawn white. */
    previzAtlasPickView(world, viewId) {
        this.previzSelectPart({ model: world.id, kind: "atlasview", rel: String(viewId) });
        if (this._model3d && this._model3d.atlasPickView) this._model3d.atlasPickView(world.id, viewId);
    },

    /** The world's views under it in the Outliner: "Atlas views (N)", a row per view. */
    _previzAtlasViewRows(model, depth, doc, scene, list, needle = "") {
        const views = this.previzAtlasViewsOf(model);
        if (!views.length) return;
        const open = this._previzContentsOpen || (this._previzContentsOpen = new Set());
        const key = `${model.id}:atlasviews`;
        const label = (v) => `View ${v.id}${v.source ? ` · ${v.source}` : ""}`;
        const searching = !!needle && views.some((v) => matchRange(label(v), needle));
        // Open unless folded by hand (the key in the set means folded).
        const isOpen = searching || !open.has(key);
        const off = model.atlasViews === false;
        const hiddenSet = new Set(model.atlasHiddenViews || []);
        const head = this._previzUsdRow(doc, depth, `Atlas views (${views.length})`, {
            icon: "camera", context: searching,
            title: "The world's pictures at the cameras Atlas has for them. Click a view to pick it, "
                + "double-click to look through it, drag it onto a pane to look through it there.",
            fold: { open: isOpen, toggle: () => (open.has(key) ? open.delete(key) : open.add(key)) },
            onclick: () => this.previzSelect(model.id),
        });
        head.dataset.kind = "camera";
        head.classList.add("ol-atlas-views");
        const all = this._olRowBtn(doc, "previz-eye" + (off ? " off" : ""), off ? "eyeOff" : "eye",
            off ? "Show the world's views" : "Hide the world's views", () => this.previzAtlasToggleViews());
        head.querySelector(".ol-end").append(all);
        list.append(head);
        if (!isOpen) return;
        for (const v of views) {
            const id = String(v.id);
            if (searching && !matchRange(label(v), needle)) continue;
            const cam = this.previzAtlasViewCamera(model, id, scene);
            const hidden = off || hiddenSet.has(id);
            const looking = !!cam && this.previzLookingThrough() === cam.id;
            const row = this._previzUsdRow(doc, depth + 1, label(v), {
                icon: "camera", needle: searching ? needle : "", hidden,
                selected: cam ? this.previzIsSelected(cam.id) : this.previzPartSelected(model.id, "atlasview", id),
                title: `Atlas view ${v.id}${v.source ? ` (${v.source})` : ""}${v.fov ? `, ${Math.round(v.fov * 10) / 10}° vertical` : ""}`
                    + (cam ? `\nIts scene camera: "${cam.name}"` : "\nDouble-click to look through it"),
            });
            row.dataset.kind = "camera";
            row.dataset.atlasView = id;
            row.dataset.model = model.id;
            row.classList.add("ol-atlas-view");
            if (cam) { row.classList.add("ol-taken"); row.dataset.taken = cam.id; }
            row.onclick = (e) => {
                if (cam) { if (this._olClickSelect) this._olClickSelect(cam.id, e); else this.previzSelect(cam.id); return; }
                this.previzAtlasPickView(model, id);
            };
            row.ondblclick = (e) => { e.stopPropagation(); this.previzAtlasLookThroughView(model, id); };
            row.draggable = true;
            row.ondragstart = (e) => {
                this._previzDragItem = cam ? cam.id : `atlasview:${model.id}:${id}`;
                try { e.dataTransfer.setData("text/plain", label(v)); } catch (_) { /* read-only */ }
                if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
            };
            row.ondragend = () => { this._previzDragItem = null; };
            row.oncontextmenu = (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!cam) this.previzAtlasPickView(model, id);
                this._previzOpenMenu([
                    { label: looking ? "Back to the free view" : "Look through", run: () => (looking
                        ? this.previzLookThroughHere(null) : this.previzAtlasLookThroughView(model, id)) },
                    cam ? { label: `Select ${cam.name}`, run: () => this.previzSelect(cam.id) }
                        : { label: "Make a scene camera", title: "A camera where Atlas has this view, to move, key or render from",
                            run: () => this.previzAtlasCameraFromView(v, model) },
                    { label: hiddenSet.has(id) ? "Show" : "Hide", run: () => this.previzAtlasSetViewsHidden(model, [id], !hiddenSet.has(id)) },
                    "-",
                    { label: `Select ${model.name}`, run: () => this.previzSelect(model.id) },
                ], e.clientX, e.clientY);
            };
            const end = row.querySelector(".ol-end");
            end.append(this._olRowBtn(doc, "previz-look" + (looking ? " active" : ""), "look",
                looking ? "Back to the free view" : "Look through this view",
                () => (looking ? this.previzLookThroughHere(null) : this.previzAtlasLookThroughView(model, id))));
            end.append(this._olRowBtn(doc, "previz-eye" + (hidden ? " off" : ""), hidden ? "eyeOff" : "eye",
                hiddenSet.has(id) ? "Show this view" : "Hide this view",
                () => this.previzAtlasSetViewsHidden(model, [id], !hiddenSet.has(id))));
            list.append(row);
        }
    },

    /** world.glb made again from the depth maps on disk, with the cleaned meshes; then shown. */
    async previzAtlasRebuild() {
        const item = this.previzAtlasItem && this.previzAtlasItem();
        if (!item) { notice("warn", "Rebuild mesh", "Open an Atlas world first."); return null; }
        if (this._atlasRebuilding) return null;
        this._atlasRebuilding = true;
        notice("info", "Rebuild mesh", "Building the world's mesh again from its depth maps…");
        try {
            const out = await jsonOf(await api.fetchApi("/imageviewer/atlas_rebuild", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ world_path: item.src.path }),
            }));
            const fresh = await this.previzAtlasReloadWorld(item);
            notice("info", "Mesh rebuilt", fresh ? "The cleaned mesh is showing." : "The mesh was rebuilt; re-open the world to see it.");
            return out;
        } catch (e) {
            notice("error", "Rebuild mesh", (e && e.message) || String(e));
            return null;
        } finally {
            this._atlasRebuilding = false;
        }
    },

    /** The Atlas menu's entries for how the world is shown. */
    previzAtlasViewEntries(world) {
        const item = world ? this.previzAtlasItem() : null;
        const need = "Open an Atlas world in the 3D space first.";
        const views = (item && this._atlasViewList && this._atlasViewList.id === item.id) ? this._atlasViewList.views : [];
        return [
            { label: `${item && item.atlasViews !== false ? "\u2713 " : ""}Show views`, disabled: !world,
              title: world ? "Every picture of the world at the camera Atlas has for it" : need,
              run: () => this.previzAtlasToggleViews() },
            { label: `${item && item.atlasPoints === true ? "\u2713 " : ""}Show as point cloud`, disabled: !world,
              title: world ? "Draw the world's mesh as its points, coloured by its pictures" : need,
              run: () => this.previzAtlasTogglePoints() },
            { label: "Camera from view", disabled: !world || !views.length,
              title: !world ? need : views.length ? "A scene camera where Atlas has a view" : "The world has no views with a camera",
              sub: views.map((v) => ({ label: `View ${v.id}${v.source ? ` · ${v.source}` : ""}`,
                                             run: () => this.previzAtlasCameraFromView(v) })) },
            { label: "Rebuild mesh", disabled: !world,
              title: world ? "Make the world's mesh again from its depth maps, cleaned (no spikes at the borders). Free."
                  : need, run: () => this.previzAtlasRebuild() },
        ];
    },
};

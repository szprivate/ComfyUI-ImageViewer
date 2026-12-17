// imageViewer_previzUsd.js
// The Outliner as the scene's USD graph (PrevizUsdMixin, assigned onto
// PrevizMixin at the end of imageViewer_mixinPreviz.js).
//
// Every row is a prim of the saved scene (its path in the row's tooltip), and
// a model's row unfolds into "Contents": the prims INSIDE its asset - a USD
// asset's own (asked of the server, composed, with the edits applied:
// GET /imageviewer/usd_tree), any other file's node tree as the page loaded
// it. A Contents row can be hidden (its eye), and a prim with variant sets
// shows a picker; both are kept on the item (`item.usd`, imageViewer_usdData.js)
// and saved as overrides in the scene, never in the asset. A model's payload
// can be unloaded (right-click, or the row's menu): it stays in the scene and
// in the file, and draws nothing until loaded again.
//
// A prim inside an asset can be TAKEN OUT as an object of its own (double-click
// its row, or its menu): a model item drawn from the same file at that prim
// (`src = {path, prim, from: {model, rel}}`), parented under the model where
// the prim stood, while the model hides that prim (an override). So it can be
// selected, moved, shaded and deleted like any object; "Put back" (or deleting
// it) shows the prim in the model again.
import { api } from "../../scripts/api.js";
import * as S from "./imageViewer_scene3d.js";
import * as U from "./imageViewer_usdData.js";
import { matchRange } from "./imageViewer_outlinerData.js";
import { outlinerIcon } from "./imageViewer_outlinerIcons.js";
import { notice } from "./imageViewer_exportUI.js";

const TREE_TTL_MS = 30000;

/** The Atlas view a node of a world's mesh was made from ("view_003" -> "3"), or "". */
function atlasViewOf(prim) {
    const m = /^view_0*(\d+)$/.exec((prim && prim.name) || "");
    return m ? m[1] : "";
}

export const PrevizUsdMixin = {
    // ── what is inside a model ───────────────────────────────────────────────

    /**
     * The prims inside a model's asset: [{rel, name, parent, type, variants, visible}] or null (not known yet).
     * A USD asset's are asked of the server only with `ask` (a Contents row opened): a layout
     * opened as a scene is hundreds of models of one file, and asking for every one at each
     * redraw took the page down (Pixar's Kitchen Set, 425 models).
     */
    previzUsdContents(item, { ask = true } = {}) {
        if (!item || item.kind !== "model" || !item.src) return null;
        if (U.isUsdSrc(item.src) && item.src.path) return this._previzUsdTree(item, ask);
        const view = this._model3d;
        return view && view.usdContentsOf ? view.usdContentsOf(item.id) : null;
    },

    /** The variant sets on the asset's root prim, {set: {choices, selection}} (USD assets only). */
    previzUsdRootVariants(item) {
        if (!item || !U.isUsdSrc(item.src) || !item.src.path) return {};
        const key = this._previzUsdTreeKey(item);
        const got = this._usdTrees && this._usdTrees.get(key);
        return (got && got.tree && got.tree.variants) || {};
    },

    _previzUsdTreeKey(item) {
        return `${item.src.path}|${item.src.prim || ""}|${U.editsKey(U.usdEdits(item))}`;
    },

    /** A USD asset's prim tree from the server, cached; the panel redraws when it arrives. */
    _previzUsdTree(item, ask = true) {
        const trees = this._usdTrees || (this._usdTrees = new Map());
        const key = this._previzUsdTreeKey(item);
        const got = trees.get(key);
        const now = Date.now();
        if (got && (!ask || got.pending || now - got.at < (got.tree && got.tree.error ? 3000 : TREE_TTL_MS))) return got.tree ? got.tree.prims : null;
        if (!ask) return null;
        const entry = { pending: true, at: now, tree: got ? got.tree : null };
        trees.set(key, entry);
        if (trees.size > 64) trees.delete(trees.keys().next().value);
        let url = `/imageviewer/usd_tree?path=${encodeURIComponent(item.src.path)}`;
        if (item.src.prim) url += `&prim=${encodeURIComponent(item.src.prim)}`;
        const edits = U.usdEdits(item);
        if (edits) url += `&usd=${encodeURIComponent(U.editsKey(edits))}`;
        // Read as text first: an answer that is not JSON (a proxy's page, a server error) is said
        // as it is, not as the browser's parse error (Safari: "The string did not match the expected pattern").
        fetch(api.apiURL(url)).then((r) => r.text().then((text) => {
            let d = null;
            try { d = JSON.parse(text); } catch (_) { /* said below */ }
            return { ok: r.ok, status: r.status, d, text };
        }))
            .then(({ ok, status, d, text }) => {
                if (ok && d && Array.isArray(d.prims)) { entry.tree = d; return; }
                const said = (d && d.error) || String(text || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
                entry.tree = { prims: [], variants: {}, error: `server answered ${status}${said ? `: ${said}` : ""}` };
            })
            .catch((e) => { entry.tree = { prims: [], variants: {}, error: String(e) }; })
            .finally(() => {
                entry.pending = false;
                entry.at = Date.now();
                this._previzUsdRedrawSoon();
            });
        return entry.tree ? entry.tree.prims : null;
    },

    /** Why a USD model's prims could not be read ("" when they were, or are not asked for yet). */
    previzUsdTreeError(item) {
        if (!item || !U.isUsdSrc(item.src) || !item.src.path || !this._usdTrees) return "";
        const got = this._usdTrees.get(this._previzUsdTreeKey(item));
        return (got && got.tree && got.tree.error) || "";
    },

    /** Several trees arriving together redraw the panel once. */
    _previzUsdRedrawSoon() {
        if (this._usdRedrawTimer) return;
        this._usdRedrawTimer = setTimeout(() => {
            this._usdRedrawTimer = null;
            if (this._previzRenderPanel) this._previzRenderPanel();
        }, 60);
    },

    /** Names inside a model as far as they are known, for the Outliner's search (asks nothing). */
    previzUsdContentNames(item) {
        const list = this.previzUsdContents(item, { ask: false });
        return list ? list.map((p) => p.name) : [];
    },

    /** Whether a model has a Contents row: a USD asset always (read when it is opened), else its loaded nodes. */
    previzUsdHasContents(item) {
        if (!item || item.kind !== "model" || !item.src || U.isUnloaded(item)) return false;
        if (U.isUsdSrc(item.src) && item.src.path) return true;
        return (this.previzUsdContents(item) || []).length > 0;
    },

    // ── edits ───────────────────────────────────────────────────────────────

    /** Hide / show (or switch off / on) a prim inside a model's asset; one undo step. */
    previzUsdSetOver(itemId, rel, patch) {
        const item = S.itemById(this.previzScene(), itemId);
        if (!item) return;
        this.previzSnapshot(patch && patch.visible === false ? "hide inside asset" : "edit inside asset");
        U.setOver(item, rel, patch);
        this.previzChanged({ reload: true });
    },

    /** The object taken out of `model` at `rel`, if any. */
    previzUsdTakenOut(model, rel, scene = this.previzScene()) {
        if (!model || !scene) return null;
        return scene.items.find((it) => it.src && it.src.from && it.src.from.model === model.id
                                        && it.src.from.rel === rel) || null;
    },

    /**
     * Take the prim at `rel` out of a USD model as an object of its own: placed where it
     * stood, parented under the model, the model hiding it. One undo step; selects it.
     * Answers the new item's id (or the one taken out before), null when it could not be.
     */
    async previzUsdTakeOut(modelId, rel) {
        const scene = this.previzScene();
        const model = S.itemById(scene, modelId);
        if (!model || !U.isUsdSrc(model.src) || !model.src.path || !rel) return null;
        const before = this.previzUsdTakenOut(model, rel, scene);
        if (before) { this.previzSelect(before.id); return before.id; }
        let url = `/imageviewer/usd_tree?path=${encodeURIComponent(model.src.path)}&place=${encodeURIComponent(rel)}`;
        if (model.src.prim) url += `&prim=${encodeURIComponent(model.src.prim)}`;
        let d = null;
        try {
            const r = await fetch(api.apiURL(url));
            const text = await r.text();
            try { d = JSON.parse(text); } catch (_) { d = { error: `server answered ${r.status}` }; }
            if (!r.ok && d && !d.error) d.error = `server answered ${r.status}`;
        } catch (e) { d = { error: String(e) }; }
        if (!d || !d.place) {
            notice("error", "Could not take it out", (d && d.error) || "no answer");
            return null;
        }
        // The scene may have changed while the server answered.
        const now = this.previzScene();
        const owner = S.itemById(now, modelId);
        if (!owner) return null;
        const pl = d.place;
        this.previzSnapshot(`take ${pl.name} out of ${owner.name}`);
        const item = S.makeModelItem({ path: model.src.path, prim: pl.prim, name: pl.name, format: "usd",
                                       from: { model: owner.id, rel } },
                                     S.uniqueName(now, pl.name));
        item.position = pl.position;
        item.rotation = pl.rotation;
        item.scale = pl.scale;
        item.parent = owner.id;
        U.setOver(owner, rel, { visible: false });
        const at = now.items.indexOf(owner);
        now.items.splice(at < 0 ? now.items.length : at + 1, 0, item);
        this._previzSelection = item.id;
        if (this._previzAlso) this._previzAlso.clear();
        this.previzChanged({ reload: true });
        return item.id;
    },

    /** Put objects taken out of a model back into it (removed; the model shows the prim again). */
    previzUsdPutBack(ids) {
        const scene = this.previzScene();
        const items = (ids || []).map((id) => S.itemById(scene, id)).filter((it) => it && it.src && it.src.from);
        if (!items.length) return 0;
        this.previzSnapshot(items.length > 1 ? `put back ${items.length} objects` : `put back ${items[0].name}`);
        const gone = new Set();
        const drop = (it) => {
            gone.add(it);
            // What was taken out of IT goes with it (its prim is inside); anything else moves up.
            for (const child of scene.items.filter((c) => c.parent === it.id)) {
                if (child.src && child.src.from && child.src.from.model === it.id) drop(child);
                else child.parent = it.parent;
            }
        };
        for (const it of items) drop(it);
        this._previzUsdShowTaken(gone);
        scene.items = scene.items.filter((it) => !gone.has(it));
        this._previzSelection = items[0].parent || (scene.items[0] && scene.items[0].id) || null;
        if (this._previzAlso) this._previzAlso.clear();
        this.previzChanged({ reload: true });
        return items.length;
    },

    /** The models that objects in `gone` were taken out of show those prims again (no undo step). */
    _previzUsdShowTaken(gone) {
        const scene = this.previzScene();
        for (const it of gone) {
            const from = it.src && it.src.from;
            if (!from) continue;
            const model = S.itemById(scene, from.model);
            if (model && !gone.has(model)) U.setOver(model, from.rel, { visible: true });
        }
    },

    // ── parts inside a model: its Skeleton, its Contents, one prim ─────────────
    //
    // A click on one of those rows selects the model (its Channel Box, its gizmo) AND marks the row as the
    // part picked (`_olPart`), so Delete takes that part out of the model instead of the whole model.
    // "Deleted" inside an asset is an override, never a change to the file: a prim is switched off
    // (`active: false`, saved as a deactivated prim in the scene), a skeleton is `item.noSkeleton`
    // (the meshes stay, in their bind pose, without bones). Undo, or the row menus' Restore, bring them back.

    /** Select a part inside a model: {model, kind: "skeleton" | "contents" | "prim" | "bone", rel}. */
    previzSelectPart(part) {
        if (!part || !S.itemById(this.previzScene(), part.model)) return;
        this.previzSelect(part.model);
        this._olPart = { model: part.model, kind: part.kind, rel: part.rel || "" };
        this._previzRenderPanel();
    },

    /** Whether that part is the one picked. */
    previzPartSelected(modelId, kind, rel = "") {
        const p = this._olPart;
        return !!p && p.model === modelId && p.kind === kind && (p.rel || "") === (rel || "")
            && this._previzSelection === modelId;
    },

    /** Delete a part inside a model (one undo step); the model stays selected. */
    previzDeletePart(part) {
        const scene = this.previzScene();
        const model = part && S.itemById(scene, part.model);
        if (!model) return false;
        if (part.kind === "skeleton") return this.previzDeleteSkeleton(model.id);
        if (part.kind === "atlasview") return this.previzAtlasSetViewsHidden(model, [part.rel], true);
        if (part.kind === "bone") {
            notice("info", "A single bone cannot be deleted", "Select the Skeleton row to delete the whole skeleton.");
            return false;
        }
        let rels;
        if (part.kind === "contents") {
            const prims = this.previzUsdContents(model, { ask: false });
            if (!prims) { notice("info", "Not deleted", "Its contents are not read yet: open the Contents row first."); return false; }
            rels = prims.filter((p) => !p.parent).map((p) => p.rel);
        } else rels = [part.rel];
        // A prim taken out as an object of its own goes as that object.
        const taken = rels.map((rel) => this.previzUsdTakenOut(model, rel, scene)).filter(Boolean);
        const off = new Set(this._previzDeletedInside(model));
        rels = rels.filter((rel) => rel && !off.has(rel) && !this.previzUsdTakenOut(model, rel, scene));
        if (!rels.length && !taken.length) return false;
        const what = part.kind === "contents" ? `delete contents of ${model.name}` : `delete ${rels[0] ? rels[0].split("/").pop() : "prim"} in ${model.name}`;
        this.previzSnapshot(what);
        for (const rel of rels) U.setOver(model, rel, { active: false });
        if (taken.length) {
            const gone = new Set();
            for (const it of taken) { gone.add(it); for (const d of S.descendantsOf(scene, it.id)) gone.add(d); }
            // Their prims stay switched off in the model: deleted, not put back.
            for (const it of gone) if (it.src && it.src.from && it.src.from.model === model.id) U.setOver(model, it.src.from.rel, { active: false });
            scene.items = scene.items.filter((it) => !gone.has(it));
        }
        this._previzSelection = model.id;
        if (this._previzAlso) this._previzAlso.clear();
        this._olPart = part.kind === "contents" ? { model: model.id, kind: "contents", rel: "" } : null;
        this.previzChanged({ reload: true });
        return true;
    },

    /** Delete a model's skeleton (and the rig built on it): its meshes stay, in their bind pose. One undo step. */
    previzDeleteSkeleton(modelId) {
        const scene = this.previzScene();
        const model = S.itemById(scene, modelId);
        if (!model || model.kind !== "model" || model.noSkeleton) return false;
        this.previzSnapshot(`delete skeleton of ${model.name}`);
        if (this._previzRigDrop) this._previzRigDrop(model.id);
        model.noSkeleton = true;
        this._previzSelection = model.id;
        if (this._previzAlso) this._previzAlso.clear();
        this._olPart = null;
        this.previzChanged({ reload: true });
        return true;
    },

    /** Bring back what was deleted inside a model: `rels` (all when null) and, with `skeleton`, its skeleton. */
    previzRestoreInside(modelId, { rels = null, skeleton = false } = {}) {
        const model = S.itemById(this.previzScene(), modelId);
        if (!model) return 0;
        const off = this._previzDeletedInside(model).filter((rel) => !rels || rels.includes(rel));
        const bones = skeleton && model.noSkeleton;
        if (!off.length && !bones) return 0;
        this.previzSnapshot(bones && !off.length ? `restore skeleton of ${model.name}` : `restore inside ${model.name}`);
        for (const rel of off) U.setOver(model, rel, { active: true });
        if (bones) delete model.noSkeleton;
        this.previzChanged({ reload: true });
        return off.length + (bones ? 1 : 0);
    },

    /** The prims deleted (switched off) inside a model. */
    _previzDeletedInside(model) {
        const overs = (model && model.usd && model.usd.overs) || {};
        return Object.keys(overs).filter((rel) => overs[rel] && overs[rel].active === false);
    },

    /** Pick a variant of a variant set inside a model's asset ("" = the asset's own pick). */
    previzUsdSetVariant(itemId, rel, set, choice) {
        const item = S.itemById(this.previzScene(), itemId);
        if (!item) return;
        this.previzSnapshot("pick variant");
        U.setVariant(item, rel, set, choice || null);
        this.previzChanged({ reload: true });
    },

    /** Unload (or load again) the payloads of the selected models; one undo step. */
    previzUsdSetUnloaded(ids, unloaded) {
        const scene = this.previzScene();
        const items = (ids || []).map((id) => S.itemById(scene, id)).filter((it) => it && it.kind === "model");
        if (!items.length) return 0;
        this.previzSnapshot(unloaded ? "unload" : "load");
        for (const it of items) U.setUnloaded(it, unloaded);
        this.previzChanged({ reload: true });
        return items.length;
    },

    /** The row menu's entries for models: Unload / Load. */
    _previzUsdMenuEntries(ids) {
        const scene = this.previzScene();
        const models = ids.map((id) => S.itemById(scene, id)).filter((it) => it && it.kind === "model");
        if (!models.length) return [];
        const taken = models.filter((it) => it.src && it.src.from && S.itemById(scene, it.src.from.model));
        const back = taken.length ? [{ label: taken.length > 1 ? `Put ${taken.length} back` : `Put back into ${S.itemById(scene, taken[0].src.from.model).name}`,
                                      title: "Remove it and show the prim inside the model again",
                                      run: () => this.previzUsdPutBack(taken.map((m) => m.id)) }] : [];
        const anyLoaded = models.some((it) => !U.isUnloaded(it));
        const n = models.length > 1 ? ` ${models.length} models` : "";
        // What was deleted inside a model (its skeleton, prims): brought back from its menu.
        const lead = models[models.length - 1];
        const off = this._previzDeletedInside(lead).length;
        const restore = [
            ...(lead.noSkeleton ? [{ label: "Restore skeleton", title: "Bring back the file's bones (and its animation)",
                                     run: () => this.previzRestoreInside(lead.id, { rels: [], skeleton: true }) }] : []),
            ...(off ? [{ label: `Restore deleted contents (${off})`, title: "Bring back the prims deleted inside it",
                         run: () => this.previzRestoreInside(lead.id) }] : []),
        ];
        return ["-", ...back, ...restore, anyLoaded
            ? { label: `Unload${n}`, title: "Keep it in the scene and the file, but do not read or draw its mesh",
                run: () => this.previzUsdSetUnloaded(models.map((m) => m.id), true) }
            : { label: `Load${n}`, run: () => this.previzUsdSetUnloaded(models.map((m) => m.id), false) }];
    },

    // ── the rows ────────────────────────────────────────────────────────────

    /** The prim paths every row has in a saved scene (cached per draw). */
    previzUsdPrimPaths(scene) {
        return U.primPaths(scene || this.previzScene());
    },

    /**
     * Under a model in the Outliner: one "Contents" row (folded at first) and the
     * prims inside its asset as a tree, each with its eye and, with variant sets, a picker.
     */
    _previzContentsRows(model, depth, doc, scene, list, needle = "") {
        if (U.isUnloaded(model)) return;
        // An Atlas world's views (its cameras) come first (imageViewer_previzAtlasViews.js).
        if (this._previzAtlasViewRows) this._previzAtlasViewRows(model, depth, doc, scene, list, needle);
        const usd = U.isUsdSrc(model.src) && !!model.src.path;
        const open = this._previzContentsOpen || (this._previzContentsOpen = new Set());
        const closed = this._previzContentsClosed || (this._previzContentsClosed = new Set());
        const key = `${model.id}:contents`;
        // A USD asset's prims are read from the server only once its Contents row is opened.
        const prims = this.previzUsdContents(model, { ask: !usd || open.has(key) });
        const rootVariants = this.previzUsdRootVariants(model);
        if (!usd && (!prims || (!prims.length && !Object.keys(rootVariants).length))) return;
        // A USD asset's row stays when its prims could not be read (it says why) or it has none:
        // a row that vanished once it was opened looked like an Outliner that stops at the first level.
        const error = usd ? this.previzUsdTreeError(model) : "";
        const searching = !!needle && !!prims && prims.some((p) => matchRange(p.name, needle));
        const isOpen = searching || open.has(key);
        const label = error ? "Contents (could not be read)"
            : prims ? (prims.length ? `Contents (${prims.length} prim${prims.length === 1 ? "" : "s"})` : "Contents (empty)")
            : (isOpen ? "Contents (reading…)" : "Contents");
        const head = this._previzUsdRow(doc, depth, label,
            { icon: "contents",
              title: error ? `${model.src.path}\n${error}`
                  : usd ? `The prims of ${model.src.path.split(/[\\/]/).pop()}; changes here are saved as overrides in the scene`
                         : "The model's node tree; hidden nodes are saved as overrides in the scene",
              fold: { open: isOpen, toggle: () => (open.has(key) ? open.delete(key) : open.add(key)) },
              context: searching, selected: this.previzPartSelected(model.id, "contents"),
              onclick: () => this.previzSelectPart({ model: model.id, kind: "contents" }) });
        head.oncontextmenu = (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.previzSelectPart({ model: model.id, kind: "contents" });
            const off = this._previzDeletedInside(model).length;
            this._previzOpenMenu([
                { label: "Delete contents", disabled: !prims || !prims.some((p) => !p.parent),
                  title: "Delete every prim inside the model (Delete); an override in the scene, the file is not changed",
                  run: () => this.previzDeletePart({ model: model.id, kind: "contents" }) },
                { label: off ? `Restore deleted (${off})` : "Restore deleted", disabled: !off,
                  run: () => this.previzRestoreInside(model.id) },
                "-",
                { label: `Select ${model.name}`, run: () => this.previzSelect(model.id) },
            ], e.clientX, e.clientY);
        };
        // The asset root's variant sets sit on the Contents row itself.
        this._previzUsdVariantPickers(doc, head, model, "", rootVariants);
        list.append(head);
        if (error) head.classList.add("ol-error");
        if (isOpen && error) {
            const why = this._previzUsdRow(doc, depth + 1, error, { icon: "contents", title: error });
            why.classList.add("ol-error");
            list.append(why);
            return;
        }
        if (!isOpen || !prims) return;
        const rows = U.contentRows(prims, { needle: searching ? needle : "",
                                            isClosed: (rel) => closed.has(`${model.id}:prim:${rel}`) });
        for (const r of rows) {
            const p = r.prim;
            const ck = `${model.id}:prim:${p.rel}`;
            const taken = this.previzUsdTakenOut(model, p.rel, scene);
            const hidden = !taken && (U.hiddenByOvers(model, p.rel) || p.visible === false);
            const own = (model.usd && model.usd.overs && model.usd.overs[p.rel]) || {};
            const deleted = !taken && (own.active === false || p.active === false);
            const row = this._previzUsdRow(doc, depth + 1 + r.depth, p.name, {
                icon: /Mesh$/.test(p.type || "") || ["Cube", "Sphere", "Cylinder", "Cone", "Capsule", "Plane"].includes(p.type) ? "mesh" : "group",
                title: `${p.rel}${p.type ? `  (${p.type})` : ""}${(p.arcs || []).length ? `\n${p.arcs.map((a) => `${a.kind}: ${a.asset || "this stage"}`).join("\n")}` : ""}`,
                fold: r.hasKids && { open: r.open, toggle: () => (closed.has(ck) ? closed.delete(ck) : closed.add(ck)) },
                context: r.context, needle: searching ? needle : "", hidden, deleted,
                selected: !taken && this.previzPartSelected(model.id, "prim", p.rel),
                onclick: () => (taken ? this.previzSelect(taken.id) : this.previzSelectPart({ model: model.id, kind: "prim", rel: p.rel })),
            });
            row.dataset.rel = p.rel;
            row.dataset.model = model.id;
            const why = p.proxy ? "It lies inside an instance: it cannot be taken out on its own" : "";
            if (taken) {
                row.classList.add("ol-taken");
                row.dataset.taken = taken.id;
                row.querySelector(".previz-name").title += `\nTaken out as the object "${taken.name}"`;
            } else if (deleted) {
                row.title = "Deleted inside the model (right-click: Restore)";
            } else if (!usd && atlasViewOf(p)) {
                // An Atlas world's mesh is a piece per view (view_003 ...): the piece leads to its view's row.
                const vid = atlasViewOf(p);
                row.title = `The surface made from Atlas view ${vid}'s depth. Double-click to pick that view`;
                row.ondblclick = (e) => { e.stopPropagation(); this.previzAtlasPickView(model, vid); };
            } else {
                row.title = why || (usd ? "Double-click to make it an object of its own" : "");
                if (usd) row.ondblclick = (e) => { e.stopPropagation(); if (!why) this.previzUsdTakeOut(model.id, p.rel); };
            }
            row.oncontextmenu = (e) => {
                e.preventDefault();
                e.stopPropagation();
                this._previzOpenMenu(taken ? [
                    { label: `Select ${taken.name}`, run: () => this.previzSelect(taken.id) },
                    { label: `Put back into ${model.name}`, run: () => this.previzUsdPutBack([taken.id]) },
                ] : deleted ? [
                    { label: "Restore", disabled: own.active !== false, title: own.active !== false ? "Switched off in the file itself" : "",
                      run: () => this.previzRestoreInside(model.id, { rels: [p.rel] }) },
                    { label: `Select ${model.name}`, run: () => this.previzSelect(model.id) },
                ] : [
                    ...(!usd && atlasViewOf(p) ? [{ label: `Pick Atlas view ${atlasViewOf(p)}`,
                                                    run: () => this.previzAtlasPickView(model, atlasViewOf(p)) },
                                                  { label: `Look through Atlas view ${atlasViewOf(p)}`,
                                                    run: () => this.previzAtlasLookThroughView(model, atlasViewOf(p)) }] : []),
                    { label: "Make it an object", disabled: !!why || !usd, title: why || "Selectable, movable and shadeable on its own; the model hides it",
                      run: () => this.previzUsdTakeOut(model.id, p.rel) },
                    { label: "Delete", title: "Delete it inside the model (Delete); an override in the scene, the file is not changed",
                      run: () => this.previzDeletePart({ model: model.id, kind: "prim", rel: p.rel }) },
                    { label: `Select ${model.name}`, run: () => this.previzSelect(model.id) },
                ], e.clientX, e.clientY);
            };
            this._previzUsdVariantPickers(doc, row, model, p.rel, p.variants || {});
            if ((p.arcs || []).length) {
                const arc = doc.createElement("span");
                arc.className = "ol-arc";
                arc.textContent = p.arcs.some((a) => a.kind === "payload") ? "P" : "R";
                arc.title = p.arcs.map((a) => `${a.kind}: ${a.asset || "this stage"}`).join("\n");
                row.querySelector(".ol-end").prepend(arc);
            }
            if (taken) {
                const mark = doc.createElement("span");
                mark.className = "ol-arc ol-taken-mark";
                mark.textContent = "↗";
                mark.title = `Taken out as "${taken.name}"`;
                row.querySelector(".ol-end").append(mark);
                list.append(row);
                continue;
            }
            if (deleted) { list.append(row); continue; }
            const off = own.visible === false;
            const eye = this._olRowBtn(doc, "previz-eye" + (hidden ? " off" : ""), hidden ? "eyeOff" : "eye",
                off ? "Show it again (takes the override off)" : "Hide it (an override in the scene, the asset is not changed)",
                () => this.previzUsdSetOver(model.id, p.rel, { visible: off }));
            row.querySelector(".ol-end").append(eye);
            list.append(row);
        }
    },

    /** One Contents row: indent, arrow, icon, name, and an `.ol-end` for its marks. */
    _previzUsdRow(doc, depth, label, opts = {}) {
        const row = doc.createElement("div");
        row.className = "previz-item previz-prim ol-row" + (opts.context ? " context" : "")
            + (opts.hidden ? " hidden-item" : "") + (opts.deleted ? " ol-deleted" : "") + (opts.selected ? " selected" : "");
        row.dataset.kind = "contents";
        const kind = doc.createElement("span");
        kind.className = "ol-kind";
        kind.dataset.kind = "contents";
        kind.append(outlinerIcon(doc, opts.icon || "group"));
        const name = doc.createElement("span");
        name.className = "previz-name";
        this._olName(doc, name, label, opts.needle || "");
        name.title = opts.title || label;
        const end = doc.createElement("span");
        end.className = "ol-end";
        row.append(this._olIndent(doc, depth), this._olTwisty(doc, opts.fold || null), kind, name, end);
        if (opts.onclick) row.onclick = opts.onclick;
        return row;
    },

    /** A select per variant set of the prim at `rel`, into the row's `.ol-end`. */
    _previzUsdVariantPickers(doc, row, model, rel, variants) {
        const end = row.querySelector(".ol-end");
        const mine = (model.usd && model.usd.variants && model.usd.variants[rel]) || {};
        for (const [set, info] of Object.entries(variants || {})) {
            const sel = doc.createElement("select");
            sel.className = "ol-variant";
            sel.title = `Variant set "${set}"`;
            sel.dataset.set = set;
            const choices = (info && info.choices) || [];
            for (const c of choices) {
                const o = doc.createElement("option");
                o.value = c;
                o.textContent = c;
                sel.append(o);
            }
            sel.value = mine[set] || (info && info.selection) || choices[0] || "";
            sel.onclick = (e) => e.stopPropagation();
            sel.onpointerdown = (e) => e.stopPropagation();
            sel.onchange = () => this.previzUsdSetVariant(model.id, rel, set, sel.value);
            end.append(sel);
        }
    },
};

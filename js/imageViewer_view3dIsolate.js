// imageViewer_view3dIsolate.js
//
// Solo the selection (Ctrl+1): the view draws only some items - the ones that
// were selected and everything under them - until it is switched off again.
// It is a way of looking, like the Display menu: nothing in the scene changes,
// nothing is saved, renders and playblasts still draw everything.
//
// Hidden the way the Display menu hides a kind: every drawable of an item that
// is not soloed is moved onto ISOLATE_LAYER, which no view camera and no picking
// ray looks at (`_isoApply`, run at the end of `_dispApply` before each frame).
// An item's parent stays in place, only its own meshes go, so a soloed child
// still stands where its parents put it. Splats are drawn by `visible`.

export const ISOLATE_LAYER = 28;

/** The items to show: `ids` and every item under one of them. */
export function isolateShown(items, ids) {
    const shown = new Set(ids || []);
    const kids = new Map();
    for (const it of items || []) {
        if (!it || !it.parent) continue;
        if (!kids.has(it.parent)) kids.set(it.parent, []);
        kids.get(it.parent).push(it.id);
    }
    const todo = [...shown];
    while (todo.length) {
        for (const k of kids.get(todo.pop()) || []) if (!shown.has(k)) { shown.add(k); todo.push(k); }
    }
    return shown;
}

export const View3DIsolateMixin = {
    /** The soloed ids, or null when everything is shown. */
    isolatedIds() { return this._isolate ? [...this._isolate] : null; },

    /** Solo `ids` (null or [] = show everything again). */
    setIsolate(ids) {
        const list = Array.isArray(ids) ? ids.filter(Boolean) : [];
        this._isolate = list.length ? new Set(list) : null;
        this._isoBadge();
        this.requestRender();
    },

    /** Before a frame: the drawables of items not soloed go onto ISOLATE_LAYER. */
    _isoApply() {
        if (!this._isolate) return;
        const items = (this.scene3d && this.scene3d.items) || [];
        // Items deleted since leave the set; when none is left, everything shows again.
        const known = new Set(items.map((it) => it.id));
        for (const id of [...this._isolate]) if (!known.has(id)) this._isolate.delete(id);
        if (!this._isolate.size) { this.setIsolate(null); return; }
        const shown = isolateShown(items, this._isolate);
        const roots = new Set();
        for (const entry of this._entries.values()) if (entry.root) roots.add(entry.root);
        const hide = (o) => {
            o.layers.set(ISOLATE_LAYER);
            if (o.userData && o.userData.imageViewerSplat && !this._rendering) o.visible = false;
        };
        // The item's own objects only: another item's root below it is that item's.
        const own = (obj, fn) => {
            fn(obj);
            for (const c of obj.children) if (!roots.has(c)) own(c, fn);
        };
        for (const [id, entry] of this._entries) {
            if (shown.has(id)) continue;
            if (entry.root) for (const c of entry.root.children) if (!roots.has(c)) own(c, hide);
            if (entry.helper) entry.helper.traverse(hide);
            if (entry.aimViz) entry.aimViz.traverse((o) => { if (o !== entry.aimViz) hide(o); });
        }
        // A hidden model's joints go too (by `visible`: _jointsSync sets it again every frame).
        if (this._joints) {
            for (const [id, j] of this._joints) if (!shown.has(id) && j && j.group) j.group.visible = false;
        }
    },

    /** The note in the stage's corner while something is soloed; a click shows everything again. */
    _isoBadge() {
        if (!this.stage) return;
        let b = this._isoBadgeEl;
        if (!this._isolate) { if (b) b.style.display = "none"; return; }
        if (!b) {
            b = this._isoBadgeEl = this.doc.createElement("button");
            b.type = "button";
            b.className = "model-iso-badge";
            b.title = "Show everything again (Ctrl+1)";
            b.addEventListener("pointerdown", (e) => e.stopPropagation());
            b.addEventListener("click", (e) => {
                e.stopPropagation();
                this.setIsolate(null);
                if (this.hooks && this.hooks.onIsolate) this.hooks.onIsolate(null);
            });
            this.stage.appendChild(b);
        }
        const n = this._isolate.size;
        b.textContent = `Solo: ${n} selected item${n === 1 ? "" : "s"} · show all`;
        b.style.display = "";
    },
};

// imageViewer_view3dAltDup.js
// Alt+drag on a gizmo handle duplicates: the drag moves (turns, scales) copies
// and the originals stay where they were. A mixin on Model3DView.
//
// Alt is also the navigation key (Alt+left tumbles), so the press only becomes
// a duplicate when it lands on a handle of the gizmo; anywhere else Alt+left
// tumbles as before. The view moves the objects it already has while the drag
// runs; a ghost of each one is left at its start so the copy that will stay
// there is seen. When the drag ends the panel (previzAltDupEnd) makes the
// copies where the drag took the originals and puts the originals back, which
// reads, after the reload, as the copies having moved.
export const View3DAltDupMixin = {

    /** Whether an Alt press here should duplicate rather than tumble. */
    _altDupHot(e) {
        if (!e.altKey || e.button !== 0) return false;
        if (!this.hooks.onAltDupStart || !this.gizmo || !this.gizmo.object || !this.gizmo.axis) return false;
        if (this.gizmoMode === "select" || this.pivotMode || this._me || this._walk) return false;
        // A camera's look-at handle is not the object.
        if (this._aimGizmoHot && this._aimGizmoHot()) return false;
        return true;
    },

    /** From _onPointerDown: an Alt press on a handle is the gizmo's, and arms the copy. */
    _altDupDown(e) {
        if (!this._altDupHot(e)) return false;
        this._altDupArmed = true;
        // The orbit controls leave the left button alone (a flat pane pans with Alt+left).
        if (this.controls) this.controls.mouseButtons = { ...this.controls.mouseButtons, LEFT: null };
        return true;
    },

    /** The gizmo's dragging-changed: starting -> the panel takes note, ghosts are left; ending -> the copies. */
    _altDupDragging(on) {
        if (on) {
            const armed = this._altDupArmed;
            this._altDupArmed = false;
            if (!armed) return;
            const tops = this.hooks.onAltDupStart();
            if (!tops || !tops.length) return;
            this._altDupGhostsMake(tops);
            this._altDupOn = true;
            return;
        }
        this._altDupArmed = false;
        if (!this._altDupOn) return;
        this._altDupOn = false;
        this._altDupGhostsDrop();
        if (this.hooks.onAltDupEnd) this.hooks.onAltDupEnd();
    },

    /** Whether an Alt-drag copy is running (tests). */
    altDupActive() { return !!this._altDupOn; },

    _altDupGhostsMake(ids) {
        this._altDupGhostsDrop();
        const ghosts = [];
        for (const id of ids) {
            const entry = this._entries.get(id);
            const root = entry && entry.root;
            if (!root || !root.parent) continue;
            const ghost = root.clone(true);
            ghost.name = "altdupghost";
            ghost.traverse((o) => {
                // Not something to pick, snap to or count as the item.
                o.raycast = () => {};
                if (o.userData) { delete o.userData.imageViewerItemId; o.userData.imageViewerGhost = true; }
                // A skinned mesh's clone still reads the original's bones, which are moving.
                if (o.isSkinnedMesh) o.visible = false;
            });
            root.parent.add(ghost);
            ghosts.push(ghost);
        }
        this._altDupGhosts = ghosts;
        this.requestRender();
    },

    _altDupGhostsDrop() {
        for (const g of this._altDupGhosts || []) if (g.parent) g.parent.remove(g);
        this._altDupGhosts = null;
    },
};

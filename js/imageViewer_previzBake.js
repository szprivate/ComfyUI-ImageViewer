// imageViewer_previzBake.js
// Bake animation in the 3D space (Sebastian 2026-12-17: "add the option to bake animation"):
// Animate > Bake animation… for the selection (or everything that moves), and the Curve
// Editor's Bake… for the curves on screen. The arithmetic is imageViewer_bakeAnim.js.

import { bakeAnimation, animatedProps } from "./imageViewer_bakeAnim.js";
import * as S from "./imageViewer_scene3d.js";
import { notice } from "./imageViewer_exportUI.js";

export const PrevizBakeMixin = {
    /** The items a bake from the menu takes: the selection, else every item that moves. */
    _previzBakeIds() {
        const sel = this.previzSelectedIds ? this.previzSelectedIds() : [];
        if (sel.length) return sel;
        const scene = this.previzScene();
        return (scene && scene.items || []).filter((it) => animatedProps(it).length).map((it) => it.id);
    },

    /**
     * Bake as one undo step. opts: bakeAnimation's (from, to, step, props, flatten,
     * constraints, simplify). Returns its answer, or null when nothing was baked.
     */
    previzBakeAnimation(ids, opts = {}) {
        const scene = this.previzScene();
        if (!scene) return null;
        const list = (ids && ids.length ? ids : this._previzBakeIds()).filter((id) => S.itemById(scene, id));
        if (!list.length) {
            notice("info", "Bake animation", "Nothing to bake: select something that moves.");
            return null;
        }
        const b = this.getTimelineBounds ? this.getTimelineBounds() : { min: 0, max: 0 };
        const o = { from: b.min, to: b.max, ...opts };
        this.previzSnapshot("bake animation");
        const res = bakeAnimation(scene, list, o);
        if (!res.keys) {
            this._undoState().past.pop();             // nothing changed: no undo step
            this._previzRefreshUndoButtons();
            notice("info", "Bake animation", "Nothing moves on the items picked.");
            return null;
        }
        this.previzChanged();
        let msg = `${res.keys} keys on ${res.items.length} item${res.items.length === 1 ? "" : "s"}, frames ${res.from}-${res.to}.`;
        if (res.clips.length) msg += " Clips in the Clip Sequencer still play on top of them: mute them to see the keys alone.";
        notice("info", "Baked", msg);
        return res;
    },

    /** A small form for the bake; `anchor` is where it opens (the stage's corner when none). */
    previzBakeDialog(anchor = null, { ids = null, props = null } = {}) {
        let a = anchor, temp = null;
        if (!a) {
            const view = this._modelView && this._modelView();
            const host = (view && view.stage) || this.container;
            if (!host) return null;
            temp = host.ownerDocument.createElement("div");
            temp.className = "bake-anchor";
            temp.style.cssText = "position:absolute;left:40px;top:8px;width:1px;height:1px;pointer-events:none";
            host.append(temp);
            a = temp;
        }
        const b = this.getTimelineBounds ? this.getTimelineBounds() : { min: 0, max: 0 };
        const last = this._previzBakeLast || {};
        const pop = this._dsAskFields(a, [
            { name: "from", label: "From frame", value: b.min },
            { name: "to", label: "To frame", value: b.max },
            { name: "step", label: "A key every … frames", value: last.step ?? 1, min: 1 },
            { name: "simplify", label: "Simplify (% of range, 0 = off)", value: last.simplify ?? 0, step: 0.1, min: 0 },
            { name: "flatten", label: "Fold in animation layers", type: "checkbox", value: last.flatten ?? true },
            { name: "constraints", label: "Take baked constraints off", type: "checkbox", value: last.constraints ?? true },
        ], (v) => {
            this._previzBakeLast = { step: v.step, simplify: v.simplify, flatten: v.flatten, constraints: v.constraints };
            this.previzBakeAnimation(ids, { from: v.from, to: v.to, step: v.step, simplify: v.simplify / 100,
                flatten: v.flatten, constraints: v.constraints, props });
        });
        if (pop) pop.classList.add("bake-pop");
        if (temp) {
            // The anchor goes with the form.
            const gone = new MutationObserver(() => { if (!pop.isConnected) { temp.remove(); gone.disconnect(); } });
            gone.observe(pop.parentNode, { childList: true });
        }
        return pop;
    },
};

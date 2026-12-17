// imageViewer_keyJump.js
//
// Jump to the next / previous key (Sebastian 2026-12-17, issue #371): the
// transport's key buttons either side of the frame steps, and , / . over the
// viewer. The keys are the ones the timeline's key strip (#kf-ticks) shows -
// whoever drew it (the 3D space, Comp, Roto, a node's animated parameters)
// writes each tick's frame into data-frame - so the jump goes to what is seen.

/** The next key after `cur` (dir 1) or the last one before it (dir -1); null when there is none. */
export function keyJumpTarget(frames, cur, dir) {
    const c = Math.round(Number(cur) || 0);
    let best = null;
    for (const raw of frames || []) {
        const f = Number(raw);
        if (!Number.isFinite(f)) continue;
        if (dir > 0 ? f > c && (best === null || f < best) : f < c && (best === null || f > best)) best = f;
    }
    return best;
}

export const KeyJumpMixin = {
    /** The frames of the keys on the timeline's key strip now, sorted. */
    timelineKeyFrames() {
        const host = this.container && this.container.querySelector("#kf-ticks");
        if (!host) return [];
        const out = new Set();
        for (const t of host.querySelectorAll(".kf-tick[data-frame]")) {
            const f = Number(t.dataset.frame);
            if (Number.isFinite(f)) out.add(f);
        }
        return [...out].sort((a, b) => a - b);
    },

    /** Go to the next (1) or previous (-1) key; false when there is none that way. */
    jumpToKey(dir) {
        // A 3D tab's strip can be a moment behind the selection: draw it first.
        if (this.isPrevizTab && this.isPrevizTab() && this._previzRenderTicks) this._previzRenderTicks();
        const f = keyJumpTarget(this.timelineKeyFrames(), this.currentFrame, dir);
        if (f === null) return false;
        if (this.isPlaying && this.stop) this.stop();
        this.setFrame(f);
        return true;
    },
};

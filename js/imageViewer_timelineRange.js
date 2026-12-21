/**
 * The playback range (in and out) on the transport's Timeline, and Ctrl-click on a Mac
 * (Sebastian 2026-12-18: "in Safari, Ctrl-clicking on the Timeline is bringing up Safari's right click
 * menu. This makes it hard to set in- and outs for the playback range").
 *
 * **Ctrl-click on a Mac.** macOS takes Ctrl + click as a right click: the browser sends the press and then
 * a `contextmenu` event, and Safari opens its own menu over the page, which ends the Ctrl-drag. The viewer
 * uses Ctrl + click and Ctrl + drag for its own work (the range on the Timeline and on the Edit ruler,
 * Ctrl to toggle a selection in lists and editors), so inside the viewer a `contextmenu` that follows a
 * Ctrl press on a Mac is that press's, not a right click: it is stopped before anything sees it (no
 * Safari menu, and no menu of the viewer's either). A right click (the second button, two fingers on the
 * trackpad) still opens the menus. `_ctrlClickInstall` puts two capture listeners on the container, so
 * they go with it into a popped-out window. Some Mac browsers report a Ctrl-click press as the SECOND
 * button: `isLeftPress` counts that as a left press for the places that ask for button 0.
 *
 * **The Timeline's right-click menu.** Set in here / Set out here (the frame under the pointer), the same
 * at the playhead, Clear in / Clear out / Clear in and out. `timelineSetMark` / `timelineClearMark` /
 * `timelineSetRange`; on an Edit tab whose cut is on screen the range is the cut's (`_editTlSetRange`), so
 * the Edit ruler shows it too.
 */

/** Whether this browser runs on a Mac (or an iPad, which takes Ctrl-click the same way). */
export function isMacLike(nav = (typeof navigator !== "undefined" ? navigator : null)) {
    if (!nav) return false;
    const p = `${(nav.userAgentData && nav.userAgentData.platform) || ""} ${nav.platform || ""}`;
    if (/mac|iphone|ipad|ipod/i.test(p)) return true;
    return /Macintosh|Mac OS X/.test(nav.userAgent || "");
}

/** A press of the first button - or, on a Mac, a Ctrl-click a browser reported as the second. */
export function isLeftPress(e, mac = isMacLike()) {
    if (!e) return false;
    if (e.button === 0) return true;
    return !!(mac && e.button === 2 && e.ctrlKey);
}

/** How long after a Ctrl press its `contextmenu` may come (Safari sends it right after the press). */
export const CTRL_CLICK_MS = 1500;

/** Whether a `contextmenu` at `now` is the Ctrl-click pressed at `downAt` (ms; 0 = none). Pure. */
export function isCtrlClickMenu(ev, downAt, now, mac) {
    if (!mac || !ev || !ev.ctrlKey || !downAt) return false;
    const dt = now - downAt;
    return dt >= 0 && dt <= CTRL_CLICK_MS;
}

const fin = (v) => Number.isFinite(v);

/** The range with its in (or out) at `frame` inside min..max, the other end pushed along where they would cross. Pure. */
export function rangeWithMark(range, which, frame, min, max) {
    const lo = Math.round(min), hi = Math.max(lo, Math.round(max));
    const f = Math.max(lo, Math.min(hi, Math.round(frame)));
    const r = range && fin(range.start) && fin(range.end) ? range : { start: lo, end: hi };
    return which === "in"
        ? { start: f, end: Math.max(f, Math.min(hi, Math.round(r.end))) }
        : { start: Math.min(f, Math.max(lo, Math.round(r.start))), end: f };
}

/** The range without its in (or out): that end goes back to min (max); null when nothing is left marked. Pure. */
export function rangeWithoutMark(range, which, min, max) {
    if (!range || !fin(range.start) || !fin(range.end)) return null;
    const lo = Math.round(min), hi = Math.max(lo, Math.round(max));
    const next = which === "in" ? { start: lo, end: Math.round(range.end) } : { start: Math.round(range.start), end: hi };
    return next.start <= lo && next.end >= hi ? null : next;
}

/** The frame under client x on a bar spanning `rect`, for bounds min..max. Pure. */
export function frameAtX(clientX, rect, min, max) {
    const total = Math.max(0, max - min);
    const share = rect && rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0;
    return min + Math.round(share * total);
}

export const TimelineRangeMixin = {

    /** Once, on the container (it goes with the container into a popped-out window). */
    _ctrlClickInstall() {
        const c = this.container;
        if (!c || c._ivCtrlClick) return;
        c._ivCtrlClick = true;
        const mac = isMacLike();
        if (!mac) return;
        const down = (e) => { this._ctrlDownAt = e.ctrlKey && (e.button === 0 || e.button === 2) ? performance.now() : 0; };
        c.addEventListener("pointerdown", down, true);
        c.addEventListener("mousedown", (e) => { if (e.ctrlKey) down(e); }, true);
        c.addEventListener("contextmenu", (e) => {
            if (!isCtrlClickMenu(e, this._ctrlDownAt, performance.now(), mac)) return;
            this._ctrlDownAt = 0;
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);
    },

    /** The Timeline's bounds and the current range clipped to them, or the cut's on an Edit tab. */
    _tlRangeFrame() {
        if (this._editTlOnScreen && this._editTlOnScreen() && this._editTlRange) {
            return { min: 0, max: this._editTlLast(), range: this._editTlRange(), edit: true };
        }
        const b = this.getTimelineBounds();
        const r = this.playbackRange;
        return { min: b.min, max: b.max, range: r && fin(r.start) && fin(r.end) ? r : null, edit: false };
    },

    /** Set the playback range (null clears it): the Timeline's band, a locked range's bounds, the Edit ruler. */
    timelineSetRange(r) {
        const t = this._tlRangeFrame();
        if (t.edit) { this._editTlSetRange(r); return; }
        this.playbackRange = r ? { start: r.start, end: r.end } : null;
        this.updateRangeOverlay();
        if (this.isInputRangeLocked) { this.applyTimelineBounds(); this.syncInputRange && this.syncInputRange(); }
        this.editTlRangeChanged && this.editTlRangeChanged();
    },

    /** The in (or the out) at `frame` (the playhead when left out). */
    timelineSetMark(which, frame = this.currentFrame || 0) {
        const t = this._tlRangeFrame();
        this.timelineSetRange(rangeWithMark(t.range, which, frame, t.min, t.max));
    },

    /** Take the in (or the out, or "both") away. */
    timelineClearMark(which) {
        const t = this._tlRangeFrame();
        if (!t.range) return;
        this.timelineSetRange(which === "both" ? null : rangeWithoutMark(t.range, which, t.min, t.max));
    },

    _tlMarkHere(which, box) {
        const t = this._tlRangeFrame();
        if (!(t.max > t.min)) return false;
        const b = this.getTimelineBounds();
        this.timelineSetMark(which, frameAtX(this._timelinePointerX, box.getBoundingClientRect(), b.min, b.max));
        return true;
    },

    /** Right-click on the Timeline (setupTimelineEvents). */
    _tlRangeMenu(e) {
        e.preventDefault();
        e.stopPropagation();
        const box = e.currentTarget;
        const t = this._tlRangeFrame();
        const item = this.dockSpace?.() === "viewer" && !this._gridOn && this._currentFrameDragItem?.();
        const canSend = item && item.kind !== "model" && item.kind !== "audio";
        if (!(t.max > t.min) && !t.range && !canSend) return;
        // The Edit cut counts its frames from 0 as the Timeline shows them: the same bar either way.
        const b = this.getTimelineBounds();
        const here = frameAtX(e.clientX, box.getBoundingClientRect(), b.min, b.max);
        const head = Math.round(this.currentFrame || 0);
        const r = t.range;
        const hasIn = !!(r && r.start > t.min), hasOut = !!(r && r.end < t.max);
        const send = { label: `Add current frame (${head}) to canvas`, run: () => this._dropHistoryOntoGraph([item], null) };
        if (!(t.max > t.min) && !r) return this._previzOpenMenu([send], e.clientX, e.clientY);
        this._previzOpenMenu([
            ...(canSend ? [send, "-"] : []),
            { head: r ? `In ${r.start} – out ${r.end}` : "No in and out set" },
            { label: `Set in here (frame ${here})`, run: () => this.timelineSetMark("in", here) },
            { label: `Set out here (frame ${here})`, run: () => this.timelineSetMark("out", here) },
            "-",
            { label: `Set in at the playhead (frame ${head})`, run: () => this.timelineSetMark("in", head) },
            { label: `Set out at the playhead (frame ${head})`, run: () => this.timelineSetMark("out", head) },
            "-",
            { label: "Clear in", disabled: !hasIn, title: hasIn ? "" : "No in set", run: () => this.timelineClearMark("in") },
            { label: "Clear out", disabled: !hasOut, title: hasOut ? "" : "No out set", run: () => this.timelineClearMark("out") },
            { label: "Clear in and out", disabled: !r, title: r ? "" : "No in and out set", run: () => this.timelineClearMark("both") },
        ], e.clientX, e.clientY);
    },
};

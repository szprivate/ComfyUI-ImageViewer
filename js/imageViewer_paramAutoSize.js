// imageViewer_paramAutoSize.js
// A multiline field of the Parameters panel (a prompt) grows to fit its text (Sebastian 2026-12-10).
// It is fitted when the node is shown, on every edit, when its width changes (the panel resized, docked
// elsewhere, shown after being hidden) and when its value is written from outside (focus, a key at a frame).
// Between MIN_PX and a cap (MAX_PX, or 70 % of the panel's height when that is less); past the cap it scrolls.
// A drag on the field's resize grip wins: from then on that field keeps the size it was given (the caller is
// told through `onManual`, to remember it per node), until the grip is double-clicked, which fits it again.
// Imports nothing of the viewer's, so it may be loaded first (see CLAUDE.md, no import loops).

export const MIN_PX = 60;          // the stylesheet's min-height for textarea.param-input
export const MAX_PX = 480;
export const PANEL_SHARE = 0.7;    // of the Parameters panel's visible height
const GRIP_PX = 18;                // the resize grip's corner, for the double-click

/** The cap for a panel `panelH` px tall (0 = unknown / hidden): never under the minimum. */
export function maxHeightFor(panelH, { min = MIN_PX, max = MAX_PX, share = PANEL_SHARE } = {}) {
    const fromPanel = panelH > 0 ? Math.floor(panelH * share) : max;
    return Math.max(min, Math.min(max, fromPanel));
}

/**
 * The height (border box, px) that shows `scrollH` px of content (padding included, as scrollHeight is)
 * inside `borders` px of top + bottom border, held to [min, max]. `scrollH` 0 = not laid out: null.
 */
export function fitHeight(scrollH, borders = 0, { min = MIN_PX, max = MAX_PX } = {}) {
    if (!(scrollH > 0)) return null;
    return Math.max(min, Math.min(max, Math.ceil(scrollH + borders)));
}

/** A pointer press then release that changed the height by more than this is the user's own resize. */
export function isManualResize(before, after, tol = 2) {
    return before > 0 && after > 0 && Math.abs(after - before) > tol;
}

/** Fit one textarea now. `panel` is the scrolling element whose height caps it. Returns the height set. */
export function fitTextarea(ta, panel) {
    if (!ta || ta.dataset.ivManual === "1") return null;
    if (!ta.isConnected) return null;
    const panelH = panel ? panel.clientHeight : 0;
    const max = maxHeightFor(panelH);
    // Shrink first so scrollHeight is the text's own height, not the box's; keep the panel's scroll where it is.
    const keep = panel ? panel.scrollTop : 0;
    const before = ta.style.height;
    ta.style.height = MIN_PX + "px";
    const borders = ta.offsetHeight - ta.clientHeight;
    const h = fitHeight(ta.scrollHeight, borders, { max });
    ta.style.height = h == null ? before : h + "px";
    if (panel && panel.scrollTop !== keep) panel.scrollTop = keep;
    ta._ivAutoH = h;
    return h;
}

/**
 * Make `ta` fit its text from now on. `opts.panel` caps the height; `opts.manual` is a size the user gave it
 * earlier ({width, height}: kept, no fitting); `opts.onManual(size | null)` hears a resize by hand (null =
 * back to fitting). Returns a disconnect function.
 */
export function autoSizeTextarea(ta, { panel = null, manual = null, onManual = null } = {}) {
    if (!ta || ta.tagName !== "TEXTAREA") return () => {};
    const win = (ta.ownerDocument && ta.ownerDocument.defaultView) || window;
    if (manual && manual.height > 20) {
        ta.dataset.ivManual = "1";
        ta.style.height = manual.height + "px";
        if (manual.width > 0) ta.style.width = manual.width + "px";
    }
    const fit = () => fitTextarea(ta, panel);
    let raf = 0;
    const fitSoon = () => { if (!raf) raf = win.requestAnimationFrame(() => { raf = 0; fit(); }); };

    ta.addEventListener("input", fit);
    ta.addEventListener("focus", fit);
    // A value written by code (a key at a frame, an undo on the canvas) fires no event: catch it on change.
    const desc = Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value");
    if (desc && desc.set) {
        Object.defineProperty(ta, "value", {
            configurable: true,
            get() { return desc.get.call(this); },
            set(v) { desc.set.call(this, v); fitSoon(); },
        });
    }

    // The user's own resize: while a press is held on the field, a height that is not the fitted one is
    // theirs (the grip is part of the field, so the press lands on it in Chrome and Safari alike).
    let pressH = 0;
    const takeManual = () => {
        if (ta.dataset.ivManual === "1") return;
        ta.dataset.ivManual = "1";
        if (onManual) onManual({ width: Math.round(ta.offsetWidth), height: Math.round(ta.offsetHeight) });
    };
    const onUp = () => {
        win.removeEventListener("pointerup", onUp, true);
        win.removeEventListener("mouseup", onUp, true);
        const was = pressH; pressH = 0;
        if (isManualResize(was, ta.offsetHeight)) takeManual();
        // The size it was let go at (the observer may have taken it over part way through the drag).
        if (ta.dataset.ivManual === "1" && onManual) onManual({ width: Math.round(ta.offsetWidth), height: Math.round(ta.offsetHeight) });
    };
    const onDown = () => {
        pressH = ta.offsetHeight;
        win.addEventListener("pointerup", onUp, true);
        win.addEventListener("mouseup", onUp, true);
    };
    ta.addEventListener("pointerdown", onDown);
    // A double-click on the grip corner gives it back to fitting.
    const onDbl = (e) => {
        const r = ta.getBoundingClientRect();
        if (e.clientX < r.right - GRIP_PX || e.clientY < r.bottom - GRIP_PX) return;
        delete ta.dataset.ivManual;
        ta.style.width = "";
        if (onManual) onManual(null);
        fit();
    };
    ta.addEventListener("dblclick", onDbl);

    // A new width wraps the text again (the panel resized, a hidden panel shown: 0 -> its width).
    let lastW = -1, ro = null;
    try {
        ro = new win.ResizeObserver(() => {
            if (pressH && isManualResize(pressH, ta.offsetHeight) && ta.offsetHeight !== ta._ivAutoH) takeManual();
            const w = ta.clientWidth;
            if (w === lastW) return;
            lastW = w;
            fitSoon();
        });
        ro.observe(ta);
    } catch (e) { /* no ResizeObserver: fitted on edits only */ }

    fitSoon();
    return () => {
        ta.removeEventListener("input", fit);
        ta.removeEventListener("focus", fit);
        ta.removeEventListener("pointerdown", onDown);
        ta.removeEventListener("dblclick", onDbl);
        win.removeEventListener("pointerup", onUp, true);
        win.removeEventListener("mouseup", onUp, true);
        if (ro) ro.disconnect();
        if (raf) win.cancelAnimationFrame(raf);
        delete ta.value;
    };
}

// The viewer's saved state as a file in ComfyUI's user folder, beside the copy in localStorage.
//
// localStorage belongs to the page's origin (host and port). Started on another port, or in a fresh
// browser profile, the page has an empty store and the History came back empty after a restart
// (Sebastian 2026-12-03, ComfyUI started through a launcher on a Mac). So every save also goes to
// GET / POST /imageviewer/viewer_state (src/viewer_state.py: <user dir>/<user>/imageviewer/
// viewer_state.json, written atomically), and the start takes whichever copy is newer (savedAt).
// A browser that only has the localStorage copy writes it into the file once, so nothing is lost.
//
// The file is written at most once a second (the localStorage save is already debounced to 150 ms),
// one request at a time, and on leaving the page. When the file could not be READ at start (server
// error, timeout), this page never writes it: an empty start state must not replace a good file.
//
// Per context (Sebastian 2026-12-10): with an AYON Context or agentY context node in the workflow the
// state is that context's own (imageViewer_stateContext.js names it; the route's `?context=`, the
// localStorage key + `:ctx:<key>`). A watch reads the graph once a second; when the context it names
// has held for STATE_CONTEXT_SETTLE readings, the state of the old one is written out first, the tabs
// are closed and the new context's state is read in. A tab with unsaved changes holds the switch back
// (said once). A context seen for the first time starts empty and offers to bring the History along
// from the one before; the shared state is never removed or merged into a context.
import { api } from "../../scripts/api.js";
import { app } from "../../scripts/app.js";
import { HISTORY_KEY } from "./imageViewer_historyData.js";
import { canvasStateNodes, contextQuery, stateContextFromNodes, stateHasContent } from "./imageViewer_stateContext.js";

export const STATE_FILE_ROUTE = "/imageviewer/viewer_state";
export const STATE_FILE_DEBOUNCE_MS = 1000;
export const STATE_FILE_READ_TIMEOUT_MS = 15000;
const KEEPALIVE_MAX = 60 * 1024;      // what a fetch with keepalive may carry
export const STATE_CONTEXT_POLL_MS = 1000;
export const STATE_CONTEXT_SETTLE = 3;   // readings in a row naming the new context (typing in a node)

const sameCtx = (a, b) => (a ? a.key : "") === (b ? b.key : "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (severity, summary, detail) =>
    import("./imageViewer_exportUI.js").then((m) => m.notice(severity, summary, detail)).catch(() => {});

/** The state to restore from the two saved copies (objects or null): the newer by savedAt,
 *  the file on a tie. `from` says which: "file", "local" or null. */
export function pickNewerState(local, file) {
    const ok = (s) => !!s && typeof s === "object" && !Array.isArray(s);
    const l = ok(local) ? local : null, f = ok(file) ? file : null;
    if (!l && !f) return { state: null, from: null };
    if (!l) return { state: f, from: "file" };
    if (!f) return { state: l, from: "local" };
    return (Number(l.savedAt) || 0) > (Number(f.savedAt) || 0)
        ? { state: l, from: "local" } : { state: f, from: "file" };
}

export const StateFileMixin = {

    /**
     * Export viewer state…: the state as it is now (the same JSON the user folder keeps)
     * written as a new .json by the export rule (kind `state`). Nothing is read back here.
     */
    async exportViewerStateDialog() {
        const ui = await import("./imageViewer_exportUI.js");
        this.persistViewerState();
        const text = this._lastStateText;
        if (!text) { ui.notice("warn", "Nothing to export yet", "The viewer has not restored its state yet."); return null; }
        const ctx = this._stateContext;
        const name = ctx ? `viewer_state_${String(ctx.label || "context")}` : "viewer_state";
        return ui.openExportDialog(this.container, {
            title: "Export viewer state",
            kind: "state",
            name: name.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "viewer_state",
            fixed: [{ value: "json", label: "JSON" }],
            note: "The History, the tabs and the panel layout as they are now"
                + (ctx ? `, for ${ctx.label}.` : "."),
            onExport: async (values) => {
                let got = null, said = "";
                try {
                    const res = await api.fetchApi("/imageviewer/viewer_state_export", {
                        method: "POST", headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ state: this._lastStateText || text, name: values.name, context: values.context }),
                    });
                    if (res.ok) got = await res.json();
                    else { try { said = (await res.json()).error || ""; } catch (e) { said = `HTTP ${res.status}`; } }
                } catch (e) { said = String((e && e.message) || e); }
                if (!got || !got.path) return { ok: false, message: said || "Nothing was exported." };
                ui.notice("success", "Viewer state exported", ui.shownWhere(got.relative || got.path));
                this._stateExported = got.path;
                return { ok: true };
            },
        });
    },
    /** Read the file (of `ctx`, the current context by default): {ok: true, state: object | null}
     *  or {ok: false} when it could not be read. */
    async _stateFileRead(ctx = this._stateContext) {
        let timer = null;
        const timeout = new Promise((resolve) => {
            timer = setTimeout(() => resolve({ ok: false, why: "timeout" }), STATE_FILE_READ_TIMEOUT_MS);
        });
        const read = (async () => {
            try {
                const res = await api.fetchApi(STATE_FILE_ROUTE + contextQuery(ctx), { cache: "no-store" });
                if (res && res.status === 204) return { ok: true, state: null };
                // An older viewer_api without the route: nothing to read, nothing to keep from.
                if (res && res.status === 404) return { ok: true, state: null, missing: true };
                if (!res || !res.ok) return { ok: false, why: `HTTP ${res ? res.status : "?"}` };
                const state = await res.json();
                return { ok: true, state: state && typeof state === "object" ? state : null };
            } catch (e) {
                return { ok: false, why: String(e && e.message || e) };
            }
        })();
        try { return await Promise.race([read, timeout]); }
        finally { clearTimeout(timer); }
    },

    /** Called once by init with what _stateFileRead answered. */
    _stateFileReady(result) {
        this._stateFileWritable = !!(result && result.ok && !result.missing);
        if (result && !result.ok) {
            console.warn(`imageViewer: could not read the saved viewer state from ComfyUI's user folder (${result.why}); `
                         + "this page keeps it in the browser only");
        }
    },

    /** Queue `text` (the state as JSON) for the file. */
    _stateFileQueue(text) {
        if (!this._stateFileWritable) return;
        this._stateFilePending = { text, ctx: this._stateContext || null };
        if (this._stateFileTimer) return;
        this._stateFileTimer = setTimeout(() => {
            this._stateFileTimer = null;
            this._stateFileWrite();
        }, STATE_FILE_DEBOUNCE_MS);
    },

    async _stateFileWrite({ keepalive = false } = {}) {
        if (!this._stateFileWritable || this._stateFilePending == null) return;
        if (this._stateFileBusy && !keepalive) { this._stateFileAgain = true; return; }
        const { text, ctx } = this._stateFilePending;
        this._stateFilePending = null;
        this._stateFileBusy = true;
        try {
            const res = await api.fetchApi(STATE_FILE_ROUTE + contextQuery(ctx), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: text,
                keepalive: keepalive && text.length <= KEEPALIVE_MAX,
            });
            if (res && !res.ok && !this._stateFileWarned) {
                this._stateFileWarned = true;
                let why = `HTTP ${res.status}`;
                try { why = (await res.json()).error || why; } catch (_) {}
                console.warn(`imageViewer: could not save the viewer state in ComfyUI's user folder: ${why}`);
            }
            if (res && res.ok) this._stateFileWrites = (this._stateFileWrites || 0) + 1;
        } catch (e) {
            if (!this._stateFileWarned) {
                this._stateFileWarned = true;
                console.warn("imageViewer: could not save the viewer state in ComfyUI's user folder", e);
            }
        } finally {
            this._stateFileBusy = false;
            if (this._stateFileAgain) {
                this._stateFileAgain = false;
                if (this._stateFilePending != null) this._stateFileWrite();
            }
        }
    },

    /** Write what is queued now and wait for it (a context switch). */
    async _stateFileDrain() {
        if (this._stateFileTimer) { clearTimeout(this._stateFileTimer); this._stateFileTimer = null; }
        for (let i = 0; i < 100 && this._stateFileBusy; i++) await sleep(50);
        if (this._stateFilePending != null) await this._stateFileWrite();
        for (let i = 0; i < 100 && this._stateFileBusy; i++) await sleep(50);
    },

    /** Write what is queued now (leaving the page, the panel going away). */
    _stateFileFlush() {
        if (this._stateFileTimer) { clearTimeout(this._stateFileTimer); this._stateFileTimer = null; }
        if (this._stateFilePending != null) this._stateFileWrite({ keepalive: true });
    },

    // ── per context ─────────────────────────────────────────────────────────

    /** The context the workflow names now (imageViewer_stateContext.js), or null. */
    _stateContextNow() {
        try { return stateContextFromNodes(canvasStateNodes(app && app.graph)); }
        catch (_) { return null; }
    },

    /** Start watching the graph's context (init, after the state is restored). */
    _stateContextWatchStart() {
        if (this._stateCtxTimer) return;
        this._stateCtxSeen = { key: this._stateContext ? this._stateContext.key : "", n: 0 };
        this._stateCtxTimer = setInterval(() => this._stateContextTick(), STATE_CONTEXT_POLL_MS);
    },

    _stateContextWatchStop() {
        if (this._stateCtxTimer) { clearInterval(this._stateCtxTimer); this._stateCtxTimer = null; }
    },

    _stateContextTick() {
        if (this._stateCtxBusy || !this._viewerStateRestored) return;
        const next = this._stateContextNow();
        const key = next ? next.key : "";
        const seen = this._stateCtxSeen || (this._stateCtxSeen = { key: "", n: 0 });
        if (seen.key === key) seen.n += 1; else { seen.key = key; seen.n = 1; }
        if (sameCtx(next, this._stateContext)) { this._stateCtxHeld = null; return; }
        if (seen.n < STATE_CONTEXT_SETTLE) return;
        this._stateContextSwitch(next);
    },

    /** Names of the open tabs whose changes are not saved (closing them would ask). Reads only. */
    _stateContextDirtyTabs() {
        const out = [];
        const tryDirty = (fn) => { try { return !!fn(); } catch (_) { return false; } };
        for (const k of Object.keys(this.allTabs || {})) {
            const dirty =
                (this.isEditTab && this.isEditTab(k) && tryDirty(() => {
                    if (this._editTlStash) this._editTlStash();
                    return this._editTlDirtyOf(this._editTlAll()[k]);
                }))
                || (this.isCompTab && this.isCompTab(k) && tryDirty(() => this._cpState().tabs[k].editor.isDirty()))
                || (this.isMotionTab && this.isMotionTab(k) && tryDirty(() => this._mgState().tabs[k].editor.isDirty()))
                || (this.isPaintTab && this.isPaintTab(k) && tryDirty(() => this._paintState().tabs[k].editor.isDirty()))
                || (this.vtKindOf && this.vtKindOf(k) && tryDirty(() => {
                    const h = this._vtHandler(this.vtKindOf(k)), rec = this._vtState().tabs[k];
                    return h && h.isDirty && rec && h.isDirty(rec);
                }));
            if (dirty) out.push((this.tabLabels && this.tabLabels[k]) || k);
        }
        return out;
    },

    /** Close every tab and empty the History, without saving (the caller saved first). */
    _stateContextClear() {
        const keys = Object.keys(this.allTabs || {});
        const active = this.activeTab;
        for (const k of [...keys.filter((k) => k !== active), ...keys.filter((k) => k === active)]) {
            try { this.closeTab(k); } catch (e) { console.warn("imageViewer: closing a tab for a context switch", e); }
        }
        this.allTabs = {};
        this.history = { [HISTORY_KEY]: [] };
        this.historyTags = {};
        this.historyCollapsed = new Set();
        this.historyGroupOrder = [];
        this.tabViewState = {};
        this.tabLabels = {};
        this.tabColors = {};
        this.tabOrder = [];
        this._scenes = {};
        this.activeTab = null;
        this.isViewingHistory = false;
        this.currentHistoryKey = null;
        this.currentHistoryIndex = null;
        this._historyPanelSig = null;
        try { if (this._rebuildTabBar) this._rebuildTabBar(null); } catch (_) {}
        try { this.renderHistoryPanel(); } catch (_) {}
    },

    /** Leave the current context for `next` (null = the shared state). */
    async _stateContextSwitch(next) {
        const dirty = this._stateContextDirtyTabs();
        if (dirty.length) {
            const key = next ? next.key : "";
            if (this._stateCtxHeld !== key) {
                this._stateCtxHeld = key;
                say("warn", "The viewer stays on its context",
                    `The workflow names ${next ? next.label : "no context"}, but ${dirty.join(", ")} has changes that are not saved. `
                    + "Save or close it and the viewer follows.");
            }
            return;
        }
        this._stateCtxBusy = true;
        const prev = this._stateContext || null;
        try {
            // The old context's state, written out before anything changes.
            this.persistViewerState();
            const prevText = this._lastStateText || null;
            await this._stateFileDrain();
            this._viewerStateRestored = false;          // nothing saved while the tabs come down
            this._stateContext = next || null;
            this._stateFileWritable = false;
            const read = await this._stateFileRead(this._stateContext);
            this._stateContextClear();
            this._stateFileReady(read);
            try { this.restoreViewerState(read && read.ok ? read.state : null); }
            catch (e) { console.warn("imageViewer: restoring a context's state", e); }
            this._viewerStateRestored = true;
            if (this._restoredFrom === "local") this.persistViewerState();
            this._stateCtxHeld = null;
            const fresh = !this._restoredFrom;
            const what = next ? next.label : "the shared state (no context node)";
            if (fresh && next && prevText && stateHasContent(JSON.parse(prevText))) this._stateContextOffer(prevText, prev, next);
            else say("info", "Viewer state", `History and tabs now follow ${what}.`);
        } catch (e) {
            console.warn("imageViewer: switching the viewer state's context", e);
            this._viewerStateRestored = true;
        } finally {
            this._stateCtxBusy = false;
        }
    },

    /** A context seen for the first time: offer the History of the one before (never done unasked). */
    _stateContextOffer(prevText, prev, next) {
        if (this._stateCtxOfferEl) this._stateCtxOfferEl.remove();
        const doc = this.container.ownerDocument;
        const bar = doc.createElement("div");
        bar.className = "iv-ctx-offer";
        bar.style.cssText = "position:absolute;left:50%;top:44px;transform:translateX(-50%);z-index:60;"
            + "display:flex;gap:8px;align-items:center;max-width:90%;padding:6px 10px;border-radius:4px;"
            + "background:rgba(20,20,20,0.94);border:1px solid #444;color:#ddd;font-size:12px;";
        const text = doc.createElement("span");
        text.textContent = `${next.label}: new context, its History starts empty.`;
        const button = (label) => {
            const b = doc.createElement("button");
            b.textContent = label;
            b.style.cssText = "font-size:12px;padding:2px 8px;cursor:pointer;";
            return b;
        };
        const take = button(`Bring the History of ${prev ? prev.label : "the shared state"}`);
        const no = button("Start empty");
        bar.append(text, take, no);
        this.container.appendChild(bar);
        this._stateCtxOfferEl = bar;
        const close = () => { bar.remove(); if (this._stateCtxOfferEl === bar) this._stateCtxOfferEl = null; };
        no.onclick = close;
        take.onclick = () => {
            close();
            if (!sameCtx(this._stateContext, next)) return;        // moved on meanwhile
            const own = ((this.history || {})[HISTORY_KEY] || []).length + Object.keys(this.allTabs || {}).length;
            if (own) {
                say("warn", "Not brought along", `${next.label} has a History of its own now.`);
                return;
            }
            try {
                const state = JSON.parse(prevText);
                state.savedAt = Date.now();
                this._viewerStateRestored = false;
                this._stateContextClear();
                this.restoreViewerState(state);
            } catch (e) {
                console.warn("imageViewer: bringing the History along", e);
            } finally {
                this._viewerStateRestored = true;
            }
            this.persistViewerState();
            say("success", "History brought along", `It is ${next.label}'s own from now on; ${prev ? prev.label : "the shared state"} keeps its copy.`);
        };
    },
};

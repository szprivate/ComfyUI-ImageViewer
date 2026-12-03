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
import { api } from "../../scripts/api.js";

export const STATE_FILE_ROUTE = "/imageviewer/viewer_state";
export const STATE_FILE_DEBOUNCE_MS = 1000;
export const STATE_FILE_READ_TIMEOUT_MS = 15000;
const KEEPALIVE_MAX = 60 * 1024;      // what a fetch with keepalive may carry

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
    /** Read the file: {ok: true, state: object | null} or {ok: false} when it could not be read. */
    async _stateFileRead() {
        let timer = null;
        const timeout = new Promise((resolve) => {
            timer = setTimeout(() => resolve({ ok: false, why: "timeout" }), STATE_FILE_READ_TIMEOUT_MS);
        });
        const read = (async () => {
            try {
                const res = await api.fetchApi(STATE_FILE_ROUTE, { cache: "no-store" });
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
        this._stateFilePending = text;
        if (this._stateFileTimer) return;
        this._stateFileTimer = setTimeout(() => {
            this._stateFileTimer = null;
            this._stateFileWrite();
        }, STATE_FILE_DEBOUNCE_MS);
    },

    async _stateFileWrite({ keepalive = false } = {}) {
        if (!this._stateFileWritable || this._stateFilePending == null) return;
        if (this._stateFileBusy && !keepalive) { this._stateFileAgain = true; return; }
        const text = this._stateFilePending;
        this._stateFilePending = null;
        this._stateFileBusy = true;
        try {
            const res = await api.fetchApi(STATE_FILE_ROUTE, {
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

    /** Write what is queued now (leaving the page, the panel going away). */
    _stateFileFlush() {
        if (this._stateFileTimer) { clearTimeout(this._stateFileTimer); this._stateFileTimer = null; }
        if (this._stateFilePending != null) this._stateFileWrite({ keepalive: true });
    },
};

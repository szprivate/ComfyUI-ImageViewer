// imageViewer_compPanel.js
// Comp: a node graph of pixel operations (Nuke's way) over pictures, films and sequences, as a TAB of the
// viewer - a space of its own beside Motion, shaped like it.
//
// A comp is a file (*.comp.json). It gets a tab ("comp:<path>"), the picture fills the MAIN CANVAS, and its
// other parts are dock panels that come up with a comp tab and go with it: Node Graph (up by default - the
// node editor is how a comp is worked on), Properties, and Layers (the same graph as a stack of layers,
// After Effects' way; off by default). Without a comp the Comp button opens a tab that offers New and Open.
//
// TIME is the viewer's own bar, as in Motion: on a comp tab the playback mixin counts the comp's frames
// (_cpFrameCount) and hands setFrame here (_cpSetFrame); the fps and last-frame boxes edit the comp's format.
//
// The editor is imageViewer_compEditor.js (it knows nothing of the viewer); this mixin is the glue: the
// files (/imageviewer/comp, comp_new), a Read's pixels (/imageviewer/comp_pixels: float16 from the server's
// own reader, so EXR and films preview as they render), the Render dialog (the shared export dialog;
// /imageviewer/comp_render), and where a render lands: the History, and the ComfyUI canvas as a loader node.
import { api } from "../../scripts/api.js";
import { createCompEditor } from "./imageViewer_compEditor.js";
import { createCompGraphView } from "./imageViewer_compGraphView.js";
import { canvasContext, notice, openExportDialog, openFilePicker, openSaveAsDialog, shownWhere } from "./imageViewer_exportUI.js";
import { uploadPicture } from "./imageViewer_atlasDrops.js";
import { addRecentDoc } from "./imageViewer_recentDocs.js";
import * as C from "./imageViewer_compModel.js";
import { COMP_SUFFIX, addNode, addLayer, isCompPath, makeNode, sourceName } from "./imageViewer_compModel.js";
import { decodeDeep } from "./imageViewer_compDeep.js";
import { cameraKeys, sceneCameraSamples, sceneCameras } from "./imageViewer_compCamImport.js";
import { showInstallLog } from "./imageViewer_installLog.js";
import { Comp3DEngine, isModelFile, modelScene } from "./imageViewer_comp3dEngine.js";
import { setHoldBudgetMB } from "./imageViewer_compCache.js";
import { PREF, pref } from "./imageViewer_settings.js";

export const COMP_PREFIX = "comp:";
/** The dock panels of a comp tab, and the editor part each one holds. */
export const COMP_PANELS = { compGraph: "graph", compLayers: "layers", compCurves: "curves", compDope: "dope" };
/** Which of them are up the first time (the node editor is the default way in). */
const FIRST_UP = { compGraph: true, compLayers: false, compCurves: false, compDope: false };

const LUT_EXTS = [".cube", ".3dl", ".spi3d", ".spi1d", ".csp", ".clf", ".ctf", ".cdl", ".cc", ".lut"];
const CDL_EXTS = [".cc", ".cdl", ".ccc"];
async function cpPost(route, body) {
    const res = await api.fetchApi(route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || `HTTP ${res.status}`); e.status = res.status; e.data = data; throw e; }
    return data;
}
const baseOf = (p) => String(p || "").split(/[\\/]/).pop();
const nameOf = (p) => baseOf(p).replace(/\.comp\.json$/i, "");
const MEDIA_EXTS = [".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff", ".exr", ".hdr", ".bmp",
    ".mp4", ".mov", ".webm", ".mkv", ".m4v", ".avi"];
const CACHE_BYTES = 768 * 1024 * 1024;
// The viewer's channel menu (`channelView`) <-> the comp's (`VIEW_CHANNELS`).
const VIEW_CHANNEL = { rgb: "all", r: "red", g: "green", b: "blue", a: "alpha" };
const COMP_CHANNEL = { all: "rgb", red: "r", green: "g", blue: "b", alpha: "a" };
/** A picked file that looks like one frame of a numbered still sequence (shot.0012.exr, plate_1001.png). */
const SEQ_FRAME = /[._]\d{3,}\.(exr|png|jpe?g|tiff?|hdr|webp|bmp)$/i;

// float16 -> float32, once.
let F16 = null;
function f16Table() {
    if (F16) return F16;
    F16 = new Float32Array(65536);
    for (let h = 0; h < 65536; h++) {
        const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff;
        F16[h] = e === 0 ? s * m * 2 ** -24 : e === 31 ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * 2 ** (e - 15);
    }
    return F16;
}

/** A sequence's frame numbers as the user writes them: shot.0001.exr picked -> shot.####.exr. */
export function asSequencePattern(path, isSeq) {
    if (!isSeq) return path;
    return String(path).replace(/(\d+)(\.[A-Za-z0-9]+)$/, (_, d, ext) => "#".repeat(d.length) + ext);
}

export const CompPanelMixin = {

    _cpState() {
        if (!this._cp) {
            this._cp = { tabs: {}, want: {}, host: null, cache: new Map(), cacheBytes: 0, infos: new Map(), last: {} };
            // Further Node Graph panels: another view of the SAME graph (own pan/zoom, shared model and undo).
            this._dockMakers().compGraph = (v, id, saved) => v._cpGraphInstance(id, saved);
        }
        return this._cp;
    },

    /** One extra Node Graph panel: hosts a view of whichever comp tab is up, re-attached as tabs change. */
    _cpGraphInstance(id, saved) {
        const v = this;
        const doc = (this._dockRootEl && this._dockRootEl.ownerDocument) || (this.viewport && this.viewport.ownerDocument) || document;
        const host = doc.createElement("div");
        host.className = "curves-panel motion-part-panel comp-graph-panel";
        // The view lives in a slot under the title bar the dock gives the panel; attaching another tab's
        // editor replaces the slot's content only, never the bar.
        const slot = doc.createElement("div");
        slot.className = "comp-slot";
        host.append(slot);
        let view = null, editor = null, seed = saved || null;
        const note = (text) => {
            const n = doc.createElement("div");
            n.className = "mg-note";
            n.textContent = text;
            return n;
        };
        const attach = (ed) => {
            ed = ed || null;
            if (ed === editor) { if (view) view.render(); return; }
            if (view) { view.dispose(); view = null; }
            editor = ed;
            slot.replaceChildren();
            if (!ed) { slot.append(note("Open a comp to see its node graph here.")); return; }
            view = createCompGraphView(slot, ed, seed);
            seed = null;
        };
        return {
            el: host,
            attach,
            wake() { const rec = v._cpActive(); attach(rec && rec.editor); },
            save() { return view ? view.save() : seed; },
            dispose() { if (view) { view.dispose(); view = null; } editor = null; },
        };
    },

    isCompTab(key = this.activeTab) {
        return typeof key === "string" && key.startsWith(COMP_PREFIX);
    },

    // ── opening ──────────────────────────────────────────────────────────────

    /** Open a comp file in a comp tab (and show the viewer). */
    async compOpenFile(path) {
        const st = this._cpState();
        let data;
        try {
            const res = await api.fetchApi(`/imageviewer/comp?path=${encodeURIComponent(path)}`);
            data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        } catch (e) {
            notice("error", "Cannot open the comp", String(e.message || e));
            return false;
        }
        this._cpShowDoc(data.path, data.comp);
        const rec = st.tabs[COMP_PREFIX + data.path];
        if (data.autosave && rec && this._cpOfferRecovery && !(rec.editor && rec.editor.isDirty())) this._cpOfferRecovery(rec, data.autosave);
        return true;
    },

    _cpShowDoc(path, comp) {
        const st = this._cpState();
        const key = COMP_PREFIX + path;
        addRecentDoc("comp", path);
        if (this._cpAutosaveWatch) this._cpAutosaveWatch();
        let rec = st.tabs[key];
        if (this.allTabs[key] && rec) {
            if (rec.editor && rec.editor.isDirty()) notice("info", "The comp is open with changes", "Save or close its tab to read the file again.");
            else if (rec.editor) rec.editor.load(comp, path);
            else rec.pending = comp;
        } else {
            rec = st.tabs[key] = { path, pending: comp, el: null, editor: null };
            this._cpMakeTab(key, nameOf(path));
        }
        if (this.requestPanelOpen) this.requestPanelOpen();
        this.switchTab(key);
        if (this.allTabs[COMP_PREFIX]) this.closeTab(COMP_PREFIX);
    },

    /** A new comp file, by the export rule (in the shot's folder when the canvas names one). */
    async compNew(name = "comp") {
        try {
            const res = await api.fetchApi("/imageviewer/comp_new", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name, context: canvasContext() }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
            this._cpShowDoc(data.path, data.comp);
            return data.path;
        } catch (e) {
            notice("error", "No new comp", String(e.message || e));
            return null;
        }
    },

    /** Can "Edit in Comp" take this History item: a picture or a film the server can read. */
    compMayEdit(item) {
        if (!item || item.dropped || !(item.path || item.filename)) return false;
        return item.kind === "image" || item.kind === "video";
    },

    /** "Edit in Comp" on a context menu (the History's thumbnails). */
    compAddEditItem(menu, item, before) {
        if (!menu || !this.compMayEdit(item)) return;
        const row = menu.ownerDocument.createElement("div");
        row.className = "thumb-ctx-item comp-edit-item";
        row.textContent = "\u{1F39E}\u{FE0F} Edit in Comp";
        row.title = "A new comp with this as a Read merged over the background, at its size and length";
        row.onclick = (ev) => { ev.stopPropagation(); menu.remove(); this.compEditMedia(item); };
        if (before && before.parentNode === menu) menu.insertBefore(row, before); else menu.appendChild(row);
    },

    /**
     * A new comp (by the export rule, like New comp) made for one picture, film or
     * sequence: its format is the file's size, rate and length, and the file is a
     * Read merged over the Background. Saved, then opened in a Comp tab.
     */
    async compEditMedia(item, passes = {}) {
        const [file] = await this.compPathsOf([item]);
        if (!file) { notice("error", "Cannot edit in Comp", "The file was not found on the server."); return null; }
        let info = {};
        try {
            const res = await api.fetchApi(`/imageviewer/comp_source?file=${encodeURIComponent(file)}`);
            if (res.ok) info = await res.json();
        } catch (_) { /* format from the defaults */ }
        if (info.kind === "refused" || info.kind === "missing") {
            notice("error", "Cannot edit in Comp", info.kind === "refused" ? "The file is not in the folders the viewer may read." : "The file was not found.");
            return null;
        }
        const fmt = {};
        if (info.width > 0 && info.height > 0) { fmt.width = info.width; fmt.height = info.height; }
        if (info.fps > 0) fmt.fps = Math.round(info.fps * 1000) / 1000;
        if (Number.isFinite(info.first) && Number.isFinite(info.last) && info.last > info.first) fmt.frames = info.last - info.first + 1;
        const name = baseOf(file).replace(/\.[^.]+$/, "").replace(/[._-]*(#+|%0?\d*d|@+)$/, "") || "comp";
        try {
            const res = await api.fetchApi("/imageviewer/comp_new", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name, context: canvasContext(), ...fmt }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
            const comp = data.comp;
            addLayer(comp, makeNode(comp, "read", { file }));
            Object.entries(passes).forEach(([name, path], i) => {
                addNode(comp, makeNode(comp, "read", { name, file: path, colorspace: "linear",
                    x: 370 + 170 * (i % 4), y: 130 + Math.floor(i / 4) * 100 }));
            });
            await this._cpSave(data.path, comp);
            this._cpShowDoc(data.path, comp);
            return data.path;
        } catch (e) {
            notice("error", "No comp made", String(e.message || e));
            return null;
        }
    },

    /** The Comp button: the tab that is open, else a tab that offers New and Open. */
    compBarOpen() {
        const open = (this.tabOrder || []).find((k) => this.isCompTab(k) && this.allTabs[k]);
        if (open) { this.switchTab(open); return; }
        this._cpState().tabs[COMP_PREFIX] = { path: "", el: null, editor: null };
        this._cpMakeTab(COMP_PREFIX, "Comp");
        if (this.requestPanelOpen) this.requestPanelOpen();
        this.switchTab(COMP_PREFIX);
    },

    _cpMakeTab(key, label) {
        this.allTabs[key] = [];
        this.tabLabels[key] = "\u{1F39E}\u{FE0F} " + label;
        if (!this.tabOrder.includes(key)) this.tabOrder.push(key);
        this._rebuildTabBar(null);
    },

    /** A comp with changes not saved: " *" after its name in the viewer's tab (the comp's bar names no file). */
    _cpTabDirty(key, dirty) {
        const now = this.tabLabels[key];
        if (now === undefined) return;
        const base = String(now).replace(/ \*$/, ""), want = dirty ? base + " *" : base;
        if (want === now) return;
        this.tabLabels[key] = want;
        // Only the tab's text: a rebuild of the tab bar would switch tabs again.
        const root = this.tabsContainer || this.tabBar;
        const btn = root && [...root.querySelectorAll(".tab")].find((b) => b.dataset.tab === key);
        const span = btn && btn.querySelector(".tab-label");
        if (span) span.textContent = String(span.textContent).replace(/ \*$/, "") + (dirty ? " *" : "");
        if (btn) btn.title = String(btn.title).replace(/ \*$/, "") + (dirty ? " *" : "");
    },

    async compPickFile() {
        await openFilePicker(this.container, {
            id: "comp", title: "Open a comp", kind: "comp", exts: [".json"], go: "Open",
            note: `A comp file (*${COMP_SUFFIX}).`,
            onPick: async ([file]) => {
                if (!file) return { ok: false, message: "Pick a file." };
                if (!isCompPath(file.path || file.name)) return { ok: false, message: `${file.name} is not a comp (*${COMP_SUFFIX}).` };
                return (await this.compOpenFile(file.path)) ? { ok: true } : { ok: false, message: `Could not open ${file.name}.` };
            },
        });
    },

    // ── the tab on screen ────────────────────────────────────────────────────

    _cpHostEl() {
        const st = this._cpState();
        if (st.host && st.host.isConnected) return st.host;
        const doc = this.viewport.ownerDocument;
        const host = doc.createElement("div");
        host.className = "comp-view";
        for (const type of ["mousedown", "wheel", "contextmenu", "dblclick"]) host.addEventListener(type, (e) => e.stopPropagation());
        this.viewport.append(host);
        st.host = host;
        return host;
    },

    compTabEnter(key) {
        const st = this._cpState();
        let rec = st.tabs[key];
        if (!rec) rec = st.tabs[key] = { path: key.slice(COMP_PREFIX.length), el: null, editor: null };
        const first = !this._cpOn;
        this._cpOn = true;
        this.viewport.classList.add("comp-mode");
        const host = this._cpHostEl();
        host.style.display = "block";
        if (!rec.el) {
            rec.el = host.ownerDocument.createElement("div");
            rec.el.className = "comp-tab";
            host.append(rec.el);
        }
        for (const other of Object.values(st.tabs)) if (other.el) other.el.style.display = other === rec ? "block" : "none";
        this.stop();
        if (!rec.editor && !rec.shown) this._cpBuild(key, rec);
        if (this.setPanelDocked) {
            for (const id of Object.keys(COMP_PANELS)) {
                const want = st.want[id] === undefined ? FIRST_UP[id] : st.want[id];
                if (want !== this.isPanelDocked(id)) this.setPanelDocked(id, want);
            }
        }
        this._cpParams(true);
        if (this._cpRoto && this._cpRoto.rec !== rec) this._cpRotoUnmount();
        this._cpSeat(rec);
        if (rec.editor && rec.editor.refresh) rec.editor.refresh();
        this._cpSyncBar();
        if (first && this.barGroupsSync) this.barGroupsSync();
    },

    // ── the Parameters panel shows the selected comp node ────────────────────

    /** The .comp-params box in the Parameters panel (made once), which holds the tab's properties. */
    _cpParamsBox() {
        const panel = this.paramsPanel;
        if (!panel) return null;
        let box = panel.querySelector(":scope > .comp-params");
        if (!box) {
            const doc = panel.ownerDocument;
            box = doc.createElement("div");
            box.className = "comp-params";
            const slot = doc.createElement("div");
            slot.className = "comp-slot";
            box.append(slot);
            panel.append(box);
        }
        this.compPropsPanel = box;
        return box;
    },

    /** On a comp tab the Parameters panel is the comp's (open unless it was put away there); off it, ComfyUI's again. */
    _cpParams(on) {
        const panel = this.paramsPanel;
        if (!panel || !this.setPanelDocked || !this.isPanelDocked) return;
        const st = this._cpState();
        if (on) {
            this._cpParamsBox();
            if (!this._cpParamsMode) {
                this._cpParamsMode = true;
                this._cpParamsOpenBefore = this.isPanelDocked("params");
                panel.classList.add("comp-mode");
            }
            const want = st.want.params === undefined ? true : st.want.params;
            if (want !== this.isPanelDocked("params")) this.setPanelDocked("params", want);
            this._cpParamsTitle();
        } else if (this._cpParamsMode) {
            st.want.params = this.isPanelDocked("params");
            this._cpParamsMode = false;
            panel.classList.remove("comp-mode");
            if (this.paramsTitle) this.paramsTitle.innerText = "No Node Selected";
            if (this.currentParamNodeId != null) this.updateParamsPanel?.(true);
            if (this.isPanelDocked("params") !== !!this._cpParamsOpenBefore) this.setPanelDocked("params", !!this._cpParamsOpenBefore);
        }
    },

    _cpParamsTitle(n) {
        if (!this._cpParamsMode || !this.paramsTitle) return;
        const ed = this.compEditor();
        if (n === undefined) n = ed && ed.selected ? ed.selected() : null;
        this.paramsTitle.innerText = n ? `${n.name || n.id}` : "Comp";
    },

    /** The viewer moved into another window (popped out or back): every comp's editor draws in that one now. */
    _cpAfterMove() {
        const st = this._cpState();
        for (const rec of Object.values(st.tabs)) if (rec.editor && rec.editor.moved) rec.editor.moved();
    },

    compTabLeave() {
        if (!this._cpOn) return;
        const st = this._cpState();
        this._cpOn = false;
        this._cpKeyTicks();
        this.stop();
        if (this._cpSavedFps != null) { this._setFpsUi(this._cpSavedFps); this._cpSavedFps = null; }
        const endEl = this.container.querySelector("#total-f");
        if (endEl) { endEl.readOnly = true; endEl.classList.remove("editable"); endEl.title = "Last frame"; }
        this.viewport.classList.remove("comp-mode");
        if (st.host) st.host.style.display = "none";
        this._cpSeatBottom(null);
        this._cpRotoUnmount();
        this._cpParams(false);
        if (this.isPanelDocked && this.setPanelDocked) {
            for (const id of Object.keys(COMP_PANELS)) {
                st.want[id] = this.isPanelDocked(id);
                if (this.isPanelDocked(id)) this.setPanelDocked(id, false);
            }
        }
        if (this.barGroupsSync) this.barGroupsSync();
    },

    // ── time: the viewer's bar drives the comp ───────────────────────────────

    /** The viewer's key handler asks first: the comp's own keys, while the focus is in one of its parts. */
    compKeyDown(e) {
        const rec = this._cpActive();
        return !!(rec && rec.editor && rec.editor.handleKey && rec.editor.handleKey(e));
    },

    /** The framing mask changed (imageViewer_frameMasks.js frameMaskSet): every comp tab draws it again. */
    compFrameMaskSync() {
        if (!this._cpState) return;
        const st = this._cpState();
        for (const rec of Object.values(st.tabs || {})) if (rec.editor && rec.editor.frameMaskChanged) rec.editor.frameMaskChanged();
    },

    _cpActive() { return this._cpOn ? this._cpState().tabs[this.activeTab] || null : null; },

    /** The editor of the comp tab on screen, or null (the agent's state and the tests read it). */
    compEditor() { const r = this._cpActive(); return r ? r.editor : null; },

    _cpFrameCount() {
        const rec = this._cpActive();
        const c = rec && rec.editor ? rec.editor.comp() : null;
        return c ? c.format.frames : 0;
    },

    /**
     * Key ticks on the main timeline for the selected node(s): only while a node is selected (Sebastian 2026-11-24),
     * a Roto node's shape keys too (Sebastian 2026-12-08). A click goes to the frame, a drag moves every key of
     * the selected nodes on it, a double-click deletes them (one undo step each).
     */
    _cpKeyTicks() {
        const host = this.container && this.container.querySelector("#kf-ticks");
        if (!host || this._cpTickDragging) return;
        const rec = this._cpOn ? this._cpActive() : null;
        const ed = rec && rec.editor;
        if (!ed) {
            if (host.dataset.owner === "comp") { host.innerHTML = ""; delete host.dataset.owner; }
            return;
        }
        host.dataset.owner = "comp";
        host.innerHTML = "";
        const frames = ed.keyFrames();
        const bounds = this.getTimelineBounds();
        const span = Math.max(1, bounds.max - bounds.min);
        const cur = Math.round(this.currentFrame || 0);
        const doc = host.ownerDocument;
        for (const f of frames) {
            if (f < bounds.min || f > bounds.max) continue;
            const tick = doc.createElement("div");
            tick.className = "kf-tick" + (f === cur ? " cur" : "");
            tick.style.left = `${((f - bounds.min) / span) * 100}%`;
            tick.dataset.frame = String(f);
            tick.title = `Key at frame ${f} — click to go there · drag to retime · double-click to delete`;
            tick.onmousedown = (e) => this._cpTickDown(e, ed, f);
            tick.ondblclick = (e) => { e.preventDefault(); e.stopPropagation(); ed.deleteKeysAt(f); this._cpKeyTicks(); };
            host.appendChild(tick);
        }
    },

    /** A key tick pressed: a click goes to its frame, a drag (past a few pixels) moves its keys. */
    _cpTickDown(e, ed, frame) {
        if (e.button !== 0) return;
        e.preventDefault(); e.stopPropagation();
        const tick = e.currentTarget, host = tick.parentElement;
        const rect = host.getBoundingClientRect();
        const bounds = this.getTimelineBounds();
        const span = Math.max(1, bounds.max - bounds.min);
        const win = tick.ownerDocument.defaultView || window;
        const x0 = e.clientX;
        let target = frame, moving = false;
        const move = (ev) => {
            ev.preventDefault();
            if (!moving && Math.abs(ev.clientX - x0) < 4) return;
            moving = true;
            this._cpTickDragging = true;
            const pct = Math.max(0, Math.min(1, (ev.clientX - rect.left) / (rect.width || 1)));
            target = bounds.min + Math.round(pct * span);
            tick.style.left = `${((target - bounds.min) / span) * 100}%`;
            tick.title = `Key at frame ${target}`;
        };
        const up = () => {
            win.removeEventListener("mousemove", move);
            win.removeEventListener("mouseup", up);
            this._cpTickDragging = false;
            if (!moving) { this.stop(); this.setFrame(frame); return; }
            if (target !== frame) ed.moveKeysAt(frame, target);
            this._cpKeyTicks();
        };
        win.addEventListener("mousemove", move);
        win.addEventListener("mouseup", up);
    },

    _cpSetFrame(idx) {
        const rec = this._cpActive();
        const ed = rec && rec.editor;
        const max = Math.max(0, this._cpFrameCount() - 1);
        const f = Math.max(0, Math.min(Math.round(Number(idx) || 0), max));
        this.currentFrame = f;
        this.timeline.value = f;
        const cur = this.container.querySelector("#cur-f");
        if (cur) cur.innerText = f;
        if (ed && ed.state.frame !== f) ed.setFrame(f, { fromHost: true });
        this._cpKeyTicks();
    },

    _cpSyncBar() {
        if (!this._cpOn) return;
        const rec = this._cpActive();
        const ed = rec && rec.editor;
        const c = ed ? ed.comp() : null;
        const fps = c ? c.format.fps : 0;
        if (fps > 0 && this.fps !== fps) {
            if (this._cpSavedFps == null) this._cpSavedFps = this.fps;
            const was = this.isPlaying;
            this._setFpsUi(fps);
            if (was) { this.stop(); this.play(); }
        }
        this.applyTimelineBounds();
        const f = ed ? Math.min(ed.state.frame, Math.max(0, this._cpFrameCount() - 1)) : 0;
        this.currentFrame = f;
        this.timeline.value = f;
        const cur = this.container.querySelector("#cur-f");
        if (cur) cur.innerText = f;
        const endEl = this.container.querySelector("#total-f");
        if (endEl) {
            endEl.readOnly = !c;
            endEl.classList.toggle("editable", !!c);
            endEl.title = c ? "The comp's last frame - type to make it longer or shorter" : "Last frame";
        }
    },

    /** The bar's last-frame / fps boxes: Motion's patch ({duration} = frames, {fps}) onto the comp's format. */
    compSetFormat(patch) {
        const rec = this._cpActive();
        if (!rec || !rec.editor) return;
        const f = {};
        if (patch.duration != null) f.frames = Math.max(1, Math.round(patch.duration));
        if (patch.fps != null && patch.fps > 0) f.fps = patch.fps;
        if (Object.keys(f).length) rec.editor.setFormat(f);
    },

    /** The viewer's exposure and channel into the comp on screen (from `applyExposure`, and when one is built). */
    compViewSync() {
        if (!this._cpOn) return;
        const rec = this._cpState().tabs[this.activeTab];
        if (rec && rec.editor && rec.editor.setViewing) {
            rec.editor.setViewing({ ev: this.exposure || 0, channel: COMP_CHANNEL[this.channelView] || "rgb" });
        }
    },

    _cpSeat(rec) {
        // A comp draws its own picture: hand it the exposure and channel the viewer is on.
        if (this._cpOn && rec && rec.editor) this.compViewSync();
        for (const [id, part] of Object.entries(COMP_PANELS).concat([["params", "props"]])) {
            const slot = this._cpSlot(id);
            if (!slot) continue;
            const el = rec && rec.editor && rec.editor.parts ? rec.editor.parts[part] : null;
            if (el && part === "graph" && this._cpBottom) {
                // The graph is in ComfyUI's bottom panel (imageViewer_compComfyTab.js); this panel says where.
                const note = this._cpNote(slot.ownerDocument, "The node graph is open in ComfyUI's bottom panel (its Comp tab). ");
                const back = slot.ownerDocument.createElement("button");
                back.className = "mg-btn";
                back.textContent = "Show it here";
                back.addEventListener("click", () => this.compBottomDetach(this._cpBottom));
                note.append(back);
                slot.replaceChildren(note);
            } else if (el) { if (slot.firstChild !== el || slot.childNodes.length !== 1) slot.replaceChildren(el); }
            else slot.replaceChildren(this._cpNote(slot.ownerDocument, "Open a comp to see its " + (part === "graph" ? "node graph" : part) + "."));
        }
        this._cpSeatBottom(rec);
        // The extra Node Graph panels look at the same comp: re-attach them to this tab's editor.
        if (this._dockInstancesOf) {
            for (const { inst } of this._dockInstancesOf("compGraph")) inst.attach(rec && rec.editor);
        }
        if (rec && rec.editor) this._viewerWindow().requestAnimationFrame(() => rec.editor.relayout && rec.editor.relayout());
    },

    // ── ComfyUI's bottom panel (imageViewer_compComfyTab.js) ─────────────────

    /** The bottom panel's Comp tab is up: the graph of the comp on screen goes there. */
    compBottomAttach(slot) {
        this._cpBottom = slot;
        this._cpSeat(this._cpActive());
    },

    /** It went (or "Show it here"): the graph comes back to the Node Graph panel. */
    compBottomDetach(slot) {
        if (slot && this._cpBottom !== slot) return;
        const was = this._cpBottom;
        this._cpBottom = null;
        this._cpSeat(this._cpActive());
        if (was && was.isConnected) this._cpSeatBottomNote(was, "The node graph is in the viewer's Node Graph panel.", "Show it here",
            () => this.compBottomAttach(was));
    },

    _cpSeatBottom(rec) {
        const slot = this._cpBottom;
        if (!slot) return;
        const el = rec && rec.editor && rec.editor.parts ? rec.editor.parts.graph : null;
        if (el) { if (slot.firstChild !== el || slot.childNodes.length !== 1) slot.replaceChildren(el); return; }
        this._cpSeatBottomNote(slot, "The viewer is not on a comp. Its node graph shows here while it is.", "Open Comp…", () => {
            if (this.requestPanelOpen) this.requestPanelOpen();
            this.spaceOpen("comp");
        });
    },

    _cpSeatBottomNote(slot, text, label, fn) {
        const doc = slot.ownerDocument;
        const box = doc.createElement("div");
        box.className = "ivc-note";
        box.append(Object.assign(doc.createElement("div"), { textContent: text }));
        const b = doc.createElement("button");
        b.textContent = label;
        b.addEventListener("click", fn);
        box.append(b);
        slot.replaceChildren(box);
    },

    _cpSlot(id) {
        if (id === "params") { const box = this._cpParamsBox(); return box ? box.querySelector(":scope > .comp-slot") : null; }
        const panel = this._dockPanelEl ? this._dockPanelEl(id) : null;
        return panel ? panel.querySelector(":scope > .comp-slot") : null;
    },

    /** A comp panel was opened (the bar's Comp group, a tab of the dock): its part goes into it. */
    compPanelShown() { if (this._cpOn) this._cpSeat(this._cpActive()); },

    _cpNote(doc, text) {
        const n = doc.createElement("div");
        n.className = "mg-note";
        n.textContent = text;
        return n;
    },

    async _cpBuild(key, rec) {
        const doc = rec.el.ownerDocument;
        rec.shown = true;
        if (!rec.path) { this._cpEmptyState(rec); return; }
        if (!rec.pending) {
            try {
                const res = await api.fetchApi(`/imageviewer/comp?path=${encodeURIComponent(rec.path)}`);
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
                rec.pending = data.comp;
            } catch (e) {
                rec.el.replaceChildren(this._cpNote(doc, `Cannot open ${baseOf(rec.path)}: ${e.message || e}`));
                return;
            }
        }
        const comp = rec.pending;
        rec.pending = null;
        rec.el.replaceChildren();
        const stage = doc.createElement("div");
        stage.className = "comp-stage";
        rec.el.append(stage);
        const bounds = () => this.getTimelineBounds();
        // The Cache nodes' memory (Settings › Comp), shared by every comp tab.
        setHoldBudgetMB(pref(PREF.compCacheMB));
        rec.editor = createCompEditor(stage, {
            // The viewer lends the Curve Editor and Dope Sheet its menus (imageViewer_compAnim.js).
            viewer: this,
            transport: {
                toggle: () => { this.isPlaying ? this.stop() : this.play(); },
                step: (n) => this.step(n),
                first: () => { this.stop(); this.setFrame(bounds().min); },
                last: () => { this.stop(); this.setFrame(bounds().max); },
            },
            onFrame: (f) => { if (this.activeTab === key) { this.stop(); this.setFrame(f); } },
            onComp: () => { if (this.activeTab === key) this._cpSyncBar(); },
            onDirty: (dirty) => this._cpTabDirty(key, dirty),
            showProps: () => { if (this.setPanelDocked && !this.isPanelDocked("params")) this.setPanelDocked("params", true); else if (this.dockTabFront) this.dockTabFront("params"); },
            onSelect: (n) => { if (this.activeTab === key) { this._cpParamsTitle(n || null); this._cpKeyTicks(); } },
            onKeys: () => { if (this.activeTab === key) this._cpKeyTicks(); },
            // The Roto node is the viewer's Roto tool's (imageViewer_compRoto.js).
            roto: {
                mount: (n, slot) => { if (this.activeTab === key) this._cpRotoMount(rec, n, slot); },
                unmount: () => { if (this._cpRoto && this._cpRoto.rec === rec) this._cpRotoUnmount(); },
            },
            rotoMatte: (roto, f, cw, ch, W, H, doc) => this._cpRotoMatte(roto, f, cw, ch, W, H, doc),
            onView: () => { if (this._cpRoto && this._cpRoto.rec === rec) this.updateToolOverlay(); },
            loadSource: (node, frame, how) => this._cpLoadSource(rec, node, frame, how),
            loadDeep: (node, frame) => this._cpLoadDeep(rec, node, frame),
            // The Cache nodes set to disk keep their frames on the ComfyUI machine (src/comp_cache.py).
            cacheDisk: this._cpCacheDisk(),
            importCamera: (kind, node) => this._cpImportCamera(rec, kind, node),
            // The 3D nodes drawn by the 3D space's renderer (imageViewer_comp3dEngine.js), one per comp tab.
            engine3d: () => rec.engine || null,
            engine3dReady: () => this._cpEngine(rec).ensure(),
            engine3dWhy: () => (rec.engine ? rec.engine.why : ""),
            loadScene: (node) => this._cpLoadScene(rec, node),
            sceneTabs: () => this._cpSceneTabs(),
            // The 3D room in the picture's place (imageViewer_comp3dRoom.js): the same view, on screen.
            room3d: (stage, api) => this._cpEngine(rec).openRoom(stage, api),
            room3dClose: () => { if (rec.engine) rec.engine.closeRoom(); },
            room3dSync: () => { if (rec.engine) rec.engine.roomSync(); },
            room3dKey: (k) => !!(rec.engine && rec.engine.roomKey(k)),
            playing: () => !!this.isPlaying,
            onCache: () => { if (this.activeTab === key && this.queueCacheMarks) this.queueCacheMarks(); },
            // The viewer's framing mask (imageViewer_frameMasks.js), drawn over the comp's format box.
            frameMask: () => (this._frameMask ? this._frameMask() : null),
            frameMaskToggle: () => { if (this.frameMaskToggle) this.frameMaskToggle(); },
            frameMaskMenu: (e, anchor) => { if (this._frameMaskMenu) this._frameMaskMenu(e, anchor); },
            ocioInfo: () => this._cpOcioInfo(),
            tools: (op, extra) => this._cpTools(op, extra),
            ocioLut: (spec) => this._cpOcioLut(spec, rec),
            onDisplay: (v) => { try { localStorage.setItem("imageviewer.comp.display", v || ""); } catch (_) { /* not kept */ } },
            setChannel: (c) => this.setChannelView(VIEW_CHANNEL[c] || "all"),
            exposureHeld: () => !!this.isExposureModifierActive,
            setExposure: (v) => this.setExposure(v),
            nudgeExposure: (d) => this.setExposure((this.exposure || 0) + d),
            sourceInfo: (node) => this._cpSourceInfo(rec, node),
            pickFile: (cb) => this._cpPickFootage(cb),
            pathsOf: (items) => this.compPathsOf(items),
            openFile: (cb, cur) => this._cpOpenFootage(rec, cb, cur),
            uploadFiles: (files) => this._cpUploadFootage(files),
            save: (path, c) => this._cpSave(path, c),
            recent: () => this.spaceRecentEntry("comp"),
            newComp: () => this.compNew(),
            open: () => this.compPickFile(),
            saveAs: (c) => this.compSaveAs(rec, c),
            render: () => this.compRenderDialog(rec),
            exportNuke: () => this.compNukeDialog(rec),
            renderWrites: (ids) => this.compWritesDialog(rec, ids),
            metadata: (id, f) => this._cpMetadata(rec, id, f),
            relink: () => this.compRelinkDialog(rec),
            localise: () => this.compLocaliseDialog(rec),
            farm: () => this.compFarmDialog(rec),
            track: (body, progress, cancelled) => this.compTrack(rec, body, progress, cancelled),
            notify: (m, sev) => notice(sev || "info", m),
            pickLut: (cb) => this._cpPickLut(rec, cb),
            writeContext: () => this._cpWriteContext(),
            pickOutFile: (cur, type, cb) => this._cpPickOutFile(rec, cur, type, cb),
            cdlImport: (apply) => this._cpCdlImport(rec, apply),
            cdlExport: (n, values) => this._cpCdlExport(rec, n, values),
            aiRun: (id, frames) => this._cpAiRun(rec, id, frames),
            grainAnalyse: (id, frames) => this._cpGrainAnalyse(rec, id, frames),
            aiStop: (id) => this._cpAiStop(id),
            aiModels: (id) => this._cpAiModels(rec, id),
            aiTakeWorkflow: (how) => this.compAiTakeWorkflow(how),
            aiReloadWorkflow: (c) => this.compAiReloadWorkflow(c),
            aiSavedWorkflows: () => this._cpWfSaved(),
            vfxRun: (id) => this._cpVfxRun(rec, id),
            vfxStop: (id) => this._cpVfxStop(id),
        });
        try { const v = localStorage.getItem("imageviewer.comp.display"); if (v) rec.editor.setDisplay(v); } catch (_) { /* none kept */ }
        this.compViewSync();
        const check = rec.editor.load(comp, rec.path);
        if (!check.ok) notice("warn", "The comp has problems", check.errors.slice(0, 3).join("; "));
        if (this.activeTab === key) { this._cpSyncBar(); this._cpSeat(rec); }
    },

    _cpEmptyState(rec) {
        const doc = rec.el.ownerDocument;
        const box = doc.createElement("div");
        box.className = "mg-open-state";
        const h = doc.createElement("div");
        h.className = "mg-open-title";
        h.textContent = "Comp";
        const p = doc.createElement("div");
        p.className = "mg-open-text";
        p.textContent = "A node graph over pictures, films and sequences: Merge, Transform, Grade, Blur, keyed over time, "
            + "in linear float. Make a new comp, or open a *.comp.json.";
        const row = doc.createElement("div");
        row.style.cssText = "display:flex;gap:8px;justify-content:center";
        const mk = (label, fn) => { const b = doc.createElement("button"); b.className = "mg-open-btn"; b.textContent = label; b.addEventListener("click", fn); return b; };
        row.append(mk("New comp", () => this.compNew()), mk("Open…", () => this.compPickFile()));
        box.append(h, p, row);
        rec.el.replaceChildren(box);
    },

    // ── what the Reads show ──────────────────────────────────────────────────

    async _cpSourceInfo(rec, node) {
        const st = this._cpState();
        const key = `${rec.path}|${node.file}|${node.local || ""}`;
        if (st.infos.has(key)) return st.infos.get(key);
        const q = new URLSearchParams({ file: node.file || "", comp: rec.path, local: node.local || "" });
        const p = api.fetchApi(`/imageviewer/comp_source?${q}`).then((r) => r.json()).catch(() => ({ kind: "missing" }));
        st.infos.set(key, p);
        const info = await p;
        if (info.kind === "missing") setTimeout(() => st.infos.delete(key), 3000);   // it may be written yet
        return info;
    },

    /** The server's OCIO config (colourspaces, displays, views, the working space), asked once. */
    /** The tool library (src/comp_tools.py): op list | get | save | delete. */
    async _cpTools(op, extra = {}) {
        const res = await api.fetchApi("/imageviewer/comp_tools", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify(Object.assign({ op }, extra)),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        return data;
    },
    /** The OCIO config was changed in the settings: Comp's lists and transforms, and the viewer's colour menu, again. */
    ocioConfigChanged() {
        const st = this._cpState();
        st.ocio = null;
        for (const rec of Object.values(st.tabs || {})) if (rec && rec.editor && rec.editor.reloadOcio) rec.editor.reloadOcio();
        if (this.initColor) this.initColor().catch(() => {});
    },

    _cpOcioInfo() {
        const st = this._cpState();
        if (!st.ocio) {
            st.ocio = api.fetchApi("/imageviewer/comp_ocio").then((r) => (r.ok ? r.json() : { available: false, colorspaces: [], displays: [] }))
                .catch(() => ({ available: false, colorspaces: [], displays: [] }));
        }
        return st.ocio;
    },

    /** An OCIO transform baked for the preview: {size, shaper, data} (a 3D LUT behind a shaper, or a matrix), or null. */
    async _cpOcioLut(spec, rec) {
        const q = new URLSearchParams({ src: spec.src || "" });
        if (spec.file) {   // a LUT node's file (beside the comp when relative)
            q.set("file", spec.file);
            if (rec && rec.path) q.set("comp", rec.path);
        } else if (spec.display) { q.set("display", spec.display); q.set("view", spec.view || "*"); } else q.set("dst", spec.dst || "");
        const res = await api.fetchApi(`/imageviewer/comp_lut?${q}`);
        if (!res.ok) {
            let why = `HTTP ${res.status}`;
            try { const j = await res.json(); if (j && j.error) why = j.error; } catch (_) { /* not JSON */ }
            throw new Error(why);
        }
        let buf = await res.arrayBuffer();
        if (res.headers.get("X-ImageViewer-Enc") === "gzip" || new Uint8Array(buf, 0, 2)[0] === 0x1f) {
            buf = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
        }
        return { size: Number(res.headers.get("X-Lut-Size")) || 0, shaper: res.headers.get("X-Lut-Shaper") || "lin:0:1", data: new Float32Array(buf) };
    },

    // ── colour files: LUTs and CDLs (comp_files on the server) ───────────────

    /** A file of the comp's folder named relative to it when it lies there or below, else its whole path. */
    _cpRelative(rec, path) {
        const dir = String(rec.path || "").replace(/[\\/][^\\/]*$/, "");
        const norm = (x) => x.replace(/\\/g, "/");
        const d = norm(dir) + "/", f = norm(path);
        return dir && f.toLowerCase().startsWith(d.toLowerCase()) ? f.slice(d.length) : path;
    },
    /** A Write's path, chosen in the shared Save as dialog (folder + name); nothing is written until it renders. */
    _cpPickOutFile(rec, cur, type, cb) {
        const compDir = String(rec.path || "").replace(/[\\/][^\\/]*$/, "");
        const was = String(cur || "").replace(/\\/g, "/");
        const abs = !was ? "" : /^([a-z]:)?\//i.test(was) ? was : (compDir ? compDir.replace(/\\/g, "/") + "/" + was : "");
        const start = abs ? abs.replace(/\/[^/]*$/, "") : compDir;
        const ext = String(type || "exr").toLowerCase();
        const film = ["mov", "mp4", "webm"].includes(ext);
        const base = abs ? abs.split("/").pop() : (nameOf(rec.path || "comp") || "comp") + (film ? "." + ext : ".####." + ext);
        return openSaveAsDialog(this.container, {
            title: "Write to", id: "comp-write", kind: "comp", name: base, start, go: "Use",
            exts: C.WRITE_FORMATS.map((f) => "." + f),
            note: "Nothing is written now: the Write writes there when it renders. One # per digit of the frame number (shot.####.exr).",
            onSave: async ({ folder, name }) => {
                let n = String(name || "").trim();
                if (!n) return { ok: false, message: "Type a name." };
                if (/[\\/]/.test(n)) return { ok: false, message: "A name, not a path: pick the folder above." };
                if (!/\.[a-z0-9]{2,5}$/i.test(n)) n += film ? "." + ext : ".####." + ext;
                const path = String(folder).replace(/[\\/]+$/, "") + "/" + n;
                cb(this._cpRelative(rec, path));
                return { ok: true, path };
            },
        });
    },
    _cpPickLut(rec, cb) {
        openFilePicker(this.container, {
            id: "comp-lut", title: "A LUT file", exts: LUT_EXTS, go: "Use",
            note: "A .cube is read as it is; the other formats need OpenColorIO on the server.",
            onPick: async ([file]) => {
                if (!file) return { ok: false, message: "Pick a file." };
                cb(this._cpRelative(rec, file.path));
                return { ok: true };
            },
        });
    },
    _cpCdlImport(rec, apply) {
        openFilePicker(this.container, {
            id: "comp-cdl", title: "A colour decision (.cc, .cdl, .ccc)", exts: CDL_EXTS, go: "Read",
            note: "The first correction in the file is read: slope, offset, power and saturation.",
            onPick: async ([file]) => {
                if (!file) return { ok: false, message: "Pick a file." };
                const q = new URLSearchParams({ file: file.path, comp: rec.path || "" });
                const res = await api.fetchApi(`/imageviewer/comp_cdl?${q}`);
                const data = await res.json().catch(() => ({}));
                if (!res.ok) return { ok: false, message: data.error || `HTTP ${res.status}` };
                apply(data);
                notice("info", `Read ${baseOf(file.path)}${data.id ? ` (${data.id})` : ""}`);
                return { ok: true };
            },
        });
    },
    /** Write a CDL node's numbers beside the comp as <comp>_<node>.cc (the next free name; never over a file). */
    async _cpCdlExport(rec, n, values) {
        if (!rec.path) { notice("warn", "Save the comp first", "The .cc is written beside it."); return; }
        const stem = `${nameOf(rec.path)}_${String(n.name || n.id).replace(/[^\w.-]+/g, "_")}`;
        for (let i = 1; i < 100; i++) {
            const file = `${stem}${i > 1 ? `_${i}` : ""}.cc`;
            try {
                const out = await cpPost("/imageviewer/comp_cdl", { comp: rec.path, file, values, id: n.name || n.id });
                notice("info", "CDL written", out.path);
                return;
            } catch (e) {
                if (e.status === 409) continue;
                notice("error", "The CDL was not written", String(e.message || e));
                return;
            }
        }
        notice("error", "The CDL was not written", "There are 99 already.");
    },

    // ── AI nodes: a frame range through the node's workflow as ONE ComfyUI job (comp_ai on the server) ──

    /** An AI node's own short list of workflows (the server's comp_ai_workflows/index.json): {kind, action,
     * workflows, choice (the default)}, asked once per node kind and action. */
    async _cpAiList(n) {
        const kind = n && C.EX.AI_KINDS[n.type];
        if (!kind) return null;
        const prompt = kind === "inpaint" ? (n.prompt || "") : "";
        const key = `${kind}|${kind === "inpaint" && prompt.trim() ? "fill" : ""}`;
        const kept = this._cpAiLists || (this._cpAiLists = new Map());
        if (!kept.has(key)) {
            const ask = cpPost("/imageviewer/comp_ai_workflows", { kind, prompt });
            kept.set(key, ask);
            ask.catch(() => kept.delete(key));
        }
        return kept.get(key);
    },

    /** What an AI node can pick: its workflows, which one it uses, and that workflow's model inputs with the files
     * ComfyUI's model folders hold ({workflows, choice, using, inputs}). */
    async _cpAiModels(rec, id) {
        const ed = rec.editor, n = ed && ed.node(id);
        if (n && n.type === "ai_workflow") {
            const c = C.EX.customOf(n);
            if (!c) return { workflows: [], inputs: [], custom: null };
            const r = await cpPost("/imageviewer/comp_ai_models", { kind: "workflow", workflow: "custom", graph: c.graph });
            return { workflows: [], using: "custom", inputs: r.inputs || [] };
        }
        const a = await this._cpAiList(n);
        if (!a) return { workflows: [], inputs: [] };
        const custom = C.EX.usesCustom(n);
        const using = custom ? "custom" : n.workflow && a.workflows.some((w) => w.id === n.workflow) ? n.workflow : a.choice;
        const out = { workflows: a.workflows, choice: a.choice, using, inputs: [] };
        if (custom) {
            const r = await cpPost("/imageviewer/comp_ai_models", { kind: a.kind, workflow: "custom", graph: C.EX.customOf(n).graph });
            out.inputs = r.inputs || [];
            return out;
        }
        if (!using) return out;
        const item = a.workflows.find((w) => w.id === using);
        if (item?.tune?.length) out.settings = await this._paintTuneSpecs(item).catch(() => []);
        const graph = item ? await this._paintPrompt(item, () => {}) : null;
        const r = await cpPost("/imageviewer/comp_ai_models", { kind: a.kind, prompt: n.prompt || "", workflow: using, graph });
        out.inputs = r.inputs || [];
        return out;
    },

    /** A yes / no question in a small dialog over the comp: true for *okText*. */
    _cpConfirm(rec, title, text, okText) {
        const doc = rec.el.ownerDocument;
        const el = (tag, cls, t) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (t != null) e.textContent = t; return e; };
        return new Promise((done) => {
            const shade = el("div", "cp-dlg-shade");
            const box = el("div", "cp-dlg cp-confirm");
            box.append(el("h3", "", title));
            const note = el("div", "cp-note", text);
            note.style.whiteSpace = "pre-line";
            box.append(note);
            const go = el("div", "cp-go");
            const cancel = el("button", "mg-btn", "Not now");
            const ok = el("button", "mg-btn on cp-confirm-ok", okText);
            go.append(cancel, ok); box.append(go); shade.append(box);
            const end = (v) => { shade.remove(); done(v); };
            cancel.addEventListener("click", () => end(false));
            ok.addEventListener("click", () => end(true));
            box.tabIndex = -1;
            box.addEventListener("keydown", (e) => {
                e.stopPropagation();
                if (e.key === "Escape") { e.preventDefault(); end(false); } else if (e.key === "Enter") { e.preventDefault(); end(true); }
            });
            shade.addEventListener("pointerdown", (e) => { e.stopPropagation(); if (e.target === shade) end(false); });
            rec.el.append(shade);
            setTimeout(() => ok.focus(), 0);
        });
    },

    /**
     * Whether the model files an AI node's workflow needs are here, fetching them when the user says so (Paint's
     * routes: /paint/models for the plan and sizes, /paint/download for the files, from Hugging Face into
     * ComfyUI's model folders). Asked first, with each file, its size and where it goes; the download shows on
     * the node's busy line and Stop stops it. False when the user says not now or stops it.
     */
    async _cpModelsReady(rec, item, tell, run) {
        const gone = (item && item.missing || []).filter((m) => m.kind !== "node");
        if (!gone.length) return true;
        tell("looking up the model files");
        const plan = await cpPost("/imageviewer/paint/models", { workflow: item.id });
        const files = (plan.files || []).filter((f) => f.url);
        if (!files.length) return true;                 // nothing offered: the run says what is missing
        const mb = (n) => (n ? (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`) : "size not known");
        const list = files.map((f) => `• ${f.name} (${mb(f.size)}) into models/${f.folder}`).join("\n");
        const more = plan.unknown && plan.unknown.length ? `\nNot offered for download (put them there yourself): ${plan.unknown.join(", ")}` : "";
        const yes = await this._cpConfirm(rec, "Download the models?",
            `${item.label} needs model files that are not on this machine:\n${list}\nTogether ${mb(plan.total)}, from Hugging Face.${more}`, "Download");
        if (!yes) return false;
        const { job } = await cpPost("/imageviewer/paint/download", { workflow: item.id });
        showInstallLog(job, { host: this.container });
        run.stop = () => { cpPost("/imageviewer/paint/download", { job, cancel: true }).catch(() => {}); };
        let st;
        try {
            for (;;) {
                await new Promise((r) => setTimeout(r, 1000));
                st = await cpPost("/imageviewer/paint/download", { job });
                const total = st.files.reduce((t, f) => t + (f.size || 0), 0);
                const done = st.files.reduce((t, f) => t + (f.done || 0), 0);
                const now = st.files.find((f) => f.state === "fetching");
                tell(`downloading ${now ? now.name : "the models"} · ${mb(done)} of ${mb(total)}`);
                if (st.state !== "running") break;
            }
        } finally { run.stop = null; }
        if (st.state === "done") {
            if (this._cpAiLists) this._cpAiLists.clear();
            if (rec.editor && rec.editor.forgetAiModels) rec.editor.forgetAiModels();
            return true;
        }
        if (st.state === "stopped" || run.stopped) return false;
        throw new Error("the download did not work: " + (st.error || st.state));
    },

    /** Stop an AI node's job: out of ComfyUI's queue, or interrupted if it runs. */
    _cpAiStop(id) {
        const run = this._cpAiRuns && this._cpAiRuns.get(id);
        if (run) { run.stopped = true; if (run.stop) run.stop(); }
    },

    /**
     * Run an AI node on these frames: ONE ComfyUI job for them all (or jobs of the node's `per_job` frames), the
     * models loaded once; the answers come back as a PNG sequence beside the comp and become the node's results
     * (one undo step a job).
     */
    /** Measure a Grain / Degrain / Regrain node's grain on the server at full size and keep it on the node. */
    async _cpGrainAnalyse(rec, id, frames) {
        const ed = rec.editor;
        if (!ed) return;
        if (!rec.path) { notice("warn", "Save the comp first", "The footage is found from where the comp is."); return; }
        try {
            const res = await cpPost("/imageviewer/comp_grain", { path: rec.path, comp: ed.comp(), node: id, frames });
            if (rec.editor && ed.grainProfile(id, res.profile))
                notice("info", "Grain measured", `${res.frames.length === 1 ? `Frame ${res.frames[0]}` : `${res.frames.length} frames`} at ${res.width} x ${res.height}.`);
        } catch (e) {
            notice("error", "The grain was not measured", String(e.message || e));
        }
    },

    async _cpAiRun(rec, id, frames, { agent = false } = {}) {
        const ed = rec.editor;
        if (!ed) return { done: 0, error: "the comp is not open" };
        if (!rec.path) { notice("warn", "Save the comp first", "The results are kept beside it."); return { done: 0, error: "the comp is not saved" }; }
        const runs = this._cpAiRuns || (this._cpAiRuns = new Map());
        if (runs.has(id)) return { done: 0, error: "the node is running already" };
        const n0 = ed.node(id);
        // A workflow of the node's own (imageViewer_compAiWorkflow.js).
        if (C.EX.usesCustom(n0)) return this._cpAiRunCustom(rec, id, frames, { agent });
        if (n0 && n0.type === "ai_workflow") { notice("warn", "No workflow on the node yet", "Take one from the canvas or a file first."); return { done: 0, error: "the AI Workflow node has no workflow yet: take one from the canvas or a file" }; }
        let a;
        try { a = await this._cpAiList(n0); } catch (e) { notice("error", "The workflows are not here", String(e.message || e)); return { done: 0, error: `no workflows: ${e.message || e}` }; }
        if (!a) return { done: 0, error: `${id} is not an AI node` };
        const wid = n0.workflow && a.workflows.some((w) => w.id === n0.workflow) ? n0.workflow : a.choice;
        if (!wid) { notice("warn", "No workflow for this node here", "This ComfyUI has none of the node packs its workflows need."); return { done: 0, error: "this ComfyUI has none of the node packs the node's workflows need" }; }
        const item = a.workflows.find((w) => w.id === wid);
        const label = `${n0.name || n0.id}`;
        const all = [...new Set(frames)].sort((x, y) => x - y);
        const per = Math.max(0, Math.round(n0.per_job || 0));
        const chunks = [];
        for (let i = 0; i < all.length; i += per || all.length) chunks.push(all.slice(i, i + (per || all.length)));
        const run = { stopped: false, stop: null };
        runs.set(id, run);
        const busy = () => [...runs.keys(), ...(this._cpAiBusy || [])];
        const shared = this._cpAiProgress || (this._cpAiProgress = {});
        const tell = (text) => { shared[id] = text; if (rec.editor) ed.setAiBusy(busy(), Object.assign({}, shared)); };
        tell(`0 / ${all.length}`);
        let done = 0, failed = null, skipped = [];
        try {
            // An agent's run asks no one: missing model files are its answer, to download and run again.
            const gone = agent && item ? (item.missing || []).filter((m) => m.kind !== "node") : [];
            if (gone.length) {
                failed = new Error(`the model files it needs are not on this machine: ${gone.map((m) => `${m.what} (${m.folder})`).join(", ")}`);
                failed.missing = gone;
                return { done: 0, error: failed.message, missing: gone };
            }
            if (item && !(await this._cpModelsReady(rec, item, (t) => tell(t), run))) {
                notice("info", `${label}: not run`, "The model files it needs are not on this machine.");
                return { done: 0, error: "the model files it needs are not on this machine" };
            }
            const graph = item ? await this._paintPrompt(item, () => {}) : null;
            const tune = (item && item.tune && item.tune.length && this._paintTune(wid)) || null;
            for (const part of chunks) {
                if (run.stopped || !rec.editor || !ed.node(id)) break;     // stopped, the tab closed, or the node deleted
                tell(`${done} / ${all.length} · preparing`);
                const key = ed.aiKeyNow(id);
                const prep = await cpPost("/imageviewer/comp_ai_batch", { path: rec.path, comp: ed.comp(), node: id, frames: part,
                    workflow: wid, graph, tune });
                skipped = skipped.concat(prep.skipped || []);
                if (run.stopped) break;
                const pid = await this._paintQueue(prep.graph);
                const base = done;
                const land = async (images) => {
                    const placed = await cpPost("/imageviewer/comp_ai_batch_place", { run: prep.run, images });
                    if (rec.editor && ed.node(id)) ed.aiResults(id, placed.frames, key);
                    done += Object.keys(placed.frames).length;
                    tell(`${done} / ${all.length}`);
                };
                let images;
                try {
                    images = await this._cpAiWaitAll(pid, prep.outputs, run, (k) => tell(`${base + k} / ${all.length}`));
                } catch (e) {
                    // Stopped or failed part way: the frames that came back are kept.
                    if (e.images && Object.keys(e.images).length) { try { await land(e.images); } catch (_) { /* the error below says it */ } }
                    throw e;
                }
                await land(images);
            }
        } catch (e) {
            failed = e;
            const miss = e.data && e.data.missing;
            if (run.stopped) notice("info", `${label}: stopped`, done ? `${done} frame(s) came back before it stopped.` : "");
            else if (miss && miss.length) {
                const list = miss.map((m) => (m.kind === "model" ? `${m.what} (${m.folder})` : `node ${m.what}`)).join(", ");
                const urls = miss.filter((m) => m.url).map((m) => m.url);
                notice("error", "The workflow needs what is not here", `${list} - pick another model or workflow on the node${urls.length ? `, or put the file into that ComfyUI model folder: ${urls.join(" ")}` : ""}`);
            } else notice("error", `${label} did not run`, String(e.message || e));
        } finally {
            runs.delete(id);
            delete shared[id];
            if (rec.editor) ed.setAiBusy(busy(), Object.assign({}, shared));
        }
        if (skipped.length) notice("warn", `${label}: ${skipped.length} frame(s) left out`, skipped.slice(0, 3).map((x) => `frame ${x.frame}: ${x.why}`).join("; "));
        if (!failed && done && !agent) notice("info", `${label}: ${done === 1 ? "the result is in" : `${done} frames are in`} (${chunks.length === 1 ? "one job" : `${chunks.length} jobs`})`, "Save the comp to keep them.");
        return { done, of: all.length, jobs: chunks.length, workflow: wid, skipped,
                 error: failed ? String(failed.message || failed) : (run.stopped ? "stopped" : null) };
    },

    /**
     * An agent's request (comp_routes' POST /imageviewer/comp_agent, edit_comp's run_ai): run a comp's AI node over
     * its frames as the node's Run button does, save the comp and report to /imageviewer/comp_agent_done. The
     * comp is opened in its tab when it is not; nothing is asked (missing model files are the answer).
     */
    async compAgentRun(detail) {
        const { id, args = {} } = detail || {};
        const report = (body) => api.fetchApi("/imageviewer/comp_agent_done", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, ...body }),
        }).catch(() => {});
        try {
            const norm = (p) => String(p || "").replace(/\\/g, "/").toLowerCase();
            const find = () => Object.values(this._cpState().tabs).find((r) => norm(r.path) === norm(args.path));
            let rec = find();
            if (!rec || !this.allTabs[COMP_PREFIX + rec.path]) {
                if (!(await this.compOpenFile(args.path))) throw new Error("the comp could not be opened");
                rec = find();
            } else if (this.activeTab !== COMP_PREFIX + rec.path) this.switchTab(COMP_PREFIX + rec.path);
            const win = this._viewerWindow ? this._viewerWindow() : window;
            for (let t = 0; rec && !rec.editor && t < 200; t++) await new Promise((r) => win.setTimeout(r, 100));
            if (!rec || !rec.editor) throw new Error("the comp's tab did not come up");
            const ed = rec.editor;
            if (ed.isDirty && ed.isDirty()) throw new Error("the comp is open with changes not saved: save or close its tab first");
            const nodes = (ed.comp().nodes || []);
            const want = String(args.node || "");
            const hit = nodes.filter((n) => n.id === want);
            const named = hit.length ? hit : nodes.filter((n) => n.name === want);
            if (named.length !== 1) throw new Error(named.length ? `${named.length} nodes are named ${want}: use the id` : `no node ${want}`);
            const node = named[0];
            if (!C.EX.AI_KINDS[node.type]) throw new Error(`${want} is a ${node.type}, not an AI node (ai_matte, ai_depth, ai_normals, ai_inpaint, ai_upscale, ai_workflow)`);
            const fmt = ed.comp().format || {};
            const count = Math.max(1, Math.round(fmt.frames || 1));
            const first = Number.isInteger(args.first) ? Math.min(args.first, count - 1) : 0;
            const last = Number.isInteger(args.last) ? Math.min(args.last, count - 1) : count - 1;
            if (last < first) throw new Error("last is before first");
            const frames = [];
            for (let f = first; f <= last; f++) frames.push(f);
            report({ state: "running", progress: `0 / ${frames.length}` });
            const res = await this._cpAiRun(rec, node.id, frames, { agent: true });
            if (res.done && rec.editor) {
                await this._cpSave(rec.path, rec.editor.comp());
                rec.editor.markSaved();
            }
            if (res.error && !res.done) report({ state: "error", error: res.error, result: { node: node.id, ...res } });
            else report({ state: "done", result: { node: node.id, saved: !!res.done, ...res } });
        } catch (e) {
            report({ state: "error", error: String(e && e.message || e) });
        }
    },

    /**
     * Wait for a batch prompt: every output node's first picture, {frame: {filename, subfolder, type}}. *outputs*
     * is {frame: output node id}; *onFrame(k)* is told how many have come. Rejects on an error or a stop (what came
     * before a stop is in the error's `images`).
     */
    _cpAiWaitAll(id, outputs, run, onFrame) {
        return new Promise((resolve, reject) => {
            const byNode = new Map(Object.entries(outputs).map(([f, nid]) => [String(nid), f]));
            const got = {};
            let over = false, running = false, timer = null;
            const pick = (out) => {
                const im = out && out.images && out.images[0];
                return im && im.filename ? { filename: im.filename, subfolder: im.subfolder || "", type: im.type || "output" } : null;
            };
            const take = (node, out) => {
                const f = byNode.get(String(node)), im = pick(out);
                if (f === undefined || !im || got[f]) return;
                got[f] = im;
                try { onFrame(Object.keys(got).length); } catch (_) { /* only the bar */ }
            };
            const end = (fn, v) => {
                if (over) return;
                over = true;
                clearInterval(timer);
                for (const [k, f] of hooks) api.removeEventListener(k, f);
                run.stop = null;
                fn(v);
            };
            const fromHistory = async (final) => {
                const asIs = () => { if (final && Object.keys(got).length) end(resolve, got); };
                try {
                    const res = await api.fetchApi(`/history/${encodeURIComponent(id)}`);
                    if (!res.ok) { asIs(); return; }
                    const h = (await res.json())[id];
                    if (!h) { asIs(); return; }
                    for (const [node, out] of Object.entries(h.outputs || {})) take(node, out);
                    const st = h.status || {};
                    if (st.status_str === "error") {
                        const msg = (st.messages || []).find((m) => m[0] === "execution_error");
                        end(reject, Object.assign(new Error(msg ? msg[1].exception_message : "the workflow failed"), { images: got }));
                    } else if (st.completed || final) {
                        if (Object.keys(got).length) end(resolve, got);
                        else if (st.completed) end(reject, new Error("the workflow gave no pictures"));
                    }
                } catch (_) { asIs(); /* else asked again */ }
            };
            const hooks = [
                ["executed", (e) => { const d = e.detail || {}; if (d.prompt_id === id) take(d.node, d.output); }],
                ["execution_start", (e) => { const d = e.detail || {}; if (d.prompt_id === id) running = true; }],
                ["execution_error", (e) => { const d = e.detail || {}; if (d.prompt_id === id) end(reject, Object.assign(new Error(d.exception_message || "the workflow failed"), { images: got })); }],
                ["execution_interrupted", (e) => { const d = e.detail || {}; if (d.prompt_id === id) end(reject, Object.assign(new Error("stopped"), { images: got })); }],
                ["execution_success", (e) => { const d = e.detail || {}; if (d.prompt_id === id) fromHistory(true); }],
            ];
            for (const [k, f] of hooks) api.addEventListener(k, f);
            run.stop = async () => {
                try { await api.fetchApi("/queue", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ delete: [id] }) }); } catch (_) { /* gone already */ }
                if (running && !over) {
                    try { await api.fetchApi("/interrupt", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt_id: id }) }); } catch (_) { /* nothing running */ }
                }
                end(reject, Object.assign(new Error("stopped"), { images: got }));
            };
            timer = setInterval(() => fromHistory(false), 5000);     // a message missed (the socket reconnected): ComfyUI's history knows
        });
    },

    // ── VFX nodes: LTX-2.5's Convert Footage workflows over the comp's range (comp_vfx on the server) ──

    /**
     * Render a VFX node: the server prerenders what comes in (or takes the Read's film), the page queues the
     * workflow's graphs as the History's dialog does, and the result - one film or EXR sequence beside the comp -
     * becomes the node's `results` (one undo step). Parameters shows how far it is; Stop ends it.
     */
    async _cpVfxRun(rec, id) {
        const ed = rec.editor;
        if (!ed) return;
        if (!rec.path) { notice("warn", "Save the comp first", "The result is kept beside it."); return; }
        const busy = this._cpAiBusy || (this._cpAiBusy = new Set());
        if (busy.has(id)) return;
        const n0 = ed.node(id);
        if (!n0 || !C.EX.VFX_KINDS[n0.type]) return;
        const label = `${n0.name || n0.id}`;
        const runs = this._cpVfxRuns || (this._cpVfxRuns = new Map());
        const run = { stops: [], stopped: false };
        runs.set(id, run);
        busy.add(id);
        ed.setAiBusy([...busy, ...((this._cpAiRuns && this._cpAiRuns.keys()) || [])], Object.assign({}, this._cpAiProgress || {}));
        const say = (t) => { if (rec.editor) ed.setVfxNote(id, t); };
        const key = ed.vfxKeyOf(id);
        try {
            say(n0.prerender === "off" ? "Getting the film ready…" : "Prerendering what comes in…");
            const prep = await cpPost("/imageviewer/comp_vfx", { path: rec.path, comp: ed.comp(), node: id });
            if (run.stopped) throw new Error("Stopped");
            const n = prep.graphs.length;
            const outs = [], waits = [];
            const show = (k, what) => say(`${prep.label}${n > 1 ? ` (part ${k + 1} of ${n})` : ""}: ${what}`
                + (prep.note ? ` - ${prep.note}` : ""));
            for (let k = 0; k < n; k++) {
                const g = prep.graphs[k];
                const pid = await this._paintQueue(g);
                const p = this._paintWait(pid, prep.output, {
                    start: () => show(k, "running"),
                    node: (nid) => show(k, (g[nid] && ((g[nid]._meta && g[nid]._meta.title) || g[nid].class_type)) || "running"),
                    progress: (v, m, nid) => show(k, `${(g[nid] && ((g[nid]._meta && g[nid]._meta.title) || g[nid].class_type)) || "running"}${m ? ` ${Math.round((v / m) * 100)}%` : ""}`),
                    stop: (fn) => run.stops.push(fn),
                });
                p.catch(() => {});       // awaited below, in order
                waits.push(p);
            }
            show(0, "waiting in ComfyUI's queue");
            for (const p of waits) outs.push(await p);
            if (run.stopped) throw new Error("Stopped");
            say("Bringing the result in…");
            const res = await cpPost("/imageviewer/comp_vfx_finish", { job: prep.job, results: outs });
            if (rec.editor && ed.node(id)) ed.vfxResult(id, { ...res, key });
            say("");
            notice("info", `${label}: the result is in`, `Frames ${res.first}-${res.last}. Save the comp to keep it.`);
        } catch (e) {
            for (const fn of run.stops) { try { fn(); } catch (_) { /* gone */ } }
            const miss = e.data && e.data.missing;
            if (run.stopped || String(e.message) === "Stopped") say("Stopped.");
            else if (miss && miss.length) {
                const list = miss.map((m) => (m.kind === "model" ? `${m.what} (models/${m.folder})` : `node ${m.what}`)).join(", ");
                say(`Not here: ${list}`);
                notice("error", "The workflow needs what is not here", list);
            } else { say(String(e.message || e)); notice("error", `${label} did not render`, String(e.message || e)); }
        } finally {
            runs.delete(id);
            busy.delete(id);
            if (rec.editor) ed.setAiBusy([...busy, ...((this._cpAiRuns && this._cpAiRuns.keys()) || [])], Object.assign({}, this._cpAiProgress || {}));
        }
    },

    _cpVfxStop(id) {
        const run = this._cpVfxRuns && this._cpVfxRuns.get(id);
        if (!run) return;
        run.stopped = true;
        for (const fn of run.stops) { try { fn(); } catch (_) { /* gone */ } }
    },

    /** The Cache nodes' disk: GET / POST / DELETE /imageviewer/comp_cache (`base` names one node's frames as its inputs are). */
    _cpCacheDisk() {
        const url = (q) => `/imageviewer/comp_cache?${new URLSearchParams(q)}`;
        return {
            list: async (base) => {
                const res = await api.fetchApi(url({ key: base }));
                if (!res.ok) return [];
                const j = await res.json();
                return Array.isArray(j.frames) ? j.frames : [];
            },
            get: async (base, f) => {
                const res = await api.fetchApi(url({ key: base, frame: String(f) }));
                return res.ok ? res.arrayBuffer() : null;
            },
            put: async (base, f, bytes) => {
                const res = await api.fetchApi(url({ key: base, frame: String(f) }), {
                    method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: bytes });
                if (!res.ok) throw new Error(`the disk cache refused the frame (${res.status})`);
            },
            clear: async (base) => { await api.fetchApi(url({ key: base }), { method: "DELETE" }); },
        };
    },

    async _cpLoadSource(rec, node, frame, how = {}) {
        if (!node.file) return null;
        const st = this._cpState();
        const info = await this._cpSourceInfo(rec, node);
        if (!info || !["still", "sequence", "video", "comp"].includes(info.kind)) return null;
        const fmt = how.format || { width: 1920, height: 1080 };
        const most = Math.min(4096, Math.max(64, Math.ceil(Math.max(fmt.width, fmt.height) * (how.scale || 1) * 1.5)));
        const f = info.kind === "still" ? 0 : frame;
        const key = [rec.path, node.file, node.local || "", node.colorspace || "auto", node.offset || 0, node.missing || "black", node.alpha || "auto", f, most].join("|");
        const hit = st.cache.get(key);
        if (hit) { st.cache.delete(key); st.cache.set(key, hit); return hit; }
        const q = new URLSearchParams({ file: node.file, comp: rec.path, frame: String(frame), offset: String(node.offset || 0),
            cs: node.colorspace || "auto", max: String(most), missing: node.missing || "black", local: node.local || "", alpha: node.alpha || "auto" });
        const res = await api.fetchApi(`/imageviewer/comp_pixels?${q}`);
        if (!res.ok) return null;
        const w = Number(res.headers.get("X-Comp-W")), h = Number(res.headers.get("X-Comp-H"));
        let buf = await res.arrayBuffer();
        // Packed only across machines ("none" on this one); a server that does not say always packed it.
        const enc = res.headers.get("X-ImageViewer-Enc");
        if (enc === "gzip" || (!enc && new Uint8Array(buf, 0, 2)[0] === 0x1f)) {
            buf = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
        }
        const half = new Uint16Array(buf);
        const T = f16Table();
        const data = new Float32Array(half.length);
        for (let i = 0; i < half.length; i++) data[i] = T[half[i]];
        const pic = { w, h, data, ow: Number(res.headers.get("X-Comp-OW")) || w, oh: Number(res.headers.get("X-Comp-OH")) || h };
        st.cache.set(key, pic);
        st.cacheBytes += data.byteLength;
        while (st.cacheBytes > CACHE_BYTES && st.cache.size > 1) {
            const [k, v] = st.cache.entries().next().value;
            st.cache.delete(k);
            st.cacheBytes -= v.data.byteLength;
        }
        return pic;
    },

    /** A DeepRead's deep picture at a comp frame (GET comp_deep: counts, then six floats a sample), cached with the pixels. */
    async _cpLoadDeep(rec, node, frame) {
        if (!node.file) return null;
        const st = this._cpState();
        const info = await this._cpSourceInfo(rec, node);
        if (!info || !["still", "sequence"].includes(info.kind)) return null;
        const f = info.kind === "still" ? 0 : frame;
        const key = ["deep", rec.path, node.file, node.offset || 0, f].join("|");
        const hit = st.cache.get(key);
        if (hit) { st.cache.delete(key); st.cache.set(key, hit); return hit.deep; }
        const q = new URLSearchParams({ file: node.file, comp: rec.path, frame: String(frame), offset: String(node.offset || 0) });
        const res = await api.fetchApi(`/imageviewer/comp_deep?${q}`);
        if (!res.ok) return null;
        const w = Number(res.headers.get("X-Comp-W")), h = Number(res.headers.get("X-Comp-H"));
        let buf = await res.arrayBuffer();
        if (res.headers.get("X-ImageViewer-Enc") === "gzip" || new Uint8Array(buf, 0, 2)[0] === 0x1f) {
            buf = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
        }
        const deep = decodeDeep(buf, w, h);
        const bytes = deep.n.byteLength + deep.s.byteLength;
        st.cache.set(key, { deep, data: { byteLength: bytes } });
        st.cacheBytes += bytes;
        while (st.cacheBytes > CACHE_BYTES && st.cache.size > 1) {
            const [k, v] = st.cache.entries().next().value;
            st.cache.delete(k);
            st.cacheBytes -= v.data.byteLength;
        }
        return deep;
    },

    /**
     * A Camera node's keys from somewhere else: "scene" = a camera of a shot open in a 3D tab (its frames from the
     * shot's first, one key a frame over the comp's length), "file" = a camera text file (.chan) picked.
     * -> {tracks, from, frames} for the editor to put on the node.
     */
    async _cpImportCamera(rec, kind, node) {
        const comp = rec.editor && rec.editor.comp();
        const fmt = (comp && comp.format) || { width: 1920, height: 1080, frames: 1 };
        const hap = Number(node.haperture) || 36;
        if (kind === "scene") {
            const found = [];
            for (const key of Object.keys((this._scenes) || {})) {
                const scene = this.previzScene ? this.previzScene(key) : null;
                if (!scene) continue;
                const label = (this.tabLabels && this.tabLabels[key]) || scene.name || key;
                for (const c of sceneCameras(scene)) found.push({ scene, cam: c, label: `${label} \u203a ${c.name}` });
            }
            if (!found.length) throw new Error("no 3D tab with a camera is open");
            const pick = found.length === 1 ? found[0] : await this._cpChoose(rec, "Camera from a 3D shot", found.map((x) => x.label)).then((i) => (i == null ? null : found[i]));
            if (!pick) return null;
            const first = Math.round((pick.scene.render && pick.scene.render.start) || 0);
            const samples = sceneCameraSamples(pick.scene, pick.cam.id, first, first + Math.max(1, fmt.frames || 1) - 1);
            if (pick.cam.aimed) notice("warn", "An aimed camera", "Its look-at target is not read: the keys are of its own turn.");
            return { tracks: cameraKeys(samples, hap, fmt.width, fmt.height), from: pick.label, frames: samples.length };
        }
        const file = await new Promise((done) => openFilePicker(this.container, {
            id: "comp-camera", title: "Camera file", kind: "comp", exts: [".chan"], go: "Use",
            note: "One line a frame: frame, translate x y z, rotate x y z (degrees), and the vertical field of view if known.",
            onPick: async ([f]) => { done(f || null); return { ok: !!f, message: f ? "" : "Pick a file." }; },
        }));
        if (!file) return null;
        const q = new URLSearchParams({ file: file.path, comp: rec.path || "" });
        const res = await api.fetchApi(`/imageviewer/comp_camera?${q}`);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        const keys = data.keys || [];
        const f0 = keys.length ? keys[0].f : 0;
        const samples = keys.map((k) => ({ ...k, f: k.f - f0 }));
        return { tracks: cameraKeys(samples, hap, fmt.width, fmt.height), from: baseOf(file.path), frames: samples.length };
    },

    /** The comp tab's 3D renderer (made on first use; it lives in the tab's element, hidden). */
    _cpEngine(rec) {
        if (!rec.engine) {
            rec.engine = new Comp3DEngine(rec.el, { onChange: () => { if (rec.editor && rec.editor.rerender) rec.editor.rerender(); },
                // How the 3D space finds a model's file, so a SceneFile's models (and a model file on its own) load.
                hooks: { srcUrl: (src) => this.buildImgUrl(src, { noColor: true }),
                    resolveResource: (name, frame) => this._modelResourceUrl ? this._modelResourceUrl(name, frame) : null,
                    plateInfo: (src) => this.plateInfo(src), plateFrameUrl: (src, n) => this.plateFrameUrl(src, n) } });
            // A trace running: the info line says how far it is (the picture is kept, so this costs little).
            rec.engine.onProgress = () => { if (rec.editor && rec.editor.rerender) rec.editor.rerender(); };
        }
        return rec.engine;
    },

    /** The 3D tabs open now: [{key, label, scene}] (a SceneFile's "tab:<label>"). */
    _cpSceneTabs() {
        const out = [];
        for (const key of Object.keys(this._scenes || {})) {
            const scene = this.previzScene ? this.previzScene(key) : null;
            if (scene) out.push({ key, label: (this.tabLabels && this.tabLabels[key]) || scene.name || key, scene });
        }
        return out;
    },

    /**
     * A SceneFile's scene, loaded into the tab's 3D renderer: {scene, key} (the same object while nothing changed,
     * so the comp's cache keeps its pictures), or null. "tab:<name>" is a scene open in a 3D tab, followed live
     * (previzChanged -> compScenesChanged); a path is read through /imageviewer/scene, looked at again every 5 s; a model file (glb, fbx, obj, abc ...) is a scene of
     * that one model (modelScene).
     */
    async _cpLoadScene(rec, n) {
        const file = String((n && n.file) || "").trim();
        if (!file) return null;
        rec.sceneGot = rec.sceneGot || new Map();
        let scene = null, key = "";
        if (/^tab:/i.test(file)) {
            const want = file.slice(4).trim(), low = want.toLowerCase();
            const tabs = this._cpSceneTabs();
            const t = tabs.find((x) => x.key === want) || tabs.find((x) => x.label === want) || tabs.find((x) => String(x.label).toLowerCase() === low);
            if (!t) return null;
            scene = t.scene;
            key = `tab:${t.key}:${this._cpSceneRev || 0}`;
        } else {
            rec.sceneFiles = rec.sceneFiles || new Map();
            const had = rec.sceneFiles.get(file);
            if (had && performance.now() - had.t < 5000) ({ scene, key } = had);
            else if (isModelFile(file)) {
                // A model file on its own (what the 3D space's Import takes): one model item at the origin.
                scene = had ? had.scene : modelScene(file);
                key = had ? had.key : `model:${file}`;
                rec.sceneFiles.set(file, { t: Infinity, scene, key, text: "" });
            } else {
                const res = await api.fetchApi(`/imageviewer/scene?${new URLSearchParams({ path: file })}`);
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.scene) throw new Error(data.error || `HTTP ${res.status}`);
                const text = JSON.stringify(data.scene);
                key = had && had.text === text ? had.key : `file:${file}:${(this._cpSceneRev || 0)}:${performance.now()}`;
                scene = had && had.text === text ? had.scene : data.scene;
                rec.sceneFiles.set(file, { t: performance.now(), scene, key, text });
            }
        }
        const eng = this._cpEngine(rec);
        await eng.prepareScene(n.id, scene, key);
        const got = rec.sceneGot.get(n.id);
        if (got && got.key === key && got.scene === scene) return got;
        const fresh = { scene, key };
        rec.sceneGot.set(n.id, fresh);
        return fresh;
    },

    /** A 3D tab's scene changed: comp tabs reading one ("tab:...") draw again. */
    compScenesChanged() {
        this._cpSceneRev = (this._cpSceneRev || 0) + 1;
        const st = this._cpState ? this._cpState() : null;
        for (const rec of Object.values((st && st.tabs) || {})) {
            if (!rec.editor || !rec.sceneGot) continue;
            const comp = rec.editor.comp && rec.editor.comp();
            const reads = ((comp && comp.nodes) || []).some((x) => x.type === "scenefile3d" && /^tab:/i.test(String(x.file || "")));
            if (reads && rec.editor.rerender) rec.editor.rerender();
        }
    },

    /** One of several things, in a small dialog over the comp: the index picked, or null. */
    _cpChoose(rec, title, labels) {
        const doc = rec.el.ownerDocument;
        const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
        return new Promise((done) => {
            const shade = el("div", "cp-dlg-shade");
            const box = el("div", "cp-dlg cp-choose");
            box.append(el("h3", "", title));
            const sel = el("select", "cp-choose-sel");
            labels.forEach((l, i) => { const o = el("option", "", l); o.value = String(i); sel.append(o); });
            const r = el("div", "cp-field"); r.append(sel); box.append(r);
            const go = el("div", "cp-go");
            const cancel = el("button", "mg-btn", "Cancel");
            const ok = el("button", "mg-btn on", "Use");
            go.append(cancel, ok); box.append(go); shade.append(box);
            const end = (v) => { shade.remove(); done(v); };
            cancel.addEventListener("click", () => end(null));
            ok.addEventListener("click", () => end(Number(sel.value)));
            box.addEventListener("keydown", (e) => {
                e.stopPropagation();
                if (e.key === "Escape") { e.preventDefault(); end(null); } else if (e.key === "Enter") { e.preventDefault(); end(Number(sel.value)); }
            });
            shade.addEventListener("pointerdown", (e) => { e.stopPropagation(); if (e.target === shade) end(null); });
            rec.el.append(shade);
            setTimeout(() => sel.focus(), 0);
        });
    },

    /**
     * A Read's "Open": the operating system's own Open File dialog, shown by the server on the ComfyUI machine
     * (POST comp_open_dialog; only a page on that machine may ask). Anywhere else - another machine's browser, a
     * server without a desktop, an older server - the viewer's own file browser opens instead.
     */
    async _cpOpenFootage(rec, cb, cur) {
        if (this._cpOpening) return;
        this._cpOpening = true;
        let data = null, status = 0;
        try {
            // Where the dialog starts: the folder of the file the Read has (a relative one is beside the comp).
            let start = String(cur || "").replace(/[\\/][^\\/]*$/, "");
            if (!/^([A-Za-z]:[\\/]|[\\/])/.test(start)) start = rec.path ? String(rec.path).replace(/[\\/][^\\/]*$/, "") : "";
            const res = await api.fetchApi("/imageviewer/comp_open_dialog", {
                method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ start }),
            });
            status = res.status;
            data = await res.json().catch(() => null);
        } catch (_) { /* no answer: the viewer's own browser */ } finally { this._cpOpening = false; }
        if (status === 409) { notice("info", "The Open dialog is up already", "Look for it on the ComfyUI machine's screen."); return; }
        if (status !== 200 || !data) { this._cpPickFootage(cb); return; }
        if (data.cancelled || !data.path) return;
        if (data.allowed === false) notice("warn", "The viewer may not read that folder", "Add it under Settings \u203a ComfyUI Image Viewer \u203a Folders, then the Read shows its picture.");
        cb(asSequencePattern(data.path, SEQ_FRAME.test(data.name || data.path)));
    },

    /** Files dropped from the desktop: copied into ComfyUI's input (timeline_upload: media only, never written over). */
    async _cpUploadFootage(files) {
        const out = [];
        let failed = 0;
        for (const f of files) {
            try { const up = await uploadPicture(f); if (up && up.path) out.push(up.path); else failed++; } catch (_) { failed++; }
        }
        if (failed) notice("warn", "Some files were not taken", `${failed} of ${files.length}: only pictures, films and sound can be dropped.`);
        return out;
    },

    _cpPickFootage(cb) {
        openFilePicker(this.container, {
            id: "comp-footage", title: "Footage for the comp", kind: "image", exts: [...MEDIA_EXTS, ".json"], go: "Use",
            note: "A picture, a film, or one frame of a numbered sequence (the whole sequence is used); another *.comp.json is read as a precomp.",
            onPick: async ([file]) => {
                if (!file) return { ok: false, message: "Pick a file." };
                cb(asSequencePattern(file.path, SEQ_FRAME.test(file.name)));
                return { ok: true };
            },
        });
    },

    /**
     * Something dragged out of the History onto a comp: the files it names, as
     * paths (sequences as patterns). An item named the way ComfyUI names its
     * outputs (filename / subfolder / type, no path) is found on the server.
     */
    async compPathsOf(items) {
        const list = (items || []).filter(Boolean).map((it) => ({ ...it }));
        const find = list.filter((it) => !it.path && it.filename);
        if (find.length) {
            try {
                const res = await api.fetchApi("/imageviewer/timeline_locate", {
                    method: "POST", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ items: find.map((it) => ({ filename: it.filename, type: it.type, subfolder: it.subfolder })) }),
                });
                const paths = res.ok ? ((await res.json()).paths || []) : [];
                find.forEach((it, k) => { it.path = paths[k] || ""; });
            } catch (_) { /* not found: left out */ }
        }
        const out = [];
        for (const it of list) {
            let p = it.path || "";
            if (it.isSequence && p) p = asSequencePattern(p, true);
            if (p) out.push(p);
        }
        return out;
    },

    // ── closing ──────────────────────────────────────────────────────────────

    compTabClosing(key) {
        if (!this.isCompTab(key)) return true;
        const rec = this._cpState().tabs[key];
        if (rec && rec.editor && rec.editor.isDirty() && this._cpCloseAsked !== key) {
            this._cpCloseAsked = key;
            notice("warn", "Unsaved changes", `${baseOf(rec.path)} has changes that were not saved. Close the tab again to throw them away.`);
            return false;
        }
        this._cpCloseAsked = null;
        return true;
    },

    compTabClosed(key) {
        const st = this._cpState();
        const rec = st.tabs[key];
        if (!rec) return;
        if (rec.editor) { try { rec.editor.dispose(); } catch (_) { /* already gone */ } }
        if (rec.engine) { try { rec.engine.dispose(); } catch (_) { /* already gone */ } rec.engine = null; }
        if (rec.el) rec.el.remove();
        delete st.tabs[key];
        if (this.activeTab === key) this._cpSeat(null);
    },

    // ── saving, rendering, where a render lands ──────────────────────────────

    async _cpSave(path, comp) {
        const res = await api.fetchApi("/imageviewer/comp", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, comp, context: this._cpWriteContext() }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        addRecentDoc("comp", path);
    },

    /** Save as… (Ctrl+Shift+S, the Save button's menu): a name and a folder; the comp is written there and opens in
     *  its own tab, the tab it came from closing (its changes are in the new file; the old file stays as it was). */
    async compSaveAs(rec = this._cpActive(), comp = rec && rec.editor && rec.editor.comp()) {
        if (!rec || !rec.el || !comp) return null;
        const dirOf = (p) => String(p || "").replace(/[\\/][^\\/]*$/, "");
        // The shared Save as dialog (imageViewer_exportUI.js): the folder browser, New folder, a name.
        return openSaveAsDialog(this.container, {
            title: "Save comp as", id: "compSaveAs", kind: "comp",
            name: rec.path ? nameOf(rec.path) : "comp", suffix: COMP_SUFFIX,
            start: rec.path ? dirOf(rec.path) : "", exts: [".json"],
            note: "The tab goes on with the new file; the file it came from stays as it is.",
            onSave: async ({ folder, name, overwrite }) => {
                const res = await api.fetchApi("/imageviewer/comp_save_as", { method: "POST", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ folder, name, comp, overwrite, context: this._cpWriteContext() }) });
                const data = await res.json().catch(() => ({}));
                if (res.status === 409 && data.exists) return { ok: false, exists: true, path: data.path };
                if (!res.ok) return { ok: false, message: data.error || `HTTP ${res.status}` };
                const oldKey = Object.entries(this._cpState().tabs).find(([, r]) => r === rec)?.[0];
                if (rec.editor) rec.editor.markSaved();
                this._cpShowDoc(data.path, comp);
                if (oldKey && oldKey !== COMP_PREFIX + data.path && this.allTabs[oldKey]) this.closeTab(oldKey);
                notice("success", "Saved", data.path);
                return { ok: true, path: data.path };
            },
        });
    },

    /** The Send to Viewer node's formats and per-format options (file_writer, GET comp_formats), asked once. */
    async _cpFormats() {
        if (this._cpFormatsKept) return this._cpFormatsKept;
        try {
            const r = await api.fetchApi("/imageviewer/comp_formats");
            if (r.ok) return (this._cpFormatsKept = await r.json());
        } catch (e) { /* an older server: the fallback below */ }
        return { stills: ["png", "exr", "tiff", "jpg"], videos: ["mp4", "mov", "webm"], bit_depths: {}, compressions: {},
            codecs: { mov: ["prores", "h264"] }, quality_formats: ["jpg", "webp", "mp4", "mov", "webm"], quality_default: 90,
            compress_level_formats: ["png"], compress_level_default: 6, first_frame_default: 1001, padding_default: 4,
            floats: ["exr", "hdr"], float_depths: ["16 float", "32 float"] };
    },

    /** The export dialog every export of the viewer uses, for the comp's Output - with the formats and options of
     * the Send to Viewer node, which writes them (file_writer). */
    async compRenderDialog(rec = this._cpActive()) {
        if (!rec || !rec.editor || !rec.path) return null;
        const ed = rec.editor;
        const st = this._cpState();
        const last = st.last;
        const lastOpt = last.options || {};
        const frames = ed.comp().format.frames;
        const range = this.playbackRange;
        const F = await this._cpFormats();
        let rangeSel, canvasBox, colourSel, depthSel, compSel, qualityIn, levelIn, codecSel, firstIn, padIn;
        const ocio = await this._cpOcioInfo();
        const LABEL = { png: "PNG", exr: "EXR (linear float)", tiff: "TIFF", jpg: "JPEG", dpx: "DPX", tga: "TGA",
            hdr: "HDR (linear float)", bmp: "BMP", webp: "WebP", mp4: "MP4 film", mov: "MOV film", webm: "WebM film" };
        const fixed = [...F.stills, ...F.videos].map((f) => ({ value: f, label: LABEL[f] || f.toUpperCase() }));
        const lastFmt = { tif: "tiff", jpeg: "jpg" }[last.format] || last.format;
        const isFloat = (fmt) => (F.floats || []).includes(fmt) || (F.float_depths || []).includes(depthSel && depthSel.value);
        return openExportDialog(this.container, {
            title: "Render comp", kind: "comp", name: nameOf(rec.path), go: "Render",
            fixed, values: { format: fixed.some((f) => f.value === lastFmt) ? lastFmt : "png" },
            rows: (make) => {
                const opts = [["all", `All frames (0–${frames - 1})`], ["here", `This frame (${ed.state.frame})`]];
                if (range && range.end > range.start) opts.splice(1, 0, ["range", `In to out (${range.start}–${range.end})`]);
                rangeSel = make.select(opts, last.range || "all");
                const num = (value, lo, hi) => {
                    const n = make.el("input", "rd-in rd-num");
                    Object.assign(n, { type: "number", min: lo, max: hi, step: 1, value });
                    n.style.width = "6em";
                    return n;
                };
                const pair = (label, ctl) => { const w = make.el("span", "rd-inline"); w.append(make.el("span", "rd-sub", label), ctl); return w; };
                // One select per table, narrowed to the format's entries when the format changes - as the node does.
                depthSel = make.select([["auto", "Auto"]], "auto");
                compSel = make.select([["auto", "Auto"]], "auto");
                codecSel = make.select([["auto", "Auto"]], "auto");
                qualityIn = num(lastOpt.quality ?? F.quality_default, 1, 100);
                levelIn = num(lastOpt.compress_level ?? F.compress_level_default, 0, 9);
                firstIn = num(last.first_number ?? F.first_frame_default, 0, 99999999);
                padIn = num(last.padding ?? F.padding_default, 1, 9);
                const wDepth = pair("Bit depth", depthSel), wComp = pair("Compression", compSel), wQual = pair("Quality", qualityIn),
                    wLevel = pair("Compress level", levelIn), wCodec = pair("Codec", codecSel);
                const save = make.row("Save as", wDepth, wComp, wQual, wLevel, wCodec);
                const numbering = make.row("Numbered", pair("First frame", firstIn), pair("Padding", padIn));
                const cols = [["", "sRGB (plain)"]];
                if (ocio && ocio.available) for (const d of ocio.displays) for (const v of d.views) cols.push([`${d.name}\u0001${v}`, `${d.name} · ${v}`]);
                colourSel = make.select(cols, last.colour ?? ed.state.display ?? "");
                colourSel.style.maxWidth = "20em";      // a long display · view name must not push it onto a line of its own
                colourSel.title = "How the picture is encoded for display-referred files and films; a float file (EXR, HDR, float TIFF) stays linear";
                const colour = make.row("Colour", colourSel);
                canvasBox = make.el("input");
                canvasBox.type = "checkbox";
                canvasBox.checked = last.canvas !== false;
                const lab = make.el("label", "rd-inline");
                lab.append(canvasBox, make.el("span", "", " and a loader node on the ComfyUI canvas"));
                const fill = (sel, values, keep) => {
                    sel.replaceChildren();
                    for (const v of ["auto", ...(values || [])]) sel.append(Object.assign(make.el("option"), { value: v, textContent: v === "auto" ? "Auto" : v }));
                    sel.value = (values || []).includes(keep) ? keep : "auto";
                };
                // The format menu is the dialog's first select (made before these rows).
                const fmtSel = () => this.container.querySelector(".export-dlg .rd-box select");
                const sync = (first) => {
                    const fmt = (fmtSel() || {}).value || "";
                    const film = F.videos.includes(fmt);
                    fill(depthSel, F.bit_depths[fmt], first ? lastOpt.bit_depth : depthSel.value);
                    fill(compSel, F.compressions[fmt], first ? lastOpt.compression : compSel.value);
                    fill(codecSel, F.codecs[fmt], first ? (lastOpt.codec || last.codec) : codecSel.value);
                    wDepth.style.display = F.bit_depths[fmt] ? "" : "none";
                    wComp.style.display = F.compressions[fmt] ? "" : "none";
                    wCodec.style.display = F.codecs[fmt] ? "" : "none";
                    wQual.style.display = F.quality_formats.includes(fmt) ? "" : "none";
                    wLevel.style.display = F.compress_level_formats.includes(fmt) ? "" : "none";
                    save.style.display = [wDepth, wComp, wQual, wLevel, wCodec].some((w) => w.style.display === "") ? "" : "none";
                    numbering.style.display = film ? "none" : "";
                    colour.style.display = isFloat(fmt) || cols.length < 2 ? "none" : "";
                };
                depthSel.addEventListener("change", () => sync(false));
                this._viewerWindow().requestAnimationFrame(() => {
                    const sel = fmtSel();
                    if (sel) sel.addEventListener("change", () => sync(false));
                    sync(true);
                });
                return [make.row("Frames", rangeSel), save, numbering, colour, make.row("Lands in", make.el("span", "rd-sub", "The History"), lab)];
            },
            note: "Rendered here in full float, at full size, and saved as the Send to Viewer node saves - its formats, its options.",
            onExport: async (v, ui) => {
                const which = rangeSel.value;
                const [first, lastF] = which === "here" ? [ed.state.frame, ed.state.frame]
                    : which === "range" && range ? [range.start, range.end] : [0, frames - 1];
                const fmt = v.format;
                const options = {};
                if (F.bit_depths[fmt]) options.bit_depth = depthSel.value;
                if (F.compressions[fmt]) options.compression = compSel.value;
                if (F.codecs[fmt]) options.codec = codecSel.value;
                if (F.quality_formats.includes(fmt)) options.quality = +qualityIn.value || F.quality_default;
                if (F.compress_level_formats.includes(fmt)) options.compress_level = +levelIn.value;
                const first_number = Math.max(0, Math.round(+firstIn.value || 0)), padding = Math.max(1, Math.min(9, Math.round(+padIn.value || 4)));
                Object.assign(st.last, { format: fmt, range: which, canvas: canvasBox.checked, colour: colourSel.value,
                    options: Object.assign({}, st.last.options, options), first_number, padding });
                const float = isFloat(fmt);
                const [display, view] = colourSel.value && !float ? colourSel.value.split("\u0001") : ["", ""];
                if (ed.isDirty()) await ed.save();
                if (ed.isDirty()) return { ok: false, message: "The comp could not be saved, so it was not rendered." };
                const got = await this.compRender(rec.path, {
                    format: fmt, name: v.name, context: v.context, first, last: lastF, options, first_number, padding, display, view,
                }, (done, total) => ui.progress(done, total, `Frame ${done} of ${total}`), rec);
                if (!got.ok) return got;
                this.compLand(got.result, { canvas: canvasBox.checked });
                return { ok: true };
            },
        });
    },

    /** Export to Nuke…: the comp as a .nk by the export rule; the nodes Nuke has none for baked to EXR beside it. */
    async compNukeDialog(rec = this._cpActive()) {
        if (!rec || !rec.editor || !rec.path) return null;
        const ed = rec.editor;
        const st = this._cpState();
        let bakeBox;
        return openExportDialog(this.container, {
            title: "Export to Nuke", kind: "comp", name: nameOf(rec.path).replace(/_v\d+$/i, ""), go: "Export",
            fixed: [{ value: "nk", label: "Nuke script (.nk)" }],
            values: { format: "nk" },
            rows: (make) => {
                bakeBox = make.el("input");
                bakeBox.type = "checkbox";
                bakeBox.checked = st.lastNuke?.bake !== false;
                const lab = make.el("label", "rd-inline");
                lab.append(bakeBox, make.el("span", "", " the nodes Nuke lacks, as EXRs"));
                lab.title = "Nodes with no stock Nuke node (Glow, LensFlare, the keyers, Defocus...) are rendered here into EXR sequences beside the script and read back there; off, they are NoOps";
                return [make.row("Bake", lab)];
            },
            note: "Stock Nuke nodes where Nuke has one that does the same; the rest rendered here and read back. A README beside the script lists what differs.",
            onExport: async (v, ui) => {
                st.lastNuke = { bake: bakeBox.checked };
                if (ed.isDirty()) await ed.save();
                if (ed.isDirty()) return { ok: false, message: "The comp could not be saved, so it was not exported." };
                const got = await this.compJob("/imageviewer/comp_export_nuke", { path: rec.path, name: v.name, context: v.context, bake: bakeBox.checked },
                    (done, total) => ui.progress(done, total, total > 1 ? `Baking ${done} of ${total - 1}` : "Writing"));
                if (!got.ok) return got;
                const r = got.result;
                notice("success", "Exported to Nuke", shownWhere(r.relative || baseOf(r.path)) + (r.baked.length ? ` · baked: ${r.baked.join(", ")}` : ""));
                if (r.placeholder && r.placeholder.length) notice("warn", "Not in the script", `${r.placeholder.join(", ")}: written as NoOps`);
                return { ok: true };
            },
        });
    },

    /** Start a job route and wait for it: {ok, result} or {ok: false, message}. */
    async compJob(route, body, progress) {
        const res = await api.fetchApi(route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: true, message: data.error || `HTTP ${res.status}` };
        for (;;) {
            await new Promise((r) => setTimeout(r, 300));
            const r = await api.fetchApi(`${route}?job=${encodeURIComponent(data.job)}`);
            const s = await r.json().catch(() => ({}));
            if (progress) progress(s.done || 0, s.total || 1);
            if (s.state === "done") return { ok: true, result: s.result };
            if (s.state !== "running") return { ok: false, error: true, message: s.error || "The export stopped." };
        }
    },

    /**
     * Track a Tracker's points / a PlanarTracker's surface on the server (/imageviewer/comp_track) over the full-size
     * pictures of its input. ``body`` = {node, from, to, points | quad, comp} (the comp as it is now, saved or not);
     * ``progress(state)`` hears every poll with the keys so far; ``cancelled()`` true stops it. -> the last state.
     */
    async compTrack(rec, body, progress, cancelled) {
        const res = await api.fetchApi("/imageviewer/comp_track", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.assign({ path: rec.path }, body)),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, message: data.error || `HTTP ${res.status}` };
        let asked = false;
        for (;;) {
            await new Promise((r) => setTimeout(r, 250));
            if (!asked && cancelled && cancelled()) {
                asked = true;
                await api.fetchApi("/imageviewer/comp_track", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ job: data.job, cancel: true }) }).catch(() => {});
            }
            const r = await api.fetchApi(`/imageviewer/comp_track?job=${encodeURIComponent(data.job)}`);
            const s = await r.json().catch(() => ({}));
            if (progress) progress(s);
            if (s.state !== "running") return Object.assign({ ok: s.state !== "error", message: s.error }, s);
        }
    },

    /** Render the saved comp on the server and wait for it: {ok, result} or {ok: false, message}. */
    async compRender(path, spec, progress, rec = null) {
        // Render3D through the 3D space: the job asks this page (rec's comp tab) for each frame as it goes.
        const ed = rec && rec.editor;
        const page3d = !!(ed && ed.render3dFrame && C.usesEngine3d(ed.comp()) && await ed.engineReady().catch(() => false));
        const res = await api.fetchApi("/imageviewer/comp_render", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.assign({ path, page3d }, spec)),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: true, message: data.error || `HTTP ${res.status}` };
        let quick = false;
        for (;;) {
            await new Promise((r) => setTimeout(r, quick ? 0 : 300));
            quick = false;
            const r = await api.fetchApi(`/imageviewer/comp_render?job=${encodeURIComponent(data.job)}`);
            const s = await r.json().catch(() => ({}));
            if (progress) progress(s.done || 0, s.total || data.total || 1);
            if (page3d && s.state === "running" && s.need3d && s.need3d.length) { await this._cpServe3d(rec, data.job, s.need3d).catch(() => null); quick = true; continue; }
            if (s.state === "done") return { ok: true, result: s.result };
            if (s.state !== "running") return { ok: false, error: true, message: s.error || "The render stopped." };
        }
    },

    /** A finished render: said with its path, put in the History, and (unless asked not to) on the canvas. */
    async compLand(result, { canvas = true } = {}) {
        if (!result) return;
        notice("success", "Comp rendered", (result.views && result.views.length > 1 ? `${result.views.length} views, ` : "") + shownWhere(result.relative || baseOf(result.path)));
        if (result.notes && result.notes.length) notice("warn", "Some footage was not there", result.notes.slice(0, 3).join("; "));
        // A comp with views rendered one output a view; each lands.
        for (const r of (result.views && result.views.length ? result.views : [result])) {
            const landed = r.kind === "video" ? [r.path] : (r.paths || [r.path]);
            if (this.exportLanded) this.exportLanded(landed);
            if (canvas && this.previzNodeForRender) {
                await this.previzNodeForRender(r.kind === "video"
                    ? { kind: "video", path: r.path }
                    : { kind: "image", isSequence: !!r.isSequence, seqDir: r.seqDir, path: r.path });
            }
        }
    },
};

export { sourceName };

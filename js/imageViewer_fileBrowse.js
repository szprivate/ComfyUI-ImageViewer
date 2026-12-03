// imageViewer_fileBrowse.js
// The folder browser inside every file dialog of the viewer: Open, Add, Save as
// and Export all show the same bar (Go to, up, the path, New folder) and the
// same list, so a dialog looks and works the same wherever it is opened
// (Sebastian 2026-12-03: "the load / file save dialogues are kind of all over the
// place").
//
// It lists through /imageviewer/browse - the file browser's own route, so the
// same folders and the same refusals (path_access: ComfyUI's input / output /
// temp plus the folders added in Settings) - and makes folders through
// /imageviewer/new_folder, which is held to the same folders. Nothing here can
// reach a folder the viewer may not open.
//
// A plain function, not a mixin, importing nothing of the viewer's but the API.
import { api } from "../../scripts/api.js";

const _size = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : n >= 1024 ? Math.round(n / 1024) + " KB" : n + " B");

/** The folder remembered for `id` (localStorage, per browser). */
export function rememberedFolder(id) {
    if (!id) return "";
    try { return localStorage.getItem("imageviewer.pick." + id) || ""; } catch (_) { return ""; }
}

export function rememberFolder(id, dir) {
    if (!id || !dir) return;
    try { localStorage.setItem("imageviewer.pick." + id, dir); } catch (_) { /* a private window: start over next time */ }
}

/** Make a folder `name` inside `parent`. Answers { path } or { error }. */
export async function makeFolder(parent, name) {
    try {
        const res = await api.fetchApi("/imageviewer/new_folder", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ parent, name }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 404 && !data.error) return { error: "This ComfyUI does not know New folder yet: restart it." };
        return res.ok ? data : { error: data.error || `HTTP ${res.status}` };
    } catch (e) { return { error: String((e && e.message) || e) }; }
}

/**
 * The browser, as an element to put into a dialog.
 *
 *   doc          the document it lives in (the popout's when popped out)
 *   o.exts       [".json"]: the files offered; others in a folder are left out. Empty: all.
 *   o.multiple   more than one file may be picked (Ctrl / Shift click)
 *   o.files      "pick" (default): files are picked; "show": shown dimmed, a click
 *                hands its name to o.onFileClick (a Save dialog: "save over that one");
 *                "none": folders only
 *   o.id         remembers the last folder under this name
 *   o.newFolder  true: a New folder button
 *   o.onChange   () => void, after a folder is shown or the picked files change
 *   o.onActivate (file) => void, a double-click on a file (Open it)
 *   o.onFileClick (file) => void, with files "show"
 *   o.onError    (text | "") => void, what to say when a folder cannot be listed
 *
 * Returns { root, open(dir, quiet), start(list), here(), picked(), focus(), jumpTo(places) }.
 */
export function folderBrowser(doc, o = {}) {
    const el = (tag, cls, text) => {
        const n = doc.createElement(tag);
        if (cls) n.className = cls;
        if (text !== undefined) n.textContent = text;
        return n;
    };
    const exts = new Set((o.exts || []).map((e) => String(e).toLowerCase()));
    const filesMode = o.files || "pick";
    const say = (t) => { if (o.onError) o.onError(t || ""); };

    const root = el("div", "fb");
    const jump = el("select", "rd-in pick-jump");
    jump.title = "Where files of this kind are kept, and the folders the viewer may open";
    const up = el("button", "rd-btn pick-up", "↑");
    up.type = "button";
    up.title = "The folder above";
    const path = el("input", "rd-in pick-path");
    path.spellcheck = false;
    path.title = "The folder shown. Type or paste one and press Enter.";
    const mk = el("button", "rd-btn pick-newdir", "New folder");
    mk.type = "button";
    mk.title = "Make a folder here";
    const bar = el("div", "pick-bar");
    bar.append(jump, up, path);
    if (o.newFolder) bar.append(mk);
    const list = el("div", "pick-list");
    list.tabIndex = 0;
    root.append(bar, list);

    let here = { path: "", parent: null, dirs: [], files: [] };
    let picked = new Set();
    let asked = 0;
    let places = [];
    let filled = false;
    let lastRoots = [];
    const changed = () => { if (o.onChange) o.onChange(); };
    const paint = () => {
        for (const row of list.querySelectorAll(".pick-row.file")) row.classList.toggle("sel", picked.has(row.dataset.path));
        changed();
    };
    const fillJump = (roots) => {
        filled = true;
        lastRoots = roots || [];
        const seen = new Set();
        const opts = [Object.assign(el("option"), { value: "", textContent: "Go to…" })];
        for (const one of [...places, ...(roots || [])]) {
            const key = String(one.path).replace(/\\/g, "/").toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            opts.push(Object.assign(el("option"), { value: one.path, textContent: one.label }));
        }
        jump.replaceChildren(...opts);
    };
    const show = (data, selectName) => {
        here = { path: data.path || "", parent: data.parent || null, dirs: data.dirs || [],
                 files: (data.files || []).filter((f) => !exts.size || exts.has(String(f.ext || "").toLowerCase())) };
        picked = new Set();
        path.value = here.path;
        up.disabled = !here.parent;
        path.scrollLeft = path.scrollWidth;          // the end of a long path is the part that tells
        const rows = [];
        for (const d of here.dirs) {
            const row = el("div", "pick-row dir");
            row.dataset.path = d.path;
            row.title = d.path;
            row.append(el("span", "pick-name", "▸ " + d.name));
            row.addEventListener("click", () => open(d.path));
            rows.push(row);
            if (selectName && d.name === selectName) row.classList.add("made");
        }
        if (filesMode !== "none") {
            for (const f of here.files) {
                const row = el("div", "pick-row file" + (filesMode === "show" ? " dim" : ""));
                row.dataset.path = f.path;
                row.title = f.path;
                const when = f.mtime ? new Date(f.mtime * 1000).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) : "";
                row.append(el("span", "pick-name", f.name), el("span", "pick-meta", when), el("span", "pick-meta", _size(f.size || 0)));
                row.addEventListener("click", (e) => {
                    if (filesMode === "show") { if (o.onFileClick) o.onFileClick(f); return; }
                    if (o.multiple && (e.ctrlKey || e.metaKey || e.shiftKey)) {
                        if (picked.has(f.path)) picked.delete(f.path); else picked.add(f.path);
                    } else picked = new Set([f.path]);
                    paint();
                });
                row.addEventListener("dblclick", () => {
                    if (filesMode !== "pick") return;
                    picked = new Set([f.path]); paint();
                    if (o.onActivate) o.onActivate(f);
                });
                rows.push(row);
            }
        }
        if (!rows.length) {
            rows.push(el("div", "pick-empty", filesMode === "pick" && exts.size
                ? `Nothing here that can be picked (${[...exts].join(", ")}).` : "This folder is empty."));
        } else if (data.truncated) {
            rows.push(el("div", "pick-empty", "A long folder: not everything in it is listed."));
        }
        list.replaceChildren(...rows);
        list.scrollTop = 0;
        const made = list.querySelector(".pick-row.made");
        if (made) made.scrollIntoView({ block: "nearest" });
        if (data.roots && !filled) fillJump(data.roots);
        paint();
    };
    /** List a folder. Answers whether it could be shown. */
    const open = async (dir, quiet = false, selectName = "") => {
        const mine = ++asked;
        let data = null, status = 0;
        try {
            const res = await api.fetchApi("/imageviewer/browse?path=" + encodeURIComponent(dir || ""));
            status = res.status;
            data = await res.json();
        } catch (_) { /* said below */ }
        if (mine !== asked) return false;
        if (!data || data.error) {
            if (!quiet) {
                say((data && data.error) || `The folder could not be listed (${status || "no answer"}).`);
                path.value = here.path;
            }
            if (data && data.roots && !filled) fillJump(data.roots);
            return false;
        }
        say("");
        show(data, selectName);
        rememberFolder(o.id, here.path);
        return true;
    };
    // New folder: a row at the top of the list with a name to type - no prompt().
    const newFolder = () => {
        if (!here.path || list.querySelector(".pick-row.newdir")) return;
        const row = el("div", "pick-row newdir");
        const name = el("input", "rd-in pick-newdir-name");
        name.placeholder = "Name of the new folder";
        name.spellcheck = false;
        const ok = el("button", "rd-btn", "Make");
        ok.type = "button";
        const no = el("button", "rd-btn", "✕");
        no.type = "button";
        no.title = "Never mind";
        row.append(name, ok, no);
        list.prepend(row);
        list.scrollTop = 0;
        name.focus();
        const done = async () => {
            const typed = name.value.trim();
            if (!typed) { row.remove(); return; }
            ok.disabled = name.disabled = true;
            const got = await makeFolder(here.path, typed);
            if (got.error) {
                ok.disabled = name.disabled = false;
                say(got.error);
                name.focus();
                return;
            }
            // Opened at once: a new folder is made to save into.
            if (!(await open(got.path))) await open(here.path, false, typed);
        };
        ok.onclick = done;
        no.onclick = () => row.remove();
        name.addEventListener("keydown", (e) => {
            if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); done(); }
            else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); row.remove(); list.focus(); }
        });
    };

    jump.addEventListener("change", () => { const to = jump.value; jump.value = ""; if (to) open(to); });
    up.onclick = () => { if (here.parent) open(here.parent); };
    mk.onclick = newFolder;
    path.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); open(path.value.trim()); }
    });

    return {
        root,
        open,
        /** Show the first of `dirs` that can be listed ("" = the browser's own start). */
        async start(dirs) {
            const tries = [...(dirs || []).filter(Boolean), ""];
            for (const d of tries) if (await open(d, true)) return true;
            say("No folder could be listed.");
            return false;
        },
        /** The shortcuts of the Go to menu, before the allowed folders. */
        jumpTo(list_) { places = list_ || []; if (filled) fillJump(lastRoots); },
        here: () => here,
        picked: () => here.files.filter((f) => picked.has(f.path)),
        focus: () => list.focus(),
        newFolder,
    };
}

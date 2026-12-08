// imageViewer_exportUI.js
// What every export in the viewer shares: one dialog, one way of saying how it
// went, and one reading of which shot the canvas is about.
//
// The viewer's exports grew one feature at a time - a real dialog here, a
// browser prompt() there, no question at all somewhere else, and five ways of
// reporting the result. This is the one each is moved to (see "Import and
// export" in CLAUDE.md): the same rows in the same order, the place the file
// will land shown BEFORE it is written, and the rules for formats and for
// locations asked from the server (export_rules.py) instead of being repeated
// in every feature.
//
// Plain functions rather than a mixin: nothing here needs the viewer, and two
// mixins sharing method names on one prototype would silently overwrite each
// other. What needs no page is in imageViewer_exportData.js and runs under node.
import { api } from "../../scripts/api.js";
import { app } from "../../scripts/app.js";
import { FALLBACK_OPTIONS, cleanName, codecFor, contextFromNodes, videoChoices } from "./imageViewer_exportData.js";
import { folderBrowser, rememberFolder, rememberedFolder } from "./imageViewer_fileBrowse.js";

export { cleanName, contextFromNodes };

// ── which shot the canvas is about ───────────────────────────────────────────

/** The sequence and shot the open graph names, or null when it names none. */
export function canvasContext() {
    try {
        const nodes = ((app.graph && app.graph._nodes) || []).map((n) => ({
            type: n.type || n.comfyClass || "",
            widgets: Object.fromEntries((n.widgets || []).map((w) => [w.name, w.value])),
        }));
        return contextFromNodes(nodes);
    } catch (_) { return null; }
}

/** A path as an export reports it: under ComfyUI's output folder ("output/…"), or in full
 *  when it was saved into a folder picked elsewhere. */
export function shownWhere(relative) {
    const rel = String(relative || "");
    return /^([a-z]:)?\//i.test(rel) ? rel : "output/" + rel;
}

// ── how it went ──────────────────────────────────────────────────────────────

/**
 * Say what an export (or any way in or out) did. One voice for all of them: a
 * toast that goes away by itself - never a blocking alert - with the path as the
 * detail. `severity` is "success", "info", "warn" or "error".
 */
export function notice(severity, summary, detail) {
    const toast = app.extensionManager && app.extensionManager.toast;
    if (toast && toast.add) {
        toast.add({ severity, summary, detail: detail || "", life: severity === "error" ? 8000 : 4500 });
    } else {
        console.log(`[ImageViewer] ${summary}${detail ? " -- " + detail : ""}`);
    }
}

// ── the rules, from the server ───────────────────────────────────────────────

let _options = null;

/** What a format can be (export_rules.options), asked once. */
export async function exportOptions() {
    if (_options) return _options;
    try {
        const res = await api.fetchApi("/imageviewer/export_options");
        if (res.ok) _options = await res.json();
    } catch (_) { /* an older server: the fallback below */ }
    return _options || FALLBACK_OPTIONS;
}

/** Where an export would land - nothing is created. Null when the server cannot say. */
export async function exportTarget(kind, name, ext, context, version, sequence) {
    try {
        const res = await api.fetchApi("/imageviewer/export_target", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind, name, ext, context: context || null, version: version || null,
                                   sequence: !!sequence }),
        });
        return res.ok ? await res.json() : null;
    } catch (_) { return null; }
}

// ── where it is saved: the usual place, or a folder picked ───────────────────

/** The folder picked for exports of `group` (an export dialog's kind, or "previz" for
 *  the 3D space's renders), or "" when they go to the usual place (export_rules). */
export function chosenFolder(group) {
    try {
        if (localStorage.getItem("imageviewer.saveIn." + group) !== "folder") return "";
    } catch (_) { return ""; }
    return rememberedFolder("export." + group);
}

/** The context an export of `group` sends: the canvas's shot, and the folder picked if any
 *  (export_rules.target reads `folder`). */
export function exportContext(group, base = canvasContext()) {
    const folder = chosenFolder(group);
    return folder ? { ...(base || {}), folder } : base;
}

/**
 * A "Save in" row for a form that is not the export dialog (the render settings, the
 * playblast): the usual place, or a folder picked with the shared folder picker. What
 * is chosen is kept per `group` and read back by exportContext(group).
 */
export function saveInRow(host, { group, kind, label = "Save in" } = {}) {
    const doc = host.ownerDocument;
    const el = (tag, cls, text) => {
        const n = doc.createElement(tag);
        if (cls) n.className = cls;
        if (text !== undefined) n.textContent = text;
        return n;
    };
    const r = el("div", "rd-row export-savein-row");
    const sel = el("select", "rd-in export-savein");
    for (const [v, t] of [["rule", "The usual place (next version)"], ["folder", "A folder I pick\u2026"]]) {
        sel.append(Object.assign(el("option"), { value: v, textContent: t }));
    }
    const shown = el("span", "rd-hint export-savein-path");
    const change = el("button", "rd-btn export-savein-change", "Change\u2026");
    change.type = "button";
    const sync = () => {
        const f = chosenFolder(group);
        sel.value = f ? "folder" : "rule";
        shown.textContent = f || "";
        shown.title = f ? "Saved here as the next version: nothing is written over" : "";
        change.style.display = f ? "" : "none";
    };
    const pick = () => openFilePicker(host, {
        id: "export." + group, title: "Save in", kind: kind || "", folder: true, go: "This folder",
        start: rememberedFolder("export." + group),
        onPick: async ([f]) => {
            try { localStorage.setItem("imageviewer.saveIn." + group, "folder"); } catch (_) { /* this time only */ }
            rememberFolder("export." + group, f.path);
            sync();
            return { ok: true };
        },
    });
    sel.addEventListener("change", () => {
        if (sel.value === "rule") {
            try { localStorage.setItem("imageviewer.saveIn." + group, "rule"); } catch (_) { /* this time only */ }
            sync();
        } else { sync(); pick(); }
    });
    change.onclick = pick;
    r.append(el("span", "rd-label", label), sel, change, shown);
    sync();
    return r;
}

// ── the dialog ───────────────────────────────────────────────────────────────

/**
 * Open the export dialog over `host` (the panel's container).
 *
 *   spec.title      "Export film", "Export annotation", …
 *   spec.kind       what it is, for the location rule: video, image, annotation, scene, stage, edit
 *   spec.name       the name it starts with
 *   spec.formats    video containers offered (["mp4", "mov"]), or
 *   spec.fixed      [{ value, label }] for an export that is not a video (png, usda, json)
 *   spec.values     what was chosen last time: { format, codec, quality }
 *   spec.rows       (make) => [elements] - the feature's own rows, built with the dialog's helpers
 *   spec.note       a line under the rows (what this export leaves out, say)
 *   spec.go         the button's word; "Export" unless it takes long enough to be "Render"
 *   spec.plain      true: no Name and Format rows (a dialog that runs something rather than writing a file)
 *   spec.background true: it may be closed while it runs (the work goes on, on the server)
 *   spec.run        true: while it runs, a run card (a live dot, the status line, the time, a thin bar and a
 *                   Log button) in place of the bare bar - the agent panel's look (Sebastian 2026-12-07).
 *                   `ui.status({ text, share, seconds, logId })`: share null = not known (the bar sweeps);
 *                   logId = an install-log id the Log button opens (`spec.onLog(logId)`).
 *   spec.onExport   async (values, ui) => ({ ok, message, error }) - `ui.progress(done, total, text)`
 *
 * Returns { close }. Closing is refused while an export runs.
 */
export async function openExportDialog(host, spec) {
    const doc = host.ownerDocument;
    const win = doc.defaultView || window;
    const el = (tag, cls, text) => {
        const n = doc.createElement(tag);
        if (cls) n.className = cls;
        if (text !== undefined) n.textContent = text;
        return n;
    };
    const select = (pairs, value) => {
        const s = el("select", "rd-in");
        for (const [v, label] of pairs) s.append(Object.assign(el("option"), { value: String(v), textContent: label }));
        if (pairs.some(([v]) => String(v) === String(value))) s.value = String(value);
        return s;
    };
    const row = (label, ...kids) => {
        const r = el("div", "rd-row");
        r.append(el("span", "rd-label", label), ...kids);
        return r;
    };
    const make = { el, select, row };

    host.querySelectorAll(":scope > .rd-shade.export-dlg").forEach((n) => n.remove());
    const options = spec.fixed ? null : await exportOptions();
    const choices = spec.fixed ? [] : videoChoices(options, spec.formats);
    const last = spec.values || {};
    const context = spec.context === undefined ? canvasContext() : spec.context;

    const shade = el("div", "rd-shade export-dlg");
    const box = el("div", "rd-box");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", spec.title || "Export");
    const head = el("div", "rd-head");
    const x = el("button", "rd-x", "✕");
    x.title = "Close (Esc)";
    head.append(el("span", "rd-title", spec.title || "Export"), x);

    const name = el("input", "rd-in rd-text export-name");
    name.value = spec.name || "";
    name.spellcheck = false;
    const format = spec.fixed
        ? select(spec.fixed.map((f) => [f.value, f.label]), last.format || spec.fixed[0].value)
        : select(choices.map((c) => [c.format, c.label]), last.format || (choices[0] && choices[0].format));
    const codec = el("select", "rd-in");
    const codecWrap = el("span", "rd-inline");
    codecWrap.append(el("span", "rd-sub", "Codec"), codec);
    const quality = select(((options && options.qualities) || []).map((q) => [q, q[0].toUpperCase() + q.slice(1)]),
                           last.quality || "high");
    const qualityWrap = el("span", "rd-inline");
    qualityWrap.append(el("span", "rd-sub", "Quality"), quality);
    const where = el("div", "rd-hint export-where");
    const message = el("div", "rd-message");
    const progress = el("div", "rd-progress");
    const bar = el("div", "rd-bar");
    progress.append(bar);
    // The run card (spec.run): dot, status line, time and Log above the same bar.
    let run = null;
    if (spec.run) {
        run = { card: el("div", "rd-run"), dot: el("span", "rd-run-dot"), text: el("span", "rd-run-text", "Starting\u2026"),
                time: el("span", "rd-run-time"), log: el("button", "rd-run-log", "Log"), logId: null };
        run.log.type = "button";
        run.log.title = "Show everything it prints (it goes to ComfyUI's log too)";
        run.log.style.display = "none";
        run.log.onclick = () => { if (run.logId && spec.onLog) spec.onLog(run.logId); };
        const top = el("div", "rd-run-top");
        top.append(run.dot, run.text, run.time, run.log);
        progress.classList.add("rd-run-track");
        run.card.append(top, progress);
    }
    const status = ({ text, share, seconds, logId } = {}) => {
        if (!run) {
            if (share != null) bar.style.width = `${Math.round(100 * share)}%`;
            if (text) message.textContent = text;
            return;
        }
        if (text) { run.text.textContent = text; run.text.title = text; }
        if (seconds != null) run.time.textContent = runTime(seconds);
        const known = share != null && isFinite(share);
        run.card.classList.toggle("sweep", !known);
        if (known) bar.style.width = `${Math.round(100 * Math.max(0, Math.min(1, share)))}%`;
        if (logId && spec.onLog) { run.logId = logId; run.log.style.display = ""; }
    };
    const cancel = el("button", "rd-btn", "Cancel");
    const go = el("button", "rd-btn rd-go", spec.go || "Export");
    const foot = el("div", "rd-row export-foot");
    foot.append(cancel, go);

    // Where it is saved: the same folder browser as Save as, at the top of the dialog
    // (Sebastian 2026-12-04: "export dialogues should use the same general save
    // dialogue"). What it shows is where the file goes; "The usual place" (export_rules:
    // the shot's folder, else the viewer's, the next version) is ticked until another
    // folder is opened in it. Inside what the viewer may open, as every dialog's browser.
    const canPick = !spec.plain && spec.where !== false && spec.folderChoice !== false;
    const group = spec.kind || "export";
    const saveInKey = "imageviewer.saveIn." + group;
    let usual = true;
    try { if (canPick && localStorage.getItem(saveInKey) === "folder") usual = false; } catch (_) { /* rule */ }
    const usualBox = el("input", "export-usual");
    usualBox.type = "checkbox";
    usualBox.checked = usual;
    const usualRow = el("label", "rd-check export-usual-row");
    usualRow.title = "Ticked: where exports of this kind go by the rules - the shot's folder when the canvas names one, "
        + "else the viewer's own folder - as the next version. Open another folder above to save there instead.";
    usualRow.append(usualBox, doc.createTextNode(" The usual place (the shot's folder, else the viewer's), as the next version"));
    const fbMessage = el("div", "rd-message export-fbsay");
    let fb = null;
    let driving = 0;                     // the dialog itself is moving the browser: not a choice of folder
    let ruleFolders = [];
    const drive = async (fn) => { driving++; try { return await fn(); } finally { driving--; } };
    if (canPick) {
        fb = folderBrowser(doc, {
            exts: [], id: "exportBrowse." + group, newFolder: true, files: "show",
            onChange: () => {
                if (!driving && usualBox.checked) { usualBox.checked = false; syncUsual(); }
                syncWhere();
            },
            onFileClick: (f) => { name.value = cleanName(f.name.replace(/(_v\d{3,})?\.[^.]+$/i, ""), name.value); syncWhere(); },
            onError: (t) => { fbMessage.textContent = t; fbMessage.classList.toggle("error", !!t); },
        });
        box.classList.add("pick-box", "export-saveas");
    }
    const fbStart = async () => {
        const places = spec.kind ? await exportPlaces(spec.kind, context) : [];
        fb.jumpTo(places);
        // The rule's own folder (not made yet before the first export: then its parent).
        const t = spec.kind ? await exportTarget(spec.kind, cleanName(name.value, cleanName(spec.name)) || "export",
                                                 format.value || "png", context) : null;
        if (t && t.folder) {
            const f = String(t.folder);
            ruleFolders = [f, f.replace(/[\\/][^\\/]+[\\/]?$/, "")];
        }
        const mine = usualBox.checked ? [] : [rememberedFolder("export." + group)];
        await drive(() => fb.start([...mine, ...ruleFolders, ...places.map((pl) => pl.path)]));
    };
    const syncUsual = () => {
        box.classList.toggle("export-usual-on", usualBox.checked);
        syncWhere();
    };
    usualBox.addEventListener("change", async () => {
        if (usualBox.checked && fb && ruleFolders.length) {
            await drive(async () => { for (const f of ruleFolders) if (await fb.open(f, true)) return; });
        }
        syncUsual();
    });

    box.append(head);
    if (canPick) box.append(fb.root, usualRow, fbMessage);
    if (!spec.plain) box.append(row("Name", name), row("Format", format, codecWrap, spec.fixed ? "" : qualityWrap));
    for (const extra of (spec.rows ? spec.rows(make) : [])) box.append(extra);
    if (spec.where !== false) box.append(row("Goes to", where));
    if (spec.note) box.append(el("div", "rd-hint export-note", spec.note));
    box.append(run ? run.card : progress, message, foot);
    if (run) box.classList.add("rd-has-run");
    shade.append(box);
    host.append(shade);

    let busy = false;
    let asked = 0;
    let picked = "";
    const picked_folder = () => (canPick && !usualBox.checked && fb && fb.here().path) || "";
    const read = () => {
        const choice = choices.find((c) => c.format === format.value);
        return {
            name: cleanName(name.value, cleanName(spec.name)),
            format: format.value,
            ext: format.value,
            codec: spec.fixed ? "" : codecFor(choice, codec.value),
            quality: spec.fixed ? "" : quality.value,
            context: picked_folder() ? { ...(context || {}), folder: picked_folder() } : context,
        };
    };
    // The codec menu follows the format; a format with one codec has nothing to choose.
    const syncCodec = () => {
        const choice = choices.find((c) => c.format === format.value);
        // Only a codec the user PICKED is carried to another format (or the one
        // they exported with last time). Carrying whatever the menu held made a
        // MOV start as H.264, simply because MP4 has nothing else.
        const keep = picked || last.codec;
        codec.replaceChildren(...((choice && choice.codecs) || []).map((c) =>
            Object.assign(el("option"), { value: c.codec, textContent: c.label })));
        codec.value = codecFor(choice, keep);
        codecWrap.style.display = choice && choice.codecs.length > 1 ? "" : "none";
    };
    // Where it will land, asked from the server so the dialog cannot disagree with the rule.
    const syncWhere = () => {
        if (spec.where === false) return;
        const mine = ++asked;
        win.setTimeout(async () => {
            if (mine !== asked) return;
            const v = read();
            if (canPick && !usualBox.checked && !picked_folder()) {
                where.textContent = "Pick a folder above";
                where.title = "";
                return;
            }
            const t = await exportTarget(spec.kind, v.name, v.ext, v.context);
            if (mine !== asked || !shade.isConnected) return;
            if (t && t.layout === "folder") {
                where.textContent = t.path || t.relative;
                where.title = "In the folder picked above, as the next version: nothing there is written over.";
                return;
            }
            where.textContent = t ? shownWhere(t.relative) : "ComfyUI's output folder";
            where.title = t && t.layout === "shot"
                ? `In the shot's folder (${context && context.source ? context.source + " node" : "the canvas"} names it). Version ${t.version}: the next one free.`
                : "No sequence and shot on the canvas, so it goes to the viewer's own folder. An AYON context or Set Path node on the canvas puts it with the shot.";
        }, 180);
    };
    const close = () => { if (!busy || spec.background) shade.remove(); };

    codec.addEventListener("change", () => { picked = codec.value; });
    format.addEventListener("change", () => { syncCodec(); syncWhere(); });
    name.addEventListener("input", syncWhere);
    // Nothing typed here is a hotkey - neither the viewer's nor ComfyUI's.
    box.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Escape") { e.preventDefault(); close(); }
        else if (e.key === "Enter" && e.target === name) { e.preventDefault(); go.click(); }
    });
    shade.addEventListener("pointerdown", (e) => { if (e.target === shade) close(); });
    x.onclick = cancel.onclick = close;
    go.onclick = async () => {
        if (busy) return;
        if (canPick && !usualBox.checked && !picked_folder()) {
            message.textContent = "Pick a folder to save in, or tick the usual place.";
            message.classList.add("error");
            return;
        }
        // The choice is kept for the next export of this kind (and exportContext).
        if (canPick) {
            try { localStorage.setItem(saveInKey, usualBox.checked ? "rule" : "folder"); } catch (_) { /* this time only */ }
            if (!usualBox.checked) rememberFolder("export." + group, picked_folder());
        }
        busy = true;
        const fields = [...box.querySelectorAll("input, select, button")].filter((n) => !n.classList.contains("rd-run-log"));
        fields.forEach((n) => { n.disabled = true; });
        box.classList.add("rendering");
        message.classList.remove("error");
        message.textContent = "";
        if (run) {
            run.card.classList.remove("failed");
            run.card.classList.add("live", "sweep");
            run.text.textContent = "Starting\u2026";
            run.time.textContent = "";
            bar.style.width = "0";
        }
        let result = null;
        try {
            result = await spec.onExport(read(), {
                progress: (done, total, text) => {
                    if (run) { status({ text, share: done / Math.max(1, total) }); return; }
                    bar.style.width = `${Math.round(100 * done / Math.max(1, total))}%`;
                    if (text) message.textContent = text;
                },
                status,
            });
        } catch (e) {
            result = { ok: false, error: true, message: String((e && e.message) || e) };
        }
        busy = false;
        box.classList.remove("rendering");
        fields.forEach((n) => { n.disabled = false; });
        if (result && result.ok) { shade.remove(); return; }
        if (run) {
            // The card stays with what it last said (and its Log), marked failed, above the message.
            run.card.classList.remove("live", "sweep");
            run.card.classList.add("failed");
        }
        message.textContent = (result && result.message) || "Nothing was exported.";
        message.classList.toggle("error", !!(result && result.error !== false));
        syncWhere();
    };

    syncCodec();
    if (canPick) { syncUsual(); fbStart(); }
    syncWhere();
    // The name takes the focus, unless a field of the dialog already has it
    // (typed into in the frame before: that would move the typing elsewhere).
    win.requestAnimationFrame(() => {
        const active = box.getRootNode().activeElement;
        if (active && active !== box && box.contains(active)) return;
        if (spec.plain) {                // no Name row: the first field of the feature's own rows
            const first = box.querySelector("textarea, input:not([type=checkbox]):not([type=hidden])");
            if (first) first.focus();
            return;
        }
        name.focus(); name.select();
    });
    return { close };
}

/** Seconds as the run card shows them: 8s, 1:05, 1:02:03. */
export function runTime(seconds) {
    const t = Math.max(0, Math.round(Number(seconds) || 0));
    if (t < 60) return `${t}s`;
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

// ── picking a file that is already there ─────────────────────────────────────

/** The folders a kind of file is looked for in (export_rules.places), best first. */
export async function exportPlaces(kind, context) {
    try {
        const res = await api.fetchApi("/imageviewer/export_places", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind, context: context || null }),
        });
        return res.ok ? ((await res.json()).places || []) : [];
    } catch (_) { return []; }
}

// Files a picker may take from this computer: they are copied into ComfyUI's
// input folder (/imageviewer/timeline_upload, pictures / films / sound only),
// then picked from there like any other.
const UPLOADABLE = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".exr", ".avif",
    ".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi", ".wav", ".mp3", ".flac", ".ogg", ".m4a", ".aac"]);

/** Copy files chosen with the browser's own file dialog into ComfyUI's input folder. */
async function _upload(files, onProgress) {
    const out = [];
    let i = 0;
    for (const f of files) {
        i++;
        if (onProgress) onProgress(`Copying ${f.name} (${i} of ${files.length})\u2026`);
        const form = new FormData();
        form.append("file", f, f.name);
        const res = await api.fetchApi("/imageviewer/timeline_upload", { method: "POST", body: form });
        if (!res.ok) throw new Error(`${f.name}: ${(await res.text().catch(() => "")) || "HTTP " + res.status}`);
        const got = await res.json();
        const ext = (String(got.name || f.name).match(/\.[^.]+$/) || [""])[0].toLowerCase();
        out.push({ name: got.name || f.name, path: got.path, ext, kind: "" });
    }
    return out;
}

/** The dialog's frame: shade, box, head with its title and ✕. */
function _frame(host, cls, title) {
    const doc = host.ownerDocument;
    const el = (tag, c, text) => {
        const n = doc.createElement(tag);
        if (c) n.className = c;
        if (text !== undefined) n.textContent = text;
        return n;
    };
    host.querySelectorAll(":scope > .rd-shade." + cls).forEach((n) => n.remove());
    const shade = el("div", "rd-shade file-dlg " + cls);
    const box = el("div", "rd-box pick-box");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", title);
    const head = el("div", "rd-head");
    const x = el("button", "rd-x", "\u2715");
    x.title = "Close (Esc)";
    head.append(el("span", "rd-title", title), x);
    box.append(head);
    shade.append(box);
    return { doc, win: doc.defaultView || window, el, shade, box, x };
}

/**
 * Open the file picker over `host`: the shared folder browser (imageViewer_fileBrowse.js,
 * the file browser's route, so the same folders and the same refusals) as a question
 * with an answer. It replaces every place a path used to be typed into a browser prompt().
 *
 *   spec.id        what is being picked, to remember the folder by ("scene", "stage", "clip")
 *   spec.title     "Open scene", "Add clips", …
 *   spec.kind      for the shortcuts: where files of this kind are kept (export_rules.places)
 *   spec.exts      [".json"] - the files offered; everything else in a folder is left out
 *   spec.multiple  more than one may be picked
 *   spec.folder    true: the folder shown is what is picked
 *   spec.upload    true / false: offer "From this computer…" (the browser's own file
 *                  dialog; copied into ComfyUI's input). Default: when every ext is a
 *                  picture, film or sound.
 *   spec.go        the button's word: "Open" or "Add"
 *   spec.note      a line under the list (what picking does)
 *   spec.onPick    async (files) => ({ ok, message }) - files are the listing's { name, path, kind, ext }
 *
 * Returns { close }.
 */
export async function openFilePicker(host, spec) {
    const { doc, win, el, shade, box, x } = _frame(host, "pick-dlg", spec.title || "Pick a file");
    const context = spec.context === undefined ? canvasContext() : spec.context;
    const exts = (spec.exts || []).map((e) => String(e).toLowerCase());
    const message = el("div", "rd-message");
    const sayError = (t) => { message.textContent = t; message.classList.toggle("error", !!t); };
    let busy = false;
    const close = () => { if (!busy || spec.background) shade.remove(); };
    const go = el("button", "rd-btn rd-go", spec.go || (spec.folder ? "This folder" : "Open"));
    const fb = folderBrowser(doc, {
        exts, multiple: spec.multiple, id: spec.id, newFolder: !!spec.folder,
        files: spec.folder ? "show" : "pick",
        onChange: () => { go.disabled = busy || (spec.folder ? !fb.here().path : fb.picked().length === 0); },
        onActivate: () => pick(),
        onError: sayError,
    });
    const chosen = () => (spec.folder ? [{ path: fb.here().path }] : fb.picked());
    const finish = async (files) => {
        if (busy || !files.length) return;
        busy = true;
        go.disabled = cancel.disabled = local.disabled = true;
        sayError("");
        let result = null;
        try { result = await spec.onPick(files); }
        catch (e) { result = { ok: false, message: String((e && e.message) || e) }; }
        busy = false;
        cancel.disabled = local.disabled = false;
        if (result && result.ok) { shade.remove(); return; }
        sayError((result && result.message) || "Nothing was picked.");
        go.disabled = false;
    };
    const pick = () => finish(chosen());

    // From this computer: the browser's own file dialog (Safari and Chrome alike).
    const uploadable = !spec.folder && (spec.upload !== undefined ? !!spec.upload
        : exts.length > 0 && exts.every((e) => UPLOADABLE.has(e)));
    const local = el("button", "rd-btn pick-local", "From this computer\u2026");
    local.type = "button";
    local.title = "Pick files on this computer with its own file dialog; they are copied into ComfyUI's input folder";
    const input = el("input");
    input.type = "file";
    input.multiple = !!spec.multiple;
    if (exts.length) input.accept = exts.join(",");
    input.style.display = "none";
    local.onclick = () => input.click();
    input.addEventListener("change", async () => {
        const files = [...(input.files || [])];
        input.value = "";
        if (!files.length) return;
        busy = true;
        local.disabled = go.disabled = true;
        let got = null;
        try { got = await _upload(files, (t) => { message.classList.remove("error"); message.textContent = t; }); }
        catch (e) { busy = false; local.disabled = false; sayError("Not copied: " + String((e && e.message) || e)); return; }
        busy = false;
        await finish(got);
    });

    const cancel = el("button", "rd-btn", "Cancel");
    const foot = el("div", "rd-row export-foot");
    if (uploadable) foot.append(local, input, el("span", "rd-fill"));
    foot.append(cancel, go);
    box.append(fb.root);
    if (spec.note) box.append(el("div", "rd-hint pick-note", spec.note));
    box.append(message, foot);
    host.append(shade);

    // Nothing typed here is a hotkey - neither the viewer's nor ComfyUI's.
    box.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Escape") { e.preventDefault(); close(); }
        else if (e.key === "Enter" && !e.defaultPrevented && e.target.tagName !== "BUTTON") { e.preventDefault(); pick(); }
    });
    shade.addEventListener("pointerdown", (e) => { if (e.target === shade) close(); });
    x.onclick = cancel.onclick = close;
    go.onclick = pick;
    go.disabled = true;

    // Where it opens: where it was asked to, the folder used last time, else where this kind is kept.
    const places = spec.kind ? await exportPlaces(spec.kind, context) : [];
    fb.jumpTo(places);
    await fb.start([spec.start || "", rememberedFolder(spec.id), ...places.map((pl) => pl.path)]);
    win.requestAnimationFrame(() => fb.focus());
    return { close };
}

/**
 * Save as: the shared folder browser, a name, and Save - the folder is chosen
 * there, inside what the viewer may open, and a new folder can be made. Used by
 * every working document that is saved under a name of the user's (a comp, a
 * picture in layers, a cut).
 *
 *   spec.title     "Save comp as"
 *   spec.id        remembers the folder by this name
 *   spec.kind      for the Go to shortcuts (export_rules.places)
 *   spec.name      the name it starts with; spec.suffix shown after it (".comp.json")
 *   spec.start     the folder it opens in (the file's own, say)
 *   spec.exts      the files of its kind, shown dimmed (a click takes the name)
 *   spec.rows      (make) => [elements]: rows of its own (a format)
 *   spec.note      a line under the rows
 *   spec.go        the button's word ("Save")
 *   spec.onSave    async ({ folder, name, overwrite }) => ({ ok, exists, path, message })
 *                  `exists`: the file is there - the dialog asks whether to overwrite.
 *
 * Returns a promise of the saved path, or null when closed.
 */
export async function openSaveAsDialog(host, spec) {
    const { doc, win, el, shade, box, x } = _frame(host, "saveas-dlg", spec.title || "Save as");
    const context = spec.context === undefined ? canvasContext() : spec.context;
    const select = (pairs, value) => {
        const s = el("select", "rd-in");
        for (const [v, label] of pairs) s.append(Object.assign(el("option"), { value: String(v), textContent: label }));
        if (pairs.some(([v]) => String(v) === String(value))) s.value = String(value);
        return s;
    };
    const row = (label, ...kids) => {
        const r = el("div", "rd-row");
        r.append(el("span", "rd-label", label), ...kids);
        return r;
    };
    const message = el("div", "rd-message");
    const sayError = (t) => { message.textContent = t; message.classList.toggle("error", !!t); };
    const name = el("input", "rd-in rd-text saveas-name");
    name.value = spec.name || "";
    name.spellcheck = false;
    const strip = (n) => (spec.suffix && n.toLowerCase().endsWith(spec.suffix.toLowerCase()) ? n.slice(0, -spec.suffix.length)
        : n.replace(/\.[^.]+$/, ""));
    const fb = folderBrowser(doc, {
        exts: spec.exts || [], id: spec.id, newFolder: true, files: "show",
        onChange: () => { go.disabled = busy || !fb.here().path; over.style.display = "none"; },
        onFileClick: (f) => { name.value = strip(f.name); name.focus(); },
        onError: sayError,
    });
    const nameRow = row("Name", name);
    if (spec.suffix) nameRow.append(el("span", "rd-sub saveas-suffix", spec.suffix));
    const cancel = el("button", "rd-btn", "Cancel");
    const over = el("button", "rd-btn saveas-over", "Overwrite");
    over.style.display = "none";
    const go = el("button", "rd-btn rd-go saveas-go", spec.go || "Save");
    const foot = el("div", "rd-row export-foot");
    foot.append(cancel, over, go);
    box.append(fb.root, nameRow);
    for (const extra of (spec.rows ? spec.rows({ el, select, row }) : [])) box.append(extra);
    if (spec.note) box.append(el("div", "rd-hint export-note", spec.note));
    box.append(message, foot);
    host.append(shade);

    let busy = false;
    let done = null;
    const finished = new Promise((r) => { done = r; });
    const close = () => { if (busy) return; shade.remove(); done(null); };
    const send = async (overwrite) => {
        const folder = fb.here().path;
        if (busy || !folder) return;
        busy = true;
        go.disabled = over.disabled = cancel.disabled = true;
        over.style.display = "none";
        message.classList.remove("error");
        message.textContent = "Saving\u2026";
        let result = null;
        try { result = await spec.onSave({ folder, name: name.value.trim(), overwrite }); }
        catch (e) { result = { ok: false, message: String((e && e.message) || e) }; }
        busy = false;
        go.disabled = over.disabled = cancel.disabled = false;
        if (result && result.ok) { shade.remove(); done(result.path || folder); return; }
        if (result && result.exists) {
            message.classList.remove("error");
            message.textContent = `${String(result.path || "").split(/[\\/]/).pop() || "That file"} is there already. Overwrite it?`;
            over.style.display = "";
            return;
        }
        sayError("Not saved: " + String((result && result.message) || "no answer").replace(/^not saved:\s*/i, ""));
    };
    name.addEventListener("input", () => { over.style.display = "none"; });
    box.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Escape") { e.preventDefault(); close(); }
        else if (e.key === "Enter" && !e.defaultPrevented && e.target === name) { e.preventDefault(); send(false); }
    });
    shade.addEventListener("pointerdown", (e) => { e.stopPropagation(); if (e.target === shade) close(); });
    x.onclick = cancel.onclick = close;
    go.onclick = () => send(false);
    over.onclick = () => send(true);

    const places = spec.kind ? await exportPlaces(spec.kind, context) : [];
    fb.jumpTo(places);
    await fb.start([spec.start || "", rememberedFolder(spec.id), ...places.map((pl) => pl.path)]);
    win.requestAnimationFrame(() => { name.focus(); name.select(); });
    return finished;
}

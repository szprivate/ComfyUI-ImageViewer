// imageViewer_destutter.js
// Destutter a film of the History: right-click a film › 🎞 Destutter…. The server (src/destutter_film.py,
// POST /imageviewer/destutter) finds the frames whose motion stalls - repeated, or barely moving before a jump -
// and, on Rebuild, makes them again between the good frames around them; the mended film (same frame count,
// rate and sound) goes into the History in the source's group. "Find" only lists the frames; a click on one
// shows it.
import { api } from "../../scripts/api.js";
import { notice } from "./imageViewer_exportUI.js";
import { snapshotGroup, setSnapshotGroup } from "./imageViewer_historyData.js";
import * as V from "./imageViewer_clipVfxData.js";

export const DestutterMixin = {

    /** "🎞 Destutter…" on the thumbnail menu of a film. */
    destutterMenuRow(doc, menu, snap, before) {
        const fr = snap && snap[0];
        if (!V.isClip(fr) || !V.clipRef(fr)) return;
        const row = doc.createElement("div");
        row.className = "thumb-ctx-item destutter-item";
        row.textContent = "🎞 Destutter…";
        row.title = "Find frames that stall or repeat and rebuild only those, keeping the frame count and sound";
        row.onclick = (e) => { e.stopPropagation(); menu.remove(); this.destutterDialog(snap); };
        if (before && before.parentNode === menu) menu.insertBefore(row, before); else menu.appendChild(row);
    },

    destutterDialog(snap) {
        const host = this.container;
        if (!host) return null;
        const fr = snap[0];
        const doc = host.ownerDocument;
        const el = (tag, cls, text) => {
            const n = doc.createElement(tag);
            if (cls) n.className = cls;
            if (text !== undefined) n.textContent = text;
            return n;
        };
        host.querySelectorAll(":scope > .rd-shade.destutter-dlg").forEach((n) => n.remove());
        const shade = el("div", "rd-shade destutter-dlg");
        const box = el("div", "rd-box");
        box.setAttribute("role", "dialog");
        const x = el("button", "rd-x", "✕");
        const head = el("div", "rd-head");
        head.append(el("span", "rd-title", `Destutter: ${V.clipStem(fr)}`), x);
        box.append(head);
        const row = (label, ...kids) => {
            const r = el("div", "rd-row");
            r.append(el("span", "rd-label", label), ...kids);
            box.append(r);
            return r;
        };
        const sens = el("input", "rd-in destutter-sens");
        sens.type = "range"; sens.min = "0"; sens.max = "1"; sens.step = "0.05"; sens.value = "0.5";
        const sensOut = el("span", "rd-sub", "0.50");
        sens.oninput = () => { sensOut.textContent = Number(sens.value).toFixed(2); };
        row("Sensitivity", sens, sensOut);
        const maxRun = el("input", "rd-in rd-num destutter-maxrun");
        maxRun.type = "number"; maxRun.min = "1"; maxRun.max = "64"; maxRun.value = "8";
        row("Longest run", maxRun, el("span", "rd-sub", "frames; longer stalls are only listed"));
        const method = el("select", "rd-in destutter-method");
        for (const [v, t] of [["auto", "Auto (RIFE or FILM if installed, else optical flow)"], ["flow", "Optical flow"],
                              ["rife", "RIFE"], ["film", "FILM"], ["blend", "Cross-fade"]]) {
            const o = el("option", "", t); o.value = v; method.append(o);
        }
        row("Rebuild with", method);
        box.append(el("div", "rd-hint", "Frames are counted from 0. Only the stalled frames change; the frame count, "
                                       + "the frame rate and the sound stay. The mended film goes into the History beside this one."));
        const list = el("div", "rd-message destutter-list");
        const message = el("div", "rd-message");
        const cancel = el("button", "rd-btn", "Close");
        const find = el("button", "rd-btn destutter-find", "Find");
        const go = el("button", "rd-btn rd-go destutter-go", "Rebuild");
        const foot = el("div", "rd-foot");
        foot.append(cancel, find, go);
        box.append(list, message, foot);
        shade.append(box);
        host.append(shade);
        const close = () => shade.remove();
        x.onclick = cancel.onclick = close;
        shade.addEventListener("pointerdown", (e) => { if (e.target === shade) close(); });
        shade.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } });
        const say = (text, cls = "") => { message.textContent = text; message.className = "rd-message" + (cls ? " " + cls : ""); };
        const showList = (rep) => {
            list.textContent = "";
            if (!rep || !rep.flagged || !rep.flagged.length) return;
            list.append(el("span", "rd-sub", "Frames: "));
            for (const r of rep.runs || []) {
                const span = r.start === r.end ? `${r.start}` : `${r.start}-${r.end}`;
                const b = el("button", "rd-btn destutter-run" + (r.rebuild ? "" : " warn"), span);
                b.title = r.rebuild ? `Rebuilt between frames ${r.before} and ${r.after}` : `Left as it is: ${r.why}`;
                b.onclick = () => { if (this.setFrame) this.setFrame(r.start); };
                list.append(b);
            }
        };
        const run = async (mode) => {
            find.disabled = go.disabled = true;
            box.classList.add("rendering");
            say(mode === "find" ? "Measuring the motion of every frame…" : "Finding and rebuilding the stalled frames…");
            try {
                const res = await this.destutterRun(snap, { mode, sensitivity: Number(sens.value),
                                                            max_run: Number(maxRun.value), method: method.value });
                showList(res.report);
                say(res.text || "", res.report && res.report.flagged && res.report.flagged.length ? "" : "ok");
                if (res.path) notice("success", "Destutter done", String(res.path));
            } catch (e) {
                say(String(e.message || e), "error");
            } finally {
                find.disabled = go.disabled = false;
                box.classList.remove("rendering");
            }
        };
        find.onclick = () => run("find");
        go.onclick = () => run("rebuild");
        go.focus();
        return shade;
    },

    /** POST the film to the server; a mended film lands in the History in the source's group. -> the answer. */
    async destutterRun(snap, opts = {}) {
        const fr = snap[0];
        const res = await api.fetchApi("/imageviewer/destutter", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ source: V.clipRef(fr), ...opts }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        if (data.path && this._browserFramesFor) {
            const frames = (await this._browserFramesFor([data.path])).filter(Boolean);
            if (frames.length) {
                setSnapshotGroup(frames, V.resultGroup(snapshotGroup(snap), fr));
                if (frames[0] && typeof frames[0] === "object") {
                    frames[0].label = V.resultLabel(fr, "Destutter");
                    frames[0].vfx = { label: "Destutter", from: V.clipRef(fr) };
                }
                this.showInViewerTab([frames], { show: false, dedupe: false });
            }
        }
        return data;
    },
};

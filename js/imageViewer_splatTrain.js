// imageViewer_splatTrain.js
// "Train Gaussian splat…" (the 3D space's World menu; the Dataset tab's button on a picture set): a Gaussian
// splat trained on this machine from the pictures of a Dataset. The pictures are set up in the Dataset tab
// (New picture set…, Add pictures…, drops); here the set is picked and the training followed.
//
// Through ComfyUI (POST /imageviewer/splat_train, atlas_render.py) to the agentY host, which runs the same core
// function as the agent's train_splat: the pictures' cameras are found first (structure from motion, on the CPU),
// then the splat is trained on the GPU (free, 10-40 minutes). One training at a time; closing the dialog does not
// stop it, Stop does. When it is done the splat (.ply) and its preview join the History, and the colour-only copy
// goes into the 3D scene it was started from when that scene is up (else "Open in 3D" on the History thumbnail).
import { api } from "../../scripts/api.js";
import { notice } from "./imageViewer_exportUI.js";
import { floatDialog } from "./imageViewer_atlasDrops.js";
import { LORA_API } from "./imageViewer_loraPanel.js";

import { SPLAT_MIN_PICTURES, SPLAT_QUALITIES, SPLAT_SIZES, SPLAT_PLACES, pictureSetOptions, buildSplatRequest, splatProgress }
    from "./imageViewer_splatTrainData.js";

export { SPLAT_MIN_PICTURES, pictureSetOptions, buildSplatRequest, splatProgress };

const postTrain = async (body) => {
    const res = await api.fetchApi("/imageviewer/splat_train", { method: "POST", headers: { "Content-Type": "application/json" },
                                                                 body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || out.ok === false) throw new Error(out.error || `the viewer server answered ${res.status}`);
    return out;
};
const getTrain = async (id) => {
    const res = await api.fetchApi(`/imageviewer/splat_train?id=${encodeURIComponent(id)}`);
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `the viewer server answered ${res.status}`);
    return out;
};

const POLL_MS = 4000;

export const SplatTrainMixin = {

    /** The dialog; `dataset` preselects one (the Dataset tab's button). Re-opened while training: shows it. */
    async splatTrainDialog(dataset = "") {
        if (this._splatTrainDlg && this._splatTrainDlg.isConnected) {
            if (!dataset) { this._splatTrainDlg.remove(); return; }
            this._splatTrainDlg.remove();
        }
        // From the Dataset tab: into a 3D scene first (the splat goes there when it is done).
        if (!(this.isPrevizTab && this.isPrevizTab())) {
            if (this.previzNewTab) this.previzNewTab(dataset ? `${dataset} splat` : "");
        }
        const host = this.container;
        if (!host) return;
        const doc = host.ownerDocument;
        const el = (tag, cls, text) => {
            const n = doc.createElement(tag);
            if (cls) n.className = cls;
            if (text !== undefined) n.textContent = text;
            return n;
        };
        const shade = el("div", "rd-shade atlas-dlg splat-train");
        const box = el("div", "rd-box");
        box.setAttribute("role", "dialog");
        box.setAttribute("aria-label", "Train Gaussian splat");
        const head = el("div", "rd-head");
        const x = el("button", "rd-x", "✕");
        x.title = "Close (Esc). A training carries on.";
        head.append(el("span", "rd-title", "Train Gaussian splat from pictures"), x);
        const row = (label, ...kids) => {
            const r = el("div", "rd-row");
            r.append(el("span", "rd-label", label), ...kids);
            return r;
        };
        const sel = (cls, list) => {
            const s = el("select", `rd-in ${cls}`);
            for (const [v, label] of list) s.append(Object.assign(el("option"), { value: String(v), textContent: label }));
            return s;
        };
        const setPick = el("select", "rd-in splat-dataset");
        const manage = el("button", "rd-btn splat-manage", "Dataset tab…");
        manage.title = "Make a picture set, add pictures or films, remove bad ones";
        const quality = sel("splat-quality", SPLAT_QUALITIES);
        quality.value = "full";
        const size = sel("splat-size", SPLAT_SIZES);
        size.value = "3000000";
        const shiny = el("input");
        shiny.type = "checkbox";
        shiny.checked = true;
        const shinyWrap = el("label", "rd-inline");
        shinyWrap.append(shiny, el("span", "rd-sub", "View-dependent colour (shiny surfaces look right; 4x bigger file)"));
        const nameIn = el("input", "rd-in splat-name");
        const where = sel("splat-where", SPLAT_PLACES);
        where.value = this._splatWhere || "local";
        const hint = el("div", "rd-hint");
        const hintText = () => {
            hint.textContent = "The pictures' cameras are found first (a few minutes on this computer's CPU), then the "
                + (where.value === "farm"
                    ? "pictures go to a free, ready machine of the Farm space, the splat is trained on its GPU and comes "
                      + "back here. Rent the machine first; it bills its hourly price while it trains. "
                    : "splat is trained on this computer's GPU (ComfyUI's models are unloaded first). ")
                + "40-200 overlapping pictures taken all round work best; frames of a slow walk-round film too. "
                + "Closing this dialog does not stop the training.";
        };
        hintText();
        where.onchange = () => { this._splatWhere = where.value; hintText(); };
        const message = el("div", "rd-message");
        const progress = el("div", "rd-progress");
        const bar = el("div", "rd-bar");
        progress.append(bar);
        const close = el("button", "rd-btn", "Close");
        const stop = el("button", "rd-btn splat-stop", "Stop");
        const go = el("button", "rd-btn rd-go splat-go", "Train splat");
        const foot = el("div", "rd-row export-foot");
        foot.append(close, stop, go);
        const pickRow = el("span", "rd-inline");
        pickRow.append(setPick, manage);
        box.append(head, row("Pictures", pickRow), row("Quality", quality), row("Size", size), row("", shinyWrap),
                   row("Name", nameIn), row("Train on", where), hint, progress, message, foot);
        shade.append(box);
        floatDialog(shade, box, head);
        host.append(shade);
        this._splatTrainDlg = shade;

        const win = this._viewerWindow ? this._viewerWindow() : window;
        const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); shut(); } };
        const shut = () => {
            if (!shade.isConnected) return;
            shade.remove();
            win.removeEventListener("keydown", onKey, true);
        };
        win.addEventListener("keydown", onKey, true);
        x.onclick = shut;
        close.onclick = shut;

        let rows = [];
        const fields = [setPick, manage, quality, size, shiny, nameIn, where];
        const paint = () => {
            const run = this._splatRun;
            const busy = !!(run && run.state === "running");
            for (const f of fields) f.disabled = busy;
            stop.style.display = busy ? "" : "none";
            box.classList.toggle("rendering", busy);
            const r = rows.find((o) => o.value === setPick.value);
            go.disabled = busy || !r || r.count < SPLAT_MIN_PICTURES;
            if (run) {
                const p = splatProgress(run);
                bar.style.width = `${Math.round(p.fraction * 100)}%`;
                message.textContent = p.text;
                message.classList.toggle("error", run.state === "error");
            } else if (r && r.count < SPLAT_MIN_PICTURES) {
                message.textContent = buildSplatRequest({ dataset: r.value, count: r.count }).error;
                message.classList.add("error");
            } else {
                message.textContent = "";
                message.classList.remove("error");
            }
        };
        this._splatTrainPaint = () => { if (shade.isConnected) paint(); };
        const loadSets = async (want) => {
            let list = [];
            try { list = (await LORA_API.datasets()).datasets || []; } catch (e) {
                message.textContent = `Cannot list the Datasets: ${e.message || e}`;
                message.classList.add("error");
            }
            rows = pictureSetOptions(list);
            const keep = want || setPick.value;
            setPick.replaceChildren(...(rows.length ? rows : [{ value: "", label: "No Datasets yet: make a picture set in the Dataset tab" }])
                .map((o) => Object.assign(el("option"), { value: o.value, textContent: o.label })));
            const first = rows.find((o) => o.value === keep) || rows.find((o) => o.scene) || rows[0];
            setPick.value = first ? first.value : "";
            if (!nameIn.value || nameIn.dataset.auto === "1") { nameIn.value = setPick.value; nameIn.dataset.auto = "1"; }
            paint();
        };
        nameIn.oninput = () => { nameIn.dataset.auto = "0"; };
        setPick.onchange = () => { if (nameIn.dataset.auto === "1") nameIn.value = setPick.value; paint(); };
        manage.onclick = () => { if (this.loraOpen) this.loraOpen(setPick.value || ""); else if (this.loraBarOpen) this.loraBarOpen(); };
        await loadSets(dataset || (this._splatRun && this._splatRun.dataset) || "");
        if (this._splatRun && this._splatRun.state === "running") nameIn.value = this._splatRun.name || nameIn.value;

        stop.onclick = async () => {
            const run = this._splatRun;
            if (!run || !run.id) return;
            stop.disabled = true;
            try { Object.assign(run, await postTrain({ action: "stop", id: run.id })); } catch (e) { notice("error", "Stop", e.message || String(e)); }
            stop.disabled = false;
            paint();
        };
        go.onclick = async () => {
            const r = rows.find((o) => o.value === setPick.value);
            const body = buildSplatRequest({ dataset: setPick.value, name: nameIn.value, quality: quality.value,
                                             maxSplats: size.value, shiny: shiny.checked, count: r ? r.count : null,
                                             where: where.value });
            if (body.error) { message.textContent = body.error; message.classList.add("error"); return; }
            this._splatTrain(body);
            paint();
        };
    },

    /** Start one training and follow it (whether the dialog is open or not). */
    async _splatTrain(body) {
        if (this._splatRun && this._splatRun.state === "running") return;
        const tab = this.activeTab;
        this._splatRun = { state: "running", stage: "starting", phase: "Starting", dataset: body.dataset, name: body.name,
                           where: body.where || "local" };
        const repaint = () => { if (this._splatTrainPaint) this._splatTrainPaint(); };
        try {
            const started = await postTrain(body);
            Object.assign(this._splatRun, started);
            repaint();
            for (;;) {
                await new Promise((ok) => setTimeout(ok, this._splatPollMs || POLL_MS));
                if (this._splatRun.state === "stopped") return;
                const s = await getTrain(started.id);
                Object.assign(this._splatRun, s);
                repaint();
                if (s.state !== "running") break;
            }
        } catch (e) {
            Object.assign(this._splatRun, { state: "error", message: e.message || String(e) });
            repaint();
        }
        const run = this._splatRun;
        if (run.state === "error") { notice("error", "Gaussian splat training failed", run.message || ""); return; }
        if (run.state !== "done") return;
        const paths = [run.splat, run.preview].filter(Boolean);
        if (paths.length) {
            try {
                await api.fetchApi("/imageviewer/push", {
                    method: "POST", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ paths, group: "Gaussian splats", label: `Splat: ${run.name}`, focus: false }),
                });
            } catch (_) { /* the files are there either way */ }
        }
        let placed = false;
        if (run.splat_lite && this.activeTab === tab && this.isPrevizTab && this.isPrevizTab() && this.previzAddModels) {
            try { placed = (await this.previzAddModels([{ path: run.splat_lite, name: `Splat: ${run.name}`, kind: "model" }])) > 0; }
            catch (_) { placed = false; }
        }
        notice("success", "Gaussian splat ready", (placed ? "It is in the 3D scene. " : "It is in the History: "
            + "right-click it > Open in 3D. ") + (run.splat || ""));
        repaint();
    },
};

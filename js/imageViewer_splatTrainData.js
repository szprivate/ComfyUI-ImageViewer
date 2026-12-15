// imageViewer_splatTrainData.js
// The pure parts of "Train Gaussian splat…" (imageViewer_splatTrain.js): the Dataset rows, the request, and
// what a poll answer means for the progress bar. No viewer, no ComfyUI: tested in tests/test_splat_train.mjs.

/** A splat needs this many pictures at the least (agentY-core splat_images.MIN_PICTURES). */
export const SPLAT_MIN_PICTURES = 8;

export const SPLAT_QUALITIES = [
    ["quick", "Quick look (7,000 steps, a few minutes)"],
    ["full", "Full (30,000 steps, 10-40 minutes)"],
];
export const SPLAT_SIZES = [[1000000, "Up to 1 million splats (an object)"], [3000000, "Up to 3 million splats (a room)"],
                            [6000000, "Up to 6 million splats (a big place; heavy files)"]];

/** Where Brush trains: this computer's GPU, or a ready machine of the Farm space. */
export const SPLAT_PLACES = [["local", "This computer"], ["farm", "Farm (a rented GPU, ready in the Farm space)"]];

/** Datasets as dialog rows: picture sets first, then the others that hold pictures; counts in the label. */
export function pictureSetOptions(datasets) {
    const rows = (datasets || []).filter((d) => d && d.name);
    const score = (d) => (d.kind === "scene" ? 0 : 1);
    return rows.slice().sort((a, b) => score(a) - score(b) || (b.updated || 0) - (a.updated || 0)).map((d) => ({
        value: d.name,
        label: `${d.name} — ${d.included ?? 0} picture${d.included === 1 ? "" : "s"}${d.kind === "scene" ? "" : ` (${d.kind || "LoRA"} dataset)`}`,
        count: Number(d.included) || 0,
        scene: d.kind === "scene",
    }));
}

/** The POST body for /imageviewer/splat_train, or { error }. */
export function buildSplatRequest({ dataset, name, quality = "full", maxSplats = 3000000, shiny = true, count = null,
                                    where = "local" }) {
    const ds = String(dataset || "").trim();
    if (!ds) return { error: "Pick the Dataset with the pictures (make one in the Dataset tab: New picture set…)." };
    if (count !== null && count < SPLAT_MIN_PICTURES) {
        return { error: `${ds} has ${count} picture${count === 1 ? "" : "s"}; a splat needs at least ${SPLAT_MIN_PICTURES}, better 40-200.` };
    }
    const n = String(name || ds).trim().replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || ds;
    const body = { dataset: ds, name: n, quality: quality === "quick" ? "quick" : "full",
                   max_splats: Number(maxSplats) || 3000000, sh_degree: shiny ? 3 : 0 };
    if (where === "farm") body.where = "farm";
    return body;
}

/** What a poll answer means for the bar (0..1) and the line under it. Cameras first (0-15 %), then the steps. */
export function splatProgress(s) {
    const st = s || {};
    const clock = (sec) => { const t = Math.max(0, Math.round(sec || 0)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
    const el = st.elapsed ? ` (${clock(st.elapsed)})` : "";
    if (st.state === "done") return { fraction: 1, text: `Done: ${Number(st.splats || 0).toLocaleString("en")} splats${el}.` };
    if (st.state === "error") return { fraction: 0, text: st.message || "The training failed." };
    if (st.state === "stopped") return { fraction: 0, text: "Stopped." };
    if (st.stage === "training") {
        const steps = Number(st.steps) || 0, step = Number(st.step) || 0;
        const f = steps ? Math.min(1, step / steps) : 0;
        const eta = st.eta_s ? `, about ${clock(st.eta_s)} left` : "";
        const on = st.where === "farm" ? " on the Farm" : "";
        return { fraction: 0.15 + 0.85 * f, text: `Training the splat${on}: step ${step.toLocaleString("en")} of ${steps.toLocaleString("en")}${eta}${el}.` };
    }
    if (st.stage === "uploading") return { fraction: 0.12, text: `${st.phase || "Sending the pictures to the Farm"}…${el}` };
    return { fraction: 0.05, text: `${st.phase && st.phase !== "Starting" ? st.phase : "Finding the cameras of the pictures"}…${el}` };
}


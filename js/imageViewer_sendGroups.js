// imageViewer_sendGroups.js
// Send to Image Viewer's parameters in groups (Sebastian 2026-12-11: "sort the parameters into groups
// for better usability"), and where it saves when the workflow names a shot.
//
// The node's widgets are SHOWN in group order (on the canvas and in the Parameters panel, where each
// group is a heading that folds), but a workflow keeps holding their values in the order the server
// defines them: saved workflows, agentY's templates and anything converting a workflow by position
// keep working. `toDisplayValues` / `toDefinitionValues` turn one order into the other.
//
// Plain functions, so they run under node (tests/test_send_groups.mjs).

export const SEND_GROUPS = [
    { key: "viewer", title: "In the viewer", names: ["group", "label", "tab_name"] },
    { key: "save", title: "Save", names: ["save_to_output", "file_format", "save_in_context", "path_key",
                                         "version", "suffix", "filename_prefix"] },
    { key: "format", title: "Format", names: ["fps", "codec", "bit_depth", "compression", "quality",
                                             "compress_level", "alpha"] },
    { key: "sequence", title: "Image sequence", names: ["is_sequence", "first_frame_number", "padding"] },
    { key: "destutter", title: "Destutter", names: ["destutter", "destutter_sensitivity"] },
];

const RANK = new Map();
SEND_GROUPS.forEach((g, gi) => g.names.forEach((n, i) => RANK.set(n, gi * 100 + i)));

/** The group key of a widget name, or "" for one no group lists. */
export function groupOf(name) {
    const g = SEND_GROUPS.find((x) => x.names.includes(name));
    return g ? g.key : "";
}

/** The names in group order. A name no group lists keeps its place after the grouped ones, in the
 *  order given (a widget added later on the server shows up, at the end). */
export function displayOrder(names) {
    const list = Array.isArray(names) ? names.slice() : [];
    const known = list.filter((n) => RANK.has(n)).sort((a, b) => RANK.get(a) - RANK.get(b));
    return known.concat(list.filter((n) => !RANK.has(n)));
}

/**
 * Values held in `fromNames` order, put into `toNames` order (by name). A value whose name is not
 * in `toNames` is dropped; a name with no value (an older workflow holds fewer) is left a hole.
 * Anything but an array (a frontend that keeps values by name) comes back as it is.
 */
export function reorderValues(values, fromNames, toNames) {
    if (!Array.isArray(values)) return values;
    const byName = new Map();
    fromNames.forEach((n, i) => { if (i < values.length) byName.set(n, values[i]); });
    const out = new Array(toNames.length);
    let last = -1;
    toNames.forEach((n, i) => { if (byName.has(n)) { out[i] = byName.get(n); last = i; } });
    // Extra values past the names (a frontend's own trailing entries) stay at the end.
    const extra = values.slice(fromNames.length);
    return extra.length ? out.concat(extra) : out.slice(0, Math.max(last + 1, 0));
}

export const toDisplayValues = (values, defNames, shownNames) => reorderValues(values, defNames, shownNames);
export const toDefinitionValues = (values, shownNames, defNames) => reorderValues(values, shownNames, defNames);

/** Rows grouped for the Parameters panel: [{key, title, names}] in group order, each holding only the
 *  given names (visible widgets), empty groups left out; ungrouped names last under key "". */
export function groupRows(names) {
    const shown = new Set(names || []);
    const out = [];
    for (const g of SEND_GROUPS) {
        const here = g.names.filter((n) => shown.has(n));
        if (here.length) out.push({ key: g.key, title: g.title, names: here });
    }
    const rest = (names || []).filter((n) => !RANK.has(n));
    if (rest.length) out.push({ key: "", title: "More", names: rest });
    return out;
}

// ── Saving into a shot ───────────────────────────────────────────────────────
// The same arithmetic as src/save_context.py (and the studio's Get Path nodes), for showing the path
// on the page before the run. The server decides; this only says what it will do.

export const PATH_KEYS = ["pathRoot", "pathImages", "pathVideo", "pathMatte"];

/** {sequence, shot} of a context made by imageViewer_stateContext.js, or null. */
export function shotOf(ctx) {
    if (!ctx || !ctx.parts) return null;
    const base = ctx.parts.base ? { base: ctx.parts.base } : {};
    if (ctx.parts.folder) {
        const segs = String(ctx.parts.folder).replace(/\\/g, "/").split("/").filter(Boolean);
        if (!segs.length) return null;
        return { ...base, sequence: segs.length > 1 ? segs[segs.length - 2] : "", shot: segs[segs.length - 1] };
    }
    const shot = String(ctx.parts.shot || "").trim();
    return shot ? { ...base, sequence: String(ctx.parts.sequence || "").trim(), shot } : null;
}

/** The filename prefix the node will save under for this shot, or "" without one. */
export function contextPrefix(shot, { key = "auto", version = 1, suffix = "", film = false, sequence = false } = {}) {
    if (!shot || !shot.shot) return "";
    const k = PATH_KEYS.includes(key) ? key : (film ? "pathVideo" : "pathImages");
    let n = parseInt(version, 10);
    if (!Number.isFinite(n)) n = 1;
    n = Math.max(1, Math.min(999, n));
    const v = `v${String(n).padStart(3, "0")}`;
    const root = [shot.base, shot.sequence, shot.shot].filter(Boolean).join("/") + "/";
    const pre = `${shot.shot.toLowerCase()}_${v}_`;
    const paths = { pathRoot: root, pathImages: `${root}images/${v}/${pre}`,
                    pathVideo: `${root}videos/${v}/${pre}`, pathMatte: `${root}mattes/${v}/${pre}` };
    let out = paths[k] + String(suffix || "");
    if (out.endsWith("/")) out += `${shot.shot.toLowerCase()}_${v}`;
    out = out.replace(/^\/+/, "");
    if (sequence) out = out.replace(/_+$/, "") || out;
    return out;
}

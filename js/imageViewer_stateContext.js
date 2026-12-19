// History, tabs and layout follow the active AYON shot or manual workflow settings.
// Keep the original agenty: keys and read old AgentYContext nodes as a fallback.

import { ayonFolderPath } from "./imageViewer_exportData.js";

export const AGENTY_CONTEXT_TYPE = "AgentYContext";
const MUTED = 2, BYPASSED = 4;              // LiteGraph's node modes

const str = (v) => (typeof v === "string" ? v.trim() : "");
const nameOf = (v) => (typeof v === "string" ? v.trim() : (v && typeof v === "object" ? str(v.name) : ""));

function ayonInstance(ctx) {
    const inst = Array.isArray(ctx && ctx.instances)
        ? ctx.instances.filter((i) => i && (i.folderPath || i.folder_path)) : [];
    return inst.find((i) => i.active) || inst[0] || null;
}

/** {project, folder, task} from a parsed AYON context, or null without a folder path. */
export function ayonContextParts(ctx) {
    if (!ctx || typeof ctx !== "object") return null;
    const folder = str(ayonFolderPath(ctx)).replace(/\\/g, "/");
    if (!folder) return null;
    const inst = ayonInstance(ctx) || {};
    const c = (ctx.context && typeof ctx.context === "object") ? ctx.context : {};
    const first = (...vals) => { for (const v of vals) { const s = nameOf(v); if (s) return s; } return ""; };
    return {
        project: first(inst.projectName, inst.project_name, inst.project, c.projectName, c.project_name,
                       c.project, ctx.projectName, ctx.project_name, ctx.project),
        folder,
        task: first(inst.task, inst.taskName, inst.task_name, c.task, c.taskName, c.task_name, ctx.task),
    };
}

/** A context as the viewer keeps it: `key` (names the file), `label` (for people), `source`. */
function made(source, parts, key, label) {
    return { key, label, source, parts };
}

/**
 * The context the nodes name, or null. `nodes` is `[{type, mode, widgets: {name: value}}]`
 * (canvasStateNodes below makes it from the graph).
 */
export function stateContextFromNodes(nodes) {
    const live = (nodes || []).filter((n) => n && n.mode !== MUTED && n.mode !== BYPASSED);
    for (const n of live) {
        if (!String(n.type || "").toLowerCase().includes("ayon")) continue;
        for (const value of Object.values(n.widgets || {})) {
            if (typeof value !== "string" || value.indexOf("{") < 0) continue;
            let parsed = null;
            try { parsed = JSON.parse(value); } catch (_) { continue; }
            const p = ayonContextParts(parsed);
            if (!p) continue;
            const segs = p.folder.split("/").filter(Boolean);
            const label = [p.project, segs.slice(-2).join(" / "), p.task].filter(Boolean).join(" · ");
            return made("AYON Context", p, `ayon:${p.project}|${p.folder}|${p.task}`, label);
        }
    }
    for (const n of live) {
        if (String(n.type || "") !== AGENTY_CONTEXT_TYPE) continue;
        const sequence = str((n.widgets || {}).sequence), shot = str((n.widgets || {}).shot);
        if (!sequence && !shot) continue;
        const label = [sequence, shot].filter(Boolean).join(" / ");
        return made("agentY context", { sequence, shot }, `agenty:${sequence}|${shot}`, label);
    }
    return null;
}

/** The graph's nodes in the shape stateContextFromNodes reads. */
export function canvasStateNodes(graph) {
    return ((graph && graph._nodes) || []).map((n) => ({
        type: n.type || n.comfyClass || "",
        mode: n.mode,
        widgets: Object.fromEntries((n.widgets || []).map((w) => [w.name, w.value])),
    }));
}

/** The query that names a context on /imageviewer/viewer_state ("" for the shared state). */
export function contextQuery(ctx) {
    return ctx && ctx.key ? `?context=${encodeURIComponent(ctx.key)}` : "";
}

/** The localStorage key of a context's copy: the shared key, plus the context. */
export function contextStorageKey(base, ctx) {
    return ctx && ctx.key ? `${base}:ctx:${ctx.key}` : base;
}

/** Whether the History of a saved state (an object) holds anything. */
export function stateHasContent(state) {
    if (!state || typeof state !== "object") return false;
    const h = state.history && typeof state.history === "object" ? state.history : {};
    const any = Object.values(h).some((stack) => Array.isArray(stack) && stack.length > 0);
    return any || Object.keys(state.allTabs || {}).length > 0;
}

// Keep manual settings on the workflow, including while AYON overrides the shot.
export function viewerContext(graph) {
    const manual = graph?.extra?.imageViewerContext || {};
    const base = str(manual.base);
    const ctx = stateContextFromNodes(canvasStateNodes(graph));
    if (ctx && (ctx.parts.folder || !graph?.extra?.imageViewerContext)) return { ...ctx, parts: { ...ctx.parts, base } };
    const sequence = str(manual.sequence), shot = str(manual.shot);
    if (!shot) return null;
    return made("Viewer", { sequence, shot, base }, `agenty:${sequence}|${shot}`,
                [sequence, shot].filter(Boolean).join(" / "));
}

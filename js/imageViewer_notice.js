import { app } from "../../scripts/app.js";

let popout = null;

export function setNoticeWindow(win) {
    popout = win;
}

export function notice(severity, summary, detail = "", life = severity === "error" ? 8000 : 4500) {
    const win = popout;
    if (!win || win.closed) {
        const toast = app.extensionManager?.toast;
        if (toast?.add) toast.add({ severity, summary, detail, life });
        else console.log(`[ImageViewer] ${summary}${detail ? " -- " + detail : ""}`);
        return;
    }

    const doc = win.document;
    let stack = doc.getElementById("viewer-notices");
    if (!stack) {
        stack = doc.createElement("div");
        stack.id = "viewer-notices";
        stack.style.cssText = "position:fixed;top:12px;right:12px;z-index:2147483647;pointer-events:none;display:grid;gap:8px;width:min(360px,90vw)";
        doc.body.append(stack);
    }
    const item = doc.createElement("div");
    item.setAttribute("role", severity === "error" ? "alert" : "status");
    item.style.cssText = "background:#252529;color:#fafafa;padding:12px;border-radius:5px;box-shadow:0 3px 14px #0006;font:14px/1.4 system-ui;overflow-wrap:anywhere;white-space:pre-wrap";
    const color = { success: "#68ce91", warn: "#ffc664", error: "#ff7878" }[severity] || "#80bfff";
    item.style.borderLeft = "4px solid " + color;
    const title = doc.createElement("strong");
    title.textContent = summary;
    item.append(title);
    if (detail) item.append(doc.createElement("br"), String(detail));
    stack.prepend(item);
    if (stack.childElementCount > 5) stack.lastElementChild.remove();
    win.setTimeout(() => item.remove(), life);
}

// ComfyUI broadcasts queue status, but step counts go to the submitting client.
export function bindRenderProgress(api, bar) {
    function show({ value, max } = {}) {
        const measured = Number.isFinite(value) && Number.isFinite(max) && max > 0;
        bar.hidden = false;
        if (measured) {
            const fraction = Math.max(0, Math.min(1, value / max));
            bar.style.setProperty("--render-fill", fraction);
            bar.setAttribute("aria-valuenow", Math.round(fraction * 100));
        } else {
            bar.removeAttribute("aria-valuenow");
        }
    }
    const hide = () => { bar.hidden = true; };
    api.addEventListener("status", ({ detail }) => {
        const remaining = detail?.exec_info?.queue_remaining;
        if (!detail || remaining === 0) hide();
        else if (remaining > 0 && bar.hidden) show();
    });
    api.addEventListener("execution_start", () => show());
    api.addEventListener("executing", ({ detail }) => {
        // Frontend versions emit either the node ID or the full message.
        const node = detail && typeof detail === "object" ? detail.node : detail;
        if (node == null) hide();
        else show();
    });
    api.addEventListener("progress", ({ detail }) => show(detail));
    for (const event of ["execution_success", "execution_error", "execution_interrupted", "reconnecting"]) {
        api.addEventListener(event, hide);
    }
}

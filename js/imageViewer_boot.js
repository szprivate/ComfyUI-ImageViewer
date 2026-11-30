/**
 * The viewer brought up again when its scripts did not all load (Sebastian 2026-11-30: "only in Safari: it
 * always takes a couple of reloads of the browser before the Image Viewer button shows").
 *
 * ComfyUI imports every script of a node pack at once, a few hundred of this one. When one of those loads
 * fails, Safari keeps it as failed until the page is reloaded - importing it again, or a script that imports
 * it, fails at once (Chrome tries again). imageViewer.js then never runs and the button never comes.
 *
 * This file imports nothing of the viewer's, so it still runs. Once ComfyUI has set up every extension it
 * looks whether imageViewer.js registered (`window.__imageViewerRegistered`); if not, it imports the viewer
 * again from a fresh address (/imageviewer/js-<n>/, viewer_api's _imageviewer_js_again), which is a new set
 * of modules to the browser, a few times. imageViewer.js registers late then and starts itself
 * (`window.__imageViewerLate`).
 */
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const TRIES = 3;

/** The address of the viewer's entry script for try `n` (two folders deep, as /extensions/<pack>/). */
export function againUrl(n, stamp = Date.now()) {
    return `/imageviewer/js-${n}${stamp.toString(36)}/imageViewer.js`;
}

async function bringUpAgain() {
    if (window.__imageViewerRegistered || window.__imageViewerRecovering) return;
    window.__imageViewerRecovering = true;
    window.__imageViewerLate = true;
    for (let n = 1; n <= TRIES && !window.__imageViewerRegistered; n++) {
        const url = api.fileURL ? api.fileURL(againUrl(n)) : againUrl(n);
        try {
            await import(/* @vite-ignore */ url);
            if (window.__imageViewerRegistered) {
                if (window.__imageViewerLateStart) await window.__imageViewerLateStart;
                console.info(`[ImageViewer] its scripts did not all load at first; loaded again (try ${n})`);
                break;
            }
        } catch (e) {
            console.warn(`[ImageViewer] loading the viewer again failed (try ${n})`, e);
            await new Promise((r) => setTimeout(r, 400 * n));
        }
    }
    window.__imageViewerRecovering = false;
    if (!window.__imageViewerRegistered) {
        console.error("[ImageViewer] the viewer's scripts could not be loaded; reload the page");
    }
}

try {
    app.registerExtension({
        name: "ComfyUI.ImageViewer.Boot",
        // After every extension's script has run: imageViewer.js has registered by then, or it never will.
        async setup() {
            if (!window.__imageViewerRegistered) await bringUpAgain();
        },
    });
} catch (e) {
    console.warn("[ImageViewer] boot check not registered", e);
}

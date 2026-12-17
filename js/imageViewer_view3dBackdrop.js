// imageViewer_view3dBackdrop.js
//
// What the 3D view is drawn over (Sebastian 2026-12-17): grey (as it always was - ComfyUI's own 3D background
// colour, Settings → 3D), black, or a gradient (lighter at the top, darker at the bottom). A setting of the viewer
// (Settings → ComfyUI Image Viewer → 3D → Background) and the View menu's Background ▸.
//
// Grey and black are the renderer's clear colour. The gradient is a small canvas texture as `scene.background`, which
// three draws over each viewport it renders (so split panes get one each, and a render with the viewer's background
// keeps it). A world's own sky or panorama owns `scene.background`: the gradient only stands in while nothing else is
// there (`_backdropSync`, before each viewport frame). A render asked for transparent or a colour takes it away
// (beginRender), and the path tracer sees the plain colour under it (`_ptWithSceneLook`).

export const BACKDROPS = [["grey", "Grey"], ["black", "Black"], ["gradient", "Gradient"]];
export const GRADIENT_TOP = "#62676e";
export const GRADIENT_BOTTOM = "#16171a";

/** The background after `kind` in BACKDROPS, round again after the last (Alt+B). */
export function nextBackdrop(kind) {
    const i = BACKDROPS.findIndex(([v]) => v === cleanBackdrop(kind));
    return BACKDROPS[(i + 1) % BACKDROPS.length][0];
}

/** A kept value as one of BACKDROPS (anything else is grey). */
export function cleanBackdrop(v) {
    const s = String(v || "").toLowerCase();
    return BACKDROPS.some(([k]) => k === s) ? s : "grey";
}

/** The clear colour (hex, no #) for a backdrop; `grey` is the colour handed in (ComfyUI's). */
export function backdropClear(kind, grey = "282828") {
    const k = cleanBackdrop(kind);
    if (k === "black") return "000000";
    if (k === "gradient") return GRADIENT_BOTTOM.slice(1);
    return String(grey || "282828").replace(/^#/, "");
}

export const View3DBackdropMixin = {
    /** The backdrop shown: "grey" | "black" | "gradient". */
    backdrop() { return cleanBackdrop(this._backdrop); },

    setBackdrop(kind) {
        this._backdrop = cleanBackdrop(kind);
        this._backdropSync();
        this.requestRender();
    },

    /** Is `tex` the gradient this view put there (and not a world's sky)? */
    _backdropIsOwn(tex) {
        return !!(tex && tex.userData && tex.userData.imageViewerBackdrop);
    },

    _backdropTexture() {
        if (this._backdropTex) return this._backdropTex;
        const { THREE } = this.libs || {};
        if (!THREE) return null;
        const cv = this.doc.createElement("canvas");
        cv.width = 4; cv.height = 256;
        const ctx = cv.getContext("2d");
        const g = ctx.createLinearGradient(0, 0, 0, cv.height);
        g.addColorStop(0, GRADIENT_TOP);
        g.addColorStop(1, GRADIENT_BOTTOM);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, cv.width, cv.height);
        const tex = new THREE.CanvasTexture(cv);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.userData.imageViewerBackdrop = true;
        this._backdropTex = tex;
        return tex;
    },

    /** Before a viewport frame: the clear colour, and the gradient where no world owns the background. */
    _backdropSync() {
        const { THREE } = this.libs || {};
        if (!THREE || !this.renderer || !this.scene || this._rendering) return;
        const kind = this.backdrop();
        const grey = this._backdropGrey || "282828";
        const want = backdropClear(kind, grey);
        if (this._backdropClear !== want) {
            this.renderer.setClearColor(new THREE.Color("#" + want), this.renderer.getClearAlpha() || 1);
            this._backdropClear = want;
        }
        const bg = this.scene.background;
        if (kind === "gradient") {
            if (!bg) this.scene.background = this._backdropTexture();
        } else if (this._backdropIsOwn(bg)) {
            this.scene.background = null;
        }
    },

    _backdropDispose() {
        if (this.scene && this._backdropIsOwn(this.scene.background)) this.scene.background = null;
        if (this._backdropTex) this._backdropTex.dispose();
        this._backdropTex = null;
        this._backdropClear = null;
    },
};

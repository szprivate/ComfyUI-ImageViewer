// imageViewer_comp3dPixels.js
// Read-backs of the Comp's 3D renders made into pictures. A module of its own, imported by both the engine
// (imageViewer_comp3dEngine.js) and its path tracer (imageViewer_comp3dTrace.js): the tracer once took them from
// the engine, which imports the tracer - a loop that, with ComfyUI importing every script at once, made the
// engine run before the tracer and stop on "Cannot access 'TraceMixin' before initialization" (Safari, 2026-11-30).
// Imports nothing.

/** Rows of a float RGBA read-back (bottom-up) into a top-down picture, averaged over n x n samples. */
export function downsample(px, SW, SH, n) {
    const W = Math.max(1, Math.floor(SW / n)), H = Math.max(1, Math.floor(SH / n));
    const data = new Float32Array(W * H * 4), nn = n * n;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let r = 0, g = 0, b = 0, a = 0;
        for (let j = 0; j < n; j++) {
            const row = SH - 1 - (y * n + j);
            for (let i = 0; i < n; i++) {
                const s = (row * SW + x * n + i) * 4;
                r += px[s]; g += px[s + 1]; b += px[s + 2]; a += px[s + 3];
            }
        }
        const o = (y * W + x) * 4;
        data[o] = r / nn; data[o + 1] = g / nn; data[o + 2] = b / nn; data[o + 3] = a / nn;
    }
    return { w: W, h: H, data };
}

/** The nearest depth of n x n samples (0 = nothing), rows top-down. */
export function downsampleDepth(px, SW, SH, n) {
    const W = Math.max(1, Math.floor(SW / n)), H = Math.max(1, Math.floor(SH / n));
    const out = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let near = Infinity;
        for (let j = 0; j < n; j++) {
            const row = SH - 1 - (y * n + j);
            for (let i = 0; i < n; i++) {
                const z = px[(row * SW + x * n + i) * 4];
                if (Number.isFinite(z) && z > 0 && z < near) near = z;
            }
        }
        out[y * W + x] = near < Infinity ? near : 0;
    }
    return out;
}

// A camera's saved aperture remains authoritative until the shot overrides it.
export function lensSettings(options, item) {
    if (options?.depthOfField === false) return null;
    if (!options?.depthOfField) return item?.fStop ? { fStop: item.fStop, focusDistance: item.focusDistance || 10 } : null;
    const { fStop, focusDistance, apertureBlades, apertureRotation, apertureRatio } = options;
    return { fStop, focusDistance, apertureBlades: apertureBlades < 3 ? 0 : apertureBlades,
        apertureRotation: apertureRotation * Math.PI / 180, apertureRatio };
}

export function shutterFrames(frame, length, options) {
    if (!options?.motionBlur || !options.shutterAngle || length <= 1) return [frame];
    const count = Math.min(32, Math.max(2, Math.round(options.temporalSamples)));
    const duration = options.shutterAngle / 360;
    // Start, centre or end of the exposure coincides with the current frame.
    const start = frame - duration * options.shutterPosition;
    return Array.from({ length: count }, (_, i) =>
        Math.max(0, Math.min(length - 1, start + duration * (i + 0.5) / count)));
}

const linear = Float32Array.from({ length: 256 }, (_, i) => {
    const s = i / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
});
const srgb = x => 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);

// Accumulate in linear light with premultiplied alpha. Hold only one decoded
// subframe at a time, even for long exposures on a transparent background.
export async function renderExposure(view, frame, width, height, options, render, shouldStop) {
    const base = frame ?? view.sceneFrame;
    const times = shutterFrames(base, view.scene3d?.length || 1, options);
    if (times.length === 1) return render(frame);
    const canvas = view.doc.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const sum = new Float32Array(width * height * 4);
    let pixels;
    try {
        for (const time of times) {
            if (shouldStop?.()) return null;
            const url = await render(time);
            if (!url || shouldStop?.()) return null;
            const image = view.doc.createElement("img");
            image.src = url;
            await image.decode();
            ctx.clearRect(0, 0, width, height);
            ctx.drawImage(image, 0, 0);
            pixels = ctx.getImageData(0, 0, width, height);
            const d = pixels.data;
            for (let i = 0; i < d.length; i += 4) {
                const a = d[i + 3];
                sum[i] += linear[d[i]] * a;
                sum[i + 1] += linear[d[i + 1]] * a;
                sum[i + 2] += linear[d[i + 2]] * a;
                sum[i + 3] += a;
            }
        }
        const d = pixels.data;
        for (let i = 0; i < d.length; i += 4) {
            const a = sum[i + 3];
            if (!a) continue;
            d[i] = srgb(sum[i] / a);
            d[i + 1] = srgb(sum[i + 1] / a);
            d[i + 2] = srgb(sum[i + 2] / a);
            d[i + 3] = a / times.length;
        }
        ctx.putImageData(pixels, 0, 0);
        return canvas.toDataURL("image/png");
    } finally {
        view.applyFrame(base);
    }
}

// imageViewer_playSpeed.js
// Maya's Playback speed for the timeline (Sebastian 2026-12-17, issue #379): play every frame
// (never drops one, may run slower than the frame rate), real-time at the frame rate x 1 (the
// default: the frame the clock says, dropping frames when drawing cannot keep up) or x 0.5.
// Pure, tests in tests/test_play_speed.mjs.

export const PLAY_SPEEDS = [
    ["every", "Play every frame"],
    ["1", "Real-time (fps \u00d7 1)"],
    ["0.5", "Half speed (fps \u00d7 0.5)"],
];
export const SPEED_STORE = "imageviewer.viewer.playbackSpeed";

/** A kept / typed speed as one of PLAY_SPEEDS' values; "1" for anything else. */
export function cleanSpeed(v) {
    const s = String(v ?? "");
    return PLAY_SPEEDS.some(([k]) => k === s) ? s : "1";
}

/** How many times the frame rate a real-time speed plays at; null for "every". */
export function speedFactor(v) {
    const s = cleanSpeed(v);
    return s === "every" ? null : Number(s);
}

/**
 * The frame `n` frames of playback after `start`, between `min` and `max` (both shown), in a loop
 * mode ("loop" | "ping-pong" | "once") going `dir` (+1 / -1). {frame, dir, ended}: `ended` once a
 * "once" run passed its end (the frame is then that end).
 */
export function frameAfter(n, start, min, max, mode = "loop", dir = 1) {
    const span = Math.max(1, max - min + 1);
    const d = dir < 0 ? -1 : 1;
    const steps = Math.max(0, Math.floor(n));
    if (mode === "once") {
        const f = start + d * steps;
        if (f > max) return { frame: max, dir: d, ended: true };
        if (f < min) return { frame: min, dir: d, ended: true };
        return { frame: f, dir: d, ended: false };
    }
    if (mode === "ping-pong") {
        if (span === 1) return { frame: min, dir: d, ended: false };
        const period = 2 * (span - 1);
        const at = Math.max(0, Math.min(span - 1, start - min));
        const phase = d > 0 ? at : (period - at) % period;
        const q = (phase + steps) % period;
        return q <= span - 1 ? { frame: min + q, dir: q === span - 1 ? -1 : 1, ended: false }
                             : { frame: min + period - q, dir: -1, ended: false };
    }
    const off = ((((start - min) + d * steps) % span) + span) % span;
    return { frame: min + off, dir: d, ended: false };
}

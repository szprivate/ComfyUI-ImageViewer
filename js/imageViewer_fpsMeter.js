// imageViewer_fpsMeter.js
// The frame rate playback really reaches (Sebastian 2026-12-17, issue #379: "like in Maya, the
// effective frame rate"): the frames shown in the last second, timed. Pure, tests in
// tests/test_fps_meter.mjs.

/** A meter: `tick(t)` for each frame shown (t in ms), `fps(t)` the rate over the last `windowMs`, null without enough frames. */
export function makeFpsMeter(windowMs = 1000) {
    let times = [];
    return {
        tick(t) {
            times.push(t);
            const cut = t - windowMs;
            while (times.length > 2 && times[0] < cut) times.shift();
        },
        fps(t) {
            const cut = (t === undefined ? times[times.length - 1] : t) - windowMs * 1.5;
            const live = times.filter((x) => x >= cut);
            if (live.length < 3) return null;
            const span = live[live.length - 1] - live[0];
            return span > 0 ? ((live.length - 1) * 1000) / span : null;
        },
        reset() { times = []; },
    };
}

/** "23.8 fps (24 set)" for the 3D info overlay; "- fps (24 set)" while not playing. */
export function fpsLabel(effective, wanted) {
    const want = Number(wanted) > 0 ? `${Math.round(Number(wanted) * 100) / 100} set` : "";
    const got = Number.isFinite(effective) && effective > 0 ? effective.toFixed(1) : "-";
    return `Frame rate: ${got} fps${want ? ` (${want})` : ""}`;
}

// imageViewer_previzWalkRecord.js
// Animating a camera with the walk (or the fly) tool (Sebastian 2026-12-17: "I want to be able to ANIMATE
// a camera using the walk tool"). While walking, R starts recording: the timeline runs at the shot's
// frame rate from the playhead and every frame the walk's eye is keyed onto a scene camera (translate and
// rotate, linear keys); R again, Esc or the end of the range stops. One undo step for the take.
//
// Which camera: the shot camera looked through when the walk began, else the selected camera, else a new
// "Walk camera". Its field of view is what the walk looks through while recording, so the take frames
// what the camera will show. Keys inside the take are replaced, keys after it are left alone.
// Clean-room: a camera recorder as any package has one, written for this viewer.

import * as S from "./imageViewer_scene3d.js";

/** The recorded rotation, each angle taken to the turn nearest the previous frame's (no 360° jumps in the curves). */
export function unwrapAngles(prev, next) {
    if (!Array.isArray(prev)) return next.slice();
    return next.map((v, i) => {
        const p = prev[i];
        if (!Number.isFinite(p)) return v;
        return v + Math.round((p - v) / 360) * 360;
    });
}

export const PrevizWalkRecordMixin = {

    /** Is the walk recording a camera now? */
    previzWalkRecording() { return !!this._wr; },

    /** R while walking, or Animate > Record camera with walk: start or stop the take. */
    previzWalkRecordToggle() {
        if (this._wr) { this.previzWalkRecordStop(); return false; }
        return this.previzWalkRecordStart();
    },

    /** The camera a take goes onto: looked through before the walk, else selected, else none (made new). */
    _wrTarget(scene, view) {
        const usable = (id) => {
            const it = id ? S.itemById(scene, id) : null;
            return it && it.kind === "camera" && !it.view && !(it.ref) ? it : null;
        };
        const before = view._walk && view._walk.prev ? view._walk.prev.active : null;
        return usable(before) || usable(this._previzSelection)
            || this.previzSelectedIds().map(usable).find(Boolean) || null;
    },

    previzWalkRecordStart() {
        if (!this.isPrevizTab || !this.isPrevizTab()) return false;
        const scene = this.previzScene();
        const view = this._modelView();
        if (!scene || !view) return false;
        if (!view.walking && !this.previzWalkToggle()) return false;
        if (this.previzLayerRefuseLocked && this.previzLayerRefuseLocked()) return false;
        this.stop && this.stop();
        let item = this._wrTarget(scene, view);
        this.previzSnapshot(item ? `record ${item.name}` : "record walk camera");
        if (!item) {
            const t = view.walkPose(null);
            item = S.makeCameraItem(S.uniqueName(scene, "Walk camera"), { position: t.position, rotation: t.rotation, fov: 35 });
            scene.items.push(item);
            this._previzSelection = item.id;
            // The view builds its camera; the take goes on from the next frame.
            this.previzChanged({ reload: true });
        }
        const bounds = this.getTimelineBounds();
        let lo = bounds.min, hi = bounds.max;
        if (this.playbackRange) { lo = this.playbackRange.start; hi = this.playbackRange.end; }
        let frame = Math.round(this.currentFrame || 0);
        if (frame < lo || frame >= hi) frame = lo;
        this.setFrame(frame);
        const fov = S.currentValue(scene, item, "fov", frame);
        view.walkRecordShow({ id: item.id, name: item.name, fov });
        const win = this._viewerWindow();
        const wr = { id: item.id, name: item.name, start: frame, end: hi, frame, count: 0, last: null };
        this._wr = wr;
        const step = () => {
            if (this._wr !== wr) return;
            this._wrKey(wr);
            if (wr.frame >= wr.end) { this.previzWalkRecordStop(); return; }
            wr.frame += 1;
            this.setFrame(wr.frame);
            view.walkRecordShow({ id: wr.id, name: wr.name, frame: wr.frame, end: wr.end });
        };
        wr.timer = win.setInterval(step, 1000 / Math.max(1, this.fps || S.DEFAULT_FPS));
        return true;
    },

    /** Key the walk's eye onto the take's camera at the take's frame. */
    _wrKey(wr) {
        const scene = this.previzScene();
        const item = scene && S.itemById(scene, wr.id);
        const view = this._modelView();
        if (!item || !view || !view.walking) return;
        const t = view.walkPose(item);
        const rot = unwrapAngles(wr.last, t.rotation);
        wr.last = rot;
        S.keyPose(scene, item, "position", wr.frame, t.position, "linear");
        S.keyPose(scene, item, "rotation", wr.frame, rot, "linear");
        wr.count += 1;
    },

    /** End the take (R, Esc, the end of the range, leaving the walk). */
    previzWalkRecordStop() {
        const wr = this._wr;
        if (!wr) return;
        this._wr = null;
        if (wr.timer) this._viewerWindow().clearInterval(wr.timer);
        const view = this._modelView();
        const last = wr.start + Math.max(0, wr.count - 1);
        const said = wr.count
            ? `Recorded ${wr.count} frame${wr.count === 1 ? "" : "s"} onto ${wr.name} (${wr.start}–${last})`
            : `Nothing recorded onto ${wr.name}`;
        if (view && view.walkRecordShow) view.walkRecordShow(null, said);
        const scene = this.previzScene();
        if (scene && S.itemById(scene, wr.id)) this._previzSelection = wr.id;
        this.previzChanged();
        if (view && !view.walking && this._worldStatus) this._worldStatus(`${said}.`);
    },
};

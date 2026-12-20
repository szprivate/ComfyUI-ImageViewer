import { driveDialog } from "./imageViewer_driveDialog.js";
// imageViewer_previzRig.js
// The Rig menu of the 3D space: put animation controls on a character, take
// them off, switch a limb between IK and FK without it jumping, key or reset
// the whole rig, and turn a pose sequence — a clip in the file, a motion from
// the AI, a retargeted take — into keys on the controls.
//
// The data and maths are imageViewer_rigData.js; the viewport half (drawing
// controls, posing bones) is imageViewer_rig3d.js. Everything here goes
// through the scene like any other edit: one undo step, the node widget
// written, the outliner and curves refreshed.
import * as S from "./imageViewer_scene3d.js";
import * as R from "./imageViewer_rigData.js";
import { notice } from "./imageViewer_exportUI.js";
import { openLatestInstallLog } from "./imageViewer_installLog.js";

export const PrevizRigMixin = {

    /** The character an item belongs to: a model, its rig group or one of its controls. */
    previzRigModelOf(id = this._previzSelection) {
        const scene = this.previzScene();
        for (let it = id ? S.itemById(scene, id) : null; it; it = it.parent ? S.itemById(scene, it.parent) : null) {
            if (it.kind === "model") return it.id;
            if (it.kind === "control" && it.control) return it.control.model;
            if (it.kind === "group" && it.rig) return it.rig.model;
        }
        return null;
    },

    /** Whether the model item has bones a rig can drive (it must be loaded). */
    previzHasSkeleton(modelId) {
        const view = this._modelView();
        const e = view && view._entries && view._entries.get(modelId);
        return !!(e && e.bones && e.bones.size);
    },

    /**
     * Put controls on a character. A humanoid (found by its bone names, or by
     * its shape when the names say nothing) gets a root, a COG, FK on every
     * bone and IK with poles on both arms and legs; anything else — a dog, a
     * dragon, a crane — gets FK on every bone under a root.
     */
    async previzRigCharacter(modelId = this.previzRigModelOf(), { humanoid = true } = {}) {
        const scene = this.previzScene();
        const model = S.itemById(scene, modelId);
        if (!model || model.kind !== "model") { notice("warn", "Select a character (a skinned model) to rig."); return null; }
        const view = this._modelView();
        const skel = view.rigSkeleton && view.rigSkeleton(modelId);
        if (!skel || !skel.bones.length) {
            notice("info", `${model.name} has no skeleton. Auto-rig it first (Rig → Auto-rig…).`);
            return null;
        }
        this.previzSnapshot(`rig ${model.name}`);
        this._previzRigDrop(modelId);
        const rig = R.buildRig(model, skel, { humanoid });
        rig.group.name = S.uniqueName(scene, rig.group.name);
        scene.items.push(rig.group);
        for (const it of rig.items) {
            it.name = S.uniqueName(scene, it.name);
            scene.items.push(it);
        }
        // Forty-odd controls would bury the outliner: the rig starts folded.
        (this._previzCollapsed || (this._previzCollapsed = new Set())).add(rig.group.id);
        const pick = rig.items.find((c) => c.control.type === "cog") || rig.items[0];
        this._previzSelection = pick ? pick.id : modelId;
        if (this._previzAlso) this._previzAlso.clear();
        await this.previzChanged({ reload: true });
        const what = rig.humanoid ? "humanoid: IK arms and legs, FK on every bone"
                                  : `FK on every bone${humanoid ? " (no humanoid limbs found)" : ""}`;
        notice("info", `Rigged ${model.name} — ${what}.`);
        return rig;
    },

    /**
     * The character's controls, made when it has a skeleton but none yet (an imported FBX): AI motion
     * works on controls. -> true when the character is rigged afterwards.
     */
    async previzRigEnsure(modelId = this.previzRigModelOf()) {
        if (!modelId) return false;
        if (R.isRigged(this.previzScene(), modelId)) return true;
        if (!this.previzHasSkeleton(modelId)) {
            const model = S.itemById(this.previzScene(), modelId);
            notice("info", `${model ? model.name : "This model"} has no skeleton yet`, "Rig › Auto-rig… gives it one; then AI motion can move it.");
            return false;
        }
        const rig = await this.previzRigCharacter(modelId);
        return !!rig && R.isRigged(this.previzScene(), modelId);
    },

    /** Take a character's rig off; its bones go back to the file's own pose. */
    previzRemoveRig(modelId = this.previzRigModelOf()) {
        const scene = this.previzScene();
        if (!modelId || !R.isRigged(scene, modelId) && !R.rigGroupOf(scene, modelId)) return;
        this.previzSnapshot("remove rig");
        this._previzRigDrop(modelId);
        this._previzSelection = modelId;
        this.previzChanged({ reload: true });
    },

    _previzRigDrop(modelId) {
        const scene = this.previzScene();
        const group = R.rigGroupOf(scene, modelId);
        const gone = new Set(R.controlsOf(scene, modelId).map((c) => c.id));
        if (group) {
            gone.add(group.id);
            for (const d of S.descendantsOf(scene, group.id)) gone.add(d.id);
        }
        scene.items = scene.items.filter((it) => !gone.has(it.id));
        // Set-driven keys read from those controls go with them (a face rig's on the model).
        for (const it of scene.items) {
            if (!it.drivers) continue;
            it.drivers = it.drivers.filter((d) => !gone.has(d.driver.id));
            if (!it.drivers.length) delete it.drivers;
        }
        // The bones the controls were posing go back to the file's rest pose.
        const view = this._modelView();
        const e = view && view._entries && view._entries.get(modelId);
        if (e && e.bones) {
            for (const [name, bone] of e.bones) {
                const r = e.boneRest.get(name);
                bone.position.fromArray(r.p); bone.quaternion.fromArray(r.q); bone.scale.fromArray(r.s);
            }
            e.rigPose = null;
        }
    },

    /** Select every control of the character. */
    previzRigSelectControls(modelId = this.previzRigModelOf(), filter = null) {
        const all = R.controlsOf(this.previzScene(), modelId).filter((c) => !filter || filter(c));
        if (!all.length) return;
        this.previzSelect(all[0].id);
        for (const c of all.slice(1)) this.previzSelect(c.id, { add: true });
    },

    /** Key every control of the character at the playhead. */
    previzRigKeyAll(modelId = this.previzRigModelOf()) {
        const ctrls = R.controlsOf(this.previzScene(), modelId);
        if (!ctrls.length) return;
        if (this.previzLayerRefuseLocked && this.previzLayerRefuseLocked()) return;
        this.previzSnapshot("key rig");
        const frame = Math.round(this.currentFrame || 0);
        const scene = this.previzScene();
        for (const c of ctrls) {
            for (const p of c.control.type === "ik" ? ["position", "rotation", "ikfk"] : ["position", "rotation"]) {
                S.keyPose(scene, c, p, frame, S.currentValue(scene, c, p, frame), this._previzEase || "smooth");
            }
        }
        this.previzChanged();
    },

    /** Every control back to its rest pose at the playhead (keyed where it animates). */
    previzRigToRest(modelId = this.previzRigModelOf(), { only = null } = {}) {
        const ctrls = R.controlsOf(this.previzScene(), modelId).filter((c) => !only || only.includes(c.id));
        if (!ctrls.length) return;
        this.previzSnapshot("rest pose");
        const frame = Math.round(this.currentFrame || 0);
        for (const c of ctrls) {
            this._previzRigWrite(c, "position", [0, 0, 0], frame);
            this._previzRigWrite(c, "rotation", [0, 0, 0], frame);
        }
        this.previzChanged();
    },

    _previzRigWrite(item, prop, value, frame, { key = false } = {}) {
        // Through the animation layers: what makes the whole stack show `value`.
        S.setPose(this.previzScene(), item, prop, frame, value,
                  { key: key || this._previzAutokey, ease: this._previzEase || "smooth" });
    },

    /** The model-space world matrix of an item's parent (a control's parent: another control or the rig group). */
    _previzRigParentWorld(scene, item, worlds, frame) {
        if (item.parent && worlds.has(item.parent)) return worlds.get(item.parent);
        // The rig group (or anything else between the model and the control).
        let m = R.mat4.identity();
        const chain = [];
        for (let p = item.parent ? S.itemById(scene, item.parent) : null; p && p.kind !== "model"; p = p.parent ? S.itemById(scene, p.parent) : null) {
            chain.unshift(p);
        }
        for (const p of chain) {
            const at = S.evaluateIn(this.previzScene(), p, frame);
            const local = p.kind === "control" ? R.controlLocal(p, at)
                : R.mat4.mul(R.mat4.mul(R.mat4.compose(R.v3.add(at.position, at.pivot), R.quat.fromEulerDeg(at.rotation), at.scale),
                                        R.mat4.compose(R.v3.scale(at.pivot, -1), [0, 0, 0, 1], [1, 1, 1])),
                             S.offsetOf(p) || R.mat4.identity());
            m = R.mat4.mul(m, local);
        }
        return m;
    },

    /**
     * Control channels that put the character in `pose` (Map bone -> model
     * space 4x4). FK controls follow their bones; IK controls and poles are
     * placed where the limbs are, so either mode shows the same pose; the
     * root and COG keep their channels unless `moveCog`. Answers Map id -> {position, rotation}.
     */
    _previzRigChannelsFor(modelId, pose, frame, { near = null, moveCog = false } = {}) {
        const scene = this.previzScene();
        const ctrls = R.controlsOf(scene, modelId);
        const worlds = new Map();
        const out = new Map();
        const rigGroup = R.rigGroupOf(scene, modelId);
        const roles = (rigGroup && rigGroup.rig && rigGroup.rig.roles) || {};
        for (const c of ctrls) {
            const parentW = this._previzRigParentWorld(scene, c, worlds, frame);
            const at = S.evaluateIn(this.previzScene(), c, frame);
            let want = null;
            const t = c.control.type;
            if (t === "fk" && pose.has(c.control.bone) && c.control.bind) {
                want = R.mat4.mul(pose.get(c.control.bone), R.mat4.invert(c.control.bind));
            } else if (t === "ik" && c.control.chain && pose.has(c.control.chain[2])) {
                want = R.mat4.mul(pose.get(c.control.chain[2]), R.mat4.invert(c.control.bind || R.mat4.identity()));
            } else if (t === "pole") {
                const ik = c.control.ik && S.itemById(scene, c.control.ik);
                const chain = ik && ik.control.chain;
                if (chain && chain.every((n) => pose.has(n))) {
                    const [a, b, e] = chain.map((n) => { const m = pose.get(n); return [m[12], m[13], m[14]]; });
                    const axis = R.v3.norm(R.v3.sub(e, a));
                    let off = R.v3.sub(b, R.v3.add(a, R.v3.scale(axis, R.v3.dot(R.v3.sub(b, a), axis))));
                    const len = R.v3.dist(a, b) + R.v3.dist(b, e);
                    if (R.v3.len(off) < 1e-4 * len) {
                        // Straight: keep the pole on the side it is on now.
                        const now = R.mat4.mul(parentW, R.controlLocal(c, at));
                        off = R.v3.sub([now[12], now[13], now[14]], b);
                        off = R.v3.sub(off, R.v3.scale(axis, R.v3.dot(off, axis)));
                    }
                    const p = R.v3.add(b, R.v3.scale(R.v3.norm(off), len * 0.6));
                    want = R.mat4.compose(p, [0, 0, 0, 1], [1, 1, 1]);
                }
            } else if (t === "cog" && moveCog && roles.hips && pose.has(roles.hips)) {
                const h = pose.get(roles.hips);
                want = R.mat4.compose([h[12], h[13], h[14]], [0, 0, 0, 1], [1, 1, 1]);
            }
            let local;
            if (want) {
                local = R.mat4.mul(R.mat4.invert(parentW), want);
                const ch = R.channelsForLocal(c, local, (near && near.get(c.id)) || at.rotation);
                out.set(c.id, ch);
                worlds.set(c.id, want);
            } else {
                local = R.controlLocal(c, at);
                worlds.set(c.id, R.mat4.mul(parentW, local));
            }
        }
        return out;
    },

    /**
     * Switch a limb (an IK control, its pole or one of its FK controls)
     * between IK and FK at the playhead WITHOUT a jump: the side being
     * switched to is first put exactly where the limb is.
     */
    previzRigSwitchIkFk(id = this._previzSelection, to = null) {
        const scene = this.previzScene();
        const ik = this._previzRigIkFor(id);
        if (!ik) { notice("info", "Select a limb's IK control, pole or FK control to switch it."); return; }
        const modelId = ik.control.model;
        const frame = Math.round(this.currentFrame || 0);
        const now = S.currentValue(scene, ik, "ikfk", frame);
        const target = to === "ik" ? 1 : to === "fk" ? 0 : (now >= 0.5 ? 0 : 1);
        const pose = this._modelView().rigPose(modelId);
        if (!pose) return;
        this.previzSnapshot(target ? "switch to IK" : "switch to FK");
        const chans = this._previzRigChannelsFor(modelId, pose, frame);
        const pole = ik.control.pole && S.itemById(scene, ik.control.pole);
        const fkIds = new Set(R.controlsOf(scene, modelId)
            .filter((c) => c.control.type === "fk" && ik.control.chain.includes(c.control.bone)).map((c) => c.id));
        const touch = target ? [ik.id, pole && pole.id].filter(Boolean) : [...fkIds];
        for (const cid of touch) {
            const c = S.itemById(scene, cid);
            const ch = chans.get(cid);
            if (!c || !ch) continue;
            const key = S.isAnimated(c, "position") || S.isAnimated(c, "rotation") || S.isAnimated(ik, "ikfk");
            this._previzRigWrite(c, "position", ch.position, frame, { key });
            this._previzRigWrite(c, "rotation", ch.rotation, frame, { key });
        }
        // The blend: keyed with a hold when the limb is animated, so the
        // switch happens on this frame and not over the frames before it.
        if (S.isAnimated(ik, "ikfk") || this._previzAutokey || S.keyframeFrames(ik).length) {
            S.keyPose(scene, ik, "ikfk", frame, target, "hold");
            const keys = S.track(ik, "ikfk");
            const prev = keys.filter((k) => k.f < frame).pop();
            if (prev) prev.ease = "hold";
            else if (frame > 0) S.keyPose(scene, ik, "ikfk", Math.max(0, frame - 1), 1 - target, "hold");
        } else S.setPose(scene, ik, "ikfk", frame, target);
        this.previzChanged();
    },

    _previzRigIkFor(id) {
        const scene = this.previzScene();
        const it = id && S.itemById(scene, id);
        if (!it || it.kind !== "control") return null;
        if (it.control.type === "ik") return it;
        if (it.control.type === "pole") return S.itemById(scene, it.control.ik);
        if (it.control.type === "fk") {
            return R.controlsOf(scene, it.control.model)
                .find((c) => c.control.type === "ik" && c.control.chain && c.control.chain.includes(it.control.bone)) || null;
        }
        return null;
    },

    /** Mirror the selected controls' pose onto the other side (L <-> R). */
    previzRigMirrorPose(ids = this.previzSelectedIds()) {
        const scene = this.previzScene();
        const ctrls = ids.map((id) => S.itemById(scene, id)).filter((c) => c && c.kind === "control");
        if (!ctrls.length) return;
        const modelId = ctrls[0].control.model;
        const all = R.controlsOf(scene, modelId);
        const twin = (c) => {
            const flip = (s) => String(s || "").replace(/(Left|Right|\.L|\.R|_l\b|_r\b|_L\b|_R\b|L_|R_)/g,
                (m) => ({ Left: "Right", Right: "Left", ".L": ".R", ".R": ".L", _l: "_r", _r: "_l", _L: "_R", _R: "_L", L_: "R_", R_: "L_" }[m] || m));
            if (c.control.type === "fk") return all.find((o) => o.control.type === "fk" && o.control.bone === flip(c.control.bone));
            return all.find((o) => o.control.type === c.control.type && o.control.role === flip(c.control.role));
        };
        // Mirrored in model space, across the character's X: each selected control's bones get
        // their change from rest reflected (S·D·S, S = diag(-1, 1, 1)) and put on the twin
        // bones' own rest, so the bone axes the two sides were built with do not matter.
        // The twin controls are then placed where those bones are.
        const view = this._modelView();
        const pose = view && view.rigPose(modelId);
        const skel = this._previzRigSkeletonCache(modelId);
        if (!pose || !skel) return;
        const rest = new Map(skel.bones.map((b) => [b.name, b.world]));
        const flipName = (s) => String(s || "").replace(/(Left|Right|left|right|\.L\b|\.R\b|\.l\b|\.r\b|_l\b|_r\b|_L\b|_R\b|\bL_|\bR_|\bl_|\br_)/g,
            (m) => ({ Left: "Right", Right: "Left", left: "right", right: "left", ".L": ".R", ".R": ".L", ".l": ".r", ".r": ".l",
                      _l: "_r", _r: "_l", _L: "_R", _R: "_L", L_: "R_", R_: "L_", l_: "r_", r_: "l_" }[m] || m));
        const bonesOf = (c) => c.control.type === "fk" ? [c.control.bone]
            : c.control.type === "ik" ? (c.control.chain || [])
            : c.control.type === "pole" ? ((S.itemById(scene, c.control.ik) || { control: {} }).control.chain || []) : [];
        const S3 = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        const mirrored = new Map(pose);
        const targets = new Set();
        for (const c of ctrls) {
            const o = twin(c);
            if (!o || o === c) continue;
            targets.add(o.id);
            for (const b of bonesOf(c)) {
                const t = flipName(b);
                if (t === b || !pose.has(b) || !rest.has(b) || !rest.has(t)) continue;
                const delta = R.mat4.mul(pose.get(b), R.mat4.invert(rest.get(b)));
                mirrored.set(t, R.mat4.mul(R.mat4.mul(R.mat4.mul(S3, delta), S3), rest.get(t)));
            }
        }
        if (!targets.size) return;
        this.previzSnapshot("mirror pose");
        const frame = Math.round(this.currentFrame || 0);
        const chans = this._previzRigChannelsFor(modelId, mirrored, frame);
        for (const id of targets) {
            const o = S.itemById(scene, id);
            const ch = chans.get(id);
            if (!o || !ch) continue;
            this._previzRigWrite(o, "position", ch.position, frame);
            this._previzRigWrite(o, "rotation", ch.rotation, frame);
        }
        this.previzChanged();
    },

    /**
     * Turn a pose per frame into keys on the controls.
     * `frames`: [{ f, pose: Map bone -> model-space 4x4 }]. The limbs are
     * keyed in FK and the IK controls follow along, keyed too, so the blend
     * can be switched afterwards without a jump. The keys are thinned to the
     * ones that matter (`tolerance` in degrees / scene units).
     */
    previzRigBakePoses(modelId, frames, { label = "bake", tolerance = 0.05, ikfk = 0, moveCog = false, snapshot = true } = {}) {
        const scene = this.previzScene();
        const ctrls = R.controlsOf(scene, modelId);
        if (!ctrls.length || !frames.length) return 0;
        if (this.previzLayerRefuseLocked && this.previzLayerRefuseLocked()) return 0;
        if (snapshot) this.previzSnapshot(label);
        const lo = frames[0].f, hi = frames[frames.length - 1].f;
        // Clear what was there over the range, so the bake is all that is left on it.
        for (const c of ctrls) {
            for (const p of ["position", "rotation", "ikfk"]) {
                // On the layer being edited (an AI take on a layer of its own leaves the base alone).
                const keys = S.track(c, p);
                if (keys.length) S.setTrack(c, p, keys.filter((k) => k.f < lo || k.f > hi));
            }
        }
        const samples = new Map(ctrls.map((c) => [c.id, { position: [], rotation: [] }]));
        let near = null;
        for (const fr of frames) {
            const chans = this._previzRigChannelsFor(modelId, fr.pose, fr.f, { near, moveCog });
            near = new Map();
            for (const [id, ch] of chans) {
                samples.get(id).position.push({ f: fr.f, v: ch.position });
                samples.get(id).rotation.push({ f: fr.f, v: ch.rotation });
                near.set(id, ch.rotation);
            }
        }
        const height = this._previzRigHeight(modelId);
        let keys = 0;
        for (const c of ctrls) {
            const s = samples.get(c.id);
            for (const prop of ["position", "rotation"]) {
                if (!s[prop].length) continue;
                const tol = prop === "rotation" ? tolerance : tolerance * 0.002 * height;
                // A bone that only turns: its position stays at rest, no keys for it.
                if (prop === "position" && c.control.type === "fk"
                    && s[prop].every((k) => Math.abs(k.v[0]) + Math.abs(k.v[1]) + Math.abs(k.v[2]) < 1e-4 * height)) continue;
                for (const k of R.reduceKeys(s[prop], tol)) {
                    // Solved through the layers, so the stack shows the pose
                    // whatever layer (and weight) is being keyed.
                    S.keyPose(scene, c, prop, k.f, k.v, "linear");
                    keys++;
                }
            }
            if (c.control.type === "ik") {
                S.keyPose(scene, c, "ikfk", lo, ikfk, "hold");
                if (hi > lo) S.keyPose(scene, c, "ikfk", hi, ikfk, "hold");
            }
        }
        this.previzChanged();
        return keys;
    },

    _previzRigHeight(modelId) {
        const skel = this._previzRigSkeletonCache(modelId);
        if (!skel) return 1;
        let lo = Infinity, hi = -Infinity;
        for (const b of skel.bones) { lo = Math.min(lo, b.world[13]); hi = Math.max(hi, b.world[13]); }
        return Math.max(1e-3, hi - lo);
    },

    _previzRigSkeletonCache(modelId) {
        if (!this._rigSkelCache) this._rigSkelCache = new Map();
        if (!this._rigSkelCache.has(modelId)) {
            const s = this._modelView().rigSkeleton && this._modelView().rigSkeleton(modelId);
            if (!s) return null;
            this._rigSkelCache.set(modelId, s);
        }
        return this._rigSkelCache.get(modelId);
    },

    /**
     * The model's own clip (the animation in its file), baked onto its
     * controls over the shot, so it can be edited key by key.
     */
    previzRigBakeClip(modelId = this.previzRigModelOf()) {
        const scene = this.previzScene();
        const view = this._modelView();
        const e = view._entries.get(modelId);
        if (!e || !e.mixer || !e.clips || !e.clips.length) { notice("info", "This character has no animation of its own to bake."); return 0; }
        if (!R.isRigged(scene, modelId)) { notice("info", "Rig the character first (Rig → Add controls)."); return 0; }
        const fps = scene.fps || 24;
        const frames = [];
        const last = Math.min(scene.length - 1, Math.ceil(e.clips[0].duration * fps));
        const inv = view._rigModelInverse(e);
        const { THREE } = view.libs;
        const m = new THREE.Matrix4();
        for (let f = 0; f <= last; f++) {
            e.mixer.setTime(f / fps);
            e.object.updateMatrixWorld(true);
            const pose = new Map();
            for (const name of e.boneOrder) pose.set(name, m.multiplyMatrices(inv, e.bones.get(name).matrixWorld).toArray());
            frames.push({ f, pose });
        }
        const n = this.previzRigBakePoses(modelId, frames, { label: "bake clip" });
        notice("info", `Baked ${frames.length} frames of the clip onto the controls (${n} keys).`);
        return n;
    },

    /**
     * The Rig menu (`which` "rig": building the character) or the Animation
     * menu ("anim": moving it), under the 3D panel's two buttons. One list of
     * entries is made, the extras splice theirs in, and RIG_MENUS sorts them
     * into the two; null shows them all, as one menu.
     */
    _previzToggleRigMenu(anchor, which = null) {
        if (this._previzAddMenu) { this._previzCloseAddMenu(); return; }
        const entries = this._previzRigMenuEntries(anchor);
        const a = anchor.getBoundingClientRect();
        this._previzOpenMenu(which ? rigMenuOf(entries, which) : entries, a.left, a.bottom + 2, anchor);
    },

    /** Every Rig / Animation entry, enabled or not; `rigMenuOf` sorts them into menus. */
    _previzRigMenuEntries(anchor = null) {
        const scene = this.previzScene();
        // Nothing of a character selected: the scene's only character (or only rigged one) is meant.
        const models = scene.items.filter((it) => it.kind === "model");
        const riggedModels = models.filter((m) => R.isRigged(scene, m.id));
        const modelId = this.previzRigModelOf()
            || (models.length === 1 ? models[0].id : riggedModels.length === 1 ? riggedModels[0].id : null);
        const model = modelId && S.itemById(scene, modelId);
        const rigged = !!(modelId && R.isRigged(scene, modelId));
        const bones = !!(modelId && this.previzHasSkeleton(modelId));
        const sel = S.itemById(scene, this._previzSelection);
        const ik = sel && this._previzRigIkFor(sel.id);
        // Why an AI motion entry is off, said when it is clicked (not "Not for what is selected").
        const aiWhy = (rigNeed = null) => (!model ? "Select a character first (a model with a skeleton)."
            : !bones ? `${model.name} has no skeleton yet: Rig › Auto-rig… first.`
            : !rigged && rigNeed ? `${model.name} ${rigNeed}.` : undefined);
        // Keyed frames on the controls: the in-between needs one at or before the playhead and
        // one after it, a restyle needs motion (two keyed frames or more).
        const keyed = rigged && this.previzRigKeyedFrames ? this.previzRigKeyedFrames(modelId) : [];
        const now = Math.round(this.currentFrame || 0);
        const between = keyed.some((f) => f <= now) && keyed.some((f) => f > now);
        const anyKimodo = !modelId && !!(this.previzKimodoCharacters && this.previzKimodoCharacters("text").length);
        const entries = [
            { label: model ? `Add controls to ${model.name}` : "Add controls", disabled: !bones,
              run: () => this.previzRigCharacter(modelId) },
            { label: "Add FK controls only", disabled: !bones, run: () => this.previzRigCharacter(modelId, { humanoid: false }) },
            { label: "Car auto-rig…", disabled: sel?.kind !== "model", title: "Select an imported car model.",
              run: () => driveDialog(this, sel, true) },
            { label: "Motion path…", disabled: !sel, title: "Select an object to animate.",
              run: () => driveDialog(this, sel, false) },
            { label: "Auto-rig…", disabled: !model,
              run: () => this.previzAutoRigDialog && this.previzAutoRigDialog(modelId) },
            { label: "Install AI rigging / motion models…", run: () => this.previzRigInstallDialog && this.previzRigInstallDialog() },
            { label: "Log Monitor…", run: () => openLatestInstallLog({ host: this.container }) },
            { label: "Remove rig", disabled: !rigged, run: () => this.previzRemoveRig(modelId) },
            "-",
            { label: "Select all controls", disabled: !rigged, run: () => this.previzRigSelectControls(modelId) },
            { label: "Key all controls", disabled: !rigged, run: () => this.previzRigKeyAll(modelId) },
            { label: "Rest pose", disabled: !rigged, run: () => this.previzRigToRest(modelId) },
            { label: "Mirror pose", disabled: !rigged || !sel || sel.kind !== "control", run: () => this.previzRigMirrorPose() },
            { label: ik ? (S.currentValue(this.previzScene(), ik, "ikfk", Math.round(this.currentFrame || 0)) >= 0.5 ? "Switch limb to FK" : "Switch limb to IK") : "Switch limb IK / FK",
              disabled: !ik, run: () => this.previzRigSwitchIkFk(sel.id) },
            { label: "Bake file's animation to controls", disabled: !rigged, run: () => this.previzRigBakeClip(modelId) },
            "-",
            // Off until it can run: keyed poses on the controls before and after the playhead.
            { label: "AI in-between…", disabled: !rigged || !between,
              title: aiWhy("needs keyed poses on its controls: Rig › Add controls, key two poses")
                  || (between ? undefined : "Put the playhead between two keyed poses of the character."),
              run: () => this.previzMotionDialog && this.previzMotionDialog(modelId, "inbetween") },
            // A character with a skeleton but no controls yet (an imported FBX) gets them first, then the dialog.
            // With nothing selected and several characters, the dialog's Character list picks one.
            { label: "Generate motion from text…", disabled: !bones && !anyKimodo, title: bones || !anyKimodo ? aiWhy() : undefined,
              run: async () => (bones ? (await this.previzRigEnsure(modelId)) : true) && this.previzMotionDialog
                  && this.previzMotionDialog(bones ? modelId : null, "text") },
            { label: "Clean up feet", disabled: !rigged, run: () => this.previzRigCleanFeet && this.previzRigCleanFeet(modelId) },
            ...(this.previzRigAIEntries ? this.previzRigAIEntries(modelId, { rigged, model, bones, aiWhy, keyed }) : []),
            "-",
            { label: "Add motion from file…", disabled: !bones, run: () => this.previzAddMotionDialog && this.previzAddMotionDialog(modelId) },
            { label: "Export FBX…", disabled: !bones, run: () => this.previzExportCharacter && this.previzExportCharacter(modelId, "fbx") },
            { label: "Export USD…", disabled: !bones, run: () => this.previzExportCharacter && this.previzExportCharacter(modelId, "usd") },
            { label: "Export Alembic…", disabled: !model, run: () => this.previzExportCharacter && this.previzExportCharacter(modelId, "abc") },
        ];
        // Poses, spaces, set-driven keys, attributes, facial controls (imageViewer_previzRigExtras.js).
        if (this._previzRigMenuExtras) this._previzRigMenuExtras(entries, { modelId, model, rigged, bones, sel, ik, anchor });
        // A greyed-out entry says why when hovered.
        const why = !model ? "Select a character (a model, its rig or one of its controls) first."
            : !rigged ? `${model.name} has no controls yet: Add controls (or Auto-rig) first.` : "";
        for (const e of entries) {
            if (e && e.disabled && !e.title) {
                e.title = !bones && /controls|Export FBX/.test(e.label) && model
                    ? `${model.name} has no skeleton: Auto-rig it first.`
                    : e.label === "Mirror pose" && rigged ? "Select a control to mirror."
                    : /limb/.test(e.label) && rigged ? "Select an arm or leg control." : why;
            }
        }
        return entries;
    },
};

/**
 * Which entry goes into which menu, group by group (a separator between
 * groups), in the order shown. An entry no pattern names goes to the end of
 * the Animation menu, so nothing new is lost.
 */
const RIG_MENUS = {
    rig: [
        [/^Install AI rigging/],
        [/^Add controls/, /^Add FK controls/, /^Auto-rig/, /^Remove rig/],
        [/^Car auto-rig/, /^Motion path/],
        [/^Set Driven Key/, /^Add attribute/, /facial controls$/],
    ],
    anim: [
        [/^Select all controls/, /^Key all controls/, /^Rest pose/, /^Pose…/, /^Mirror pose/, /^Flip pose/,
         /^Copy pose/, /^Paste pose/, /^Pose library/],
        [/^Switch limb/, /^Match (FK|IK) to/, /^Space…/],
        [/^AI in-between/, /^Generate motion from text/, /^Restyle motion/, /^Motion from video/,
         /^Lip sync/, /^Clean up feet/],
        [/^Key all blendshapes/, /^Reset blendshapes/],
        [/^Add motion from file/, /^Bake file's animation/],
    ],
    // The character's FBX / USD / Alembic exports live in the menu bar's File menu.
    file: [[/^Export /]],
};

export function rigMenuOf(entries, which) {
    const items = entries.filter((e) => e && e !== "-" && e.label);
    const placed = new Set();
    const groupsOf = (key) => RIG_MENUS[key].map((group) => {
        const out = [];
        for (const re of group) for (const e of items) if (!placed.has(e) && re.test(e.label)) { placed.add(e); out.push(e); }
        return out;
    });
    const rig = groupsOf("rig");
    const anim = groupsOf("anim");
    const file = groupsOf("file");
    const rest = items.filter((e) => !placed.has(e));
    if (rest.length) anim.push(rest);
    const out = [];
    for (const g of which === "rig" ? rig : which === "file" ? file : anim) {
        if (!g.length) continue;
        if (out.length) out.push("-");
        out.push(...g);
    }
    return out;
}

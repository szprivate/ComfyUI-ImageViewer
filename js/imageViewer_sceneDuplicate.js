// imageViewer_sceneDuplicate.js
// Duplicating and grouping in the 3D space, as plain data (no three.js, no DOM),
// so it runs under plain node (tests/test_scene_duplicate.mjs).
//
// What is copied is a BRANCH: an item and everything under it. Several selected
// items give one branch each, except an item already inside another selected
// one (its parent brings it). A rig's controls and its rig group stand for their
// character: copying one control alone would leave two sets of controls driving
// one skeleton, so the whole character (the model, its rig, its controls) is
// copied or grouped instead.
//
// Inside a copy every id that names something in the same branch is renamed to
// its copy: parents, a rig's `rig.model` / `control.model`, constraint targets,
// the "cw:<constraint>:<target>" weight channels. Ids that name something
// outside the branch are left alone, so a copy constrained to a locator stays
// constrained to the same locator. A copy goes on the display layers its
// original is on.
import * as S from "./imageViewer_scene3d.js";

/** The character an item stands for: a rig control or rig group -> its model, else itself. */
export function characterOf(scene, id) {
    for (let it = S.itemById(scene, id); it; it = it.parent ? S.itemById(scene, it.parent) : null) {
        if (it.kind === "control" && it.control && it.control.model) return it.control.model;
        if (it.kind === "group" && it.rig && it.rig.model) return it.rig.model;
    }
    return id;
}

/**
 * The top items of a selection: controls taken to their character, ids that
 * name nothing dropped, and anything with a selected ancestor left out (it
 * comes along with that ancestor). Order kept, no repeats.
 */
export function selectionTops(scene, ids) {
    const mapped = [];
    for (const id of ids || []) {
        const one = characterOf(scene, id);
        if (S.itemById(scene, one) && !mapped.includes(one)) mapped.push(one);
    }
    const chosen = new Set(mapped);
    return mapped.filter((id) => {
        for (let it = S.itemById(scene, id); it && it.parent; it = S.itemById(scene, it.parent)) {
            if (chosen.has(it.parent)) return false;
        }
        return true;
    });
}

/** Every string in `value` (keys too) naming an id of `map` - alone or as a ":"-part - renamed. */
export function renameIds(value, map) {
    const one = (s) => {
        if (map.has(s)) return map.get(s);
        if (!s.includes(":")) return s;
        return s.split(":").map((p) => (map.has(p) ? map.get(p) : p)).join(":");
    };
    if (typeof value === "string") return one(value);
    if (Array.isArray(value)) return value.map((v) => renameIds(v, map));
    if (value && typeof value === "object") {
        const out = {};
        for (const [k, v] of Object.entries(value)) out[one(k)] = renameIds(v, map);
        return out;
    }
    return value;
}

function _prefix(kind) {
    return kind === "camera" ? "c" : kind === "group" ? "g" : kind === "control" ? "k" : "m";
}

/**
 * Copy the branches under `ids` (see selectionTops) into the scene. Each copy
 * is placed right after its original's branch, keeps the original's parent
 * and transform, gets a unique name and joins its original's display layers.
 *
 * Answers { tops: [copy ids, one per branch, in order], map: Map(old id -> new id),
 *           from: [the original top ids] }.
 */
export function duplicateBranches(scene, ids, { newId = S.newId } = {}) {
    const tops = selectionTops(scene, ids);
    const map = new Map();
    const copyTops = [];
    for (const topId of tops) {
        const top = S.itemById(scene, topId);
        const branch = [top, ...S.descendantsOf(scene, topId)];
        const local = new Map();
        for (const src of branch) local.set(src.id, newId(_prefix(src.kind)));
        const copies = branch.map((src) => {
            const copy = renameIds(JSON.parse(JSON.stringify(src)), local);
            // A copy of a referenced item is the shot's own.
            delete copy.ref;
            copy.id = local.get(src.id);
            copy.name = S.uniqueName(scene, src.name);
            // Names are taken as they are made, so two copies of "Box" are "Box 2" and "Box 3".
            scene.items.push({ id: `__name_${copy.id}`, name: copy.name, _tmp: true });
            return copy;
        });
        // The top keeps the parent its original had (outside the branch).
        copies[0].parent = top.parent || null;
        scene.items = scene.items.filter((it) => !it._tmp);
        const after = Math.max(...branch.map((b) => scene.items.indexOf(b)));
        scene.items.splice(after + 1, 0, ...copies);
        for (const [a, b] of local) map.set(a, b);
        copyTops.push(copies[0].id);
    }
    // On the same display layers as their originals (selection sets are left as they are).
    for (const layer of scene.displayLayers || []) {
        const add = (layer.members || []).filter((id) => map.has(id)).map((id) => map.get(id));
        if (add.length) layer.members = [...layer.members, ...add];
    }
    return { tops: copyTops, map, from: tops };
}

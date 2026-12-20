// The Rig menu and animate_scene use the same validated, undoable edits.
import * as S from "./imageViewer_scene3d.js";
import { headings, carParts, detectWheels, validCar, pathKeys, recordDrive, driveDefaults } from "./imageViewer_car.js";

export function pathTarget(scene,item) {
    if (!item.carRig?.target) return item;
    if (item.carRig.take) throw Error("Switch the car to live follow or select the locator to edit its path.");
    const locator = S.itemById(scene,item.carRig.target);
    return S.isLocator(locator) && locator.parent === item.parent ? locator : item;
}

export function bakePath(panel,scene,item,points,a,b,forward) {
    if (S.activeLayerOf(scene)) throw Error("Switch to the base animation layer first.");
    if (!Array.isArray(points) || !points.every(Array.isArray)) throw Error("Supply XYZ points.");
    if (b > scene.length-1) throw Error("Last frame is "+(scene.length-1)+".");
    if (forward !== "" && !Object.hasOwn(headings,forward)) throw Error("Invalid forward axis.");
    const tracks = pathKeys(points,a,b,forward,S.evaluate(item,a).rotation);
    if (S.lockedChannels(item).some(k => Object.hasOwn(tracks,k.split(".")[0]))) throw Error("Unlock the affected channels first.");
    panel.previzSnapshot("Motion path");
    for (const [prop,keys] of Object.entries(tracks))
        S.setTrack(item,prop,(item.tracks[prop] || []).filter(k => k.f<a || k.f>b).concat(keys));
    return { item:item.name, id:item.id, from:a, to:b, frames:b-a+1, channels:Object.keys(tracks) };
}

export function applyCar(panel,scene,item,rig,target,capture) {
    if (!validCar(rig)) throw Error("Choose four distinct parts without overlapping groups.");
    let locator;
    if (target === "new") {
        locator = S.makeLocatorItem(S.uniqueName(scene,item.name+" target"));
        locator.parent = item.parent;
        locator.position = item.position.slice();
        locator.tracks.position = structuredClone(item.tracks.position || []);
    } else if (target) {
        locator = S.itemById(scene,target);
        if (!S.isLocator(locator) || locator.parent !== item.parent)
            throw Error("Choose a locator under the same parent as the car.");
    }
    if (locator) rig.target = locator.id;
    if (capture) {
        if (!locator) throw Error("Choose a locator to record.");
        rig.take = recordDrive(scene,{...item,carRig:rig},locator,f => S.evaluateIn(scene,locator,f).position);
    }
    panel.previzSnapshot(capture ? "Record car take" : "Car auto-rig");
    if (target === "new") scene.items.push(locator);
    item.carRig = rig;
}

export function removeCar(panel,item) {
    panel.previzSnapshot("Remove car rig");
    delete item.carRig;
}

function model(panel,scene,a) {
    const it = panel._asaItem(scene,a.item);
    if (it.kind !== "model") throw Error("Choose an imported car model.");
    return it;
}

function setup(panel,item,forward) {
    const view = panel._modelView(), e = view._entries.get(item.id);
    if (!e?.object) throw Error("Wait for the car model to load.");
    if (!Object.hasOwn(headings,forward)) throw Error("Invalid forward axis.");
    const parts = carParts(e.object);
    return { parts, detected:detectWheels(view.libs.THREE,parts,view._bodyOf(e),forward) };
}

const optionName = k => k.replace(/[A-Z]/g,c => "_"+c.toLowerCase());

function report(scene,it) {
    const r = it.carRig;
    const out = { item:it.name, id:it.id, rigged:!!r };
    if (!r) return out;
    const target = S.itemById(scene,r.target);
    Object.assign(out,{ forward:r.forward, wheels:r.nodes, terrain:r.terrain || "off",
        target:r.target || "off", target_name:target?.name, recorded_frames:r.take?.length || 0 });
    if (r.target) for (const k of Object.keys(driveDefaults)) out[optionName(k)] = r[k];
    return out;
}

export const DriveAgentActions = {
    _asa_car_info(scene,a) {
        const it = model(this,scene,a);
        const forward = a.forward ?? it.carRig?.forward ?? "+Z";
        const { parts, detected } = setup(this,it,forward);
        return { ...report(scene,it), detection_axis:forward, detected:Array.from({length:4},(_,i) => detected[i] ?? null),
            parts:Array.from(parts,([id,o]) => ({id,name:o.name || o.type})),
            locators:scene.items.filter(o => S.isLocator(o) && o.parent === it.parent).map(({id,name}) => ({id,name})),
            terrains:scene.items.filter(o => o.kind === "terrain").map(({id,name}) => ({id,name})) };
    },

    async _asa_car_rig(scene,a) {
        const it = model(this,scene,a), old = it.carRig;
        if (old?.take && a.live !== true) throw Error("Set live:true to discard the recorded take and edit the rig.");
        const forward = a.forward ?? old?.forward ?? "+Z";
        const { parts, detected } = setup(this,it,forward);
        const nodes = a.wheels ?? old?.nodes ?? detected;
        const rig = { forward, nodes };
        if (!validCar(rig) || Array.from(nodes).some(id => !parts.has(id)))
            throw Error("Use car_info and supply wheels as four part IDs in front-left, front-right, rear-left, rear-right order.");
        const terrain = a.terrain ?? old?.terrain ?? (!old && scene.items.some(o => o.kind === "terrain") ? "auto" : "off");
        if (terrain === "auto") rig.terrain = terrain;
        else if (terrain !== "off") {
            const land = this._asaItem(scene,terrain,"terrain");
            if (land.kind !== "terrain") throw Error("Choose a terrain item.");
            rig.terrain = land.id;
        }
        let target = a.target ?? old?.target ?? "off";
        if (target === "off") target = null;
        else if (target !== "new") target = this._asaItem(scene,target,"locator").id;
        for (const [k,v] of Object.entries(driveDefaults)) {
            const key = optionName(k);
            if (a[key] !== undefined && !target) throw Error(key+" requires a locator target.");
            const value = a[key] ?? old?.[k] ?? v;
            if (!Number.isFinite(value) || value < 0 || value > 100) throw Error(key+" must be 0–100.");
            if (target) rig[k] = value;
        }
        applyCar(this,scene,it,rig,target,false);
        await this.previzChanged({reload:true});
        return report(scene,it);
    },

    async _asa_car_record(scene,a) {
        const it = model(this,scene,a);
        if (!it.carRig?.target) throw Error("Use car_rig with a locator target first.");
        const { take, ...rig } = it.carRig;
        applyCar(this,scene,it,rig,rig.target,true);
        await this.previzChanged({reload:true});
        return report(scene,it);
    },

    async _asa_car_remove(scene,a) {
        const it = model(this,scene,a);
        if (!it.carRig) throw Error("This model has no car rig.");
        removeCar(this,it);
        await this.previzChanged({reload:true});
        return report(scene,it);
    },

    async _asa_motion_path(scene,a) {
        const it = pathTarget(scene,this._asaItem(scene,a.item));
        const forward = a.forward === "keep" ? "" : a.forward ?? it.carRig?.forward ?? (it.kind === "camera" ? "-Z" : "");
        const out = bakePath(this,scene,it,a.points,a.from ?? 0,a.to ?? scene.length-1,forward);
        await this.previzChanged({reload:true});
        return out;
    },
};

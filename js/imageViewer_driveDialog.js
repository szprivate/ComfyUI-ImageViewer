import * as S from "./imageViewer_scene3d.js";
import { headings, carParts, detectWheels, validCar, pathKeys, recordDrive, driveDefaults } from "./imageViewer_car.js";
import { notice } from "./imageViewer_exportUI.js";

export function driveDialog(panel, item, car) {
    const scene = panel.previzScene(), view = panel._modelView();
    if (!car && item.carRig?.target) {
        const locator = S.itemById(scene,item.carRig.target);
        if (item.carRig.take) return notice("info","Switch the car to live follow or select the locator to edit its path.");
        if (S.isLocator(locator) && locator.parent === item.parent) item = locator;
    }
    const entry = view._entries.get(item.id);
    if (car && !entry?.object) return notice("warn","Wait for the car model to load.");
    const doc = panel.container.ownerDocument;
    const dialog = doc.createElement("dialog");
    dialog.style.cssText = "width:380px;max-width:85vw;background:#25262a;color:#eee;border:1px solid #666;border-radius:10px;padding:20px;font:14px/1.45 system-ui;color-scheme:dark";
    const add = (tag,text,parent=dialog) => {
        const node = doc.createElement(tag);
        node.textContent = text;
        parent.append(node);
        return node;
    };
    const field = (label,tag,value,options) => {
        const row = add("label",label);
        row.style.cssText = "display:grid;grid-template-columns:110px 1fr;align-items:center;margin:9px 0";
        const input = add(tag,"",row);
        input.style.cssText = "min-width:0;padding:6px;border-radius:4px;background:#17181b;color:white;border:1px solid #555";
        if (options) for (const [id,name] of options) add("option",name,input).value = id;
        input.value = value;
        return input;
    };
    add("strong",(car ? "Car auto-rig" : "Motion path")+" · "+item.name);
    const axes = Object.keys(headings).map(k => [k,k]);
    let apply, remove, record, recordButton;
    if (car) {
        add("p","Choose four separate rigid wheels. Left and right are from the driver’s seat. Use car keys or follow a locator under the same parent.");
        const forward = field("Car faces","select",item.carRig?.forward || "+Z",axes);
        const parts = carParts(entry.object);
        const choices = [["","Choose a part…"], ...Array.from(parts,([id,o]) => [id,(o.name || o.type)+" · "+id])];
        const fields = ["Front left","Front right","Rear left","Rear right"].map(label => field(label,"select","",choices));
        function detect(ids) {
            ids ||= detectWheels(view.libs.THREE,parts,view._bodyOf(entry),forward.value);
            fields.forEach((f,i) => f.value = ids[i] || "");
        }
        detect(item.carRig?.nodes);
        forward.onchange = () => detect();
        const locators = scene.items.filter(o => S.isLocator(o) && o.parent === item.parent);
        const current = item.carRig;
        const target = field("Follow target","select",current?.target || "",
            [["","Car keys"],["new","Create locator from car keys"],...locators.map(o => [o.id,o.name])]);
        const terrains = scene.items.filter(o => o.kind === "terrain");
        const terrain = field("Terrain contact","select",current?.terrain || (!current && terrains.length ? "auto" : ""),
            [["","Off"],["auto","Auto · visible walkable terrains"],...terrains.map(o => [o.id,o.name])]);
        const settings = add("div","");
        const controls = {};
        const advanced = add("details","");
        add("summary","Steering and axle settings",advanced).style.cursor = "pointer";
        const labels = { follow:"Follow stiffness", drift:"Drift", suspension:"Suspension stiffness",
            steering:"Steering response", frontSpring:"Front stiffness", rearSpring:"Rear stiffness",
            frontDamping:"Front damping", rearDamping:"Rear damping" };
        for (const [k,v] of Object.entries(driveDefaults)) {
            const label = labels[k];
            const slider = field(label,"input",current?.[k] ?? v);
            slider.type = "range";
            slider.min = 0;
            slider.max = 100;
            const row = slider.parentElement;
            row.style.gridTemplateColumns = "145px 1fr 38px";
            (["follow","drift","suspension"].includes(k) ? settings : advanced).append(row);
            const output = add("output","",row);
            slider.oninput = () => output.value = slider.value+"%";
            slider.oninput();
            controls[k] = slider;
        }
        add("small","Softer follow increases lag. Drift carries momentum through turns. Softer suspension increases bounce and lean.",settings);
        add("small","Axle stiffness adjusts the main spring setting. 50% is neutral. Higher damping settles bounce faster.",advanced);
        settings.append(advanced);
        const status = add("p","");
        if (current?.take) status.textContent = "Playing recorded take. Apply rig to return to live motion.";
        else if (current?.target && !target.value) status.textContent = "Target unavailable. Using car keys.";
        target.onchange = () => {
            settings.hidden = !target.value;
            if (recordButton) recordButton.hidden = !target.value;
        };
        target.onchange();
        apply = (capture = false) => {
            const rig = { forward: forward.value, nodes: fields.map(f => f.value) };
            if (terrain.value) rig.terrain = terrain.value;
            if (!validCar(rig)) throw Error("Choose four distinct parts without overlapping groups.");
            let locator = locators.find(o => o.id === target.value);
            if (target.value === "new") {
                locator = S.makeLocatorItem(S.uniqueName(scene,item.name+" target"));
                locator.parent = item.parent;
                locator.position = item.position.slice();
                locator.tracks.position = structuredClone(item.tracks.position || []);
            }
            if (locator) {
                rig.target = locator.id;
                for (const [k,input] of Object.entries(controls)) rig[k] = input.valueAsNumber;
            }
            if (capture) {
                if (!locator) throw Error("Choose a locator to record.");
                rig.take = recordDrive(scene,{...item,carRig:rig},locator,f => S.evaluateIn(scene,locator,f).position);
            }
            panel.previzSnapshot(capture ? "Record car take" : "Car auto-rig");
            if (target.value === "new") scene.items.push(locator);
            item.carRig = rig;
        };
        record = () => apply(true);
        if (item.carRig) remove = () => { panel.previzSnapshot("Remove car rig"); delete item.carRig; };
    } else {
        const last = scene.length-1, first = Math.max(0,Math.min(last-1,Math.round(panel.currentFrame || 0)));
        const at = S.evaluate(item,first), [x,y,z] = at.position;
        const start = field("Start frame","input",first), end = field("End frame","input",last);
        start.type = end.type = "number";
        const forward = field("Face travel","select",item.carRig?.forward || (item.kind === "camera" ? "-Z" : ""),[["","Keep rotation"],...axes]);
        const points = field("XYZ points","textarea",[[x,y,z],[x,y,z+5],[x+5,y,z+10]].map(p => p.join(" ")).join("\n"));
        points.rows = 5;
        const preview = add("canvas","");
        preview.width = 360;
        preview.height = 120;
        preview.style.cssText = "width:100%;background:#191a1e;border-radius:5px";
        const read = () => points.value.trim().split(/\n+/).map(line => line.trim().split(/[ ,\t]+/).map(Number));
        points.oninput = () => {
            const ctx = preview.getContext("2d");
            ctx.clearRect(0,0,360,120);
            try {
                const pts = read(), keys = pathKeys(pts,0,150,"",at.rotation).position;
                const xs = keys.map(k => k.v[0]), zs = keys.map(k => k.v[2]);
                const l = Math.min(...xs), r = Math.max(...xs), b = Math.min(...zs), t = Math.max(...zs);
                const scale = Math.min(330/(r-l),94/(t-b),1e6);
                const project = ([x,,z]) => [180+(x-(l+r)/2)*scale,60-(z-(b+t)/2)*scale];
                ctx.strokeStyle = "#69bcff";
                ctx.beginPath();
                keys.forEach(k => ctx.lineTo(...project(k.v)));
                ctx.stroke();
                pts.forEach((p,i) => {
                    ctx.fillStyle = i ? "#fff" : "#7ee1a2";
                    ctx.beginPath(); ctx.arc(...project(p),3,0,7); ctx.fill();
                });
            } catch { /* Show the validation message on Apply. */ }
        };
        points.oninput();
        add("p","One parent-space XYZ point per line. Preview shows +Z up and the start in green. Apply replaces base position keys in range, plus rotation keys if facing travel.");
        apply = () => {
            if (S.activeLayerOf(scene)) throw Error("Switch to the base animation layer first.");
            const a = start.valueAsNumber, b = end.valueAsNumber;
            if (b > last) throw Error("Last frame is "+last+".");
            const tracks = pathKeys(read(),a,b,forward.value,S.evaluate(item,a).rotation);
            if (S.lockedChannels(item).some(k => Object.hasOwn(tracks,k.split(".")[0]))) throw Error("Unlock the affected channels first.");
            panel.previzSnapshot("Motion path");
            for (const [prop,keys] of Object.entries(tracks))
                S.setTrack(item,prop,(item.tracks[prop] || []).filter(k => k.f<a || k.f>b).concat(keys));
        };
    }
    const error = add("div","");
    error.style.color = "#ffad91";
    const actions = add("div","");
    actions.style.cssText = "display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:12px";
    function button(label,fn) {
        const btn = add("button",label,actions);
        btn.style.cssText = "padding:7px 12px;cursor:pointer;border:0;border-radius:5px;color:white;background:"+(fn===apply?"#326da5":"#464950");
        btn.onclick = () => {
            try {
                if (fn) fn();
                dialog.close();
                if (fn) panel.previzChanged({ reload:true });
            } catch (e) { error.textContent = e.message; }
        };
        return btn;
    }
    if (remove) button("Remove rig",remove);
    button("Cancel");
    if (record) {
        recordButton = button("Record take",record);
        recordButton.hidden = !item.carRig?.target;
    }
    button(car ? "Apply rig" : "Bake path",apply);
    dialog.onclose = () => dialog.remove();
    dialog.onkeydown = e => e.stopPropagation();
    panel.container.append(dialog);
    dialog.showModal();
}

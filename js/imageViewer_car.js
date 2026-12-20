// Y up. Heading is measured clockwise from +Z towards +X.
export const headings = { "+Z": 0, "+X": 90, "-Z": 180, "-X": -90 };
const rad = Math.PI / 180;
const wrap = a => a - 360 * Math.round(a / 360);
const delta = (a, b) => b.map((x, i) => x - a[i]);

// Sample a Catmull-Rom spline by cumulative length so closely spaced
// waypoints don't slow the shot down.
export function pathKeys(points, start, end, forward, rotation) {
    if (points.length < 2 || points.some(p => p.length !== 3 || !p.every(Number.isFinite)))
        throw Error("Enter at least two XYZ points, one per line.");
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start)
        throw Error("Choose increasing whole frames.");
    const samples = [{ d: 0, p: points[0] }];
    for (let i = 1; i < points.length; i++) {
        const b = points[i-1], c = points[i], a = points[i-2] || b, e = points[i+1] || c;
        if (!Math.hypot(...delta(b,c))) throw Error("Remove consecutive duplicate points.");
        for (let j = 1; j <= 48; j++) {
            const t = j / 48, u = 1 - t;
            const p = b.map((x,k) => x + (c[k]-x)*t*t*(3-2*t)
                + 0.5*t*u*(u*(c[k]-a[k]) - t*(e[k]-x)));
            const last = samples.at(-1);
            const d = last.d + Math.hypot(...delta(last.p,p));
            if (!Number.isFinite(d)) throw Error("Path coordinates are too large.");
            if (d > last.d) samples.push({ d, p });
        }
    }
    const position = [], turns = [];
    let ix = 1, yaw = rotation[1];
    for (let f = start; f <= end; f++) {
        const d = samples.at(-1).d * ((f-start)/(end-start));
        while (samples[ix].d < d) ix++;
        const a = samples[ix-1], b = samples[ix], t = (d-a.d)/(b.d-a.d);

        position.push({ f, v: a.p.map((n,k) => n+(b.p[k]-n)*t), ease: "linear" });
    }
    if (Object.hasOwn(headings, forward)) {
        for (let i = 0; i < position.length; i++) {
            const { f } = position[i];
            const [x,,z] = delta((position[i-1] || position[i]).v, (position[i+1] || position[i]).v);
            if (x || z) yaw += wrap(Math.atan2(x,z)/rad - headings[forward] - yaw);
            turns.push({ f, v: [rotation[0], yaw, rotation[2]], ease: "linear" });
        }
    }
    return { position, ...(turns.length ? { rotation: turns } : {}) };
}

export function validCar(r) {
    return r && Object.hasOwn(headings,r.forward) && Array.isArray(r.nodes) && r.nodes.length === 4
        && r.nodes.every(n => typeof n === "string" && /^\d+(\.\d+)*$/.test(n)
            && !r.nodes.some(m => n.startsWith(m+"."))) && new Set(r.nodes).size === 4;
}

// Child indices survive reload and distinguish duplicate mesh names.
export function carParts(root) {
    const parts = new Map();
    function visit(parent, prefix) {
        parent.children.forEach((obj,i) => {
            const id = prefix + i;
            if (obj.isBone || obj.isSkinnedMesh) return;
            if (obj.isMesh || obj.children.length) parts.set(id,obj);
            visit(obj,id+".");
        });
    }
    visit(root,"");
    return parts;
}

function bounds(T, obj, body) {
    const box = new T.Box3(), inverse = body.matrixWorld.clone().invert();
    obj.traverse(child => {
        if (!child.isMesh) return;
        const g = child.geometry;
        if (!g.boundingBox) g.computeBoundingBox();
        box.union(g.boundingBox.clone().applyMatrix4(inverse.clone().multiply(child.matrixWorld)));
    });
    return box;
}

export function detectWheels(T, parts, body, forward) {
    body.updateWorldMatrix(true,true);
    const candidates = [];
    for (const [id,obj] of parts) {
        if (!/wheel|tyre|tire/i.test(obj.name) || /steer|spare/i.test(obj.name)) continue;
        const box = bounds(T,obj,body);
        if (!box.isEmpty()) candidates.push({ id, center: box.getCenter(new T.Vector3()).applyAxisAngle(new T.Vector3(0,1,0),-headings[forward]*rad),
            size: box.getSize(new T.Vector3()).y });
    }
    if (!candidates.length) return [];
    const mid = new T.Box3().setFromPoints(candidates.map(c => c.center)).getCenter(new T.Vector3());
    const slots = [];
    for (const c of candidates) {
        const i = (c.center.z > mid.z ? 0 : 2) + (c.center.x > mid.x ? 0 : 1);
        if (!slots[i] || slots[i].size < c.size) slots[i] = c;
    }
    return slots.map(c => c.id);
}

export function resetWheels(entry) {
    for (const w of entry.carWheels || []) {
        w.obj.matrix.copy(w.rest);
        w.obj.matrixAutoUpdate = w.auto;
        w.obj.matrixWorldNeedsUpdate = true;
    }
}

// Integrate signed travel from the start, independent of scrub direction.
export function drive(item, frame, at, wheelbase) {
    let distance = 0, steer = 0;
    const keys = item.tracks.position || [];
    const heading = (item.tracks.rotation || []).filter(k => Number.isFinite(k.v?.[1]));
    let j = 0;
    for (let i = 1; i < keys.length; i++) {
        const a = keys[i-1], b = keys[i];
        if (frame < a.f || !Array.isArray(a.v) || !Array.isArray(b.v)) break;
        while (j+1 < heading.length && heading[j+1].f <= a.f) j++;
        const yaw = heading[j]?.v[1] ?? at.rotation[1];
        const angle = (yaw + headings[item.carRig.forward])*rad;
        const [x,y,z] = delta(a.v, frame < b.f ? at.position : b.v);
        const sign = x*Math.sin(angle)+z*Math.cos(angle) < 0 ? -1 : 1;
        distance += sign*Math.hypot(x,y,z);
        const length = Math.hypot(...delta(a.v,b.v));
        const turn = wrap((heading[j+1]?.v[1] ?? yaw)-yaw)*rad;
        steer = length ? Math.atan(sign*wheelbase*turn/length) : 0;
        if (frame < b.f) break;
    }
    if (frame > keys.at(-1)?.f) steer = 0;
    return { distance, steer: Math.max(-0.75,Math.min(0.75,steer)) };
}

export function poseCar(T, entry, body, frame) {
    const { item, object, at } = entry, rig = item.carRig;
    if (!rig || !object) { delete entry.carWheels; return; }
    if (entry.carSource !== object || entry.carSpec !== rig || !entry.carWheels) {
        entry.carSource = object;
        entry.carSpec = rig;
        body.updateWorldMatrix(true,true);
        const parts = carParts(object);
        entry.carWheels = rig.nodes.map(id => {
            const obj = parts.get(id);
            if (!obj) return null;
            const box = bounds(T,obj,body);
            if (box.isEmpty()) return null;
            const center = box.getCenter(new T.Vector3());
            const local = body.matrixWorld.clone().invert().multiply(obj.parent.matrixWorld);
            const pivot = new T.Matrix4().makeTranslation(...center.toArray());
            const toParent = local.invert().multiply(pivot);
            return { obj, center, radius: box.getSize(new T.Vector3()).y/2, rest: obj.matrix.clone(),
                auto: obj.matrixAutoUpdate, toParent, fromParent: toParent.clone().invert().multiply(obj.matrix) };
        });
    }
    const wheels = entry.carWheels;
    if (wheels.some(w => !w?.radius)) return;
    const scale = Math.abs(at.scale[1]) || 1;
    const { distance, steer } = drive(item,frame,at,scale*wheels[0].center.distanceTo(wheels[2].center));
    const angle = headings[rig.forward]*rad;
    const axle = new T.Vector3(Math.cos(angle),0,-Math.sin(angle));
    wheels.forEach((w,i) => {
        w.obj.matrixAutoUpdate = false;
        w.obj.matrix.copy(w.toParent).multiply(new T.Matrix4().makeRotationY(i < 2 ? steer : 0))
            .multiply(new T.Matrix4().makeRotationAxis(axle,distance/(scale*w.radius))).multiply(w.fromParent);
        w.obj.matrixWorldNeedsUpdate = true;
    });
}

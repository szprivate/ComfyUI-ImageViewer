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
    if (entry.carBody) {
        const { obj, rest, auto } = entry.carBody;
        obj.matrix.copy(rest);
        obj.matrixAutoUpdate = auto;
        obj.matrixWorldNeedsUpdate = true;
        delete entry.carBody;
    }
    for (const w of entry.carWheels || []) {
        if (!w) continue;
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

// Ground every hub separately. Fit the chassis to the two axle midpoints
// and the two sides, leaving non-planar height differences to the wheels.
export function terrainContact(T, body, wheels, ground) {
    body.updateWorldMatrix(true,false);
    const world = body.matrixWorld, local = world.clone().invert();
    const up = new T.Vector3().setFromMatrixColumn(world,1).length();
    const hits = wheels.map(w => {
        const hub = w.center.clone().applyMatrix4(world);
        const y = ground(hub.x,hub.z);
        return Number.isFinite(y) ? y + w.radius*up - hub.y : null;
    });
    const found = hits.filter(d => d !== null);
    if (!found.length) return null;
    // At a tile edge, unsupported wheels travel with the supported ones.
    const mean = found.reduce((a,b) => a+b,0)/found.length;
    const vertical = new T.Vector3().setFromMatrixColumn(local,1);
    const offsets = hits.map(d => vertical.clone().multiplyScalar(d ?? mean));
    const shift = offsets.reduce((a,b) => a.add(b),new T.Vector3()).multiplyScalar(.25);
    const [fl,fr,rl,rr] = offsets.map(d => d.y);
    const span = (a,b) => wheels[a].center.distanceTo(wheels[b].center);
    return { offsets, shift,
        pitch:Math.atan2(rl+rr-fl-fr,span(0,2)+span(1,3)),
        roll:Math.atan2(fl+rl-fr-rr,span(0,1)+span(2,3)) };
}

export function poseCar(T, entry, body, frame, ground = null) {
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
            const localToParent = local.invert();
            const toParent = localToParent.clone().multiply(pivot);
            return { obj, localToParent, pivot, center, radius: box.getSize(new T.Vector3()).y/2, rest: obj.matrix.clone(),
                auto: obj.matrixAutoUpdate, toParent, fromParent: toParent.clone().invert().multiply(obj.matrix) };
        });
    }
    const wheels = entry.carWheels;
    if (wheels.some(w => !w?.radius)) return;
    const scale = Math.abs(at.scale[1]) || 1;
    const wheelbase = scale*wheels[0].center.distanceTo(wheels[2].center);
    const sim = at.drive;
    const { distance, steer } = sim
        ? { distance:sim.distance, steer:clamp(Math.atan(sim.curvature*wheelbase),.75) }
        : drive(item,frame,at,wheelbase);
    const angle = headings[rig.forward]*rad;
    const axle = new T.Vector3(Math.cos(angle),0,-Math.sin(angle));
    // Tilt the chassis about the axle midpoint. Undo that transform in each
    // wheel parent's space to keep tire contact independent of body motion.
    let inverse;
    const contact = ground && terrainContact(T,body,wheels,ground);
    if (sim || contact) {
        const center = wheels.reduce((p,w) => p.add(w.center),new T.Vector3()).multiplyScalar(.25);
        const lift = sim ? clamp(sim.lift/scale, wheels[0].radius*.65) : 0;
        const pitch = sim ? clamp(Math.atan2(sim.pitch,wheelbase),.22) : 0;
        const shift = contact?.shift || new T.Vector3();
        const motion = new T.Matrix4().makeTranslation(center.x+shift.x,center.y+lift+shift.y,center.z+shift.z)
            .multiply(new T.Matrix4().makeRotationY(angle))
            .multiply(new T.Matrix4().makeRotationX(pitch+(contact?.pitch || 0)))
            .multiply(new T.Matrix4().makeRotationZ((sim?.roll || 0)+(contact?.roll || 0)))
            .multiply(new T.Matrix4().makeRotationY(-angle))
            .multiply(new T.Matrix4().makeTranslation(-center.x,-center.y,-center.z));
        if (object.matrixAutoUpdate) object.updateMatrix();
        entry.carBody = { obj:object, rest:object.matrix.clone(), auto:object.matrixAutoUpdate };
        object.matrixAutoUpdate = false;
        object.matrix.premultiply(motion);
        object.matrixWorldNeedsUpdate = true;
        inverse = motion.invert();
    }
    wheels.forEach((w,i) => {
        w.obj.matrixAutoUpdate = false;
        if (inverse) {
            w.obj.matrix.copy(w.localToParent).multiply(inverse);
            if (contact) {
                const d = contact.offsets[i];
                w.obj.matrix.multiply(new T.Matrix4().makeTranslation(d.x,d.y,d.z));
            }
            w.obj.matrix.multiply(w.pivot);
            if (contact) w.obj.matrix.multiply(new T.Matrix4().makeRotationY(angle))
                .multiply(new T.Matrix4().makeRotationX(contact.pitch))
                .multiply(new T.Matrix4().makeRotationZ(contact.roll))
                .multiply(new T.Matrix4().makeRotationY(-angle));
        }
        else w.obj.matrix.copy(w.toParent);
        w.obj.matrix.multiply(new T.Matrix4().makeRotationY(i < 2 ? steer : 0))
            .multiply(new T.Matrix4().makeRotationAxis(axle,distance/(scale*w.radius))).multiply(w.fromParent);
        w.obj.matrixWorldNeedsUpdate = true;
    });
}

// Locator dynamics in parent space. Cache whole frames rather than integrating
// from the last displayed pose: playback, random seeks and subframes agree.
const simulations = new WeakMap();
const clamp = (x, limit) => Math.max(-limit, Math.min(limit, x));
export const driveDefaults = {
    follow:65, drift:35, suspension:55, steering:60,
    frontSpring:50, rearSpring:50, frontDamping:50, rearDamping:50,
};

export function readCarRig(raw) {
    if (!validCar(raw)) return null;
    const rig = { forward: raw.forward, nodes: raw.nodes.slice() };
    if (typeof raw.terrain === "string" && raw.terrain) rig.terrain = raw.terrain;
    if (typeof raw.target === "string" && raw.target) {
        rig.target = raw.target;
        if (Array.isArray(raw.take) && raw.take.length &&
            raw.take.every(row => Array.isArray(row) && row.length === 9 && row.every(Number.isFinite)))
            rig.take = raw.take;
        for (const [k,v] of Object.entries(driveDefaults))
            rig[k] = Number.isFinite(raw[k]) ? Math.min(100, Math.max(0,raw[k])) : v;
    }
    return rig;
}

function advance(prev, goal, dt, rig) {
    const s = { ...prev };
    const grip = 1 - rig.drift/100;
    const follow = 3 + rig.follow * .26;
    const spring = 5 + rig.suspension * .24;
    const front = spring*(.5+(rig.frontSpring ?? 50)/100);
    const rear = spring*(.5+(rig.rearSpring ?? 50)/100);
    const frontD = front*(.2+(rig.frontDamping ?? 50)/50);
    const rearD = rear*(.2+(rig.rearDamping ?? 50)/50);
    const steering = 2+(rig.steering ?? 60)*.45;
    const dx = goal[0]-prev.tx, dz = goal[2]-prev.tz;
    const moving = Math.hypot(dx,dz) > 1e-7;
    const aim = moving ? Math.atan2(dx,dz)/rad : prev.aim;
    const steps = Math.max(1, Math.ceil(dt*120)), h = dt/steps;
    for (let i = 1; i <= steps; i++) {
        const t = i/steps;
        // Less grip preserves sideways momentum through a change in heading.
        const yaw = s.yaw*rad, sn = Math.sin(yaw), cs = Math.cos(yaw);
        const slip = cs*s.vx-sn*s.vz;
        const damping = 1.8*follow;
        const ax = follow**2*(prev.tx+dx*t-s.x)-damping*s.vx + cs*slip*follow*(1-grip);
        const az = follow**2*(prev.tz+dz*t-s.z)-damping*s.vz - sn*slip*follow*(1-grip);
        s.vx += ax*h;
        s.vz += az*h;
        s.x += s.vx*h;
        s.z += s.vz*h;
        const speed = Math.hypot(s.vx,s.vz);
        const travel = moving && speed > .001 ? Math.atan2(s.vx,s.vz)/rad : aim;
        const heading = aim + grip*wrap(travel-aim);
        s.yaw += wrap(heading-s.yaw)*(1-Math.exp(-h*steering));
        s.distance += speed*h;
        // Body springs respond to acceleration and road height. Angles in radians.
        const road = prev.ty + (goal[1]-prev.ty)*t;
        const load = clamp(sn*ax+cs*az,40)*.35;
        s.vFront += h*(front**2*(road-s.front)-frontD*s.vFront+load);
        s.vRear += h*(rear**2*(road-s.rear)-rearD*s.vRear-load);
        s.front += h*s.vFront;
        s.rear += h*s.vRear;
        s.y = (s.front+s.rear)/2;
        s.pitch = s.rear-s.front; // height difference, converted using the model's wheelbase
        s.vRoll += h*(clamp(cs*ax-sn*az,40)*.35
            - .5*(front**2+rear**2)*s.roll - .5*(frontD+rearD)*s.vRoll);
        s.roll += h*s.vRoll;
    }
    const ds = s.distance-prev.distance;
    s.curvature = (s.yaw-prev.yaw)*rad/Math.max(.05,ds);
    return Object.assign(s,{ aim, tx:goal[0], ty:goal[1], tz:goal[2] });
}

export function followCar(scene,item,target,frame,at,sample) {
    const rig = item.carRig, fps = Math.max(1,scene.fps || 24);
    const signature = JSON.stringify([rig,item.rotation,target,fps,scene.animLayers,scene.sequencer]);
    let cache = simulations.get(item);
    if (cache?.signature !== signature) {
        const [x,y,z] = sample(0);
        const next = sample(1);
        const yaw = Math.hypot(next[0]-x,next[2]-z) > 1e-7
            ? Math.atan2(next[0]-x,next[2]-z)/rad : item.rotation[1]+headings[rig.forward];
        const initial = { x,y,z, tx:x,ty:y,tz:z, yaw, aim:yaw, vx:0,vz:0,
            front:y,rear:y,vFront:0,vRear:0,pitch:0,roll:0,vRoll:0,distance:0,curvature:0 };
        cache = { signature, frames:[initial] };
        simulations.set(item,cache);
    }
    const frames = cache.frames;
    const f = Math.max(0, Math.min(scene.length-1,frame));
    while (frames.length <= f) frames.push(advance(frames.at(-1),sample(frames.length),1/fps,rig));
    const whole = Math.floor(f);
    const s = f === whole ? frames[whole] : advance(frames[whole],sample(f),(f-whole)/fps,rig);
    return carPose(s,rig,at);
}

function carPose(s,rig,at) {
    return { ...at, position:[s.x,s.ty,s.z], rotation:[at.rotation[0],s.yaw-headings[rig.forward],at.rotation[2]],
        drive:{ distance:s.distance, curvature:s.curvature, lift:s.y-s.ty,
            roll:clamp(s.roll,.3), pitch:s.pitch } };
}

// A take stores the simulated channels only. Scale and model alignment remain editable.
export function recordDrive(scene,item,target,sample) {
    followCar(scene,item,target,scene.length-1,item,sample);
    return simulations.get(item).frames.map(s => [s.x,s.ty,s.z,s.yaw,s.distance,s.curvature,s.y,s.roll,s.pitch]);
}

export function playDrive(rig,frame,at) {
    const f = Math.max(0,Math.min(frame,rig.take.length-1));
    const a = rig.take[Math.floor(f)], b = rig.take[Math.ceil(f)];
    const [x,ty,z,yaw,distance,curvature,y,roll,pitch] = a.map((v,i) => v+(b[i]-v)*(f-Math.floor(f)));
    return carPose({x,ty,z,yaw,distance,curvature,y,roll,pitch},rig,at);
}

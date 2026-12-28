// Sensor coordinates are right-handed, Y up, looking down -Z (WebXR and ARKit).
import { makeCameraItem, uniqueName } from "./imageViewer_scene3d.js";

export function validPose(data) {
    const vector = (a, n, limit) => Array.isArray(a) && a.length === n &&
        a.every(v => Number.isFinite(v) && Math.abs(v) <= limit);
    return vector(data?.p, 3, 10000) && vector(data.q, 4, 1.01) && Math.abs(Math.hypot(...data.q)-1) < .02;
}

export function tracker(T, start) {
    const q = a => new T.Quaternion().fromArray(a).normalize();
    const vec = a => new T.Vector3().fromArray(a);
    const radians = Math.PI/180;
    let origin, align, base, previous = start.rotation, pos = vec(start.position);
    let rotation = new T.Quaternion().setFromEuler(new T.Euler(...previous.map(v=>v*radians)));
    const nearest = (a,i) => a + 360*Math.round((previous[i]-a)/360);
    return {
        // Automatic recalibration keeps the shot. An explicit recenter restores
        // the original mount-local camera pose before sampling a fresh origin.
        reset() { origin = null; },
        recenter() {
            origin = null;
            pos.fromArray(start.position);
            previous = start.rotation.slice();
            rotation.setFromEuler(new T.Euler(...previous.map(v=>v*radians)));
        },
        sample(data, scale, smoothing, locks, dt) {
            if (!validPose(data)) return null;
            if (!origin) {
                origin = vec(data.p);
                base = pos.clone();
                align = rotation.clone().multiply(q(data.q).invert());
            }
            const target = vec(data.p).sub(origin).applyQuaternion(align).multiplyScalar(scale).add(base);
            const alpha = smoothing ? 1-Math.exp(-dt/smoothing) : 1;
            pos.lerp(target, alpha);
            rotation.slerp(align.clone().multiply(q(data.q)), alpha);
            const angles = new T.Euler().setFromQuaternion(rotation, "XYZ").toArray().slice(0,3).map(v=>v/radians);
            // Pick the equivalent XYZ solution closest to the last frame, including across ±90° yaw.
            const options = [angles, [angles[0]+180,180-angles[1],angles[2]+180]].map(a=>a.map(nearest));
            const delta = a => Math.hypot(...a.map((v,i)=>v-previous[i]));
            const result = delta(options[0]) <= delta(options[1]) ? options[0] : options[1];
            for (let i=0;i<3;i++) {
                if (locks[i]) pos.setComponent(i, base.getComponent(i));
                if (locks[3+i]) result[i]=previous[i];
            }
            previous=result;
            rotation.setFromEuler(new T.Euler(...result.map(v=>v*radians)));
            return {position:pos.toArray(), rotation:result};
        },
    };
}

// Resample irregular network arrivals on the shot's frame grid. Times in milliseconds.
export function makeTake(scene, source, samples, first, lens, still=false, lastFrame=Infinity) {
    const initial = samples[0];
    const camera = makeCameraItem(uniqueName(scene, still ? "Virtual camera" : "Take"), {
        position:initial.position.slice(), rotation:initial.rotation.slice(), fov:initial.fov, ...lens,
    });
    for (const k of ["filmback","filmFit","resolution","clip","shift"]) {
        if (source[k] != null) camera[k]=structuredClone(source[k]);
    }
    if (still) return camera;
    const count=Math.min(18000, lastFrame-first+1, 1+Math.round((samples.at(-1).time-initial.time)*scene.fps/1000));
    const tracks = camera.tracks = {position:[], rotation:[], fov:[]};
    let j=0;
    for (let i=0;i<count;i++) {
        const t=initial.time+i*1000/scene.fps;
        while (j+1<samples.length && samples[j+1].time<=t) j++;
        const a=samples[j], b=samples[j+1] || a;
        const w=b===a ? 0 : (t-a.time)/(b.time-a.time);
        const mix=(x,y)=>x+(y-x)*w;
        for (const key of Object.keys(tracks)) {
            const v=key==="fov" ? mix(a.fov,b.fov) : a[key].map((x,k)=>mix(x,b[key][k]));
            tracks[key].push({f:first+i,v,ease:"linear"});
        }
    }
    return camera;
}

// Keep the time left over after a wrap. Sensor packets need not arrive on the
// frame boundary, so interpolate the first pose of each new pass there.
export function splitPasses(session, pose) {
    const {loop,scene} = session;
    const complete=[];
    if (!loop) return complete;
    while (true) {
        const {samples,first}=session;
        const boundary=samples[0].time+(loop.end-first+1)*1000/scene.fps;
        if (!(boundary>samples[0].time && boundary<=pose.time)) break;
        const last=samples.at(-1);
        const t=(boundary-last.time)/(pose.time-last.time);
        const mix=(a,b)=>a+(b-a)*t;
        const next={time:boundary,fov:mix(last.fov,pose.fov)};
        for(const k of ["position","rotation"]) next[k]=last[k].map((v,i)=>mix(v,pose[k][i]));
        samples.push(next);
        complete.push({samples,first});
        session.samples=[next];
        session.first=loop.start;
    }
    return complete;
}

// Pane coordinates are CSS pixels. Copy only the camera gate from the
// drawing buffer, excluding overscan and neighboring panes.
export function viewfinderRect(view, item) {
    const w=view.stage.clientWidth, h=view.stage.clientHeight;
    if (!w || !h) return null;
    const pane=view._paneActiveBox() || {x:0,y:0,w,h};
    if (!pane.w || !pane.h) return null;
    const gate=item ? view._paneGateRect(item,pane.w,pane.h) : {x:0,y:0,w:pane.w,h:pane.h};
    const sx=view.canvas.width/w, sy=view.canvas.height/h;
    return {x:(pane.x+gate.x)*sx,y:(pane.y+gate.y)*sy,
        w:gate.w*sx,h:gate.h*sy,aspect:gate.w/gate.h};
}

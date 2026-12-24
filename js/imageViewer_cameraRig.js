// Rig controls are ordinary scene transforms. Only the operator's local motion
// belongs on the camera, so sibling takes can share the same moving mount.
import * as S from "./imageViewer_scene3d.js";
import { makeTake } from "./imageViewer_vcamData.js";

const rad=Math.PI/180;
const zero=()=>[0,0,0];
export const presets=["Free camera","Follower car","Russian arm","Camera cage","Dolly","Technocrane","Steadicam","Drone","Turntable","Cable cam"];

export function angles(T,q,previous) {
    const a=new T.Euler().setFromQuaternion(q,"XYZ").toArray().slice(0,3).map(v=>v/rad);
    if (!previous) return a;
    const near=v=>v.map((n,i)=>n+360*Math.round((previous[i]-n)/360));
    const distance=v=>Math.hypot(...v.map((n,i)=>n-previous[i]));
    const b=near([a[0]+180,180-a[1],a[2]+180]), c=near(a);
    return distance(b)<distance(c)?b:c;
}

function matrix(T,at) {
    const pivot=new T.Vector3().fromArray(at.pivot||zero());
    const pos=new T.Vector3().fromArray(at.position).add(pivot);
    const q=new T.Quaternion().setFromEuler(new T.Euler(...at.rotation.map(v=>v*rad)));
    return new T.Matrix4().compose(pos,q,new T.Vector3().fromArray(at.scale||[1,1,1]))
        .multiply(new T.Matrix4().makeTranslation(-pivot.x,-pivot.y,-pivot.z));
}

function world(T,scene,item,f) {
    const result=new T.Matrix4();
    for(let node=item;node;node=S.itemById(scene,node.parent))
        result.premultiply(matrix(T,S.evaluateIn(scene,node,f)));
    return result;
}

export function levelPose(T,pose,parent,previous) {
    const q=new T.Quaternion().setFromEuler(new T.Euler(...pose.rotation.map(v=>v*rad)));
    const mount=new T.Quaternion();
    if(parent) parent.decompose(new T.Vector3(),mount,new T.Vector3());
    const e=new T.Euler().setFromQuaternion(q.premultiply(mount),"YXZ");
    e.z=0;
    pose.rotation=angles(T,q.setFromEuler(e).premultiply(mount.invert()),previous);
}

export function buildRig(T,scene,opt) {
    const {type,target,parent,offset,travel,head,lag,length,swing,elevation,aim,fov}=opt;
    const items=[], last=Math.max(1,scene.length-1);
    let mount=parent||null;
    function group(label,position=zero(),rotation=zero()) {
        const g=S.makeGroupItem(S.uniqueName(scene,type+" "+label));
        Object.assign(g,{parent:mount,position,rotation});
        items.push(g);mount=g.id;
        return g;
    }
    function key(g,k,f,v) {
        (g.tracks[k]??=[]).push({f,v,ease:"linear"});
    }
    const orbit=type==="Turntable", follow=type==="Follower car";
    if(follow&&!target) throw Error("Choose a subject to follow.");
    if((follow||aim)&&scene.length>18000) throw Error("Limit sampled rigs to 18,000 frames.");
    if(aim&&!target) throw Error("Choose a subject for the head.");
    if(follow) {
        mount=null;
        const vehicle=group("Follow");
        for(let f=0;f<=last;f++){
            const m=world(T,scene,target,Math.max(0,f-lag*scene.fps));
            const p=new T.Vector3(), q=new T.Quaternion();
            m.decompose(p,q,new T.Vector3());
            key(vehicle,"position",f,p.toArray());
            key(vehicle,"rotation",f,angles(T,q,vehicle.tracks.rotation?.at(-1)?.v));
        }
    }
    if(orbit) {
        const pivot=group("Orbit");
        for(let f=0;f<=last;f++) key(pivot,"rotation",f,[0,360*f/last,0]);
    }
    const platform=group("Platform",offset);
    if(travel.some(Boolean)){
        key(platform,"position",0,offset);
        key(platform,"position",last,offset.map((v,i)=>v+travel[i]));
    }
    if(length || ["Russian arm","Technocrane"].includes(type)){
        group("Swing",zero(),[0,swing,0]);
        group("Elevation",zero(),[elevation,0,0]);
        group("Extension",[0,0,-length]);
    }
    const stage={...scene,items:[...scene.items,...items]};
    if(aim) {
        const base=items.at(-1), pan=group("Subject aim");
        for(let f=0;f<=last;f++){
            const relative=world(T,scene,target,f).premultiply(world(T,stage,base,f).invert());
            const to=new T.Vector3().setFromMatrixPosition(relative);
            const q=new T.Quaternion().setFromRotationMatrix(new T.Matrix4().lookAt(new T.Vector3(),to,new T.Vector3(0,1,0)));
            key(pan,"rotation",f,angles(T,q,pan.tracks.rotation?.at(-1)?.v));
        }
    }
    group("Head",zero(),head);
    items.push(S.makeCameraItem(S.uniqueName(scene,type+" Camera"),{parent:mount,position:zero(),fov}));
    return items;
}

// Sample solved world poses, including constraints and vehicle ground motion.
export function bakeCamera(T,scene,item,view) {
    if(scene.length>18000) throw Error("Limit the bake to 18,000 frames.");
    const samples=[], before=view.sceneFrame;
    try {
        for(let f=0;f<scene.length;f++){
            view.applyFrame(f);
            const {camera,at}=view._entries.get(item.id);
            samples.push({position:camera.position.toArray(),rotation:angles(T,camera.quaternion,samples.at(-1)?.rotation),
                time:f*1000/scene.fps,fov:at.fov});
        }
    } finally {view.applyFrame(before);}
    const result=makeTake(scene,item,samples,0,{focusDistance:item.focusDistance,fStop:item.fStop});
    result.name=S.uniqueName(scene,"Baked "+item.name);
    return result;
}

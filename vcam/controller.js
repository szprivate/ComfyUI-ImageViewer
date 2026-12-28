import {placeMonitor,createLensHud} from "./monitor.js";
import * as T from "./three.module.js";
const $=id=>document.getElementById(id);
const status=text=>$("status").textContent=text;
let ws, xr, settings={}, proxy=[], origin, last=0, motion=false, elevation=0;
const position=new T.Vector3(), orientation=new T.Quaternion(), bias=new T.Quaternion();
const move=[0,0], look=[0,0];
const send=msg=>{ if(ws?.readyState===1 && ws.bufferedAmount<4096) ws.send(JSON.stringify(msg)); };
const root=document.documentElement;
const standalone=matchMedia("(display-mode: standalone)");
function fullState(){
    const active=document.fullscreenElement || document.webkitFullscreenElement;
    $("full").hidden=standalone.matches || !!navigator.standalone;
    $("full").textContent=active?"↙":"⛶";
    $("full").title=active?"Exit full screen":"Full screen";
    $("full").setAttribute("aria-label",$("full").title);
}
document.addEventListener("fullscreenchange",fullState);
document.addEventListener("webkitfullscreenchange",fullState);
fullState();
$("full").onclick=async()=>{
    try {
        if(document.fullscreenElement) return await document.exitFullscreen();
        if(document.webkitFullscreenElement) return await document.webkitExitFullscreen();
        if(document.fullscreenEnabled && root.requestFullscreen) return await root.requestFullscreen();
        if(document.webkitFullscreenEnabled && root.webkitRequestFullscreen) return await root.webkitRequestFullscreen();
    } catch { /* Safari may restrict full screen to video. */ }
    $("install").showModal();
};
let centerTimer;
function centered(){
    clearTimeout(centerTimer);
    $("reset").classList.add("centered");
    $("reset").textContent="Centered";
    centerTimer=setTimeout(()=>{
        $("reset").classList.remove("centered");
        $("reset").textContent="Recenter";
    },1200);
}
function connect(token) {
    $("login").hidden=true;
    ws=new WebSocket((location.protocol==="https:"?"wss://":"ws://")+location.host+"/control");
    ws.onopen=()=>ws.send(token);
    ws.onclose=e=>{
        if(settings.type) {
            status("Disconnected. Pair again in Image Viewer.");
            xr?.end();
            return;
        }
        $("login").hidden=false;
        $("prompt").textContent=e.reason==="wrong"?"Incorrect code. Try again.":e.reason==="locked"?
            "Too many attempts. Disconnect and pair again in Image Viewer.":
            "Connection unavailable. Check the pairing address and start a new session.";
        $("code").value="";
        $("code").focus();
    };
    ws.onmessage=e=>{
        if(e.data instanceof Blob) {
            const img=$("image"), prev=img.src;
            img.src=URL.createObjectURL(e.data);
            if(prev.startsWith("blob:")) URL.revokeObjectURL(prev);
            return;
        }
        const msg=JSON.parse(e.data);
        if(msg.type==="settings") {
            if(!settings.type) vrSupported.then(supported=>{
                if(!supported) return status("Paired · use sticks or Motion");
                status("Loading VR scene…");
                ws.send(JSON.stringify({action:"scene"}));
            });
            settings=msg;
            $("rec").classList.toggle("live",!!msg.recording);
            $("rec").textContent=msg.recording?"■ Stop":"● Rec";
            for(const k of ["mm","focus","aperture"]) {
                if(!$(k).matches(":active")) $(k).value=msg[k];
                label(k);
            }
        }
        if(msg.type==="centered") centered();
        if(msg.type==="origin") origin=msg;
        if(msg.type==="scene") {
            proxy=msg.meshes;
            $("vr").disabled=false;
            status(proxy.length ? "Scene ready · select Enter VR" :
                msg.shared ? "Monitor only · no supported meshes" : "Monitor only · mesh sharing off");
        }
    };
}
const token=location.hash.slice(1).split(".")[0];
history.replaceState(null,"","/");
$("login").onsubmit=e=>{
    e.preventDefault();
    const code=$("code").value.trim().split("#").at(-1).split(".")[0];
    if(!/^([0-9]{6}|[A-Za-z0-9_-]{24})$/.test(code)){
        $("prompt").textContent="Enter all six digits or paste the pairing link.";
        return;
    }
    connect(code);
};
if(token) connect(token);
else $("login").hidden=false;
function label(k) {
    $(k+"Label").textContent=({mm:$(k).value+" mm",focus:"Focus "+$(k).value,aperture:+$(k).value?"ƒ/"+$(k).value:"ƒ off"})[k];
}
for(const k of ["mm","focus","aperture"]) $(k).oninput=()=>{label(k);send({[k]:+$(k).value});};
$("reset").onclick=()=>{
    idle();
    bias.identity();
    position.set(0,0,0);
    send({action:"recenter"});
};
for(const [id,action] of [["rec","record"],["still","still"]]) $(id).onclick=()=>send({action});
// Safari can ignore viewport zoom limits. Suppress native page gestures while
// leaving independent pointer streams available for simultaneous stick control.
for(const type of ["gesturestart","gesturechange","gestureend"])
    document.addEventListener(type,e=>e.preventDefault(),{passive:false});
document.addEventListener("touchmove",e=>{
    if(e.touches.length>1) e.preventDefault();
},{passive:false});
$("lens").onclick=()=>{
    $("sliders").hidden=!$("sliders").hidden;
    $("lens").setAttribute("aria-expanded",String(!$("sliders").hidden));
};
$("fit").onclick=()=>{
    const fit=$("image").classList.toggle("fit");
    $("fit").setAttribute("aria-pressed",String(fit));
    $("fit").textContent=fit?"Fill":"Fit";
};
const portrait=matchMedia("(orientation: portrait)");
const resetControls=[];
function joystick(el,values) {
    const cap=el.querySelector("span");
    let pointer=null;
    function drag(e) {
        if(e.pointerId!==pointer) return;
        const r=el.getBoundingClientRect();
        const x=e.clientX-r.left-r.width/2, y=e.clientY-r.top-r.height/2;
        const travel=(r.width-cap.offsetWidth)/2;
        const radius=Math.max(travel,Math.hypot(x,y));
        values[0]=x/radius;
        values[1]=y/radius;
        cap.style.transform="translate("+values[0]*travel+"px,"+values[1]*travel+"px)";
    }
    function release(e) {
        if(e && e.pointerId!==pointer) return;
        pointer=null;
        values.fill(0);
        cap.style.transform="";
        el.classList.remove("active");
    }
    el.onpointerdown=e=>{
        if(pointer!==null) return;
        pointer=e.pointerId;
        el.setPointerCapture(pointer);
        el.classList.add("active");
        drag(e);
    };
    el.onpointermove=drag;
    el.onpointerup=el.onpointercancel=el.onlostpointercapture=release;
    resetControls.push(release);
}
function idle(){
    resetControls.forEach(reset=>reset());
    elevation=0;
}
window.addEventListener("blur",idle);
document.addEventListener("visibilitychange",idle);
function rotate(){
    idle();
    if(motion) motion="pending";
}
window.addEventListener("orientationchange",rotate);
screen.orientation?.addEventListener("change",rotate);
portrait.addEventListener("change",rotate);
joystick($("move"),move);joystick($("look"),look);
for(const [id,dir] of [["up",1],["down",-1]]) {
    $(id).onpointerdown=e=>{$(id).setPointerCapture(e.pointerId);elevation=dir;};
    $(id).onlostpointercapture=()=>elevation=0;
}
function sensor(e) {
    if(portrait.matches || !motion || e.alpha==null || e.beta==null || e.gamma==null) return;
    const r=Math.PI/180;
    orientation.setFromEuler(new T.Euler(e.beta*r,e.alpha*r,-e.gamma*r,"YXZ"))
        .multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0),-Math.PI/2))
        .multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0,0,1),-(screen.orientation?.angle??window.orientation??0)*r));
    if(motion==="pending") {motion=true;send({action:"rebase"});status("Orientation tracking");}
}
window.addEventListener("deviceorientation",sensor);
$("motion").onclick=async()=>{
    try {
        if(motion) {motion=false;$("motion").textContent="Motion";status("Touch control");return;}
        if(!window.isSecureContext || !window.DeviceOrientationEvent) throw Error("Motion needs trusted HTTPS.");
        if(DeviceOrientationEvent.requestPermission && await DeviceOrientationEvent.requestPermission()!=="granted")
            throw Error("Motion permission denied.");
        motion="pending";$("motion").textContent="Hold";status("Waiting for motion…");
    } catch(e) {status(e.message);}
};
function tick(t) {
    requestAnimationFrame(tick);
    if(xr || portrait.matches || t-last<16 || !settings.type) return;
    const dt=Math.min(.05,(t-last)/1000);last=t;
    bias.multiply(new T.Quaternion().setFromEuler(new T.Euler(-look[1]*dt,-look[0]*dt,0,"YXZ")));
    const q=orientation.clone().multiply(bias);
    position.add(new T.Vector3(move[0],0,move[1]).applyQuaternion(q).multiplyScalar(dt*2));
    position.y+=elevation*dt;
    send({p:position.toArray(),q:q.toArray(),source:motion===true?"Phone motion":"Touch"});
}
requestAnimationFrame(tick);
async function detectVR() {
    try {
        if (await navigator.xr?.isSessionSupported("immersive-vr")) return true;
    } catch { /* No immersive session in this browser. */ }
    $("vr").hidden=true;
    $("source").hidden=true;
}
$("vr").disabled=true;
const vrSupported=detectVR();
$("vr").onclick=async()=>{
    if (!settings.type) return status("Wait for pairing to finish.");
    try {await enterVR();} catch(e) {status(e.message);xr?.end();}
};

async function enterVR() {
    xr=await navigator.xr.requestSession("immersive-vr",{optionalFeatures:["local-floor","hand-tracking"]});
    const renderer=new T.WebGLRenderer({antialias:true});
    renderer.xr.enabled=true;
    renderer.xr.setReferenceSpaceType("local");
    const space=await xr.requestReferenceSpace("local");
    const scene=new T.Scene(), camera=new T.PerspectiveCamera(), world=new T.Group();
    world.visible=false;
    scene.add(world,new T.HemisphereLight(0xffffff,0x73788a,2));
    scene.background=new T.Color(0x191d22);
    const objects=[];
    for(const obj of proxy) {
        const g=new T.BufferGeometry();
        g.setAttribute("position",new T.Float32BufferAttribute(obj.v,3));g.computeVertexNormals();
        const mesh=new T.Mesh(g,new T.MeshStandardMaterial({color:obj.color,side:T.DoubleSide}));
        mesh.userData.id=obj.id;world.add(mesh);objects.push(mesh);
    }
    const texture=new T.Texture($("image"));
    texture.colorSpace=T.SRGBColorSpace;texture.minFilter=T.LinearFilter;texture.generateMipmaps=false;
    const monitor=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshBasicMaterial({map:texture,toneMapped:false}));
    scene.add(monitor);
    const lensHud=createLensHud(T,monitor,send);
    const ray=new T.Raycaster(), beam=new T.Line(new T.BufferGeometry().setFromPoints([
        new T.Vector3(),new T.Vector3(0,0,-1)]),new T.LineBasicMaterial({color:0x73f8cc}));
    scene.add(beam);
    let held, lastFrame=0, lastSent=0, seenImage;
    const offset=new T.Vector3();
    xr.addEventListener("selectstart",e=>send({action:e.inputSource.handedness==="left"?"recenter":"record"}));
    xr.addEventListener("squeezestart",e=>{
        if(e.inputSource.handedness==="left") {send({action:"still"});return;}
        if (!settings.edit || settings.recording || e.inputSource.handedness!=="right") return;
        const hit=ray.intersectObjects(objects,false)[0];
        if(hit && hit.object.userData.id>=0) held={id:hit.object.userData.id,d:hit.distance,start:world.worldToLocal(hit.point.clone()),delta:new T.Vector3()};
    });
    xr.addEventListener("squeezeend",e=>{if(e.inputSource.handedness!=="right") return;if(held) send({action:"move",id:held.id,delta:held.delta.toArray()});held=null;});
    xr.addEventListener("end",()=>{
        renderer.setAnimationLoop(null);
        scene.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});lensHud.dispose();texture.dispose();renderer.dispose();
        xr=null;send({action:"rebase"});
    });
    await renderer.xr.setSession(xr);
    const source=$("source").value;
    origin=null;send({action:"rebase"});
    renderer.setAnimationLoop((t,frame)=>{
        if (!frame || !xr) return;
        const head=frame.getViewerPose(space);
        if (!head) return;
        const inputs=Array.from(xr.inputSources);
        const poseOf=hand=>{
            const input=inputs.find(i=>i.handedness===hand);
            const grip=input?.gripSpace && frame.getPose(input.gripSpace,space);
            const wrist=!grip && input?.hand?.get("wrist");
            return grip || (wrist && frame.getJointPose(wrist,space));
        };
        const tracked=source==="head"?head:poseOf(source);
        const dt=Math.min(.05,(t-lastFrame)/1000);lastFrame=t;
        const sticks=inputs.find(i=>i.handedness==="left")?.gamepad?.axes;
        if(sticks?.length>=4) offset.add(new T.Vector3(sticks[2],0,sticks[3])
            .applyQuaternion(new T.Quaternion().copy(head.transform.orientation)).multiplyScalar(dt*2));
        if(tracked && t-lastSent>=16) {
            lastSent=t;
            const p=new T.Vector3().copy(tracked.transform.position).add(offset);
            send({p:p.toArray(),q:new T.Quaternion().copy(tracked.transform.orientation).toArray(),source:"Quest "+source});
        }
        if(origin) {
            world.visible=true;
            const ref=origin;
            world.quaternion.fromArray(ref.orientation).multiply(new T.Quaternion().fromArray(ref.q).invert());
            world.scale.setScalar(1/settings.scale);
            world.position.fromArray(ref.raw).sub(offset).sub(new T.Vector3().fromArray(ref.p).applyQuaternion(world.quaternion).multiplyScalar(world.scale.x));
            world.updateMatrixWorld(true);
        }
        const right=inputs.find(i=>i.handedness==="right");
        const pointer=right && frame.getPose(right.targetRaySpace,space);
        beam.visible=!!pointer && settings.edit;
        if(pointer) {
            beam.position.copy(pointer.transform.position);beam.quaternion.copy(pointer.transform.orientation);
            ray.set(beam.position,new T.Vector3(0,0,-1).applyQuaternion(beam.quaternion));
            beam.scale.z=held?.d || ray.intersectObjects(objects,false)[0]?.distance || 1;
            if(held) {
                const delta=world.worldToLocal(ray.ray.at(held.d,new T.Vector3())).sub(held.start);
                for(const obj of objects) if(obj.userData.id===held.id) obj.position.sub(held.delta).add(delta);
                held.delta=delta;
            }
        }
        const img=$("image");
        if(img.complete && img.naturalWidth && img.src!==seenImage) {
            seenImage=img.src;
            texture.needsUpdate=true;
            monitor.userData.aspect=img.naturalWidth/img.naturalHeight;
        }
        monitor.visible=!!seenImage && placeMonitor(T,monitor,head.transform,
            poseOf("left")?.transform,poseOf("right")?.transform,monitor.userData.aspect);
        lensHud.update(right?.gamepad?.axes,t,settings);
        monitor.material.color.setHex(settings.recording?0xffbbbb:0xffffff);
        renderer.render(scene,camera);
    });
}

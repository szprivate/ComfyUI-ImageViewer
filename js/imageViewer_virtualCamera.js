import {buildRig,bakeCamera,levelPose,presets} from "./imageViewer_cameraRig.js";
import { api } from "../../scripts/api.js";
import * as S from "./imageViewer_scene3d.js";
import { focalOf, fovFromFocal } from "./imageViewer_cameraLens.js";
import { tracker, validPose, makeTake, splitPasses, viewfinderRect } from "./imageViewer_vcamData.js";

// Optional, bounded, flat-colour stand-in for stereoscopic scouting. The device
// never receives the scene document, resource paths, scripts or texture files.
function movable(item) {
    return item && ["mesh","primitive","model"].includes(item.kind) && !item.parent &&
        !item.tracks?.position?.length && !item.locked && !item.constraints?.length &&
        !item.layerTracks && !item.ref && !S.editLocked(item);
}

function scout(view, ids) {
    const meshes = [], T = view.libs.THREE;
    let budget = 65000;
    view.scene.updateMatrixWorld(true);
    for (const o of view._ptContent(null)) {
        const g=o.geometry, m=Array.isArray(o.material)?o.material[0]:o.material;
        const count=g.index?.count ?? g.attributes.position.count;
        if (!m?.color || !count || o.isInstancedMesh || count>budget*3) continue;
        budget-=Math.ceil(count/3);
        let owner=o;
        while (owner && !owner.userData.imageViewerItemId) owner=owner.parent;
        const item=view._entries.get(owner?.userData.imageViewerItemId)?.item;
        const v=[], pt=new T.Vector3();
        for (let i=0;i<count;i++) {
            o.getVertexPosition(g.index?g.index.getX(i):i,pt).applyMatrix4(o.matrixWorld);
            v.push(...pt.toArray().map(x=>+x.toFixed(5)));
        }
        let id=-1;
        if (movable(item)) {
            if (!ids.includes(item)) ids.push(item);
            id=ids.indexOf(item);
        }
        meshes.push({id,v,color:m.color.getHex()});
    }
    return meshes;
}

export function initVirtualCamera(panel) {
    if (panel._vcam) return panel._vcam.refresh();
    const host=panel.vcamPanel, doc=host.ownerDocument;
    function add(parent,tag,text="",cls="") {
        const el=doc.createElement(tag);
        el.className=cls; el.textContent=text; parent.append(el); return el;
    }
    const body=add(host,"div","","vc-body");
    const status=add(body,"div","Offline","vc-status");
    const row=(label,kind="input")=>{
        const r=add(body,"label"); add(r,"span",label);
        return add(r,kind);
    };
    function number(label,min,max,value,step=1) {
        const el=row(label);
        Object.assign(el,{type:"number",min,max,step,value});
        el.onchange=()=>{ el.value=Math.max(min,Math.min(max,Number(el.value)||value)); sync(); };
        return el;
    }
    function button(container,label,fn) {
        const b=add(container,"button",label,"previz-btn");
        b.onclick=async()=>{try {await fn();} catch(e){status.textContent=e.message;}};
        return b;
    }
    const camera=row("Start from","select");
    const controls=add(body,"div","","vc-controls");
    const pair=button(controls,"Pair device",connect);
    const quest=button(controls,"Quest USB",()=>connect(true));
    const disconnect=button(controls,"Disconnect",()=>stop());
    const pairing=add(body,"div","","vc-pairing");
    const help=add(body,"small","Pair on a trusted Wi-Fi network. The paired device receives your 3D viewport.");
    const tracking=add(body,"h4","Tracking");
    const scale=number("Units per metre",.1,100,1,.1);
    const smooth=number("Smoothing (ms)",0,1500,60,10);
    const locks=[];
    for (const label of ["Lock position","Lock rotation"]) {
        const r=add(body,"div","","vc-controls");add(r,"span",label);
        for (const axis of "XYZ") {
            const l=add(r,"label",axis), c=add(l,"input");c.type="checkbox";locks.push(c);
        }
    }
    scale.addEventListener("change",reset);
    for (const lock of locks) lock.onchange=reset;
    const center=button(controls,"Recenter",recenter);
    add(body,"h4","Lens");
    const focal=number("Focal length (mm)",5,500,35,.1);
    const focus=number("Focus distance",.01,10000,5,.1);
    const aperture=number("F-stop (0 = off)",0,64,0,.1);
    add(body,"small","Focus and aperture apply to saved USD cameras and Blender renders.");
    add(body,"h4","Takes");
    const actions=add(body,"div","","vc-controls");
    const record=button(actions,"Record take",toggle);
    const still=button(actions,"Save pose",()=>save(true));
    body.insertBefore(actions,tracking);
    const takes=add(body,"div","","vc-takes");
    add(body,"h4","Quest 3");
    const share=row("Share mesh preview");share.type="checkbox";share.checked=true;
    const edit=row("Allow object moves");edit.type="checkbox";
    share.onchange=()=>{ edit.disabled=!share.checked; if(!share.checked) edit.checked=false; };
    add(body,"small","Paired VR controllers can request a flat-colour scene copy, up to 65,000 triangles. Grip moves unlocked static objects.");
    let session=null;
    const scene=()=>panel.previzScene();
    const source=()=>scene()?.items.find(i=>i.id===camera.value);
    const rig=add(body,"details");
    body.insertBefore(rig,controls);
    add(rig,"summary","Camera rig");
    const fields=add(rig,"fieldset");
    function field(label,tag="input") {
        const r=add(fields,"label","","vc-controls");
        add(r,"span",label);
        return add(r,tag);
    }
    function scalar(label,value=0) {
        const el=field(label);
        Object.assign(el,{type:"number",value,step:.1});
        return el;
    }
    function vector(label) {
        const row=add(fields,"div","","vc-controls");
        add(row,"span",label);
        return [..."XYZ"].map(axis=>{
            const el=add(row,"input");
            Object.assign(el,{type:"number",title:label+" "+axis,value:0,step:.1});
            el.style.width="48px";
            return el;
        });
    }
    const type=field("Preset","select");
    for(const name of presets) add(type,"option",name);
    const parent=field("Mount on","select"), subject=field("Subject","select");
    function targets() {
        for(const el of [parent,subject]){
            const old=el.value;
            el.replaceChildren();
            add(el,"option",el===parent?"World":"None").value="";
            for(const it of scene()?.items||[]) if(it.kind!=="camera")
                add(el,"option",it.name).value=it.id;
            el.value=old;
        }
    }
    rig.ontoggle=targets;
    parent.onfocus=subject.onfocus=targets;
    const lag=scalar("Follow delay (s)",.25), aim=field("Aim at subject");
    aim.type="checkbox";
    const offset=vector("Offset XYZ"), travel=vector("Travel XYZ");
    const length=scalar("Arm length"), swing=scalar("Swing (°)"), elevation=scalar("Elevation (°)");
    const head=vector("Head XYZ (°)");
    const read=els=>els.map(el=>Number(el.value));
    const set=(els,values)=>els.forEach((el,i)=>el.value=values[i]);
    type.onchange=()=>{
        const t=type.value, follow=t==="Follower car", arm=["Russian arm","Technocrane"].includes(t);
        parent.disabled=follow;lag.disabled=!follow;
        aim.checked=follow;
        length.value=arm?4:0;swing.value=t==="Russian arm"?45:0;elevation.value=arm?15:0;
        set(offset,follow||t==="Turntable"?[0,1.5,4]:[0,t==="Drone"?10:t==="Cable cam"?5:1.6,0]);
        set(travel,["Drone","Dolly","Cable cam"].includes(t)?[0,0,-10]:[0,0,0]);
        set(head,t==="Drone"?[-30,0,0]:[0,0,0]);
        horizon.checked=t==="Steadicam";
        smooth.value=horizon.checked?180:60;
        fields.hidden=t==="Free camera";
        if(fields.hidden) {camera.value="";lens();}
    };
    rig.insertBefore(type.parentElement,fields);
    fields.hidden=true;
    add(fields,"small","Travel spans the shot. Follow and aim sample the subject when created. Animate each group in the Outliner.");
    async function install(items) {
        panel.stop?.();
        panel.previzSnapshot("Virtual camera rig");
        const sc=scene(), cam=items.at(-1);
        sc.items.push(...items);
        sc.activeCamera=cam.id;
        panel._previzSelection=cam.id;
        await panel.previzChanged({reload:true});
        refresh();camera.value=cam.id;lens();
        panel.previzLookThroughHere(cam.id);
        status.textContent=cam.name+" ready";
    }
    button(fields,"Create rig",async()=>{
        const sc=scene(), view=panel._modelView();
        if(!sc||!view.libs) throw Error("Open a 3D scene first.");
        const [w,h]=S.cameraResolution({});
        const items=buildRig(view.libs.THREE,sc,{type:type.value,parent:parent.value,
            target:S.itemById(sc,subject.value),offset:read(offset),travel:read(travel),head:read(head),
            length:Math.max(0,+length.value),swing:+swing.value,elevation:+elevation.value,
            lag:Math.max(0,+lag.value),aim:aim.checked,fov:fovFromFocal({},+focal.value,w/h)});
        Object.assign(items.at(-1),{focusDistance:+focus.value,fStop:+aperture.value});
        await install(items);
    });
    const bake=button(rig,"Bake start camera",async()=>{
        if(!source()) throw Error("Choose a camera under Start from.");
        panel.stop?.();
        const view=panel._modelView();
        await install([bakeCamera(view.libs.THREE,scene(),source(),view)]);
    });
    const horizon=row("Horizon lock");horizon.type="checkbox";
    body.insertBefore(horizon.parentElement,locks[0].parentElement.parentElement);
    const translation=row("Track translation"), rotation=row("Track rotation");
    for(const el of [translation,rotation]){
        el.type="checkbox";el.checked=true;el.onchange=reset;
        body.insertBefore(el.parentElement,horizon.parentElement);
    }
    function lens() {
        // A current view through a camera includes overscan in cam.fov.
        // Start from the authored lens just as for an explicit camera selection.
        const through=panel.previzLookingThrough();
        const item=source() || scene()?.items.find(i=>i.id===through) || {};
        const [w,h]=S.cameraResolution(item);
        const fov=item.kind?S.evaluateIn(scene(),item,panel.currentFrame||0).fov:panel._model3d?.viewTransform().fov;
        focal.value=focalOf(item,fov||35,w/h).toFixed(1);
        focus.value=item.focusDistance||5; aperture.value=item.fStop||0;
    }
    function refresh() {
        fields.disabled=type.disabled=bake.disabled=!!session;
        camera.disabled=pair.disabled=quest.disabled=share.disabled=!!session;
        disconnect.disabled=!session;
        center.disabled=record.disabled=still.disabled=!session?.pose;
        still.disabled ||= !!session?.samples;
        record.textContent=session?.samples?"Stop & save":"Record take";
        record.classList.toggle("recording",!!session?.samples);
        if (session) return;
        const last=camera.value;
        camera.replaceChildren();
        add(camera,"option","New from current view").value="";
        for (const item of scene()?.items||[]) {
            if (item.kind!=="camera" || item.projection==="orthographic" || item.aim?.on || item.ref) continue;
            add(camera,"option",item.name).value=item.id;
        }
        camera.value=([...camera.options].some(o=>o.value===last)?last:"");
        lens();
        takes.replaceChildren();
        for (const item of scene()?.items||[]) if (item.kind==="camera" && /^(Take|Virtual camera)\b/.test(item.name)) {
            button(takes,item.name,()=>{
                if (session) stop();
                camera.value=item.id;lens();
                panel.previzLookThroughHere(item.id);
                panel._previzSelection=item.id;
                panel.previzChanged();
            });
        }
    }
    camera.onchange=lens;
    // Keep lens edits when the camera dropdown is revisited.
    camera.onfocus=()=>{
        if (session) return;
        const values=[focal.value,focus.value,aperture.value];
        refresh();
        [focal.value,focus.value,aperture.value]=values;
    };
    function send(data) {
        if (session?.paired && session.ws.readyState===1) session.ws.send(JSON.stringify(data));
    }
    function sync() {
        if (!session?.paired) return;
        send({type:"settings",recording:!!session.samples,mm:+focal.value,focus:+focus.value,aperture:+aperture.value,
            scale:+scale.value,edit:edit.checked});
    }
    edit.onchange=sync;
    function recenter() {
        if (!session?.tracker) return;
        session.tracker.recenter();
        session.calibrate=true;
        session.centerRequested=true;
    }
    function reset() {
        if (!session?.tracker) return;
        session.tracker.reset(); session.calibrate=true;
    }
    function stop(message="Disconnected") {
        const s=session;
        if (!s) return;
        try {
            if (s.samples && scene()===s.scene) save(false);
        } catch (e) { message = "Could not save take. " + e.message; }
        if (s.switched && scene()!==s.scene) s.scene.activeCamera=s.previous;
        session=null;
        clearInterval(s.timer);
        s.ws.close();
        s.view._vcamDraw=s.view._vcamStop=s.view._vcamLens=null;
        if (s.view.controls) s.view.controls.enabled=s.controls;
        if (scene()===s.scene && s.view.scene3d===s.scene) {
            if(s.switched) panel.previzLookThroughHere(s.previous);
            s.view.applyFrame(panel.currentFrame||0);
            s.view.requestRender();
        }
        status.textContent=message;
        pairing.replaceChildren(); help.hidden=false; refresh();
    }
    function connect(usb=false) {
        if (session) return;
        if (!scene()) throw new Error("Open a 3D scene first.");
        panel.stop?.();
        const view=panel._modelView(), item=source();
        if (!view.renderer || view._rendering || view._walk) throw new Error("Stop rendering or walking first.");
        const url=new URL(api.apiURL("/imageviewer/vcam"),window.location.href);
        url.protocol=url.protocol==="https:"?"wss:":"ws:";
        const ws=new WebSocket(url);
        const s=session={view,scene:scene(),item,ws,ids:[],controls:view.controls?.enabled,previous:panel.previzLookingThrough()};
        status.textContent="Connecting to local ComfyUI…";
        refresh();
        view._vcamStop=()=>stop();
        s.timer=setInterval(()=>{
            if (scene()!==s.scene || !panel.isPanelDocked("vcam") || !host.isConnected || view._rendering || !panel.isViewerVisible()) stop();
            else if (s.paired) {
                if (s.pose && performance.now()-s.last>1500) {
                    if(s.samples) save(false);
                    s.pose=null;reset();refresh();
                    status.textContent="Tracking paused · waiting for device";
                }
                sync();
            }
        },500);
        ws.onclose=()=>{ if (session===s) stop(s.paired?"Device disconnected":"Pairing expired or unavailable. Use local ComfyUI and restart after updating."); };
        ws.onmessage=e=>{
            if (session!==s || scene()!==s.scene) return;
            try {
                const msg=JSON.parse(e.data);
                if (msg.event==="addresses") {
                    if (usb) {
                        status.textContent="Connecting via USB… Accept debugging in the headset.";
                        ws.send("quest-usb");
                        return;
                    }
                    if (!msg.options.length) throw new Error("No private IPv4 address. Connect the host to Wi-Fi.");
                    const ip=add(pairing,"select");
                    for (const addr of msg.options) add(ip,"option",addr);
                    const start=()=>{ws.send(ip.value);pairing.replaceChildren();status.textContent="Starting secure pairing…";};
                    if (msg.options.length===1) start();
                    else {status.textContent="Choose the Wi-Fi address";button(pairing,"Use address",start);}
                } else if (msg.event==="pair") {
                    status.textContent=usb?"Enter this code in Quest Browser":"Quest Browser · open this address and enter the code";
                    add(pairing,"small",new URL(msg.url).origin);
                    add(pairing,"code",msg.pin);
                    add(pairing,"small","One device · 3 minutes · 5 attempts");
                    if (usb) {
                        add(pairing,"p","Keep USB connected. If the browser stays closed, open the address above manually.");
                    } else {
                        add(pairing,"p","Wi-Fi tracking requires trusted HTTPS. For Quest without a certificate, disconnect and choose Quest USB.");
                        if (msg.qr) {const img=add(pairing,"img"); img.src=msg.qr;img.alt="Virtual camera pairing code";}
                        const field=add(pairing,"textarea");field.readOnly=true;field.value=msg.url;field.onclick=()=>field.select();
                        button(pairing,"Copy pairing link",()=>doc.defaultView.navigator.clipboard.writeText(msg.url));
                    }
                } else if (msg.event==="error") stop(msg.message);
                else if (msg.event==="paired") {
                    pairing.replaceChildren(); help.hidden=true;
                    s.paired=true;
                    if (s.item) {panel.previzLookThroughHere(s.item.id);s.switched=true;}
                    const cam=view.activeCameraObject();
                    if (!cam.isPerspectiveCamera)
                        throw new Error("Select a perspective camera.");
                    s.cam=cam;
                    const entry=view._entries.get(cam.userData.imageViewerItemId);
                    if (s.item && s.item!==entry?.item) throw new Error("Choose a perspective pane and try again.");
                    s.base=s.item || entry?.item || {};
                    if(s.base.aim?.on) throw new Error("Select a perspective camera without aim.");
                    s.entry=entry;
                    s.tracker=tracker(view.libs.THREE,s.base.parent ?
                        S.evaluateIn(s.scene,s.base,panel.currentFrame||0) : view.viewTransform());
                    if (view.controls) view.controls.enabled=false;
                    s.calibrate=true;
                    status.textContent="Paired · waiting for motion";
                    sync();
                    preview(s);
                } else if (msg.event==="input" && s.paired) input(s,msg.data);
            } catch(err) {stop(err.message);}
        };
    }
    function preview(s) {
        const canvas=doc.createElement("canvas");
        let last=0,busy=false;
        s.view._vcamDraw=()=>{
            const now=performance.now(), src=s.view.canvas;
            if (session!==s || scene()!==s.scene || busy || now-last<100 || s.ws.bufferedAmount>150000 || !src.width || !src.height) return;
            const frame=s.sceneSent ? viewfinderRect(s.view,s.entry?.item) :
                {x:0,y:0,w:src.width,h:src.height,aspect:src.width/src.height};
            if (!frame) return;
            last=now; busy=true;
            const width=Math.min(s.sceneSent ? 960 : 480,800*frame.aspect);
            canvas.width=Math.max(1,Math.round(width));
            canvas.height=Math.max(1,Math.round(width/frame.aspect));
            try {
                canvas.getContext("2d").drawImage(src,frame.x,frame.y,frame.w,frame.h,0,0,canvas.width,canvas.height);
                canvas.toBlob(blob=>{
                    busy=false;
                    if (session===s && scene()===s.scene && blob && s.ws.readyState===1) s.ws.send(blob);
                },"image/jpeg",.65);
            } catch (e) { stop("Viewfinder unavailable. "+e.message); }
        };
        s.view.requestRender();
    }
    function input(s,d) {
        const now=performance.now(), v=s.view;
        if (v._rendering || !panel.isPanelDocked("vcam") || s.cam!==v.activeCameraObject()) return stop("Camera changed");
        if (d.action==="scene") {
            if (s.sceneSent) return;
            s.sceneSent=true;
            send({type:"scene",shared:share.checked,meshes:share.checked ? scout(v,s.ids) : []});
            return;
        }
        if (d.action==="recenter") return recenter();
        if (d.action==="rebase") return reset();
        if (d.action==="record" && s.pose && now-(s.toggleTime??-Infinity)>350) {s.toggleTime=now; return toggle();}
        if (d.action==="still" && s.pose && !s.samples && now-(s.stillTime??-Infinity)>1000) {s.stillTime=now;return save(true);}
        if (d.action==="move" && now-(s.moved??-Infinity)>150 && edit.checked && share.checked && !s.samples && Number.isInteger(d.id)) {
            const item=s.ids[d.id];
            if (movable(item) && s.scene.items.includes(item) &&
                Array.isArray(d.delta) && d.delta.length===3 && d.delta.every(n=>Number.isFinite(n)&&Math.abs(n)<1000)) {
                s.moved=now;
                panel.previzSnapshot("Quest move");
                item.position=item.position.map((x,i)=>x+d.delta[i]);panel.previzChanged();
            }
            return;
        }
        for(const [key,field] of [["mm",focal],["focus",focus],["aperture",aperture]]) {
            if (Number.isFinite(d[key])) field.value=Math.min(+field.max,Math.max(+field.min,d[key]));
        }
        if (!validPose(d) || now-s.last<8) return;
        const pose=s.tracker.sample(d,+scale.value,+smooth.value,locks.map((l,i)=>l.checked || !(i<3?translation:rotation).checked),now-s.last||16);
        const [w,h]=S.cameraResolution(s.base);
        pose.fov=fovFromFocal(s.base,+focal.value,w/h);
        pose.time=now;

        if (s.samples) {
            let frame=s.first+Math.floor((now-s.samples[0].time)*s.scene.fps/1000);
            if (s.loop && frame>s.loop.end) {
                const {start,end}=s.loop;
                frame=start+(frame-start)%(end-start+1);
            }
            if (frame!==panel.currentFrame && frame<s.scene.length) panel.setFrame(frame);
        }
        const mount=s.base.parent?v._parentWorld(s.base):null;
        if(horizon.checked) levelPose(v.libs.THREE,pose,mount,s.pose?.rotation);
        if (!s.pose) {s.pose=pose;refresh();}
        s.pose=pose;s.last=now;
        if (v.controls) v.controls.enabled=false;
        s.cam.position.fromArray(pose.position);
        s.cam.rotation.set(...pose.rotation.map(n=>n*Math.PI/180),"XYZ");
        if(mount) {
            s.cam.scale.set(1,1,1);
            s.cam.applyMatrix4(mount);
        }
        if (s.entry) {
            v._vcamLens={camera:s.cam,fov:pose.fov};
            v._applyLens(s.entry,pose.fov);
        }
        else {s.cam.fov=pose.fov;s.cam.updateProjectionMatrix();}
        s.cam.updateMatrixWorld();v.requestRender();
        if (s.calibrate || (mount && s.sceneSent && share.checked)) {
            send({type:"origin",p:s.cam.position.toArray(),q:s.cam.quaternion.toArray(),raw:d.p,orientation:d.q});
            s.calibrate=false;
            if (s.centerRequested) {
                send({type:"centered"});
                s.centerRequested=false;
            }
        }
        if(s.samples) {
            const passes=splitPasses(s,pose);
            for (const pass of passes) storeTake(s,pass.samples,pass.first,false);
            if (passes.length) {
                s.pass+=passes.length;
                panel.previzChanged({reload:true});
            }
            s.samples.push(pose);
            if ((!s.loop || s.loop.end-s.first>=18000) && (now-s.samples[0].time)*s.scene.fps>=17999000) save(false);
        }
        status.textContent=s.samples ? "● Recording · "+(s.loop?"Pass "+s.pass+" · ":"")+((now-s.samples[0].time)/1000).toFixed(1)+" s" : "Tracking · "+(typeof d.source==="string"?d.source.slice(0,32):"Device");
    }
    function toggle() {
        const s=session;
        if (!s?.pose) return;
        if (s.samples) return save(false);
        panel.stop?.();
        s.first=Math.round(panel.currentFrame||0);
        s.loop=null;
        s.pass=1;
        if (panel.loopMode==="loop") {
            const bounds=panel.getTimelineBounds(s.scene.length);
            const clamp=f=>Math.max(0,Math.min(s.scene.length-1,Math.round(f)));
            const start=clamp(panel.playbackRange?.start ?? bounds.min);
            const end=Math.max(start,clamp(panel.playbackRange?.end ?? bounds.max));
            s.loop={start,end};
            if (s.first<start || s.first>end) {
                s.first=start;
                panel.setFrame(start);
            }
        }
        s.samples=[{...s.pose,time:performance.now()}];
        refresh(); sync();
    }
    function save(stillFrame) {
        const s=session;
        if (!s?.pose || scene()!==s.scene) return;
        if (!stillFrame && !s.samples) return;
        storeTake(s,stillFrame?[s.pose]:s.samples,s.first,stillFrame);
        s.samples=null;
        panel.previzChanged({reload:true});
        refresh();sync();
    }
    function storeTake(s,samples,first,stillFrame) {
        const item=makeTake(s.scene,s.base,samples,first,
            {focusDistance:+focus.value,fStop:+aperture.value},stillFrame,s.loop?.end);
        panel.previzSnapshot("Virtual camera");
        item.parent=s.base.parent||null;
        s.scene.items.push(item);
        const end=item.tracks.position?.at(-1)?.f;
        if (end>=s.scene.length) {s.scene.length=end+1;s.scene.lengthSet=true;}
        button(takes,item.name,()=>{stop();camera.value=item.id;lens();panel.previzLookThroughHere(item.id);panel.previzSelect(item.id);});
    }
    panel._vcam={refresh,stop};
    refresh();
}

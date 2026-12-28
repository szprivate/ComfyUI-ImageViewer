import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../vendor/three/three.core.js";
import {makeTake,tracker,validPose,splitPasses} from "../js/imageViewer_vcamData.js";
import {makeScene,parseScene,serializeScene} from "../js/imageViewer_scene3d.js";

const pose=(x,angle=0)=>({p:[x,0,0],q:new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),angle*Math.PI/180).toArray()});
const start={position:[1,2,3],rotation:[0,0,0]};
test("device origin is relative, scaled, axis locked and can be reset without a jump",()=>{
    const track=tracker(T,start);
    const sample=(x,locks=[])=>track.sample(pose(x),2,0,locks,16);
    assert.deepEqual(sample(5).position,start.position);
    assert.deepEqual(sample(7).position,[5,2,3]);
    track.reset();
    assert.deepEqual(sample(-2).position,[5,2,3]);
    assert.deepEqual(sample(-1,[true]).position,[5,2,3]);
    assert.equal(validPose({p:[0,0,NaN],q:[0,0,0,1]}),false);
    assert.equal(validPose({p:[0,0,0],q:[0,0,0,0]}),false);
    assert.ok(track.sample(pose(0),1,100,[],16).position[0]<7);
});
test("camera-space walking and continuous yaw across a half turn",()=>{
    const track=tracker(T,{...start,rotation:[0,90,0]});
    for(const angle of [0,5,45,91,100,177,185]) {
        const sample=track.sample(pose(0,angle),1,0,[],16);
        assert.ok(Math.abs(sample.rotation[1]-90-angle)<.001);
    }
    const p=track.sample(pose(1,185),1,0,[],16);
    assert.ok(Math.abs(p.position[2]-2)<1e-6);
});
test("takes resample to scene FPS and survive reopening as independent camera tracks",()=>{
    const scene=makeScene({fps:24,items:[]});
    const frames=[{...start,time:50,fov:35},{...start,position:[5,4,3],time:550,fov:55}];
    const take=makeTake(scene,{},frames,17,{focusDistance:6,fStop:2.8});
    scene.items.push(take);
    const saved=parseScene(serializeScene(scene)).items.find(i=>i.id===take.id);
    assert.equal(saved.tracks.position.length,13);
    assert.deepEqual(saved.tracks.position[6].v,[3,3,3]);
    assert.equal(saved.tracks.fov[6].v,45);
    assert.equal(saved.tracks.rotation[0].f,17);
    assert.equal(saved.focusDistance,6);
    assert.equal(saved.fStop,2.8);
    assert.deepEqual(makeTake(scene,{},frames,0,{},true).tracks,{});
});

import {buildRig,levelPose,presets} from "../js/imageViewer_cameraRig.js";
import {makeGroupItem,evaluateIn} from "../js/imageViewer_scene3d.js";

test("rig layers survive serialization and follow with a frame delay",()=>{
    const target=makeGroupItem("Car");
    target.tracks.position=[{f:0,v:[0,0,0],ease:"linear"},{f:10,v:[10,0,0],ease:"linear"}];
    const scene=makeScene({fps:10,length:11,items:[target]});
    for(const type of presets.slice(1)){
        const rig=buildRig(T,scene,{type,target,offset:[0,1,4],travel:[0,0,-1],
            head:[0,0,0],lag:.2,length:4,swing:25,elevation:10,aim:true,fov:45});
        const restored=parseScene(serializeScene({...scene,items:[target,...rig]}));
        for(const node of rig) assert.equal(restored.items.find(i=>i.id===node.id).parent,node.parent);
        if(type==="Follower car") assert.ok(Math.abs(evaluateIn(scene,rig[0],6).position[0]-4)<1e-6);
    }
});

test("horizon lock cancels platform roll in local camera space",()=>{
    const pose={rotation:[0,0,15]};
    levelPose(T,pose,new T.Matrix4().makeRotationZ(Math.PI/6));
    assert.ok(Math.abs(pose.rotation[2]+30)<1e-6);
});

test("explicit recenter restores the starting mount pose and uses the next sensor origin",()=>{
    const track=tracker(T,{position:[1,2,3],rotation:[0,30,0]});
    const sample=(x,a)=>track.sample(pose(x,a),1,60,[],100);
    sample(0,0);
    const moved=sample(2,50);
    assert.ok(moved.position[0]>2 && moved.rotation[1]>45);
    track.recenter();
    const back=sample(4,110);
    assert.deepEqual(back.position,[1,2,3]);
    assert.ok(Math.abs(back.rotation[1]-30)<1e-8);
    assert.ok(sample(4,120).rotation[1]>30);
});

test("loop takes keep the playhead start, wrap at the exact boundary and clip the final partial pass",()=>{
    const scene=makeScene({fps:10,length:40,items:[]});
    const sample=time=>({time,position:[time,0,0],rotation:[0,time/10,0],fov:30+time/10});
    const s={scene,loop:{start:3,end:6},first:5,samples:[sample(0)]};
    const store=({samples,first})=>scene.items.push(makeTake(scene,{},samples,first,{},false,s.loop.end));
    for (const t of [50,265,580,600,955,1150]) {
        const pose=sample(t);
        splitPasses(s,pose).forEach(store);
        s.samples.push(pose);
    }
    store(s);
    assert.deepEqual(scene.items.map(i=>i.name),["Take","Take 2","Take 3","Take 4"]);
    assert.deepEqual(scene.items.map(i=>i.tracks.position.map(k=>k.f)),[[5,6],[3,4,5,6],[3,4,5,6],[3,4,5]]);
    assert.deepEqual(scene.items.map(i=>i.tracks.position[0].v[0]),[0,200,600,1000]);
    assert.equal(scene.items[1].tracks.fov[0].v,50);
    assert.equal(scene.items[3].tracks.rotation[0].v[1],100);
    assert.equal(scene.length,40);
});

test("non-loop recording stays continuous and a late sensor packet can cross multiple wraps",()=>{
    const pose=time=>({...start,time,fov:35});
    const s={scene:{fps:25},first:0,samples:[pose(0)]};
    assert.deepEqual(splitPasses(s,pose(450)),[]);
    s.loop={start:0,end:4};
    assert.equal(splitPasses(s,pose(450)).length,2);
    assert.equal(s.samples[0].time,400);
});

import {placeMonitor,lensStick} from "../vcam/monitor.js";
import {viewfinderRect} from "../js/imageViewer_vcamData.js";

test("Quest monitor centers between grips, rolls and resizes without changing the lens aspect",()=>{
    const monitor=new T.Object3D();
    const head={position:new T.Vector3(),orientation:new T.Quaternion()};
    const grip=(x,y)=>({position:new T.Vector3(x,y,-.6)});
    const a=grip(-.2,-.1), b=grip(.2,.1);
    assert.ok(placeMonitor(T,monitor,head,a,b,2.4));
    assert.deepEqual(monitor.position.toArray(),[0,0,-.6]);
    assert.ok(Math.abs(monitor.scale.x/monitor.scale.y-2.4)<1e-6);
    monitor.updateMatrix();
    assert.ok(new T.Vector3(-.5,0,0).applyMatrix4(monitor.matrix).distanceTo(a.position)<1e-6);
    assert.ok(placeMonitor(T,monitor,head,b,a,9/16));
    assert.ok(monitor.rotation.z>0 && monitor.rotation.z<Math.PI/2);
    assert.equal(monitor.scale.x/monitor.scale.y,9/16);
    assert.ok(placeMonitor(T,monitor,head,null,b,1));
    assert.equal(monitor.position.x,b.position.x);
    assert.equal(placeMonitor(T,monitor,head,null,null,1),false);
});

test("viewfinder isolates the active camera gate in a high DPI split view",()=>{
    const view={stage:{clientWidth:800,clientHeight:600},canvas:{width:1600,height:1200},
        _paneActiveBox:()=>({x:400,y:300,w:400,h:300}),
        _paneGateRect:()=>({x:40,y:60,w:320,h:180})};
    assert.deepEqual(viewfinderRect(view,{}),{x:880,y:720,w:640,h:360,aspect:16/9});
    assert.deepEqual(viewfinderRect(view,null),{x:800,y:600,w:800,h:600,aspect:4/3});
});

test("Quest lens controls select once per flick and repeat only adjustments",()=>{
    const stick=lensStick(), settings={mm:35,focus:5,aperture:0};
    const move=(x,y,t)=>stick.update([0,0,x,y],t,settings);
    assert.equal(move(.25,-.2,0),undefined);
    assert.deepEqual(move(0,-1,10),{mm:36});
    assert.equal(move(0,-1,200),undefined);
    assert.deepEqual(move(0,-1,360),{mm:36});
    assert.deepEqual(move(0,-1,1500),{mm:40});
    move(0,0,1510);
    move(1,.7,1520);
    assert.equal(move(.5,1,1600),undefined);
    assert.equal(stick.selected,1);
    move(0,0,1610);
    assert.deepEqual(move(0,1,1620),{focus:4.9});
    move(0,0,1630);
    move(1,0,1640);
    move(0,0,1650);
    assert.equal(move(0,1,1660),undefined);
    move(0,0,1670);
    assert.deepEqual(move(0,-1,1680),{aperture:.1});
    move(0,0,1690);
    move(1,0,1700);
    assert.equal(stick.selected,0);
    settings.mm=500;
    move(0,0,1710);
    assert.equal(move(0,-1,1720),undefined);
});

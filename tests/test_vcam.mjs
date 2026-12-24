import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../vendor/three/three.core.js";
import {makeTake,tracker,validPose} from "../js/imageViewer_vcamData.js";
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

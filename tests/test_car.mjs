import test from "node:test";
import assert from "node:assert/strict";
import { drive, pathKeys, validCar } from "../js/imageViewer_car.js";

test("even travel, chosen forward axis and optional orientation", () => {
    const points = [[0,0,0],[0,0,2],[0,0,6]];
    const keys = pathKeys(points,5,11,"+X",[0,0,0]);
    assert.deepEqual(keys.position.map(k => Math.round(k.v[2])),[0,1,2,3,4,5,6]);
    assert.ok(keys.rotation.every(k => k.v[1] === -90));
    assert.equal(pathKeys(points,5,11,"",[0,0,0]).rotation,undefined);
    assert.throws(() => pathKeys(points,2,2,"",[]));
});

test("reverse travel and overlapping wheel groups", () => {
    const carRig = {forward:"+Z",nodes:["1","1.2","3","4"]};
    assert.equal(validCar(carRig),false);
    const tracks = pathKeys([[0,0,0],[0,0,-8]],0,8,"",[0,0,0]);
    const at = {rotation:[0,0,0],position:[0,0,-3.5]};
    assert.equal(drive({carRig,tracks},3.5,at,2).distance,-3.5);
});

import * as S from "../js/imageViewer_scene3d.js";
import { recordDrive } from "../js/imageViewer_car.js";

function shot() {
    const target = S.makeLocatorItem("Goal");
    const car = S.makeModelItem({filename:"car.glb"});
    const scene = S.makeScene({items:[car,target],length:96,fps:24});
    car.carRig = {forward:"+Z",nodes:["0","1","2","3"],target:target.id,follow:60,drift:30,suspension:55};
    for (const [f,p] of [[0,[0,0,0]],[24,[0,0,12]],[36,[6,1,12]],[48,[12,0,12]]])
        S.setKeyframe(target,"position",f,p,"linear");
    return { scene, car, target, pose:f => S.evaluateIn(scene,car,f) };
}

test("locator chase responds to each control, seeks consistently and follows edits", () => {
    const { car,target,pose,scene } = shot();
    const turn = pose(30);
    assert.ok(turn.position[0] < 3 && turn.position[0] > 0);
    assert.ok(turn.drive.distance > 0 && turn.drive.roll && turn.drive.pitch && turn.drive.lift);
    pose(90);
    pose(4.5);
    assert.deepEqual(pose(30),turn);
    car.carRig.drift = 95;
    assert.ok(pose(30).position[2] > turn.position[2]);
    car.carRig.drift = 30;
    car.carRig.suspension = 100;
    assert.ok(Math.abs(pose(30).drive.lift) < Math.abs(turn.drive.lift));
    car.carRig.follow = 10;
    assert.ok(pose(30).position[0] < turn.position[0]);
    target.tracks.position[0].v[0] = 4;
    assert.equal(pose(0).position[0],4);
    scene.items.pop();
    assert.deepEqual(pose(30).position,car.position);
});

test("recorded drive survives locator deletion and scene round trip", () => {
    const { car,target,pose,scene } = shot();
    const live = pose(31);
    car.carRig.take = recordDrive(scene,car,target,f => S.evaluateIn(scene,target,f).position);
    scene.items.pop();
    const restored = S.parseScene(JSON.stringify(scene));
    assert.ok(S.isAnimatedScene(restored));
    assert.deepEqual(S.evaluateIn(restored,S.itemById(restored,car.id),31),live);
});

test("steering and individual axle tuning change the response without moving the path", () => {
    const { car,pose } = shot();
    const base = pose(30);
    car.carRig.steering = 0;
    assert.ok(pose(30).rotation[1] < base.rotation[1]);
    delete car.carRig.steering;
    for (const key of ["frontSpring","rearSpring","frontDamping","rearDamping"]) {
        car.carRig[key] = 90;
        const tuned = pose(30);
        assert.deepEqual(tuned.position,base.position);
        assert.notEqual(tuned.drive.pitch,base.drive.pitch);
        delete car.carRig[key];
    }
});

import * as T from "../vendor/three/three.core.js";
import { terrainContact } from "../js/imageViewer_car.js";

test("terrain contact respects model scale, bridges a tile edge and releases off terrain", () => {
    const body = new T.Group();
    body.scale.setScalar(2);
    body.position.y = 5;
    const wheels = [[1,2],[-1,2],[1,-2],[-1,-2]].map(([x,z]) =>
        ({center:new T.Vector3(x,0,z),radius:.5}));
    const contact = terrainContact(T,body,wheels,(x,z) => z > 0 ? 8+x : null);
    assert.deepEqual(contact.offsets.map(d => d.y),[3,1,2,2]);
    assert.equal(contact.shift.y,2);
    assert.equal(contact.pitch,0);
    assert.ok(contact.roll > 0);
    assert.equal(terrainContact(T,body,wheels,() => null),null);
});

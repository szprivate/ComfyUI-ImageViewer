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

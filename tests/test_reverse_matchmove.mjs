import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../vendor/three/three.core.js";
import {reversePose, reverseTarget} from "../js/imageViewer_reverseMatchmove.js";

function matrix({position,rotation,pivot}) {
    const obj = new T.Object3D();
    obj.position.fromArray(position).add(new T.Vector3(...pivot));
    obj.rotation.set(...rotation.map(n=>n*Math.PI/180));
    obj.scale.set(2,1,3);
    obj.updateMatrix();
    return obj.matrix.multiply(new T.Matrix4().makeTranslation(...pivot.map(n=>-n)));
}
function orbit(a) {
    return new T.Matrix4().makeRotationY(a).multiply(new T.Matrix4().makeTranslation(0,2,7));
}
for (const animated of [false,true]) test("full orbit preserves camera-space points on a "+(animated?"moving":"static")+" car",()=>{
    const fixed=orbit(1.3);
    let previous;
    for(let i=0;i<=120;i++){
        const moving=orbit(i*Math.PI/60);
        const parent=new T.Matrix4().makeRotationZ(animated?i/100:0).scale(new T.Vector3(2,2,2)).setPosition(3,4,5);
        const pose={position:[animated?i/10:0,1,3],rotation:[3,animated?i:0,5],pivot:[2,1,0]};
        const baked=reversePose(T,fixed,moving,parent,pose,previous);
        const before=moving.clone().invert().multiply(parent).multiply(matrix(pose));
        const after=fixed.clone().invert().multiply(parent).multiply(matrix({...pose,...baked}));
        before.elements.forEach((v,j)=>assert.ok(Math.abs(v-after.elements[j])<1e-8));
        previous=baked.rotation;
    }
});

test("rejects camera ancestors and children",()=>{
    const group={kind:"group",id:"world"}, camera={kind:"camera",id:"cam",parent:"world"};
    const child={kind:"model",id:"child",parent:"cam"}, car={kind:"group",id:"car",parent:"world"};
    const scene={items:[group,camera,child,car]};
    assert.equal(reverseTarget(scene,camera,group),false);
    assert.equal(reverseTarget(scene,camera,child),false);
    assert.equal(reverseTarget(scene,camera,car),true);
});

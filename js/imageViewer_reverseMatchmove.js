import * as S from "./imageViewer_scene3d.js";
import { angles } from "./imageViewer_cameraRig.js";

const rigid = ["position", "rotation"];
const close = (a,b) => a.elements.every((x,i) => Math.abs(x-b.elements[i]) <= 1e-6 * Math.max(1,Math.abs(x)));

export function reverseTarget(scene, camera, item) {
    return camera?.kind === "camera" && ["model","mesh","primitive","group","locator"].includes(item?.kind) &&
        S.canParent(scene, camera.id, item.id) && S.canParent(scene, item.id, camera.id);
}

// Cfixed^-1 Onew = Cmoving^-1 Oold. Conjugate the camera change into the
// object's parent space. Keep the pivot, scale, model offset and children intact.
export function reversePose(T, fixed, moving, parent, pose, previous) {
    const delta = fixed.clone().multiply(moving.clone().invert());
    if (parent) {
        if (!parent.determinant()) throw Error("The object's parent has zero scale.");
        delta.premultiply(parent.clone().invert()).multiply(parent);
    }
    const p = new T.Vector3(), q = new T.Quaternion(), scale = new T.Vector3();
    delta.decompose(p,q,scale);
    if (!close(delta,new T.Matrix4().compose(p,q,new T.Vector3(1,1,1))))
        throw Error("This hierarchy introduces shear or changing scale. Choose an unscaled parent group instead.");
    const pivot = new T.Vector3().fromArray(pose.pivot || [0,0,0]);
    const position = new T.Vector3().fromArray(pose.position).add(pivot).applyMatrix4(delta).sub(pivot);
    const local = new T.Quaternion().setFromEuler(new T.Euler(...pose.rotation.map(v=>v*Math.PI/180)));
    return {position:position.toArray(), rotation:angles(T,q.multiply(local),previous || pose.rotation)};
}

// Sample first. A failed frame must never leave a partially rewritten solve.
export function reverseBake(scene, view, camera, item, frame) {
    if (!reverseTarget(scene,camera,item)) throw Error("Choose a model or group outside the camera hierarchy.");
    if (!view?.libs || view._rendering || view._vcamStop) throw Error("Stop rendering or virtual camera tracking first.");
    if (!rigid.some(k=>camera.tracks?.[k]?.length)) throw Error("Choose a camera with motion keys.");
    if ([camera.tracks, ...Object.values(camera.layerTracks || {})].some(t => t?.pivot?.length || t?.scale?.length))
        throw Error("Bake the camera to a fixed pivot and scale first.");
    for (const it of [camera,item]) {
        if (S.lockedChannels(it).some(k=>rigid.includes(k.split(".")[0])))
            throw Error("Unlock position and rotation on " + it.name + " first.");
        if (it.ref || it.aim?.on || it.constraints?.length || it.carRig?.target || it.carRig?.take ||
            Object.values(it.layerTracks || {}).some(layer=>rigid.some(k=>layer[k]?.length)))
            throw Error("Bake driven or layered motion on " + it.name + " first.");
    }
    const cam = view._entries.get(camera.id), obj = view._entries.get(item.id);
    if (!cam?.camera || !obj || obj.top || view.scene3d !== scene) throw Error("Select a loaded scene object or its group.");
    const old = view.sceneFrame, tracks = {position:[], rotation:[]};
    const T = view.libs.THREE;
    const world = node => { node.updateWorldMatrix(true,false); return node.matrixWorld.clone(); };
    try {
        view.applyFrame(frame);
        const fixed = world(cam.camera), mount = view._parentWorld(camera)?.clone();
        const anchor = {position:cam.at.position.slice(), rotation:cam.at.rotation.slice()};
        if (!fixed.determinant()) throw Error("Camera scale cannot be zero.");
        for (let f=0; f<scene.length; f++) {
            view.applyFrame(f);
            if (mount && !close(mount,view._parentWorld(camera)))
                throw Error("Bake the moving camera mount to a standalone camera first.");
            const pose = reversePose(T,fixed,world(cam.camera),world(obj.root.parent),obj.at,tracks.rotation.at(-1)?.v);
            for (const k of rigid) tracks[k].push({f,v:pose[k],ease:"linear"});
        }
        return () => {
            item.tracks ||= {};
            for (const k of rigid) {
                camera[k] = anchor[k];
                delete camera.tracks[k];
                item[k] = tracks[k][frame].v.slice();
                item.tracks[k] = tracks[k];
            }
        };
    } finally { view.applyFrame(old); }
}

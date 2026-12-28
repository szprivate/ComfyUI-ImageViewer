// The grip line sets roll and width. Face the viewer so wrist rotations
// cannot turn the picture backwards or mirror the camera image.
export function placeMonitor(T, monitor, head, left, right, aspect) {
    const eye=new T.Vector3().copy(head.position);
    const across=new T.Vector3();
    let width=.32;
    if (left && right) {
        monitor.position.copy(left.position).lerp(right.position,.5);
        across.subVectors(right.position,left.position);
        width=T.MathUtils.clamp(across.length(),.18,.85);
    } else {
        const grip=left || right;
        if (!grip) return false;
        monitor.position.copy(grip.position).add(new T.Vector3(0,.15,0));
    }
    const normal=eye.sub(monitor.position);
    if (normal.length()<.15) return false;
    normal.normalize();
    const horizontal=new T.Vector3(1,0,0).applyQuaternion(head.orientation);
    if (across.projectOnPlane(normal).length()<.08) across.copy(horizontal).projectOnPlane(normal);
    if (across.lengthSq()<1e-6) return false;
    if (across.dot(horizontal)<0) across.negate();
    across.normalize();
    const up=new T.Vector3().crossVectors(normal,across);
    monitor.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(across,up,normal));
    width=Math.min(width,.55*aspect);
    monitor.scale.set(width,width/aspect,1);
    return true;
}

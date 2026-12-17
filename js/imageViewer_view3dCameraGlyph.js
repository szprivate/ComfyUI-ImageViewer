// imageViewer_view3dCameraGlyph.js
// A scene camera as the 3D view draws it: a camera-shaped icon and its frustum, sized by the camera's
// own settings (imageViewer_cameraGlyph.js). Stands where three's CameraHelper stood (`entry.helper`):
// a Group at the scene root whose matrix IS the camera's world matrix, with update() / dispose(), so the
// code that shows, hides, picks and sorts the helper onto the Display menu's layers keeps working.

import {
    cameraDisplayOf, cameraIconSegments, frustumSegments, ICON_UNIT, FRUSTUM_UNIT,
} from "./imageViewer_cameraGlyph.js";
import { shiftOf } from "./imageViewer_cameraLens.js";

const ICON_COLOR = 0xd8d8d8;
const FRUSTUM_COLOR = 0x8a8a8a;

/**
 * `camera`: the item's three camera (entry.camera); `getItem()` the item as it is now; `getScale()` the
 * scene's scale (the grid's), which both standards follow.
 */
export function makeCameraGlyph(THREE, camera, getItem, getScale = () => 1) {
    const group = new THREE.Group();
    group.name = "cameraglyph";
    group.matrix = camera.matrixWorld;
    group.matrixAutoUpdate = false;
    group.userData.imageViewerCameraHelper = true;

    const iconGeo = new THREE.BufferGeometry();
    iconGeo.setAttribute("position", new THREE.Float32BufferAttribute(cameraIconSegments(), 3));
    const icon = new THREE.LineSegments(iconGeo, new THREE.LineBasicMaterial({ color: ICON_COLOR, toneMapped: false }));
    icon.name = "cameraicon";
    // The Display menu's Cameras, not Curves: the icon and frustum are lines, and a line is a
    // curve to displayKindOf unless it says otherwise (Sebastian 2026-12-17, issue #379).
    icon.userData.imageViewerCameraHelper = true;
    group.add(icon);

    const frGeo = new THREE.BufferGeometry();
    const frustum = new THREE.LineSegments(frGeo, new THREE.LineBasicMaterial({
        color: FRUSTUM_COLOR, toneMapped: false, transparent: true, opacity: 0.8 }));
    frustum.name = "camerafrustum";
    frustum.userData.imageViewerCameraHelper = true;
    group.add(frustum);

    let sig = "";
    group.update = () => {
        const item = getItem() || {};
        const d = cameraDisplayOf(item);
        const scale = Math.max(1e-6, Number(getScale()) || 1);
        icon.scale.setScalar(d.icon * scale);
        frustum.visible = d.frustum;
        // The picture's own lens, not the view's overscanned one while looked through (_applyLens keeps it).
        const ud = camera.userData || {};
        const ortho = camera.isOrthographicCamera ? (ud.orthoItem || (camera.right - camera.left)) : null;
        const fov = ud.itemFov || camera.fov || 35;
        const aspect = ud.itemAspect || camera.aspect || 16 / 9;
        const shift = shiftOf(item);
        const length = d.frustumSize * FRUSTUM_UNIT * scale;
        const next = `${d.frustum}|${fov}|${aspect}|${shift}|${length}|${ortho}`;
        if (next === sig || !d.frustum) return;
        sig = next;
        const pts = frustumSegments({ fov, aspect, shift, length, ortho });
        frGeo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
        frGeo.computeBoundingSphere();
    };
    group.dispose = () => {
        iconGeo.dispose(); icon.material.dispose();
        frGeo.dispose(); frustum.material.dispose();
    };
    group.iconLength = () => ICON_UNIT * cameraDisplayOf(getItem() || {}).icon * Math.max(1e-6, Number(getScale()) || 1);
    group.update();
    return group;
}

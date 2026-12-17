// imageViewer_view3dChiselCloud.js
//
// The "New world from the scene's geometry" dialog's point cloud in the 3D view (Sebastian 2026-12-17): what its
// cameras see of the blockout, from the same depth the thumbnails show (imageViewer_chiselWorld.js `mergeCloud`),
// coloured by how many cameras see each spot. Shown instead of the blockout while the dialog says
// "Show: Point cloud"; the dialog redraws it whenever the cameras or the geometry change.
//
// The cloud is one THREE.Points at the scene's root, not a scene item: not saved, not pickable, never in a render
// (`_renderHideOverlays`) nor in the depth pass (renderDepth leaves points out). The blockout is hidden the way Solo
// hides (imageViewer_view3dIsolate.js): its meshes go onto ISOLATE_LAYER before each viewport frame (`_cwApply`, from
// `_dispApply`), so the cameras' depth pass - which sees every layer - still renders them.
import { ISOLATE_LAYER } from "./imageViewer_view3dIsolate.js";

const noRaycast = () => {};

export const View3DChiselCloudMixin = {
    /**
     * Show `cloud` ({positions, colors, cell} from mergeCloud) or nothing (null). `hideSolids`: the blockout's meshes
     * are hidden while the cloud is up.
     */
    chiselCloudShow(cloud, { hideSolids = true } = {}) {
        const { THREE } = this.libs || {};
        if (!THREE || !this.scene) return false;
        this._cwDrop();
        if (cloud && cloud.positions && cloud.positions.length) {
            const g = new THREE.BufferGeometry();
            g.setAttribute("position", new THREE.Float32BufferAttribute(cloud.positions, 3));
            if (cloud.colors && cloud.colors.length === cloud.positions.length) {
                g.setAttribute("color", new THREE.Float32BufferAttribute(cloud.colors, 3));
            }
            const pts = new THREE.Points(g, new THREE.PointsMaterial({
                size: Math.max(1e-4, (cloud.cell || 0.02) * 1.4), sizeAttenuation: true,
                vertexColors: !!g.getAttribute("color"), color: 0xffffff, toneMapped: false,
            }));
            pts.name = "chiselcloud";
            pts.raycast = noRaycast;
            pts.userData.imageViewerChiselCloud = true;
            this.scene.add(pts);
            this._cwPoints = pts;
        }
        this._cwHide = !!(cloud && hideSolids);
        this.requestRender();
        return true;
    },

    /** The cloud as drawn: {points, hidesSolids} (tests read it). */
    chiselCloudState() {
        const p = this._cwPoints;
        return { points: p ? p.geometry.getAttribute("position").count : 0, hidesSolids: !!this._cwHide };
    },

    _cwDrop() {
        const p = this._cwPoints;
        if (p) {
            if (p.parent) p.parent.remove(p);
            p.geometry.dispose();
            p.material.dispose();
        }
        this._cwPoints = null;
        this._cwHide = false;
    },

    /** Before a viewport frame: the blockout's meshes off the view while the cloud stands in for them. */
    _cwApply() {
        if (!this._cwHide || this._rendering) return;
        for (const entry of this._entries.values()) {
            if (!entry.root || (entry.item && (entry.item.kind === "camera" || entry.item.kind === "light"))) continue;
            entry.root.traverse((o) => {
                if (!o.isMesh || o.name === "imageplane" || o.name === "splatbounds") return;
                if (o.userData && (o.userData.imageViewerSplat || o.userData.imageViewerSplatBounds)) return;
                o.layers.set(ISOLATE_LAYER);
            });
        }
    },
};

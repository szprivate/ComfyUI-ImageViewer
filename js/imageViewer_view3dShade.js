// imageViewer_view3dShade.js
// An item's simple shader in the view (View3DShadeMixin, on Model3DView).
//
// `item.shade` (imageViewer_shadeData.js) puts one MeshStandardMaterial - its colour,
// roughness and metalness - on every mesh the item owns, in place of the file's own
// materials. It goes in as the mesh's ORIGINAL (`_originals`), so the shading modes
// (Clay, wireframe, path traced), templates and renders all work on it as they do on
// a file's material; the file's own is kept on the mesh (`userData.ivShadeOwn`) and
// comes back when the shader is taken off. Materials are shared by look.
import { cleanShade, canShade, shadeKey } from "./imageViewer_shadeData.js";

export const View3DShadeMixin = {
    /** From applyFrame: (re)shade the items whose shader, object or meshes changed. */
    _shadeSync() {
        if (!this.scene3d || !this._originals) return;
        const size = this._originals.size;
        for (const item of this.scene3d.items || []) {
            const entry = this._entries.get(item.id);
            if (!entry) continue;
            const shade = canShade(item) ? cleanShade(item.shade) : null;
            const key = shade ? shadeKey(shade) : "";
            const sig = key ? `${key}|${entry.object ? entry.object.uuid : ""}|${size}` : "";
            if ((entry._shadeSig || "") === sig) continue;
            entry._shadeSig = sig;
            this._shadeEntry(entry, item.id, shade);
        }
    },

    /** The meshes an item owns (not what hangs under it as items of their own). */
    _shadeMeshes(entry, id) {
        const out = [];
        const walk = (node) => {
            for (const child of node.children) {
                const owner = child.userData && child.userData.imageViewerItemId;
                if (owner && owner !== id) continue;
                if (child.isMesh && this._originals.has(child)
                    && child.name !== "imageplane" && child.name !== "splatbounds") out.push(child);
                walk(child);
            }
        };
        if (entry.root) walk(entry.root);
        return out;
    },

    _shadeEntry(entry, id, shade) {
        for (const mesh of this._shadeMeshes(entry, id)) {
            const own = mesh.userData.ivShadeOwn;
            let mat;
            if (!shade) {
                if (!own) continue;
                delete mesh.userData.ivShadeOwn;
                mat = own;
            } else {
                if (!own) mesh.userData.ivShadeOwn = this._originals.get(mesh);
                mat = this._shadeMaterial(shade, mesh, mesh.userData.ivShadeOwn);
            }
            this._originals.set(mesh, mat);
            if (!(this._templated && this._templated.has(mesh))) this._lookOn(mesh, mat);
        }
        this.requestRender();
    },

    /** One material per look (and per flat / one-sided need), shared by every mesh that has it. */
    _shadeMaterial(shade, mesh, own) {
        const { THREE } = this.libs;
        const flat = !(mesh.geometry && mesh.geometry.attributes && mesh.geometry.attributes.normal);
        const ownMat = Array.isArray(own) ? own[0] : own;
        const side = ownMat && ownMat.side === THREE.DoubleSide ? THREE.DoubleSide : THREE.FrontSide;
        const key = `${shadeKey(shade)}|${flat ? "f" : "s"}|${side}`;
        const mats = this._shadeMats || (this._shadeMats = new Map());
        let mat = mats.get(key);
        if (!mat) {
            const physical = shade.transmission || shade.clearcoat || shade.sheen;
            const Material = physical ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial;
            mat = new Material({
                ...(physical ? { transmission: shade.transmission || 0, clearcoat: shade.clearcoat || 0,
                    sheen: shade.sheen || 0, sheenColor: new THREE.Color(shade.color) } : {}),
                color: new THREE.Color(shade.color), roughness: shade.roughness, metalness: shade.metalness,
                flatShading: flat, side });
            mat.name = "imageViewerShade";
            mat.userData.ivShade = true;       // shared: never disposed with a mesh
            mats.set(key, mat);
        }
        return mat;
    },

    /** The look an item's meshes have now (for tests): [{color, roughness, metalness}] of its shaded meshes. */
    shadeInfo(id) {
        const entry = this._entries && this._entries.get(id);
        if (!entry) return [];
        return this._shadeMeshes(entry, id).map((m) => {
            const o = this._originals.get(m);
            return o && o.userData && o.userData.ivShade
                ? { color: `#${o.color.getHexString()}`, roughness: o.roughness, metalness: o.metalness } : null;
        });
    },
};

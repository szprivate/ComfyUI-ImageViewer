// A one-frame copy of the evaluated scene. USD ownership stays with the viewer.
import { api } from "../../scripts/api.js";
import { notice } from "./imageViewer_exportUI.js";

const endpoint = () => api.apiURL("/imageviewer/blender");
export const blenderEngine = (value) => value === "cycles" || value === "eevee";

export async function blenderJob(job) {
    const response = await fetch(endpoint(), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(job),
    });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "Blender unavailable");
    return response;
}

export async function checkBlender(select) {
    const ready = await fetch(endpoint()).then(r => r.json()).then(j => j.available).catch(() => false);
    for (const option of select.options) if (blenderEngine(option.value)) {
        option.disabled = !ready;
        if (!ready) option.textContent += " (unavailable)";
    }
}

function texture(view, map) {
    if (!map?.image) return null;
    const canvas = view.doc.createElement("canvas");
    const scale = Math.min(1, 4096 / Math.max(map.image.width, map.image.height));
    canvas.width = map.image.width * scale;
    canvas.height = map.image.height * scale;
    const ctx = canvas.getContext("2d");
    if (!map.flipY) { ctx.translate(0, canvas.height); ctx.scale(1, -1); }
    ctx.drawImage(map.image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL().split(",")[1];
}

export function snapshot(view, cam, width, height) {
    const { Vector3, Matrix4 } = view.libs.THREE;
    view.scene.updateMatrixWorld(true);
    cam.updateWorldMatrix(true, false);
    const p = cam.projectionMatrix.elements, ortho = !!cam.isOrthographicCamera;
    const camera = { matrix: cam.matrixWorld.toArray(), x: p[0], ortho, near: cam.near, far: cam.far,
        sx: ortho ? -p[12] : p[8], sy: ortho ? -p[13] : p[9] };
    const meshes = [], lights = [];
    let count = 0;
    for (const obj of view._ptContent(cam)) {
        const g = obj.geometry, { position, uv, normal } = g.attributes;
        const groups = Array.isArray(obj.material) ? g.groups : [{ start: 0, count: g.index?.count ?? position.count }];
        if (obj.isSkinnedMesh) obj.skeleton.update();
        for (const group of groups) {
            const m = Array.isArray(obj.material) ? obj.material[group.materialIndex] : obj.material;
            if (!m?.visible) continue;
            const material = { color: m.color.toArray(), roughness: m.roughness ?? 0.8, metalness: m.metalness ?? 0,
                opacity: m.opacity, emission: m.emissive?.clone().multiplyScalar(m.emissiveIntensity ?? 1).toArray() || [0,0,0],
                map: texture(view, m.map) };
            const v = [], f = [], coords = [], normals = [], ids = new Map();
            const end = Math.min(group.start + group.count, g.drawRange.start + g.drawRange.count, g.index?.count ?? position.count);
            for (let i = Math.max(group.start, g.drawRange.start); i + 2 < end; i += 3) {
                const face = [];
                for (let k = i; k < i + 3; k++) {
                    const j = g.index ? g.index.getX(k) : k;
                    if (!ids.has(j)) {
                        ids.set(j, v.length);
                        v.push(obj.getVertexPosition(j, new Vector3()).toArray());
                        if (uv) coords.push([uv.getX(j), uv.getY(j)]);
                        if (normal && !obj.isSkinnedMesh) normals.push(new Vector3().fromBufferAttribute(normal, j).toArray());
                    }
                    face.push(ids.get(j));
                }
                if (new Set(face).size === 3) f.push(face);
            }
            if (!f.length) continue;
            for (let i = 0; i < (obj.isInstancedMesh ? obj.count : 1); i++) {
                if ((count += v.length) > 2000000) throw new Error("Scene exceeds the Blender transfer limit");
                const world = obj.matrixWorld.clone();
                if (obj.isInstancedMesh) {
                    const instance = new Matrix4();
                    obj.getMatrixAt(i, instance);
                    world.multiply(instance);
                }
                meshes.push({ name: obj.name || obj.parent?.name || "Mesh", matrix: world.toArray(), v, f,
                    uv: coords, normals, material });
            }
        }
    }
    view.scene.traverseVisible(o => {
        if (!o.isLight || !o.layers.test(cam.layers)) return;
        const type = o.isDirectionalLight ? "SUN" : o.isPointLight ? "POINT" : o.isSpotLight ? "SPOT" : o.isRectAreaLight ? "AREA" : null;
        if (!type) return;
        const pos = o.getWorldPosition(new Vector3());
        const dir = o.target ? o.target.getWorldPosition(new Vector3()).sub(pos) : o.getWorldDirection(new Vector3());
        lights.push({ type, color: o.color.toArray(), energy: o.intensity * (type === "SUN" ? 1 : 4*Math.PI),
            position: pos.toArray(), direction: dir.toArray() });
    });
    return { meshes, lights, camera, width, height, background: view.scene.background?.isColor
        ? view.scene.background.toArray() : [0.2,0.2,0.2], transparent: view._rendering?.opts.background === "transparent" };
}

export async function sendScene(view, op) {
    try {
        const cam = view.activeCameraObject();
        const width = view.canvas.width, height = view.canvas.height;
        const result = await blenderJob({ op, ...snapshot(view, cam, width, height) });
        if (op === "live") {
            notice("info", "Snapshot sent", "Run scripts/blender_live.py in Blender on the ComfyUI host to receive updates.");
            return;
        }
        const link = view.doc.createElement("a");
        link.href = URL.createObjectURL(await result.blob());
        link.download = "scene.blend";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    } catch (e) { notice("error", "Blender export failed", e.message); }
}

export async function blenderFrame(view, frame, width, height, settings) {
    // Prepare the same camera gate, animation and native fallback as the viewport.
    const fallback = view.renderFrame(frame, width, height);
    try {
        const result = await blenderJob({ op: settings.renderer, samples: settings.samples, bounces: settings.bounces,
            ...snapshot(view, view._rendering.cam, width, height) });
        const blob = await result.blob();
        return await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
        });
    } catch (e) {
        notice("warn", "Using native renderer", e.message);
        return fallback;
    }
}

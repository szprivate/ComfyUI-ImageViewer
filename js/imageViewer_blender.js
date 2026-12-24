// A one-frame copy of the evaluated scene. USD ownership stays with the viewer.
import { api } from "../../scripts/api.js";
import { notice } from "./imageViewer_exportUI.js";

const endpoint = () => api.apiURL("/imageviewer/blender");
export const blenderEngine = (value) => value === "cycles" || value === "eevee";

export async function blenderJob(job) {
    const response = await fetch(endpoint(), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(job),
    });
    if (!response.ok) {
        const { error } = await response.json().catch(() => ({}));
        const missing = response.status === 404 || response.status === 405;
        throw new Error(error || (missing
            ? "Blender bridge missing. Update Image Viewer on the ComfyUI host, restart ComfyUI and reload this page."
            : `Blender request failed (HTTP ${response.status}). Check the ComfyUI server log.`));
    }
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

export function snapshot(view, cam, width, height, skipMaps = false, wholeScene = false) {
    const { Vector3, Matrix4 } = view.libs.THREE;
    view.scene.updateMatrixWorld(true);
    function cameraData(cam, name) {
        cam.updateWorldMatrix(true, false);
        const p = cam.projectionMatrix.elements, ortho = !!cam.isOrthographicCamera;
        return { name, matrix: cam.matrixWorld.toArray(), x: p[0], ortho, near: cam.near, far: cam.far,
            sx: ortho ? -p[12] : p[8], sy: ortho ? -p[13] : p[9] };
    }
    const camera = cameraData(cam, "Viewport"), cameras = [];
    const lens = view._entries?.get(cam.userData?.imageViewerItemId)?.item;
    if (lens?.fStop) Object.assign(camera, {fStop:lens.fStop, focusDistance:lens.focusDistance});
    if (wholeScene) for (const entry of view._entries?.values() || []) {
        if (!entry.camera) continue;
        if (entry.camera === cam) camera.name = entry.item.name;
        else cameras.push({...cameraData(entry.camera, entry.item.name), fStop:entry.item.fStop, focusDistance:entry.item.focusDistance});
    }
    const meshes = [], lights = [];
    let count = 0;
    for (const obj of view._ptContent(wholeScene ? null : cam)) {
        let owner = obj;
        while (owner && !owner.userData.imageViewerItemId) owner = owner.parent;
        const item = owner && view._entries?.get(owner.userData.imageViewerItemId)?.item;
        const graph = item?.blenderGraph;
        const g = obj.geometry, { position, uv, normal } = g.attributes;
        const groups = Array.isArray(obj.material) ? g.groups : [{ start: 0, count: g.index?.count ?? position.count }];
        if (obj.isSkinnedMesh) obj.skeleton.update();
        for (const group of groups) {
            const m = Array.isArray(obj.material) ? obj.material[group.materialIndex] : obj.material;
            if (!m?.visible) continue;
            const material = { graph: graph || undefined, color: m.color.toArray(), roughness: m.roughness ?? 0.8, metalness: m.metalness ?? 0,
                transmission: m.transmission || 0, clearcoat: m.clearcoat || 0, sheen: m.sheen || 0,
                opacity: m.opacity, emission: m.emissive?.clone().multiplyScalar(m.emissiveIntensity ?? 1).toArray() || [0,0,0],
                normalMap: skipMaps ? null : texture(view, m.normalMap),
                map: skipMaps ? null : texture(view, m.map) };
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
                meshes.push({ key: obj.uuid + "/" + i + "/" + group.start, name: item?.name || obj.name || obj.parent?.name || "Mesh", matrix: world.toArray(), v, f,
                    uv: coords, normals, material });
            }
        }
    }
    view.scene.traverseVisible(o => {
        if (!o.isLight || (!wholeScene && !o.layers.test(cam.layers))) return;
        const type = o.isDirectionalLight ? "SUN" : o.isPointLight ? "POINT" : o.isSpotLight ? "SPOT" : o.isRectAreaLight ? "AREA" : null;
        if (!type) return;
        const pos = o.getWorldPosition(new Vector3());
        const dir = o.target ? o.target.getWorldPosition(new Vector3()).sub(pos) : o.getWorldDirection(new Vector3());
        lights.push({ type, color: o.color.toArray(), energy: o.intensity * (type === "SUN" ? 1 : 4*Math.PI),
            position: pos.toArray(), direction: dir.toArray() });
    });
    return { meshes, lights, camera, cameras, width, height, background: view.scene.background?.isColor
        ? view.scene.background.toArray() : [0.2,0.2,0.2], transparent: view._rendering?.opts.background === "transparent" };
}

export function animation(view, width, height) {
    const current = view.sceneFrame, count = view.scene3d.length;
    if (!(count > 0 && count <= 120)) throw new Error("Export 1–120 frames at a time.");
    let shot;
    try {
        for (let frame = 0; frame < count; frame++) {
            view.applyFrame(frame);
            const sample = snapshot(view, view.activeCameraObject(), width, height, !!shot, true);
            if (!shot) {
                shot = sample;
                shot.fps = view.scene3d.fps;
                shot.camera.frames = [];
                for (const extra of shot.cameras) extra.frames = [];
                if (shot.meshes.reduce((n, m) => n + m.v.length, 0) * count > 1000000)
                    throw new Error("Reduce the frame count or geometry for animated export.");
                for (const mesh of shot.meshes) mesh.frames = [];
            }
            if (sample.meshes.length !== shot.meshes.length) throw new Error("Animated export needs stable visibility.");
            if (sample.cameras.length !== shot.cameras.length || sample.camera.name !== shot.camera.name)
                throw new Error("Export needs a stable camera set.");
            const { frames, ...cam } = sample.camera;
            shot.camera.frames.push(cam);
            sample.cameras.forEach(({frames, ...data}, i) => {
                if (shot.cameras[i]?.name !== data.name) throw new Error("Export needs a stable camera set.");
                shot.cameras[i].frames.push(data);
            });
            sample.meshes.forEach((mesh, i) => {
                const base = shot.meshes[i];
                if (base.key !== mesh.key || base.v.length !== mesh.v.length || JSON.stringify(base.f) !== JSON.stringify(mesh.f))
                    throw new Error("Animated export needs stable mesh topology.");
                const pose = { matrix: mesh.matrix };
                if (mesh.v.some((v, j) => v.some((x, k) => x !== base.v[j][k]))) pose.v = mesh.v;
                base.frames.push(pose);
            });
        }
        return shot;
    } finally { view.applyFrame(current); }
}

export async function sendScene(view, op) {
    try {
        const cam = view.activeCameraObject();
        const width = view.canvas.width, height = view.canvas.height;
        const animated = op === "animation" || op === "open_animation";
        const open = op === "open_scene" || op === "open_animation";
        const scene = animated ? animation(view, width, height) : snapshot(view, cam, width, height, false, true);
        const result = await blenderJob({ op: open ? "open_scene" : "blend", ...scene });
        if (open) {
            const { file } = await result.json();
            notice("info", "Opening Blender", "Save changes in ~/.imageviewer/scenes/" + file + " to read materials back.");
            return;
        }
        const link = view.doc.createElement("a");
        link.href = URL.createObjectURL(await result.blob());
        link.download = "scene.blend";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    } catch (e) { notice("error", "Blender export failed", e.message); }
}

export async function blenderFrame(view, frame, width, height, settings, worker) {
    // Prepare the same camera gate, animation and native fallback as the viewport.
    const fallback = view.renderFrame(frame, width, height);
    try {
        const result = await blenderJob({ op: settings.renderer, worker, device: settings.device, denoise: settings.denoise, samples: settings.samples, bounces: settings.bounces,
            ...snapshot(view, view._rendering.cam, width, height) });
        const blob = await result.blob();
        return await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
        });
    } catch (e) {
        if (worker !== undefined) throw e;
        notice("warn", "Using native renderer", e.message);
        return fallback;
    }
}

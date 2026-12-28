// A one-frame copy of the evaluated scene. USD ownership stays with the viewer.
import { lensSettings, renderExposure } from "./imageViewer_renderOptics.js";
import { api } from "../../scripts/api.js";
import { notice } from "./imageViewer_exportUI.js";

const endpoint = () => api.apiURL("/imageviewer/blender");
export const blenderEngine = (value) => value === "cycles" || value === "eevee";

// One JSON manifest followed by little-endian 32-bit geometry buffers.
function sceneBody(job) {
    const chunks = [];
    let offset = 0;
    const manifest = JSON.stringify(job, (_, value) => {
        if (!ArrayBuffer.isView(value)) return value;
        const range = { offset, length: value.length };
        for (let i = 0; i < value.length; i += 262144)
            chunks.push(new Blob([value.subarray(i, i + 262144)]));
        offset += value.byteLength;
        return range;
    });
    const body = new FormData();
    body.append("manifest", manifest);
    body.append("geometry", new Blob(chunks), "geometry.bin");
    return body;
}

export async function blenderJob(job) {
    const response = await fetch(endpoint(), {
        method: "POST", ...(job.meshes ? { headers: { "X-Viewer-Scene": "1" }, body: sceneBody(job) } :
            { headers: { "Content-Type": "application/json" }, body: JSON.stringify(job) }),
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

export function snapshot(view, cam, width, height, skipMaps = false, wholeScene = false, cache = null) {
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
    function groupData(obj, m, graph, key, start, end) {
        const g = obj.geometry, { position, uv, normal } = g.attributes;
        const saved = cache?.get(key);
        // Three.js increments attribute versions on upload requests. Rebuild on
        // topology changes so animation() can still validate the compact faces.
        if (saved && saved.start === start && saved.end === end && saved.position.count === position.count &&
            saved.index === g.index && (!g.index || (g.index.version != null && saved.indexVersion === g.index.version))) {
            const { data, order } = saved;
            if (saved.position === position && position.version != null && saved.version === position.version &&
                !obj.isSkinnedMesh && !obj.morphTargetInfluences &&
                obj.getVertexPosition === view.libs.THREE.Mesh?.prototype.getVertexPosition) return data;
            // Only changed poses need their own buffer. Keep one scratch array per group.
            const v = saved.scratch ??= new Float32Array(data.v.length);
            const temp = new Vector3();
            for (let i = 0; i < v.length; i += 3)
                obj.getVertexPosition(order[i / 3], temp).toArray(v, i);
            return { v, f: data.f };
        }
        const material = { graph: graph || undefined, color: m.color.toArray(), roughness: m.roughness ?? 0.8, metalness: m.metalness ?? 0,
            transmission: m.transmission || 0, clearcoat: m.clearcoat || 0, sheen: m.sheen || 0,
            opacity: m.opacity, emission: m.emissive?.clone().multiplyScalar(m.emissiveIntensity ?? 1).toArray() || [0,0,0],
            normalMap: skipMaps ? null : texture(view, m.normalMap),
            map: skipMaps ? null : texture(view, m.map) };
        const size = Math.min(position.count, end - start);
        const ids = new Int32Array(position.count).fill(-1);
        const points = new Float32Array(size * 3), indices = new Int32Array(end - start);
        const tex = new Float32Array(uv ? size * 2 : 0);
        const directions = new Float32Array(normal && !obj.isSkinnedMesh ? size * 3 : 0);
        const order = cache ? new Uint32Array(size) : null;
        const temp = new Vector3();
        let vertices = 0, used = 0;
        for (let i = start; i + 2 < end; i += 3) {
            for (let k = i; k < i + 3; k++) {
                const j = g.index ? g.index.getX(k) : k;
                if (j < 0 || j >= position.count) throw new Error("Invalid mesh index");
                if (ids[j] === -1) {
                    ids[j] = vertices;
                    if (order) order[vertices] = j;
                    obj.getVertexPosition(j, temp).toArray(points, vertices * 3);
                    if (uv) {
                        tex[vertices * 2] = uv.getX(j);
                        tex[vertices * 2 + 1] = uv.getY(j);
                    }
                    if (directions.length) temp.fromBufferAttribute(normal, j).toArray(directions, vertices * 3);
                    vertices++;
                }
                indices[used++] = ids[j];
            }
            const a = indices[used-3], b = indices[used-2], c = indices[used-1];
            if (a === b || b === c || a === c) used -= 3;
        }
        if (!used) return null;
        const data = { v: points.subarray(0, vertices * 3), f: indices.subarray(0, used),
            uv: tex.subarray(0, vertices * 2), normals: directions.subarray(0, vertices * 3), material };
        cache?.set(key, { data, order, start, end, position, version: position.version,
            index: g.index, indexVersion: g.index?.version });
        return data;
    }
    const meshes = [], lights = [];
    for (const obj of view._ptContent(wholeScene ? null : cam)) {
        let owner = obj;
        while (owner && !owner.userData.imageViewerItemId) owner = owner.parent;
        const item = owner && view._entries?.get(owner.userData.imageViewerItemId)?.item;
        const graph = item?.blenderGraph;
        const g = obj.geometry, { position } = g.attributes;
        const groups = Array.isArray(obj.material) ? g.groups : [{ start: 0, count: g.index?.count ?? position.count }];
        if (obj.isSkinnedMesh) obj.skeleton.update();
        for (const group of groups) {
            const m = Array.isArray(obj.material) ? obj.material[group.materialIndex] : obj.material;
            if (!m?.visible) continue;
            const end = Math.min(group.start + group.count, g.drawRange.start + g.drawRange.count, g.index?.count ?? position.count);
            const start = Math.max(group.start, g.drawRange.start);
            if (start + 2 >= end) continue;
            const key = obj.uuid + "/0/" + group.start;
            const data = groupData(obj, m, graph, key, start, end);
            if (!data) continue;
            const source = meshes.length;
            for (let i = 0; i < (obj.isInstancedMesh ? obj.count : 1); i++) {
                const world = obj.matrixWorld.clone();
                if (obj.isInstancedMesh) {
                    const instance = new Matrix4();
                    obj.getMatrixAt(i, instance);
                    world.multiply(instance);
                }
                meshes.push({ key: obj.uuid + "/" + i + "/" + group.start, name: item?.name || obj.name || obj.parent?.name || "Mesh",
                    matrix: world.toArray(), ...(i ? { source } : data) });
            }
        }
    }
    view.scene.traverseVisible(o => {
        if (!o.isLight || (!wholeScene && !o.layers.test(cam.layers))) return;
        const type = o.isDirectionalLight ? "SUN" : o.isPointLight ? "POINT" : o.isSpotLight ? "SPOT" : o.isRectAreaLight ? "AREA" : null;
        if (!type) return;
        const pos = o.getWorldPosition(new Vector3());
        const dir = o.target ? o.target.getWorldPosition(new Vector3()).sub(pos) : o.getWorldDirection(new Vector3());
        lights.push({ key: o.uuid, type, color: o.color.toArray(), energy: o.intensity * (type === "SUN" ? 1 : 4*Math.PI),
            position: pos.toArray(), direction: dir.toArray() });
    });
    return { meshes, lights, camera, cameras, width, height, background: view.scene.background?.isColor
        ? view.scene.background.toArray() : [0.2,0.2,0.2], transparent: view._rendering?.opts.background === "transparent" };
}

const sameValues = (a, b) => a === b || (a?.length === b?.length && a.every((x, i) => x === b[i]));

// Store the two ends of a hold as one record. Transform and shape tracks
// are independent so moving a deformed object doesn't duplicate its vertices.
function record(track, data, frame) {
    const last = track[track.length - 1];
    if (last && Object.keys(data).every(k => Array.isArray(data[k])
        ? sameValues(data[k], last[k]) : data[k] === last[k])) {
        last.end = frame;
    } else track.push({ ...data, frame });
}

export async function animation(view, width, height) {
    const current = view.sceneFrame, count = view.scene3d.length;
    if (!Number.isSafeInteger(count) || count < 1 || count > 18000) throw new Error("Export 1–18,000 frames at a time.");
    const cache = new Map();
    let shot, retained = 0, lastYield = performance.now();
    try {
        for (let frame = 0; frame < count; frame++) {
            view.applyFrame(frame);
            const sample = snapshot(view, view.activeCameraObject(), width, height, !!shot, true, cache);
            if (!shot) {
                shot = sample;
                shot.frameCount = count;
                shot.fps = view.scene3d.fps;
                shot.camera.frames = [];
                for (const extra of shot.cameras) extra.frames = [];
                for (const mesh of shot.meshes) mesh.frames = [];
                for (const light of shot.lights) light.frames = [];
            }
            if (sample.meshes.length !== shot.meshes.length) throw new Error("Animated export needs stable visibility.");
            if (sample.cameras.length !== shot.cameras.length || sample.camera.name !== shot.camera.name)
                throw new Error("Export needs a stable camera set.");
            const { frames, ...cam } = sample.camera;
            record(shot.camera.frames, cam, frame + 1);
            if (sample.lights.length !== shot.lights.length) throw new Error("Export needs stable lights.");
            sample.lights.forEach(({frames, ...data}, i) => {
                const base = shot.lights[i];
                if (base.key !== data.key || base.type !== data.type) throw new Error("Export needs stable lights.");
                record(base.frames, data, frame + 1);
            });
            sample.cameras.forEach(({frames, ...data}, i) => {
                if (shot.cameras[i]?.name !== data.name) throw new Error("Export needs a stable camera set.");
                record(shot.cameras[i].frames, data, frame + 1);
            });
            sample.meshes.forEach((mesh, i) => {
                const base = shot.meshes[i];
                if (base.key !== mesh.key || base.source !== mesh.source || base.v?.length !== mesh.v?.length ||
                    base.f?.length !== mesh.f?.length || (mesh.f !== base.f && mesh.f?.some((x, j) => x !== base.f[j])))
                    throw new Error("Animated export needs stable mesh topology.");
                record(base.frames, { matrix: mesh.matrix }, frame + 1);
                if (!sameValues(mesh.v, base.v)) {
                    const shapes = base.shapes ??= [];
                    const last = shapes[shapes.length - 1];
                    if (last?.end === frame && sameValues(last.v, mesh.v)) {
                        last.end++;
                        return;
                    }
                    retained += mesh.v.byteLength;
                    if (retained > 256 * 1024 ** 2)
                        throw new Error("Animated vertex data exceeds 256 MiB. Shorten the timeline or simplify deforming meshes.");
                    shapes.push({ frame: frame + 1, end: frame + 1, v: mesh.v.slice() });
                }
            });
            if (performance.now() - lastYield >= 32 && frame + 1 < count) {
                await new Promise(resolve => setTimeout(resolve, 0));
                lastYield = performance.now();
            }
        }
        for (const obj of [shot.camera, ...shot.cameras, ...shot.meshes, ...shot.lights])
            if (obj.frames.length === 1) delete obj.frames;
        return shot;
    } finally { view.applyFrame(current); }
}

export async function sendScene(view, op) {
    try {
        const cam = view.activeCameraObject();
        const width = view.canvas.width, height = view.canvas.height;
        const animated = op === "animation" || op === "open_animation";
        const open = op === "open_scene" || op === "open_animation";
        // Estimate before allocating buffers. Indexed meshes may split at material boundaries.
        let bytes = 0;
        for (const obj of view._ptContent(null)) {
            const g = obj.geometry, n = g.attributes.position.count;
            bytes += n * (12 + (g.attributes.uv ? 8 : 0) + (g.attributes.normal ? 12 : 0))
                + 4 * (g.index?.count ?? n);
            if (animated && (obj.isSkinnedMesh || obj.morphTargetInfluences))
                bytes += 12 * n * view.scene3d.length;
        }
        if (bytes >= 128 * 1024 ** 2)
            notice("warn", "Large Blender export", `Estimated geometry buffers: ${Math.ceil(bytes / 1024 ** 2)} MiB. Blender and temporary copies will need additional memory.`);
        const scene = animated ? await animation(view, width, height) : snapshot(view, cam, width, height, false, true);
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

export function blenderFrame(view, frame, width, height, settings, worker) {
    return renderExposure(view, frame, width, height, settings.engineSettings,
        time => blenderSample(view, time, width, height, settings, worker), settings.shouldStop);
}

function applyLens(scene, options) {
    const lens = lensSettings(options, scene.camera);
    if (lens) Object.assign(scene.camera, lens);
    else delete scene.camera.fStop;
    return scene;
}

// Use the same PNG path for the render panel and the viewport. In particular,
// a detached image's decode() can reject a valid blob URL in WebKit.
async function renderDataURL(response) {
    const blob = await response.blob();
    if (!blob.size || (blob.type && blob.type !== "image/png"))
        throw new Error("Expected a Blender PNG, received " + (blob.type || "an empty response") + " (" + blob.size + " bytes).");
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

async function blenderSample(view, frame, width, height, settings, worker) {
    // Prepare the same camera gate, animation and native fallback as the viewport.
    const fallback = view.renderFrame(frame, width, height);
    try {
        const job = { ...renderOptions(settings), worker, ...applyLens(snapshot(view, view._rendering.cam, width, height), settings.engineSettings) };
        // The local bridge accepts one job at a time. Avoid a raster fallback during a preview.
        if (worker === undefined && view._blenderPreviewBusy) await view._blenderPreviewBusy;
        const result = await blenderJob(job);
        return await renderDataURL(result);
    } catch (e) {
        if (worker !== undefined) throw e;
        notice("warn", "Using native renderer", e.message);
        return fallback;
    }
}

function renderOptions(settings) {
    const { renderer, device, denoise, bounces, adaptive, noiseThreshold } = settings;
    const final = renderer === "eevee" ? settings.eeveeSamples ?? settings.samples : settings.samples;
    const samples = settings.preview ? Math.min(settings.previewSamples ?? 16, final) : final;
    return { op: renderer, device, denoise, samples, bounces, adaptive, noiseThreshold, engineSettings: settings.engineSettings };
}

// A pane may disappear, move or change engines while Blender is still rendering.
function removePreview(state) {
    clearTimeout(state.timer);
    state.image.remove();
    state.status.remove();
    state.cancelLoad?.();
}

export function clearBlenderPreviews(view, onlyUnused = false) {
    for (const [slot, state] of view._blenderPreviews || []) {
        if (onlyUnused && state.used) continue;
        removePreview(state);
        view._blenderPreviews.delete(slot);
    }
}

export function previewBlender(view, cam, mode, pane, settings) {
    const states = view._blenderPreviews ??= new Map();
    const { x, y, w, h, slot } = pane;
    if (w < 4 || h < 4) return;
    const opts = renderOptions({ ...settings, renderer: mode, preview: true });
    cam.updateWorldMatrix(true, false);
    const content = view._ptContent(cam);
    const key = JSON.stringify([opts, x, y, w, h, cam.matrixWorld.elements, cam.projectionMatrix.elements,
        cam.layers.mask, view._ptSceneSig(content), view._ptLightSig(), view.scene.background?.getHex?.(),
        content.map(m => m.geometry.attributes.position?.version)]);
    let state = states.get(slot);
    if (state?.key !== key) {
        if (state) removePreview(state);
        const status = view.doc.createElement("span");
        status.textContent = mode === "cycles" ? "Cycles · rendering…" : "EEVEE · rendering…";
        Object.assign(status.style, { position: "absolute", pointerEvents: "none", left: (x + 8)+"px",
            bottom: (view.stage.clientHeight - y - h + 8)+"px", background: "#111c", color: "#eee", padding: "3px 6px" });
        const image = view.doc.createElement("img");
        image.alt = "";
        image.className = "blender-preview";
        Object.assign(image.style, { position: "absolute", pointerEvents: "none", left: x+"px", top: y+"px",
            width: w+"px", height: h+"px" });
        state = { key, image, status, used: true };
        states.set(slot, state);
        // Return on a draw tick so the pane's projection and materials are active during snapshot.
        state.timer = setTimeout(() => {
            state.ready = true;
            view.requestRender();
        }, 400);
        return;
    }
    state.used = true;
    if (!state.ready || view._blenderPreviewBusy) return;
    state.ready = false;
    view.canvas.after(state.status);
    const current = () => states.get(slot) === state;
    view._blenderPreviewBusy = (async () => {
        try {
            const scene = applyLens(snapshot(view, cam, Math.round(w), Math.round(h)), opts.engineSettings);
            const response = await blenderJob({ ...opts, ...scene });
            const src = await renderDataURL(response);
            if (!current()) return;
            await new Promise((resolve, reject) => {
                state.cancelLoad = resolve;
                state.image.onload = resolve;
                state.image.onerror = () => reject(new Error("Could not display the Blender PNG preview."));
                state.image.src = src;
            });
            if (current()) view.canvas.after(state.image);
        } catch (e) {
            if (current()) notice("warn", "Blender preview unavailable · using raster", e.message);
        } finally {
            state.cancelLoad = state.image.onload = state.image.onerror = null;
        }
    })().finally(() => {
        state.status.remove();
        view._blenderPreviewBusy = null;
        if ([...states.values()].some(s => s.ready)) view.requestRender();
    });
}

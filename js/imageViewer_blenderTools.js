// Blender jobs return portable geometry. Keep the input cage separately for re-evaluation.
import { editShader } from "./imageViewer_shaderEditor.js";
import { blenderJob, snapshot } from "./imageViewer_blender.js";
import * as MD from "./imageViewer_meshData.js";
import * as S from "./imageViewer_scene3d.js";
import { notice } from "./imageViewer_notice.js";

const defaults = { bevel: .05, array: 3, mirror: 0, subdivision: 1, solidify: .05,
    smooth: 3, displace: .1, decimate: .5, scatter: 10 };
const title = s => s[0].toUpperCase() + s.slice(1);
const error = e => notice("error", "Blender", e.message);
const request = async job => (await blenderJob(job)).json();

function editable(result) {
    if (!result.v?.length || result.v.length > MD.MAX_VERTS || !result.f?.length || result.f.length > MD.MAX_FACES)
        throw new Error("Result exceeds editable mesh limits or is empty.");
    const mesh = MD.cleanMesh(MD.pack(result));
    if (!mesh) throw new Error("No usable mesh returned.");
    return mesh;
}

function dialog(p, label, modal = true) {
    const doc = p.container.ownerDocument;
    const box = doc.createElement("dialog");
    box.style.cssText = "background:#222;color:#eee;border:1px solid #555;border-radius:8px;padding:18px;width:460px;max-height:75vh;font:13px sans-serif";
    const make = (parent, tag, text = "") => {
        const el = doc.createElement(tag);
        el.textContent = text;
        el.style.cssText = "color:inherit;background:#292929;border:1px solid #484848;border-radius:4px;padding:6px;margin:2px;max-width:100%";
        parent.append(el);
        return el;
    };
    const button = (parent, text, action) => {
        const el = make(parent, "button", text);
        el.style.cursor = "pointer";
        el.onclick = async () => {
            el.disabled = true;
            try { await action(); } catch (e) { error(e); } finally { el.disabled = false; }
        };
        return el;
    };
    button(box, "Close", () => box.close()).style.float = "right";
    make(box, "h3", label);
    doc.body.append(box);
    box.onclose = () => box.remove();
    if (modal) box.showModal(); else box.show();
    return { box, make, button };
}

export async function evaluateStack(p, item, stack) {
    if (item.subdiv || p._model3d.meshEditing()) throw new Error("Leave edit mode and apply subdivision first.");
    const before = JSON.stringify(item);
    const base = item.blenderStack?.base || item.mesh;
    const mesh = stack.length ? editable(await request({ op: "stack", stack, ...MD.unpack(base) })) : base;
    if (item !== p._previzMeshItem(item.id) || JSON.stringify(item) !== before)
        throw new Error("Mesh changed. Reopen the stack.");
    p.previzSnapshot("Blender modifiers");
    const uv = item.blenderStack ? item.blenderStack.uv : item.uv;
    item.mesh = mesh;
    delete item.blenderCache;
    delete item.uv;
    if (stack.length) item.blenderStack = { base, uv, stack: structuredClone(stack) };
    else {
        delete item.blenderStack;
        if (uv) item.uv = uv;
    }
    await p.previzChanged({ reload: true });
}

async function modifiers(p, item, asset = null) {
    const inputs = asset ? (await request({ op: "sockets", asset })).inputs : {};
    const { box, make, button } = dialog(p, "Blender modifiers");
    const stack = structuredClone(item.blenderStack?.stack || []);
    if (asset) stack.push({ kind: "nodes", asset, amount: 1, inputs });
    const select = make(box, "select");
    for (const kind of Object.keys(defaults)) make(select, "option", title(kind)).value = kind;
    button(box, "Add", () => {
        if (stack.length >= 16) throw new Error("Limit of 16 modifiers.");
        stack.push({ kind: select.value, amount: defaults[select.value] });
        draw();
    });
    const rows = make(box, "div");
    function draw() {
        rows.replaceChildren();
        for (const [i, spec] of stack.entries()) {
            const row = make(rows, "div");
            const on = make(row, "input");
            on.type = "checkbox"; on.checked = spec.enabled !== false;
            on.onchange = () => spec.enabled = on.checked;
            make(row, "span", spec.asset || title(spec.kind));
            const field = (key, label) => {
                const input = make(row, "input");
                input.type = "number"; input.step = "any"; input.value = spec[key];
                input.style.width = "62px"; input.title = label;
                input.onchange = () => spec[key] = Number(input.value);
            };
            if (!spec.asset) field("amount", spec.kind === "mirror" ? "Axis 0 X, 1 Y, 2 Z" : "Amount");
            button(row, "↑", () => { if (i) stack.splice(i-1, 0, stack.splice(i, 1)[0]); draw(); });
            button(row, "↓", () => { stack.splice(i+1, 0, stack.splice(i, 1)[0]); draw(); });
            button(row, "×", () => { stack.splice(i, 1); draw(); });
            if (spec.kind === "scatter") {
                spec.seed ??= 0; spec.radius ??= .04;
                make(row, "span", "Seed"); field("seed", "Seed");
                make(row, "span", "Radius"); field("radius", "Radius");
            }
            if (spec.asset) {
                for (const [name, value] of Object.entries(spec.inputs)) {
                    const line = make(row, "label", name);
                    line.style.display = "block";
                    const input = make(line, "input");
                    input.type = "number"; input.step = "any"; input.value = value;
                    input.onchange = () => spec.inputs[name] = Number(input.value);
                }
            }
        }
    }
    draw();
    make(box, "p", "Evaluate replaces the displayed geometry and clears its UVs and simulation. The original mesh stays in the stack. Bake before editing the result.");
    button(box, "Evaluate", async () => {
        if (!box.querySelector(":invalid")) {
            await evaluateStack(p, item, structuredClone(stack));
            box.close();
        } else box.querySelector(":invalid").reportValidity();
    });
    button(box, "Restore original", async () => { await evaluateStack(p, item, []); box.close(); });
    if (item.blenderStack) button(box, "Bake current result", () => {
        p.previzSnapshot("Bake modifiers"); delete item.blenderStack; p.previzChanged({ reload: true }); box.close();
    });
}

async function insert(p, job) {
    const scene = p.previzScene();
    const result = await request(job);
    if (!scene || scene !== p.previzScene()) throw new Error("The scene changed.");
    const name = S.uniqueName(scene, result.name || job.asset || "Blender mesh");
    let item;
    if (result.camera) {
        const { Matrix4, Euler } = p._model3d.libs.THREE;
        const poses = (result.frames || [result]).map(sample => {
            const m = new Matrix4().fromArray(sample.matrix);
            const rotation = new Euler().setFromRotationMatrix(new Matrix4().extractRotation(m));
            return { position: sample.matrix.slice(12, 15),
                rotation: rotation.toArray().slice(0, 3).map(a => a * 180/Math.PI), fov: sample.fov };
        });
        item = S.makeCameraItem(name, { ...poses[0], resolution: result.resolution });
        if (poses.length > 1) for (const key of ["position", "rotation", "fov"]) {
            item.tracks[key] = poses.map((pose, f) => ({ f, v: pose[key], ease: "linear" }));
        }
    } else {
        item = S.makeMeshItem(editable(result), name);
        if (result.frames) item.blenderCache = result.frames;
    }
    p.previzSnapshot("Import Blender mesh");
    scene.items.push(item);
    if (result.frames) scene.length = Math.max(scene.length, result.frames.length);
    p._previzSelection = item.id;
    await p.previzChanged({ reload: true });
}

async function browse(p, item) {
    const data = await request({ op: "assets" });
    const { box, make, button } = dialog(p, "Blender library");
    const clip = make(box, "select");
    make(clip, "option", "Static mesh").value = "";
    for (const action of data.actions || []) make(clip, "option", "Bake action · " + action).value = action;
    for (const [key,label] of [["objects","Import mesh"],["nodes","Geometry Nodes"],["materials","Bake diffuse texture"]]) {
        make(box, "h4", label);
        if (!data[key]?.length) make(box, "div", "No entries");
        for (const asset of data[key] || []) button(box, asset, async () => {
            if (key === "objects") await insert(p, { op: "asset", asset, action: clip.value });
            else if (item?.kind !== "mesh") throw new Error("Select an editable mesh first.");
            else if (key === "nodes") await modifiers(p, item, asset);
            else await p.previzBlenderMesh(item, "diffuse", { asset });
            box.close();
        });
    }
}

export function blenderMenu(p, item) {
    const action = (label, run, mesh = false) => ({ label, disabled: mesh && item?.kind !== "mesh",
        run: async () => { try { await run(); } catch (e) { error(e); } } });
    return [
        { label: "Shader nodes…", disabled: !["mesh", "model", "primitive"].includes(item?.kind), run: () => editShader(p, item) },
        action("Sculpt and paint…", () => brush(p, item), true),
        action("Project AI result from active view", () => project(p, item, true), true),
        action("Project beauty from active view", () => project(p, item, false), true),
        action("Modifier stack & scatter…", () => modifiers(p, item), true),
        action("Browse Blender library…", () => browse(p, item)),
        action("Receive from Blender as new item", () => insert(p, { op: "return" })),
        action("Render shot on configured workers…", async () => {
            const { count } = await request({ op: "workers" });
            if (!count) throw new Error("Configure IMAGEVIEWER_BLENDER_WORKERS on the server first.");
            const settings = S.renderSettings(p.previzScene());
            const engine = settings.renderer === "eevee" ? "eevee" : "cycles";
            const { box, make, button } = dialog(p, "Distributed rendering");
            make(box, "p", `Send visible scene geometry, textures, lights and camera for the render range to ${count} configured workers using ${engine}. Output uses the shot settings.`);
            button(box, "Send and render", async () => {
                box.close();
                await p.previzRender({ renderer: engine }, { workerCount: count });
            });
        }),
        action("Cycles passes to Comp", async () => {
            const v = p._model3d, s = S.renderSettings(p.previzScene());
            const data = await request({ ...snapshot(v, v.activeCameraObject(), v.canvas.width, v.canvas.height),
                op: "exr", comp: true, samples: s.samples, bounces: s.bounces, device: s.device, denoise: s.denoise });
            notice("info", "Multilayer EXR saved", data.multilayer);
            await p.compEditMedia({ kind: "image", path: data.path }, data.passes);
        }),
        action("Release Blender session", () => request({ op: "stop" })),
    ];
}

// Work against the actual editable cage. Preview locally and commit a single undo step.
function brush(p, item) {
    const view = p._model3d, { THREE } = view.libs;
    if (item.blenderCache || item.blenderStack || item.subdiv || view.meshEditing())
        throw new Error("Bake modifiers, clear simulation and leave edit mode first.");
    const entry = view._entries.get(item.id), obj = entry.editMesh;
    const work = MD.unpack(item.mesh), original = item.mesh;
    const neighbours = work.v.map(() => new Set());
    for (const face of work.f) face.forEach((v, i) => {
        const w = face[(i+1) % face.length];
        neighbours[v].add(w); neighbours[w].add(v);
    });
    const { box, make, button } = dialog(p, "Sculpt and paint", false);
    box.style.cssText += ";position:fixed;left:20px;top:80px;margin:0;width:230px;z-index:2147483640";
    const mode = make(box, "select");
    for (const name of ["Draw", "Smooth", "Pinch", "Flatten", "Paint"]) make(mode, "option", name);
    const color = make(box, "input"); color.type = "color"; color.value = "#df7234";
    make(box, "div", "Radius in local units");
    const radius = make(box, "input"); radius.type = "number"; radius.min = ".001"; radius.step = ".05"; radius.value = ".25";
    make(box, "p", "Drag to brush. Shift reverses Draw. Paint needs Smart UV unwrap and own materials. Close cancels.");
    const canvas = view.canvas, doc = canvas.ownerDocument, ray = new THREE.Raycaster();
    const paint = doc.createElement("canvas");
    paint.width = paint.height = 1024;
    const ctx = paint.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0,0,1024,1024);
    const oldMap = obj.material.map;
    if (item.uv?.bake && !item.uv.normal && !item.uv.checker && oldMap?.image)
        ctx.drawImage(oldMap.image, 0, 0, 1024, 1024);
    const map = new THREE.CanvasTexture(paint);
    const abort = new AbortController();
    const listen = (target, type, fn) => target.addEventListener(type, fn, { capture: true, signal: abort.signal });
    let pointer = null, painted = false, changed = false;
    const valid = () => item === p._previzMeshItem(item.id) && item.mesh === original && entry.editMesh === obj;
    function dab(e) {
        if (!valid()) { box.close(); return; }
        const rect = canvas.getBoundingClientRect();
        ray.layers.enableAll();
        ray.setFromCamera(new THREE.Vector2((e.clientX-rect.left)*2/rect.width-1, 1-(e.clientY-rect.top)*2/rect.height), view.activeCameraObject());
        const hit = ray.intersectObject(obj, false)[0];
        if (!hit) return;
        const r = Math.max(.001, +radius.value || .25);
        if (mode.value === "Paint") {
            if (!hit.uv || item.uv?.type !== "unwrap" || item.shade) return;
            ctx.fillStyle = color.value;
            ctx.beginPath(); ctx.arc(hit.uv.x*1024, (1-hit.uv.y)*1024, r*64, 0, 2*Math.PI); ctx.fill();
            map.needsUpdate = true; obj.material.map = map; obj.material.needsUpdate = true;
            painted = true;
        } else {
            const center = obj.worldToLocal(hit.point), normal = hit.face.normal;
            const prev = work.v;
            work.v = prev.map((v, i) => {
                const point = new THREE.Vector3(...v), distance = point.distanceTo(center);
                if (distance >= r) return v;
                const weight = (1-distance/r)**2;
                if (mode.value === "Smooth" && neighbours[i].size) {
                    const avg = new THREE.Vector3();
                    for (const j of neighbours[i]) avg.add(new THREE.Vector3(...prev[j]));
                    point.lerp(avg.divideScalar(neighbours[i].size), weight*.45);
                } else if (mode.value === "Pinch") point.lerp(center, weight*.3);
                else if (mode.value === "Flatten") point.addScaledVector(normal, center.clone().sub(point).dot(normal)*weight*.6);
                else point.addScaledVector(normal, (e.shiftKey ? -1 : 1)*r*.12*weight);
                return point.toArray();
            });
            obj.geometry.dispose();
            obj.geometry = view._meshGeometry(work, item.smooth, item.uv);
            changed = true;
        }
        view.requestRender();
    }
    listen(doc, "pointerdown", e => {
        if (!e.composedPath().includes(canvas) || e.altKey || e.button !== 0) return;
        e.stopImmediatePropagation(); e.preventDefault();
        pointer = e.pointerId; canvas.setPointerCapture(pointer); dab(e);
    });
    listen(doc, "pointermove", e => { if (pointer === e.pointerId) { e.stopImmediatePropagation(); dab(e); } });
    for (const type of ["pointerup", "pointercancel"]) listen(doc, type, e => {
        if (pointer === e.pointerId) { e.stopImmediatePropagation(); pointer = null; }
    });
    function cleanup() {
        abort.abort();
        if (valid()) {
            obj.material.map = oldMap; obj.material.needsUpdate = true;
            obj.geometry.dispose(); obj.geometry = view._meshItemGeometry(item); view.requestRender();
        }
        map.dispose(); box.remove();
    }
    box.onclose = cleanup;
    button(box, "Apply strokes", async () => {
        if (!valid()) throw new Error("Selection changed. Reopen the brush.");
        cleanup();
        if (!changed && !painted) return;
        p.previzSnapshot("Sculpt and paint");
        if (changed) item.mesh = MD.pack(work);
        if (painted) item.uv = { ...item.uv, bake: paint.toDataURL(), checker: false, normal: false };
        await p.previzChanged({ reload: true });
    });
}

async function project(p, item, ai) {
    const st = p._r3St, view = p._model3d;
    const url = ai ? st?.ai?.url : st?.passes?.beauty;
    if (!url || st.frame !== view.sceneFrame || (ai && st.ai.frame !== st.frame))
        throw new Error("Render this frame in the primary Render panel first.");
    if (item.subdiv || item.blenderCache || item.shade) throw new Error("Use an unsubdivided mesh with own materials.");
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = view.doc.createElement("canvas");
    canvas.width = image.width; canvas.height = image.height;
    canvas.getContext("2d").drawImage(image, 0, 0);
    const obj = view._entries.get(item.id).editMesh, camera = view.activeCameraObject();
    obj.updateWorldMatrix(true, false); camera.updateWorldMatrix(true, false);
    const mesh = MD.unpack(item.mesh);
    const uv = mesh.v.map(point => {
        const v = new view.libs.THREE.Vector3(...point).applyMatrix4(obj.matrixWorld).project(camera);
        return [(v.x+1)/2, (v.y+1)/2];
    });
    p.previzSnapshot("Project render");
    item.uv = { type: "unwrap", corners: mesh.f.map(face => face.map(i => uv[i])), bake: canvas.toDataURL() };
    item.color = "#ffffff";
    await p.previzChanged({ reload: true });
}

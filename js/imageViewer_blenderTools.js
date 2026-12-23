// Blender jobs return portable geometry. Keep the input cage separately for re-evaluation.
import { editShader } from "./imageViewer_shaderEditor.js";
import { blenderJob, sendScene } from "./imageViewer_blender.js";
import * as MD from "./imageViewer_meshData.js";
const request = async job => (await blenderJob(job)).json();

function editable(result) {
    if (!result.v?.length || result.v.length > MD.MAX_VERTS || !result.f?.length || result.f.length > MD.MAX_FACES)
        throw new Error("Result exceeds editable mesh limits or is empty.");
    const mesh = MD.cleanMesh(MD.pack(result));
    if (!mesh) throw new Error("No usable mesh returned.");
    return mesh;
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

export function blenderMenu(p, item) {
    const send = (label, op) => ({ label, run: () => sendScene(p._modelView(), op) });
    return [
        { label: "Shader nodes", disabled: !["mesh", "model", "primitive"].includes(item?.kind),
            title: "Select a shape, mesh or model", run: () => editShader(p, item) },
        "-",
        send("Send scene to Blender", "open_scene"),
        send("Send animated shot to Blender", "open_animation"),
        "-",
        send("Save scene as .blend…", "blend"),
        send("Save animated shot as .blend…", "animation"),
    ];
}

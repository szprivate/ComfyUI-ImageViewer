"""Save a model as a plain mesh before UniRig rigs it (runs in UniRig's own Python, which has bpy).

UniRig reads a mesh's vertices through its object's world matrix, but builds the new skeleton from the
mesh's own data and parents it where the old one hung. A file that already holds a skeleton (a Mixamo FBX:
the armature scaled by 0.01 and turned 90 degrees; an earlier auto-rig's glb) then gives a skeleton and
weights in another space than the mesh: the rig came back turned and the weights smeared (Sebastian
2026-12-08). Here every mesh is taken as it is shown in its bind pose, its transforms applied, the
skeletons and empties removed, and the result written as one glb in the units the file itself uses
(an FBX is NOT converted from centimetres, so the viewer's own size for the model still fits).

    python unirig_flatten.py <input> <output.glb>
"""
import os
import sys

import bpy


def fbx_unit(path):
    """The FBX file's UnitScaleFactor (centimetres per unit; 1 when it says nothing)."""
    try:
        from io_scene_fbx import parse_fbx
        root, _ = parse_fbx.parse(path)
        for e in root.elems:
            if e.id != b"GlobalSettings":
                continue
            for p in e.elems:
                if p.id == b"Properties70":
                    for q in p.elems:
                        if q.props and q.props[0] == b"UnitScaleFactor" and float(q.props[-1]) > 0:
                            return float(q.props[-1])
    except Exception as e:  # noqa: BLE001 - an ASCII FBX or an odd one: taken as centimetres
        print(f"-- could not read the FBX's unit ({e}); taken as centimetres", flush=True)
    return 1.0


def load(path):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".fbx":
        # The file's own numbers, as three.js reads them: Blender turns the file's unit into metres
        # (a centimetre file comes in at 0.01), so that is undone.
        bpy.ops.import_scene.fbx(filepath=path, ignore_leaf_bones=False, use_image_search=False,
                                 global_scale=100.0 / fbx_unit(path))
    elif ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=path, import_pack_images=True)
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=path)
    elif ext == ".dae":
        bpy.ops.wm.collada_import(filepath=path)
    elif ext == ".vrm":
        bpy.ops.preferences.addon_enable(module="vrm")
        bpy.ops.import_scene.vrm(filepath=path)
    else:
        raise SystemExit(f"!! cannot read {ext} files")


def flatten():
    for ob in bpy.data.objects:
        if ob.type == "ARMATURE":
            ob.data.pose_position = "REST"  # the bind pose, whatever pose or animation the file has
    bpy.context.view_layer.update()
    deps = bpy.context.evaluated_depsgraph_get()
    meshes = [ob for ob in bpy.data.objects if ob.type == "MESH"]
    if not meshes:
        raise SystemExit("!! the file has no mesh to rig")
    old = list(bpy.data.objects)
    made = []
    for ob in meshes:
        ev = ob.evaluated_get(deps)
        data = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=True, depsgraph=deps)
        data.transform(ob.matrix_world)  # world space: the skeleton UniRig makes lies here too
        if ob.matrix_world.determinant() < 0:
            data.flip_normals()
        data.update()
        flat = bpy.data.objects.new(ob.name, data)
        made.append(flat)
    for ob in old:
        bpy.data.objects.remove(ob, do_unlink=True)
    for arm in list(bpy.data.armatures):
        bpy.data.armatures.remove(arm)
    col = bpy.context.scene.collection
    for flat in made:
        flat.vertex_groups.clear()  # old skin weights: UniRig makes its own
        col.objects.link(flat)
    return made


def main():
    src, out = sys.argv[-2], sys.argv[-1]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    load(os.path.abspath(src))
    made = flatten()
    bpy.ops.export_scene.gltf(filepath=os.path.abspath(out), export_format="GLB", export_skins=False,
                              export_animations=False, export_morph=True)
    verts = sum(len(m.data.vertices) for m in made)
    print(f"== plain mesh for UniRig: {len(made)} mesh(es), {verts} points", flush=True)
    sys.stderr.flush()
    # The file is written: Blender's module can crash while it shuts down after a glTF export
    # (seen with bpy 4.2 on Linux), which would read as a failed step.
    os._exit(0)


if __name__ == "__main__":
    main()

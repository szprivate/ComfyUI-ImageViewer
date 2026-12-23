"""Executed only by background Blender. No client file names or scripts."""
import base64
import json
import math
from pathlib import Path
import sys
import bpy
from mathutils import Matrix, Vector

root = Path(sys.argv[-1])
job = json.loads((root / "job.json").read_text(encoding="utf8"))
op = job["op"]
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
collection = bpy.data.collections.new("Viewer")
scene.collection.children.link(collection)
axis = Matrix.Rotation(math.pi / 2, 4, "X")


def add(data, matrix=None):
    obj = bpy.data.objects.new(data.name, data)
    collection.objects.link(obj)
    if matrix is not None:
        obj.matrix_world = axis @ Matrix([matrix[i:i+4] for i in range(0, 16, 4)]).transposed()
    return obj


def geometry(part):
    points, faces = part["v"], part["f"]
    if not 0 < len(points) <= 2000000 or not 0 < len(faces) <= 2000000:
        raise ValueError("mesh size")
    for face in faces:
        if not 3 <= len(face) <= 4096 or any(type(i) is not int or not 0 <= i < len(points) for i in face):
            raise ValueError("face")
    mesh = bpy.data.meshes.new(str(part.get("name", "Mesh"))[:60])
    mesh.from_pydata(points, [], faces)
    if mesh.validate():
        raise ValueError("invalid mesh")
    return add(mesh, part.get("matrix"))


def unwrap():
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(island_margin=0.01)
    bpy.ops.object.mode_set(mode="OBJECT")


def edit():
    obj = geometry(job)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    mesh = obj.data
    size = max(obj.dimensions)
    if op in ("unwrap", "ao"):
        unwrap()
        result = {"corners": [[list(mesh.uv_layers.active.data[i].uv) for i in p.loop_indices]
                              for p in mesh.polygons]}
        if op == "ao":
            scene.render.engine = "CYCLES"
            scene.cycles.samples = 8
            mat = bpy.data.materials.new("Baked AO")
            mesh.materials.append(mat)
            mat.use_nodes = True
            nodes = mat.node_tree.nodes
            tex = nodes.new("ShaderNodeTexImage")
            tex.image = bpy.data.images.new("AO", 512, 512)
            nodes.active = tex
            bpy.ops.object.bake(type="AO", margin=2)
            path = root / "ao.png"
            tex.image.save_render(str(path))
            result["bake"] = "data:image/png;base64," + base64.b64encode(path.read_bytes()).decode()
        return result
    if op == "remesh":
        mesh.remesh_voxel_size = max(size / 96, 0.0001)
        bpy.ops.object.voxel_remesh()
    else:
        mod = obj.modifiers.new("Brush", "SMOOTH" if op == "smooth" else "DISPLACE")
        if job.get("vertices"):
            group = obj.vertex_groups.new(name="Selection")
            group.add(job["vertices"], 1.0, "REPLACE")
            mod.vertex_group = group.name
        if op == "smooth":
            mod.iterations = 4
        else:
            mod.strength = size * 0.04
        bpy.ops.object.modifier_apply(modifier=mod.name)
    return {"v": [list(v.co) for v in obj.data.vertices], "f": [list(p.vertices) for p in obj.data.polygons]}


def material(part, index):
    m = part["material"]
    mat = bpy.data.materials.new("Surface")
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    shader = nodes.get("Principled BSDF")
    for key, value in (("Base Color", [*m["color"], 1]), ("Roughness", m["roughness"]),
                       ("Metallic", m["metalness"]), ("Alpha", m["opacity"]),
                       ("Emission Color", [*m["emission"], 1])):
        shader.inputs[key].default_value = value
    shader.inputs["Emission Strength"].default_value = 1
    if m.get("map"):
        path = root / f"map{index}.png"
        raw = base64.b64decode(m["map"], validate=True)
        if raw[:8] != b"\x89PNG\r\n\x1a\n" or any(not 0 < int.from_bytes(raw[i:i+4], "big") <= 4096 for i in (16, 20)):
            raise ValueError("texture")
        path.write_bytes(raw)
        tex = nodes.new("ShaderNodeTexImage")
        tex.image = bpy.data.images.load(str(path))
        tex.image.pack()
        mix = nodes.new("ShaderNodeMixRGB")
        mix.blend_type = "MULTIPLY"
        mix.inputs[0].default_value = 1
        mix.inputs[1].default_value = [*m["color"], 1]
        mat.node_tree.links.new(tex.outputs[0], mix.inputs[2])
        mat.node_tree.links.new(mix.outputs[0], shader.inputs["Base Color"])
    return mat


def render():
    r = scene.render
    w, h = int(job["width"]), int(job["height"])
    if not 4 <= min(w, h) <= max(w, h) <= 8192 or w*h > 34000000:
        raise ValueError("resolution")
    r.resolution_x, r.resolution_y, r.resolution_percentage = w, h, 100
    r.film_transparent = bool(job.get("transparent"))
    scene.world = bpy.data.worlds.new("World")
    scene.world.color = job.get("background", [0.2]*3)
    cam = job["camera"]
    data = bpy.data.cameras.new("Camera")
    scene.camera = add(data, cam["matrix"])
    data.sensor_fit = "HORIZONTAL"
    data.clip_start, data.clip_end = cam["near"], cam["far"]
    if cam["ortho"]:
        data.type = "ORTHO"
        data.ortho_scale = 2 / cam["x"]
    else:
        data.lens = data.sensor_width * cam["x"] / 2
    data.shift_x, data.shift_y = cam["sx"]/2, cam["sy"]*h/(2*w)
    for i, part in enumerate(job["meshes"]):
        obj = geometry(part)
        mesh = obj.data
        mesh.materials.append(material(part, i))
        if part.get("uv"):
            layer = mesh.uv_layers.new()
            for loop in mesh.loops:
                layer.data[loop.index].uv = part["uv"][loop.vertex_index]
        if part.get("normals"):
            mesh.shade_smooth()
            mesh.normals_split_custom_set_from_vertices(part["normals"])
    for light in job["lights"]:
        data = bpy.data.lights.new("Light", light["type"])
        data.energy, data.color = light["energy"], light["color"]
        obj = add(data)
        obj.location = axis @ Vector(light["position"])
        obj.rotation_euler = (axis.to_3x3() @ Vector(light["direction"])).to_track_quat("-Z", "Y").to_euler()
    if op in ("blend", "live"):
        bpy.ops.wm.save_as_mainfile(filepath=str(root / "scene.blend"))
        return
    r.engine = "CYCLES" if op == "cycles" else "BLENDER_EEVEE_NEXT"
    samples = max(1, min(1024, int(job["samples"])))
    if op == "cycles":
        scene.cycles.samples = samples
        scene.cycles.max_bounces = max(1, min(32, int(job["bounces"])))
        scene.cycles.use_denoising = False
    elif hasattr(scene, "eevee"):
        scene.eevee.taa_render_samples = samples
    r.filepath = str(root / "frame.png")
    bpy.ops.render.render(write_still=True)


if op in ("cycles", "eevee", "blend", "live"):
    render()
else:
    (root / "result.json").write_text(json.dumps(edit()))

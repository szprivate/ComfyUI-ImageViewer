"""Executed only by background Blender. No client file names or scripts."""
import base64
import json
import math
import runpy
import os
from pathlib import Path
import sys
import bpy
import numpy as np
from mathutils import Matrix, Vector

shader_api = runpy.run_path(str(Path(__file__).with_name("blender_shader.py")))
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


binary = root / "geometry.bin"


def buffer(desc, width, dtype="<f4"):
    offset, length = desc["offset"], desc["length"]
    if (type(offset) is not int or type(length) is not int or offset < 0 or offset % 4
            or length < 0 or length % width or offset + length * 4 > binary.stat().st_size):
        raise ValueError("Invalid geometry range")
    values = np.fromfile(binary, dtype=dtype, count=length, offset=offset)
    if not np.isfinite(values).all():
        raise ValueError("Non-finite geometry")
    return values.reshape(-1, width)


def binary_mesh(part):
    points = buffer(part["v"], 3)
    faces = buffer(part["f"], 3, "<i4")
    if not len(points) or not len(faces) or faces.min() < 0 or faces.max() >= len(points):
        raise ValueError("Invalid triangles")
    mesh = bpy.data.meshes.new(str(part.get("name", "Mesh"))[:60])
    mesh.vertices.add(len(points))
    mesh.vertices.foreach_set("co", points.ravel())
    mesh.loops.add(faces.size)
    mesh.loops.foreach_set("vertex_index", faces.ravel())
    mesh.polygons.add(len(faces))
    mesh.polygons.foreach_set("loop_start", np.arange(0, faces.size, 3, dtype=np.int32))
    mesh.update(calc_edges=True)
    if mesh.validate():
        raise ValueError("Invalid mesh")
    uv = buffer(part["uv"], 2)
    normals = buffer(part["normals"], 3)
    if len(uv) not in (0, len(points)) or len(normals) not in (0, len(points)):
        raise ValueError("Invalid vertex attributes")
    if len(uv):
        layer = mesh.uv_layers.new()
        layer.data.foreach_set("uv", uv[faces].ravel())
    if len(normals):
        mesh.shade_smooth()
        mesh.normals_split_custom_set_from_vertices(normals)
    return add(mesh, part.get("matrix"))


def geometry(part):
    points, faces = part["v"], part["f"]
    if not points or not faces:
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


def packed(mesh):
    if not 0 < len(mesh.vertices) <= 200000 or not 0 < len(mesh.polygons) <= 200000:
        raise ValueError("editable mesh limit")
    return {"v": [list(v.co) for v in mesh.vertices], "f": [list(p.vertices) for p in mesh.polygons]}


def library():
    # Only the administrator's explicitly trusted library. Never accept a path over HTTP.
    path = os.environ.get("IMAGEVIEWER_BLENDER_LIBRARY")
    if not path:
        raise ValueError("No asset library")
    return bpy.data.libraries.load(path, link=False)


def assets():
    with library() as (src, dst):
        if op == "sockets":
            dst.node_groups = [job["asset"]]
        elif op == "assets":
            return {"objects": list(src.objects), "nodes": list(src.node_groups),
                    "materials": list(src.materials), "actions": list(src.actions)}
        else:
            dst.objects = [job["asset"]]
        if job.get("action"):
            dst.actions = [job["action"]]
    if op == "sockets":
        group = dst.node_groups[0]
        if group.type != "GEOMETRY":
            raise ValueError("Not a geometry node group")
        return {"inputs": {socket.name: socket.default_value for socket in group.interface.items_tree
                           if socket.item_type == "SOCKET" and socket.in_out == "INPUT"
                           and socket.socket_type in ("NodeSocketFloat", "NodeSocketInt")}}
    obj = dst.objects[0]
    if obj is None or obj.type != "MESH":
        raise ValueError("Select a mesh asset")
    collection.objects.link(obj)
    rig = obj.find_armature()
    if rig and rig.name not in collection.objects:
        collection.objects.link(rig)
    start, count = 1, 1
    if job.get("action"):
        action = dst.actions[0]
        (rig or obj).animation_data_create().action = action
        start = int(action.frame_range[0])
        count = int(action.frame_range[1])-start+1
        if not 1 <= count <= 120:
            raise ValueError("Action length")
    frames = []
    for frame in range(start, start + count):
        scene.frame_set(frame)
        ev = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
        sample = packed(ev.data)
        if not frames:
            result = sample
        if count*len(sample["v"]) > 500000 or sample["f"] != result["f"] or len(sample["v"]) != len(result["v"]):
            raise ValueError("Unstable or large action")
        transform = axis.inverted() @ ev.matrix_world
        frames.append([round(c, 6) for vertex in ev.data.vertices for c in transform @ vertex.co])
    result["v"] = [frames[0][i:i+3] for i in range(0, len(frames[0]), 3)]
    if count > 1:
        result["frames"] = frames
    return result


def nodes(mod, spec, amount):
    if spec.get("asset"):
        with library() as (_, dst):
            dst.node_groups = [spec["asset"]]
        group = mod.node_group = dst.node_groups[0]
        for socket in group.interface.items_tree:
            if socket.item_type == "SOCKET" and socket.in_out == "INPUT" and socket.name in spec.get("inputs", {}):
                value = spec["inputs"][socket.name]
                if socket.socket_type in ("NodeSocketFloat", "NodeSocketInt"):
                    mod[socket.identifier] = int(value) if socket.socket_type.endswith("Int") else float(value)
        return
    tree = mod.node_group = bpy.data.node_groups.new("Surface scatter", "GeometryNodeTree")
    for direction in ("INPUT", "OUTPUT"):
        tree.interface.new_socket(name="Geometry", in_out=direction, socket_type="NodeSocketGeometry")
    new, link = tree.nodes.new, tree.links.new
    source, target = new("NodeGroupInput"), new("NodeGroupOutput")
    points, ball = new("GeometryNodeDistributePointsOnFaces"), new("GeometryNodeMeshIcoSphere")
    instances, realize = new("GeometryNodeInstanceOnPoints"), new("GeometryNodeRealizeInstances")
    join = new("GeometryNodeJoinGeometry")
    points.inputs["Density"].default_value = min(100, amount)
    points.inputs["Seed"].default_value = int(spec.get("seed", 0))
    ball.inputs["Radius"].default_value = float(spec.get("radius", .04))
    ball.inputs["Subdivisions"].default_value = 1
    link(source.outputs[0], points.inputs["Mesh"])
    link(points.outputs["Points"], instances.inputs["Points"])
    link(ball.outputs[0], instances.inputs["Instance"])
    link(instances.outputs[0], realize.inputs[0])
    link(realize.outputs[0], join.inputs[0])
    link(source.outputs[0], join.inputs[0])
    link(join.outputs[0], target.inputs[0])


def stack(obj):
    types = {"array": "ARRAY", "bevel": "BEVEL", "mirror": "MIRROR", "subdivision": "SUBSURF",
             "decimate": "DECIMATE", "solidify": "SOLIDIFY", "smooth": "SMOOTH",
             "displace": "DISPLACE", "scatter": "NODES", "nodes": "NODES"}
    if len(job["stack"]) > 16:
        raise ValueError("stack limit")
    for spec in job["stack"]:
        if spec.get("enabled") is False:
            continue
        kind = spec["kind"]
        n = max(-100, min(100, float(spec["amount"])))
        mod = obj.modifiers.new(kind, types[kind])
        if kind == "array":
            mod.count = max(2, min(32, int(n)))
            if len(obj.data.vertices)*mod.count > 200000 or len(obj.data.polygons)*mod.count > 200000:
                raise ValueError("array limit")
            mod.relative_offset_displace[0] = 1.15
        elif kind == "bevel":
            mod.width, mod.segments = abs(n), 3
        elif kind == "mirror":
            mod.use_axis = [i == int(n) % 3 for i in range(3)]
        elif kind == "subdivision":
            mod.levels = max(1, min(3, int(n)))
            if len(obj.data.loops)*4**(mod.levels-1) > 200000:
                raise ValueError("subdivision limit")
        elif kind == "decimate":
            mod.ratio = max(.01, min(1, n))
        elif kind == "solidify":
            mod.thickness = n
        elif kind == "smooth":
            mod.iterations = max(1, int(n))
        elif kind == "displace":
            mod.strength = n
        elif kind in ("nodes", "scatter"):
            if kind == "scatter":
                area = sum(p.area for p in obj.data.polygons)
                if area * max(0, n) > 8000:
                    raise ValueError("scatter density")
            nodes(mod, spec, n)
        if 'FINISHED' not in bpy.ops.object.modifier_apply(modifier=mod.name):
            raise ValueError("modifier failed")
        if len(obj.data.vertices) > 200000 or len(obj.data.polygons) > 200000:
            raise ValueError("mesh limit")
    return packed(obj.data)


def simulate(obj):
    count = min(120, max(2, int(job.get("frames", 48))))
    if len(obj.data.vertices)*count > 500000:
        raise ValueError("cache limit")
    scene.gravity = (0, -9.81, 0)
    scene.render.fps = min(120, max(1, int(job.get("fps", 24))))
    if op == "rigid":
        bpy.ops.rigidbody.object_add()
        obj.location.y = 2
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, -.5, 0))
        plane = bpy.context.object
        plane.scale = (10, 1, 10)
        bpy.ops.rigidbody.object_add()
        plane.rigid_body.type = 'PASSIVE'
    else:
        mod = obj.modifiers.new(op, "CLOTH" if op == "cloth" else "SOFT_BODY")
        group = obj.vertex_groups.new(name="Pins")
        top = max(v.co.y for v in obj.data.vertices)
        pins = job.get("vertices") or [v.index for v in obj.data.vertices if v.co.y >= top - .0001]
        group.add(pins, 1, "REPLACE")
        if op == "cloth":
            mod.settings.vertex_group_mass = group.name
        else:
            mod.settings.vertex_group_goal = group.name
            mod.settings.goal_default = 0
    frames = []
    for frame in range(1, count+1):
        scene.frame_set(frame)
        ev = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
        frames.append([round(c, 6) for v in ev.data.vertices for c in ev.matrix_world @ v.co])
    return {"frames": frames}


def configure_cycles():
    scene.render.engine = "CYCLES"
    scene.cycles.use_denoising = bool(job.get("denoise", False))
    scene.cycles.use_adaptive_sampling = True
    if job.get("device") == "auto":
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for backend in ("OPTIX", "CUDA", "HIP", "METAL", "ONEAPI"):
            try:
                prefs.compute_device_type = backend
                prefs.refresh_devices()
                devices = [d for d in prefs.devices if d.type == backend]
                if devices:
                    for d in devices:
                        d.use = True
                    scene.cycles.device = "GPU"
                    break
            except (TypeError, RuntimeError):
                continue


def edit():
    if op == "solve":
        solver = runpy.run_path(str(Path(__file__).with_name("blender_tracking.py")))
        return solver["solve"](job, root)
    if op in ("asset", "assets", "sockets"):
        return assets()
    if max(len(job["v"]), len(job["f"])) > 2000000:
        raise ValueError("editable mesh size")
    obj = geometry(job)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    mesh = obj.data
    bpy.context.view_layer.update()
    if op == "stack":
        return stack(obj)
    if op in ("cloth", "soft", "rigid"):
        return simulate(obj)
    size = max(obj.dimensions)
    if op in ("unwrap", "ao", "normal", "diffuse"):
        unwrap()
        result = {"corners": [[list(mesh.uv_layers.active.data[i].uv) for i in p.loop_indices]
                              for p in mesh.polygons]}
        if op != "unwrap":
            configure_cycles()
            scene.cycles.samples = 8
            mat = bpy.data.materials.new("Baked AO")
            mesh.materials.append(mat)
            mat.use_nodes = True
            nodes = mat.node_tree.nodes
            tex = nodes.new("ShaderNodeTexImage")
            tex.image = bpy.data.images.new("AO", 512, 512)
            nodes.active = tex
            if op == "diffuse":
                with library() as (_, dst):
                    dst.materials = [job["asset"]]
                mat = mesh.materials[0] = dst.materials[0]
                mat.use_nodes = True
                nodes = mat.node_tree.nodes
                target = nodes.new("ShaderNodeTexImage")
                target.image = tex.image
                nodes.active = target
                bpy.ops.object.bake(type="DIFFUSE", pass_filter={"COLOR"}, margin=2)
            else:
                bpy.ops.object.bake(type=op.upper(), margin=2)
            scene.view_settings.view_transform = "Standard"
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
    mat = bpy.data.materials.new(str(part.get("name", "Surface"))[:60])
    mat.use_nodes = True
    if m.get("graph"):
        return shader_api["build"](mat, m["graph"], root)
    nodes = mat.node_tree.nodes
    shader = nodes.get("Principled BSDF")
    for key, value in (("Base Color", [*m["color"], 1]), ("Roughness", m["roughness"]),
                       ("Metallic", m["metalness"]), ("Alpha", m["opacity"]),
                       ("Emission Color", [*m["emission"], 1])):
        shader.inputs[key].default_value = value
    shader.inputs["Emission Strength"].default_value = 1
    for key, socket in (("transmission", "Transmission Weight"), ("clearcoat", "Coat Weight"), ("sheen", "Sheen Weight")):
        shader.inputs[socket].default_value = m.get(key, 0)
    shader.inputs["Sheen Tint"].default_value = [*m["color"], 1]
    for key in ("map", "normalMap"):
        if not m.get(key):
            continue
        path = root / f"{key}{index}.png"
        raw = base64.b64decode(m[key], validate=True)
        if raw[:8] != b"\x89PNG\r\n\x1a\n" or any(not 0 < int.from_bytes(raw[i:i+4], "big") <= 4096 for i in (16, 20)):
            raise ValueError("texture")
        path.write_bytes(raw)
        tex = nodes.new("ShaderNodeTexImage")
        tex.image = bpy.data.images.load(str(path))
        tex.image.pack()
        if key == "normalMap":
            tex.image.colorspace_settings.name = "Non-Color"
            normal = nodes.new("ShaderNodeNormalMap")
            mat.node_tree.links.new(tex.outputs[0], normal.inputs["Color"])
            mat.node_tree.links.new(normal.outputs[0], shader.inputs["Normal"])
            continue
        mix = nodes.new("ShaderNodeMixRGB")
        mix.blend_type = "MULTIPLY"
        mix.inputs[0].default_value = 1
        mix.inputs[1].default_value = [*m["color"], 1]
        mat.node_tree.links.new(tex.outputs[0], mix.inputs[2])
        mat.node_tree.links.new(mix.outputs[0], shader.inputs["Base Color"])
    return mat


def keyframes(samples):
    if len(samples) > 18000:
        raise ValueError("animation limit")
    for number, sample in enumerate(samples, 1):
        frame = sample.get("frame", number)
        yield frame, sample
        if sample.get("end", frame) > frame:
            yield sample["end"], sample


def animate(obj, samples, camera=False, shapes=None):
    samples = samples or []
    if samples:
        if "frameCount" not in job:
            set_timeline(len(samples))
        obj.rotation_mode = "QUATERNION"
    for frame, sample in keyframes(samples):
        m = sample["matrix"]
        obj.matrix_world = axis @ Matrix([m[i:i+4] for i in range(0, 16, 4)]).transposed()
        for prop in ("location", "rotation_quaternion", "scale"):
            obj.keyframe_insert(data_path=prop, frame=frame)
        if camera:
            data = obj.data
            if sample["ortho"]:
                data.ortho_scale = 2 / sample["x"]
                data.keyframe_insert(data_path="ortho_scale", frame=frame)
            else:
                data.lens = data.sensor_width * sample["x"] / 2
                data.keyframe_insert(data_path="lens", frame=frame)
            data.shift_x = sample["sx"]/2
            data.shift_y = sample["sy"]*scene.render.resolution_y/(2*scene.render.resolution_x)
            for prop in ("shift_x", "shift_y"):
                data.keyframe_insert(data_path=prop, frame=frame)
    # Dense exports from older viewers embed vertex samples in the transform track.
    if shapes is None:
        shapes = [dict(sample, frame=i) for i, sample in enumerate(samples, 1) if "v" in sample]
    if not shapes:
        return
    if len(shapes) > 18000:
        raise ValueError("animation limit")
    obj.shape_key_add(name="Basis")
    for sample in shapes:
        frame = sample["frame"]
        end = sample.get("end", frame)
        key = obj.shape_key_add(name=f"Pose {frame}", from_mix=False)
        pose = buffer(sample["v"], 3) if binary.exists() else sample["v"]
        if len(pose) != len(key.data):
            raise ValueError("changing topology")
        if binary.exists():
            key.data.foreach_set("co", pose.ravel())
        else:
            for point, co in zip(key.data, pose):
                point.co = co
        for at, weight in {frame-1: 0, frame: 1, end: 1, end+1: 0}.items():
            key.value = weight
            key.keyframe_insert(data_path="value", frame=at)


def set_timeline(count):
    if not 1 <= count <= 18000:
        raise ValueError("animation limit")
    scene.frame_start = 1
    scene.frame_end = count
    scene.render.fps = min(120, max(1, int(job.get("fps", 24))))


def apply_render_controls(target, keys):
    # Blender versions expose different EEVEE properties. Only accept named
    # scalar settings and use the installed version's RNA limits.
    settings = job.get("engineSettings")
    if not isinstance(settings, dict):
        return
    for key in keys:
        prop = target.bl_rna.properties.get(key)
        value = settings.get(key)
        if prop is None or value is None:
            continue
        if prop.type == "BOOLEAN" and isinstance(value, bool):
            setattr(target, key, value)
        elif prop.type in ("INT", "FLOAT") and type(value) in (float, int):
            bounded = max(prop.hard_min, min(prop.hard_max, value))
            setattr(target, key, int(bounded) if prop.type == "INT" else bounded)


def render():
    if "frameCount" in job:
        set_timeline(job["frameCount"])
    r = scene.render
    w, h = int(job["width"]), int(job["height"])
    if not 4 <= min(w, h) <= max(w, h) <= 8192 or w*h > 34000000:
        raise ValueError("resolution")
    r.resolution_x, r.resolution_y, r.resolution_percentage = w, h, 100
    r.film_transparent = bool(job.get("transparent"))
    scene.world = bpy.data.worlds.new("World")
    scene.world.color = job.get("background", [0.2]*3)
    for i, cam in enumerate([job["camera"], *job.get("cameras", [])]):
        data = bpy.data.cameras.new(cam.get("name", "Camera"))
        obj = add(data, cam["matrix"])
        if i == 0:
            scene.camera = obj
        data.sensor_fit = "HORIZONTAL"
        if cam.get("fStop"):
            data.dof.use_dof = True
            data.dof.aperture_fstop = cam["fStop"]
            data.dof.focus_distance = cam.get("focusDistance", 10)
            data.dof.aperture_blades = int(cam.get("apertureBlades", 0))
            data.dof.aperture_rotation = float(cam.get("apertureRotation", 0))
            data.dof.aperture_ratio = float(cam.get("apertureRatio", 1))
        data.clip_start, data.clip_end = cam["near"], cam["far"]
        if cam["ortho"]:
            data.type = "ORTHO"
            data.ortho_scale = 2 / cam["x"]
        else:
            data.lens = data.sensor_width * cam["x"] / 2
        data.shift_x, data.shift_y = cam["sx"]/2, cam["sy"]*h/(2*w)
        animate(obj, cam.get("frames"), camera=True)
    shared = {}
    packed_scene = binary.exists()
    for i, part in enumerate(job["meshes"]):
        if "source" in part:
            obj = add(shared[part["source"]], part["matrix"])
            animate(obj, part.get("frames"))
            continue
        obj = binary_mesh(part) if packed_scene else geometry(part)
        shared[i] = obj.data
        mesh = obj.data
        mesh.materials.append(material(part, i))
        animate(obj, part.get("frames"), shapes=part.get("shapes"))
        if packed_scene:
            continue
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
        for frame, sample in keyframes(light.get("frames", [])):
            obj.location = axis @ Vector(sample["position"])
            obj.rotation_euler = (axis.to_3x3() @ Vector(sample["direction"])).to_track_quat("-Z", "Y").to_euler()
            data.energy, data.color = sample["energy"], sample["color"]
            for prop in ("location", "rotation_euler"):
                obj.keyframe_insert(data_path=prop, frame=frame)
            for prop in ("energy", "color"):
                data.keyframe_insert(data_path=prop, frame=frame)
    if op in ("blend", "live"):
        scene.frame_set(1)
        bpy.ops.wm.save_as_mainfile(filepath=str(root / "scene.blend"))
        return
    samples = max(1, min(1024, int(job["samples"])))
    if op in ("cycles", "exr"):
        configure_cycles()
        apply_render_controls(scene.cycles, (
            "adaptive_min_samples", "seed", "diffuse_bounces", "glossy_bounces",
            "transmission_bounces", "transparent_max_bounces", "volume_bounces",
            "sample_clamp_direct", "sample_clamp_indirect", "blur_glossy",
            "caustics_reflective", "caustics_refractive", "filter_width",
            "film_transparent_glass", "film_transparent_roughness",
        ))
        scene.cycles.samples = samples
        if hasattr(scene.cycles, "use_adaptive_sampling"):
            scene.cycles.use_adaptive_sampling = bool(job.get("adaptive", True))
            scene.cycles.adaptive_threshold = min(1.0, max(0.0, float(job.get("noiseThreshold", 0.01))))
        scene.cycles.max_bounces = max(1, min(32, int(job["bounces"])))

    else:
        try:
            r.engine = "BLENDER_EEVEE"
        except TypeError:
            r.engine = "BLENDER_EEVEE_NEXT"
        if hasattr(scene, "eevee"):
            scene.eevee.taa_render_samples = samples
            apply_render_controls(scene.eevee, (
                "use_raytracing", "use_shadows", "volumetric_samples", "use_volumetric_shadows",
                "shadow_ray_count", "shadow_step_count", "shadow_resolution_scale",
            ))
    apply_render_controls(scene.view_settings, ("exposure", "gamma"))
    r.filepath = str(root / "frame.png")
    if op == "exr":
        layer = scene.view_layers[0]
        for key in ("z", "normal", "position", "vector", "uv", "diffuse_color", "diffuse_direct",
                    "glossy_direct", "transmission_direct", "emit", "ambient_occlusion",
                    "cryptomatte_object", "cryptomatte_material"):
            if hasattr(layer, "use_pass_" + key):
                setattr(layer, "use_pass_" + key, True)
        if hasattr(r.image_settings, "media_type"):
            r.image_settings.media_type = "MULTI_LAYER_IMAGE"
        r.image_settings.file_format = "OPEN_EXR_MULTILAYER"
        r.image_settings.color_depth = "32"
        r.filepath = str(root / "frame.exr")
    bpy.ops.render.render(write_still=True)


if op == "read_material":
    try:
        result = shader_api["read_material"](job["file"], job.get("material"), root)
    except ValueError as exc:
        result = {"error": str(exc)}
    (root / "result.json").write_text(json.dumps(result, allow_nan=False))
elif op == "shader_catalog":
    (root / "result.json").write_text(json.dumps(shader_api["catalog"](job.get("variants", []))))
elif op == "shader_preview":
    shader_api["preview"](job, root)
elif op in ("cycles", "eevee", "blend", "live", "exr"):
    render()
else:
    (root / "result.json").write_text(json.dumps(edit()))

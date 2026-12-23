"""Portable material graphs. Only known shader nodes and numeric socket values enter Blender."""
import base64
import math
import bpy
from mathutils import Vector

GROUPS = {
    "Shader": "BsdfPrincipled BsdfDiffuse BsdfGlass BsdfAnisotropic BsdfTranslucent BsdfTransparent BsdfRefraction BsdfSheen BsdfToon BsdfHairPrincipled SubsurfaceScattering Emission MixShader AddShader Holdout",
    "Texture": "TexImage TexNoise TexVoronoi TexWave TexGradient TexChecker TexBrick TexMagic TexWhiteNoise TexGabor",
    "Color": "ValToRGB MixRGB HueSaturation BrightContrast Gamma Invert RGBToBW SeparateColor CombineColor",
    "Inputs": "TexCoord NewGeometry ObjectInfo LayerWeight Fresnel LightPath CameraData AmbientOcclusion Bevel RGB Value UVMap",
    "Vector": "Bump NormalMap Mapping VectorMath VectorRotate Displacement VectorDisplacement SeparateXYZ CombineXYZ",
    "Math": "Math Clamp MapRange Blackbody Wavelength",
    "Volume": "VolumePrincipled VolumeScatter VolumeAbsorption",
    "Output": "OutputMaterial",
}
TYPES = {name: group for group, names in GROUPS.items() for name in names.split()}
ENUMS = ("operation", "blend_type", "gradient_type", "wave_type", "wave_profile", "distance",
         "noise_dimensions", "voronoi_dimensions", "vector_type", "mode", "interpolation",
         "projection", "extension", "space", "distribution", "falloff")
EDITABLE = {"VALUE", "RGBA", "VECTOR", "INT", "BOOLEAN"}


def ports(sockets):
    result = []
    for sock in sockets:
        if sock.is_unavailable or sock.type == "CUSTOM":
            continue
        entry = dict(id=sock.identifier, name=sock.name, type=sock.type)
        if sock.type in EDITABLE and hasattr(sock, "default_value") and not sock.hide_value:
            value = sock.default_value
            entry["value"] = value if isinstance(value, (float, int, bool)) else list(value)
        result.append(entry)
    return result


def configure(n, spec):
    for key, value in spec.get("settings", {}).items():
        if key not in ENUMS or n.bl_rna.properties[key].type != "ENUM":
            raise ValueError("Unsupported shader setting")
        setattr(n, key, value)


def catalog(variants):
    if len(variants) > 64:
        raise ValueError("Too many shader variants")
    m = bpy.data.materials.new("Catalog")
    m.use_nodes = True
    nodes = m.node_tree.nodes
    results = {}
    for spec in variants or [{"kind": k} for k in TYPES]:
        kind = spec["kind"]
        group = TYPES[kind]
        if not hasattr(bpy.types, "ShaderNode" + kind):
            continue
        node = nodes.new("ShaderNode" + kind)
        configure(node, spec)
        settings = {}
        for key in ENUMS:
            prop = node.bl_rna.properties.get(key)
            if prop and prop.type == "ENUM":
                settings[key] = {"value": getattr(node, key),
                                 "choices": [[i.identifier, i.name] for i in prop.enum_items if i.identifier]}
        results[spec["id"] if variants else kind] = dict(group=group, label=node.bl_label, inputs=ports(node.inputs),
                             outputs=ports(node.outputs), settings=settings)
        nodes.remove(node)
    return results


def port(sockets, key):
    return next(s for s in sockets if s.identifier == key)


def number(n):
    if not isinstance(n, (int, float)) or not math.isfinite(n):
        raise ValueError("Invalid shader value")
    return min(1e6, max(-1e6, n))


def set_value(sock, value):
    if sock.type not in EDITABLE or not hasattr(sock, "default_value"):
        raise ValueError("Socket is not editable")
    if sock.type in ("VECTOR", "RGBA"):
        sock.default_value = [number(n) for n in value]
    elif sock.type == "INT":
        sock.default_value = int(number(value))
    elif sock.type == "BOOLEAN":
        sock.default_value = bool(number(value))
    else:
        sock.default_value = number(value)


def build(mat, graph, root):
    tree = mat.node_tree
    specs = graph["nodes"]
    if not 1 <= len(specs) <= 64 or len(graph["links"]) > 256:
        raise ValueError("Graph size")
    tree.nodes.clear()
    nodes = {}
    for i, spec in enumerate(specs):
        kind = spec["kind"]
        if kind not in TYPES or spec["id"] in nodes:
            raise ValueError("Unknown or duplicate node")
        n = nodes[spec["id"]] = tree.nodes.new("ShaderNode" + kind)
        n.location = (number(spec["x"]), -number(spec["y"]))
        n.width = 200
        configure(n, spec)
        for key, value in spec.get("values", {}).items():
            set_value(port(n.inputs, key), value)
        if kind in ("RGB", "Value") and "constant" in spec:
            set_value(n.outputs[0], spec["constant"])
        if kind == "ValToRGB" and spec.get("ramp"):
            stops = spec["ramp"]
            if not 2 <= len(stops) <= 32:
                raise ValueError("Ramp size")
            elements = n.color_ramp.elements
            elements.remove(elements[1])
            for j, stop in enumerate(stops):
                pos = number(stop[0])
                el = elements.new(pos) if j else elements[0]
                el.position = pos
                el.color = [number(v) for v in stop[1]]
        if kind == "TexImage" and spec.get("png"):
            raw = base64.b64decode(spec["png"], validate=True)
            if raw[:8] != b"\x89PNG\r\n\x1a\n" or any(not 0 < int.from_bytes(raw[k:k+4], "big") <= 4096 for k in (16,20)):
                raise ValueError("Invalid PNG")
            path = root / f"texture_{len(bpy.data.images)}_{i}.png"
            path.write_bytes(raw)
            n.image = bpy.data.images.load(str(path))
            if spec.get("linear"):
                n.image.colorspace_settings.name = "Non-Color"
            n.image.pack()
    if sum(n.type == "OUTPUT_MATERIAL" for n in nodes.values()) != 1:
        raise ValueError("One material output required")
    for a, output, b, target in graph["links"]:
        tree.links.new(port(nodes[a].outputs, output), port(nodes[b].inputs, target))
    return mat


def preview(job, root):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 8
    scene.cycles.max_bounces = 5
    scene.cycles.use_denoising = False
    scene.render.resolution_x = scene.render.resolution_y = 320
    scene.render.resolution_percentage = 100
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.color = (.18, .19, .22)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=80, ring_count=48)
    ball = bpy.context.object
    bpy.ops.object.shade_smooth()
    mat = bpy.data.materials.new("Preview")
    mat.use_nodes = True
    ball.data.materials.append(build(mat, job["graph"], root))
    bpy.ops.mesh.primitive_plane_add(size=200, location=(0,0,-1))
    for pos, power, size in (((-3,-3,4), 550, 4), ((2,2,2), 400, 2)):
        bpy.ops.object.light_add(type="AREA", location=pos)
        light = bpy.context.object
        light.rotation_euler = (-Vector(pos)).to_track_quat("-Z","Y").to_euler()
        light.data.energy = power
        light.data.size = size
    bpy.ops.object.camera_add(location=(0,-4,1.3))
    scene.camera = bpy.context.object
    scene.camera.rotation_euler = (-scene.camera.location).to_track_quat("-Z","Y").to_euler()
    scene.camera.data.lens = 60
    scene.render.filepath = str(root / "frame.png")
    bpy.ops.render.render(write_still=True)


def read_material(path, name, root):
    """Import the active output and its upstream nodes from a trusted local file."""
    with bpy.data.libraries.load(str(path), link=False) as (source, target):
        if name is None:
            return {"names": sorted(source.materials)}
        if name not in source.materials:
            raise ValueError("Material no longer exists. Refresh the list.")
        target.materials = [name]
    mat = target.materials[0]
    if not mat or not mat.use_nodes:
        raise ValueError("Choose a node-based material.")
    tree = mat.node_tree
    output = tree.get_output_node("ALL")
    if not output:
        raise ValueError("No active material output.")
    specs, links, ids = [], [], {}

    def visit(node, depth):
        if node in ids:
            return ids[node]
        kind = node.bl_idname.removeprefix("ShaderNode")
        if kind not in TYPES or node.mute:
            raise ValueError(f"Unsupported or muted node: {node.name}. Expand groups and remove reroutes first.")
        if len(specs) >= 64:
            raise ValueError("This material exceeds 64 connected nodes.")
        idx = ids[node] = len(specs) + 1
        spec = dict(id=idx, kind=kind, depth=depth, values={}, settings={})
        specs.append(spec)
        for key in ENUMS:
            prop = node.bl_rna.properties.get(key)
            if prop and prop.type == "ENUM":
                spec["settings"][key] = getattr(node, key)
        for entry in ports(node.inputs):
            if "value" in entry:
                spec["values"][entry["id"]] = entry["value"]
        if kind in ("RGB", "Value"):
            v = node.outputs[0].default_value
            spec["constant"] = list(v) if kind == "RGB" else v
        if kind == "ValToRGB":
            spec["ramp"] = [[s.position, list(s.color)] for s in node.color_ramp.elements]
        if kind == "TexImage":
            image = node.image
            if not image or not image.packed_file:
                raise ValueError("Use File → External Data → Pack Resources in Blender, save and retry.")
            if not 0 < min(image.size) <= max(image.size) <= 4096:
                raise ValueError("Use textures up to 4096 pixels per side.")
            dest = root / f"import-{idx}.png"
            raw = image.packed_file.data
            if not raw.startswith(b"\x89PNG\r\n\x1a\n"):
                image.file_format = "PNG"
                image.filepath_raw = str(dest)
                image.save()
                raw = dest.read_bytes()
            spec["png"] = base64.b64encode(raw).decode()
            spec["linear"] = image.colorspace_settings.name == "Non-Color"
        for sock in node.inputs:
            if sock.is_unavailable:
                continue
            for link in sock.links:
                src = visit(link.from_node, depth + 1)
                links.append([src, link.from_socket.identifier, idx, sock.identifier])
        return idx

    visit(output, 0)
    levels = {}
    last = max(n["depth"] for n in specs)
    for n in specs:
        level = n.pop("depth")
        n.update(x=24 + (last-level)*260, y=levels.get(level, 24))
        levels[level] = n["y"] + 340
    return dict(nodes=specs, links=links)

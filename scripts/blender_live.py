"""Run once in Blender's Scripting workspace on the ComfyUI host."""
from pathlib import Path
import bpy

source = Path.home() / ".imageviewer" / "live.blend"
state = {"stamp": None, "collection": None}


def refresh():
    if not source.exists() or bpy.context.mode != "OBJECT":
        return 1
    stamp = source.stat().st_mtime_ns
    if stamp != state["stamp"]:
        with bpy.data.libraries.load(str(source), link=False) as (_, data):
            data.collections = ["Viewer"]
        new = data.collections[0]
        if new:
            bpy.context.scene.collection.children.link(new)
            old = state["collection"]
            if old and old.name in bpy.context.scene.collection.children:
                bpy.context.scene.collection.children.unlink(old)
            state.update(stamp=stamp, collection=new)
    return 1


key = "imageviewer_live_timer"
previous = bpy.app.driver_namespace.get(key)
if previous and bpy.app.timers.is_registered(previous):
    bpy.app.timers.unregister(previous)
bpy.app.driver_namespace[key] = refresh
bpy.app.timers.register(refresh)


def viewer_sample(context, obj):
    from math import pi, degrees, atan
    from mathutils import Matrix, Vector
    ev = obj.evaluated_get(context.evaluated_depsgraph_get())
    transform = Matrix.Rotation(-pi / 2, 4, 'X') @ ev.matrix_world
    data = {"name": obj.name}
    if ev.type == "CAMERA":
        if ev.data.type != "PERSP":
            raise ValueError("Select a perspective camera")
        render = context.scene.render
        w, h = render.resolution_x, render.resolution_y
        projection = ev.calc_matrix_camera(context.evaluated_depsgraph_get(), x=w, y=h)
        data.update(camera=True, matrix=list(sum((list(row) for row in transform.transposed()), [])),
                    fov=degrees(2 * atan(1/projection[1][1])), resolution=[w, h])
    elif ev.type == "GREASEPENCIL":
        # Stroke outlines become small four-sided tubes, readable in any USD app.
        vertices, faces = [], []
        for layer in ev.data.layers:
            frame = layer.current_frame()
            if layer.hide or not frame:
                continue
            for stroke in frame.drawing.strokes:
                points = list(stroke.points)
                for i, point in enumerate(points):
                    tangent = points[min(i+1, len(points)-1)].position - points[max(i-1, 0)].position
                    rotation = tangent.to_track_quat("Z", "Y")
                    start = len(vertices)
                    for j, offset in enumerate(((1,0,0), (0,1,0), (-1,0,0), (0,-1,0))):
                        pos = point.position + rotation @ Vector(offset) * max(.001, point.radius)
                        vertices.append(list(transform @ pos))
                        if i:
                            a, b = start+j, start+(j+1)%4
                            faces.append([a-4, b-4, b, a])
        data.update(v=vertices, f=faces)
    else:
        if len(ev.data.vertices) > 200000 or len(ev.data.polygons) > 200000:
            raise ValueError("Reduce the mesh to 200,000 vertices and faces first")
        data.update(v=[list(transform @ v.co) for v in ev.data.vertices],
                    f=[list(p.vertices) for p in ev.data.polygons])
    return data


class VIEWER_OT_send_mesh(bpy.types.Operator):
    """Send an evaluated copy in viewer world coordinates. Receive explicitly in File > Blender."""
    bl_idname = "viewer.send_mesh"
    bl_label = "Send to Image Viewer"
    bl_options = {'REGISTER'}

    animation: bpy.props.BoolProperty(name="Bake animation (up to 120 frames)", default=False)

    @classmethod
    def poll(cls, context):
        return context.mode == 'OBJECT' and context.active_object and context.active_object.type in {
            'MESH', 'CAMERA', 'GREASEPENCIL'}

    def invoke(self, context, event):
        return context.window_manager.invoke_props_dialog(self)

    def execute(self, context):
        import json
        scene, obj = context.scene, context.active_object
        original = scene.frame_current
        try:
            if self.animation:
                count = scene.frame_end - scene.frame_start + 1
                if count < 1 or count > 120:
                    raise ValueError("Set the scene range to 1–120 frames")
                frames = []
                for frame in range(scene.frame_start, scene.frame_end+1):
                    scene.frame_set(frame)
                    sample = viewer_sample(context, obj)
                    if not frames:
                        data = sample
                    if sample.get("camera"):
                        frames.append({"matrix": sample["matrix"], "fov": sample["fov"]})
                    else:
                        if len(sample["v"])*count > 500000 or sample["f"] != data["f"] or len(sample["v"]) != len(data["v"]):
                            raise ValueError("Use stable topology and at most 500,000 vertex samples")
                        frames.append([c for v in sample["v"] for c in v])
                data["frames"] = frames
            else:
                data = viewer_sample(context, obj)
            source.parent.mkdir(parents=True, exist_ok=True)
            tmp = source.with_name("return.tmp")
            tmp.write_text(json.dumps(data, allow_nan=False), encoding="utf8")
            tmp.replace(source.with_name("return.json"))
        except (ValueError, OSError) as exc:
            self.report({'ERROR'}, str(exc))
            return {'CANCELLED'}
        finally:
            if scene.frame_current != original:
                scene.frame_set(original)
        self.report({'INFO'}, "Receive in the viewer under File > Blender")
        return {'FINISHED'}


old_class = getattr(bpy.types, "VIEWER_OT_send_mesh", None)
if old_class:
    bpy.utils.unregister_class(old_class)
bpy.utils.register_class(VIEWER_OT_send_mesh)

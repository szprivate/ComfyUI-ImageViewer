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

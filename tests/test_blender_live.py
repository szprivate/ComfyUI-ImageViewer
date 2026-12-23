"""Run the companion inside Blender with a disposable return inbox."""
from pathlib import Path
import subprocess
import tempfile
import unittest

from src.blender_bridge import executable


class LiveTests(unittest.TestCase):
    @unittest.skipUnless(executable(), "requires Blender")
    def test_return_camera_mesh_and_strokes(self):
        companion = Path(__file__).resolve().parents[1] / "scripts" / "blender_live.py"
        with tempfile.TemporaryDirectory() as directory:
            script = Path(directory) / "receiver_test.py"
            script.write_text("""
import bpy
import json
from pathlib import Path
import sys
exec(Path(sys.argv[-1]).read_text(encoding="utf8"))
source = Path.cwd() / "live.blend"
bpy.context.scene.frame_end = 3
for name in ("Cube", "Camera"):
    bpy.context.view_layer.objects.active = bpy.data.objects[name]
    assert bpy.ops.viewer.send_mesh(animation=True) == {"FINISHED"}
    result = json.loads(source.with_name("return.json").read_text())
    assert len(result["frames"]) == 3
    if name == "Camera":
        assert len(result["frames"][0]["matrix"]) == 16
    else:
        assert len(result["frames"][0]) == 24
if bpy.app.version >= (4, 3, 0):
    bpy.ops.object.grease_pencil_add(type="MONKEY")
    strokes = viewer_sample(bpy.context, bpy.context.object)
    assert strokes["v"] and strokes["f"]
""", encoding="utf8")
            subprocess.run([executable(), "-b", "--factory-startup", "--disable-autoexec",
                            "--python-exit-code", "1", "--python", str(script), "--", str(companion)],
                           cwd=directory, check=True, timeout=90)

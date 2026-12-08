"""scripts/rig/unirig_flatten.py: a rigged file becomes one plain mesh where it is shown, before UniRig.

A Mixamo FBX hangs its mesh under a skeleton scaled 0.01 and turned 90 degrees; UniRig read the mesh
through that and built the new skeleton beside the mesh's own numbers, so the rig came back turned and
in other units (Sebastian 2026-12-08). Needs Blender's Python module (this interpreter or
IMAGE_VIEWER_TEST_BPY_PYTHON).
"""
import importlib.util
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
FLATTEN = os.path.join(HERE, "..", "scripts", "rig", "unirig_flatten.py")


def _bpy_python():
    if importlib.util.find_spec("bpy") is not None:
        return sys.executable
    return os.environ.get("IMAGE_VIEWER_TEST_BPY_PYTHON") or None


# A 100 x 50 x 180 box, saved in a file in centimetres, skinned to a skeleton turned 90 degrees about
# X whose mesh data lies the other way round (so it stands only through that turn, as in Mixamo's
# files), and saved in a pose that is not the bind pose.
MAKE = r'''
import sys, math, bpy, bmesh
bpy.ops.wm.read_factory_settings(use_empty=True)
arm = bpy.data.objects.new("Armature", bpy.data.armatures.new("Armature"))
bpy.context.scene.collection.objects.link(arm)
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode="EDIT")
b = arm.data.edit_bones.new("Hips"); b.head = (0, 0, 0); b.tail = (0, 30, 0)
bpy.ops.object.mode_set(mode="OBJECT")
me = bpy.data.meshes.new("Body"); bm = bmesh.new()
bmesh.ops.create_cube(bm, size=1.0); bm.to_mesh(me); bm.free()
for v in me.vertices:  # standing along Z, then turned -90 about X: lying along -Y
    x, y, z = v.co.x * 100, v.co.y * 50, (v.co.z + 0.5) * 180
    v.co = (x, z, -y)
ob = bpy.data.objects.new("Body", me); bpy.context.scene.collection.objects.link(ob)
ob.parent = arm
g = ob.vertex_groups.new(name="Hips"); g.add(list(range(len(me.vertices))), 1.0, "REPLACE")
ob.modifiers.new("Armature", "ARMATURE").object = arm
bpy.context.scene.unit_settings.scale_length = 0.01  # a unit is a centimetre: UnitScaleFactor 1
arm.rotation_euler = (math.radians(90), 0, 0)
arm.pose.bones["Hips"].rotation_mode = "XYZ"
arm.pose.bones["Hips"].rotation_euler = (1.0, 0, 0)  # a pose the file is saved in: not the bind pose
bpy.ops.export_scene.fbx(filepath=sys.argv[-1], add_leaf_bones=False, bake_anim=False,
                         global_scale=1.0, apply_unit_scale=True)
'''


def glb_json(path):
    with open(path, "rb") as fh:
        data = fh.read()
    n = struct.unpack("<I", data[12:16])[0]
    return json.loads(data[20:20 + n])


@unittest.skipUnless(_bpy_python(), "needs Blender's Python module (pip install bpy) or IMAGE_VIEWER_TEST_BPY_PYTHON")
class Flatten(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.py = _bpy_python()

    def run_py(self, *args):
        p = subprocess.run([self.py, *args], capture_output=True, text=True, timeout=300)
        self.assertEqual(p.returncode, 0, p.stdout[-2000:] + p.stderr[-2000:])
        return p.stdout

    def test_a_skinned_fbx_becomes_one_plain_standing_mesh_in_its_own_units(self):
        fbx = os.path.join(self.tmp, "char.fbx")
        make = os.path.join(self.tmp, "make.py")
        with open(make, "w") as fh:
            fh.write(MAKE)
        self.run_py(make, fbx)
        out = os.path.join(self.tmp, "plain.glb")
        said = self.run_py(FLATTEN, fbx, out)
        self.assertIn("plain mesh for UniRig", said)
        g = glb_json(out)
        self.assertFalse(g.get("skins"))
        for node in g["nodes"]:  # every transform applied
            self.assertFalse(node.get("rotation") or node.get("scale") or node.get("translation"), node)
        pos = [g["accessors"][p["attributes"]["POSITION"]] for m in g["meshes"] for p in m["primitives"]]
        lo = [min(a["min"][i] for a in pos) for i in range(3)]
        hi = [max(a["max"][i] for a in pos) for i in range(3)]
        # glTF is Y up: standing 180 tall from the ground, 100 wide, in the file's own centimetres,
        # in the bind pose (the saved pose's turn of the hips is not in it).
        self.assertAlmostEqual(hi[1] - lo[1], 180, delta=1)
        self.assertAlmostEqual(lo[1], 0, delta=1)
        self.assertAlmostEqual(hi[0] - lo[0], 100, delta=1)
        self.assertAlmostEqual(hi[2] - lo[2], 50, delta=1)


if __name__ == "__main__":
    unittest.main()

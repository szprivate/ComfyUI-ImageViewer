"""A 3D scene saved as USD (usd_scene / usd_io): meshes referenced, never baked in;
lights, image planes, built geometry and the scene's own data written; read back
exactly; the Outliner's edits inside an asset authored as overrides.

Needs usd-core, numpy and trimesh; skipped without them.
Run: python -m unittest tests.test_usd_scene
"""
import base64
import importlib
import json
import os
import shutil
import sys
import tempfile
import types
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

try:
    from pxr import Sdf, Usd, UsdGeom, UsdLux  # noqa: F401
    import numpy as np
    import trimesh
except Exception:                                   # pragma: no cover
    Usd = None


def _b64(arr, dtype):
    return base64.b64encode(np.asarray(arr, dtype=dtype).tobytes()).decode("ascii")


def _quad():
    return {"name": "card", "positions": _b64([[-0.5, 0, 0], [0.5, 0, 0], [0.5, 1, 0], [-0.5, 1, 0]], np.float32),
            "uvs": _b64([[0, 0], [1, 0], [1, 1], [0, 1]], np.float32),
            "indices": _b64([0, 1, 2, 0, 2, 3], np.uint32)}


@unittest.skipIf(Usd is None, "needs usd-core, numpy and trimesh")
class UsdSceneTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        cls.dirs = {k: os.path.join(cls.tmp, k) for k in ("output", "input", "temp")}
        for d in cls.dirs.values():
            os.makedirs(d, exist_ok=True)
        fp = types.ModuleType("folder_paths")
        fp.get_output_directory = lambda: cls.dirs["output"]
        fp.get_input_directory = lambda: cls.dirs["input"]
        fp.get_temp_directory = lambda: cls.dirs["temp"]
        fp.get_directory_by_type = lambda t: cls.dirs.get(t)
        cls.saved_fp = sys.modules.get("folder_paths")
        sys.modules["folder_paths"] = fp
        cls.pkg = "imageviewer_usd_scene_under_test"
        pkg = types.ModuleType(cls.pkg)
        pkg.__path__ = [os.path.join(ROOT, "src")]
        sys.modules[cls.pkg] = pkg
        cls.us = importlib.import_module(cls.pkg + ".usd_scene")
        cls.uio = importlib.import_module(cls.pkg + ".usd_io")
        # A model in ComfyUI's input folder, as Import leaves it.
        os.makedirs(os.path.join(cls.dirs["input"], "3d"), exist_ok=True)
        cls.glb = os.path.join(cls.dirs["input"], "3d", "hero.glb")
        box = trimesh.creation.box((1, 2, 1))
        box.visual.vertex_colors = [200, 30, 30, 255]
        scene = trimesh.Scene()
        scene.add_geometry(box, node_name="Body", geom_name="Body")
        scene.add_geometry(trimesh.creation.icosphere(radius=0.3), node_name="Head", geom_name="Head")
        scene.export(cls.glb)
        # A USD asset with a variant set, referenced where it lies.
        cls.asset = os.path.join(cls.tmp, "props", "chair.usda")
        os.makedirs(os.path.dirname(cls.asset))
        st = Usd.Stage.CreateNew(cls.asset)
        root = UsdGeom.Xform.Define(st, "/Chair")
        st.SetDefaultPrim(root.GetPrim())
        vs = root.GetPrim().GetVariantSets().AddVariantSet("look")
        for name in ("wood", "metal"):
            vs.AddVariant(name)
        vs.SetVariantSelection("wood")
        UsdGeom.Cube.Define(st, "/Chair/Seat")
        UsdGeom.Cube.Define(st, "/Chair/Back")
        st.GetRootLayer().Save()

    @classmethod
    def tearDownClass(cls):
        for k in [k for k in sys.modules if k == cls.pkg or k.startswith(cls.pkg + ".")]:
            sys.modules.pop(k, None)
        if cls.saved_fp is None:
            sys.modules.pop("folder_paths", None)
        else:
            sys.modules["folder_paths"] = cls.saved_fp
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def scene(self):
        return {
            "fps": 25, "length": 50, "activeCamera": "cam",
            "animLayers": [{"id": "L1", "name": "fix", "mode": "additive", "weight": 1}],
            "sequencer": {"tracks": [{"id": "s1"}]},
            "displayLayers": [{"id": "d1", "name": "props", "visible": True, "mode": "normal"}],
            "items": [
                {"id": "grp", "kind": "group", "name": "Set", "parent": None,
                 "position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1], "tracks": {}},
                {"id": "hero", "kind": "model", "name": "Hero", "parent": "grp",
                 "src": {"filename": "hero.glb", "subfolder": "3d", "type": "input", "name": "hero.glb"},
                 "position": [1, 0, 0], "rotation": [0, 45, 0], "scale": [1, 1, 1],
                 "usd": {"overs": {"Scene/Head": {"visible": False}}},
                 "tracks": {"position": [{"f": 0, "v": [1, 0, 0], "ease": "linear"},
                                         {"f": 10, "v": [3, 0, 0], "ease": "linear"}]},
                 "layerTracks": {"L1": {"position": [{"f": 0, "v": [0, 1, 0], "ease": "linear"}]}}},
                {"id": "chair", "kind": "model", "name": "Chair", "parent": None,
                 "src": {"path": self.asset, "name": "chair.usda"},
                 "position": [0, 0, 2], "rotation": [0, 0, 0], "scale": [1, 1, 1], "tracks": {},
                 "usd": {"overs": {"Back": {"visible": False}}, "variants": {"": {"look": "metal"}}}},
                {"id": "cam", "kind": "camera", "name": "Shot cam", "parent": None, "fov": 40, "shift": [0.1, -0.05],
                 "resolution": [1920, 1080], "position": [0, 1, 5], "rotation": [0, 0, 0], "scale": [1, 1, 1],
                 "tracks": {}},
                {"id": "key", "kind": "light", "name": "Key", "parent": None,
                 "light": {"type": "spot", "intensity": 40, "color": "#ffeedd", "angle": 25, "penumbra": 0.4,
                           "shadows": True},
                 "position": [2, 4, 2], "rotation": [0, 0, 0], "scale": [1, 1, 1], "tracks": {}},
                {"id": "sun", "kind": "light", "name": "Sun", "parent": None,
                 "light": {"type": "directional", "intensity": 3}, "position": [0, 10, 0],
                 "rotation": [0, 0, 0], "scale": [1, 1, 1], "tracks": {}},
                {"id": "plate", "kind": "imageplane", "name": "Plate", "parent": None,
                 "src": {"path": os.path.join(self.tmp, "plate.png")}, "plane": {"opacity": 1},
                 "position": [0, 0, -3], "rotation": [0, 0, 0], "scale": [1, 1, 1], "tracks": {}},
                {"id": "ground", "kind": "terrain", "name": "Ground", "parent": None,
                 "terrain": {"size": 40}, "position": [0, 0, 0], "rotation": [0, 0, 0],
                 "scale": [1, 1, 1], "tracks": {}},
                {"id": "trees", "kind": "scatter", "name": "Trees", "parent": None, "scatter": {"count": 3},
                 "position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1], "tracks": {}},
            ],
        }

    def geometry(self):
        tri = {"name": "Ground", "color": "#557733",
               "positions": _b64([[0, 0, 0], [1, 0, 0], [0, 0, 1]], np.float32),
               "normals": _b64([[0, 1, 0]] * 3, np.float32)}
        eye = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]
        inst = dict(_quad(), name="Pine", instances=_b64(
            [eye + [0, 0, 0, 1], eye + [5, 0, 0, 1], eye + [0, 0, 5, 1]], np.float32))
        return {"plate": {"meshes": [_quad()]}, "ground": {"meshes": [tri]}, "trees": {"meshes": [inst]}}

    def save(self, name="shot_v001.usda"):
        path = os.path.join(self.dirs["output"], "scenes", name)
        out = self.us.save(self.scene(), path, geometry=self.geometry())
        return path, out

    def test_editable_mesh_uvs_are_native_and_reopen(self):
        path = os.path.join(self.tmp, "editable.usda")
        item = dict(self.scene()["items"][-1], id="edit", name="Editable", kind="mesh",
                    uv={"type": "unwrap", "corners": [[[0, 0], [1, 0], [1, 1], [0, 1]]]},
                    mesh={"v": [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], "f": [4, 0, 1, 2, 3]})
        item["blenderGraph"] = dict(nodes=[dict(id=1, kind="OutputMaterial", x=1, y=2)], links=[])
        item["uv"]["bake"] = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
        quad = _quad()
        quad["pointSamples"] = [quad["positions"], _b64(np.ones((4, 3)), np.float32)]
        self.us.save({"items": [item]}, path, geometry={"edit": {"meshes": [quad]}})
        stage = Usd.Stage.Open(path)
        mesh = next(p for p in stage.Traverse() if p.IsA(UsdGeom.Mesh))
        self.assertEqual(len(mesh.GetAttribute("primvars:st").Get()), 4)
        self.assertEqual(mesh.GetAttribute("points").GetTimeSamples(), [0., 1.])
        texture = next(p for p in stage.Traverse() if p.GetName() == "Texture")
        self.assertTrue(os.path.isfile(texture.GetAttribute("inputs:file").Get().resolvedPath))
        self.assertEqual(self.us.load(path)["items"][0]["uv"], item["uv"])
        self.assertEqual(self.us.load(path)["items"][0]["blenderGraph"], item["blenderGraph"])

    def test_meshes_are_referenced_from_the_scene_not_written_into_it(self):
        path, out = self.save()
        stage = Usd.Stage.Open(path, load=Usd.Stage.LoadNone)
        layer = stage.GetRootLayer()
        # The scene layer itself holds no mesh of the model, the terrain or the scatter.
        hero = layer.GetPrimAtPath("/previz/Set/Hero")
        payloads = list(hero.payloadList.prependedItems)
        self.assertEqual(len(payloads), 1)
        self.assertTrue(payloads[0].assetPath.startswith("./assets/hero_"), payloads[0].assetPath)
        self.assertFalse([c for c in hero.nameChildren if c.typeName == "Mesh"])
        chair = layer.GetPrimAtPath("/previz/Chair")
        # A file of the user's outside the scene's folder is named where it lies.
        self.assertEqual(list(chair.payloadList.prependedItems)[0].assetPath, self.asset.replace("\\", "/"))
        ground = layer.GetPrimAtPath("/previz/Ground")
        self.assertTrue(list(ground.payloadList.prependedItems)[0].assetPath.startswith("./assets/Ground_"))
        # The converted mesh and the built ones are real meshes, beside the scene.
        assets = os.path.join(os.path.dirname(path), "assets")
        self.assertEqual(sorted(os.path.dirname(a) for a in out["assets"]), [assets] * 3)
        full = Usd.Stage.Open(path)
        meshes = [p for p in full.Traverse() if p.IsA(UsdGeom.Mesh)]
        self.assertTrue(any(str(p.GetPath()).startswith("/previz/Set/Hero/") for p in meshes))
        inst = UsdGeom.PointInstancer(full.GetPrimAtPath("/previz/Trees/Pine"))
        self.assertTrue(inst)
        self.assertEqual(len(inst.GetPositionsAttr().Get()), 3)
        self.assertEqual(out["notes"], [])

    def test_saving_again_reuses_the_converted_mesh(self):
        _, a = self.save("again_v001.usda")
        _, b = self.save("again_v002.usda")
        self.assertEqual(a["assets"], b["assets"])

    def test_lights_cameras_and_image_planes_are_usd_ones(self):
        path, _ = self.save("lights_v001.usda")
        stage = Usd.Stage.Open(path, load=Usd.Stage.LoadNone)
        spot = stage.GetPrimAtPath("/previz/Key/Light")
        self.assertTrue(spot.IsA(UsdLux.SphereLight))
        self.assertAlmostEqual(UsdLux.ShapingAPI(spot).GetShapingConeAngleAttr().Get(), 25)
        self.assertTrue(UsdLux.ShadowAPI(spot).GetShadowEnableAttr().Get())
        self.assertTrue(stage.GetPrimAtPath("/previz/Sun/Light").IsA(UsdLux.DistantLight))
        # A light shines along its item's -Y, as the viewer's do.
        m = UsdGeom.Xformable(stage.GetPrimAtPath("/previz/Sun/Light")).GetLocalTransformation()
        d = m.TransformDir((0, 0, -1))
        self.assertAlmostEqual(d[1], -1, places=5)
        self.assertTrue(stage.GetPrimAtPath("/previz/Shot_cam").IsA(UsdGeom.Camera))
        # The lens shift is the aperture offsets, as a share of the apertures.
        cam = UsdGeom.Camera(stage.GetPrimAtPath("/previz/Shot_cam"))
        self.assertAlmostEqual(cam.GetHorizontalApertureOffsetAttr().Get(), 0.1 * cam.GetHorizontalApertureAttr().Get(), places=4)
        self.assertAlmostEqual(cam.GetVerticalApertureOffsetAttr().Get(), -0.05 * cam.GetVerticalApertureAttr().Get(), places=4)
        card = stage.GetPrimAtPath("/previz/Plate/Card")
        self.assertTrue(card.IsA(UsdGeom.Mesh))
        tex = stage.GetPrimAtPath("/previz/Plate/Look/picture")
        self.assertIn("plate.png", str(tex.GetAttribute("inputs:file").Get()))
        # Animation is baked for other applications.
        hero = UsdGeom.Xformable(stage.GetPrimAtPath("/previz/Set/Hero"))
        self.assertTrue(len(hero.GetTimeSamples()) >= 10)

    def test_virtual_camera_platform_and_operator_motion(self):
        path = os.path.join(self.tmp, "rig.usda")
        def motion(x, z):
            return {"position": [{"f": 0, "v": [0, 0, 0], "ease": "linear"},
                                 {"f": 10, "v": [x, 0, z], "ease": "linear"}]}
        base = dict(position=[0, 0, 0], rotation=[0, 0, 0], scale=[1, 1, 1])
        platform = dict(base, id="platform", name="Platform", kind="group", tracks=motion(0, -10))
        head = dict(base, id="head", name="Head", kind="group", parent="platform", position=[0, 2, 0])
        camera = dict(base, id="take", name="Take", kind="camera", parent="head", tracks=motion(2, 0))
        self.us.save({"fps": 24, "length": 11, "items": [platform, head, camera]}, path)
        stage = Usd.Stage.Open(path)
        cam = UsdGeom.Camera.Get(stage, "/previz/Platform/Head/Take")
        self.assertEqual(list(cam.ComputeLocalToWorldTransform(5).ExtractTranslation()), [1, 2, -5])
        restored = self.us.load(path)["items"]
        self.assertEqual(restored[-1]["tracks"], motion(2, 0))
        self.assertEqual(restored[-1]["parent"], "head")

    def test_virtual_camera_focus_and_aperture(self):
        path = os.path.join(self.tmp, "virtual-camera.usda")
        camera = dict(self.scene()["items"][3], focusDistance=4.5, fStop=2.8)
        self.us.save({"items": [camera]}, path)
        stage = Usd.Stage.Open(path)
        cam = next(UsdGeom.Camera(p) for p in stage.Traverse() if p.IsA(UsdGeom.Camera))
        self.assertAlmostEqual(cam.GetFocusDistanceAttr().Get(), 4.5)
        self.assertAlmostEqual(cam.GetFStopAttr().Get(), 2.8, places=5)
        self.assertAlmostEqual(self.us.load(path)["items"][0]["focusDistance"], 4.5)

    def test_camera_with_partial_keys_and_tangents(self):
        keys = [
            {"f": 0, "v": [0, 0, 0], "ease": "linear", "to": [2, None, None],
             "axEase": [None, None, "hold"]},
            {"f": 10, "v": [10, 99, 99], "skip": [1, 2], "ease": "linear"},
            {"f": 20, "v": [20, 20, 20], "ease": "linear"},
        ]
        camera = {"id": "cam", "kind": "camera", "name": "Camera", "position": [0, 0, 0],
                  "rotation": [0, 0, 0], "scale": [1, 1, 1], "tracks": {"position": keys}}
        path = os.path.join(self.dirs["output"], "scenes", "partial.usda")
        self.us.save({"fps": 24, "length": 21, "items": [camera]}, path)
        stage = Usd.Stage.Open(path)
        cam = next(p for p in stage.Traverse() if p.IsA(UsdGeom.Camera))
        translate = cam.GetAttribute("xformOp:translate")
        self.assertEqual(list(translate.Get(5)), [6.25, 5, 0])
        self.assertEqual(list(translate.Get(10)), [10, 10, 0])
        self.assertEqual(self.us.load(path)["items"][0]["tracks"]["position"], keys)

    def test_an_orthographic_camera_keeps_its_projection_and_width(self):
        scene = {"fps": 24, "length": 10, "items": [
            {"id": "oc", "kind": "camera", "name": "Top cam", "projection": "orthographic", "ortho": 12,
             "position": [0, 100, 0], "rotation": [-90, 0, 0], "scale": [1, 1, 1],
             "resolution": [1920, 1080], "tracks": {}}]}
        path = os.path.join(self.dirs["output"], "scenes", "ortho_v001.usda")
        self.us.save(scene, path)
        stage = Usd.Stage.Open(path, load=Usd.Stage.LoadNone)
        cam = next((UsdGeom.Camera(p) for p in stage.Traverse() if p.IsA(UsdGeom.Camera)), None)
        self.assertIsNotNone(cam)
        # The width is the horizontal aperture in world units, the vertical follows
        # the picture's shape, and the focal length is 1 (an orthographic stage).
        self.assertEqual(str(cam.GetProjectionAttr().Get()), "orthographic")
        self.assertAlmostEqual(cam.GetHorizontalApertureAttr().Get(), 12, places=4)
        self.assertAlmostEqual(cam.GetVerticalApertureAttr().Get(), 12 * 1080 / 1920, places=4)
        self.assertAlmostEqual(cam.GetFocalLengthAttr().Get(), 1.0, places=4)
        back = self.us.load(path)
        oc = next(it for it in back["items"] if it["id"] == "oc")
        self.assertEqual(oc["projection"], "orthographic")
        self.assertEqual(oc["ortho"], 12)
        # A foreign stage's orthographic camera comes in as one.
        foreign = os.path.join(self.tmp, "foreign_ortho.usda")
        st = Usd.Stage.CreateNew(foreign)
        UsdGeom.Xform.Define(st, "/World")
        fc = UsdGeom.Camera.Define(st, "/World/TopCam")
        fc.CreateProjectionAttr(UsdGeom.Tokens.orthographic)
        fc.CreateHorizontalApertureAttr(7.5)
        fc.CreateVerticalApertureAttr(5.0)
        fc.CreateFocalLengthAttr(1.0)
        st.GetRootLayer().Save()
        got = self.us.load(foreign)
        item = next((it for it in got["items"] if it["kind"] == "camera"), None)
        self.assertIsNotNone(item)
        self.assertEqual(item["projection"], "orthographic")
        self.assertAlmostEqual(item["ortho"], 7.5, places=4)

    def test_opening_gives_the_scene_back_exactly(self):
        path, _ = self.save("back_v001.usda")
        scene = self.us.load(path)
        want = self.scene()
        self.assertEqual([it["id"] for it in scene["items"]], [it["id"] for it in want["items"]])
        for key in ("animLayers", "sequencer", "displayLayers", "activeCamera"):
            self.assertEqual(scene[key], want[key], key)
        hero = next(it for it in scene["items"] if it["id"] == "hero")
        self.assertEqual(hero["src"]["filename"], "hero.glb")          # still the original file
        self.assertTrue(hero["src"]["usdAsset"].endswith(".usdc"))
        self.assertEqual(hero["layerTracks"], want["items"][1]["layerTracks"])
        self.assertEqual(hero["usd"], want["items"][1]["usd"])

    def test_a_model_whose_file_is_gone_falls_back_to_its_copy(self):
        moved = os.path.join(self.dirs["input"], "3d", "gone.glb")
        shutil.copy(self.glb, moved)
        scene = self.scene()
        scene["items"][1]["src"] = {"filename": "gone.glb", "subfolder": "3d", "type": "input"}
        path = os.path.join(self.dirs["output"], "scenes", "gone_v001.usda")
        self.us.save(scene, path)
        os.remove(moved)
        hero = next(it for it in self.us.load(path)["items"] if it["id"] == "hero")
        self.assertTrue(hero["src"]["path"].endswith(".usdc"))
        self.assertEqual(hero["src"]["format"], "usd")

    def test_outliner_edits_inside_an_asset_are_overrides(self):
        path, _ = self.save("edits_v001.usda")
        layer = Sdf.Layer.FindOrOpen(path)
        back = layer.GetPrimAtPath("/previz/Chair/Back")
        self.assertEqual(back.specifier, Sdf.SpecifierOver)
        self.assertEqual(back.attributes["visibility"].default, "invisible")
        chair = layer.GetPrimAtPath("/previz/Chair")
        self.assertEqual(dict(chair.variantSelections), {"look": "metal"})
        # The converted glb's head is found by its node name.
        full = Usd.Stage.Open(path)
        head = [p for p in Usd.PrimRange(full.GetPrimAtPath("/previz/Set/Hero")) if p.GetName() == "Head"]
        self.assertTrue(head)
        self.assertEqual(UsdGeom.Imageable(head[0]).ComputeVisibility(), UsdGeom.Tokens.invisible)
        # The asset itself is untouched.
        self.assertNotIn("metal", open(self.asset).read().split("variants = {")[-1][:40])

    def test_the_prim_tree_of_an_asset_with_edits(self):
        tree = self.us.prim_tree(self.asset)
        self.assertEqual(tree["root"], "/Chair")
        self.assertEqual([p["rel"] for p in tree["prims"]], ["Seat", "Back"])
        self.assertEqual(tree["variants"]["look"]["choices"], ["metal", "wood"])
        self.assertEqual(tree["variants"]["look"]["selection"], "wood")
        edited = self.us.prim_tree(self.asset, edits={"overs": {"Back": {"visible": False}},
                                                       "variants": {"": {"look": "metal"}}})
        self.assertFalse(next(p for p in edited["prims"] if p["rel"] == "Back")["visible"])
        self.assertEqual(edited["variants"]["look"]["selection"], "metal")

    def test_a_simple_shader_is_a_preview_surface_bound_over_the_assets_own(self):
        from pxr import UsdShade
        scene = {"fps": 24, "length": 10, "items": [
            {"id": "chair", "kind": "model", "name": "Chair", "parent": None, "src": {"path": self.asset},
             "position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1], "tracks": {},
             "shade": {"color": "#ff0000", "roughness": 0.2, "metalness": 1}},
            {"id": "box", "kind": "primitive", "name": "Box", "parent": None, "primitive": {"type": "box"},
             "position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1], "tracks": {},
             "shade": {"color": "#00ff00"}},
            {"id": "cam", "kind": "camera", "name": "Cam", "parent": None, "fov": 40,
             "position": [0, 0, 5], "rotation": [0, 0, 0], "scale": [1, 1, 1], "tracks": {},
             "shade": {"color": "#0000ff"}},
        ]}
        path = os.path.join(self.dirs["output"], "scenes", "shade_v001.usda")
        self.us.save(scene, path)
        st = Usd.Stage.Open(path)
        seat = st.GetPrimAtPath("/previz/Chair/Seat")
        self.assertTrue(seat.IsValid())
        mat, _ = UsdShade.MaterialBindingAPI(seat).ComputeBoundMaterial()
        self.assertTrue(mat, "the asset's own prims take the shader")
        shader = UsdShade.Shader(next(p for p in Usd.PrimRange(mat.GetPrim()) if p.IsA(UsdShade.Shader)))
        self.assertAlmostEqual(shader.GetInput("roughness").Get(), 0.2, places=5)
        self.assertAlmostEqual(shader.GetInput("metallic").Get(), 1.0, places=5)
        r, g, b = shader.GetInput("diffuseColor").Get()
        self.assertAlmostEqual(r, 1.0, places=4)
        self.assertAlmostEqual(g + b, 0.0, places=4)
        box_mat, _ = UsdShade.MaterialBindingAPI(st.GetPrimAtPath("/previz/Box")).ComputeBoundMaterial()
        self.assertTrue(box_mat)
        cam_mat, _ = UsdShade.MaterialBindingAPI(st.GetPrimAtPath("/previz/Cam")).ComputeBoundMaterial()
        self.assertFalse(cam_mat, "a camera takes no shader")
        back = {it["id"]: it for it in self.us.load(path)["items"]}
        self.assertEqual(back["chair"]["shade"], {"color": "#ff0000", "roughness": 0.2, "metalness": 1})
        self.assertEqual(back["box"]["shade"]["color"], "#00ff00")
        self.assertEqual(self.uio.clean_shade({"color": "nope", "roughness": 5}),
                         {"color": "#b4b4b4", "roughness": 1.0, "metalness": 0.0})

    def test_the_prim_tree_lists_prims_nested_deeper_than_one_level(self):
        nested = os.path.join(self.tmp, "props", "pile.usda")
        st = Usd.Stage.CreateNew(nested)
        st.SetDefaultPrim(UsdGeom.Xform.Define(st, "/Pile").GetPrim())
        UsdGeom.Xform.Define(st, "/Pile/Cardbox_A1")
        UsdGeom.Mesh.Define(st, "/Pile/Cardbox_A1/proto")
        st.GetRootLayer().Save()
        tree = self.us.prim_tree(nested)
        self.assertEqual([(p["rel"], p["parent"]) for p in tree["prims"]],
                         [("Cardbox_A1", ""), ("Cardbox_A1/proto", "Cardbox_A1")])

    def _instanced_layout(self, n=40, name="layout"):
        """A layout of n instanced copies of one referenced mesh (as Pixar's Kitchen Set
        instanced): its meshes are instance proxies."""
        folder = os.path.join(self.tmp, name)
        os.makedirs(folder, exist_ok=True)
        part = os.path.join(folder, "spoon.usda")
        st = Usd.Stage.CreateNew(part)
        root = UsdGeom.Xform.Define(st, "/Spoon")
        st.SetDefaultPrim(root.GetPrim())
        m = UsdGeom.Mesh.Define(st, "/Spoon/Geom")
        m.CreatePointsAttr([(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)])
        m.CreateFaceVertexCountsAttr([4])
        m.CreateFaceVertexIndicesAttr([0, 1, 2, 3])
        st.GetRootLayer().Save()
        path = os.path.join(folder, "layout.usda")
        st = Usd.Stage.CreateNew(path)
        top = UsdGeom.Xform.Define(st, "/Set")
        st.SetDefaultPrim(top.GetPrim())
        for i in range(n):
            x = UsdGeom.Xform.Define(st, f"/Set/Spoon_{i}")
            x.AddTranslateOp().Set((float(i) * 2, 0.0, 0.0))
            x.GetPrim().GetReferences().AddReference("./spoon.usda")
            x.GetPrim().SetInstanceable(True)
        st.GetRootLayer().Save()
        return path, n

    def test_an_instanced_layout_draws_and_its_prims_are_listed(self):
        path, n = self._instanced_layout()
        verts, faces, _colors = self.uio.stage_to_mesh(path)
        self.assertEqual(len(verts), 4 * n)
        self.assertEqual(len(faces), 2 * n)
        self.assertAlmostEqual(float(verts[:, 0].max()), 2 * (n - 1) + 1)
        # One copy alone, in its own space.
        one, _f, _c = self.uio.stage_to_mesh(path, prim_path="/Set/Spoon_7")
        self.assertAlmostEqual(float(one[:, 0].max()), 1.0)
        tree = self.us.prim_tree(path, "/Set/Spoon_3")
        self.assertEqual([p["rel"] for p in tree["prims"]], ["Geom"])
        self.assertTrue(tree["prims"][0]["proxy"])
        # An override inside an instance cannot be authored; it is left out, not an error.
        edited = self.us.prim_tree(path, "/Set/Spoon_3", edits={"overs": {"Geom": {"visible": False}}})
        self.assertEqual(len(edited["prims"]), 1)

    def test_the_models_of_one_layout_share_one_open_stage(self):
        path, n = self._instanced_layout(30, "layout_shared")
        self.uio._STAGES.clear()
        seen = set()
        for i in range(n):
            self.uio.stage_to_mesh(path, prim_path=f"/Set/Spoon_{i}")
            with self.uio.shared_stage(path, f"/Set/Spoon_{i}") as stage:
                seen.add(id(stage))
        self.assertEqual(len(seen), 1)
        self.assertEqual(len(self.uio._STAGES), 1)
        # Edits are a stage of their own; the plain one is not touched by them.
        with self.uio.shared_stage(path, "/Set/Spoon_1", {"overs": {"": {"visible": False}}}) as edited:
            self.assertNotIn(id(edited), seen)

    def test_a_layout_saved_and_opened_again_still_draws_every_model(self):
        """Kitchen Set opened, saved as .usda and opened again: each model kept its
        layout's prim path while pointing at the asset file, and drew nothing
        ("/Kitchen_set/.../BowlD_1 is not in Bowl.usd")."""
        folder = os.path.join(self.tmp, "kitchen")
        os.makedirs(os.path.join(folder, "assets"), exist_ok=True)
        bowl = os.path.join(folder, "assets", "Bowl.usda")
        st = Usd.Stage.CreateNew(bowl)
        root = UsdGeom.Xform.Define(st, "/Bowl")
        st.SetDefaultPrim(root.GetPrim())
        m = UsdGeom.Mesh.Define(st, "/Bowl/Geom")
        m.CreatePointsAttr([(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0)])
        m.CreateFaceVertexCountsAttr([4])
        m.CreateFaceVertexIndicesAttr([0, 1, 2, 3])
        st.GetRootLayer().Save()
        layout = os.path.join(folder, "Kitchen_set.usda")
        st = Usd.Stage.CreateNew(layout)
        top = UsdGeom.Xform.Define(st, "/Kitchen_set")
        st.SetDefaultPrim(top.GetPrim())
        UsdGeom.Xform.Define(st, "/Kitchen_set/Props_grp")
        for i in range(3):
            x = UsdGeom.Xform.Define(st, f"/Kitchen_set/Props_grp/BowlD_{i}")
            x.AddTranslateOp().Set((float(i) * 2, 0.0, 0.0))
            x.GetPrim().GetPayloads().AddPayload("./assets/Bowl.usda")
            x.GetPrim().SetInstanceable(True)
        st.GetRootLayer().Save()

        scene = self.us.load(layout)
        models = [it for it in scene["items"] if it.get("kind") == "model"]
        self.assertEqual(len(models), 3)
        saved = os.path.join(self.dirs["output"], "scenes", "kitchen_again.usda")
        self.us.save(scene, saved)
        for round_trip in range(2):
            back = self.us.load(saved)
            models = [it for it in back["items"] if it.get("kind") == "model"]
            self.assertEqual(len(models), 3)
            for it in models:
                src = it["src"]
                verts, _f, _c = self.uio.stage_to_mesh(src["path"], prim_path=src.get("prim"))
                self.assertEqual(len(verts), 4, src)
            # Saved again from the reopened scene, it still opens.
            self.us.save(back, saved)
        # A scene saved after such a reopen (the asset as path, the layout's prim
        # kept) opens too: the prim is dropped when the path IS the asset.
        for it in back["items"]:
            if it.get("kind") == "model":
                it["src"]["path"] = it["src"]["asset"]
        self.us.save(back, saved)
        os.remove(layout)               # and with the layout gone, the asset stands in
        for it in self.us.load(saved)["items"]:
            if it.get("kind") == "model":
                self.assertNotIn("prim", it["src"])
                verts, _f, _c = self.uio.stage_to_mesh(it["src"]["path"])
                self.assertEqual(len(verts), 4)

    def test_an_old_json_scene_still_opens_and_saves_as_usd(self):
        old = {"fps": 24, "length": 10, "items": [
            {"id": "b", "kind": "primitive", "name": "Box", "primitive": {"type": "box"}, "color": "#ff0000",
             "position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1], "tracks": {}}]}
        path = os.path.join(self.dirs["output"], "scenes", "old.usda")
        self.us.save(old, path)
        back = self.us.load(path)
        self.assertEqual(back["items"][0]["primitive"], {"type": "box"})
        stage = Usd.Stage.Open(path)
        self.assertTrue(stage.GetPrimAtPath("/previz/Box").IsA(UsdGeom.Cube))


if __name__ == "__main__":
    unittest.main()

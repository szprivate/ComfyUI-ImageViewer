"""Paint and Comp write the Dependencies tab's records (src/deps_write.py), the Send node's format: what a saved /
exported / rendered file was made from, and the file in each input's .derived.json - read back by deps_graph.

    python -m unittest discover -s tests -p test_deps_paint_comp.py
"""
import importlib
import json
import os
import shutil
import sys
import tempfile
import types
import unittest

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_pkg = types.ModuleType("_dpc")
_pkg.__path__ = [os.path.join(ROOT, "src")]
sys.modules.setdefault("_dpc", _pkg)
DG = importlib.import_module("_dpc.deps_graph")
CW = importlib.import_module("_dpc.comp_write")
IO = importlib.import_module("_dpc.comp_io")
M = importlib.import_module("_dpc.comp_model")
PR = importlib.import_module("_dpc.paint_routes")
PI = importlib.import_module("_dpc.paint_io")


def save_png(path, shade):
    from PIL import Image
    px = np.zeros((16, 24, 4), np.uint8)
    px[..., 0] = shade
    px[..., 3] = 255
    Image.fromarray(px, "RGBA").save(path)


class Rules:
    """export_rules stood in: <out>/<name>_v###.<ext>."""

    def __init__(self, out):
        self.out, self.n = out, 0

    def target(self, kind, name, ext, output_dir, context=None):
        self.n += 1
        return {"path": os.path.join(self.out, f"{name}_v{self.n:03d}.{ext}"), "version": self.n}


def names(items):
    return sorted(os.path.basename(i["path"]) for i in items)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = os.path.realpath(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        DG.set_roots({"input": self.tmp, "output": self.tmp, "temp": self.tmp})
        self.addCleanup(DG.set_roots, None)
        DG._unknown.clear()
        DG._fp_cache.clear()
        self.plate = os.path.join(self.tmp, "plate.png")
        self.extra = os.path.join(self.tmp, "logo.png")
        save_png(self.plate, 90)
        save_png(self.extra, 200)


class PaintDeps(Base):
    def open_with_logo(self):
        tok, _doc = PR.open_doc(self.plate)
        s = PR.BOOK.get(tok)

        def read_image(f):
            return PI.image_pixels(f)
        read_image.origin = os.path.abspath
        PR.O.apply_ops(s.doc, [{"op": "add_layer", "file": self.extra}], read_image)
        return s

    def test_an_export_and_a_save_know_the_opened_picture_and_the_placed_one(self):
        s = self.open_with_logo()
        rules = Rules(self.tmp)
        png = PR.export(s, rules, self.tmp, "png", name="look")["path"]
        self.assertEqual(names(DG.inputs_of(png)), ["logo.png", "plate.png"])
        self.assertEqual(DG.deps_of(png)["kind"], "paint")
        ora = PR.save(s, rules, self.tmp, name="look")["path"]
        self.assertEqual(names(DG.inputs_of(ora)), ["logo.png", "plate.png"])
        # Down from the plate: both files made from it, read from its .derived.json.
        g = DG.graph(self.plate)
        self.assertEqual({os.path.basename(n["id"]) for n in g["nodes"]},
                         {"plate.png", os.path.basename(png), os.path.basename(ora)})
        self.assertTrue(os.path.isfile(os.path.join(self.tmp, "agent_metadata", "plate.png.derived.json")))

    def test_an_ora_keeps_its_layers_origins_and_an_export_from_it_names_it(self):
        s = self.open_with_logo()
        ora = PR.save_as(s, self.tmp, "kept", "ora")["path"]
        tok, _ = PR.open_doc(ora)
        s2 = PR.BOOK.get(tok)
        self.assertEqual(sorted(os.path.basename(L.get("origin", "")) for L in s2.doc.meta["layers"]),
                         ["logo.png", "plate.png"])
        psd = PR.save_as(s2, self.tmp, "kept", "psd")["path"]
        self.assertEqual(names(DG.inputs_of(psd)), ["kept.ora", "logo.png", "plate.png"])
        # Saved over itself: never its own input.
        PR.save(s2, Rules(self.tmp), self.tmp)
        self.assertNotIn("kept.ora", names(DG.inputs_of(ora)))

    def test_a_changed_input_makes_the_export_out_of_date(self):
        s = self.open_with_logo()
        png = PR.export(s, Rules(self.tmp), self.tmp, "png")["path"]
        self.assertEqual(DG.stale_reason(png), "")
        save_png(self.extra, 10)
        DG._fp_cache.clear()
        self.assertIn("logo.png", DG.stale_reason(png))


class CompDeps(Base):
    def comp(self):
        nodes = [{"id": "Read1", "type": "read", "file": "plate.png", "inputs": []},
                 {"id": "Read2", "type": "read", "file": "logo.png", "inputs": []},
                 {"id": "Merge1", "type": "merge", "inputs": ["Read1", "Read2"]},
                 {"id": "Write1", "type": "write", "name": "main", "file_type": "png", "file": "out/main.####.png",
                  "inputs": ["Merge1"]},
                 {"id": "Write2", "type": "write", "name": "plateonly", "file_type": "png", "file": "out/p.####.png",
                  "inputs": ["Read1"]},
                 {"id": "Output1", "type": "output", "inputs": ["Write1"]}]
        c, _ = M.normalize({"comp": 1, "format": {"width": 24, "height": 16, "fps": 25, "frames": 3},
                            "output": "Output1", "nodes": nodes})
        cpath = os.path.join(self.tmp, "shot_v001.comp.json")
        IO.write(cpath, c)
        return c, cpath

    def test_each_write_knows_the_reads_up_its_wires_and_the_comp(self):
        c, cpath = self.comp()
        got = CW.render(c, cpath, CW.plan(c, cpath), IO.Sources(cpath))
        main, plate_only = got[0]["files"], got[1]["files"]
        self.assertEqual(len(main), 3)
        for f in main:                                 # every frame's sidecar
            self.assertEqual(names(DG.inputs_of(f)), ["logo.png", "plate.png", "shot_v001.comp.json"])
        self.assertEqual(names(DG.inputs_of(plate_only[0])), ["plate.png", "shot_v001.comp.json"])
        self.assertEqual(DG.deps_of(main[0])["pass_class"], "Comp main")
        # The inputs list each Write's first frame only, not all of its frames.
        made = {os.path.basename(i["path"]) for i in DG.derived_of(self.plate)}
        self.assertEqual(made, {os.path.basename(main[0]), os.path.basename(plate_only[0])})
        made = {os.path.basename(i["path"]) for i in DG.derived_of(self.extra)}
        self.assertEqual(made, {os.path.basename(main[0])})

    def test_a_sequence_read_is_named_by_its_first_frame_and_the_comp_file_by_its_reads(self):
        for n in (7, 8):
            save_png(os.path.join(self.tmp, f"seq.{n:04d}.png"), 50)
        c, cpath = self.comp()
        c["nodes"][1]["file"] = "seq.####.png"
        files = CW.upstream_files(c, cpath, "all")
        self.assertEqual([os.path.basename(f["path"]) for f in files], ["shot_v001.comp.json", "plate.png", "seq.0007.png"])
        PR.DW.record([cpath], files[1:], "comp", "Comp")
        self.assertEqual(names(DG.inputs_of(cpath)), ["plate.png", "seq.0007.png"])


if __name__ == "__main__":
    unittest.main()

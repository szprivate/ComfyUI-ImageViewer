"""lora_io picture sets: a dataset made in the panel and pictures / film frames added to it (the Gaussian splat
source the 3D space trains from). Run: python -m unittest tests.test_lora_picture_sets"""
import importlib.util
import json
import os
import tempfile
import unittest

_spec = importlib.util.spec_from_file_location("lora_io", os.path.join(os.path.dirname(__file__), "..", "src", "lora_io.py"))
io = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(io)


class PictureSetTests(unittest.TestCase):
    def setUp(self):
        self.out = tempfile.mkdtemp()
        self.src = tempfile.mkdtemp()

    def pic(self, name, size=(20, 10)):
        from PIL import Image
        p = os.path.join(self.src, name)
        Image.new("RGB", size, (200, 10, 10)).save(p)
        return p

    def test_create_then_add_pictures(self):
        out = io.create_dataset(self.out, "hall", "the hall", "scene")
        self.assertEqual(out["manifest"]["kind"], "scene")
        self.assertEqual(out["manifest"]["items"], [])
        self.assertTrue(any(d["name"] == "hall" for d in io.list_datasets(self.out)))
        with self.assertRaises(io.LoraError) as cm:
            io.create_dataset(self.out, "hall")
        self.assertEqual(cm.exception.status, 409)
        for bad in ("../x", "", "a/b"):
            with self.assertRaises(io.LoraError):
                io.create_dataset(self.out, bad)
        a, b = self.pic("a.png"), self.pic("b.jpg", (30, 40))
        res = io.add_files(self.out, "hall", [a, b, a, os.path.join(self.src, "gone.png"), __file__])
        self.assertEqual(res["added"], ["i001", "i002"])
        self.assertEqual([s["why"] for s in res["skipped"]], ["already in the dataset", "not found", "not a picture or a film"])
        it = res["manifest"]["items"][1]
        self.assertEqual((it["file"], it["original"], it["size"], it["crop"]), ("items/i002.jpg", b, [30, 40], None))
        self.assertTrue(os.path.isfile(os.path.join(self.out, "agent", "lora_datasets", "hall", "items", "i002.jpg")))
        again = io.add_files(self.out, "hall", [b])
        self.assertEqual(again["added"], [])
        self.assertEqual(io.get_dataset(self.out, "hall")["manifest"]["summary"]["count"], 2)

    def test_a_folder_adds_its_pictures_by_name(self):
        io.create_dataset(self.out, "f")
        sub = os.path.join(self.src, "sub")
        os.makedirs(sub)
        self.pic("z.png"), self.pic("a.jpg")
        open(os.path.join(self.src, "readme.txt"), "w").close()
        res = io.add_files(self.out, "f", [self.src])
        self.assertEqual([os.path.basename(i["original"]) for i in res["manifest"]["items"]], ["a.jpg", "z.png"])

    def test_ids_fill_after_the_highest_used(self):
        io.create_dataset(self.out, "s")
        ds = os.path.join(self.out, "agent", "lora_datasets", "s")
        m = json.load(open(os.path.join(ds, "manifest.json")))
        m["items"] = [{"id": "i001", "file": "items/i001.png"}, {"id": "i003", "file": "items/i003.png"}]
        io.write_json(os.path.join(ds, "manifest.json"), m)
        res = io.add_files(self.out, "s", [self.pic("c.png"), self.pic("d.png")])
        self.assertEqual(res["added"], ["i002", "i004"])

    def test_film_frames(self):
        try:
            import av  # noqa: F401
            import numpy as np
        except ImportError:
            self.skipTest("PyAV not installed")
        film = os.path.join(self.src, "walk.mp4")
        with av.open(film, "w") as c:
            st = c.add_stream("mpeg4", rate=24)
            st.width, st.height, st.pix_fmt = 64, 48, "yuv420p"
            for i in range(48):
                fr = av.VideoFrame.from_ndarray(np.full((48, 64, 3), i * 5, "uint8"), format="rgb24")
                for p in st.encode(fr):
                    c.mux(p)
            for p in st.encode():
                c.mux(p)
        io.create_dataset(self.out, "walk")
        res = io.add_files(self.out, "walk", [film], max_film_frames=10)
        self.assertGreaterEqual(len(res["added"]), 8)
        self.assertLessEqual(len(res["added"]), 10)
        it = res["manifest"]["items"][0]
        self.assertEqual((it["source"], it["film"], it["size"]), ("film", film, [64, 48]))
        self.assertEqual(io.add_files(self.out, "walk", [film])["added"], [])     # the same film again: skipped


if __name__ == "__main__":
    unittest.main()

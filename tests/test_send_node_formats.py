"""Send to Image Viewer: the node's codecs, bit depths, alpha and layered files (file_writer).

Films need PyAV (ComfyUI's interpreter has it); the layered files need nothing but numpy and Pillow."""
import importlib
import os
import shutil
import sys
import tempfile
import types
import unittest

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

try:
    import av  # noqa: F401
except Exception:  # pragma: no cover
    av = None


def _load(tmp):
    fp = types.ModuleType("folder_paths")
    dirs = {"output": os.path.join(tmp, "out"), "temp": os.path.join(tmp, "temp")}
    for d in dirs.values():
        os.makedirs(d, exist_ok=True)
    fp.get_output_directory = lambda: dirs["output"]
    fp.get_temp_directory = lambda: dirs["temp"]

    def get_save_image_path(prefix, out_dir, w=0, h=0):
        folder = os.path.join(out_dir, os.path.dirname(prefix))
        return folder, os.path.basename(prefix), 1, os.path.dirname(prefix), prefix
    fp.get_save_image_path = get_save_image_path
    saved = sys.modules.get("folder_paths")
    sys.modules["folder_paths"] = fp
    name = "imageviewer_send_formats_under_test"
    pkg = types.ModuleType(name)
    pkg.__path__ = [os.path.join(ROOT, "src")]
    sys.modules[name] = pkg
    try:
        fw = importlib.import_module(name + ".file_writer")
        P = importlib.import_module(name + ".paint_io")
    finally:
        if saved is None:
            sys.modules.pop("folder_paths", None)
        else:
            sys.modules["folder_paths"] = saved
    fw.folder_paths = fp
    return fw, P, dirs


def _frames(n=3, h=64, w=96):
    """A ramp per frame, so a 10-bit film can be told from an 8-bit one."""
    x = np.linspace(0, 1, w, dtype=np.float32)[None, :, None]
    f = np.broadcast_to(x, (h, w, 3)).copy()
    return np.stack([f * (0.5 + 0.25 * i) for i in range(n)])


class FilmChoices(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        cls.fw, cls.P, cls.dirs = _load(cls.tmp)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_a_plan_holds_each_codec_to_what_it_can(self):
        fw = self.fw
        every = {c: True for c in fw._ENCODERS}
        p = fw.video_plan("mov", "prores_4444", "10", True, available=every)
        self.assertEqual((p["encoder"], p["pix_fmt"], p["options"]["profile"], p["alpha"]),
                         ("prores_ks", "yuva444p10le", "4", True))
        p = fw.video_plan("mov", "prores_hq", "8", True, available=every)
        self.assertEqual((p["pix_fmt"], p["depth"], p["alpha"]), ("yuv422p10le", "10", False))
        self.assertTrue(any("alpha" in n for n in p["notes"]))
        p = fw.video_plan("mp4", "h265", "10", available=every)
        self.assertEqual((p["encoder"], p["pix_fmt"]), ("libx265", "yuv420p10le"))
        p = fw.video_plan("webm", "vp9", "10", True, available=every)
        self.assertEqual((p["pix_fmt"], p["depth"]), ("yuva420p", "8"))
        p = fw.video_plan("mp4", "h265", None, available={**every, "h265": False})
        self.assertEqual(p["codec"], "h264")
        self.assertTrue(p["notes"])
        p = fw.video_plan("mov", "dnxhr", "10", available=every, size=(1920, 1080))
        self.assertEqual((p["options"]["profile"], p["pix_fmt"]), ("dnxhr_hqx", "yuv422p10le"))
        self.assertEqual(fw.video_plan("mov", "dnxhr", "10", available=every, size=(64, 36))["codec"], "prores")
        self.assertEqual(fw.video_plan("mp4", "h265", "10", available=every, size=(48, 36))["codec"], "h264")

    def test_auto_writes_what_saving_always_wrote(self):
        fw = self.fw
        self.assertFalse(fw.wants_own_video({"codec": "auto", "bit_depth": "auto"}, "mp4"))
        self.assertFalse(fw.wants_own_video({"codec": "prores"}, "mov"))
        self.assertTrue(fw.wants_own_video({"codec": "h265"}, "mp4"))
        self.assertTrue(fw.wants_own_video({"bit_depth": "10"}, "mp4"))
        # A value left over from another format means nothing here.
        self.assertFalse(fw.wants_own_video({"bit_depth": "32 float"}, "mp4"))

    def test_the_menus_only_grew(self):
        fw = self.fw
        for v in ("auto", "prores", "h264"):
            self.assertIn(v, fw.NODE_CODEC_MENU)
        self.assertEqual(fw.BIT_DEPTH_MENU[:5], ["auto", "8", "16", "32 float", "16 float"])
        self.assertNotIn("mp4", fw.formats()["bit_depths"])
        self.assertNotIn("psd", fw.formats()["stills"])

    @unittest.skipIf(av is None, "needs PyAV")
    def test_films_come_out_in_the_codec_depth_and_alpha_asked_for(self):
        fw = self.fw
        frames = _frames()
        alpha = np.ones(frames.shape[:3], np.float32)
        alpha[:, :, :10] = 0
        cases = [("mp4", "h265", "10", "auto", None, "hevc", "yuv420p10le"),
                 ("mp4", "h264", "10", "auto", None, "h264", "yuv420p10le"),
                 ("mov", "prores_4444", "auto", fw.ALPHA_MASK, alpha, "prores", "yuva444p"),
                 ("mov", "png", "16", fw.ALPHA_MASK, alpha, "png", "rgba64be"),
                 ("webm", "vp9", "auto", fw.ALPHA_MASK, alpha, "vp9", None),
                 ("mov", "dnxhr", "10", "auto", None, "prores", "yuv422p10le"),   # too small: ProRes
                 ("webm", "av1", "10", "auto", None, None, "yuv420p10le")]
        for ext, codec, depth, am, mask, want_codec, want_pix in cases:
            with self.subTest(ext=ext, codec=codec):
                saved, shown = fw.write_output(frames, f"films/{codec}_{depth}", ext, 24,
                                               options={"codec": codec, "bit_depth": depth, "alpha": am},
                                               mask=mask)
                path = saved[0]
                self.assertTrue(path.endswith("." + ext) and os.path.getsize(path) > 0)
                with av.open(path) as c:
                    s = c.streams.video[0]
                    if want_codec:
                        self.assertEqual(s.codec_context.name, want_codec)
                    if want_pix:
                        # ProRes 4444 decodes at 12 bits whatever went in: the kind is what counts
                        self.assertTrue(s.codec_context.pix_fmt.startswith(want_pix), s.codec_context.pix_fmt)
                    if codec == "h265":
                        self.assertEqual(s.codec_context.codec_tag, "hvc1")
                    n = sum(1 for _ in c.decode(video=0))
                self.assertEqual(n, 3)

    @unittest.skipIf(av is None, "needs PyAV")
    def test_a_film_keeps_its_sound(self):
        fw = self.fw
        sr = 48000
        t = np.arange(sr // 8, dtype=np.float32) / sr
        audio = {"waveform": np.sin(2 * np.pi * 440 * t)[None, None].repeat(2, 1), "sample_rate": sr}
        saved, _ = fw.write_output(_frames(), "films/sound", "mp4", 24,
                                   options={"codec": "h265"}, audio=audio)
        with av.open(saved[0]) as c:
            self.assertEqual(len(c.streams.audio), 1)


    @unittest.skipIf(av is None, "needs PyAV")
    def test_auto_films_are_written_without_imageio(self):
        """ComfyUI does not bring imageio (Sebastian's Mac 2026-12-10): an auto film goes through PyAV."""
        fw = self.fw
        real = fw._have_imageio
        fw._have_imageio = lambda: False
        try:
            for ext, want in (("mp4", "h264"), ("mov", "prores"), ("webm", "vp9")):
                with self.subTest(ext=ext):
                    saved, shown = fw.write_output(_frames(), f"films/plain_{ext}", ext, 24)
                    self.assertTrue(saved[0].endswith("." + ext))
                    with av.open(saved[0]) as c:
                        self.assertEqual(c.streams.video[0].codec_context.name, want)
                        self.assertEqual(sum(1 for _ in c.decode(video=0)), 3)
                    self.assertEqual(shown[0]["kind"], "video")
                    self.assertTrue(shown[0]["thumb"] and os.path.exists(shown[0]["thumb"]))
        finally:
            fw._have_imageio = real

    @unittest.skipIf(av is None, "needs PyAV")
    def test_a_video_input_keeps_its_own_rate_and_sound_in_every_film_format(self):
        """Sebastian 2026-12-11: a VIDEO's films take its frame rate (not the node's fps) and its sound."""
        import types as _t
        from fractions import Fraction
        fw = self.fw
        sr = 44100
        t = np.arange(sr, dtype=np.float32) / sr
        audio = {"waveform": np.sin(2 * np.pi * 440 * t)[None, None].repeat(2, 1), "sample_rate": sr}

        class Video:
            def __init__(self, rate, said=True):
                self.rate, self.said = rate, said
            def get_components(self):
                return _t.SimpleNamespace(images=_frames(12), audio=audio, frame_rate=self.rate)
            def get_frame_rate(self):
                if not self.said:
                    raise RuntimeError("no rate")
                return self.rate
            def get_dimensions(self):
                return 96, 64
            def get_frame_count(self):
                return 12
            def save_to(self, path):
                raise RuntimeError("not ComfyUI")

        cases = (("mov", {}), ("webm", {}), ("mp4", {"codec": "h265"}), ("mov", {"codec": "h264"}))
        for i, (ext, opts) in enumerate(cases):
            with self.subTest(ext=ext, opts=opts):
                rate = Fraction(24000, 1001) if i % 2 else Fraction(25)
                saved, shown = fw.write_video_input(Video(rate, said=i != 3), True, f"vid/{ext}{i}", ext, 12,
                                                    options=opts)
                with av.open(saved[0]) as c:
                    self.assertEqual(c.streams.video[0].average_rate, rate)
                    self.assertEqual(len(c.streams.audio), 1)
                self.assertAlmostEqual(shown[0]["fps"], float(rate), places=3)


class StillsAndLayers(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        cls.fw, cls.P, cls.dirs = _load(cls.tmp)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_a_png_takes_its_alpha_from_the_mask(self):
        fw = self.fw
        from PIL import Image
        frames = _frames(1)
        mask = np.zeros(frames.shape[:3], np.float32)
        mask[:, 5:20, 5:20] = 1
        for mode, inside, outside in ((fw.ALPHA_AUTO, 255, 0), (fw.ALPHA_MASK, 255, 0),
                                      (fw.ALPHA_MASK_INV, 0, 255)):
            with self.subTest(mode=mode):
                saved, _ = fw.write_output(frames, f"stills/a_{len(mode)}", "png", 24,
                                           options={"alpha": mode}, mask=mask)
                im = np.asarray(Image.open(saved[0]))
                self.assertEqual(im.shape[-1], 4)
                self.assertEqual((im[10, 10, 3], im[30, 40, 3]), (inside, outside))
        saved, _ = fw.write_output(np.concatenate([frames, mask[..., None]], -1), "stills/none", "png", 24,
                                   options={"alpha": fw.ALPHA_NONE})
        self.assertEqual(np.asarray(Image.open(saved[0])).shape[-1], 3)
        # jpg has no alpha: the mask changes nothing.
        saved, _ = fw.write_output(frames, "stills/j", "jpg", 24, options={"alpha": fw.ALPHA_MASK}, mask=mask)
        self.assertEqual(np.asarray(Image.open(saved[0])).shape[-1], 3)

    def test_a_batch_is_one_layered_file_bottom_first(self):
        fw, P = self.fw, self.P
        n, h, w = 3, 24, 32
        frames = np.zeros((n, h, w, 3), np.float32)
        frames[0] = 0.5
        frames[1, :, :, 0] = 1
        frames[2, :, :, 2] = 1
        mask = np.zeros((n, h, w), np.float32)
        mask[0] = 1
        mask[1, :, :10] = 1
        mask[2, :, 20:] = 1
        for ext in ("psd", "ora"):
            with self.subTest(ext=ext):
                saved, shown = fw.write_output(frames, f"layers/split_{ext}", ext, 24, mask=mask)
                self.assertEqual(len(saved), 1)
                doc = P.read_psd(saved[0]) if ext == "psd" else P.read_ora(saved[0])
                layers = [L for L in doc.layers if L.get("kind") == "pixel"]
                self.assertEqual([L["name"] for L in layers], ["Background", "Layer 1", "Layer 2"])
                red = doc.px[layers[1]["id"]]
                self.assertEqual((int(red[5, 5, 0]), int(red[5, 5, 3]), int(red[5, 15, 3])), (255, 255, 0))
                self.assertEqual(shown[0]["paint"], saved[0])
                self.assertTrue(os.path.isfile(shown[0]["path"]))


if __name__ == "__main__":
    unittest.main()

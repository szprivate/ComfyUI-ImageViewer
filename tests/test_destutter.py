"""Destutter (src/destutter.py, src/destutter_film.py, the node's adapter in src/nodes.py).

Synthetic films with known motion: a panning texture and a moving block, rendered at exact moments, so a
stalled frame and its rebuilt twin can be checked against the frame that should have been there. The
numpy flow is checked by hiding cv2; the film route needs PyAV, the node adapter torch."""
import importlib
import os
import shutil
import sys
import tempfile
import types
import unittest

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PKG = "imageviewer_destutter_under_test"

if PKG not in sys.modules:
    _pkg = types.ModuleType(PKG)
    _pkg.__path__ = [os.path.join(ROOT, "src")]
    sys.modules[PKG] = _pkg
D = importlib.import_module(PKG + ".destutter")

try:
    import av  # noqa: F401
except Exception:  # pragma: no cover
    av = None
try:
    import torch
except Exception:  # pragma: no cover
    torch = None

H, W = 120, 200
_rng = np.random.default_rng(3)
_TEX = _rng.random((H, W * 4)).astype(np.float32)
for _ in range(3):
    _TEX = D._box(_TEX, 2)
_TEX = (_TEX - _TEX.min()) / (_TEX.max() - _TEX.min())


def render(t, pan=3.0, block=4.0):
    gx, gy = np.meshgrid(np.arange(W, dtype=np.float32), np.arange(H, dtype=np.float32))
    bg = D._sample(_TEX, gx + pan * t, gy)
    img = np.stack([bg, bg * 0.8, 1 - bg], 2)
    x0 = 10 + block * t
    img[(gx >= x0) & (gx < x0 + 24) & (gy >= 40) & (gy < 70)] = [1, 0.2, 0.1]
    return img.astype(np.float32)


def film(times, **kw):
    return [render(t, **kw) for t in times]


def stuttered(n=40):
    times = list(range(n))
    times[8] = 7            # a repeated frame
    times[18] = 17          # two repeated frames
    times[19] = 17
    times[28] = 27.15       # barely moves, then the next one jumps
    return times


class Finding(unittest.TestCase):
    def test_repeats_and_stalls_are_found_and_grouped_into_runs(self):
        frames = film(stuttered())
        diff, fl = D.motion_profile(lambda i: frames[i], len(frames))
        found = D.find_stutter(diff, fl)
        self.assertEqual(found["flagged"], [8, 18, 19, 28])
        runs = [(r["start"], r["end"], r["before"], r["after"]) for r in found["runs"]]
        self.assertEqual(runs, [(8, 8, 7, 9), (18, 19, 17, 20), (28, 28, 27, 29)])
        self.assertTrue(all(r["rebuild"] for r in found["runs"]))

    def test_smooth_films_flag_nothing_speeding_up_slowing_or_standing_still(self):
        for times in ([0.05 * k * k for k in range(40)],               # speeding up
                      [10 * np.sin(k / 12.0) for k in range(40)],      # easing in and out
                      [0.0] * 30):                                       # a still shot
            frames = film(times)
            diff, fl = D.motion_profile(lambda i: frames[i], len(frames))
            self.assertEqual(D.find_stutter(diff, fl)["flagged"], [], times[:5])

    def test_every_other_frame_repeated_is_still_found(self):
        times = [k // 2 * 2 for k in range(30)]   # 12 fps shown at 24
        frames = film(times)
        diff, fl = D.motion_profile(lambda i: frames[i], len(frames))
        self.assertEqual(D.find_stutter(diff, fl)["flagged"], list(range(1, 30, 2)))

    def test_a_cut_is_not_bridged_and_long_or_final_runs_are_only_reported(self):
        a = film([0, 1, 2, 3, 4, 4])
        b = film([-40, -39, -38, -37], pan=-5.0)
        frames = a + b + film([150, 151, 152, 152, 152])   # a stall into a cut, and one at the very end
        res = [None] * len(frames)
        diff, fl = D.motion_profile(lambda i: frames[i], len(frames), residual=res)
        found = D.find_stutter(diff, fl, residual=res)
        self.assertIn(6, found["cuts"])
        runs = {r["start"]: r for r in found["runs"]}
        self.assertFalse(runs[5]["rebuild"])
        self.assertIn("cut", runs[5]["why"])
        self.assertFalse(runs[max(runs)]["rebuild"])
        self.assertIn("last", runs[max(runs)]["why"])
        times = list(range(30))
        for k in range(10, 14):
            times[k] = 9
        frames = film(times)
        diff, fl = D.motion_profile(lambda i: frames[i], len(frames))
        r = D.find_stutter(diff, fl, max_run=3)["runs"][0]
        self.assertEqual((r["start"], r["end"], r["rebuild"]), (10, 13, False))

    def test_a_hold_the_motion_does_not_catch_up_after_is_left_alone(self):
        times = [k if k < 10 else (9 if k < 14 else k - 4) for k in range(30)]   # stops 4 frames, goes on
        frames = film(times)
        diff, fl = D.motion_profile(lambda i: frames[i], len(frames))
        r = D.find_stutter(diff, fl)["runs"][0]
        self.assertEqual((r["start"], r["end"], r["rebuild"]), (10, 13, False))
        self.assertIn("hold", r["why"])

    def test_sensitivity_decides_how_small_a_stall_counts(self):
        times = list(range(30))
        times[15] = 14.5           # half the motion
        frames = film(times)
        diff, fl = D.motion_profile(lambda i: frames[i], len(frames))
        self.assertNotIn(15, D.find_stutter(diff, fl, sensitivity=0.0)["flagged"])
        self.assertIn(15, D.find_stutter(diff, fl, sensitivity=1.0)["flagged"])


class Timing(unittest.TestCase):
    def test_even_without_speeds_and_eased_with_them(self):
        self.assertEqual([round(t, 3) for t in D.run_times(4)], [0.25, 0.5, 0.75])
        self.assertEqual([round(t, 3) for t in D.run_times(4, 1.0, 1.0, 1.0)], [0.25, 0.5, 0.75])
        slow_in = D.run_times(4, 0.5, 1.5, 1.0)
        self.assertLess(slow_in[0], 0.25)           # leaves slowly, arrives fast
        self.assertEqual(slow_in, sorted(slow_in))
        wild = D.run_times(3, 50.0, 0.0001, 1.0)     # a bad measure cannot fold time back
        self.assertEqual(wild, sorted(wild))
        self.assertTrue(all(0 <= t <= 1 for t in wild))


class Rebuilding(unittest.TestCase):
    def _check(self, share=0.3):
        times = stuttered()
        frames = film(times)
        truth = film(range(len(times)))
        swaps, rep = D.destutter(lambda i: frames[i], len(frames))
        self.assertEqual(sorted(swaps), [8, 18, 19, 28])
        self.assertEqual(rep["method"], "flow")
        for i, f in swaps.items():
            self.assertEqual(f.shape, frames[i].shape)
            before = np.abs(frames[i] - truth[i]).mean()
            after = np.abs(f - truth[i]).mean()
            self.assertLess(after, before * share, (i, before, after))
        self.assertIn("rebuilt between 17 and 20", D.report_text(rep))
        return rep

    def test_flow_rebuild_puts_the_missing_moments_back(self):
        if not D.has_cv2():
            self.skipTest("cv2 is not installed")
        self._check()

    def test_the_numpy_flow_does_it_without_opencv(self):
        real = D._cv2
        D._cv2 = lambda: None
        try:
            self._check(share=0.4)
        finally:
            D._cv2 = real

    def test_find_only_and_blend(self):
        frames = film(stuttered())
        swaps, rep = D.destutter(lambda i: frames[i], len(frames), rebuild=False)
        self.assertEqual(swaps, {})
        self.assertEqual(rep["flagged"], [8, 18, 19, 28])
        swaps, rep = D.destutter(lambda i: frames[i], len(frames), method="blend")
        self.assertEqual(rep["methods_used"], ["blend"])
        t = rep["runs"][0]["times"][0]
        self.assertAlmostEqual(t, 0.5, delta=0.05)
        self.assertTrue(np.allclose(swaps[8], (1 - t) * frames[7] + t * frames[9], atol=2e-3))

    def test_a_missing_model_falls_back_to_flow(self):
        self.assertEqual(D.pick_method("rife"), "flow")
        self.assertEqual(D.pick_method("auto"), "flow")
        self.assertEqual(D.pick_method("nonsense"), "flow")


@unittest.skipIf(av is None, "PyAV is not installed")
class FilmFiles(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        fp = types.ModuleType("folder_paths")
        fp.get_output_directory = lambda: self.tmp
        fp.get_temp_directory = lambda: self.tmp
        saved = sys.modules.get("folder_paths")
        sys.modules["folder_paths"] = fp
        try:
            self.F = importlib.import_module(PKG + ".destutter_film")
            fw = importlib.import_module(PKG + ".file_writer")
        finally:
            if saved is None:
                sys.modules.pop("folder_paths", None)
            else:
                sys.modules["folder_paths"] = saved
        self.fw = fw

    def _write(self, frames, path, sound=True):
        sr = 48000
        n = len(frames)
        wave = (0.2 * np.sin(np.arange(int(sr * n / 24.0)) * 2 * np.pi * 440 / sr)).astype(np.float32)
        audio = {"waveform": np.stack([wave, wave])[None], "sample_rate": sr} if sound else None
        plan = self.fw.video_plan("mp4", size=(W, H))
        self.fw._write_video_av(np.stack(frames), path, 24.0, "mp4", plan, audio=audio)

    def test_a_film_keeps_its_frame_count_rate_and_sound(self):
        src = os.path.join(self.tmp, "clip.mp4")
        self._write(film(stuttered()), src)
        res = self.F.run(src, self.tmp)
        self.assertEqual(res["report"]["flagged"], [8, 18, 19, 28])
        out = res["path"]
        self.assertTrue(out.endswith(os.path.join("destutter", "clip_destutter_001.mp4")))
        frames, fps, audio = self.F.read_film(out)
        self.assertEqual(len(frames), 40)
        self.assertAlmostEqual(fps, 24.0, places=2)
        self.assertIsNotNone(audio)
        self.assertGreater(audio["waveform"].shape[1], 48000 * 1.5)
        diff, fl = D.motion_profile(lambda i: frames[i] / 255.0, len(frames))
        self.assertEqual(D.find_stutter(diff, fl)["flagged"], [])
        again = self.F.run(src, self.tmp, mode="find")
        self.assertNotIn("path", again)
        self.assertTrue(self.F.run(src, self.tmp)["path"].endswith("clip_destutter_002.mp4"))


@unittest.skipIf(torch is None, "torch is not installed")
class NodeAdapter(unittest.TestCase):
    def test_an_image_batch_comes_back_mended_and_the_flagged_frames_apart(self):
        stubs = {}
        fp = types.ModuleType("folder_paths")
        fp.get_temp_directory = lambda: tempfile.gettempdir()
        fp.get_output_directory = lambda: tempfile.gettempdir()
        srv = types.ModuleType("server")
        srv.PromptServer = types.SimpleNamespace(instance=types.SimpleNamespace(send_sync=lambda *a, **k: None))
        for name, mod in (("folder_paths", fp), ("server", srv)):
            stubs[name] = sys.modules.get(name)
            sys.modules[name] = mod
        try:
            N = importlib.import_module(PKG + ".nodes")
        finally:
            for name, mod in stubs.items():
                if mod is None:
                    sys.modules.pop(name, None)
                else:
                    sys.modules[name] = mod
        batch = torch.from_numpy(np.stack(film(stuttered())))
        out, text, bad = N.ImageViewerDestutter().run(batch)["result"]
        self.assertEqual(tuple(out.shape), tuple(batch.shape))
        self.assertEqual(bad.shape[0], 4)
        self.assertIn("4 of 40 frames", text)
        self.assertTrue(torch.equal(out[7], batch[7]))
        self.assertFalse(torch.equal(out[8], batch[8]))
        found, text, _ = N.ImageViewerDestutter().run(batch, mode="find only")["result"]
        self.assertTrue(torch.equal(found, batch))
        self.assertIn("ImageViewerDestutter", N.NODE_CLASS_MAPPINGS)
        spec = N.ImageViewerSend.INPUT_TYPES()["optional"]
        keys = list(spec)
        i = keys.index("destutter")
        self.assertEqual(keys[i:i + 2], ["destutter", "destutter_sensitivity"])
        # Saving into the workflow's shot came after (2026-12-11): widget values go by position.
        self.assertEqual(keys[-4:], ["save_in_context", "path_key", "version", "suffix"])


if __name__ == "__main__":
    unittest.main()

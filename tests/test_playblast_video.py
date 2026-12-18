"""Viewer video paths in a ComfyUI install with PyAV and no optional video backends."""
import importlib
from pathlib import Path
import sys
import tempfile
import types
import unittest
from contextlib import contextmanager

from PIL import Image
try:
    import av
    import torch
except ImportError:
    av = None


@contextmanager
def modules(**replacements):
    # Restore only the stubs. Native extensions loaded during the test must stay loaded.
    missing = object()
    previous = {k: sys.modules.get(k, missing) for k in replacements}
    sys.modules.update(replacements)
    try:
        yield
    finally:
        for key, value in previous.items():
            if value is missing:
                sys.modules.pop(key, None)
            else:
                sys.modules[key] = value


@unittest.skipIf(av is None, "needs ComfyUI's PyAV and torch")
class PlayblastVideo(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        package = types.ModuleType("playblast_test_viewer")
        package.__path__ = [str(Path(__file__).resolve().parents[1] / "src")]
        folders = types.SimpleNamespace(get_output_directory=lambda: tmp.name)
        sys.modules[package.__name__] = package
        self.addCleanup(sys.modules.pop, package.__name__)
        with modules(folder_paths=folders):
            self.previz = importlib.import_module(package.__name__ + ".previz")
            self.media = importlib.import_module(package.__name__ + ".media_resolve")

    def frame(self, i, size=(65, 33)):
        self.previz.renders_dir("test", create=True)
        path = self.previz.frame_path("test", i)
        Image.new("RGB", size, "red" if i else "blue").save(path)
        return Path(path)

    def test_round_trip(self):
        with modules(imageio=None, imageio_ffmpeg=None, cv2=None):
            for fmt, codec in [("mp4", "h264"), ("mov", "prores"), ("webm", "vp9")]:
                with self.subTest(fmt=fmt):
                    first, last = self.frame(0), self.frame(1)
                    path = self.previz.encode_render("test", 24, fmt, codec=codec)
                    self.assertFalse(first.exists() or last.exists())
                    self.assertEqual(self.media.probe_video(path), (24, 2))
                    self.assertGreater(self.media._decode_video_frame(path, 1)[0, 0, 0], 200)
                    self.assertGreater(self.media.file_writer._first_frame_u8(path)[0, 0, 2], 200)
                    self.assertEqual(tuple(self.previz.load_render_video("test").shape), (2, 34, 66, 3))

    def test_failed_encode_keeps_frames_and_previous_video(self):
        first, last = self.frame(0), self.frame(1, (80, 40))
        target = Path(self.previz.video_path("test"))
        target.write_bytes(b"previous")
        with self.assertRaisesRegex(ValueError, "Frames kept"):
            self.previz.encode_render("test")
        self.assertTrue(first.exists() and last.exists())
        self.assertEqual(target.read_bytes(), b"previous")
        self.assertFalse(list(target.parent.glob("*.part.*")))

    def test_partial_imageio_install(self):
        with modules(imageio=types.ModuleType("imageio"), imageio_ffmpeg=None):
            self.assertFalse(self.media.file_writer._have_imageio())

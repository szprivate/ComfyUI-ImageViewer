"""Every node of the pack answers INPUT_TYPES (ComfyUI's /object_info calls it at start).

A missing name in a node's input spec only shows when ComfyUI asks for it, so ask here:
the Send node once failed on the Mac with "file_writer has no attribute CODEC_MENU"
(Sebastian 2026-12-10)."""
import importlib
import os
import sys
import tempfile
import types
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _stub(name, **attrs):
    m = types.ModuleType(name)
    for k, v in attrs.items():
        setattr(m, k, v)
    return m


class InputTypes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.mkdtemp()
        cls._saved = {k: sys.modules.get(k) for k in ("folder_paths", "server", "torch")}
        sys.modules["folder_paths"] = _stub(
            "folder_paths", get_output_directory=lambda: tmp, get_temp_directory=lambda: tmp,
            get_input_directory=lambda: tmp, get_user_directory=lambda: tmp,
            get_folder_paths=lambda *_: [tmp], get_filename_list=lambda *_: [],
            folder_names_and_paths={}, models_dir=tmp)
        inst = types.SimpleNamespace(send_sync=lambda *a, **k: None,
                                     routes=types.SimpleNamespace(), app=None)
        sys.modules["server"] = _stub("server", PromptServer=types.SimpleNamespace(instance=inst))
        try:
            import torch  # noqa: F401
        except Exception:
            sys.modules["torch"] = _stub("torch", Tensor=type("Tensor", (), {}))
        name = "imageviewer_input_types_under_test"
        pkg = types.ModuleType(name)
        pkg.__path__ = [os.path.join(ROOT, "src")]
        sys.modules[name] = pkg
        cls.nodes = importlib.import_module(name + ".nodes")
        cls.fw = cls.nodes.file_writer

    @classmethod
    def tearDownClass(cls):
        for k, v in cls._saved.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v

    def test_the_writer_imported(self):
        self.assertIsNotNone(self.fw, "file_writer did not import, so the node would lose its options")

    def test_every_node_answers_input_types(self):
        for node_id, cls in self.nodes.NODE_CLASS_MAPPINGS.items():
            with self.subTest(node=node_id):
                spec = cls.INPUT_TYPES()
                self.assertIn("required", spec)

    def test_both_send_node_ids_offer_the_codecs(self):
        for node_id in ("ImageViewerSend", "bEpicSendToViewer"):
            with self.subTest(node=node_id):
                spec = self.nodes.NODE_CLASS_MAPPINGS[node_id].INPUT_TYPES()
                inputs = {**spec.get("required", {}), **spec.get("optional", {})}
                self.assertIn("codec", inputs)
                self.assertEqual(inputs["codec"][0], self.fw.NODE_CODEC_MENU)
                self.assertIn("alpha", inputs)


if __name__ == "__main__":
    unittest.main()

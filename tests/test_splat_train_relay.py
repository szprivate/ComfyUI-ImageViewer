"""atlas_render's splat-training relay: what the viewer may send the agentY host. Run:
python -m unittest tests.test_splat_train_relay"""
import importlib.util
import json
import os
import tempfile
import unittest

_spec = importlib.util.spec_from_file_location(
    "atlas_render", os.path.join(os.path.dirname(__file__), "..", "src", "atlas_render.py"))
ar = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ar)


class SplatTrainRelayTests(unittest.TestCase):
    def test_a_dataset_name_never_a_path(self):
        with tempfile.TemporaryDirectory() as out:
            ds = os.path.join(out, "agent", "lora_datasets", "hall")
            os.makedirs(ds)
            open(os.path.join(ds, "manifest.json"), "w").write(json.dumps({"items": []}))
            body = ar.clean_splat_train_request({"dataset": "hall", "name": "my hall!", "quality": "quick",
                                                 "max_splats": 99, "sh_degree": "7", "steps": "x"}, out)
            self.assertEqual(body, {"dataset": "hall", "name": "my_hall", "quality": "quick", "max_splats": 100000,
                                    "sh_degree": 3})
            with self.assertRaises(ar.RelayError) as cm:
                ar.clean_splat_train_request({"dataset": "../../etc"}, out)
            self.assertEqual(cm.exception.status, 404)
            with self.assertRaises(ar.RelayError):
                ar.clean_splat_train_request({"dataset": ""}, out)
            self.assertEqual(ar.clean_splat_train_request({"dataset": "hall", "quality": "best"}, out),
                             {"dataset": "hall", "name": "hall"})
            self.assertEqual(ar.clean_splat_train_request({"dataset": "hall", "where": "farm"}, out)["where"], "farm")
            self.assertNotIn("where", ar.clean_splat_train_request({"dataset": "hall", "where": "mars"}, out))

    def test_stop_and_poll_ids(self):
        self.assertEqual(ar.clean_splat_train_request({"action": "stop", "id": "ab/c1"}), {"action": "stop", "id": "abc1"})
        with self.assertRaises(ar.RelayError):
            ar.clean_splat_train_request({"action": "stop"})
        with self.assertRaises(ar.RelayError):
            ar.splat_train_state("http://x", "../")

    def test_an_old_host_is_named(self):
        def old(*a, **k):
            raise ar.RelayError("the agentY host is too old for Render with Atlas (update agentY and restart it)", 503)
        real = ar.call_host
        ar.call_host = old
        try:
            with self.assertRaises(ar.RelayError) as cm:
                ar.start_splat_train("http://x", {"dataset": "hall"})
            self.assertIn("too old to train splats", str(cm.exception))
        finally:
            ar.call_host = real


if __name__ == "__main__":
    unittest.main()

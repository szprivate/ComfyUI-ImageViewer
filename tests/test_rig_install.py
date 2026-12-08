"""scripts/rig/install_rig_tools.py: which flash_attn wheel and torch it picks. No network: the pages are stand-ins."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts", "rig"))
import install_rig_tools as I  # noqa: E402

BASE = "https://github.com/mjun0812/flash-attention-prebuild-wheels/releases/download"
PAGE = "\n".join(f"| 3.11 | {t} | x | [Download1(v0.1)]({BASE}/v0.1/flash_attn-{f}+{c}torch{t}-{p}-{p}-{plat}.whl) |"
                 for f, c, t, p, plat in [
                     ("2.8.3", "cu128", "2.9", "cp311", "win_amd64"),
                     ("2.8.3", "cu128", "2.8", "cp311", "win_amd64"),
                     ("2.8.2", "cu128", "2.8", "cp311", "win_amd64"),
                     ("2.8.3", "cu126", "2.8", "cp311", "win_amd64"),
                     ("2.8.3", "cu124", "2.6", "cp311", "win_amd64"),
                     ("2.8.3", "cu128", "2.8", "cp312", "win_amd64"),
                     ("2.8.3", "cu128", "2.8", "cp311", "linux_x86_64"),
                 ]) + f"\n| 3.9+ | 2.9 | x | [D]({BASE}/v0.9/flash_attn_3-3.0.0+cu128torch2.9gitx-cp39-abi3-win_amd64.whl) |"


class PickTests(unittest.TestCase):
    def test_parses_only_flash_attn_2_for_the_platform(self):
        w = I.flash_wheels(PAGE, "win_amd64")
        self.assertEqual(len(w), 6)
        self.assertEqual(w[0], {"url": f"{BASE}/v0.1/flash_attn-2.8.3+cu128torch2.9-cp311-cp311-win_amd64.whl",
                                "flash": "2.8.3", "cuda": "cu128", "torch": "2.9", "py": "cp311"})
        self.assertEqual(len(I.flash_wheels(PAGE, "linux_x86_64")), 1)

    def test_newest_torch_the_other_indexes_also_have(self):
        w = I.flash_wheels(PAGE, "win_amd64")
        pyg = {("2.8", "cu128"), ("2.6", "cu124")}            # data.pyg.org has no torch 2.9 build
        got = I.pick_flash(w, "cp311", "cu128", "win_amd64", lambda *a: True, lambda t, c, *a: (t, c) in pyg)
        self.assertEqual((got["torch"], got["cuda"], got["flash"]), ("2.8", "cu128", "2.8.3"))

    def test_falls_back_to_the_nearest_cuda(self):
        w = I.flash_wheels(PAGE, "win_amd64")
        got = I.pick_flash(w, "cp311", "cu126", "win_amd64", lambda t, c, *a: c != "cu126", lambda *a: True)
        self.assertEqual(got["cuda"], "cu124")                 # older before newer at the same distance
        self.assertIsNone(I.pick_flash(w, "cp313", "cu128", "win_amd64", lambda *a: True, lambda *a: True))

    def test_spconv_build_for_the_cuda(self):
        self.assertEqual([I.spconv_package(c) for c in ("cu118", "cu121", "cu124", "cu126", "cu128")],
                         ["spconv-cu118", "spconv-cu121", "spconv-cu124", "spconv-cu126", "spconv-cu126"])

    def test_index_page_patterns(self):
        torch_page = '<a href="/whl/cu128/torch-2.8.0%2Bcu128-cp311-cp311-win_amd64.whl#sha256=0">torch-2.8.0+cu128-cp311-cp311-win_amd64.whl</a>'
        pyg_page = ('<a href="https://data.pyg.org/whl/torch-2.8.0%2Bcu128/torch_scatter-2.1.2%2Bpt28cu128-cp311-cp311-win_amd64.whl">'
                    'torch_scatter-2.1.2+pt28cu128-cp311-cp311-win_amd64.whl</a>'
                    '<a href="x">torch_cluster-1.6.3+pt28cu128-cp311-cp311-win_amd64.whl</a>')
        old = I.fetch
        try:
            I.fetch = lambda url, timeout=60: torch_page if "pytorch" in url else pyg_page
            self.assertTrue(I.torch_available("2.8", "cu128", "cp311", "win_amd64"))
            self.assertFalse(I.torch_available("2.9", "cu128", "cp311", "win_amd64"))
            self.assertTrue(I.pyg_available("2.8", "cu128", "cp311", "win_amd64"))
            self.assertFalse(I.pyg_available("2.8", "cu128", "cp312", "win_amd64"))
        finally:
            I.fetch = old



class SkinTokensInstallTests(unittest.TestCase):
    def test_wheels_for_torch_2_7_and_up_only(self):
        page = PAGE.replace("cu124torch2.6", "cu124torch2.6")
        recent = [w for w in I.flash_wheels(page, "win_amd64") if I.recent_torch(w)]
        self.assertTrue(recent)
        self.assertTrue(all(I._ver(w["torch"])[:2] >= (2, 7) for w in recent))
        self.assertNotIn("2.6", [w["torch"] for w in recent])
        # torch_scatter / torch_cluster do not matter for SkinTokens: only torch has to be there.
        w = I.pick_flash(recent, "cp311", "cu128", "win_amd64", lambda *a: True, lambda *a: True)
        self.assertEqual((w["torch"], w["cuda"]), ("2.9", "cu128"))

    def test_requirements_without_the_demo_and_server(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            with open(os.path.join(tmp, "requirements.txt"), "w") as fh:
                fh.write("transformers>=4.57.0\ngradio\nbpy>=4.2\nbottle\ntornado\nflash-attn\nopen3d\n")
            self.assertEqual(I.skintokens_requirements(tmp), ["transformers>=4.57.0", "bpy>=4.2", "open3d", "scipy", "requests", "diffusers<0.36"])
            with open(os.path.join(tmp, "requirements.txt"), "w") as fh:
                fh.write("scipy>=1.11\nrequests\n")
            self.assertEqual(I.skintokens_requirements(tmp), ["scipy>=1.11", "requests", "diffusers<0.36"])

    def test_a_full_run_installs_it_only_with_a_14_gb_gpu(self):
        from unittest import mock
        self.assertFalse(I.skintokens_in_full_run("cpu", "win")[0])
        self.assertFalse(I.skintokens_in_full_run("cu128", "mac")[0])
        with mock.patch.object(I, "gpu_memory_gb", lambda: 12.0):
            ok, why = I.skintokens_in_full_run("cu126", "win")
            self.assertFalse(ok)
            self.assertIn("12 GB", why)
        with mock.patch.object(I, "gpu_memory_gb", lambda: 23.99):
            self.assertEqual(I.skintokens_in_full_run("cu128", "linux"), (True, ""))
        with mock.patch.object(I, "gpu_memory_gb", lambda: None):
            self.assertFalse(I.skintokens_in_full_run("cu128", "linux")[0])

    def test_only_skintokens_writes_its_entry(self):
        import json
        import tempfile
        from unittest import mock
        with tempfile.TemporaryDirectory() as tmp:
            cfg = os.path.join(tmp, "rig_tools.json")
            with open(cfg, "w") as fh:
                json.dump({"unirig": {"python": "u", "repo": "r"}}, fh)
            with mock.patch.dict(os.environ, {"IMAGE_VIEWER_RIG_TOOLS": cfg}), \
                 mock.patch.object(I, "install_skintokens", lambda *a: {"python": "s", "repo": "t"}), \
                 mock.patch.object(sys, "argv", ["x", "--root", tmp, "--cuda", "cpu", "--only", "skintokens"]):
                I.main()
            with open(cfg) as fh:
                self.assertEqual(json.load(fh), {"unirig": {"python": "u", "repo": "r"},
                                                 "skintokens": {"python": "s", "repo": "t"}})
    def test_a_mac_holds_open3d_below_0_20(self):
        # open3d 0.20's macOS wheel links Homebrew's libusb (2026-12-07); 0.19's links nothing of Homebrew's.
        self.assertEqual(I.mac_requirements(["bpy>=4.2", "open3d", "open3d>=0.17", "trimesh"]),
                         ["bpy>=4.2", I.MAC_OPEN3D, I.MAC_OPEN3D, "trimesh"])
        self.assertEqual(I.MAC_OPEN3D, "open3d<0.20")

    def test_on_a_mac_an_open3d_that_will_not_load_does_not_stop_the_install(self):
        import tempfile
        from unittest import mock
        calls, said = [], []
        with tempfile.TemporaryDirectory() as tmp:
            repo = os.path.join(tmp, "SkinTokens")
            os.makedirs(os.path.join(repo, ".git"))
            with open(os.path.join(repo, "requirements.txt"), "w") as fh:
                fh.write("bpy>=4.2\nopen3d\ntrimesh\n")
            with mock.patch.object(I, "run", lambda cmd, **k: calls.append([str(c) for c in cmd])), \
                 mock.patch.object(I, "find_python", lambda *a: "py311"), \
                 mock.patch.object(I, "make_venv", lambda *a: "venvpy"), \
                 mock.patch.object(I, "py_tag", lambda *a: "cp311"), \
                 mock.patch.object(I, "install_shims", lambda *a: None), \
                 mock.patch.object(I.subprocess, "call", lambda *a, **k: 1), \
                 mock.patch("builtins.print", lambda *a, **k: said.append(" ".join(map(str, a)))):
                out = I.install_skintokens(tmp, "python", "cpu", "", "mac")
        self.assertEqual(out["device"], "mps")
        pip = next(c for c in calls if "bpy>=4.2" in c)
        self.assertIn("open3d<0.20", pip)
        self.assertNotIn("open3d", pip)
        check = next(c for c in calls if c[1] == "-c" and "scipy" in c)
        self.assertNotIn("open3d", check)                    # the other modules are still checked
        self.assertIn("bpy", check)
        self.assertTrue(any("brew install libusb" in s for s in said))


if __name__ == "__main__":
    unittest.main()


try:
    import yaml
except ImportError:  # pragma: no cover
    yaml = None


@unittest.skipIf(yaml is None, "needs PyYAML")
class UnirigConfigTests(unittest.TestCase):
    """scripts/rig/unirig_run.py's copies of UniRig's task files for MPS / the CPU."""

    def setUp(self):
        import tempfile
        import unirig_run
        self.U = unirig_run
        self.repo = tempfile.mkdtemp()
        files = {
            "configs/task/skel.yaml": {"components": {"model": "ar", "transform": "tf"},
                                       "trainer": {"accelerator": "gpu", "precision": "bf16-mixed", "devices": 1}},
            "configs/model/ar.yaml": {"llm": {"pretrained_model_name_or_path": "facebook/opt-350m",
                                              "_attn_implementation": "flash_attention_2"}},
            "configs/transform/tf.yaml": {"predict": {"vertex_group": [{"voxel_skin": {"backend": "pyrender"}}]}},
        }
        for rel, cfg in files.items():
            os.makedirs(os.path.join(self.repo, os.path.dirname(rel)), exist_ok=True)
            with open(os.path.join(self.repo, rel), "w") as fh:
                yaml.safe_dump(cfg, fh)

    def load(self, rel):
        with open(os.path.join(self.repo, rel)) as fh:
            return yaml.safe_load(fh)

    def test_cuda_keeps_the_shipped_task(self):
        self.assertEqual(self.U.task_for(self.repo, "configs/task/skel.yaml", "cuda"), "configs/task/skel.yaml")

    def test_mps_copy_runs_full_precision_without_flash_attention(self):
        out = self.U.task_for(self.repo, "configs/task/skel.yaml", "mps")
        task = self.load(out)
        self.assertEqual(task["trainer"]["accelerator"], "mps")
        self.assertEqual(task["trainer"]["precision"], "32-true")
        model = self.load(f"configs/model/{task['components']['model']}.yaml")
        self.assertEqual(model["llm"]["_attn_implementation"], "sdpa")
        self.assertEqual(task["components"]["transform"], "tf")          # voxelizer as shipped
        self.assertEqual(self.load("configs/model/ar.yaml")["llm"]["_attn_implementation"], "flash_attention_2")

    def test_open3d_voxels(self):
        task = self.load(self.U.task_for(self.repo, "configs/task/skel.yaml", "cpu", "open3d"))
        tf = self.load(f"configs/transform/{task['components']['transform']}.yaml")
        self.assertEqual(tf["predict"]["vertex_group"][0]["voxel_skin"]["backend"], "open3d")
        task = self.load(self.U.task_for(self.repo, "configs/task/skel.yaml", "cuda", "open3d"))
        self.assertEqual(task["trainer"]["accelerator"], "gpu")
        self.assertNotEqual(task["components"]["transform"], "tf")


class UnirigMacTests(unittest.TestCase):
    """Sebastian's Mac 2026-12-08: the skin step failed on EGL (pyrender), then on pandas 3 beside numpy 1.26."""

    def setUp(self):
        import unirig_run
        self.U = unirig_run

    def test_pandas_wants_numpy_2_is_said_plainly(self):
        self.U.TAIL[:] = ["ImportError: Please upgrade numpy to >= 2.0.2 to use this pandas version.",
                          "ImportError: C extension: None not built. If you want to import pandas from the source"]
        why = self.U.why_failed()
        self.assertIn("pandas<3", why)
        self.assertNotIn("C extension", why)

    def test_a_plain_error_is_still_its_last_line(self):
        self.U.TAIL[:] = ["Traceback (most recent call last):", "ValueError: no mesh"]
        self.assertEqual(self.U.why_failed(), "ValueError: no mesh")

    def test_a_mac_skips_pyrender_for_the_skin_step(self):
        tries, old_step, old_task, old_plat = [], self.U.step, self.U.task_for, self.U.sys.platform
        try:
            self.U.step = lambda title, args, cwd, fatal=True: (tries.append(title), 1)[1]
            self.U.task_for = lambda repo, task, dev, vox=None: f"{dev}-{vox}"
            self.U.TAIL[:] = []
            self.U.sys.platform = "darwin"
            self.U.predict("skin", "/r", "t", "mps", [], voxels=True)
        finally:
            self.U.step, self.U.task_for, self.U.sys.platform = old_step, old_task, old_plat
        self.assertEqual(tries, ["skin", "skin (again: cpu, open3d voxels)"])

    def test_the_pins_hold_pandas_below_3(self):
        self.assertIn("pandas<3", I.PINS)

    def test_a_retry_is_not_said_as_the_runs_error(self):
        said, old_step, old_task = [], self.U.step, self.U.task_for
        try:
            self.U.step = lambda title, args, cwd, fatal=True: 1 if "again" not in title else 0
            self.U.task_for = lambda repo, task, dev, vox=None: "t"
            self.U.TAIL[:] = ["TypeError: Cannot convert a MPS Tensor to float64 dtype"]
            import io, contextlib
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.U.predict("skin", "/r", "t", "mps", [], voxels=False)
        finally:
            self.U.step, self.U.task_for = old_step, old_task
        self.assertNotIn("!!", out.getvalue())
        self.assertIn("trying again", out.getvalue())

    def test_float64_batches_go_to_mps_as_float32(self):
        """Sebastian's Mac 2026-12-08: the skin step's batch held float64, which MPS refuses."""
        import types
        torch = types.ModuleType("torch")
        torch.float64, torch.float32 = "f64", "f32"

        class Tensor:
            def __init__(self, dtype):
                self.dtype = dtype

            def float(self):
                return Tensor("f32")
        torch.Tensor = Tensor
        torch.device = lambda d: types.SimpleNamespace(type=str(d).split(":")[0])
        hooks = types.ModuleType("lightning.pytorch.core.hooks")
        got = []
        hooks.move_data_to_device = lambda batch, device: got.append(batch) or batch
        mods = {"torch": torch, "lightning": types.ModuleType("lightning"),
                "lightning.pytorch": types.ModuleType("lightning.pytorch"),
                "lightning.pytorch.core": types.ModuleType("lightning.pytorch.core"),
                "lightning.pytorch.core.hooks": hooks}
        mods["lightning.pytorch.core"].hooks = hooks
        saved = {k: sys.modules.get(k) for k in mods}
        sys.modules.update(mods)
        try:
            import unirig_launch
            unirig_launch.batches_fit_mps()
            batch = {"v": Tensor("f64"), "parts": [Tensor("f64"), Tensor("i64")], "name": "x"}
            hooks.move_data_to_device(batch, "mps")
            self.assertEqual(got[-1]["v"].dtype, "f32")
            self.assertEqual([t.dtype for t in got[-1]["parts"]], ["f32", "i64"])
            hooks.move_data_to_device({"v": Tensor("f64")}, "cpu")
            self.assertEqual(got[-1]["v"].dtype, "f64")
        finally:
            for k, v in saved.items():
                if v is None:
                    sys.modules.pop(k, None)
                else:
                    sys.modules[k] = v


class FindPythonTests(unittest.TestCase):
    def test_the_given_one_when_it_is_the_version(self):
        v = sys.version_info
        self.assertEqual(os.path.realpath(I.find_python((v[0], v[1]), sys.executable)), os.path.realpath(sys.executable))

    def test_none_when_there_is_no_such_python(self):
        old = I.shutil.which
        try:
            I.shutil.which = lambda name: None                    # and no uv to install one
            self.assertIsNone(I.find_python((2, 1), sys.executable))
        finally:
            I.shutil.which = old

    def test_a_venv_of_another_python_is_made_again(self):
        import tempfile
        folder = os.path.join(tempfile.mkdtemp(), "venv")
        calls = []
        old_run, old_ver = I.run, I.version_of
        try:
            os.makedirs(os.path.dirname(I.venv_python(folder)))
            open(I.venv_python(folder), "w").close()
            I.version_of = lambda cmd: (3, 13, "x") if cmd[0] == I.venv_python(folder) else (3, 11, "y")
            I.run = lambda cmd, cwd=None: calls.append(cmd)
            I.make_venv(folder, "/py311")
        finally:
            I.run, I.version_of = old_run, old_ver
        self.assertEqual(calls[0], ["/py311", "-m", "venv", folder])


class MainTests(unittest.TestCase):
    def test_triton_windows_follows_torch(self):
        self.assertEqual(I.triton_windows_spec("2.6.0"), "triton-windows<3.3")
        self.assertEqual(I.triton_windows_spec("2.8.1"), "triton-windows<3.5")
        self.assertEqual(I.triton_windows_spec("weird"), "triton-windows")

    def test_a_tool_that_installed_stays_set_up_when_the_next_one_fails(self):
        import json
        import subprocess
        import tempfile
        from unittest import mock
        with tempfile.TemporaryDirectory() as tmp:
            cfg = os.path.join(tmp, "rig_tools.json")

            def kimodo(*_a):
                raise subprocess.CalledProcessError(1, "pip")
            with mock.patch.dict(os.environ, {"IMAGE_VIEWER_RIG_TOOLS": cfg}), \
                 mock.patch.object(I, "install_unirig", lambda *a: {"python": "u", "repo": "r"}), \
                 mock.patch.object(I, "install_kimodo", kimodo), \
                 mock.patch.object(I, "install_posetrack", lambda *a: {"python": "p", "model": "m"}), \
                 mock.patch.object(sys, "argv", ["x", "--root", tmp, "--cuda", "cpu"]):
                with self.assertRaises(SystemExit) as stop:
                    I.main()
            self.assertIn("Kimodo", str(stop.exception.code))
            with open(cfg) as fh:
                # the tool after the failed one still went in
                self.assertEqual(json.load(fh), {"unirig": {"python": "u", "repo": "r"}, "posetrack": {"python": "p", "model": "m"}})

    def test_a_failed_unirig_does_not_keep_kimodo_out(self):
        import json
        import subprocess
        import tempfile
        from unittest import mock
        with tempfile.TemporaryDirectory() as tmp:
            cfg = os.path.join(tmp, "rig_tools.json")

            def unirig(*_a):
                raise subprocess.CalledProcessError(1, "pip")
            with mock.patch.dict(os.environ, {"IMAGE_VIEWER_RIG_TOOLS": cfg}), \
                 mock.patch.object(I, "install_unirig", unirig), \
                 mock.patch.object(I, "install_kimodo", lambda *a: {"python": "k"}), \
                 mock.patch.object(I, "install_kimodo_text", lambda root, k, llama: {**k, "text_encoder_base": "x/y"}), \
                 mock.patch.object(I, "install_posetrack", lambda *a: {"python": "p"}), \
                 mock.patch.object(sys, "argv", ["x", "--root", tmp, "--cuda", "cpu"]):
                with self.assertRaises(SystemExit):
                    I.main()
            with open(cfg) as fh:
                got = json.load(fh)
            self.assertEqual(sorted(got), ["kimodo", "posetrack"])


import json  # noqa: E402
import tempfile  # noqa: E402
import types  # noqa: E402
from unittest import mock  # noqa: E402

import kimodo_text_encoder as K  # noqa: E402


def fake_hub(access, got):
    """A huggingface_hub stand-in: snapshot_download writes what the McGill adapters / the base would hold."""
    hub = types.ModuleType("huggingface_hub")

    def hf_hub_download(repo, name):
        if not access:
            raise PermissionError("Your request to access model meta-llama/... is awaiting a review")
        return "/cache/config.json"

    def snapshot_download(repo, local_dir, allow_patterns=None):
        got.append(repo)
        os.makedirs(local_dir, exist_ok=True)
        if repo.endswith("-mntp"):
            with open(os.path.join(local_dir, "adapter_config.json"), "w") as fh:
                json.dump({"base_model_name_or_path": K.META, "r": 16}, fh)
            with open(os.path.join(local_dir, "config.json"), "w") as fh:
                json.dump({"_name_or_path": K.META}, fh)
        return local_dir
    hub.hf_hub_download = hf_hub_download
    hub.snapshot_download = snapshot_download
    return hub


class TextEncoderTests(unittest.TestCase):
    def run_main(self, access, base="auto"):
        got = []
        with tempfile.TemporaryDirectory() as tmp, \
             mock.patch.dict(sys.modules, {"huggingface_hub": fake_hub(access, got)}):
            K.main(["--dir", tmp, "--base", base])
            mntp = os.path.join(tmp, "McGill-NLP", "LLM2Vec-Meta-Llama-3-8B-Instruct-mntp")
            with open(os.path.join(mntp, "adapter_config.json")) as fh:
                adapter = json.load(fh)
            with open(os.path.join(mntp, "config.json")) as fh:
                name = json.load(fh)["_name_or_path"]
            return got, adapter, name, tmp

    def test_without_metas_yes_the_ungated_copy_is_the_base(self):
        got, adapter, name, tmp = self.run_main(access=False)
        self.assertEqual(got[-1], K.MIRROR)
        self.assertEqual(adapter["base_model_name_or_path"],
                         os.path.join(tmp, "base", "NousResearch", "Meta-Llama-3-8B-Instruct").replace("\\", "/"))
        self.assertEqual(adapter["r"], 16)                  # the rest of the adapter's config is kept
        self.assertEqual(name, K.META)                      # so LLM2Vec still uses Llama 3's chat format

    def test_with_access_metas_own_repo_is_the_base(self):
        got, adapter, _name, _tmp = self.run_main(access=True)
        self.assertEqual(got, [*K.ADAPTERS, K.META])
        self.assertTrue(adapter["base_model_name_or_path"].endswith("base/meta-llama/Meta-Llama-3-8B-Instruct"))

    def test_mirror_and_meta_can_be_asked_for(self):
        self.assertEqual(self.run_main(access=True, base="mirror")[0][-1], K.MIRROR)
        self.assertEqual(self.run_main(access=False, base="meta")[0][-1], K.META)


class KimodoTextInstallTests(unittest.TestCase):
    def test_only_kimodo_text_adds_the_folder_to_kimodos_env(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = os.path.join(tmp, "rig_tools.json")
            with open(cfg, "w") as fh:
                json.dump({"kimodo": {"python": "k", "env": {"KIMODO_DEVICE": "cpu"}}}, fh)
            seen = {}

            def text(root, kimodo, llama):
                seen.update(root=root, llama=llama)
                return {**kimodo, "env": {**kimodo["env"], "TEXT_ENCODERS_DIR": "/te"}, "text_encoder_base": K.MIRROR}
            with mock.patch.dict(os.environ, {"IMAGE_VIEWER_RIG_TOOLS": cfg}), \
                 mock.patch.object(I, "install_kimodo_text", text), \
                 mock.patch.object(I, "install_kimodo", lambda *a: self.fail("Kimodo itself is not reinstalled")), \
                 mock.patch.object(sys, "argv", ["x", "--root", tmp, "--cuda", "cpu", "--only", "kimodo-text",
                                                 "--llama", "mirror"]):
                I.main()
            with open(cfg) as fh:
                k = json.load(fh)["kimodo"]
            self.assertEqual(seen["llama"], "mirror")
            self.assertEqual(k["env"], {"KIMODO_DEVICE": "cpu", "TEXT_ENCODERS_DIR": "/te"})
            self.assertEqual(k["text_encoder_base"], K.MIRROR)

    def test_install_kimodo_text_reads_the_helpers_answer(self):
        class P:
            returncode = 0
            stdout = iter(["== hello\n", '@@{"dir": "/r/te", "base": "%s", "base_dir": "/b"}\n' % K.MIRROR])

            def wait(self):
                return 0
        with mock.patch.object(I.subprocess, "Popen", lambda *a, **k: P()):
            out = I.install_kimodo_text("/r", {"python": "k", "model": "m"}, "auto")
        self.assertEqual(out, {"python": "k", "model": "m", "env": {"TEXT_ENCODERS_DIR": "/r/te"},
                               "text_encoder_base": K.MIRROR})

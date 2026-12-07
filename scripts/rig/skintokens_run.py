"""Rig one model with SkinTokens (TokenRig): skeleton and skin weights in one go, onto the model as a .glb.

Run by the viewer (src/rig_routes.py) with SkinTokens' own Python, in SkinTokens' folder:

    python skintokens_run.py --repo <SkinTokens> --input <model> --output <out.glb> --work <tmp>
                             [--seed 12345] [--use-skeleton] [--postprocess]

SkinTokens (github.com/VAST-AI-Research/SkinTokens, MIT code and weights) is the successor of UniRig from
the same team: one autoregressive model writes the skeleton and the skin weights as one sequence. It is not
part of the viewer and is not imported by it, only run, as UniRig is.

What this does instead of SkinTokens' own demo.py, and why:
  * No server. demo.py starts a helper (bpy_server.py) that listens on port 59876 on EVERY network
    interface and unpickles whatever is posted to it - anyone on the network could run code on this
    machine while it is up. Here Blender's bpy reads and writes the files in this process, on its main
    thread (the loader SkinTokens itself uses when bpy is not shared between threads), so nothing listens.
  * Weights-only checkpoint loading. SkinTokens loads its checkpoint with torch.load(weights_only=False),
    which runs whatever code a checkpoint carries. Here every torch.load is weights-only; the classes the
    checkpoint's saved settings name (PyTorch Lightning's AttributeDict, OmegaConf's containers ...) are
    read as plain dicts by an inert class of this file - nothing of theirs runs - and turned back into
    the plain settings SkinTokens reads from them.
  * The model's own textures and size: always SkinTokens' "transfer" (its --use_transfer), which puts the
    rig onto the file that was given rather than onto its simplified mesh.

Without CUDA (a Mac, or SKINTOKENS_DEVICE=cpu) the transformer is asked for PyTorch's own attention (sdpa)
instead of flash-attention 2, and flash_attn's call comes from the viewer's stand-in (scripts/rig/shims).
SkinTokens itself asks for an NVIDIA GPU with 14 GB; elsewhere it is slow and untested.
"""
import argparse
import collections
import os
import random
import re
import shutil
import sys
import time
import traceback

CKPT = "experiments/articulation_xl_quantization_256_token_4/grpo_1400.ckpt"
VAE_CKPT = "experiments/skin_vae_2_10_32768/last.ckpt"
LLM_DIR = "models/Qwen3-0.6B"
MIN_VRAM_GB = 14
# What SkinTokens' loader reads; a .vrm is a glTF binary.
READS = {".obj": ".obj", ".fbx": ".fbx", ".glb": ".glb", ".gltf": ".gltf", ".dae": ".dae", ".vrm": ".glb"}
MAX_STUBS = 64


def say(line):
    print(line, flush=True)


def fail(line, code=1):
    say("!! " + line)
    sys.exit(code)


# ── Weights-only loading ──────────────────────────────────────────────────────

class Inert:
    """Stands for any class a checkpoint's settings name. NEWOBJ and REDUCE make a plain OrderedDict of it
    (so SETITEMS and BUILD fill it as data); nothing of the named class is imported or run."""
    name = "?"

    def __new__(cls, *args, **kwargs):
        d = collections.OrderedDict()
        if args:
            d["__args__"] = list(args)
        return d


def inert(name):
    return type("Inert_" + re.sub(r"\W", "_", name), (Inert,), {"name": name})


REFUSED = re.compile(r"GLOBAL ([A-Za-z_][\w.]*)")


def refused_global(message):
    """The global torch's weights-only loader refused, by its full name; None when it refused something else."""
    if "is blocked" in message:
        return None
    m = REFUSED.search(message)
    if not m:
        return None
    name = m.group(1)
    return name if "." in name else "builtins." + name   # torch prints builtins.x as x


def safe_torch_load(torch):
    """torch.load, always weights-only; a global the loader refuses is read as data by an inert class."""
    real = torch.load
    unpickling = getattr(getattr(torch, "serialization", None), "pickle", None)
    errors = (getattr(unpickling, "UnpicklingError", Exception),) if unpickling else (Exception,)
    import pickle
    errors = errors + (pickle.UnpicklingError,)
    stubbed = set()

    def load(f, map_location=None, *args, **kwargs):
        kwargs.pop("weights_only", None)
        kwargs.pop("pickle_module", None)
        for _ in range(MAX_STUBS + 1):
            try:
                if hasattr(f, "seek"):
                    f.seek(0)
                return real(f, map_location, *args, weights_only=True, **kwargs)
            except errors as e:
                name = refused_global(str(e))
                if not name or name in stubbed:
                    raise
                stubbed.add(name)
                torch.serialization.add_safe_globals([(inert(name), name)])
        raise RuntimeError("the checkpoint names too many classes to read it safely")

    load.stubbed = stubbed
    torch.load = load
    return load


def plain(x, depth=0):
    """Settings read through Inert back into plain dicts / lists: OmegaConf's containers keep theirs in
    _content (nodes in _val), Box and AttributeDict are their items already."""
    if depth > 64:
        return x
    if isinstance(x, dict):
        extra = getattr(x, "__dict__", {}) or {}
        if "_content" in extra or "_val" in extra:
            inner = extra.get("_content", extra.get("_val"))
            return plain(inner, depth + 1)
        if "_content" in x or "_val" in x:
            return plain(x.get("_content", x.get("_val")), depth + 1)
        out = {}
        for k, v in x.items():
            if k == "__args__":
                continue
            out[plain(k, depth + 1)] = plain(v, depth + 1)
        if not out and x.get("__args__"):
            args = x["__args__"]
            return plain(args[0], depth + 1) if len(args) == 1 else [plain(a, depth + 1) for a in args]
        return out
    if isinstance(x, list):
        return [plain(v, depth + 1) for v in x]
    if isinstance(x, tuple):
        return tuple(plain(v, depth + 1) for v in x)
    return x


def settings_plain(torch):
    """Wrap the next loads so the settings of a Lightning checkpoint come back plain."""
    load = torch.load

    def wrapped(*args, **kwargs):
        ckpt = load(*args, **kwargs)
        if isinstance(ckpt, dict) and "hyper_parameters" in ckpt:
            ckpt["hyper_parameters"] = plain(ckpt["hyper_parameters"])
        return ckpt

    wrapped.stubbed = load.stubbed
    torch.load = wrapped


# ── The device ───────────────────────────────────────────────────────────────

def device(torch):
    want = os.environ.get("SKINTOKENS_DEVICE", "").strip().lower()
    if want in ("cuda", "mps", "cpu"):
        return want
    if torch.cuda.is_available():
        return "cuda"
    mps = getattr(getattr(torch, "backends", None), "mps", None)
    return "mps" if mps is not None and mps.is_available() else "cpu"


def has_real_flash():
    try:
        import importlib.metadata as md
        md.version("flash_attn")
        return True
    except Exception:
        return False


def sdpa_instead_of_flash():
    """transformers is asked for flash_attention_2 by SkinTokens: PyTorch's own attention, where there is none."""
    from transformers import AutoModelForCausalLM
    real = AutoModelForCausalLM.from_config

    def from_config(*args, **kwargs):
        if kwargs.get("attn_implementation") == "flash_attention_2":
            kwargs["attn_implementation"] = "sdpa"
        return real(*args, **kwargs)

    AutoModelForCausalLM.from_config = from_config


# ── Rigging ──────────────────────────────────────────────────────────────────

# ── Voxels without open3d ─────────────────────────────────────────────────────
# SkinTokens voxelizes the mesh with open3d (Asset.voxel) for its weight smoothing. open3d 0.20's macOS wheel
# needs Homebrew's libusb and does not import without it (Sebastian's Mac, 2026-12-07), so when open3d is
# missing the same grid is made here with numpy: the voxels the mesh's surface touches, indexed from open3d's
# origin (the mesh's lower corner less half a voxel). Written from the separating axis test, not open3d's code.

def triangles_touch_boxes(a, b, c, centre, half):
    """Per row: does triangle (a, b, c) touch the cube at `centre` with half-size `half`? The separating axis
    test (the box's 3 axes, the triangle's normal, the 9 crossings of their edges); arrays (K, 3)."""
    import numpy as np
    v0, v1, v2 = a - centre, b - centre, c - centre
    eps = 1e-12 * max(half, 1.0)
    # The box's own axes.
    lo = np.minimum(np.minimum(v0, v1), v2)
    hi = np.maximum(np.maximum(v0, v1), v2)
    hit = np.all((lo <= half + eps) & (hi >= -half - eps), axis=1)
    e0, e1, e2 = v1 - v0, v2 - v1, v0 - v2
    # The triangle's plane.
    n = np.cross(e0, e1)
    r = half * np.abs(n).sum(axis=1)
    d = np.einsum("ij,ij->i", n, v0)
    hit &= np.abs(d) <= r + eps
    # Box axis x triangle edge.
    for e in (e0, e1, e2):
        for k in range(3):
            axis = np.zeros_like(e)
            # unit axis k crossed with e
            if k == 0:
                axis[:, 1], axis[:, 2] = -e[:, 2], e[:, 1]
            elif k == 1:
                axis[:, 0], axis[:, 2] = e[:, 2], -e[:, 0]
            else:
                axis[:, 0], axis[:, 1] = -e[:, 1], e[:, 0]
            p0 = np.einsum("ij,ij->i", v0, axis)
            p1 = np.einsum("ij,ij->i", v1, axis)
            p2 = np.einsum("ij,ij->i", v2, axis)
            rad = half * np.abs(axis).sum(axis=1)
            hit &= ~((np.minimum(np.minimum(p0, p1), p2) > rad + eps) | (np.maximum(np.maximum(p0, p1), p2) < -rad - eps))
    return hit


NEIGHBOURS = None


def surface_voxels(vertices, faces, voxel_size, max_steps=64, chunk=1_500_000):
    """-> (coords (M, 3) int, origin (3,)): every voxel a triangle of the mesh touches, as open3d's
    VoxelGrid.create_from_triangle_mesh finds them. Each triangle is sampled on a barycentric grid finer than
    half a voxel (at most `max_steps` steps along an edge); the voxels of its samples and their neighbours are
    then kept where the triangle touches the voxel's box."""
    import numpy as np
    global NEIGHBOURS
    if NEIGHBOURS is None:
        NEIGHBOURS = np.stack(np.meshgrid([-1, 0, 1], [-1, 0, 1], [-1, 0, 1], indexing="ij"), -1).reshape(-1, 3)
    v = np.asarray(vertices, dtype=np.float64)
    f = np.asarray(faces, dtype=np.int64).reshape(-1, 3)
    size = float(voxel_size)
    origin = v.min(axis=0) - size / 2
    a, b, c = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    longest = np.max(np.stack([np.linalg.norm(b - a, axis=1), np.linalg.norm(c - b, axis=1),
                               np.linalg.norm(a - c, axis=1)]), axis=0)
    steps = np.clip(np.ceil(longest / (size * 0.5)), 1, max_steps).astype(np.int64)
    found = [np.floor((v - origin) / size).astype(np.int64)]
    dims = np.floor((v.max(axis=0) - origin) / size).astype(np.int64) + 3          # cells from 1, a border each side
    offsets = (NEIGHBOURS[:, 0] * dims[1] + NEIGHBOURS[:, 1]) * dims[2] + NEIGHBOURS[:, 2]
    for n in np.unique(steps):
        tri = np.nonzero(steps == n)[0]
        i, j = np.meshgrid(np.arange(n + 1), np.arange(n + 1), indexing="ij")
        keep = (i + j) <= n
        u, w = (i[keep] / n)[None, :, None], (j[keep] / n)[None, :, None]
        per = u.shape[1] * 4
        step = max(1, chunk // per)
        for lo in range(0, len(tri), step):
            t = tri[lo:lo + step]
            aa, bb, cc = a[t][:, None, :], b[t][:, None, :], c[t][:, None, :]
            pts = aa + (bb - aa) * u + (cc - aa) * w
            cells = np.floor((pts - origin) / size).astype(np.int64) + 1                # (T, P, 3), from 1
            rows = np.repeat(np.arange(len(t)), cells.shape[1])
            cells = cells.reshape(-1, 3)
            key = (rows * dims[0] + cells[:, 0]) * dims[1] + cells[:, 1]
            key = np.unique(key * dims[2] + cells[:, 2])                              # a triangle's own cells
            # ... and their neighbours, one test per (triangle, voxel).
            key = np.unique((key[:, None] + offsets[None, :]).ravel())
            cand = np.stack([key // (dims[1] * dims[2]) % dims[0], key // dims[2] % dims[1], key % dims[2]], 1) - 1
            rows = key // (dims[0] * dims[1] * dims[2])
            centre = origin + (cand + 0.5) * size
            ok = triangles_touch_boxes(a[t][rows], b[t][rows], c[t][rows], centre, size / 2)
            found.append(cand[ok])
    coords = np.unique(np.concatenate(found), axis=0)
    return np.maximum(coords, 0), origin


def has_open3d():
    try:
        import open3d  # noqa: F401
        return True
    except Exception:
        return False


def voxels_without_open3d(asset_cls, voxel_cls):
    """Put the numpy voxels in place of SkinTokens' Asset.voxel (same arguments and the same sizing)."""
    import numpy as np

    def voxel(self, resolution=128, voxel_size=None):
        if self.vertices is None:
            raise ValueError("do not have vertices")
        if self.faces is None:
            raise ValueError("do not have faces")
        if voxel_size is None:
            # As SkinTokens sizes it (its spread per vertex, axis=1), so the grid is the one it would make.
            voxel_size = (self.vertices.max(axis=1) - self.vertices.min(axis=1)).max() / resolution
        coords, origin = surface_voxels(self.vertices, self.faces, voxel_size)
        return voxel_cls(origin=np.asarray(origin), voxel_size=voxel_size, coords=coords)

    asset_cls.voxel = voxel


def check_repo(repo):
    for rel in (CKPT, VAE_CKPT, os.path.join(LLM_DIR, "config.json")):
        if not os.path.isfile(os.path.join(repo, rel)):
            fail(f"SkinTokens' {rel} is not there: run the viewer's installer again (Rig > Set up...)")


def rig(a):
    repo = os.path.abspath(a.repo)
    check_repo(repo)
    work = os.path.abspath(a.work)
    os.makedirs(work, exist_ok=True)
    ext = os.path.splitext(a.input)[1].lower()
    if ext not in READS:
        fail(f"SkinTokens reads {', '.join(sorted(READS))}, not {ext or 'this file'}")
    model_path = os.path.join(work, "model" + READS[ext])
    shutil.copyfile(a.input, model_path)
    out = os.path.abspath(a.output)
    os.makedirs(os.path.dirname(out), exist_ok=True)

    os.chdir(repo)                       # SkinTokens finds its checkpoints and models/ by relative paths
    sys.path.insert(0, repo)
    os.environ.setdefault("XFORMERS_IGNORE_FLASH_VERSION_CHECK", "1")
    os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

    say("== loading SkinTokens")
    import numpy as np
    import torch
    safe_torch_load(torch)
    settings_plain(torch)
    dev = device(torch)
    say(f"== SkinTokens on {dev}")
    if dev == "cuda":
        try:
            gb = torch.cuda.get_device_properties(0).total_memory / 2 ** 30
            if gb < MIN_VRAM_GB - 0.5:
                say(f"== warning: this GPU has {gb:.0f} GB; SkinTokens asks for {MIN_VRAM_GB} GB "
                    "(UniRig needs about 8)")
        except Exception:
            pass
    if dev != "cuda" or not has_real_flash():
        sdpa_instead_of_flash()

    random.seed(a.seed)
    np.random.seed(a.seed % (2 ** 32))
    torch.manual_seed(a.seed)

    from src.data.dataset import DatasetConfig, RigDatasetModule
    from src.data.transform import Transform
    from src.tokenizer.parse import get_tokenizer
    from src.model.tokenrig import TokenRig
    from src.data.vertex_group import voxel_skin
    from src.rig_package.parser.bpy import BpyParser, transfer_rigging
    if not has_open3d():
        from src.rig_package.info.asset import Asset
        from src.rig_package.info.voxel import Voxel
        voxels_without_open3d(Asset, Voxel)
        say("== open3d does not import here: the voxels come from the viewer's own step")

    t0 = time.time()
    model = TokenRig.load_from_system_checkpoint(checkpoint_path=CKPT).to(dev)
    model.eval()
    if torch.load.stubbed:
        say("== read as plain data: " + ", ".join(sorted(torch.load.stubbed)))
    tokenizer = get_tokenizer(**model.tokenizer_config)
    transform = Transform.parse(**model.transform_config["predict_transform"])
    say(f"== model ready ({time.time() - t0:.0f} s)")

    say("== reading the mesh")
    dataset_config = DatasetConfig.parse(
        shuffle=False, batch_size=1, num_workers=0, pin_memory=False, persistent_workers=False,
        datapath={"data_name": None, "loader": "bpy", "filepaths": {"articulation": [model_path]}},
    ).split_by_cls()
    module = RigDatasetModule(predict_dataset_config=dataset_config, predict_transform=transform,
                              tokenizer=tokenizer, process_fn=model._process_fn)
    loader = module.predict_dataloader()["articulation"]
    batch = next(iter(loader))
    batch = {k: v.to(dev) if isinstance(v, torch.Tensor) else v for k, v in batch.items()}

    skeleton_tokens = None
    if a.use_skeleton:
        if "skeleton_tokens" not in batch or "skeleton_mask" not in batch:
            fail("the model has no skeleton to keep: rig it without 'Keep its skeleton'")
        mask = batch["skeleton_mask"][0] == 1
        skeleton_tokens = [batch["skeleton_tokens"][0][mask].cpu().numpy()]
        say("== keeping the model's skeleton: skin weights only")
    else:
        batch.pop("skeleton_tokens", None)
        batch.pop("skeleton_mask", None)
    batch["generate_kwargs"] = dict(max_length=2048, top_k=a.top_k, top_p=a.top_p, temperature=a.temperature,
                                    repetition_penalty=a.repetition_penalty, num_return_sequences=1,
                                    num_beams=a.num_beams, do_sample=True)

    say("== predicting the skeleton and skin weights")
    t0 = time.time()
    with torch.no_grad():
        preds = model.predict_step(batch, skeleton_tokens=skeleton_tokens, make_asset=True)["results"]
    asset = preds[0].asset if preds else None
    if asset is None or asset.joints is None or not len(asset.joints):
        fail("SkinTokens made no skeleton for this model (try another seed)")
    say(f"== {len(asset.joints)} bones ({time.time() - t0:.0f} s)")

    if a.postprocess:
        say("== smoothing the skin weights (voxels)")
        voxel = asset.voxel(resolution=196)
        asset.skin *= voxel_skin(grid=0, grid_coords=voxel.coords, joints=asset.joints, vertices=asset.vertices,
                                 faces=asset.faces, mode="square", voxel_size=voxel.voxel_size)
        asset.normalize_skin()

    say("== putting the rig onto the model")
    transfer_rigging(source_asset=asset, target_path=model_path, export_path=out, group_per_vertex=4)
    if not os.path.isfile(out):
        fail("no output was written")
    say(f"== done: {out}")


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True)
    ap.add_argument("--input", required=True)
    ap.add_argument("--output", required=True)
    ap.add_argument("--work", required=True)
    ap.add_argument("--seed", type=int, default=12345)
    ap.add_argument("--use-skeleton", action="store_true", help="keep the model's skeleton: skin weights only")
    ap.add_argument("--postprocess", action="store_true", help="SkinTokens' voxel smoothing of the weights")
    # SkinTokens' own defaults.
    ap.add_argument("--top-k", type=int, default=5)
    ap.add_argument("--top-p", type=float, default=0.95)
    ap.add_argument("--temperature", type=float, default=1.0)
    ap.add_argument("--repetition-penalty", type=float, default=2.0)
    ap.add_argument("--num-beams", type=int, default=10)
    a = ap.parse_args(argv)
    try:
        rig(a)
    except SystemExit:
        raise
    except BaseException as e:  # noqa: BLE001 - the viewer shows the last !! line
        traceback.print_exc()
        last = f"{type(e).__name__}: {e}".splitlines()[0][:400]
        if "out of memory" in last.lower():
            last += f" (SkinTokens asks for an NVIDIA GPU with {MIN_VRAM_GB} GB: UniRig needs less)"
        elif isinstance(e, ModuleNotFoundError):
            last += " (set SkinTokens up again: Rig > Install AI rigging / motion models…, or install_rig_tools.py --only skintokens)"
        fail(last)


if __name__ == "__main__":
    main()

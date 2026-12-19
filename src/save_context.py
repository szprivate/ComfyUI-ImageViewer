"""Resolve the queued workflow's viewer settings and active AYON shot for Send."""
import json

PATH_KEYS = ["pathRoot", "pathImages", "pathVideo", "pathMatte"]
# "auto": images for pictures and 3D files, videos for films.
KEY_CHOICES = ["auto"] + PATH_KEYS
AGENTY_CONTEXT_TYPE = "AgentYContext"


def _folder_of(d):
    if isinstance(d, dict):
        return d.get("folderPath") or d.get("folder_path")
    return None


def ayon_folder_path(ctx):
    """The folder path of a parsed AYON context: the active instance's, then any instance's,
    then one at the top or under ``context``. None without one."""
    if not isinstance(ctx, dict):
        return None
    inst = ctx.get("instances")
    if isinstance(inst, list):
        found = [i for i in inst if _folder_of(i)]
        for i in found:
            if i.get("active"):
                return _folder_of(i)
        if found:
            return _folder_of(found[0])
    return _folder_of(ctx) or _folder_of(ctx.get("context"))


def split_folder_path(folder_path):
    """'/03_sequences/spec/spec_0210' -> ('spec', 'spec_0210'); one part is the shot."""
    segs = [s for s in str(folder_path or "").replace("\\", "/").split("/") if s]
    if len(segs) >= 2:
        return segs[-2], segs[-1]
    if len(segs) == 1:
        return "", segs[0]
    return "", ""


def _ayon(prompt):
    for node in prompt.values():
        if not isinstance(node, dict) or not isinstance(node.get("inputs"), dict):
            continue
        kind = str(node.get("class_type", "")).lower()
        if "ayon" not in kind:
            continue
        for val in node["inputs"].values():
            if not isinstance(val, str) or "{" not in val:
                continue
            try:
                parsed = json.loads(val)
            except (ValueError, TypeError):
                continue
            folder = ayon_folder_path(parsed)
            if folder:
                return folder
    return None


def _legacy_context(prompt):
    """{source, sequence, shot, folder} for the context the prompt names, or None."""
    if not isinstance(prompt, dict):
        return None
    for node in prompt.values():
        if not isinstance(node, dict) or node.get("class_type") != AGENTY_CONTEXT_TYPE:
            continue
        inputs = node.get("inputs") if isinstance(node.get("inputs"), dict) else {}
        seq = inputs.get("sequence") if isinstance(inputs.get("sequence"), str) else ""
        shot = inputs.get("shot") if isinstance(inputs.get("shot"), str) else ""
        seq, shot = seq.strip(), shot.strip()
        if shot:
            return {"source": "agenty", "sequence": seq, "shot": shot, "folder": f"{seq}/{shot}"}
    return None


def find(prompt, extra_pnginfo=None):
    """Use the queued snapshot, never another browser's current selection."""
    settings = extra_pnginfo
    for key in ("workflow", "extra", "imageViewerContext"):
        settings = settings.get(key) if isinstance(settings, dict) else None
    folder = _ayon(prompt) if isinstance(prompt, dict) else None
    source = "ayon" if folder else "viewer"
    if not isinstance(settings, dict):
        settings = {} if folder else (_legacy_context(prompt) or {})
        if settings:
            source = "agenty"
    base = settings.get("base", "")
    if folder:
        seq, shot = split_folder_path(folder)
    else:
        seq, shot = settings.get("sequence", ""), settings.get("shot", "")
    if not all(isinstance(v, str) for v in (base, seq, shot)):
        return None
    base, seq, shot = base.strip().replace("\\", "/"), seq.strip(), shot.strip()
    if not shot:
        return None
    parts = (base.split("/") if base else []) + ([seq] if seq else []) + [shot]
    if any(not part.strip() or part.endswith((".", " ")) or
           any(c in part for c in '/\\:<>"|?*\0') for part in parts):
        raise ValueError("Invalid viewer context. Choose folders relative to output.")
    return {"source": source, "sequence": seq, "shot": shot,
            "folder": folder or f"{seq}/{shot}", "base": base}


def build_paths(sequence, shot, version):
    """The paths the studio's Set Path / Get Path nodes build, letter for letter."""
    v = f"v{int(version):03d}"
    root = f"./{sequence}/{shot}/"
    prefix = f"{shot.lower()}_{v}_"
    return {
        "pathRoot": root,
        "pathImages": f"{root}images/{v}/{prefix}",
        "pathVideo": f"{root}videos/{v}/{prefix}",
        "pathMatte": f"{root}mattes/{v}/{prefix}",
    }


def prefix_for(ctx, path_key="auto", version=1, suffix="", film=False, sequence=False):
    """The filename_prefix a context gives, or None without a context.

    The leading "./" is dropped (ComfyUI would hand it on as part of the subfolder). For an
    image sequence the trailing "_" of an empty suffix is dropped too, so frames are
    ``<shot>_v001.1001.exr`` rather than ``<shot>_v001_.1001.exr``."""
    if not ctx:
        return None
    key = path_key if path_key in PATH_KEYS else ("pathVideo" if film else "pathImages")
    try:
        version = max(1, min(999, int(version)))
    except (TypeError, ValueError):
        version = 1
    out = build_paths(ctx.get("sequence", ""), ctx.get("shot", ""), version)[key] + str(suffix or "")
    if out.endswith("/"):                  # the shot's root folder alone names no file
        out += f"{ctx.get('shot', '').lower()}_v{version:03d}"
    while out.startswith("./"):
        out = out[2:]
    out = out.lstrip("/")
    if sequence:
        out = out.rstrip("_") or out
    if any(c in str(suffix or "") for c in "/\\:\0"):
        raise ValueError("Context suffix must be a filename fragment")
    return f"{ctx['base']}/{out}" if ctx.get("base") else out


def fingerprint_context(data):
    """Comfy checks IS_CHANGED without hidden inputs. Snapshot the shot at queue time."""
    prompt = data.get("prompt") or {}
    info = (data.get("extra_data") or {}).get("extra_pnginfo")
    fingerprint = None
    for node in prompt.values():
        if not isinstance(node, dict) or node.get("class_type") not in ("ImageViewerSend", "bEpicSendToViewer"):
            continue
        inputs = node.get("inputs") or {}
        if inputs.get("save_to_output") and inputs.get("save_in_context", True):
            if fingerprint is None:
                try:
                    fingerprint = json.dumps(find(prompt, info), sort_keys=True)
                except ValueError:
                    fingerprint = float("nan")  # let execution report invalid paths
            node["is_changed"] = [fingerprint]
    return data

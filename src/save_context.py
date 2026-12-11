"""Where Send to Image Viewer saves when the workflow names a shot (Sebastian 2026-12-11).

With an AYON context node or an agentY context node in the workflow, the node saves into that
shot's folders instead of its filename_prefix, with the same choices and the same paths as the
studio's "Get Path (AYON)" node: a path key (root / images / videos / mattes), a version and a
suffix, giving

    ./<sequence>/<shot>/images/v###/<shot>_v###_<suffix>

The context is only READ from the prompt; nothing of AYON or agentY is changed or called.

- AYON: a node whose inputs hold the publish context as a JSON string - instances with a
  camelCase ``folderPath`` (the active one first), or the AYON Context node's snake_case
  ``folder_path`` under ``context``. A node whose class name mentions "ayon" or "context" wins
  over a stray match elsewhere. The folder path's last two parts are sequence and shot.
- agentY: the ``AgentYContext`` node's ``sequence`` and ``shot``.
AYON wins, as it does for the viewer's saved state. A muted or bypassed node is not in the
prompt, so it names nothing.
"""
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
    fallback = None
    for node in prompt.values():
        if not isinstance(node, dict) or not isinstance(node.get("inputs"), dict):
            continue
        kind = str(node.get("class_type", "")).lower()
        for val in node["inputs"].values():
            if not isinstance(val, str) or "{" not in val:
                continue
            try:
                parsed = json.loads(val)
            except (ValueError, TypeError):
                continue
            folder = ayon_folder_path(parsed)
            if not folder:
                continue
            if "ayon" in kind or "context" in kind:
                return folder
            if fallback is None:
                fallback = folder
    return fallback


def find(prompt):
    """{source, sequence, shot, folder} for the context the prompt names, or None."""
    if not isinstance(prompt, dict):
        return None
    folder = _ayon(prompt)
    if folder:
        seq, shot = split_folder_path(folder)
        if shot:
            return {"source": "ayon", "sequence": seq, "shot": shot, "folder": folder}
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
    return out


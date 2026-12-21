"""ComfyUI owns the farm. The viewer and agentY use the same queue and scheduler."""
import asyncio
import hmac
import json
import os
from functools import lru_cache
from pathlib import Path

from . import gpu_pool as pool


@lru_cache(maxsize=1)
def project_root():
    """Keep the existing farm on linked installations, including when agentY is stopped."""
    root = os.getenv("AGENTY_ROOT")
    if not root:
        cfg = Path(__file__).resolve().parents[2] / "agentY-comfyuiConnect" / ".agenty_host.json"
        try:
            root = json.loads(cfg.read_text(encoding="utf-8")).get("project_root")
        except (OSError, ValueError, AttributeError):
            pass
    if root and Path(root).is_dir():
        return Path(root)
    import folder_paths
    return Path(folder_paths.get_user_directory()) / "imageviewer"


@lru_cache(maxsize=4)
def get_secret(name, default=""):
    if os.getenv(name):
        return os.environ[name]
    from dotenv import dotenv_values
    return dotenv_values(project_root() / ".env", interpolate=False).get(name) or default


def deliver(job, task, files):
    from server import PromptServer
    from . import media_resolve as media
    frames = []
    for path in files:
        ext = Path(path).suffix.lower()
        for extensions, make in ((media.IMAGE_EXTS, media._image_frame), (media.VIDEO_EXTS, media._video_frame),
                                 (media.MODEL_EXTS, media._model_frame), (media.AUDIO_EXTS, media._audio_frame)):
            if ext in extensions:
                frames.append(dict(make(path), group="Farm", label=f"{job['name']} #{task['i'] + 1}"))
                break
    if frames:
        PromptServer.instance.send_sync("imageviewer.viewer.update", {
            "tabs": {"tab": frames}, "unique_id": None, "tab_name": "Farm",
        })


def read_state():
    state = pool.state()
    if not state.get("stale") and (state["machines"] or any(
            j["state"] in ("queued", "running") for j in state["jobs"])):
        pool.ensure_running()
    return state


def training_action(body):
    machine, job = body.get("machine", ""), body.get("job", "")
    if body["action"] == "reserve_splat":
        pool.ensure_running()
        return pool.reserve_splat(job, body["job_dir"], machine)
    if body["action"] == "release_splat":
        pool.release_splat(machine, job)
        return {}
    return pool.splat_machine(machine)


ACTIONS = ("offers", "rent", "start", "stop", "terminate", "add_url", "remove", "parity", "submit", "cancel",
           "retry", "remove_job", "settings", "refresh", "open_url", "volume_offers", "create_volume", "resize_volume",
           "delete_volume")
MAX_BODY = 16 * 1024 * 1024



def clean_request(body) -> dict:
    """What is accepted for a POST: a known action and its fields, never a path."""
    if not isinstance(body, dict):
        raise ValueError("the body must be a JSON object")
    action = str(body.get("action") or "")
    if action not in ACTIONS:
        raise ValueError(f"unknown farm action {action!r}")
    out = {k: v for k, v in body.items() if k != "dest"}
    if action == "submit" and not isinstance(body.get("workflow"), dict):
        raise ValueError("submit needs the workflow (API format)")
    return out


def register(add, *, web, path_access):
    if deliver not in pool.listeners:
        pool.listeners.append(deliver)

    async def get_state(request):
        return web.json_response({"ok": True, **await asyncio.to_thread(read_state)})

    async def post_action(request):
        ok, why = path_access.same_origin(request)
        if not ok:
            return web.json_response({"error": why}, status=403)
        if (request.content_length or 0) > MAX_BODY:
            return web.json_response({"error": "the request is too large"}, status=413)
        try:
            body = json.loads(await request.read())
            if isinstance(body, dict) and body.get("action") in ("reserve_splat", "release_splat", "splat_machine"):
                # Training needs machine credentials. Only the local agent may request these.
                try:
                    token = (project_root() / ".agenty_token").read_text(encoding="utf-8").strip()
                except OSError:
                    token = ""
                if not token or not hmac.compare_digest(token, request.headers.get("X-AgentY-Token", "")):
                    return web.json_response({"error": "Agent authentication required"}, status=403)
                result = await asyncio.to_thread(training_action, body)
            else:
                result = await asyncio.to_thread(pool.action, clean_request(body))
        except (ValueError, TypeError, KeyError) as e:
            return web.json_response({"ok": False, "error": str(e)}, status=400)
        except pool.PoolError as e:
            return web.json_response({"ok": False, "error": str(e)}, status=422)
        except Exception as e:
            return web.json_response({"ok": False, "error": str(e)}, status=500)
        return web.json_response({"ok": True, **result})

    # the page calls these through api.fetchApi, which asks for /api/imageviewer/farm
    for prefix in ("/imageviewer", "/api/imageviewer"):
        add("GET", f"{prefix}/farm", get_state)
        add("POST", f"{prefix}/farm", post_action)

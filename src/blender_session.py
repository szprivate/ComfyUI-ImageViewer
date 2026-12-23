"""Private background process. stdin is a pipe from the viewer server only."""
import json
from pathlib import Path
import runpy
import sys
import traceback

worker = Path(__file__).with_name("blender_worker.py")
for line in sys.stdin:
    directory = Path(json.loads(line))
    sys.argv = [str(worker), "--", str(directory)]
    try:
        runpy.run_path(str(worker), run_name="__main__")
        status = "ok"
    except Exception:
        traceback.print_exc()
        status = "error"
    (directory / "finished").write_text(status)

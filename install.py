"""ComfyUI Manager post-install hook. Python packages come from requirements.txt."""
from pathlib import Path
import runpy

if __name__ == "__main__":
    # Embedded Python can omit the script directory from sys.path.
    runpy.run_path(str(Path(__file__).resolve().parent / "src" / "vcam_tools.py"))["install"]()

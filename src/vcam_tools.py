"""Install Google's ADB for Quest USB without modifying PATH or the Android SDK."""
import hashlib
import http.client
import io
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.request
import zipfile

VERSION = "36.0.2"
# Google SDK Platform Tools. Only unpack ADB, its support libraries and notices.
PACKAGES = {
    "darwin": ("darwin", "106a5d31fad8c1c0c5a180d06f5779767d129d7d5edbe629005c11a85eec5b4b",
               ("adb", "lib64/libc++.dylib")),
    "linux": ("linux", "3afdea91441815ab41254193df0343d92c1b1c0d0237165c3a345c8af8891c31",
              ("adb", "lib64/libc++.so")),
    "win32": ("win", "b024d4f319d6ad3004de1ba7b96a5c7c5f3512e8b14126308d598b4ab93dcead",
              ("adb.exe", "AdbWinApi.dll", "AdbWinUsbApi.dll", "libwinpthread-1.dll")),
}
_LOCK = threading.Lock()


def existing_adb():
    name = "adb.exe" if os.name == "nt" else "adb"
    paths = [shutil.which("adb")]
    for var in ("ANDROID_HOME", "ANDROID_SDK_ROOT"):
        if os.getenv(var):
            paths.append(Path(os.environ[var]) / "platform-tools" / name)
    for sdk in (Path.home() / "Library/Android/sdk", Path.home() / "Android/Sdk",
                Path(os.getenv("LOCALAPPDATA") or Path.home()) / "Android/Sdk"):
        paths.append(sdk / "platform-tools" / name)
    if sys.platform == "darwin":
        paths.extend(["/opt/homebrew/bin/adb", "/usr/local/bin/adb"])
    return next((str(p) for p in paths if p and Path(p).is_file() and os.access(p, os.X_OK)), None)


def ensure_adb():
    with _LOCK:
        existing = existing_adb()
        if existing:
            return existing
        if sys.platform not in PACKAGES or (sys.platform == "linux" and platform.machine() != "x86_64"):
            raise ValueError("Install Android SDK Platform Tools for this host and add adb to PATH.")
        tag, digest, files = PACKAGES[sys.platform]
        root = Path.home() / ".imageviewer" / "platform-tools"
        dest = root / f"{VERSION}-{tag}"
        binary = dest / files[0]
        if binary.is_file() and os.access(binary, os.X_OK):
            return str(binary)
        url = f"https://dl.google.com/android/repository/platform-tools_r{VERSION}-{tag}.zip"
        print(f"[Image Viewer] Installing Quest USB support from {url}", flush=True)
        try:
            with urllib.request.urlopen(url, timeout=30) as response:
                data = response.read(32 * 1024 * 1024)
        except (OSError, http.client.HTTPException) as exc:
            raise ValueError(f"Could not download Quest USB tools ({exc}). Check internet access or install Android SDK Platform Tools.") from exc
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError("Android Platform Tools checksum mismatch. Download discarded.")
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root) as tmp, zipfile.ZipFile(io.BytesIO(data)) as archive:
            stage = Path(tmp) / "platform-tools"
            for name in (*files, "NOTICE.txt"):
                archive.extract("platform-tools/" + name, tmp)
            (stage / files[0]).chmod(0o755)
            try:
                stage.rename(dest)
            except OSError:
                if not binary.is_file():  # Another installer may have finished first.
                    raise
        return str(binary)


def install():
    try:
        binary = ensure_adb()
        subprocess.run([binary, "version"], check=True, timeout=10, capture_output=True)
        print(f"[Image Viewer] Quest USB ready at {binary}")
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        print(f"[Image Viewer] Quest USB setup failed ({exc}). Wi-Fi remains available. "
              "Retry with install.py or install Android SDK Platform Tools.")
    print("[Image Viewer] Quest USB needs Developer Mode and USB debugging approval. "
          "Wi-Fi browser tracking needs trusted HTTPS. Native iPhone tracking requires "
          "building and signing vcam/ios/VirtualCamera.xcodeproj in Xcode.")

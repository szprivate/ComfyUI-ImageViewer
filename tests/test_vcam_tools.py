import hashlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from src import vcam_tools as tools


class CameraToolsTests(unittest.TestCase):
    def test_existing_sdk(self):
        with patch.object(tools, "existing_adb", return_value="/sdk/adb"), patch.object(tools.urllib.request, "urlopen") as get:
            self.assertEqual(tools.ensure_adb(), "/sdk/adb")
            get.assert_not_called()

    def test_install_once_and_reject_bad_download(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(Path, "home", return_value=Path(tmp)), \
                patch.object(tools, "existing_adb", return_value=None), patch.object(tools.urllib.request, "urlopen") as get, \
                patch.object(tools.platform, "machine", return_value="x86_64"):
            for system, (tag, _, files) in tools.PACKAGES.items():
                buf = io.BytesIO()
                with zipfile.ZipFile(buf, "w") as archive:
                    for name in (*files, "NOTICE.txt", "fastboot"):
                        archive.writestr("platform-tools/" + name, b"example")
                data = buf.getvalue()
                package = tag, hashlib.sha256(data).hexdigest(), files
                with patch.object(tools.sys, "platform", system), patch.dict(tools.PACKAGES, {system: package}):
                    get.side_effect = [io.BytesIO(b"invalid"), io.BytesIO(data)]
                    with self.assertRaisesRegex(ValueError, "checksum"):
                        tools.ensure_adb()
                    exe = Path(tools.ensure_adb())
                    self.assertEqual(exe.name, files[0])
                    self.assertFalse((exe.parent / "fastboot").exists())
                    self.assertEqual(tools.ensure_adb(), str(exe))

    def test_offline_is_optional(self):
        with patch.object(tools, "ensure_adb", side_effect=OSError("offline")), patch("builtins.print") as log:
            tools.install()
            self.assertIn("Wi-Fi remains available", str(log.call_args_list))

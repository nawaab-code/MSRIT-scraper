import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.build_ocr_runtime import validate_macos_runtime


class MacosDeploymentTargetTest(unittest.TestCase):
    def setUp(self):
        temporary = self.enterContext(tempfile.TemporaryDirectory())
        self.runtime = Path(temporary)
        (self.runtime / "native.so").write_bytes(b"\xcf\xfa\xed\xfe" + b"synthetic")
        (self.runtime / "metadata.txt").write_text("synthetic", encoding="utf-8")

    def test_accepts_modern_and_legacy_ventura_targets(self):
        for commands in (
            "cmd LC_BUILD_VERSION\n platform 1\n minos 13.0\n sdk 15.0\n",
            "cmd LC_VERSION_MIN_MACOSX\n version 11.0\n sdk 15.0\n",
        ):
            with self.subTest(commands=commands), patch(
                "scripts.build_ocr_runtime.subprocess.check_output", return_value=commands,
            ) as otool:
                validate_macos_runtime(self.runtime)
                otool.assert_called_once()

    def test_rejects_a_newer_target_in_any_universal_binary_slice(self):
        commands = "cmd LC_BUILD_VERSION\n minos 11.0\ncmd LC_BUILD_VERSION\n minos 14.0\n"
        with patch("scripts.build_ocr_runtime.subprocess.check_output", return_value=commands):
            with self.assertRaisesRegex(RuntimeError, "newer than macOS 13.0"):
                validate_macos_runtime(self.runtime)

    def test_missing_deployment_target_fails_closed(self):
        with patch("scripts.build_ocr_runtime.subprocess.check_output", return_value="cmd LC_UUID\n"):
            with self.assertRaisesRegex(RuntimeError, "Cannot establish"):
                validate_macos_runtime(self.runtime)

import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from scripts.build_ocr_runtime import validate_macos_runtime, validate_windows_runtime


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


class WindowsRuntimeDependencyTest(unittest.TestCase):
    def setUp(self):
        temporary = self.enterContext(tempfile.TemporaryDirectory())
        self.runtime = Path(temporary)
        self.internal = self.runtime / "_internal"
        self.internal.mkdir()
        self.executable = self.runtime / "msrit-ocr.exe"
        self.executable.write_bytes(b"MZsynthetic")
        self.parsers = {}
        self.pefile = SimpleNamespace(
            PE=Mock(side_effect=self.parse),
            DIRECTORY_ENTRY={
                "IMAGE_DIRECTORY_ENTRY_IMPORT": 1,
                "IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT": 13,
                "IMAGE_DIRECTORY_ENTRY_EXPORT": 0,
            },
        )
        self.enterContext(patch.dict("sys.modules", {"pefile": self.pefile}))

    def parse(self, filename, *, fast_load):
        return self.parsers.setdefault(filename, SimpleNamespace(
            parse_data_directories=Mock(), close=Mock(),
        ))

    def imports(self, path, *, normal=(), delayed=(), forwarded=()):
        parser = self.parse(str(path), fast_load=True)
        parser.DIRECTORY_ENTRY_IMPORT = [SimpleNamespace(dll=name) for name in normal]
        parser.DIRECTORY_ENTRY_DELAY_IMPORT = [SimpleNamespace(dll=name) for name in delayed]
        parser.DIRECTORY_ENTRY_EXPORT = SimpleNamespace(
            symbols=[SimpleNamespace(forwarder=name) for name in forwarded],
        )
        return parser

    def bundle(self, name):
        candidate = self.internal / name
        candidate.write_bytes(b"MZsynthetic")
        return candidate

    def test_required_vc_dlls_are_matched_case_insensitively_inside_bundle(self):
        parser = self.imports(self.executable, normal=(b"VCRUNTIME140.dll", b"KERNEL32.dll"))
        runtime = self.bundle("vcruntime140.DLL")
        self.imports(runtime, normal=(b"ucrtbase.dll", b"api-ms-win-crt-runtime-l1-1-0.dll"))
        validate_windows_runtime(self.runtime)
        self.assertEqual(len(self.pefile.PE.call_args_list), 2)
        parser.parse_data_directories.assert_called_once_with(
            directories=[1, 13, 0], import_dllnames_only=True, forwarded_exports_only=True,
        )
        parser.close.assert_called_once_with()

    def test_missing_normal_delayed_or_forwarded_vc_imports_fail(self):
        for imports in (
            {"normal": (b"VCRUNTIME140_1.dll",)},
            {"delayed": (b"CONCRT140.dll",)},
            {"forwarded": (b"MSVCP140_ATOMIC_WAIT.function",)},
        ):
            with self.subTest(imports=imports):
                parser = self.imports(self.executable, **imports)
                with self.assertRaisesRegex(RuntimeError, "missing bundled Visual C\\+\\+ DLLs"):
                    validate_windows_runtime(self.runtime)
                self.assertTrue(parser.close.called)

    def test_a_transitive_vc_dependency_must_also_be_bundled(self):
        self.imports(self.executable, normal=(b"MSVCP140.dll",))
        runtime = self.bundle("MSVCP140.dll")
        self.imports(runtime, normal=(b"VCRUNTIME140.dll",))
        with self.assertRaisesRegex(RuntimeError, "VCRUNTIME140.dll"):
            validate_windows_runtime(self.runtime)

    def test_file_name_without_native_binary_does_not_satisfy_import(self):
        self.imports(self.executable, normal=(b"VCRUNTIME140.dll",))
        (self.internal / "VCRUNTIME140.dll").write_text("synthetic metadata", encoding="utf-8")
        with self.assertRaisesRegex(RuntimeError, "VCRUNTIME140.dll"):
            validate_windows_runtime(self.runtime)

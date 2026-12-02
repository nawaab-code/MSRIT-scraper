"""Freeze a native Python 3.12 CPU OCR runtime; this is not a cross compiler."""

import argparse
import importlib.metadata
import importlib.util
import platform
import re
import shutil
import struct
import subprocess
import sys
import sysconfig
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ARCHITECTURES = {"amd64": "x64", "x86_64": "x64", "arm64": "arm64", "aarch64": "arm64"}
MACH_O_MAGIC = {
    b"\xfe\xed\xfa\xce", b"\xce\xfa\xed\xfe", b"\xfe\xed\xfa\xcf", b"\xcf\xfa\xed\xfe",
    b"\xca\xfe\xba\xbe", b"\xbe\xba\xfe\xca", b"\xca\xfe\xba\xbf", b"\xbf\xba\xfe\xca",
}
VC_RUNTIME_DLL = re.compile(r"(?:vcruntime|msvcp|concrt)14[a-z0-9_]*\.dll", re.IGNORECASE)


def validate_windows_runtime(runtime):
    """Require imported VC runtime DLLs inside the bundle, never on the host."""
    # pefile is a Windows dependency of the pinned PyInstaller build package.
    # PyInstaller's VC include rules collect these DLLs even from System32;
    # this verifies the resulting bundle rather than trusting runner state.
    import pefile

    native_files = []
    for candidate in runtime.rglob("*"):
        if candidate.is_file():
            with candidate.open("rb") as stream:
                if stream.read(2) == b"MZ":
                    native_files.append(candidate)
    if not native_files:
        raise RuntimeError("No PE binaries were found in the Windows runtime.")
    bundled = {candidate.name.casefold() for candidate in native_files}
    required = set()
    missing = []
    for candidate in native_files:
        pe = pefile.PE(str(candidate), fast_load=True)
        try:
            pe.parse_data_directories(
                directories=[
                    pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_IMPORT"],
                    pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT"],
                    pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_EXPORT"],
                ],
                import_dllnames_only=True,
                forwarded_exports_only=True,
            )
            imports = [
                entry.dll.decode("ascii")
                for table in ("DIRECTORY_ENTRY_IMPORT", "DIRECTORY_ENTRY_DELAY_IMPORT")
                for entry in getattr(pe, table, [])
            ]
            exports = getattr(pe, "DIRECTORY_ENTRY_EXPORT", None)
            if exports is not None:
                imports.extend(
                    symbol.forwarder.decode("ascii").split(".", 1)[0] + ".dll"
                    for symbol in exports.symbols if symbol.forwarder is not None
                )
            for name in imports:
                if VC_RUNTIME_DLL.fullmatch(name):
                    required.add(name.casefold())
                    if name.casefold() not in bundled:
                        missing.append(f"{candidate.relative_to(runtime)} imports {name}")
        finally:
            pe.close()
    if missing:
        raise RuntimeError(
            "Windows runtime is missing bundled Visual C++ DLLs: " + "; ".join(sorted(missing))
            + ". The build host's installed VC runtime cannot satisfy this release check."
        )
    print(
        f"Verified bundled Visual C++ dependencies for {len(native_files)} PE binaries: "
        + (", ".join(sorted(required)) if required else "no VC14 imports")
    )


def validate_macos_runtime(runtime):
    """Reject a newer deployment target anywhere in the frozen native code."""
    checked = 0
    for candidate in runtime.rglob("*"):
        if not candidate.is_file():
            continue
        with candidate.open("rb") as stream:
            if stream.read(4) not in MACH_O_MAGIC:
                continue
        load_commands = subprocess.check_output(["otool", "-l", str(candidate)], text=True)
        legacy = False
        targets = []
        for line in load_commands.splitlines():
            fields = line.split()
            if len(fields) < 2:
                continue
            if fields[0] == "cmd":
                legacy = fields[1] == "LC_VERSION_MIN_MACOSX"
            elif fields[0] == "minos" or (legacy and fields[0] == "version"):
                target = tuple(int(part) for part in fields[1].split("."))
                targets.append((target + (0, 0, 0))[:3])
        if not targets:
            raise RuntimeError(f"Cannot establish macOS deployment target: {candidate.relative_to(runtime)}")
        if any(target > (13, 0, 0) for target in targets):
            raise RuntimeError(
                f"Bundled binary requires newer than macOS 13.0: {candidate.relative_to(runtime)}. "
                "Install macOS 13-compatible wheels and use a compatible build interpreter."
            )
        checked += 1
    if not checked:
        raise RuntimeError("No Mach-O binaries were found in the macOS runtime.")
    print(f"Verified macOS 13.0 deployment targets for {checked} bundled native binaries.")


def validate_build(arch):
    if sys.version_info[:2] != (3, 12):
        raise ValueError("Build with Python 3.12 and requirements-ocr-build.txt.")
    if ARCHITECTURES.get(platform.machine().lower()) != arch:
        raise ValueError("--arch must match the native Python interpreter architecture; cross builds are unsupported.")
    if struct.calcsize("P") != 8:
        raise ValueError("The runtime requires a 64-bit Python interpreter.")
    if platform.system() not in {"Darwin", "Linux", "Windows"}:
        raise ValueError("Unsupported operating system.")
    if importlib.metadata.version("pyinstaller") != "6.17.0":
        raise ValueError("Install the pinned requirements-ocr-build.txt first.")
    if importlib.metadata.version("ddddocr") != "1.6.1":
        raise ValueError("The runtime requires the pinned DdddOCR 1.6.1 models.")
    package = importlib.util.find_spec("ddddocr")
    if package is None or package.origin is None:
        raise ValueError("DdddOCR is missing.")
    for name in ("common.onnx", "common_old.onnx"):
        if not (Path(package.origin).parent / name).is_file():
            raise ValueError("Both DdddOCR default and beta model weights must be installed.")


def build(arch, out_dir):
    validate_build(arch)
    out_dir = Path(out_dir).resolve()
    # Spec/work files live outside the checkout and never enter the npm tarball.
    with tempfile.TemporaryDirectory(prefix="msrit-ocr-build-") as temporary:
        temporary = Path(temporary)
        spec = temporary / "msrit-ocr.spec"
        spec.write_text(
            "from PyInstaller.utils.hooks import collect_all, copy_metadata\n"
            "from importlib.metadata import distributions\n"
            "datas, binaries, hiddenimports = [], [], []\n"
            "for package in ('ddddocr', 'onnxruntime', 'numpy', 'PIL', 'cv2'):\n"
            "    data, binary, hidden = collect_all(package)\n"
            "    datas += data\n"
            "    binaries += binary\n"
            "    hiddenimports += hidden\n"
            # Detection is unused. The two recognition models remain at their
            # original package-relative paths, as expected by DdddOCR.
            "datas = [(src, dst) for src, dst in datas if not src.endswith('.onnx') "
            "or src.endswith(('common.onnx', 'common_old.onnx'))]\n"
            # Preserve dependency metadata and upstream licence files, including
            # packages discovered by PyInstaller's dependency hooks.
            "for distribution in distributions():\n"
            "    datas += copy_metadata(distribution.metadata['Name'])\n"
            "hiddenimports += ['uvicorn.logging', 'uvicorn.loops.asyncio', "
            "'uvicorn.protocols.http.h11_impl', 'uvicorn.lifespan.on']\n"
            f"a = Analysis([{str(ROOT / 'scripts' / 'ocr_runtime_entry.py')!r}], "
            f"pathex=[{str(ROOT)!r}], binaries=binaries, datas=datas, hiddenimports=hiddenimports)\n"
            "pyz = PYZ(a.pure)\n"
            "exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name='msrit-ocr', "
            "console=True, strip=False, upx=False, contents_directory='_internal')\n"
            "coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, name='msrit-ocr')\n",
            encoding="utf-8",
        )
        subprocess.run([
            sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean",
            "--distpath", str(out_dir), "--workpath", str(temporary / "work"), str(spec),
        ], cwd=ROOT, check=True)
    runtime = out_dir / "msrit-ocr"
    executable = runtime / ("msrit-ocr.exe" if sys.platform == "win32" else "msrit-ocr")
    if not executable.is_file():
        raise RuntimeError("The frozen executable was not produced.")
    for name in ("common.onnx", "common_old.onnx"):
        if not (runtime / "_internal" / "ddddocr" / name).is_file():
            raise RuntimeError("The frozen runtime is missing a recognition model.")
    licenses = runtime / "_internal" / "licenses"
    licenses.mkdir(exist_ok=True)
    for candidate in (
        Path(sys.base_prefix) / "LICENSE.txt",
        Path(sysconfig.get_path("stdlib")) / "LICENSE.txt",
    ):
        if candidate.is_file():
            shutil.copyfile(candidate, licenses / "Python-LICENSE.txt")
            break
    notices = [
        "MSRIT OCR runtime - third-party software",
        "",
        "DdddOCR 1.6.1 code and bundled common.onnx/common_old.onnx weights:",
        "https://github.com/sml2h3/ddddocr (upstream MIT licence).",
        "The project's PolyForm licence does not replace third-party licences.",
        "Dependency licence files are retained in _internal/*dist-info/.",
        "Python is distributed under the Python Software Foundation licence.",
        "https://docs.python.org/3.12/license.html",
        "",
        "Build-environment distributions (licence text in their metadata):",
    ]
    for distribution in sorted(importlib.metadata.distributions(), key=lambda item: item.metadata["Name"].lower()):
        notices.append(f"{distribution.metadata['Name']}=={distribution.version}")
    (runtime / "THIRD_PARTY_NOTICES.txt").write_text("\n".join(notices) + "\n", encoding="utf-8")
    if sys.platform == "darwin":
        validate_macos_runtime(runtime)
    elif sys.platform == "win32":
        validate_windows_runtime(runtime)
    print(f"Native {platform.system()} {arch} runtime: {runtime}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", default="dist/ocr-runtime")
    parser.add_argument("--arch", required=True, choices=("x64", "arm64"))
    args = parser.parse_args()
    try:
        build(args.arch, args.out_dir)
    except (ValueError, importlib.metadata.PackageNotFoundError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()

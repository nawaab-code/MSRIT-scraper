"""Freeze a native Python 3.12 CPU OCR runtime; this is not a cross compiler."""

import argparse
import importlib.metadata
import importlib.util
import platform
import shutil
import struct
import subprocess
import sys
import sysconfig
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ARCHITECTURES = {"amd64": "x64", "x86_64": "x64", "arm64": "arm64", "aarch64": "arm64"}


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

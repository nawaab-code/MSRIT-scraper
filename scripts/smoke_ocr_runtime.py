"""Start and exercise an actual frozen runtime; never run OCR via source Python."""

import argparse
import base64
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
from io import BytesIO
from pathlib import Path
from urllib.error import URLError
from urllib.request import ProxyHandler, Request, build_opener
from uuid import uuid4

from PIL import Image, ImageDraw, ImageFont

HTTP = build_opener(ProxyHandler({}))


def free_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def request_json(url, payload=None):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = Request(url, data=data, headers={"Content-Type": "application/json"})
    with HTTP.open(request, timeout=10) as response:
        if response.status != 200 or response.headers.get_content_type() != "application/json":
            raise RuntimeError("The frozen runtime returned an invalid HTTP response.")
        if response.headers.get("Cache-Control") != "no-store":
            raise RuntimeError("The frozen runtime omitted no-store.")
        return json.loads(response.read(4097))


def wait_ready(process, base_url, identity, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("The frozen runtime exited before becoming ready.")
        try:
            health = request_json(base_url + "/healthz")
        except (OSError, URLError):
            time.sleep(0.1)
            continue
        if health != {
            "status": "ok", "service": "msrit-ocr", "protocol_version": 1,
            "instance_id": identity,
        }:
            raise RuntimeError("Readiness answered with the wrong runtime identity or protocol.")
        return
    raise RuntimeError("The frozen runtime did not become ready before the deadline.")


def image_payload(code, size=32):
    image = Image.new("RGB", (180, 64), "white")
    if code:
        draw = ImageDraw.Draw(image)
        # Pillow supplies this font; the test needs no machine-specific fonts.
        font = ImageFont.load_default(size=size)
        draw.text((26, 10), code, fill="black", font=font)
    with BytesIO() as stream:
        image.save(stream, format="PNG")
        return {"image": base64.b64encode(stream.getvalue()).decode("ascii"), "mime": "image/png"}


def runtime_environment():
    environment = os.environ.copy()
    for name in (
        "PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV", "CONDA_PREFIX",
        "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH",
    ):
        environment.pop(name, None)
    # No Python, pip or other tools may be found by the frozen worker. The
    # smoke harness uses Python only to draw fixtures and make HTTP requests.
    environment["PATH"] = ""
    environment["PYINSTALLER_RESET_ENVIRONMENT"] = "1"
    return environment


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)
            raise RuntimeError("The frozen runtime did not stop within 15 seconds.") from None


def start(executable, directory, log, parent_pid):
    port, identity = free_port(), str(uuid4())
    process = subprocess.Popen([
        str(executable), "--port", str(port), "--instance-id", identity,
        "--parent-pid", str(parent_pid),
    ], cwd=directory, env=runtime_environment(), stdout=log, stderr=subprocess.STDOUT)
    return process, f"http://127.0.0.1:{port}", identity


def smoke(runtime_dir, readiness_timeout=90, check_parent_exit=False):
    runtime_dir = Path(runtime_dir).resolve()
    executable = runtime_dir / ("msrit-ocr.exe" if sys.platform == "win32" else "msrit-ocr")
    if not executable.is_file() or not (runtime_dir / "_internal").is_dir():
        raise ValueError("Pass the onedir runtime directory containing msrit-ocr and _internal.")
    with tempfile.TemporaryDirectory(prefix="msrit-ocr-smoke-") as directory:
        with (Path(directory) / "runtime.log").open("wb") as log:
            process, base_url, identity = start(executable, directory, log, os.getpid())
            try:
                wait_ready(process, base_url, identity, readiness_timeout)
                exact, total = 0, 0
                for code in ("AB12C", "12345", "ABCDE", "A123B", "M7N8P"):
                    answer = request_json(base_url + "/v1/ocr", image_payload(code))
                    if answer not in ({"code": code}, {"code": None}):
                        raise RuntimeError("The frozen runtime returned a wrong synthetic code.")
                    exact += answer == {"code": code}
                    total += 1
                if exact == 0:
                    raise RuntimeError("The frozen runtime abstained on every synthetic code.")
                if request_json(base_url + "/v1/ocr", image_payload("")) != {"code": None}:
                    raise RuntimeError("The frozen runtime did not abstain on the blank synthetic image.")
            finally:
                stop(process)
            if check_parent_exit:
                # This Python process is only the disposable managing-parent
                # fixture. The OCR child still runs with an empty PATH.
                parent = subprocess.Popen([sys.executable, "-I", "-S", "-c", "import time; time.sleep(180)"])
                worker = None
                try:
                    worker, base_url, identity = start(executable, directory, log, parent.pid)
                    wait_ready(worker, base_url, identity, readiness_timeout)
                    stop(parent)
                    try:
                        worker.wait(timeout=15)
                    except subprocess.TimeoutExpired:
                        raise RuntimeError("The frozen worker survived its managing parent.") from None
                finally:
                    stop(parent)
                    if worker is not None:
                        stop(worker)
    print(f"Frozen OCR smoke passed: {exact}/{total} exact, zero wrong, blank abstained; shutdown passed."
          + (" Parent exit passed." if check_parent_exit else ""))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runtime_dir")
    parser.add_argument("--readiness-timeout", type=float, default=90)
    parser.add_argument("--check-parent-exit", action="store_true")
    args = parser.parse_args()
    smoke(args.runtime_dir, args.readiness_timeout, args.check_parent_exit)


if __name__ == "__main__":
    main()

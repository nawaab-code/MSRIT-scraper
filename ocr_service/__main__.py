"""Run the loopback OCR worker, either from source or as a frozen executable."""

import argparse
import asyncio
import ctypes
import os
import sys
from uuid import UUID

import uvicorn

from .app import create_app


def instance_id(value):
    try:
        return str(UUID(value))
    except (ValueError, AttributeError):
        raise argparse.ArgumentTypeError("instance ID must be a UUID") from None


def port_number(value):
    try:
        port = int(value)
        if 1 <= port <= 65535:
            return port
    except ValueError:
        pass
    raise argparse.ArgumentTypeError("port must be between 1 and 65535")


def parent_pid(value):
    try:
        pid = int(value)
        if 0 < pid != os.getpid():
            return pid
    except ValueError:
        pass
    raise argparse.ArgumentTypeError("parent PID must identify another process with a positive PID")


class ParentProcess:
    """Keep a Windows process handle, or check the Unix PID, until shutdown."""

    def __init__(self, pid):
        self.pid = pid
        self.handle = None
        if sys.platform == "win32":
            from ctypes import wintypes

            self.kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            self.kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            self.kernel32.OpenProcess.restype = wintypes.HANDLE
            self.kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
            self.kernel32.WaitForSingleObject.restype = wintypes.DWORD
            self.kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
            self.kernel32.CloseHandle.restype = wintypes.BOOL
            self.handle = self.kernel32.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE

    def alive(self):
        if sys.platform == "win32":
            return bool(self.handle) and self.kernel32.WaitForSingleObject(self.handle, 0) == 0x102
        try:
            os.kill(self.pid, 0)
            return True
        except ProcessLookupError:
            return False
        except PermissionError:
            return True

    def close(self):
        if self.handle:
            self.kernel32.CloseHandle(self.handle)
            self.handle = None


async def watch_parent(server, parent, interval=0.5):
    while not server.should_exit:
        if not parent.alive():
            server.should_exit = True
            return
        await asyncio.sleep(interval)


async def serve(server, parent=None):
    watcher = asyncio.create_task(watch_parent(server, parent)) if parent else None
    try:
        if parent is None or parent.alive():
            await server.serve()
    finally:
        if watcher is not None:
            watcher.cancel()
            try:
                await watcher
            except asyncio.CancelledError:
                pass
        if parent is not None:
            parent.close()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=port_number, default=8765)
    parser.add_argument("--instance-id", type=instance_id)
    parser.add_argument("--parent-pid", type=parent_pid)
    args = parser.parse_args(argv)
    config = uvicorn.Config(
        create_app(instance_id=args.instance_id), host="127.0.0.1", port=args.port,
        loop="asyncio", http="h11", ws="none", lifespan="on", workers=1,
        access_log=False, proxy_headers=False, server_header=False,
        limit_concurrency=32, timeout_keep_alive=3, timeout_graceful_shutdown=8,
    )
    parent = ParentProcess(args.parent_pid) if args.parent_pid is not None else None
    asyncio.run(serve(uvicorn.Server(config), parent))


if __name__ == "__main__":
    main()

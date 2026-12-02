import argparse
import asyncio
import os
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from ocr_service.__main__ import ParentProcess, instance_id, main, parent_pid, port_number, serve, watch_parent


class ArgumentsTest(unittest.TestCase):
    def test_uuid_port_and_parent_are_validated(self):
        identity = "abcdef01-2345-4678-8abc-1234567890ab"
        self.assertEqual(instance_id(identity.upper()), identity)
        self.assertEqual(port_number("8765"), 8765)
        self.assertEqual(parent_pid("999999"), 999999)
        for function, values in (
            (instance_id, ("synthetic", "")),
            (port_number, ("0", "65536", "abc")),
            (parent_pid, ("0", "-1", str(os.getpid()), "abc")),
        ):
            for value in values:
                with self.subTest(value=value), self.assertRaises(argparse.ArgumentTypeError):
                    function(value)

    def test_cli_is_loopback_and_disables_access_logging(self):
        with patch("ocr_service.__main__.uvicorn.Config") as config, \
                patch("ocr_service.__main__.uvicorn.Server") as server, \
                patch("ocr_service.__main__.asyncio.run") as run, \
                patch("ocr_service.__main__.serve", new=Mock(return_value=object())) as serving:
            main(["--port", "23456"])
        self.assertEqual(config.call_args.kwargs["host"], "127.0.0.1")
        self.assertEqual(config.call_args.kwargs["port"], 23456)
        self.assertFalse(config.call_args.kwargs["access_log"])
        self.assertFalse(config.call_args.kwargs["proxy_headers"])
        serving.assert_called_once_with(server.return_value, None)
        run.assert_called_once_with(serving.return_value)

    @unittest.skipIf(os.name == "nt", "Unix PID checks; Windows uses a retained process handle")
    def test_unix_parent_liveness_and_permission_error(self):
        parent = ParentProcess(os.getpid())
        self.assertTrue(parent.alive())
        with patch("ocr_service.__main__.os.kill", side_effect=ProcessLookupError):
            self.assertFalse(parent.alive())
        with patch("ocr_service.__main__.os.kill", side_effect=PermissionError):
            self.assertTrue(parent.alive())
        parent.close()


class LifecycleTest(unittest.IsolatedAsyncioTestCase):
    async def test_parent_death_requests_graceful_exit(self):
        parent = Mock()
        parent.alive.side_effect = [True, False]
        server = SimpleNamespace(should_exit=False)
        await asyncio.wait_for(watch_parent(server, parent, interval=0), timeout=1)
        self.assertTrue(server.should_exit)
        self.assertEqual(parent.alive.call_count, 2)

    async def test_worker_without_parent_runs_to_completion(self):
        server = SimpleNamespace(serve=AsyncMock())
        await serve(server)
        server.serve.assert_awaited_once_with()

    async def test_worker_does_not_start_when_parent_already_exited(self):
        parent = Mock()
        parent.alive.return_value = False
        server = SimpleNamespace(serve=AsyncMock(), should_exit=False)
        await serve(server, parent)
        server.serve.assert_not_awaited()
        parent.close.assert_called_once_with()

    async def test_shutdown_cancels_watcher_and_closes_parent_handle(self):
        parent = Mock()
        parent.alive.return_value = True
        server = SimpleNamespace(serve=AsyncMock(), should_exit=False)
        with patch("ocr_service.__main__.watch_parent", new_callable=AsyncMock) as watcher:
            await serve(server, parent)
        parent.close.assert_called_once_with()
        self.assertTrue(all(task.done() for task in asyncio.all_tasks() if task is not asyncio.current_task()))

    async def test_server_failure_closes_parent_handle(self):
        parent = Mock()
        parent.alive.return_value = True
        server = SimpleNamespace(serve=AsyncMock(side_effect=RuntimeError("synthetic")), should_exit=False)
        with self.assertRaises(RuntimeError):
            await serve(server, parent)
        parent.close.assert_called_once_with()

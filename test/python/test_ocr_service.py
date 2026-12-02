import asyncio
import base64
import unittest
from io import BytesIO
from threading import Event
from unittest.mock import Mock, patch

import httpx
from PIL import Image

from ocr_service.app import MAX_BODY_BYTES, MAX_IMAGE_BYTES, create_app
from ocr_service.recognition import InvalidImage


def synthetic_image():
    with BytesIO() as stream:
        Image.new("RGB", (160, 56), "white").save(stream, format="PNG")
        return stream.getvalue()


IMAGE = synthetic_image()
PAYLOAD = {"image": base64.b64encode(IMAGE).decode("ascii"), "mime": "image/png"}
PATH = "/v1/ocr"


class HttpApiTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.recognizer = Mock()
        self.recognizer.recognize.return_value = "A0B23"
        self.app = create_app(lambda: self.recognizer)
        self.client = await self.enterAsyncContext(
            httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://127.0.0.1")
        )
        # Without the successful model warmup the health endpoint is unavailable.
        self.assertEqual((await self.client.get("/healthz")).status_code, 503)
        await self.enterAsyncContext(self.app.router.lifespan_context(self.app))

    async def test_health_and_successful_recognition(self):
        self.recognizer.warmup.assert_called_once_with()
        health = await self.client.get("/healthz")
        self.assertEqual(health.status_code, 200)
        self.assertEqual(health.json(), {
            "status": "ok", "service": "msrit-ocr", "protocol_version": 1,
            "instance_id": None,
        })
        response = await self.client.post(PATH, json=PAYLOAD)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(response.json(), {"code": "A0B23"})
        self.recognizer.recognize.assert_called_once_with(IMAGE, "image/png")

    async def test_readiness_identifies_the_managed_instance(self):
        identity = "abcdef01-2345-4678-8abc-1234567890ab"
        app = create_app(lambda: self.recognizer, instance_id=identity)
        async with app.router.lifespan_context(app):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1") as client:
                self.assertEqual((await client.get("/healthz")).json()["instance_id"], identity)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1") as client:
            self.assertEqual((await client.get("/healthz")).status_code, 503)

    async def test_readiness_waits_for_model_warmup(self):
        started, release = Event(), Event()

        def warmup():
            started.set()
            if not release.wait(timeout=5):
                raise RuntimeError("Synthetic warmup timed out")

        recognizer = Mock(warmup=Mock(side_effect=warmup))
        app = create_app(lambda: recognizer)
        context = app.router.lifespan_context(app)
        starting = asyncio.create_task(context.__aenter__())
        try:
            self.assertTrue(await asyncio.to_thread(started.wait, 4))
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1") as client:
                self.assertEqual((await client.get("/healthz")).status_code, 503)
                release.set()
                await starting
                self.assertEqual((await client.get("/healthz")).status_code, 200)
        finally:
            release.set()
            await starting
            await context.__aexit__(None, None, None)

    async def test_abstention_is_success_without_a_code(self):
        self.recognizer.recognize.return_value = None
        response = await self.client.post(PATH, json=PAYLOAD)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"code": None})

    async def test_invalid_input_is_sanitized(self):
        for payload in (
            {},
            {"image": "***", "mime": "image/png"},
            {"image": PAYLOAD["image"], "mime": "image/gif"},
            {"image": PAYLOAD["image"], "mime": ["image/png"]},
            {**PAYLOAD, "extra": "synthetic"},
            [PAYLOAD],
        ):
            with self.subTest(payload=payload):
                response = await self.client.post(PATH, json=payload)
                self.assertEqual(response.status_code, 400)
                self.assertEqual(response.json(), {"error": "invalid_request"})
        self.recognizer.recognize.assert_not_called()

    async def test_unsupported_content_type_or_content_encoding_is_rejected(self):
        for headers in (
            {"Content-Type": "text/plain"},
            {"Content-Encoding": "gzip", "Content-Type": "application/json"},
        ):
            response = await self.client.post(PATH, content=b"synthetic", headers=headers)
            self.assertEqual(response.status_code, 415)
        self.recognizer.recognize.assert_not_called()

    async def test_decoded_image_and_body_limits_and_streaming_limit(self):
        encoded = base64.b64encode(b"x" * (MAX_IMAGE_BYTES + 1)).decode("ascii")
        payload = {"image": encoded, "mime": "image/png"}
        self.assertEqual((await self.client.post(PATH, json=payload)).status_code, 413)

        headers = {"Content-Type": "application/json"}
        content = b"x" * MAX_BODY_BYTES
        self.assertEqual((await self.client.post(PATH, content=content + b"x", headers=headers)).status_code, 413)

        async def chunks():
            yield content
            yield b"x"

        self.assertEqual((await self.client.post(PATH, content=chunks(), headers=headers)).status_code, 413)
        self.recognizer.recognize.assert_not_called()

    async def test_decode_and_inference_errors_do_not_echo_details(self):
        for error, status, code in (
            (InvalidImage("synthetic sensitive text"), 400, "invalid_image"),
            (RuntimeError("synthetic sensitive text"), 500, "inference_failed"),
        ):
            with self.subTest(status=status):
                self.recognizer.recognize.side_effect = error
                response = await self.client.post(PATH, json=PAYLOAD)
                self.assertEqual(response.status_code, status)
                self.assertEqual(response.json(), {"error": code})

    async def test_stalled_request_times_out_and_releases_slot(self):
        async def body():
            yield b"{"
            await asyncio.Future()

        with patch("ocr_service.app.BODY_TIMEOUT_SECONDS", 0.05):
            response = await self.client.post(PATH, content=body(), headers={"Content-Type": "application/json"})
        self.assertEqual(response.status_code, 408)
        self.assertEqual(response.json(), {"error": "request_timeout"})
        self.recognizer.recognize.assert_not_called()
        self.assertEqual((await self.client.post(PATH, json=PAYLOAD)).status_code, 200)

    def block_worker(self):
        running = asyncio.Event()
        release = Event()
        loop = asyncio.get_running_loop()

        def recognize(_image, _mime):
            loop.call_soon_threadsafe(running.set)
            if not release.wait(timeout=5):
                raise RuntimeError("Synthetic test worker timed out")
            return "A0B23"

        self.recognizer.recognize.side_effect = recognize
        return running, release

    async def test_concurrent_request_is_rejected_while_worker_is_running(self):
        running, release = self.block_worker()
        current = asyncio.create_task(self.client.post(PATH, json=PAYLOAD))
        try:
            await asyncio.wait_for(running.wait(), timeout=4)
            response = await self.client.post(PATH, json=PAYLOAD)
            self.assertEqual(response.status_code, 503)
            self.assertEqual(response.json(), {"error": "busy"})
            self.assertEqual((await self.client.get("/healthz")).status_code, 200)
            self.recognizer.recognize.assert_called_once()
        finally:
            release.set()
            self.assertEqual((await current).status_code, 200)
        self.assertEqual((await self.client.post(PATH, json=PAYLOAD)).status_code, 200)

    async def test_inference_deadline_retains_slot_until_the_thread_finishes(self):
        running, release = self.block_worker()
        try:
            with patch("ocr_service.app.INFERENCE_TIMEOUT_SECONDS", 0.05):
                response = await self.client.post(PATH, json=PAYLOAD)
            self.assertTrue(running.is_set())
            self.assertEqual(response.status_code, 504)
            self.assertEqual(response.json(), {"error": "inference_timeout"})
            self.assertEqual((await self.client.post(PATH, json=PAYLOAD)).status_code, 503)
        finally:
            release.set()
        # Wait for the background thread's completion callback before retrying.
        await asyncio.wait_for(self.app.state.slot.acquire(), timeout=4)
        self.app.state.slot.release()
        self.assertEqual((await self.client.post(PATH, json=PAYLOAD)).status_code, 200)

    async def test_cancellation_retains_slot_until_the_thread_finishes(self):
        running, release = self.block_worker()
        current = asyncio.create_task(self.client.post(PATH, json=PAYLOAD))
        try:
            await asyncio.wait_for(running.wait(), timeout=4)
            current.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await current
            self.assertEqual((await self.client.post(PATH, json=PAYLOAD)).status_code, 503)
        finally:
            release.set()
        await asyncio.wait_for(self.app.state.slot.acquire(), timeout=4)
        self.app.state.slot.release()
        self.assertEqual((await self.client.post(PATH, json=PAYLOAD)).status_code, 200)

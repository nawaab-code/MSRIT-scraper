"""A bounded HTTP API for a single warmed OCR model pair."""

import asyncio
import base64
import json
from contextlib import asynccontextmanager

from starlette.applications import Starlette
from starlette.exceptions import HTTPException
from starlette.requests import ClientDisconnect, Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from .recognition import DdddRecognizer, IMAGE_FORMATS, InvalidImage

MAX_IMAGE_BYTES = 256 * 1024
MAX_ENCODED_IMAGE_CHARS = 4 * ((MAX_IMAGE_BYTES + 2) // 3)
MAX_BODY_BYTES = MAX_ENCODED_IMAGE_CHARS + 256
BODY_TIMEOUT_SECONDS = 3
INFERENCE_TIMEOUT_SECONDS = 6
NO_STORE = {"Cache-Control": "no-store"}


def error_response(status: int, code: str) -> JSONResponse:
    return JSONResponse({"error": code}, status_code=status, headers=NO_STORE)


async def read_body(request: Request) -> bytes:
    length = request.headers.get("content-length")
    if length is not None and int(length) > MAX_BODY_BYTES:
        raise HTTPException(413, "payload_too_large")
    body = bytearray()
    async with asyncio.timeout(BODY_TIMEOUT_SECONDS):
        async for chunk in request.stream():
            if len(body) + len(chunk) > MAX_BODY_BYTES:
                raise HTTPException(413, "payload_too_large")
            body.extend(chunk)
    return bytes(body)


def decode_payload(body: bytes) -> tuple[bytes, str]:
    value = json.loads(body.decode("utf-8"))
    if not isinstance(value, dict) or value.keys() != {"image", "mime"}:
        raise ValueError
    image, mime = value["image"], value["mime"]
    if not isinstance(image, str) or not image or not isinstance(mime, str) or mime not in IMAGE_FORMATS:
        raise ValueError
    if len(image) > MAX_ENCODED_IMAGE_CHARS:
        raise HTTPException(413, "payload_too_large")
    decoded = base64.b64decode(image, validate=True)
    if len(decoded) > MAX_IMAGE_BYTES:
        raise HTTPException(413, "payload_too_large")
    if not decoded:
        raise ValueError
    return decoded, mime


def create_app(recognizer_factory=DdddRecognizer, *, instance_id=None) -> Starlette:
    @asynccontextmanager
    async def lifespan(app: Starlette):
        recognizer = recognizer_factory()
        await asyncio.to_thread(recognizer.warmup)
        app.state.recognizer = recognizer
        app.state.slot = asyncio.Semaphore(1)
        try:
            yield
        finally:
            app.state.recognizer = None

    async def health(request: Request) -> JSONResponse:
        if getattr(request.app.state, "recognizer", None) is None:
            return error_response(503, "unavailable")
        return JSONResponse({
            "status": "ok", "service": "msrit-ocr", "protocol_version": 1,
            "instance_id": instance_id,
        }, headers=NO_STORE)

    async def ocr(request: Request) -> JSONResponse:
        recognizer = getattr(request.app.state, "recognizer", None)
        if recognizer is None:
            return error_response(503, "unavailable")
        content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
        encoding = request.headers.get("content-encoding", "identity").strip().lower()
        if content_type != "application/json" or encoding != "identity":
            return error_response(415, "unsupported_media_type")

        slot = request.app.state.slot
        # There is no await between the capacity check and taking the free slot.
        if slot.locked():
            return error_response(503, "busy")
        await slot.acquire()

        def finish_inference(task: asyncio.Task) -> None:
            # Timeout and cancellation leave the CPU work running. Keep the
            # slot until the worker exits and consume any unobserved exception.
            slot.release()
            if not task.cancelled():
                task.exception()

        inference = None
        try:
            try:
                image, mime = decode_payload(await read_body(request))
            except HTTPException as error:
                return error_response(error.status_code, error.detail)
            except TimeoutError:
                return error_response(408, "request_timeout")
            except (ValueError, RecursionError, ClientDisconnect):
                return error_response(400, "invalid_request")

            inference = asyncio.create_task(asyncio.to_thread(recognizer.recognize, image, mime))
            inference.add_done_callback(finish_inference)
            try:
                code = await asyncio.wait_for(asyncio.shield(inference), INFERENCE_TIMEOUT_SECONDS)
            except InvalidImage:
                return error_response(400, "invalid_image")
            except TimeoutError:
                return error_response(504, "inference_timeout")
            except Exception:
                return error_response(500, "inference_failed")
            return JSONResponse({"code": code}, headers=NO_STORE)
        finally:
            if inference is None:
                slot.release()

    app = Starlette(
        routes=[Route("/healthz", health), Route("/v1/ocr", ocr, methods=["POST"])],
        lifespan=lifespan,
    )
    app.router.redirect_slashes = False
    return app


app = create_app()

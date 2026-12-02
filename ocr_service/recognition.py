"""Read a five-character code with two DdddOCR models and two views."""

import re
import warnings
from io import BytesIO
from threading import Lock

from PIL import Image

MIN_CROP_CONFIDENCE = 0.95
MAX_IMAGE_PIXELS = 1_000_000
MAX_IMAGE_SIDE = 4096
IMAGE_FORMATS = {"image/jpeg": "JPEG", "image/png": "PNG"}
TEXT_PATTERN = re.compile(r"[A-Za-z0-9]{5}")


class InvalidImage(ValueError):
    """The image could not be decoded within the supported format and size."""


def decode_image(image: bytes, mime: str) -> tuple[Image.Image, bool]:
    image_format = IMAGE_FORMATS.get(mime)
    if image_format is None:
        raise InvalidImage
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(BytesIO(image), formats=[image_format]) as decoded:
                width, height = decoded.size
                if (
                    not 0 < width * height <= MAX_IMAGE_PIXELS
                    or max(width, height) > MAX_IMAGE_SIDE
                    # DdddOCR scales to a fixed height and preserves the aspect ratio.
                    or not 0.5 <= width / height <= 32
                    or getattr(decoded, "n_frames", 1) != 1
                ):
                    raise InvalidImage
                decoded.load()
                if "A" in decoded.getbands() or "transparency" in decoded.info:
                    rgba = decoded.convert("RGBA")
                    background = Image.new("RGBA", decoded.size, "white")
                    return Image.alpha_composite(background, rgba).convert("RGB"), True
                return decoded.convert("RGB"), False
    except (
        Image.DecompressionBombError,
        Image.DecompressionBombWarning,
        OSError,
        SyntaxError,
    ):
        raise InvalidImage from None


def png(image: Image.Image) -> bytes:
    with BytesIO() as stream:
        image.save(stream, format="PNG")
        return stream.getvalue()


def result_code(result: object) -> str | None:
    text = result.get("text") if isinstance(result, dict) else None
    if isinstance(text, str) and TEXT_PATTERN.fullmatch(text.strip()):
        return text.strip().upper()
    return None


def confident(result: object) -> bool:
    score = result.get("confidence") if isinstance(result, dict) else None
    try:
        return MIN_CROP_CONFIDENCE <= float(score) <= 1.0
    except (TypeError, ValueError, OverflowError):
        return False


class DdddRecognizer:
    def __init__(self):
        self._models = None
        self._lock = Lock()

    def _predict(self, image: bytes) -> tuple[object, object]:
        with self._lock:
            if self._models is None:
                from ddddocr import DdddOcr

                self._models = (
                    DdddOcr(show_ad=False, use_gpu=False, beta=False),
                    DdddOcr(show_ad=False, use_gpu=False, beta=True),
                )
            default, beta = self._models
            return (
                default.classification(image, probability=True),
                beta.classification(image, probability=True),
            )

    def warmup(self) -> None:
        self._predict(png(Image.new("RGB", (160, 56), "white")))

    def recognize(self, image: bytes, mime: str) -> str | None:
        pixels, transparent = decode_image(image, mime)
        default, beta = self._predict(png(pixels) if transparent else image)
        code = result_code(default)
        if code is None or code != result_code(beta):
            return None

        width, height = pixels.size
        x_margin, y_margin = round(width * 0.045), round(height * 0.12)
        crop = pixels.crop((x_margin, y_margin, width - x_margin, height - y_margin))
        default, beta = self._predict(png(crop))
        if any(result_code(result) != code or not confident(result) for result in (default, beta)):
            return None
        return code

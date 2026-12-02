import sys
import unittest
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import Mock, call, patch

from PIL import Image

from ocr_service.recognition import DdddRecognizer, InvalidImage


def encode(image, image_format="PNG"):
    with BytesIO() as stream:
        image.save(stream, format=image_format)
        return stream.getvalue()


def prediction(text="a0b23", confidence=1.0):
    return {"text": text, "confidence": confidence}


class RecognitionTest(unittest.TestCase):
    def setUp(self):
        self.default = Mock()
        self.beta = Mock()
        for model in (self.default, self.beta):
            model.classification.return_value = prediction()
        self.factory = Mock(side_effect=[self.default, self.beta])
        self.enterContext(
            patch.dict(sys.modules, {"ddddocr": SimpleNamespace(DdddOcr=self.factory)})
        )
        self.recognizer = DdddRecognizer()
        self.pixels = Image.new("RGB", (160, 56), "lightgrey")
        self.image = encode(self.pixels)

    def test_warmup_loads_both_cpu_models_and_crop_has_expected_geometry(self):
        self.recognizer.warmup()
        self.pixels.putpixel((7, 7), (0, 0, 0))
        image = encode(self.pixels)
        self.assertEqual(self.recognizer.recognize(image, "image/png"), "A0B23")
        self.assertEqual(
            self.factory.call_args_list,
            [
                call(show_ad=False, use_gpu=False, beta=False),
                call(show_ad=False, use_gpu=False, beta=True),
            ],
        )
        for model in (self.default, self.beta):
            warmup, original, crop = model.classification.call_args_list
            self.assertEqual(original, call(image, probability=True))
            self.assertEqual(warmup.kwargs, {"probability": True})
            self.assertEqual(crop.kwargs, {"probability": True})
            with Image.open(BytesIO(warmup.args[0])) as warmup_pixels:
                self.assertEqual(warmup_pixels.getpixel((0, 0)), (255, 255, 255))
            with Image.open(BytesIO(crop.args[0])) as crop_pixels:
                self.assertEqual(crop_pixels.size, (146, 42))
                self.assertEqual(crop_pixels.getpixel((0, 0)), (0, 0, 0))
                self.assertEqual(crop_pixels.getpixel((1, 0)), self.pixels.getpixel((8, 7)))

    def test_jpeg_original_and_confidence_threshold_only_on_crop(self):
        self.default.classification.side_effect = [prediction(" A0b23 ", 0.2), prediction(confidence=0.95)]
        self.beta.classification.side_effect = [prediction(confidence=0.3), prediction("A0B23", 0.95)]
        image = encode(self.pixels, "JPEG")
        self.assertEqual(self.recognizer.recognize(image, "image/jpeg"), "A0B23")
        self.assertEqual(self.default.classification.call_args_list[0], call(image, probability=True))

    def test_abstains_when_either_crop_disagrees_or_confidence_is_low_or_invalid(self):
        for model, other in ((self.default, self.beta), (self.beta, self.default)):
            for crop in (
                prediction("OTHER"),
                prediction(confidence=0.9499),
                prediction(confidence=None),
                prediction(confidence=float("nan")),
                prediction(confidence=float("inf")),
                prediction(confidence=1.1),
            ):
                with self.subTest(crop=crop):
                    model.classification.side_effect = [prediction(), crop]
                    other.classification.side_effect = [prediction(), prediction()]
                    self.assertIsNone(self.recognizer.recognize(self.image, "image/png"))

    def test_disagreeing_or_invalid_original_abstains_before_the_crop(self):
        for text in ("OTHER", "shorter", "A0B2!", "Ａ0B23", "A0B2é", "", None):
            with self.subTest(text=text):
                self.beta.classification.return_value = prediction(text)
                self.default.classification.reset_mock()
                self.assertIsNone(self.recognizer.recognize(self.image, "image/png"))
                self.default.classification.assert_called_once_with(self.image, probability=True)

    def test_flattens_transparency_on_white(self):
        pixels = Image.new("RGBA", (160, 56), (0, 0, 0, 0))
        self.assertEqual(self.recognizer.recognize(encode(pixels), "image/png"), "A0B23")
        for prediction_call in self.default.classification.call_args_list:
            with Image.open(BytesIO(prediction_call.args[0])) as view:
                self.assertEqual(view.mode, "RGB")
                self.assertEqual(view.getpixel((0, 0)), (255, 255, 255))

    def test_rejects_malformed_mismatched_and_oversized_images_before_model_use(self):
        with BytesIO() as stream:
            other_frame = Image.new("RGB", self.pixels.size, "black")
            self.pixels.save(stream, format="PNG", save_all=True, append_images=[other_frame])
            animated = stream.getvalue()
        for image, mime in (
            (b"synthetic invalid image", "image/png"),
            (self.image[:32], "image/png"),
            (self.image, "image/jpeg"),
            (self.image, "image/gif"),
            (encode(Image.new("RGB", (1024, 1024))), "image/png"),
            (encode(Image.new("RGB", (4097, 160))), "image/png"),
            (encode(Image.new("RGB", (200, 1))), "image/png"),
            (animated, "image/png"),
        ):
            with self.subTest(mime=mime, size=len(image)):
                with self.assertRaises(InvalidImage):
                    self.recognizer.recognize(image, mime)
        self.factory.assert_not_called()

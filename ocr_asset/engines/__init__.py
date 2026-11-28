"""
OCR engine backends for ocr_asset.
"""

from ocr_asset.engines.base import OCREngine
from ocr_asset.engines.apple_vision import AppleVisionEngine, HAS_APPLE_VISION
from ocr_asset.engines.rapidocr import RapidOCREngine, HAS_RAPIDOCR

__all__ = [
    "OCREngine",
    "AppleVisionEngine",
    "RapidOCREngine",
    "HAS_APPLE_VISION",
    "HAS_RAPIDOCR",
]

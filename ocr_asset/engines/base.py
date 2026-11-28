"""
Abstract base interface for OCR backends in ocr_asset.
"""

from abc import ABC, abstractmethod
from typing import Any, Dict, List, Optional, Tuple
import cv2
import numpy as np


class OCREngine(ABC):
    """Unified OCR backend interface returning standardized bounding-box observations."""

    name: str = "base"

    @classmethod
    @abstractmethod
    def is_available(cls) -> bool:
        """Return True if this OCR backend can run on the current machine."""
        raise NotImplementedError

    @abstractmethod
    def recognize_image(
        self,
        img: np.ndarray,
        langs: Optional[List[str]] = None,
        level: int = 0,
    ) -> List[Dict[str, Any]]:
        """
        Run OCR on an in-memory BGR numpy image.

        Returns a list of dicts:
            {
                "text": str,
                "box": (x, y, bw, bh),   # pixel coordinates (top-left origin)
                "rel_x": float,          # [0..1]
                "rel_y": float,          # [0..1]
                "rel_w": float,          # [0..1]
                "rel_h": float,          # [0..1]
                "confidence": float,     # [0..1]
            }
        """
        raise NotImplementedError

    def recognize_file(
        self,
        img_path: str,
        langs: Optional[List[str]] = None,
        level: int = 0,
        dims: Optional[Tuple[int, int]] = None,
    ) -> List[Dict[str, Any]]:
        """Run OCR on an image file path. Subclasses may override for zero-copy file loading."""
        img = cv2.imread(img_path)
        if img is None:
            return []
        return self.recognize_image(img, langs=langs, level=level)

    def recognize_lines(
        self,
        crop: np.ndarray,
        langs: Optional[List[str]] = None,
        level: int = 0,
    ) -> List[str]:
        """Run OCR on a cropped region and return recognized text lines in reading order."""
        if crop is None or crop.size == 0:
            return []
        prepared = self._prepare_crop(crop)
        obs = self.recognize_image(prepared, langs=langs, level=level)
        return [o["text"] for o in obs if o.get("text")]

    @staticmethod
    def _prepare_crop(crop: np.ndarray) -> np.ndarray:
        """Pad and upscale tiny crops so neural OCR does not clip edge glyphs."""
        h, w = crop.shape[:2]
        out = crop
        if h <= 26:
            out = cv2.copyMakeBorder(out, 8, 8, 8, 8, cv2.BORDER_CONSTANT, value=[0, 0, 0])
            h, w = out.shape[:2]
        if h < 40 or w < 80:
            factor = max(2, int(60 / max(1, h)))
            out = cv2.resize(out, (w * factor, h * factor), interpolation=cv2.INTER_CUBIC)
        return out

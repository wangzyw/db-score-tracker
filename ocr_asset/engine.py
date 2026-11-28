"""
Main OCR orchestration logic for ocr_asset.

Provides a unified cross-platform API over pluggable OCR engines:
  - AppleVisionEngine (macOS native, preferred by default on macOS)
  - RapidOCREngine (cross-platform ONNX/PaddleOCR, automatic fallback on Linux/Windows)

Override selection via environment variable:
  IIDX_OCR_ENGINE=auto | apple_vision | rapidocr
"""

import os
import re
from typing import Any, Dict, List, Optional, Tuple
import numpy as np

from ocr_asset.engines.base import OCREngine
from ocr_asset.engines.apple_vision import AppleVisionEngine, HAS_APPLE_VISION
from ocr_asset.engines.rapidocr import RapidOCREngine, HAS_RAPIDOCR

_ENGINE_CLASSES = {
    "apple_vision": AppleVisionEngine,
    "rapidocr": RapidOCREngine,
}

_ENGINE_INSTANCES: Dict[str, OCREngine] = {}


def available_engines() -> List[str]:
    """Return names of all OCR backends available on the current machine."""
    return [name for name, cls in _ENGINE_CLASSES.items() if cls.is_available()]


def get_engine(name: Optional[str] = None) -> Optional[OCREngine]:
    """
    Resolve and return an OCREngine instance.
    When name is None or 'auto', reads IIDX_OCR_ENGINE env var (default 'auto'),
    preferring Apple Vision on macOS and automatically falling back to RapidOCR.
    """
    requested = (name or os.environ.get("IIDX_OCR_ENGINE", "auto")).strip().lower()

    if requested in ("", "auto"):
        order = ("apple_vision", "rapidocr")
    elif requested in _ENGINE_CLASSES:
        order = (requested,)
    else:
        order = ("apple_vision", "rapidocr")

    for eng_name in order:
        cls = _ENGINE_CLASSES[eng_name]
        if cls.is_available():
            if eng_name not in _ENGINE_INSTANCES:
                _ENGINE_INSTANCES[eng_name] = cls()
            return _ENGINE_INSTANCES[eng_name]
    return None


def active_engine_name() -> str:
    """Return the active default OCR engine name, or 'none' if unavailable."""
    eng = get_engine()
    return eng.name if eng is not None else "none"


def has_ocr() -> bool:
    """Return True if at least one OCR backend is available."""
    return get_engine() is not None


def run_ocr_file(
    img_path: str,
    langs: Optional[List[str]] = None,
    level: int = 0,
    dims: Optional[Tuple[int, int]] = None,
    engine: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Run OCR on an image file and return standardized bounding-box observations."""
    eng = get_engine(engine)
    if eng is None:
        return []
    return eng.recognize_file(img_path, langs=langs, level=level, dims=dims)


def run_ocr_image(
    img: np.ndarray,
    langs: Optional[List[str]] = None,
    level: int = 0,
    engine: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Run OCR on an in-memory BGR numpy image and return bounding-box observations."""
    eng = get_engine(engine)
    if eng is None or img is None or img.size == 0:
        return []
    return eng.recognize_image(img, langs=langs, level=level)


def run_ocr_subregion(
    img: np.ndarray,
    rx1: float = 0.0,
    ry1: float = 0.0,
    rx2: float = 1.0,
    ry2: float = 1.0,
    langs: Optional[List[str]] = None,
    level: int = 0,
    engine: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Crop relative subregion [rx1..rx2, ry1..ry2] in memory, run OCR, and map
    every returned bounding box back to full-image pixel & normalized [0..1] coords.
    """
    eng = get_engine(engine)
    if eng is None or img is None or img.size == 0:
        return []

    h, w = img.shape[:2]
    cx1, cx2 = max(0, int(w * rx1)), min(w, int(w * rx2))
    cy1, cy2 = max(0, int(h * ry1)), min(h, int(h * ry2))
    sub = img[cy1:cy2, cx1:cx2]
    sh, sw = sub.shape[:2]
    if sh <= 0 or sw <= 0:
        return []

    sub_obs = eng.recognize_image(sub, langs=langs, level=level)
    mapped: List[Dict[str, Any]] = []
    for o in sub_obs:
        sx, sy, bw, bh = o["box"]
        full_x = cx1 + sx
        full_y = cy1 + sy
        mapped.append(
            {
                "text": o["text"],
                "box": (full_x, full_y, bw, bh),
                "rel_x": full_x / w,
                "rel_y": full_y / h,
                "rel_w": bw / w,
                "rel_h": bh / h,
                "confidence": o.get("confidence", 1.0),
            }
        )
    return mapped


def run_ocr_lines(
    crop: np.ndarray,
    langs: Optional[List[str]] = None,
    level: int = 0,
    engine: Optional[str] = None,
) -> List[str]:
    """Run OCR on a cropped region and return recognized text lines."""
    eng = get_engine(engine)
    if eng is None or crop is None or crop.size == 0:
        return []
    return eng.recognize_lines(crop, langs=langs, level=level)


def ocr_text(
    crop: np.ndarray,
    langs: Optional[List[str]] = None,
    engine: Optional[str] = None,
) -> str:
    """Extract joined text string from a cropped region."""
    lines = run_ocr_lines(crop, langs=langs, engine=engine)
    return " ".join(lines).strip()


def ocr_number(
    crop: np.ndarray,
    engine: Optional[str] = None,
) -> Optional[int]:
    """Extract an integer from a cropped region with common OCR digit-confusion fixes."""
    if crop is None or crop.size == 0:
        return None
    raw = ocr_text(crop, langs=["en-US"], engine=engine)
    if not raw:
        return None
    cleaned = (
        raw.replace("O", "0")
        .replace("o", "0")
        .replace("I", "1")
        .replace("l", "1")
        .replace("|", "1")
        .replace("S", "5")
        .replace("B", "8")
        .replace("Z", "2")
    )
    nums = re.findall(r"\d+", cleaned)
    if not nums:
        return None
    try:
        return int("".join(nums))
    except ValueError:
        return None


__all__ = [
    "HAS_APPLE_VISION",
    "HAS_RAPIDOCR",
    "available_engines",
    "get_engine",
    "active_engine_name",
    "has_ocr",
    "run_ocr_file",
    "run_ocr_image",
    "run_ocr_subregion",
    "run_ocr_lines",
    "ocr_text",
    "ocr_number",
]

"""
Shared OCR helper for stream_detect modules.
Delegates to `ocr_asset.engine` (Apple Vision on macOS, RapidOCR on Linux/Windows).
"""

import re
import numpy as np
from typing import List, Dict, Any, Optional, Sequence, Union

from ocr_asset.engine import (
    has_ocr,
    run_ocr_lines,
    ocr_text as _engine_ocr_text,
)

HAS_VISION: bool = has_ocr()


def run_vision_ocr(
    crop: np.ndarray,
    langs: Optional[List[str]] = None,
    level: int = 0,
) -> List[str]:
    """
    Runs the active OCR engine (Apple Vision on macOS, RapidOCR on Linux)
    in memory on an image/crop and returns recognized text lines.
    """
    if crop is None or crop.size == 0:
        return []
    if langs is None:
        langs = ["en-US", "ja-JP"]
    return run_ocr_lines(crop, langs=langs, level=level)


def ocr_text(
    crop: np.ndarray,
    langs: Optional[List[str]] = None,
) -> str:
    """Extracts joined text string from a cropped region."""
    return _engine_ocr_text(crop, langs=langs)


def ocr_number(
    crop: np.ndarray,
) -> Optional[int]:
    """
    Extracts an integer value from a cropped region, handling common OCR artifacts
    (e.g., '%' signs, 'B' -> '8', etc.).
    """
    raw = ocr_text(crop, langs=["en-US"])
    if not raw:
        return None

    # Replace common digit confusions and font artifacts
    cleaned = raw.replace("O", "0").replace("o", "0").replace("I", "1").replace("l", "1")
    cleaned = cleaned.replace("品", "8").replace("P", "").replace("%", "")
    cleaned = cleaned.replace("ヨ", "3").replace("口", "0").replace("日", "8")

    digits = re.findall(r"\d+", cleaned)
    if digits:
        try:
            return int("".join(digits))
        except ValueError:
            return None
    return None


def get_text_from_obs_or_crop(
    img: np.ndarray,
    box: Sequence[Union[int, float]],
    obs: Optional[List[Dict[str, Any]]] = None,
    side: str = "2P",
    reference_side: str = "2P",
    langs: Optional[List[str]] = None,
) -> str:
    """
    Extracts text for a defined ROI:
    - If `obs` (full frame pre-computed OCR) is provided, filters intersecting tokens.
    - Otherwise, crops the region from `img` and runs OCR on the crop.
    """
    from canvas.scaling import crop_region, get_scaled_box, box_intersection_ratio

    if obs:
        h, w = img.shape[:2]
        target_box = get_scaled_box(box, w, h, side=side, reference_side=reference_side)
        matched_tokens = []
        for o in obs:
            b = o.get("box")  # [bx, by, bw, bh]
            if not b:
                continue
            token_box = [int(b[0]), int(b[1]), int(b[0] + b[2]), int(b[1] + b[3])]
            if box_intersection_ratio(token_box, target_box) >= 0.4:
                matched_tokens.append(o.get("text", "").strip())
        if matched_tokens:
            return " ".join(matched_tokens).strip()

    # Fallback to direct ROI cropping and OCR
    crop = crop_region(img, box, side=side, reference_side=reference_side)
    return ocr_text(crop, langs=langs)

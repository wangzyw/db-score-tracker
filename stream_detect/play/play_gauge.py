"""
In-game HUD gauge and EX-score detection.

Middle-bottom contains the gauge bar and gauge percentage number.
Middle-left bottom contains the live EX score.
All coordinates reference the standard 1920x1080 resolution.
"""

import re
from typing import List, Dict, Any, Optional
import cv2
import numpy as np

from canvas.scaling import crop_region
from stream_detect.ocr import ocr_text, ocr_number, get_text_from_obs_or_crop
from stream_detect.result.result_detail import decode_result_7segment

# =========================================================================
# Reference Bounding Boxes (1920 x 1080, [x, y, w, h] from bottom-left)
# =========================================================================
PLAY_GAUGEPERCENT = [902, 217, 98, 33]
PLAY_GAUGE = [729, 170, 459, 34]
PLAY_EXSCORE = [464, 144, 150, 31]


def play_gaugepercent(
    img: np.ndarray,
    obs: Optional[List[Dict[str, Any]]] = None
) -> Optional[int]:
    """
    Reads the gauge percentage number from the middle-bottom of the playing HUD.
    Right before transitioning to the Result screen, this number represents
    the final settled life percentage (used to determine pass/fail).

    Args:
        img: OpenCV frame (BGR).
        obs: Optional pre-run full frame OCR observations.

    Returns:
        Integer percentage (0 ~ 100), or None if unreadable.
    """
    crop = crop_region(img, PLAY_GAUGEPERCENT)
    if crop is not None and crop.size > 0:
        val = decode_result_7segment(crop)
        if val is not None and 0 <= val <= 100:
            return val

    raw = get_text_from_obs_or_crop(
        img=img,
        box=PLAY_GAUGEPERCENT,
        obs=obs,
        langs=['en-US']
    )
    if not raw:
        return None

    # Clean up standard digit OCR misreadings & 7-segment LED lookalikes
    trans = str.maketrans('Il|LOSOoОоBВaаeеEЕбБЧчЦцЭЗZuUDd', '1111050000882222666644443324400')
    cleaned = raw.replace(" ", "").translate(trans)

    if "100" in cleaned or "001" in cleaned:
        return 100

    matches = re.findall(r"\d+", cleaned)
    if matches:
        val = int(matches[-1])
        if 0 <= val <= 100:
            return val
    return None


def play_gauge(
    img: np.ndarray,
    obs: Optional[List[Dict[str, Any]]] = None
) -> str:
    """
    Determines the active gauge type from the colors and thresholds of the gauge bar:
    - 40% red, 60% green -> "assist gauge"
    - 20% red, 80% green -> "easy gauge"
    - All red            -> "hard gauge"
    - All yellow/orange  -> "exhard gauge"
    - Blue/cyan base     -> "normal gauge"

    Args:
        img: OpenCV frame (BGR).
        obs: Optional pre-run full frame OCR observations.

    Returns:
        One of: "assist gauge", "easy gauge", "hard gauge", "exhard gauge", "normal gauge"
    """
    crop = crop_region(img, PLAY_GAUGE)
    if crop is None or crop.size == 0:
        return "normal gauge"

    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    H = hsv[:, :, 0]
    S = hsv[:, :, 1]
    V = hsv[:, :, 2]

    # Threshold color masks (S > 50, V > 50)
    valid_color = (S > 45) & (V > 45)

    # Red mask (Hue near 0 or 180)
    red_mask = valid_color & ((H <= 12) | (H >= 168))
    # Yellow / Orange mask (Hue ~13 to 35)
    yellow_mask = valid_color & (H >= 13) & (H <= 35)
    # Green / Easy-gauge Teal mask (Hue ~36 to 95; Normal gauge blue is > 98)
    green_mask = valid_color & (H >= 36) & (H <= 95)

    total_red = int(np.sum(red_mask))
    total_yellow = int(np.sum(yellow_mask))
    total_green = int(np.sum(green_mask))
    total_colored = total_red + total_yellow + total_green

    if total_colored < 30:
        return "normal gauge"

    # 1. Check EX-Hard gauge (dominated by yellow/orange)
    if total_yellow / total_colored > 0.55:
        return "exhard gauge"

    # 2. Check Hard gauge (dominated by red, almost no green)
    if total_red / total_colored > 0.82 and total_green < 40:
        return "hard gauge"

    # 3. Assist vs Easy: measure red ZONE width by per-column vote (lit or unlit cells keep their
    #    zone tint). EASY/NORMAL = ~20% red columns, ASSIST EASY = ~40% red columns. No purple cells.
    h = crop.shape[0]
    inner = slice(4, max(5, h - 4))
    dim = (S > 45) & (V > 18)
    col_red = np.sum((dim & ((H <= 12) | (H >= 165)))[inner], axis=0)
    col_cool = np.sum((dim & (H >= 36) & (H <= 130))[inner], axis=0)
    valid_cols = (col_red + col_cool) >= 4
    n_valid = int(np.sum(valid_cols))
    if n_valid > 0:
        red_zone = float(np.sum(valid_cols & (col_red > col_cool))) / n_valid
        if 0.31 <= red_zone <= 0.60:
            return "assist gauge"
        if 0.0 < red_zone < 0.31:
            return "easy gauge" if total_green > 0.3 * total_colored else "normal gauge"

    return "normal gauge"


def play_exscore(
    img: np.ndarray,
    obs: Optional[List[Dict[str, Any]]] = None
) -> Optional[int]:
    """
    Reads the live EX score displayed in the bottom-left center of the HUD.

    Args:
        img: OpenCV frame (BGR).
        obs: Optional pre-run full frame OCR observations.

    Returns:
        Integer EX score, or None if unreadable.
    """
    crop = crop_region(img, PLAY_EXSCORE)
    if crop is None or crop.size == 0:
        return None

    val = decode_result_7segment(crop)
    if val is not None:
        return val

    s1 = 'gGIl|LOSOoBaeEЧчЦцЭЗuUDd₴'
    s2 = '9911105008226644443344002'
    trans = str.maketrans(s1, s2)

    from stream_detect.ocr import run_vision_ocr
    lines_fast = run_vision_ocr(crop, langs=['en-US'], level=1)
    for line in lines_fast:
        cleaned = line.translate(trans)
        digits = re.findall(r"\d+", cleaned)
        if digits:
            try:
                return int(digits[-1])
            except ValueError:
                pass

    return ocr_number(crop)


def play_cleartype_from_gauge(
    gauge_type: Optional[str],
    gauge_percent: Optional[int],
) -> Optional[str]:
    """
    Determines the true clear type directly from the active gauge bar type
    and final settled gauge percentage at the end of PLAY:
    - exhard gauge : > 0%  -> EXH-CLEAR, else FAILED
    - hard gauge   : > 0%  -> H-CLEAR,   else FAILED
    - easy gauge   : >=80% -> E-CLEAR,   else FAILED
    - assist gauge : >=60% -> A-CLEAR,   else FAILED
    - normal gauge : >=80% -> CLEAR,     else FAILED
    """
    if not gauge_type or gauge_percent is None:
        return None
    gt = gauge_type.lower()
    if "exhard" in gt:
        return "EXH-CLEAR" if gauge_percent > 0 else "FAILED"
    if "hard" in gt:
        return "H-CLEAR" if gauge_percent > 0 else "FAILED"
    if "easy" in gt:
        return "E-CLEAR" if gauge_percent >= 80 else "FAILED"
    if "assist" in gt:
        return "A-CLEAR" if gauge_percent >= 60 else "FAILED"
    if "normal" in gt:
        return "CLEAR" if gauge_percent >= 80 else "FAILED"
    return None


def extract_play_gauge_all(
    img: np.ndarray,
    obs: Optional[List[Dict[str, Any]]] = None
) -> Dict[str, Any]:
    """
    Convenience function to extract all gauge and live score readings.
    """
    gp = play_gaugepercent(img, obs=obs)
    gt = play_gauge(img, obs=obs)
    return {
        "gauge_percent": gp,
        "gauge_type": gt,
        "clear_type": play_cleartype_from_gauge(gt, gp),
        "ex_score": play_exscore(img, obs=obs),
    }

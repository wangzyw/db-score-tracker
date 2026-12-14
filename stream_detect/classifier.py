"""
Screen classification module for IIDX Lightning Model streams.
Determines whether a given video frame is in DECIDE, PLAY, RESULT, or OTHER (Menu/Select/Idle)
BEFORE running any OCR or feature extraction.
"""

import os
from typing import Optional, List, Dict, Any
import cv2
import numpy as np

import canvas.scaling as sc
from stream_detect.ocr import run_vision_ocr


# Screen Type Constants
SCREEN_DECIDE = "DECIDE"  # Screen 1: Song start splash / Decide screen
SCREEN_PLAY   = "PLAY"    # Screen 2: In-game playing HUD
SCREEN_RESULT = "RESULT"  # Screen 3: End of song scoreboard / Result screen
SCREEN_OTHER  = "OTHER"   # Select menu, Coin entry, Ranking, or idle

_DP_BADGE_TPL_PATH = os.path.join(os.path.dirname(__file__), "templates", "result_dp_badge.png")
_DP_BADGE_TPL = cv2.imread(_DP_BADGE_TPL_PATH, cv2.IMREAD_GRAYSCALE) if os.path.exists(_DP_BADGE_TPL_PATH) else None


def _match_dp_result_badge(img: np.ndarray, threshold: float = 0.80) -> bool:
    """
    Sub-millisecond (<0.2ms) template match for the bottom-center DP triangle badge
    on IIDX Result screens (x: 915..1005, y: 1020..1065 on 1920x1080).
    Immune to background graphics and automatically filters out SP Result screens.
    """
    if _DP_BADGE_TPL is None or img is None or img.size == 0:
        return False
    h, w = img.shape[:2]
    # Crop proportional bottom-center ROI directly, then resize only the tiny ROI to 1080p scale (90x45)
    x1 = max(0, int(round(w * (915.0 / 1920.0))))
    x2 = min(w, int(round(w * (1005.0 / 1920.0))))
    y1 = max(0, int(round(h * (1020.0 / 1080.0))))
    y2 = min(h, int(round(h * (1065.0 / 1080.0))))
    if x2 <= x1 + 4 or y2 <= y1 + 4:
        return False
    roi = img[y1:y2, x1:x2]
    gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY) if roi.ndim == 3 else roi
    gray_norm = cv2.resize(gray, (90, 45), interpolation=cv2.INTER_LINEAR)
    res = cv2.matchTemplate(gray_norm, _DP_BADGE_TPL, cv2.TM_CCOEFF_NORMED)
    _, max_val, _, _ = cv2.minMaxLoc(res)
    return float(max_val) >= threshold


def detect_screen_type(img: np.ndarray, side: str = "2P") -> str:
    """
    Fast, deterministic classification of the current broadcast screen.
    Uses sub-millisecond DP badge template matching for RESULT and targeted
    subregion crops without full-screen OCR.
    
    Returns:
        'DECIDE' | 'PLAY' | 'RESULT' | 'OTHER'
    """
    if img is None or img.size == 0:
        return SCREEN_OTHER

    # 1. RESULT Screen Check (<0.2ms zero-OCR DP badge template match; falls back to top banner OCR if template missing):
    if _DP_BADGE_TPL is not None:
        if _match_dp_result_badge(img):
            return SCREEN_RESULT
    else:
        crop_res_top = sc.crop_region(img, [650, 1000, 620, 75])
        if crop_res_top is not None and crop_res_top.size > 0:
            t_res = " ".join(run_vision_ocr(crop_res_top, level=0)).upper()
            if "RESULT" in t_res:
                return SCREEN_RESULT

    # 2. PLAY Screen Check:
    # 2P Top-right HUD TIME LIMIT [1540, 830, 260, 35] or Bottom-right JUDGE box [1580, 230, 120, 35]
    crop_play_tl = sc.crop_region(img, [1540, 830, 260, 35], side=side, reference_side="2P")
    t_play_tl = " ".join(run_vision_ocr(crop_play_tl, level=0)).upper() if crop_play_tl is not None else ""
    if "LIMIT" in t_play_tl or "TIME" in t_play_tl:
        return SCREEN_PLAY

    crop_play_judge = sc.crop_region(img, [1580, 230, 120, 35], side=side, reference_side="2P")
    t_play_judge = " ".join(run_vision_ocr(crop_play_judge, level=0)).upper() if crop_play_judge is not None else ""
    if "JUDGE" in t_play_judge:
        return SCREEN_PLAY

    # 3. DECIDE Screen Check:
    # Center-left STAGE banner [450, 850, 450, 60] + Difficulty badge [500, 320, 350, 70]
    crop_decide_diff = sc.crop_region(img, [500, 320, 350, 70])
    if crop_decide_diff is not None and crop_decide_diff.size > 0:
        t_diff = " ".join(run_vision_ocr(crop_decide_diff, level=0)).upper()
        has_diff = any(k in t_diff for k in ["HYPER", "ANOTHER", "LEGGENDARIA", "NORMAL", "BEGINNER", "HHPER", "NOTHER", "KUPER", "HUCRER"])
        if has_diff:
            crop_decide_stage = sc.crop_region(img, [450, 850, 450, 60])
            t_stage = " ".join(run_vision_ocr(crop_decide_stage, level=0)).upper() if crop_decide_stage is not None else ""
            has_stage = any(k in t_stage for k in ["STAGE", "EXTRA", "FINAL", "5TAGE", "EHTAR", "ENTRA"])
            if has_stage:
                return SCREEN_DECIDE

    return SCREEN_OTHER

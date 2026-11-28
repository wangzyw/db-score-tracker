"""
Screen classification module for IIDX Lightning Model streams.
Determines whether a given video frame is in DECIDE, PLAY, RESULT, or OTHER (Menu/Select/Idle)
BEFORE running any OCR or feature extraction.
"""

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


def detect_screen_type(img: np.ndarray, side: str = "2P") -> str:
    """
    Fast, deterministic classification of the current broadcast screen.
    Uses targeted subregion crops without full-screen OCR.
    
    Returns:
        'DECIDE' | 'PLAY' | 'RESULT' | 'OTHER'
    """
    if img is None or img.size == 0:
        return SCREEN_OTHER

    # 1. RESULT Screen Check:
    # Top banner [650, 1000, 620, 75] in bottom-left coordinates (center-top of 1920x1080)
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

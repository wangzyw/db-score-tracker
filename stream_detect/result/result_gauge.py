"""
Result screen gauge graph and option detection.

Contains the gauge graph (upper right for 2P, upper left for 1P) and the
'USE OPTION' row underneath it which defines the battle/random/scratch options.
All coordinates reference the standard 1920x1080 resolution.
"""

import re
from typing import List, Dict, Any, Optional
import cv2
import numpy as np

from canvas.scaling import crop_region
from stream_detect.ocr import ocr_text, get_text_from_obs_or_crop

# =========================================================================
# Reference Bounding Boxes (1920 x 1080, 2P side, [x, y, w, h] from bottom-left)
# =========================================================================
RESULT_GAUGE = [1368, 751, 504, 259]
RESULT_GAUGE_OPTION = [1492, 726, 377, 21]


def result_gauge(
    img: np.ndarray,
    side: str = "2P",
    obs: Optional[List[Dict[str, Any]]] = None
) -> Dict[str, Any]:
    """
    Analyzes the Result screen gauge graph area to inspect gauge type,
    background color (Hard red vs Normal/Easy green), and graph trajectory.

    Args:
        img: OpenCV frame (BGR).
        side: Player side ("1P" or "2P").
        obs: Optional pre-run full frame OCR observations.

    Returns:
        Dict with keys:
            - is_hard: bool (True if graph background is Hard gauge red)
            - in_red_zone: bool (True if ending life reached the 80% threshold line)
            - gauge_pct: estimated ending life percentage
    """
    crop = crop_region(img, RESULT_GAUGE, side=side, reference_side="2P")
    if crop is None or crop.size == 0:
        return {"is_hard": False, "in_red_zone": False, "gauge_pct": 0}

    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    H, S, V = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]

    # Mask for red (Hard gauge background or red zone >= 80%)
    red_mask = (S > 50) & (V > 50) & ((H <= 12) | (H >= 168))
    green_mask = (S > 50) & (V > 50) & (H >= 36) & (H <= 85)

    h, w = crop.shape[:2]
    # Check bottom half of the graph for base gauge color
    bottom_half = red_mask[int(h * 0.5):, :]
    red_ratio_bottom = float(np.sum(bottom_half)) / max(1, bottom_half.size)

    is_hard = red_ratio_bottom > 0.40

    # Ending life analysis (rightmost 8% of the graph)
    right_edge_red = red_mask[:, int(w * 0.92):]
    right_edge_green = green_mask[:, int(w * 0.92):]

    in_red_zone = np.sum(right_edge_red) > 30

    return {
        "is_hard": is_hard,
        "in_red_zone": in_red_zone,
        "gauge_pct": 80 if in_red_zone else (100 if np.sum(right_edge_green) > 50 else 0),
    }


def result_gauge_option(
    img: np.ndarray,
    side: str = "2P",
    obs: Optional[List[Dict[str, Any]]] = None
) -> Dict[str, Any]:
    """
    Reads and parses the 'USE OPTION' row underneath the gauge graph.
    Identifies play mode (BATTLE DBR / DBM vs normal DP), mirror settings, and A-SCR.

    Args:
        img: OpenCV frame (BGR).
        side: Player side ("1P" or "2P").
        obs: Optional pre-run full frame OCR observations.

    Returns:
        Dict with keys:
            - is_battle: bool
            - battle_type: "DBR" | "DBM" | "SP" | "DP"
            - mirror_type: "RAN/RAN", "OFF/MIR", "MIR/OFF", "MIR/MIR", etc.
            - has_ascr: bool
            - raw_text: raw recognized OCR string
    """
    raw = get_text_from_obs_or_crop(
        img=img,
        box=RESULT_GAUGE_OPTION,
        obs=obs,
        side=side,
        reference_side="2P",
        langs=['en-US']
    ).upper()

    normalized_raw = re.sub(r"[^A-Z0-9]", "", raw)
    # Normalize common OCR digit/letter lookalikes inside option tokens (0->O, 1->I)
    opt_alpha = normalized_raw.replace("0", "O").replace("1", "I")
    has_battle_marker = any(k in opt_alpha for k in ("BATTLE", "BATT", "ATTLE", "TTLE"))
    has_dbr_marker = "RANRAN" in opt_alpha or "RANDOM" in opt_alpha or ("RAN" in opt_alpha and "MIR" not in opt_alpha)
    dbm_markers = {
        "OFFMIR": "OFF/MIR (右M)",
        "MIROFF": "MIR/OFF (左M)",
        "MIRMIR": "MIR/MIR (双M)",
    }
    dbm_marker = next((marker for marker in dbm_markers if marker in opt_alpha), None)
    # Normal DP also displays OFF/MIR, MIR/OFF, RAN/RAN in USE OPTION; ONLY BATTLE marks DBR/DBM!
    is_battle = has_battle_marker
    has_ascr = bool(re.search(r"A[·•\.\-_\s]*SCR|ASCR", raw)) or "免盘" in raw

    mirror_type = "OFF/OFF"
    battle_type = "DP"

    if is_battle:
        if dbm_marker:
            battle_type = "DBM"
        elif has_dbr_marker:
            battle_type = "DBR"
            mirror_type = "RAN/RAN"
        elif "MIR" in opt_alpha:
            battle_type = "DBM"
            mirror_type = "OFF/MIR (右M)"
        else:
            # BATTLE alone is not enough to distinguish DBR from DBM.
            battle_type = "UNKNOWN"
            mirror_type = "UNKNOWN"
    if battle_type == "DBM" and dbm_marker:
        mirror_type = dbm_markers[dbm_marker]

    return {
        "is_battle": is_battle,
        "battle_type": battle_type,
        "mirror_type": mirror_type,
        "has_ascr": has_ascr,
        "raw_text": raw,
    }


def extract_result_gauge_all(
    img: np.ndarray,
    side: str = "2P",
    obs: Optional[List[Dict[str, Any]]] = None
) -> Dict[str, Any]:
    """
    Convenience function to extract all gauge and option readings.
    """
    return {
        "gauge": result_gauge(img, side=side, obs=obs),
        "option": result_gauge_option(img, side=side, obs=obs),
    }

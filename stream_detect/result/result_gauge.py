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
        return {"has_gauge": False, "is_hard": False, "is_assist": False, "in_red_zone": False, "gauge_pct": -1}

    h, w = crop.shape[:2]
    b_ch = crop[:, :, 0].astype(np.int32)
    g_ch = crop[:, :, 1].astype(np.int32)
    r_ch = crop[:, :, 2].astype(np.int32)

    bot_slice = slice(h // 2, max(h // 2 + 1, h - 4))
    mid_slice = slice(int(w * 0.15), int(w * 0.85))
    b_bot, g_bot, r_bot = b_ch[bot_slice, mid_slice], g_ch[bot_slice, mid_slice], r_ch[bot_slice, mid_slice]
    tot = max(1, b_bot.size)

    red_cnt = int(np.sum((r_bot > 22) & (r_bot - g_bot >= 10) & (r_bot - b_bot >= 10)))
    grn_cnt = int(np.sum((g_bot > 18) & (g_bot - r_bot >= 6)))
    blu_cnt = int(np.sum((b_bot > 28) & (b_bot - r_bot >= 10)))

    is_hard = (red_cnt / tot) > 0.35
    is_normal_blue = (blu_cnt / tot) > 0.25 and blu_cnt > grn_cnt
    has_gauge = is_hard or ((grn_cnt + blu_cnt) / tot > 0.25)
    if not has_gauge:
        return {"has_gauge": False, "is_hard": False, "is_assist": False, "in_red_zone": False, "gauge_pct": -1}
    if is_hard:
        return {"has_gauge": True, "is_hard": True, "is_assist": False, "in_red_zone": False, "gauge_pct": 100}

    xlo, xhi = int(w * 0.22), int(w * 0.82)
    r_med = np.median(r_ch[:, xlo:xhi], axis=1)
    g_med = np.median(g_ch[:, xlo:xhi], axis=1)
    b_med = np.median(b_ch[:, xlo:xhi], axis=1)

    y_red_top = 4
    for y in range(0, int(h * 0.25)):
        if r_med[y] - max(g_med[y], b_med[y]) >= 14:
            y_red_top = y
            break

    lower_med = b_med if is_normal_blue else g_med
    border_y = int(h * 0.24)
    for y in range(y_red_top + 8, int(h * 0.70)):
        if lower_med[y] > r_med[y] + 5:
            border_y = y
            break

    border_ratio = float(border_y - y_red_top) / max(1, h - 6 - y_red_top)
    is_assist = border_ratio >= 0.32
    border_pct = 60 if is_assist else 80

    mid_red_bg = float(r_med[min(border_y - 4, y_red_top + 8)])
    mid_grn_bg = float(g_med[min(h - 10, border_y + 14)])
    line_band = max(2, int(h * 0.012))

    pts = []
    for x in range(w - 4, int(w * 0.85) - 1, -1):
        best_y = -1
        best_v = 55.0
        for y in range(y_red_top + 2, h - 6):
            near_b = abs(y - border_y) <= line_band
            bv, gv_raw, rv = int(b_ch[y, x]), int(g_ch[y, x]), int(r_ch[y, x])
            gv = gv_raw - max(rv, bv) + (gv_raw - mid_grn_bg)
            rvv = rv - max(gv_raw, bv) + (rv - mid_red_bg)
            if not near_b and gv_raw >= 95 and gv_raw - mid_grn_bg >= 28 and gv_raw >= rv and gv >= best_v:
                best_y, best_v = y, gv
            if rv >= 135 and rv - mid_red_bg >= 30 and (not near_b or rv - max(gv_raw, bv) >= 45) and rvv >= best_v:
                best_y, best_v = y, rvv
        if best_y >= 0:
            pts.append(best_y)
        if len(pts) >= 6:
            break

    pct = 65 if is_assist else 84
    if pts:
        end_y = int(np.median(pts))
        if end_y <= border_y:
            pct = int(round(border_pct + (100.0 - border_pct) * (border_y - end_y) / max(1, border_y - y_red_top)))
        else:
            pct = min(border_pct - 1, int(round(border_pct * float(h - 6 - end_y) / max(1, h - 6 - border_y))))
        pct = max(0, min(100, pct))

    return {
        "has_gauge": True,
        "is_hard": False,
        "is_assist": is_assist,
        "in_red_zone": (not is_assist) or (pct >= 79),
        "gauge_pct": pct,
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

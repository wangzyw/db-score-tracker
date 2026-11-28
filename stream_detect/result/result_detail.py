"""
Result screen scoreboard detail detection (Clear Type, DJ Level, Score, Miss Count, Judges).

Right-half for 2P side, left-half for 1P side.
All coordinates reference the standard 1920x1080 resolution.
"""

import re
from typing import List, Dict, Any, Optional
import cv2
import numpy as np

from canvas.scaling import crop_region
from stream_detect.ocr import ocr_number, get_text_from_obs_or_crop

# =========================================================================
# Reference Bounding Boxes (1920 x 1080, 2P side, [x, y, w, h] from bottom-left)
# =========================================================================
RESULT_HEADER_STATUS = [950, 880, 360, 45]
RESULT_CENTER_BANNER = [550, 440, 820, 200]
RESULT_CLEARTYPE = [1704, 637, 164, 30]
RESULT_DJLEVEL = [1704, 568, 164, 37]
RESULT_LEVELSCORE = [1714, 552, 172, 15]
RESULT_SCORE = [1705, 498, 164, 37]
RESULT_MISSCOUNT = [1380, 415, 500, 50]  # Note: Never shown in Battle mode; computed as bad+poor

RESULT_PGREAT = [1721, 274, 134, 21]
RESULT_GREAT = [1721, 246, 134, 21]
RESULT_GOOD = [1721, 218, 134, 21]
RESULT_BAD = [1721, 190, 134, 21]
RESULT_POOR = [1721, 163, 134, 21]

RESULT_FAST = [1433, 87, 83, 15]
RESULT_SLOW = [1433, 71, 83, 15]
RESULT_COMBOBREAK = [1749, 78, 150, 25]


def decode_result_7segment(
    crop: np.ndarray,
    is_cyan: bool = False,
    is_judge: bool = False,
) -> Optional[int]:
    """
    Decodes digital 7-segment numbers directly from the Result scoreboard
    (SCORE, PGREAT, GREAT, GOOD, BAD, POOR, COMBO BREAK, FAST, SLOW, MISS COUNT).
    """
    if crop is None or crop.size == 0:
        return None

    if is_cyan and len(crop.shape) == 3:
        mask = ((crop[:, :, 0] > 165) & (crop[:, :, 1] > 155)).astype(np.uint8) * 255
    elif is_judge and len(crop.shape) == 3:
        mask = (np.min(crop, axis=2) > 180).astype(np.uint8) * 255
    else:
        gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY) if len(crop.shape) == 3 else crop
        th_val = 110 if gray.mean() > 50 else 60
        _, mask = cv2.threshold(gray, th_val, 255, cv2.THRESH_BINARY)

    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    min_h = max(7, int(crop.shape[0] * 0.45))
    max_h = int(crop.shape[0] * 0.96)
    boxes = [
        cv2.boundingRect(c)
        for c in contours
        if min_h <= cv2.boundingRect(c)[3] <= max_h and cv2.boundingRect(c)[2] >= 3
    ]
    if is_judge:
        # Judge / CB 4-digit grid starts at x >= 12 inside the 134px/150px box
        boxes = [b for b in boxes if b[0] >= 12 and b[2] <= 32]
    elif is_cyan:
        boxes = [b for b in boxes if b[0] >= 5 and b[2] <= 38]

    if not boxes:
        return None
    boxes.sort(key=lambda b: b[0])

    seg_map = {
        (True,  True,  True,  True,  True,  True,  False): 0,
        (False, True,  True,  False, False, False, False): 1,
        (True,  True,  False, True,  True,  False, True ): 2,
        (True,  True,  True,  True,  False, False, True ): 3,
        (False, True,  True,  False, False, True,  True ): 4,
        (True,  False, True,  True,  False, True,  True ): 5,
        (True,  False, True,  True,  True,  True,  True ): 6,
        (True,  True,  True,  False, False, False, False): 7,
        (True,  True,  True,  False, False, True,  False): 7,
        (True,  True,  True,  True,  True,  True,  True ): 8,
        (True,  True,  True,  True,  False, True,  True ): 9,
        (True,  True,  True,  False, False, True,  True ): 9,
    }

    digits = []
    for x, y, w, h in boxes:
        # Ignore horizontal dash '-' (e.g. when MISS COUNT is '--')
        if w / float(h) > 2.1:
            continue
        if w / float(h) <= 0.65:
            digits.append(1)
            continue
        char = mask[y:y+h, x:x+w]
        cn = cv2.resize(char, (23, 15), interpolation=cv2.INTER_NEAREST)
        A = bool(np.mean(cn[0:3, 6:17]) > 85)
        B = bool(np.mean(cn[3:6, 19:23]) > 85)
        C = bool(np.mean(cn[10:12, 19:23]) > 85)
        D = bool(np.mean(cn[12:15, 6:17]) > 85)
        E = bool(np.mean(cn[10:12, 0:4]) > 85)
        F = bool(np.mean(cn[4:6, 0:4]) > 85)
        G = bool(np.mean(cn[6:10, 6:17]) > 85)
        d = seg_map.get((A, B, C, D, E, F, G))
        if d is not None:
            digits.append(d)

    if not digits or len(digits) > 4:
        return None
    return int(''.join(map(str, digits)))


def _read_result_int(
    img: np.ndarray,
    box: List[int],
    side: str = "2P",
    obs: Optional[List[Dict[str, Any]]] = None
) -> Optional[int]:
    """Helper to read numeric values from the Result scoreboard."""
    crop = crop_region(img, box, side=side, reference_side="2P")
    if crop is None or crop.size == 0:
        return None

    # 1. Deterministic 7-segment decoding for all Result scoreboard numeric boxes
    is_cyan = (box == RESULT_SCORE)
    is_judge = box in (
        RESULT_PGREAT, RESULT_GREAT, RESULT_GOOD, RESULT_BAD, RESULT_POOR, RESULT_COMBOBREAK
    )
    val = decode_result_7segment(crop, is_cyan=is_cyan, is_judge=is_judge)
    if val is not None:
        return val

    # 2. Fallback to pre-run full-frame obs if available
    if obs:
        raw_obs = get_text_from_obs_or_crop(
            img=img, box=box, obs=obs, side=side, reference_side="2P", langs=['en-US']
        )
        if raw_obs:
            digits = re.findall(r"\d+", raw_obs.replace(" ", ""))
            if digits:
                v = int(digits[-1])
                if v <= 9999:
                    return v

    return ocr_number(crop)


def result_cleartype(
    img: np.ndarray,
    side: str = "2P",
    obs: Optional[List[Dict[str, Any]]] = None,
) -> str:
    """
    Reads the clear type displayed on the scoreboard (e.g. FAILED, A-CLEAR, CLEAR, H-CLEAR, etc.).
    """
    # 1. Top header status badge (e.g. [1035, 901, 69, 13] -> FAILED, or [1205, 898, 86, 16] -> CLEAR)
    header_text = get_text_from_obs_or_crop(
        img=img,
        box=RESULT_HEADER_STATUS,
        obs=obs,
        langs=['en-US']
    ).upper()
    if any(k in header_text for k in ["FAIL", "FAIC", "FALC", "FALD", "FALLED"]):
        return "FAILED"

    # 2. Large center banner across the screen
    center_text = get_text_from_obs_or_crop(
        img=img,
        box=RESULT_CENTER_BANNER,
        obs=obs,
        langs=['en-US']
    ).upper()
    if any(k in center_text for k in ["FAIL", "FAIC", "FALC", "FALD", "FALLED"]):
        return "FAILED"

    # 3. Read the CLEAR TYPE box on the scoreboard
    raw = get_text_from_obs_or_crop(
        img=img,
        box=RESULT_CLEARTYPE,
        obs=obs,
        side=side,
        reference_side="2P",
        langs=['en-US']
    ).upper()

    if any(k in raw for k in ["FAIL", "FAIC", "FALC", "FALD", "FALLED"]):
        return "FAILED"

    # Strip the static label header "CLEAR TYPE"
    val = re.sub(r"CLEAR\s*TYPE", "", raw).strip()

    if any(k in val for k in ["FULL COMBO", "F-COMBO", "PERFECT"]):
        return "F-COMBO"
    if any(k in val for k in ["EX HARD", "EXH-CLEAR", "EX-HARD"]):
        return "EXH-CLEAR"
    if any(k in val for k in ["HARD CLEAR", "H-CLEAR", "HARD"]):
        return "H-CLEAR"
    if any(k in val for k in ["EASY CLEAR", "E-CLEAR", "EASY"]):
        return "E-CLEAR"
    if any(k in val for k in ["ASSIST CLEAR", "A-CLEAR", "ACLEAR", "ASSIST"]):
        return "A-CLEAR"
    if "CLEAR" in val:
        return "CLEAR"

    if "CLEAR" in header_text:
        return "CLEAR"

    return "FAILED"


def calculate_djlevel(score: Optional[int], total_notes: Optional[int]) -> Optional[str]:
    """Calculates official IIDX DJ Level based on EX score rate."""
    if not score or not total_notes or total_notes <= 0:
        return None
    max_score = total_notes * 2
    rate = (score / max_score) * 100.0
    if rate >= 88.888:
        return "AAA"
    if rate >= 77.777:
        return "AA"
    if rate >= 66.666:
        return "A"
    if rate >= 55.555:
        return "B"
    if rate >= 44.444:
        return "C"
    if rate >= 33.333:
        return "D"
    if rate >= 22.222:
        return "E"
    return "F"


def result_djlevel(
    img: np.ndarray,
    side: str = "2P",
    obs: Optional[List[Dict[str, Any]]] = None,
    score: Optional[int] = None,
    total_notes: Optional[int] = None,
) -> str:
    """
    Reads or calculates the DJ Level rank (AAA, AA, A, B, C, D, E, F).
    """
    if score is not None and total_notes is not None and total_notes >= 200:
        calc = calculate_djlevel(score, total_notes)
        if calc:
            return calc

    # Check RESULT_LEVELSCORE (e.g. 'AA +0155' -> AA, 'A -0219' -> B)
    lvl_score_raw = result_levelscore(img, side=side, obs=obs).upper()
    m = re.search(r"\b(AAA|AA|A|B|C|D|E|F)\s*([+\-])", lvl_score_raw)
    if m:
        target_rk, sign = m.group(1), m.group(2)
        ranks = ["AAA", "AA", "A", "B", "C", "D", "E", "F"]
        idx = ranks.index(target_rk)
        if sign == "+":
            return target_rk
        elif idx + 1 < len(ranks):
            return ranks[idx + 1]

    raw = get_text_from_obs_or_crop(
        img=img,
        box=RESULT_DJLEVEL,
        obs=obs,
        side=side,
        reference_side="2P",
        langs=['en-US']
    ).upper()

    cleaned = re.sub(r"D[JI]\s*LEVEL", "", raw).strip()
    for rk in ["AAA", "AA", "A", "B", "C", "D", "E", "F"]:
        if re.search(rf"\b{rk}\b", cleaned) or cleaned.startswith(rk):
            return rk

    return "B"


def result_levelscore(
    img: np.ndarray,
    side: str = "2P",
    obs: Optional[List[Dict[str, Any]]] = None
) -> str:
    """
    Reads the target difference indicator underneath DJ LEVEL (e.g. 'A - 217').
    """
    return get_text_from_obs_or_crop(
        img=img,
        box=RESULT_LEVELSCORE,
        obs=obs,
        side=side,
        reference_side="2P",
        langs=['en-US']
    ).strip()


def result_score(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads final EX score from the scoreboard."""
    return _read_result_int(img, RESULT_SCORE, side=side, obs=obs)


def result_misscount(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the MISS COUNT (BP) from the scoreboard."""
    return _read_result_int(img, RESULT_MISSCOUNT, side=side, obs=obs)


def result_pgreat(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the PGREAT count from the scoreboard."""
    return _read_result_int(img, RESULT_PGREAT, side=side, obs=obs)


def result_great(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the GREAT count from the scoreboard."""
    return _read_result_int(img, RESULT_GREAT, side=side, obs=obs)


def result_good(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the GOOD count from the scoreboard."""
    return _read_result_int(img, RESULT_GOOD, side=side, obs=obs)


def result_bad(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the BAD count from the scoreboard."""
    return _read_result_int(img, RESULT_BAD, side=side, obs=obs)


def result_poor(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the POOR count from the scoreboard."""
    return _read_result_int(img, RESULT_POOR, side=side, obs=obs)


def result_combobreak(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the COMBO BREAK count from the scoreboard."""
    return _read_result_int(img, RESULT_COMBOBREAK, side=side, obs=obs)


def result_fast(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the FAST count from the scoreboard."""
    return _read_result_int(img, RESULT_FAST, side=side, obs=obs)


def result_slow(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the SLOW count from the scoreboard."""
    return _read_result_int(img, RESULT_SLOW, side=side, obs=obs)


def extract_result_detail_all(
    img: np.ndarray,
    side: str = "2P",
    obs: Optional[List[Dict[str, Any]]] = None,
    is_battle: bool = False,
    notes: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Extracts all scoreboard breakdown statistics at once.
    In Battle mode (DBR/DBM), miss count is never shown on the scoreboard, so it is
    automatically computed as bad + poor.
    """
    score_val = result_score(img, side=side, obs=obs)
    pg = result_pgreat(img, side=side, obs=obs)
    gr = result_great(img, side=side, obs=obs)
    gd = result_good(img, side=side, obs=obs)
    bd = result_bad(img, side=side, obs=obs)
    pr = result_poor(img, side=side, obs=obs)

    if is_battle:
        mc = (bd or 0) + (pr or 0)
    else:
        mc = result_misscount(img, side=side, obs=obs)
        if mc is None and (bd is not None or pr is not None):
            mc = (bd or 0) + (pr or 0)

    if pg is not None and gr is not None:
        calc_score = pg * 2 + gr
        if score_val is None or score_val != calc_score:
            score_val = calc_score

    dj = result_djlevel(img, side=side, obs=obs, score=score_val, total_notes=notes)

    return {
        "clear_type": result_cleartype(img, side=side, obs=obs),
        "dj_level": dj,
        "level_score": result_levelscore(img, side=side, obs=obs),
        "score": score_val,
        "miss_count": mc,
        "pgreat": pg,
        "great": gr,
        "good": gd,
        "bad": bd,
        "poor": pr,
        "combo_break": result_combobreak(img, side=side, obs=obs),
        "fast": result_fast(img, side=side, obs=obs),
        "slow": result_slow(img, side=side, obs=obs),
    }

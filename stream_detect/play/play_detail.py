"""
In-game HUD judge details detection (PGREAT, GREAT, GOOD, BAD, POOR, CB, FAST, SLOW).

Default coordinates are for 2P (bottom-right corner).
If side is '1P', coordinates are automatically mirrored to bottom-left via asset/scaling.py.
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
PLAY_PGREAT = [1626, 213, 62, 16]
PLAY_GREAT = [1626, 197, 62, 16]
PLAY_GOOD = [1626, 181, 62, 16]
PLAY_BAD = [1626, 165, 62, 16]
PLAY_POOR = [1626, 150, 62, 16]
PLAY_COMBOBREAK = [1626, 134, 62, 16]
PLAY_FAST = [1692, 180, 75, 18]
PLAY_SLOW = [1692, 132, 75, 18]

_PLAY_DIGIT_TEMPLATES = {
    d: np.array([int(ch) * 255 for ch in bits], dtype=np.uint8).reshape(11, 11)
    for d, bits in {
        0: "0111111111001111111111111000001111110000011111100000111111000001111110000011111100000111111000001111111111111001111111110",
        2: "1111111111011111111110000000001110000000011100001111110011111111100111111100011100000000111000000001111111111111111111111",
        3: "1111111111111111111111000000001110000000001100001111111000011111110000000111100000000011000000001111111111111111111111110",
        4: "0000011111100001111111000111101110001110011100111000111111110001111111111111111111111111000000001110000000011100000000111",
        5: "1111111111111111111111111000000001111011000011111111110111111111100000000011100000000111000000011111111111111011111111110",
        6: "1111111111111111111111111000000001111110100011111111110111111111111110000011111100000111111000001111111111111101111111110",
        7: "1111111111111111111111000000011100000000111000000011100000001110000000011100000001110000000011100000001110000000111100000",
        8: "0111111111011111111111111000001111110000011111111111111011111111101111101111111100000111111000001111111111111101111111110",
        9: "0111111111011111111111111000001111110000011111100000111111111111111111111111100000001111000000001111111111111111111111110",
    }.items()
}


def decode_play_detail_crop(crop: np.ndarray) -> Optional[int]:
    """Decodes 11x11 HUD detail digits deterministically via bitmap template matching."""
    if crop is None or crop.size == 0:
        return None
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY) if len(crop.shape) == 3 else crop
    _, mask = cv2.threshold(gray, 100, 255, cv2.THRESH_BINARY)
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    min_h = max(6, int(crop.shape[0] * 0.45))
    max_h = int(crop.shape[0] * 0.95)
    boxes = sorted(
        [
            cv2.boundingRect(c)
            for c in contours
            if min_h <= cv2.boundingRect(c)[3] <= max_h and 2 <= cv2.boundingRect(c)[2] <= 20
        ],
        key=lambda b: b[0],
    )
    if not boxes or len(boxes) > 4:
        return None

    out = []
    for x, y, w, h in boxes:
        if w / float(h) <= 0.55:
            out.append(1)
            continue
        norm = cv2.resize(mask[y:y+h, x:x+w], (11, 11), interpolation=cv2.INTER_NEAREST)
        best_d, best_score = max(
            ((d, int(np.sum(norm == tmpl))) for d, tmpl in _PLAY_DIGIT_TEMPLATES.items()),
            key=lambda item: item[1],
        )
        if best_score < 80:
            return None
        out.append(best_d)
    return int("".join(map(str, out))) if out else None


def _extract_detail_num(
    img: np.ndarray,
    box: List[int],
    side: str = "2P",
    obs: Optional[List[Dict[str, Any]]] = None
) -> Optional[int]:
    """Helper to extract an integer count from a HUD detail slot."""
    crop = crop_region(img, box, side=side, reference_side="2P")
    val = decode_play_detail_crop(crop)
    if val is not None:
        return val

    raw = get_text_from_obs_or_crop(
        img=img,
        box=box,
        obs=obs,
        side=side,
        reference_side="2P",
        langs=['en-US']
    )
    if raw:
        cleaned = raw.replace("ヨ", "3").replace("口", "0").replace("日", "8").replace("n", "7")
        cleaned = re.sub(r"^[A-Za-z]+[:\s]*", "", cleaned).strip()
        digits = re.findall(r"\d+", cleaned)
        if digits:
            try:
                return int(digits[-1])
            except ValueError:
                pass

    return ocr_number(crop)


def play_pgreat(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the PGREAT count from bottom-right (2P) or bottom-left (1P)."""
    return _extract_detail_num(img, PLAY_PGREAT, side=side, obs=obs)


def play_great(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the GREAT count."""
    return _extract_detail_num(img, PLAY_GREAT, side=side, obs=obs)


def play_good(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the GOOD count."""
    return _extract_detail_num(img, PLAY_GOOD, side=side, obs=obs)


def play_bad(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the BAD count."""
    return _extract_detail_num(img, PLAY_BAD, side=side, obs=obs)


def play_poor(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the POOR count."""
    return _extract_detail_num(img, PLAY_POOR, side=side, obs=obs)


def play_combobreak(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the COMBO BREAK count."""
    return _extract_detail_num(img, PLAY_COMBOBREAK, side=side, obs=obs)


def play_fast(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the FAST count."""
    return _extract_detail_num(img, PLAY_FAST, side=side, obs=obs)


def play_slow(img: np.ndarray, side: str = "2P", obs: Optional[List[Dict[str, Any]]] = None) -> Optional[int]:
    """Reads the SLOW count."""
    return _extract_detail_num(img, PLAY_SLOW, side=side, obs=obs)


def extract_play_detail_all(
    img: np.ndarray,
    side: str = "2P",
    obs: Optional[List[Dict[str, Any]]] = None
) -> Dict[str, Optional[int]]:
    """
    Extracts all judge and timing breakdown numbers in a single call.
    """
    return {
        "pgreat": play_pgreat(img, side=side, obs=obs),
        "great": play_great(img, side=side, obs=obs),
        "good": play_good(img, side=side, obs=obs),
        "bad": play_bad(img, side=side, obs=obs),
        "poor": play_poor(img, side=side, obs=obs),
        "combo_break": play_combobreak(img, side=side, obs=obs),
        "fast": play_fast(img, side=side, obs=obs),
        "slow": play_slow(img, side=side, obs=obs),
    }

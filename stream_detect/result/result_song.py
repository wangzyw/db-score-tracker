"""
Result screen bottom song banner detection (Title, Artist, Difficulty, Notes).

Located in the middle-bottom banner of the Result screen.
All coordinates reference the standard 1920x1080 resolution.
"""

import re
from typing import List, Dict, Any, Optional
import numpy as np

from canvas.scaling import crop_region
from stream_detect.ocr import ocr_text, ocr_number, get_text_from_obs_or_crop

# =========================================================================
# Reference Bounding Boxes (1920 x 1080, [x, y, w, h] from bottom-left)
# =========================================================================
RESULT_SONGTITLE = [680, 82, 640, 43]
RESULT_ARTIST = [680, 48, 640, 37]
RESULT_DIFFICULTY = [700, 5, 220, 50]
RESULT_DIFFCULTY = RESULT_DIFFICULTY  # Alias for spelling variations
RESULT_NOTES = [920, 5, 360, 50]


def result_songtitle(
    img: np.ndarray,
    obs: Optional[List[Dict[str, Any]]] = None
) -> str:
    """
    Reads the song title from the bottom-center banner on the Result screen.
    """
    raw = get_text_from_obs_or_crop(
        img=img,
        box=RESULT_SONGTITLE,
        obs=obs,
        langs=['ja-JP', 'en-US']
    )
    return raw.strip().rstrip(".,-_")


def result_artist(
    img: np.ndarray,
    obs: Optional[List[Dict[str, Any]]] = None
) -> str:
    """
    Reads the artist name from the bottom-center banner on the Result screen.
    """
    raw = get_text_from_obs_or_crop(
        img=img,
        box=RESULT_ARTIST,
        obs=obs,
        langs=['ja-JP', 'en-US']
    )
    return raw.strip().rstrip(".,-_")


def result_diffculty(
    img: np.ndarray,
    obs: Optional[List[Dict[str, Any]]] = None
) -> str:
    """
    Reads the difficulty badge on the bottom-center banner (color-first, OCR fallback).
    """
    from stream_detect.play.play_info import classify_difficulty_by_color

    crop = crop_region(img, RESULT_DIFFICULTY)
    by_color = classify_difficulty_by_color(crop, is_result=True)
    if by_color:
        return by_color

    raw = get_text_from_obs_or_crop(
        img=img,
        box=RESULT_DIFFICULTY,
        obs=obs,
        langs=['en-US']
    ).upper()

    if any(k in raw for k in ["LEGG", "LEGGEND"]):
        return "LEGGENDARIA"
    if any(k in raw for k in ["ANOTHER", "HNOTHER", "NOTHER", "OTHER"]):
        return "ANOTHER"
    if any(k in raw for k in ["HYPER", "HYPE", "HHPER", "HPER", "YPER"]):
        return "HYPER"
    if any(k in raw for k in ["NORMAL", "NORM", "RMAL"]):
        return "NORMAL"
    if any(k in raw for k in ["BEGINNER", "BEGIN"]):
        return "BEGINNER"

    return ""


result_difficulty = result_diffculty  # Standard spelling alias


def result_notes(
    img: np.ndarray,
    obs: Optional[List[Dict[str, Any]]] = None
) -> Optional[int]:
    """
    Reads the total notes count displayed next to the difficulty badge.
    """
    raw = get_text_from_obs_or_crop(
        img=img,
        box=RESULT_NOTES,
        obs=obs,
        langs=['en-US']
    )
    if raw:
        s1 = 'zZIl|LOSOoBaeEЧчЦцЭЗuUDd'
        s2 = '221110500822664444334400'
        trans = str.maketrans(s1, s2)
        cleaned = raw.translate(trans)
        digits = re.findall(r"\d{3,5}", cleaned)
        if digits:
            try:
                return int(digits[0])
            except ValueError:
                pass
        digits_any = re.findall(r"\d+", cleaned)
        if digits_any:
            try:
                return int(digits_any[-1])
            except ValueError:
                pass

    crop = crop_region(img, RESULT_NOTES)
    return ocr_number(crop)


def extract_result_song_all(
    img: np.ndarray,
    obs: Optional[List[Dict[str, Any]]] = None
) -> Dict[str, Any]:
    """
    Extracts all metadata from the bottom song banner at once.
    """
    return {
        "title": result_songtitle(img, obs=obs),
        "artist": result_artist(img, obs=obs),
        "difficulty": result_difficulty(img, obs=obs),
        "notes": result_notes(img, obs=obs),
    }

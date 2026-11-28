"""
Entering Song (Decide / Loading Splash) Screen Detection.

When entering a song, the large splash art on the left half of the screen
displays the song title, artist, and difficulty badge.
All coordinates reference the standard 1920x1080 resolution.
"""

from typing import List, Dict, Any, Optional
import numpy as np

from canvas.scaling import crop_region
from stream_detect.ocr import ocr_text, get_text_from_obs_or_crop

# =========================================================================
# Reference Bounding Boxes (1920 x 1080, [x, y, w, h] from bottom-left)
# =========================================================================
DECIDE_SONGTITLE = [200, 655, 1000, 115]
DECIDE_ARTIST = [300, 595, 800, 65]
DECIDE_DIFFICULTY = [500, 320, 350, 70]
DECIDE_DIFFCULTY = DECIDE_DIFFICULTY  # Alias for spelling variations


def decide_songtitle(img: np.ndarray, obs: Optional[List[Dict[str, Any]]] = None) -> str:
    """
    Reads the main song title displayed on the left half of the Decide screen.

    Args:
        img: OpenCV frame (BGR).
        obs: Optional pre-run full frame OCR observations.

    Returns:
        Recognized song title string.
    """
    raw = get_text_from_obs_or_crop(
        img=img,
        box=DECIDE_SONGTITLE,
        obs=obs,
        langs=['ja-JP', 'en-US']
    )
    # Strip any trailing UI noise
    return raw.strip().rstrip(".,-_")


def decide_artist(img: np.ndarray, obs: Optional[List[Dict[str, Any]]] = None) -> str:
    """
    Reads the artist name displayed directly below the song title on the Decide screen.

    Args:
        img: OpenCV frame (BGR).
        obs: Optional pre-run full frame OCR observations.

    Returns:
        Recognized artist string.
    """
    raw = get_text_from_obs_or_crop(
        img=img,
        box=DECIDE_ARTIST,
        obs=obs,
        langs=['ja-JP', 'en-US']
    )
    return raw.strip().rstrip(".,-_")


def decide_difficulty(img: np.ndarray, obs: Optional[List[Dict[str, Any]]] = None) -> str:
    """
    Reads the difficulty badge on the Decide screen (LEGGENDARIA, ANOTHER, HYPER, NORMAL, BEGINNER).

    Args:
        img: OpenCV frame (BGR).
        obs: Optional pre-run full frame OCR observations.

    Returns:
        Normalized difficulty string (e.g. "ANOTHER", "HYPER", "LEGGENDARIA").
    """
    raw = get_text_from_obs_or_crop(
        img=img,
        box=DECIDE_DIFFICULTY,
        obs=obs,
        langs=['en-US']
    ).upper()

    if any(k in raw for k in ["LEGG", "LEGGEND"]):
        return "LEGGENDARIA"
    if any(k in raw for k in ["ANOTHER", "HNOTHER", "NOTHER", "ANOTH"]):
        return "ANOTHER"
    if any(k in raw for k in ["HYPER", "HYPE"]):
        return "HYPER"
    if any(k in raw for k in ["NORMAL", "NORM"]):
        return "NORMAL"
    if any(k in raw for k in ["BEGINNER", "BEGIN"]):
        return "BEGINNER"

    return raw if raw else "ANOTHER"


decide_diffculty = decide_difficulty  # Alias


def extract_decide_all(img: np.ndarray, obs: Optional[List[Dict[str, Any]]] = None) -> Dict[str, str]:
    """
    Extracts all song entry information at once.

    Returns:
        {"title": ..., "artist": ..., "difficulty": ...}
    """
    return {
        "title": decide_songtitle(img, obs=obs),
        "artist": decide_artist(img, obs=obs),
        "difficulty": decide_difficulty(img, obs=obs),
    }

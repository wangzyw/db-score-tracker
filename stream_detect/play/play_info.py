"""
In-game HUD header detection: Song Title, Artist, and Difficulty.

Default coordinates are for 2P (top-right corner).
If side is '1P', coordinates are automatically mirrored to top-left via asset/scaling.py.
All coordinates reference the standard 1920x1080 resolution.
"""

import re
from typing import List, Dict, Any, Optional
import cv2
import numpy as np

from canvas.scaling import crop_region
from stream_detect.ocr import get_text_from_obs_or_crop

# =========================================================================
# Reference Bounding Boxes (1920 x 1080, 2P side, [x, y, w, h] from bottom-left)
# =========================================================================
PLAY_SONGTITLE = [1541, 1000, 369, 31]
PLAY_ARTIST = [1541, 980, 369, 19]
PLAY_DIFFICULTY = [1668, 890, 197, 52]
PLAY_DIFFCULTY = PLAY_DIFFICULTY  # Alias for spelling variations

# 柱状图/目标比对图 (普通 DP 独有，对战模式为双 BGA 无柱状图)
# 2P 玩家在左侧 1P 区域显示，1P 玩家在右侧 2P 区域显示 (通过 scaling.py 自动水平镜像)
PLAY_GRAPH_HEADER = [90, 1045, 240, 30]
PLAY_GRAPH_MYBEST = [140, 195, 250, 35]


def play_songtitle(
    img: np.ndarray,
    side: str = "2P",
    obs: Optional[List[Dict[str, Any]]] = None
) -> str:
    """
    Reads the active song title from the HUD header (top-right for 2P, top-left for 1P).

    Args:
        img: OpenCV frame (BGR).
        side: Player side ("1P" or "2P").
        obs: Optional pre-run full frame OCR observations.

    Returns:
        Song title string.
    """
    raw = get_text_from_obs_or_crop(
        img=img,
        box=PLAY_SONGTITLE,
        obs=obs,
        side=side,
        reference_side="2P",
        langs=['ja-JP', 'en-US']
    )
    # Remove UI noise like trailing stage markers
    return raw.strip().rstrip(".,-_")


def play_artist(
    img: np.ndarray,
    side: str = "2P",
    obs: Optional[List[Dict[str, Any]]] = None
) -> str:
    """
    Reads the artist name from the HUD header.

    Args:
        img: OpenCV frame (BGR).
        side: Player side ("1P" or "2P").
        obs: Optional pre-run full frame OCR observations.

    Returns:
        Artist string.
    """
    raw = get_text_from_obs_or_crop(
        img=img,
        box=PLAY_ARTIST,
        obs=obs,
        side=side,
        reference_side="2P",
        langs=['ja-JP', 'en-US']
    )
    return raw.strip().rstrip(".,-_")


def classify_difficulty_by_color(crop: np.ndarray, is_result: bool = False) -> str:
    """
    Classifies IIDX chart difficulty directly from badge HSV color (zero OCR):
      - Blue   (H 86..130)  -> NORMAL
      - Yellow (H 13..42)   -> HYPER
      - Red    (H <=12/165+)-> ANOTHER
      - Purple (H 131..164) -> LEGGENDARIA
      - Green  (H 43..85)   -> BEGINNER
    """
    if crop is None or crop.size == 0:
        return ""
    roi = crop
    if is_result:
        h, w = crop.shape[:2]
        roi = crop[int(h * 0.22):int(h * 0.78), int(w * 0.08):int(w * 0.92)]
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    H, S, V = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]
    v_min = 140 if is_result else 75
    s_min = 90 if is_result else 70
    valid = (S > s_min) & (V > v_min)
    tot = int(np.sum(valid))
    if tot < 25:
        return ""
    counts = {
        "ANOTHER":     int(np.sum(valid & ((H <= 12) | (H >= 165)))),
        "HYPER":       int(np.sum(valid & (H >= 13) & (H <= 42))),
        "BEGINNER":    int(np.sum(valid & (H >= 43) & (H <= 85))),
        "NORMAL":      int(np.sum(valid & (H >= 86) & (H <= 130))),
        "LEGGENDARIA": int(np.sum(valid & (H >= 131) & (H <= 164))),
    }
    best_diff, best_cnt = max(counts.items(), key=lambda kv: kv[1])
    if best_cnt < 20 or best_cnt / float(tot) < 0.45:
        return ""
    return best_diff


def play_diffculty(
    img: np.ndarray,
    side: str = "2P",
    obs: Optional[List[Dict[str, Any]]] = None
) -> str:
    """
    Reads the chart difficulty from the HUD header badge (color-first, OCR fallback).
    """
    crop = crop_region(img, PLAY_DIFFICULTY, side=side, reference_side="2P")
    by_color = classify_difficulty_by_color(crop, is_result=False)
    if by_color:
        return by_color

    raw = get_text_from_obs_or_crop(
        img=img,
        box=PLAY_DIFFICULTY,
        obs=obs,
        side=side,
        reference_side="2P",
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


play_difficulty = play_diffculty  # Standard spelling alias


def play_level(
    img: np.ndarray,
    side: str = "2P",
    obs: Optional[List[Dict[str, Any]]] = None
) -> Optional[int]:
    """
    Reads the chart level (☆1~12) from the HUD header badge (e.g. 'LV.12').
    """
    raw = get_text_from_obs_or_crop(
        img=img,
        box=PLAY_DIFFICULTY,
        obs=obs,
        side=side,
        reference_side="2P",
        langs=['en-US']
    )
    if raw:
        normalized = raw.upper().replace('O', '0').replace('I', '1').replace('l', '1').replace('S', '5')
        m = re.search(r'(?:LV|LEVEL)[.\s]*([0-9]+)', normalized)
        if m:
            val = int(m.group(1))
            if 1 <= val <= 12:
                return val
        digits = re.findall(r'\b(1[0-2]|[1-9])\b', normalized)
        if digits:
            return int(digits[-1])
    return None


def extract_play_header(
    img: np.ndarray,
    side: str = "2P",
    obs: Optional[List[Dict[str, Any]]] = None
) -> Dict[str, Any]:
    """Helper to extract title, artist, difficulty, and level in one call."""
    return {
        "title": play_songtitle(img, side=side, obs=obs),
        "artist": play_artist(img, side=side, obs=obs),
        "difficulty": play_difficulty(img, side=side, obs=obs),
        "level": play_level(img, side=side, obs=obs)
    }


def play_has_target_graph(
    img: np.ndarray,
    side: str = "2P",
    obs: Optional[List[Dict[str, Any]]] = None
) -> bool:
    """
    判断打歌画面是否存在柱状图 (目标/配速比对图)。
    在 Beatmania IIDX 中：
    - 普通 DP：非操作侧（2P玩家在左侧1P区，1P玩家在右侧2P区）显示柱状图，顶部有 'GRAPH INFORMATION'，底部有 'MYBEST'。
    - 对战模式 (DBR / DBM)：必定没有柱状图，而是两侧双 BGA。

    返回:
        True: 存在柱状图 (判定为普通 DP)
        False: 无柱状图 (判定为对战模式 DBR/DBM)
    """
    if img is None or img.size == 0:
        return False

    # 1. 检测顶部标题区域: [90, 1045, 240, 30]
    raw_hdr = get_text_from_obs_or_crop(
        img=img,
        box=PLAY_GRAPH_HEADER,
        obs=obs,
        side=side,
        reference_side="2P",
        langs=['en-US']
    ).upper()
    if any(k in raw_hdr for k in ["GRAPH", "INFORMATION", "ORAPH", "INFO"]):
        return True

    # 2. 检测底部配速差值/MYBEST 区域: [140, 195, 250, 35]
    raw_best = get_text_from_obs_or_crop(
        img=img,
        box=PLAY_GRAPH_MYBEST,
        obs=obs,
        side=side,
        reference_side="2P",
        langs=['en-US']
    ).upper()
    if any(k in raw_best for k in ["MYBEST", "TARGET", "PACEMAKER", "BEST"]):
        return True

    return False


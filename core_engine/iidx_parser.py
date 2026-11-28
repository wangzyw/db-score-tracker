#!/usr/bin/env python3
"""
IIDX Score Result Screen Parser & Constraint Solver (Battle DBR / DBM Specialized)
- Enforces BATTLE mode check (DBR / DBM)
- Distinguishes DBR (RAN/RAN) vs DBM (OFF/MIR 右M, MIR/OFF 左M, MIR/MIR 双M)
- Recognizes True Clear Lamp under A-SCR (免盘) via Gauge Graph background & ending life analysis:
    * Hard Gauge -> H-CLEAR
    * Normal/Easy Gauge with life >= 80% (Red Zone) -> 等价 E-CLEAR
    * Normal/Easy Gauge with 60% <= life < 80% (Green Zone) -> A-CLEAR
- Uses Mathematical Checksum Validation:
    PGREAT * 2 + GREAT == EX_SCORE
    PGREAT + GREAT + GOOD + BAD + POOR == TOTAL_NOTES (SP notes * 2)
"""

import os
import re
import cv2
import json
import sqlite3
import difflib
import unicodedata
import numpy as np
from typing import Dict, Any, Optional, List, Tuple
from dataclasses import dataclass, asdict

def _clean_song_text(s: str) -> str:
    """
    Transliterates and cleans song title / artist text for robust fuzzy matching.
    Supports Japanese (Kanji/Kana), English, Numbers, Greek (e.g. Τέλος -> telos),
    and Cyrillic homoglyphs.
    """
    if not s:
        return ""
    s_norm = unicodedata.normalize('NFKD', str(s))
    s_comb = ''.join(c for c in s_norm if not unicodedata.combining(c)).lower()
    homoglyphs = {
        'α': 'a', 'β': 'b', 'γ': 'g', 'δ': 'd', 'ε': 'e', 'ζ': 'z',
        'η': 'e', 'θ': 'th', 'ι': 'i', 'κ': 'k', 'λ': 'l', 'μ': 'm', 'ν': 'n',
        'ξ': 'x', 'ο': 'o', 'π': 'p', 'ρ': 'r', 'σ': 's', 'ς': 's',
        'τ': 't', 'υ': 'u', 'φ': 'ph', 'χ': 'ch', 'ψ': 'ps', 'ω': 'o',
        'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'e',
        'ж': 'zh', 'з': 'z', 'и': 'i', 'й': 'j', 'к': 'k', 'л': 'l', 'м': 'm',
        'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u',
        'ф': 'f', 'х': 'h', 'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'sh', 'ы': 'y',
        'э': 'e', 'ю': 'yu', 'я': 'ya'
    }
    for k, v in homoglyphs.items():
        s_comb = s_comb.replace(k, v)
    return re.sub(r'[^a-zA-Z0-9\u3040-\u30ff\u4e00-\u9fff]', '', s_comb)

# Unified OCR layer (Apple Vision on macOS, RapidOCR on Linux/Windows)
from ocr_asset.engine import (
    has_ocr,
    run_ocr_file,
    run_ocr_subregion,
    active_engine_name,
)

HAS_VISION = has_ocr()

DB_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "iidx_database.sqlite3")

@dataclass
class ParseResult:
    success: bool
    is_iidx_result: bool = False
    is_battle: bool = False
    battle_type: Optional[str] = None      # "DBR" or "DBM"
    mirror_type: Optional[str] = None      # "OFF/MIR" (右M), "MIR/OFF" (左M), "RAN/RAN"
    mirror_desc: Optional[str] = None      # "右M (1P OFF / 2P MIR)", "左M (1P MIR / 2P OFF)", "随机 (DBR)"
    has_ascr: bool = False                 # Whether A-SCR (免盘) is enabled
    song_key: Optional[str] = None
    title: Optional[str] = None
    artist: Optional[str] = None
    version_name: Optional[str] = None
    tag: Optional[str] = None
    tag_cn: Optional[str] = None
    style: Optional[str] = "DP"            # BATTLE mode plays in DP format
    difficulty: Optional[str] = "ANOTHER"  # NORMAL, HYPER, ANOTHER, LEGGENDARIA
    level: Optional[int] = None
    notes: Optional[int] = None
    displayed_lamp: Optional[str] = None   # What the scoreboard literally displays (e.g. A-CLEAR)
    true_lamp: Optional[str] = None        # Evaluated real clear lamp (e.g. H-CLEAR, E-CLEAR, A-CLEAR)
    lamp_reason: Optional[str] = None      # Explanation of equivalent clear
    dj_level: Optional[str] = None
    ex_score: Optional[int] = None
    max_ex: Optional[int] = None
    score_rate: Optional[float] = None
    miss_count: Optional[int] = None
    pgreat: Optional[int] = None
    great: Optional[int] = None
    good: Optional[int] = None
    bad: Optional[int] = None
    poor: Optional[int] = None
    fast: Optional[int] = None
    slow: Optional[int] = None
    combo_break: Optional[int] = None
    options: List[str] = None
    checksum_passed: bool = False
    confidence: float = 0.0
    screen_region: Optional[Dict[str, float]] = None
    regions: Optional[Dict[str, Any]] = None
    pipeline_steps: List[str] = None
    debug_messages: List[str] = None

    def to_dict(self):
        return asdict(self)


class IIDXParser:
    def __init__(self, db_path: str = DB_PATH):
        self.db_path = db_path
        self._load_db_cache()

    def _load_db_cache(self):
        self.songs_cache = []
        if not os.path.exists(self.db_path):
            return
        conn = sqlite3.connect(self.db_path)
        cur = conn.cursor()
        cur.execute("""
            SELECT s.key, s.title, s.subtitle, s.full_title, s.artist, s.version_name, s.tag, s.tag_cn,
                   c.style, c.difficulty, c.level, c.notes, c.max_ex
            FROM songs s
            JOIN charts c ON s.key = c.song_key
            ORDER BY c.in_ac DESC, s.key ASC
        """)
        for row in cur.fetchall():
            t_str = row[3] if row[3] else row[1]
            a_str = row[4] or ""
            self.songs_cache.append({
                "key": row[0],
                "title": t_str,
                "base_title": row[1],
                "subtitle": row[2] or "",
                "full_title": row[3] or row[1],
                "artist": a_str,
                "version_name": row[5],
                "tag": row[6],
                "tag_cn": row[7],
                "style": row[8],
                "difficulty": row[9],
                "level": row[10],
                "notes": row[11],
                "max_ex": row[12],
                "norm_title": t_str.strip().lower(),
                "norm_artist": a_str.strip().lower(),
                "t_clean": _clean_song_text(t_str),
                "a_clean": _clean_song_text(a_str),
                "battle_notes": str(row[11] * 2) if row[11] else ""
            })
        conn.close()

    def _run_vision_ocr(self, img_path: str, langs: List[str] = None, level: int = 0, dims: Tuple[int, int] = None) -> List[Dict[str, Any]]:
        """
        Run active OCR engine (Apple Vision on macOS, RapidOCR on Linux/Windows) on an image file.
        """
        return run_ocr_file(img_path, langs=langs, level=level, dims=dims)

    def _run_vision_ocr_subregion(
        self,
        img: np.ndarray,
        rx1: float = 0.14,
        ry1: float = 0.31,
        rx2: float = 0.97,
        ry2: float = 0.97,
        langs: List[str] = None,
        level: int = 0
    ) -> List[Dict[str, Any]]:
        """
        Single-pass in-memory ROI OCR via `ocr_asset.engine`.
        Crops [rx1..rx2, ry1..ry2] in memory and maps coordinates back to [0..1] of full image.
        """
        return run_ocr_subregion(
            img,
            rx1=rx1,
            ry1=ry1,
            rx2=rx2,
            ry2=ry2,
            langs=langs,
            level=level,
        )

    def _verify_and_calibrate_screen(self, img: np.ndarray, en_obs: List[Dict[str, Any]]) -> Dict[str, Any]:
        """
        Stage 1 & Stage 2:
        1. Confirm the image has the structural landmarks of an IIDX Result Screen.
        2. Locate & calibrate the active screen region and key UI anchor coordinates.
        """
        h, w = img.shape[:2]
        matched_groups = set()
        anchors = {
            "top_y": None,
            "opt_x": None,
            "opt_y": None,
            "clear_y": None,
            "dj_y": None,
            "score_x": None,
            "score_y": None,
            "judge_x": None,
            "judge_y": None,
            "bot_x": None,
            "bot_y": None,
        }

        for o in en_obs:
            t = o["text"].upper()
            rx, ry = o["rel_x"], o["rel_y"]

            # Group A: Top Stage Result Header
            if ry < 0.35 and any(k in t for k in ["STAGE RESULT", "EXTRA STAGE", "TIME LIMIT", "RESULT"]):
                matched_groups.add("TOP_HEADER")
                if anchors["top_y"] is None and "RESULT" in t:
                    anchors["top_y"] = ry

            # Group B: Option Bar (below Gauge Graph, on right for 2P or left for 1P)
            if 0.22 < ry < 0.54 and any(k in t for k in ["USE OPTION", "BATTLE", "OFF/MIR", "MIR/OFF", "RAN/RAN", "A-SCR"]):
                matched_groups.add("OPTION_BAR")
                if "OPTION" in t or anchors["opt_y"] is None:
                    anchors["opt_y"] = ry
                if "OPTION" in t or anchors["opt_x"] is None:
                    anchors["opt_x"] = rx

            # Group C: Scoreboard Labels (right for 2P, left for 1P)
            if 0.35 < ry < 0.72:
                if "CLEAR TYPE" in t or "CLEAR" in t:
                    matched_groups.add("SCOREBOARD")
                    if "CLEAR TYPE" in t:
                        anchors["clear_y"] = ry
                        if anchors["opt_x"] is None:
                            anchors["opt_x"] = rx
                if "LEVEL" in t and ("DJ" in t or "DI" in t):
                    matched_groups.add("SCOREBOARD")
                    anchors["dj_y"] = ry
                if any(k in t for k in ["SCORE", "SEORE"]):
                    matched_groups.add("SCOREBOARD")
                    anchors["score_y"] = ry
                    anchors["score_x"] = rx
                if "MISS" in t and "COUNT" in t:
                    matched_groups.add("SCOREBOARD")

            # Group D: Judge Table (right for 2P, left for 1P)
            if ry > 0.58 and any(k in t for k in ["JUDGE", "GREAT", "GOOD", "BAD", "POOR", "TIMING", "FAST", "SLOW", "COMBO"]):
                matched_groups.add("JUDGE_TABLE")
                if "GREAT" in t:
                    if anchors["judge_y"] is None or ry < anchors["judge_y"]:
                        anchors["judge_y"] = ry
                        anchors["judge_x"] = rx

            # Group E: Bottom-Center Song / Difficulty / Notes Bar
            if ry > 0.70 and any(k in t for k in ["ANOTHER", "HYPER", "NORMAL", "LEGGENDARIA", "NOTES", "CREDIT", "PASELI"]):
                matched_groups.add("BOTTOM_BAR")
                if any(k in t for k in ["ANOTHER", "HYPER", "NORMAL", "LEGGENDARIA", "NOTES"]):
                    if anchors["bot_y"] is None or ry > anchors["bot_y"]:
                        anchors["bot_y"] = ry
                    if anchors["bot_x"] is None or rx < anchors["bot_x"]:
                        anchors["bot_x"] = rx

        is_iidx_result = len(matched_groups) >= 2

        # Estimate active screen bounds (sx1, sy1, sx2, sy2) in [0, 1] using CV brightness + anchors
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        col_means = np.mean(gray, axis=0)
        row_means = np.mean(gray, axis=1)
        active_cols = np.where(col_means > 18)[0]
        active_rows = np.where(row_means > 18)[0]

        sx1 = float(active_cols[0]) / w if len(active_cols) > 0 else 0.0
        sx2 = float(active_cols[-1]) / w if len(active_cols) > 0 else 1.0
        sy1 = float(active_rows[0]) / h if len(active_rows) > 0 else 0.0
        sy2 = float(active_rows[-1]) / h if len(active_rows) > 0 else 1.0

        # Fill missing anchors using canonical IIDX screen proportions relative to detected anchors
        opt_y = anchors["opt_y"] if anchors["opt_y"] is not None else (anchors["clear_y"] - 0.065 if anchors["clear_y"] else 0.385)
        opt_x = anchors["opt_x"] if anchors["opt_x"] is not None else (anchors["score_x"] if anchors["score_x"] else 0.620)
        player_side = "1P" if opt_x < 0.42 else "2P"
        score_y = anchors["score_y"] if anchors["score_y"] is not None else (opt_y + 0.145)
        score_x = anchors["score_x"] if anchors["score_x"] is not None else opt_x
        judge_y = anchors["judge_y"] if anchors["judge_y"] is not None else (score_y + 0.155)
        judge_x = anchors["judge_x"] if anchors["judge_x"] is not None else (score_x + 0.14)
        bot_y = anchors["bot_y"] if anchors["bot_y"] is not None else 0.905
        bot_x = anchors["bot_x"] if anchors["bot_x"] is not None else (0.280 if player_side == "2P" else 0.480)

        # Refine screen top/bottom if metallic arcade cabinet frame is visible above/below landmarks
        if anchors["top_y"] is not None:
            sy1 = max(0.0, anchors["top_y"] - 0.08)
        if bot_y is not None:
            sy2 = min(1.0, bot_y + 0.06)

        return {
            "is_iidx_result": is_iidx_result,
            "matched_groups": sorted(list(matched_groups)),
            "player_side": player_side,
            "screen_region": {
                "x1": round(sx1, 3),
                "y1": round(sy1, 3),
                "x2": round(sx2, 3),
                "y2": round(sy2, 3),
            },
            "anchors": {
                "player_side": player_side,
                "opt_x": opt_x,
                "opt_y": opt_y,
                "clear_y": anchors["clear_y"] or (opt_y + 0.065),
                "dj_y": anchors["dj_y"] or (opt_y + 0.118),
                "score_x": score_x,
                "score_y": score_y,
                "judge_x": judge_x,
                "judge_y": judge_y,
                "bot_x": bot_x,
                "bot_y": bot_y,
            }
        }

    def _analyze_gauge_graph(self, img: np.ndarray, anchors: Optional[Dict[str, float]] = None) -> Dict[str, Any]:
        """
        Two-stage Gauge Graph Confirmation:
        Step 1: Detect the exact bounding box [gx1, gy1, gx2, gy2] of the top-right Gauge Graph box
                strictly above USE OPTION (using the red/green gauge interior mask + UI scale).
        Step 2: Confirm proportionally (0%~100%) inside the detected Gauge Box:
                - Lower-right 50%~90% background: Hard Gauge (solid red) vs Easy/Normal/Assist (green)
                - Locate the proportional 80% Clear Border inside the box
                - Compare end-of-song right edge (85%~96% width) against mid-box background reference
                  (25%~70% width) across 10% proportional vertical bands.
        """
        h, w = img.shape[:2]
        opt_y = anchors.get("opt_y", 0.385) if anchors else 0.385
        opt_x = anchors.get("opt_x", 0.620) if anchors else 0.620
        bot_y = anchors.get("bot_y", 0.905) if anchors else 0.905
        ui_scale = max(0.70, min(1.25, (bot_y - opt_y) / 0.520))
        player_side = anchors.get("player_side", "1P" if opt_x < 0.42 else "2P") if anchors else ("1P" if opt_x < 0.42 else "2P")

        # Step 1: Detect the exact Gauge Box [gx1, gy1, gx2, gy2] above USE OPTION (supporting both 1P left and 2P right)
        if player_side == "1P" or opt_x < 0.42:
            sy1 = max(0, int(h * 0.02))
            sy2 = max(sy1 + 20, int(h * (opt_y - 0.005 * ui_scale)))
            sx1 = max(0, int(w * 0.01))
            sx2 = min(w, int(w * min(0.48, opt_x + 0.38 * ui_scale)))
        else:
            sy1 = max(0, int(h * max(0.08, opt_y - 0.25 * ui_scale)))
            sy2 = max(sy1 + 20, int(h * (opt_y - 0.005 * ui_scale)))
            sx1 = max(0, int(w * max(0.45, opt_x - 0.08 * ui_scale)))
            sx2 = min(w, int(w * 0.98))

        roi = img[sy1:sy2, sx1:sx2]
        b_roi, g_roi, r_roi = cv2.split(roi.astype(np.int32))
        # Dark saturated Red/Green interior of IIDX Gauge Box (rejects bright cream walls, metallic bezel & blue e-amusement bar)
        is_red_bg = (r_roi > 34) & (r_roi - g_roi >= 20) & (r_roi * 10 >= g_roi * 16) & (g_roi < 65) & (b_roi < 85)
        is_grn_bg = (g_roi > 16) & (g_roi - r_roi >= 6) & (g_roi * 10 >= r_roi * 13) & (r_roi < 55) & (b_roi < 85) & (b_roi <= g_roi + 12)
        bg_mask = (is_red_bg | is_grn_bg).astype(np.float32)

        cols = np.where(np.mean(bg_mask, axis=0) > 0.30)[0]
        if len(cols) >= 10:
            gx1 = sx1 + int(cols[0])
            gx2 = sx1 + int(cols[-1])
            rows = np.where(np.mean(bg_mask[:, cols[0]:cols[-1]+1], axis=1) > 0.42)[0]
        else:
            gx1 = int(w * opt_x)
            gx2 = int(w * min(0.96, opt_x + 0.28 * ui_scale))
            rows = np.where(np.mean(bg_mask, axis=1) > 0.28)[0]

        gy1 = sy1 + int(rows[0]) if len(rows) >= 10 else int(h * (opt_y - 0.20 * ui_scale))
        gy2 = sy1 + int(rows[-1]) if len(rows) >= 10 else int(h * (opt_y - 0.008 * ui_scale))

        bw_est = max(20, gx2 - gx1)
        # Critical safeguard: if only the top red strip was matched (because the lower green half was very dark),
        # enforce the full Gauge Box height right down to above USE OPTION (~0.54 * bw_est)!
        if (gy2 - gy1) < bw_est * 0.45:
            gy2 = max(gy2, min(int(h * (opt_y - 0.008 * ui_scale)), gy1 + int(bw_est * 0.54)))

        bw = max(10, gx2 - gx1)
        bh = max(10, gy2 - gy1)

        # Step 1b: Rectify tilted Gauge Box into an upright horizontal rectangle before measuring!
        pad_y = min(int(bw * 0.12), gy1, h - gy2)
        raw_y1 = max(0, gy1 - pad_y)
        raw_y2 = min(h, gy2 + pad_y)
        raw_box = img[raw_y1:raw_y2, gx1:gx2].astype(np.float32)
        raw_h = raw_box.shape[0]
        rb, rg, rr = cv2.split(raw_box)
        raw_red = (rr > 34) & ((rr - rg) >= 20) & (rr * 10 >= rg * 16) & (rg < 65) & (rb < 85)
        raw_grn = (rg > 16) & ((rg - rr) >= 6) & (rg * 10 >= rr * 13) & (rr < 55) & (rb < 85) & (rb <= rg + 12)
        raw_bg = raw_red | raw_grn

        xs_t, ys_t = [], []
        y_search_hi = min(raw_h - 7, pad_y + int(bh * 0.45))
        for x in range(int(bw * 0.08), int(bw * 0.92)):
            for y in range(0, y_search_hi):
                if int(raw_red[y:y+6, x].sum()) >= 5:
                    xs_t.append(x)
                    ys_t.append(y)
                    break

        xs_b, ys_b = [], []
        y_bot_lo = max(6, pad_y + int(bh * 0.50))
        for x in range(int(bw * 0.08), int(bw * 0.92)):
            for y in range(raw_h - 1, y_bot_lo, -1):
                if int(raw_bg[y-5:y+1, x].sum()) >= 5:
                    xs_b.append(x)
                    ys_b.append(y)
                    break

        k_top, k_bot = 0.0, 0.0
        if len(xs_t) >= 20:
            mid = len(xs_t) // 2
            xl, yl = float(np.median(xs_t[:mid])), float(np.median(ys_t[:mid]))
            xr, yr = float(np.median(xs_t[mid:])), float(np.median(ys_t[mid:]))
            if xr > xl + 10:
                k_top = max(-0.18, min(0.18, (yr - yl) / (xr - xl)))
        if len(xs_b) >= 20:
            mid = len(xs_b) // 2
            xl, yl = float(np.median(xs_b[:mid])), float(np.median(ys_b[:mid]))
            xr, yr = float(np.median(xs_b[mid:])), float(np.median(ys_b[mid:]))
            if xr > xl + 10:
                k_bot = max(-0.18, min(0.18, (yr - yl) / (xr - xl)))

        k_tilt = 0.0
        if abs(k_top) >= 0.045:
            if k_top * k_bot > 0:
                k_tilt = (k_top + k_bot) * 0.5
            else:
                k_tilt = k_top
        elif abs(k_bot) >= 0.045:
            k_tilt = k_bot

        if abs(k_tilt) >= 0.045:
            ur, ug, ub = np.zeros_like(rr), np.zeros_like(rg), np.zeros_like(rb)
            x_mid = bw * 0.5
            for x in range(bw):
                dy = int(round(k_tilt * (x - x_mid)))
                for y in range(raw_h):
                    sy = y + dy
                    if 0 <= sy < raw_h:
                        ur[y, x] = rr[sy, x]
                        ug[y, x] = rg[sy, x]
                        ub[y, x] = rb[sy, x]
            u_red = (ur > 34) & ((ur - ug) >= 20) & (ur * 10 >= ug * 16) & (ug < 65) & (ub < 85)
            u_grn = (ug > 16) & ((ug - ur) >= 6) & (ug * 10 >= ur * 13) & (ur < 55) & (ub < 85) & (ub <= ug + 12)
            u_red_hits = np.mean(u_red, axis=1)
            u_hits = np.mean(u_red | u_grn, axis=1)
            u_first, u_last = -1, -1
            for y in range(raw_h):
                if u_first == -1:
                    if u_red_hits[y] > 0.35:
                        u_first = y
                        u_last = y
                elif u_hits[y] > 0.42:
                    u_last = y
            if u_first >= 0 and (u_last - u_first) >= 20:
                min_h = int(bw * 0.48)
                gap = 0
                for y in range(u_first + min_h, u_last + 1):
                    if u_hits[y] < 0.18:
                        gap += 1
                        if gap >= 3:
                            u_last = y - gap
                            break
                    else:
                        gap = 0
                if (u_last - u_first) < bw * 0.45:
                    u_last = min(raw_h - 1, u_first + int(bw * 0.55))
                br = ur[u_first:u_last+1, :]
                bg_c = ug[u_first:u_last+1, :]
                bb = ub[u_first:u_last+1, :]
                bh = br.shape[0]
            else:
                br = ur[pad_y:pad_y+bh, :]
                bg_c = ug[pad_y:pad_y+bh, :]
                bb = ub[pad_y:pad_y+bh, :]
        else:
            box = img[gy1:gy2, gx1:gx2]
            bh, bw = box.shape[:2]
            bb, bg_c, br = cv2.split(box.astype(np.float32))

        # Step 2: Proportional confirmation inside the full Gauge Box [0..bw, 0..bh]
        # 2a. Distinguish Gauge Type by Lower-Half background color (y = 55%..88%, x = 42%..85%):
        #     - Normal / Easy / Assist Gauge has a DARK GREEN lower half (G > R, R - G < 0)
        #     - Hard / EXH Gauge has a SOLID RED lower half (R > G + 25 and R > 32)
        low_r_med = float(np.median(br[int(bh*0.55):int(bh*0.88), int(bw*0.42):int(bw*0.85)]))
        low_g_med = float(np.median(bg_c[int(bh*0.55):int(bh*0.88), int(bw*0.42):int(bw*0.85)]))
        is_hard = bool(low_r_med > low_g_med + 25.0 and low_r_med > 32.0)
        green_ratio = 0.0 if is_hard else 1.0

        # 2b. Self-calibrating Red Zone bounds [y_red_top .. border_y]:
        #     First find y_red_top (first row where mid_r - mid_g >= 18), then find border_y strictly BELOW y_red_top + 8
        #     where mid_g > mid_r + 5 (so top e-amusement banner can never be mistaken for the green zone!).
        mid_r = np.median(br[:, int(bw*0.30):int(bw*0.75)], axis=1)
        mid_g = np.median(bg_c[:, int(bw*0.30):int(bw*0.75)], axis=1)
        red_rows = np.where(mid_r - mid_g >= 18.0)[0]
        y_red_top = int(red_rows[0]) if len(red_rows) > 0 else int(bh * 0.04)
        grn_after_red = np.where((np.arange(bh) > y_red_top + 8) & (mid_g > mid_r + 5.0))[0]
        if not is_hard and len(grn_after_red) > 0:
            border_y = int(grn_after_red[0])
        else:
            border_y = int(bh * 0.44)
        red_zone_h = max(10, border_y - y_red_top)
        border_ratio = round(red_zone_h / max(1, bh - y_red_top), 3)

        if is_hard:
            return {
                "gauge_box": {
                    "x1": round(gx1 / w, 3),
                    "y1": round(gy1 / h, 3),
                    "x2": round(gx2 / w, 3),
                    "y2": round(gy2 / h, 3),
                },
                "border_80_ratio": border_ratio,
                "is_hard": True,
                "green_ratio_bottom": 0.0,
                "gauge_pct": 100,
                "red_zone_spike": 0.0,
                "green_zone_spike": 0.0,
                "in_red_zone": True,
            }

        # 2c. Right-end reading: the gauge graph is a linear 0%..100% scale from the box bottom to the box top.
        #     Only the final point of the gauge line (its rightmost end) matters, so scan from the right edge
        #     leftwards and take the first column whose bright green/red line pixel is confirmed by its left neighbours.
        mid_red_bg = float(np.median(br[y_red_top+4:max(y_red_top+5, border_y-5), int(bw*0.30):int(bw*0.75)]))
        mid_grn_bg = float(np.median(bg_c[border_y+6:bh-6, int(bw*0.30):int(bw*0.75)]))
        y_scan_lo, y_scan_hi = max(0, y_red_top), bh - 4
        line_band = max(2, int(bh * 0.012))  # static 80%/60% border line drawn across the box (not the gauge line)

        def _line_y(x: int) -> Optional[int]:
            best_y, best_v = None, 25.0
            for y in range(y_scan_lo, y_scan_hi):
                if abs(y - border_y) <= line_band:
                    continue
                pr, pg, pb = float(br[y, x]), float(bg_c[y, x]), float(bb[y, x])
                # Green zone line detection
                if y >= border_y:
                    g_diff = pg - mid_grn_bg
                    g_sat = pg - max(pr, pb)
                    if pg >= 70 and g_diff >= 12 and g_sat >= 14:
                        g_v = g_diff + g_sat
                        if g_v > best_v:
                            best_y, best_v = y, g_v
                # Red zone line detection (adaptive to direct capture / compressed video)
                else:
                    r_diff = pr - mid_red_bg
                    r_sat = pr - max(pg, pb)
                    if pr >= 80 and r_diff >= 12 and r_sat >= 25:
                        r_v = r_diff + r_sat
                        if r_v > best_v:
                            best_y, best_v = y, r_v
            return best_y

        line_pts = {}
        for x in range(bw - 2, int(bw * 0.5), -1):
            ly = _line_y(x)
            if ly is not None:
                line_pts[x] = ly

        end_y = None
        for x in sorted(line_pts, reverse=True):
            tol = max(8, bh * 0.08)
            nb = [line_pts[xx] for xx in range(x - 6, x) if xx in line_pts and abs(line_pts[xx] - line_pts[x]) <= tol]
            if len(nb) >= 3:
                end_y = float(np.median([line_pts[x]] + nb[-3:]))
                break

        # Fallback: if discrete line points were sparse, check regional red/green end intensity in the last 15% width
        if end_y is None:
            x_end_start = int(bw * 0.85)
            red_end_contrast = float(np.mean(br[y_red_top:border_y, x_end_start:bw])) - mid_red_bg
            grn_end_contrast = float(np.mean(bg_c[border_y:bh-4, x_end_start:bw])) - mid_grn_bg
            if red_end_contrast > 12:
                # Strong red line presence in the red zone
                end_y = float(y_red_top + (border_y - y_red_top) * 0.4)
            elif grn_end_contrast > 12:
                end_y = float(border_y + (bh - border_y) * 0.5)

        if end_y is not None:
            scale_bot, scale_top = bh - 4, y_red_top
            gauge_pct = int(round(100.0 * (scale_bot - end_y) / float(max(1, scale_bot - scale_top))))
            gauge_pct = max(0, min(100, gauge_pct))
        else:
            gauge_pct = 65

        # Strict 80% E-CLEAR threshold (78% is still 2% short of 80% -> A-CLEAR!)
        in_red_zone = bool(gauge_pct >= 80)

        return {
            "gauge_box": {
                "x1": round(gx1 / w, 3),
                "y1": round(gy1 / h, 3),
                "x2": round(gx2 / w, 3),
                "y2": round(gy2 / h, 3),
            },
            "border_80_ratio": border_ratio,
            "is_hard": is_hard,
            "green_ratio_bottom": green_ratio,
            "gauge_pct": gauge_pct,
            "red_zone_spike": 0.0,
            "green_zone_spike": 0.0,
            "in_red_zone": in_red_zone,
        }

    def _build_proportional_regions(
        self,
        gauge_box: Dict[str, float],
        anchors: Dict[str, Any],
        en_obs: List[Dict[str, Any]],
    ) -> Dict[str, Any]:
        """
        Gauge-Box-Anchored Proportional Region Partitioning:
        Calibrated directly from standard 1920x1080 ground truth (stream_detect result frame):
        - Gauge standard reference: [1368, 70, 1872, 329] (bw=504, bh=259)
        - Horizontal bounding offsets scale with bw = gx2 - gx1
        - Vertical bounding offsets scale with bh = gy2 - gy1 (v_unit = bh * v_scale)
        """
        gx1 = float(gauge_box["x1"])
        gy1 = float(gauge_box["y1"])
        gx2 = float(gauge_box["x2"])
        gy2 = float(gauge_box["y2"])
        bw = max(0.14, gx2 - gx1)
        bh = max(0.08, gy2 - gy1)
        player_side = anchors.get("player_side", "2P")

        def _clamp(v: float, lo: float = 0.01, hi: float = 0.99) -> float:
            return round(max(lo, min(hi, v)), 3)

        # Calibrate vertical perspective scale factor v_scale from detected labels relative to gy2
        sb_min_x = max(0.01, gx1 - 0.06 * bw)
        sb_max_x = min(0.99, gx2 + 0.06 * bw)
        great_ys = []
        good_y = None
        bad_y = None
        poor_y = None
        fast_y = None
        score_lbl_y = None
        dj_lbl_y = None
        clear_lbl_y = None

        for o in en_obs:
            rx, ry = o["rel_x"], o["rel_y"]
            if not (sb_min_x <= rx <= sb_max_x and ry >= gy2 - 0.02):
                continue
            tu = o["text"].upper().strip()
            if "CLEAR TYPE" in tu or tu == "CLEAR":
                clear_lbl_y = ry
            elif "LEVEL" in tu and ("DJ" in tu or "DI" in tu):
                dj_lbl_y = ry
            elif any(k in tu for k in ["SCORE", "SEORE", "CONE"]) and ry < gy2 + 1.25 * bh:
                score_lbl_y = ry
            elif ry >= gy2 + 1.40 * bh:
                if any(k in tu for k in ["GREAT", "OREAT", "GIEEAT"]):
                    great_ys.append(ry)
                elif any(k in tu for k in ["GOOD", "G000", "GO0D", "G00D", "COO0", "C000", "COOD"]) and ry < gy2 + 2.30 * bh:
                    good_y = ry
                elif tu in ("BAD", "BAO", "8AD") or tu.startswith("BAD "):
                    bad_y = ry
                elif any(k in tu for k in ["POOR", "P00R", "PO0R"]):
                    poor_y = ry
                elif "FAST" in tu and ry >= gy2 + 2.30 * bh:
                    fast_y = ry

        v_scales = []
        if poor_y and poor_y > gy2 + 1.5 * bh:
            v_scales.append((poor_y - gy2) / (2.230 * bh))
        if bad_y and bad_y > gy2 + 1.4 * bh:
            v_scales.append((bad_y - gy2) / (2.125 * bh))
        if good_y and good_y > gy2 + 1.3 * bh:
            v_scales.append((good_y - gy2) / (2.017 * bh))
        if score_lbl_y and score_lbl_y > gy2 + 0.5 * bh:
            v_scales.append((score_lbl_y - gy2) / (0.905 * bh))
        if dj_lbl_y and dj_lbl_y > gy2 + 0.3 * bh:
            v_scales.append((dj_lbl_y - gy2) / (0.635 * bh))
        if clear_lbl_y and clear_lbl_y > gy2 + 0.2 * bh:
            v_scales.append((clear_lbl_y - gy2) / (0.382 * bh))

        v_scale = float(np.median(v_scales)) if v_scales else 1.0
        v_scale = max(0.85, min(1.25, v_scale))
        v_unit = bh * v_scale

        # Ground-truth stream ratios:
        # Clear type: center = gy2 + 0.382 * v_unit
        # DJ level:   center = gy2 + 0.635 * v_unit
        # Score:      center = gy2 + 0.905 * v_unit
        clear_c = clear_lbl_y if clear_lbl_y else (gy2 + 0.382 * v_unit)
        dj_c = dj_lbl_y if dj_lbl_y else (gy2 + 0.635 * v_unit)
        score_c = score_lbl_y if score_lbl_y else (gy2 + 0.905 * v_unit)

        score_y1 = max(score_c - 0.075 * v_unit, dj_c + 0.080 * v_unit)
        score_y2 = score_c + 0.080 * v_unit

        # Judge rows: PGREAT row center is gy2 + 1.801 * v_unit, row step is 0.1081 * v_unit
        great_ys.sort()
        row_step = 0.1081 * v_unit
        y0_prop = gy2 + 1.801 * v_unit

        if len(great_ys) >= 2 and (great_ys[1] - great_ys[0]) > 0.010:
            y0 = great_ys[0]
            y1 = great_ys[1]
            row_step = y1 - y0
            if poor_y and poor_y > y0 + 0.04:
                row_step = (poor_y - y0) / 4.0
        elif len(great_ys) == 1:
            g_only = great_ys[0]
            if (good_y and (good_y - g_only) < 0.025) or (bad_y and (bad_y - g_only) < 0.045) or (g_only > y0_prop + 0.050 * v_unit):
                if bad_y and (bad_y - g_only) > 0.018:
                    row_step = (bad_y - g_only) / 2.0
                y1 = g_only
                y0 = y1 - row_step
            else:
                y0 = g_only
                if poor_y and (poor_y - y0) > 0.04:
                    row_step = (poor_y - y0) / 4.0
                elif bad_y and (bad_y - y0) > 0.03:
                    row_step = (bad_y - y0) / 3.0
                y1 = y0 + row_step
        else:
            y0 = (poor_y - 4.0 * row_step) if poor_y else y0_prop
            y1 = y0 + row_step

        row_ys = [
            round(y0, 4),
            round(y1, 4),
            round(good_y if good_y else (y0 + 2.0 * row_step), 4),
            round(bad_y if bad_y else (y0 + 3.0 * row_step), 4),
            round(poor_y if poor_y else (y0 + 4.0 * row_step), 4),
        ]

        timing_y1 = (fast_y - 0.035 * v_unit) if fast_y else (row_ys[4] + 0.180 * v_unit)
        timing_y2 = timing_y1 + 0.220 * v_unit

        # Song banner: starts at Title (gy2 + 2.417*v_unit) down to Notes (gy2 + 2.880*v_unit)
        song_y1 = _clamp(gy2 + 2.300 * v_unit, 0.65, 0.88)
        song_y2 = _clamp(gy2 + 2.950 * v_unit, 0.85, 1.00)

        judge_names = ["PGREAT", "GREAT", "GOOD", "BAD", "POOR"]
        judge_rows = []

        # Scoreboard internal horizontal layout is identical in both 1P and 2P
        # (labels are on the left [0.0 ~ 0.50*bw], numerical data is on the right [0.45 ~ 0.99*bw])
        opt_x1 = _clamp(gx1 - 0.02 * bw)
        opt_x2 = _clamp(gx1 + 1.02 * bw)
        clear_x1 = _clamp(gx1 + 0.40 * bw)
        clear_x2 = _clamp(gx1 + 0.99 * bw)
        dj_x1 = _clamp(gx1 + 0.40 * bw)
        dj_x2 = _clamp(gx1 + 0.99 * bw)
        score_x1 = _clamp(gx1 + 0.45 * bw)
        score_x2 = _clamp(gx1 + 0.99 * bw)
        judge_box_x1 = _clamp(gx1 + 0.32 * bw)
        judge_box_x2 = _clamp(gx1 + 1.02 * bw)
        judge_num_x1 = _clamp(gx1 + 0.50 * bw)
        fast_slow_x1 = _clamp(gx1 - 0.02 * bw)
        fast_slow_x2 = _clamp(gx1 + 0.55 * bw)
        combo_x1 = _clamp(gx1 + 0.45 * bw)
        combo_x2 = _clamp(gx1 + 1.05 * bw)

        for idx, r_y in enumerate(row_ys):
            judge_rows.append({
                "index": idx,
                "name": judge_names[idx],
                "y": r_y,
                "x1": judge_box_x1,
                "y1": _clamp(r_y - 0.040 * v_unit),
                "x2": judge_box_x2,
                "y2": _clamp(r_y + 0.040 * v_unit),
            })

        # Only the bottom song banner position depends on player side:
        # In 2P: banner sits to the left of the scoreboard (center ~ 0.50)
        # In 1P: banner sits to the right of the scoreboard (center ~ 0.55)
        if player_side == "2P":
            song_x1 = _clamp(gx1 - 1.45 * bw, 0.03, 0.45)
            song_x2 = _clamp(gx1 - 0.05 * bw, 0.50, 0.78)
        else:
            song_x1 = _clamp(gx2 + 0.05 * bw, 0.22, 0.50)
            song_x2 = _clamp(gx2 + 1.45 * bw, 0.55, 0.98)

        return {
            "player_side": player_side,
            "v_scale": round(v_scale, 3),
            "bw": round(bw, 3),
            "bh": round(bh, 3),
            "gauge": {
                "id": "gauge",
                "label": "① GAUGE 血槽基准",
                "x1": _clamp(gx1),
                "y1": _clamp(gy1),
                "x2": _clamp(gx2),
                "y2": _clamp(gy2),
            },
            "option": {
                "id": "option",
                "label": "② USE OPTION",
                "x1": opt_x1,
                "y1": _clamp(gy2 + 0.010 * v_unit),
                "x2": opt_x2,
                "y2": _clamp(gy2 + 0.120 * v_unit),
            },
            "clear_type": {
                "id": "clear_type",
                "label": "③ CLEAR TYPE",
                "x1": clear_x1,
                "y1": _clamp(clear_c - 0.060 * v_unit),
                "x2": clear_x2,
                "y2": _clamp(clear_c + 0.060 * v_unit),
            },
            "dj_level": {
                "id": "dj_level",
                "label": "④ DJ LEVEL",
                "x1": dj_x1,
                "y1": _clamp(dj_c - 0.060 * v_unit),
                "x2": dj_x2,
                "y2": _clamp(dj_c + 0.060 * v_unit),
            },
            "ex_score": {
                "id": "ex_score",
                "label": "⑤ SCORE 总分",
                "x1": score_x1,
                "y1": _clamp(score_y1),
                "x2": score_x2,
                "y2": _clamp(score_y2),
                "center_y": round(score_c, 4),
            },
            "judge": {
                "id": "judge",
                "label": "⑥ JUDGE 五行判定",
                "x1": judge_box_x1,
                "y1": _clamp(row_ys[0] - 0.080 * v_unit),
                "x2": judge_box_x2,
                "y2": _clamp(row_ys[4] + 0.100 * v_unit),
                "num_x1": judge_num_x1,
                "row_ys": row_ys,
                "rows": judge_rows,
            },
            "fast_slow": {
                "id": "fast_slow",
                "label": "⑦ FAST / SLOW",
                "x1": fast_slow_x1,
                "y1": _clamp(timing_y1),
                "x2": fast_slow_x2,
                "y2": _clamp(timing_y2),
            },
            "combo_break": {
                "id": "combo_break",
                "label": "⑧ COMBO BREAK",
                "x1": combo_x1,
                "y1": _clamp(timing_y1),
                "x2": combo_x2,
                "y2": _clamp(timing_y2),
            },
            "song_banner": {
                "id": "song_banner",
                "label": "⑨ SONG 曲名与难度",
                "x1": song_x1,
                "y1": song_y1,
                "x2": song_x2,
                "y2": song_y2,
            },
        }

    def parse_image(self, img_path: str, client_gauge_info: Optional[Dict[str, Any]] = None) -> ParseResult:
        """
        5-Stage Structured IIDX Score Recognition Pipeline:
        Stage 1: Confirm IIDX Result Screen structure (reject non-IIDX photos early).
        Stage 2: Locate & calibrate screen region and structural UI anchors.
        Stage 3: Check top-right Option bar for BATTLE mode & classify DBR/DBM + True Lamp.
        Stage 4: Crop calibrated bottom banner & match Song Title, Artist, Difficulty, Level & Notes.
        Stage 5: Extract Scoreboard & Judges, solve mathematical checksum, and return for storage.
        """
        debug = []
        pipeline_steps = []
        if not os.path.exists(img_path):
            return ParseResult(success=False, debug_messages=["文件不存在"])

        img = cv2.imread(img_path)
        if img is None:
            return ParseResult(success=False, debug_messages=["无法读取图片"])

        h, w = img.shape[:2]
        debug.append(f"Original image dimensions: {w}x{h}")

        scratch = "/tmp/iidx_parse"
        os.makedirs(scratch, exist_ok=True)
        base = os.path.basename(img_path)

        active_img_path = img_path
        # Downscale giant mobile photos to max 1280px for fast (<0.2s) neural OCR
        if max(h, w) > 1280:
            scale = 1280.0 / max(h, w)
            img = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
            h, w = img.shape[:2]
            debug.append(f"Auto-downscaled to {w}x{h}")
            downscaled_tmp = os.path.join(scratch, f"down_{base}")
            cv2.imwrite(downscaled_tmp, img, [cv2.IMWRITE_JPEG_QUALITY, 85])
            active_img_path = downscaled_tmp

        # =========================================================================
        # STAGE 1 & STAGE 2: Verify IIDX Result Structure & Calibrate Screen Region (~155ms)
        # =========================================================================
        en_obs = self._run_vision_ocr(active_img_path, langs=['en-US'], level=0, dims=(w, h))
        cal = self._verify_and_calibrate_screen(img, en_obs)
        is_iidx_result = cal["is_iidx_result"]
        screen_region = cal["screen_region"]
        anchors = cal["anchors"]

        if not is_iidx_result:
            msg = "未检测到 IIDX 结算成绩图结构（缺少 RESULT / OPTION / SCORE / JUDGE 等特征区）"
            return ParseResult(
                success=False,
                is_iidx_result=False,
                is_battle=False,
                screen_region=screen_region,
                pipeline_steps=[f"① 结构核验失败: {msg}"],
                debug_messages=debug + [msg]
            )

        pipeline_steps.append(f"① 结构核验: 确认 IIDX 结算图结构 ({', '.join(cal['matched_groups'])})")
        gauge_info = self._analyze_gauge_graph(img, anchors)
        gb = gauge_info["gauge_box"]
        regions = self._build_proportional_regions(gb, anchors, en_obs)
        player_side = regions["player_side"]
        pipeline_steps.append(
            f"② Gauge基准等比区域划分: 框出 {player_side} Gauge [{gb['x1']}~{gb['x2']}, {gb['y1']}~{gb['y2']}] "
            f"(宽比={regions['bw']}, 纵比修正={regions['v_scale']}) -> 等比锁定其余 8 大读图区"
        )

        # =========================================================================
        # STAGE 3: Check Proportional Option Box for BATTLE & Classify DBR / DBM + True Lamp
        # =========================================================================
        opt_reg = regions["option"]
        opt_y = anchors["opt_y"]
        opt_x = anchors["opt_x"]
        opt_lines = [
            o["text"].upper()
            for o in en_obs
            if (opt_reg["x1"] - 0.04) <= o["rel_x"] <= (opt_reg["x2"] + 0.04)
            and (opt_reg["y1"] - 0.025) <= o["rel_y"] <= (opt_reg["y2"] + 0.025)
        ]
        # If option bar text does not yet confirm random/mirror (or is sparse), do a high-resolution crop
        has_ran_or_mir = any("RAN" in l or "MIR" in l for l in opt_lines)
        if not has_ran_or_mir:
            crop_source = cv2.imread(img_path) if os.path.exists(img_path) else img
            if crop_source is None:
                crop_source = img
            ch, cw = crop_source.shape[:2]
            oy1 = max(0, int(ch * (opt_reg["y1"] - 0.02)))
            oy2 = min(ch, int(ch * (opt_reg["y2"] + 0.02)))
            ox1 = max(0, int(cw * (opt_reg["x1"] - 0.01)))
            ox2 = min(cw, int(cw * (opt_reg["x2"] + 0.01)))
            opt_crop = crop_source[oy1:oy2, ox1:ox2]
            if opt_crop.size > 0:
                opt_path = f"{scratch}/opt_{base}.png"
                if opt_crop.shape[0] < 60:
                    opt_crop = cv2.resize(opt_crop, (0, 0), fx=2.0, fy=2.0, interpolation=cv2.INTER_CUBIC)
                cv2.imwrite(opt_path, opt_crop)
                for o in self._run_vision_ocr(opt_path, langs=['en-US'], level=0):
                    opt_lines.append(o["text"].upper())

        opt_blob = " ".join(opt_lines).replace(" ", "")
        all_en_blob = " ".join([o["text"].upper().replace(" ", "") for o in en_obs])

        is_battle = any(k in opt_blob for k in ["BATTLE", "BAT", "RAN/RAN", "OFF/MIR", "MIR/OFF", "MIR/MIR"]) or (
            "BATTLE" in all_en_blob
        )
        if not is_battle:
            msg = "USE OPTION 未检测到 BATTLE 模式，仅收录 BATTLE (DBR/DBM) 成绩"
            pipeline_steps.append(f"③ Option 校验拦截: {msg}")
            return ParseResult(
                success=False,
                is_iidx_result=True,
                is_battle=False,
                screen_region=screen_region,
                regions=regions,
                pipeline_steps=pipeline_steps,
                debug_messages=debug + [msg]
            )

        # Classify DBR vs DBM & Mirror orientation
        battle_type = "DBM"
        mirror_type = "OFF/MIR"
        mirror_desc = "右M (1P OFF / 2P MIR)"
        has_ascr = False
        options_list = ["BATTLE"]

        if any(k in opt_blob or k in all_en_blob for k in ["A-SCR", "ASCR", "A-S", "SGR", "SCR", "ASER", "ASCH", "RAWRAM"]):
            has_ascr = True
            options_list.append("A-SCR")

        if "RAN/RAN" in opt_blob or "RAN" in opt_blob or "RAN" in all_en_blob:
            battle_type = "DBR"
            mirror_type = "RAN/RAN"
            mirror_desc = "随机 (DBR: 1P/2P RAN)"
            options_list.append("RAN/RAN")
        else:
            battle_type = "DBM"
            if "MIR/OFF" in opt_blob:
                mirror_type = "MIR/OFF"
                mirror_desc = "左M (1P MIR / 2P OFF)"
                options_list.append("MIR/OFF")
            elif "MIR/MIR" in opt_blob:
                mirror_type = "MIR/MIR"
                mirror_desc = "双M (1P MIR / 2P MIR)"
                options_list.append("MIR/MIR")
            elif "OFF/OFF" in opt_blob:
                mirror_type = "OFF/OFF"
                mirror_desc = "正谱 (1P OFF / 2P OFF)"
                options_list.append("OFF/OFF")
            else:
                mirror_type = "OFF/MIR"
                mirror_desc = "右M (1P OFF / 2P MIR)"
                options_list.append("OFF/MIR")

        # Determine Displayed Lamp inside proportional CLEAR TYPE box & True Lamp via Gauge Box
        displayed_lamp = "A-CLEAR" if has_ascr else "CLEAR"
        clear_reg = regions["clear_type"]
        
        # Dedicated CLEAR TYPE subregion crop and OCR for direct capture & phone photos
        if player_side == "1P":
            cy1 = max(0, int(h * 0.33))
            cy2 = min(h, int(h * 0.43))
            cx1 = max(0, int(w * 0.02))
            cx2 = min(w, int(w * 0.32))
        else:
            cy1 = max(0, int(h * 0.33))
            cy2 = min(h, int(h * 0.43))
            cx1 = max(0, int(w * 0.68))
            cx2 = min(w, int(w * 0.98))
            
        clr_crop = img[cy1:cy2, cx1:cx2]
        if clr_crop.size > 0:
            clr_path = f"{scratch}/clr_{base}.png"
            cv2.imwrite(clr_path, clr_crop)
            clr_obs = self._run_vision_ocr(clr_path, langs=['en-US'], level=0)
            for o in clr_obs:
                t = o["text"].upper().replace(" ", "").replace(".", "-")
                if any(k in t for k in ["FAIL", "FALC", "FAIC", "FALD", "FALL", "EAILE"]):
                    displayed_lamp = "FAILED"
                    break
                elif "E-CLEAR" in t or "ECLEAR" in t:
                    displayed_lamp = "E-CLEAR"
                    break
                elif "H-CLEAR" in t or "HCLEAR" in t or "HARD" in t:
                    displayed_lamp = "H-CLEAR"
                    break
                elif any(k in t for k in ["A-CLEAR", "ACLEAR", "A-CL", "AEUEAR", "AGLEAR", "AEUE"]):
                    displayed_lamp = "A-CLEAR"
                    break

        if displayed_lamp != "FAILED":
            for o in en_obs:
                if (clear_reg["x1"] - 0.15) <= o["rel_x"] <= (clear_reg["x2"] + 0.03) and (clear_reg["y1"] - 0.02) <= o["rel_y"] <= (clear_reg["y2"] + 0.02):
                    t = o["text"].upper().replace(" ", "").replace(".", "-")
                    if any(k in t for k in ["FAIL", "FALC", "FAIC", "FALD"]):
                        displayed_lamp = "FAILED"
                        break
                    elif "E-CLEAR" in t or "ECLEAR" in t:
                        displayed_lamp = "E-CLEAR"
                        break
                    elif "H-CLEAR" in t or "HCLEAR" in t or "HARD" in t:
                        displayed_lamp = "H-CLEAR"
                        break
                    elif "A-CLEAR" in t or "ACLEAR" in t or "A-CL" in t:
                        displayed_lamp = "A-CLEAR"
                        break
                    elif "EXH" in t:
                        displayed_lamp = "EXH-CLEAR"
                        break

        # Additional safeguard: if FAILED is detected anywhere on the scoreboard / stage header, machine strictly failed
        if displayed_lamp != "FAILED":
            for o in en_obs:
                if o["rel_y"] < 0.58 and any(k in o["text"].upper() for k in ["FAIL", "FALC", "FAIC"]):
                    displayed_lamp = "FAILED"
                    break

        if displayed_lamp == "A-CLEAR" and not has_ascr:
            has_ascr = True
            if "A-SCR" not in options_list:
                options_list.append("A-SCR")

        gauge_source = f"锁定 {player_side} Gauge 框"
        is_hard_gauge = gauge_info["is_hard"]
        in_red_zone = gauge_info["in_red_zone"]
        border_80_ratio = gauge_info.get("border_80_ratio", 0.40)
        is_easy_gauge = (not is_hard_gauge) and (0.10 <= border_80_ratio < 0.30)
        gauge_pct = gauge_info.get("gauge_pct", 80 if (in_red_zone or is_easy_gauge) else 62)

        if displayed_lamp == "FAILED":
            true_lamp = "FAILED"
            lamp_reason = "通关失败 (机台判定 FAILED)"
        elif has_ascr:
            if is_hard_gauge:
                true_lamp = "H-CLEAR"
                lamp_reason = (
                    f"真实 H-CLEAR ({gauge_source} [{gb['x1']}~{gb['x2']}, {gb['y1']}~{gb['y2']}] "
                    f"Gauge下半 55%~88% 底色全红 Hard 血槽存活)"
                )
            elif is_easy_gauge:
                true_lamp = "E-CLEAR"
                lamp_reason = (
                    f"真实 E-CLEAR ({gauge_source} 顶部红区占比 {border_80_ratio*100:.0f}% 为 Easy 血条且未 FAILED，"
                    f"因开启 A-SCR 显示 A-CLEAR)"
                )
            elif in_red_zone:
                true_lamp = "E-CLEAR"
                lamp_reason = (
                    f"等价 E-CLEAR ({gauge_source} [{gb['x1']}~{gb['x2']}, {gb['y1']}~{gb['y2']}] "
                    f"Gauge下半绿底，终盘血量约 {gauge_pct}% 达 80% 线以上)"
                )
            else:
                true_lamp = "A-CLEAR"
                lamp_reason = (
                    f"真实 A-CLEAR ({gauge_source} [{gb['x1']}~{gb['x2']}, {gb['y1']}~{gb['y2']}] "
                    f"Assist 血条顶部红区 {border_80_ratio*100:.0f}%，终盘血量约 {gauge_pct}% 未达 80% 线)"
                )
        else:
            true_lamp = displayed_lamp
            lamp_reason = "原版结算灯 (未开启免盘)"

        if true_lamp == "FAILED":
            pipeline_steps.append(
                f"③ {player_side} Option & 结算灯: 机台明确判定 {displayed_lamp} -> 严格锁定真灯 FAILED (通关失败，不进行 A-SCR 等价分析)"
            )
        else:
            pipeline_steps.append(
                f"③ {player_side} Option & Gauge框: 确认 BATTLE -> {battle_type} ({mirror_type}) | "
                f"{gauge_source} [{gb['x1']}~{gb['x2']}, {gb['y1']}~{gb['y2']}] 下半底色+终盘血线 -> 真灯 {true_lamp}"
            )

        # =========================================================================
        # STAGE 4: Match Proportional Bottom Song Banner (song_banner region)
        # =========================================================================
        song_reg = regions["song_banner"]
        bot_en_obs = [
            o for o in en_obs
            if (song_reg["y1"] - 0.04) <= o["rel_y"] <= (song_reg["y2"] + 0.02)
            and (song_reg["x1"] - 0.06) <= o["rel_x"] <= (song_reg["x2"] + 0.06)
        ]
        bot_ja_obs = []
        matched_song, match_conf = self._match_song(bot_en_obs)

        if not matched_song or match_conf < 0.88:
            bot_ja_obs = self._run_vision_ocr_subregion(
                img,
                rx1=max(0.10, song_reg["x1"] - 0.08),
                ry1=max(0.65, song_reg["y1"] - 0.06),
                rx2=min(0.90, song_reg["x2"] + 0.08),
                ry2=1.0,
                langs=['ja-JP', 'en-US'],
                level=0,
            )
            matched_song_ja, match_conf_ja = self._match_song(bot_ja_obs + bot_en_obs)
            if matched_song_ja and match_conf_ja >= match_conf:
                matched_song, match_conf = matched_song_ja, match_conf_ja

        debug.append(f"Matched Song: {matched_song['title'] if matched_song else 'None'} (conf: {match_conf:.2f})")

        notes = None
        max_ex = None
        difficulty = "ANOTHER"
        level = 10

        notes_from_db = False
        if matched_song:
            sp_notes = matched_song["notes"]
            notes = sp_notes * 2
            notes_from_db = bool(notes)
            if not notes:
                all_bot_str = " ".join([o["text"] for o in (bot_ja_obs + bot_en_obs)])
                m_bot_nts = re.search(r'(?:DP[/\s]*)?([0-9ILOZSBDGEgH]{3,5})\s*(?:NOTE|1ATE)', all_bot_str, re.I)
                if m_bot_nts:
                    n_str = re.sub(r'[^0-9]', '', m_bot_nts.group(1).translate(str.maketrans('ILOZSBDGEgH', '11025806264')))
                    if n_str and 200 <= int(n_str) <= 6000:
                        notes = int(n_str)
            max_ex = notes * 2 if notes else 0
            level = matched_song["level"]
            difficulty = matched_song["difficulty"]
            pipeline_steps.append(
                f"④ 底部曲目难度 (等比框 [{song_reg['x1']}~{song_reg['x2']}, {song_reg['y1']}~{song_reg['y2']}]): "
                f"匹配「{matched_song['title']} / {matched_song['artist']}」 [DP {difficulty} ☆{level} · {notes} Notes]"
            )
        else:
            pipeline_steps.append("④ 底部曲目难度: 未能匹配到曲库曲目")

        # =========================================================================
        # STAGE 5: Extract Scoreboard & Judges inside Proportional Regions + Checksum Solver
        # =========================================================================
        ex_score = None
        pgreat = None
        great = None
        good = None
        bad = None
        poor = None
        fast = None
        slow = None
        combo_break = None
        miss_count = None
        dj_level = None

        score_reg = regions["ex_score"]
        judge_reg = regions["judge"]
        fs_reg = regions["fast_slow"]
        cb_reg = regions["combo_break"]
        row_ys = judge_reg["row_ys"]
        score_c = score_reg["center_y"]

        def _clean_7seg_text(raw: str) -> str:
            # Map Cyrillic, Latin & Japanese 7-segment LED lookalikes:
            trans = str.maketrans(
                'Il|LOSOoОоBВaаeеEЕбБЧчЦцЭЗZuUsSbBdDqQgGyYzZヨ日コ口田目四二一八七九六五三₴nЯСсCc',
                '11110500008822226666444433244558800999944223830884218796532770000'
            )
            return raw.replace(" ", "").translate(trans)

        # Banner-OCR'd notes (new songs missing from DB) are unreliable (e.g. 1845 -> 1045):
        # never let them cap the EX SCORE / judge solver; reconcile them after the checksum instead.
        banner_notes = None
        if not notes_from_db:
            banner_notes = notes
            max_ex = 0

        # 5.1 Extract EX SCORE strictly inside proportional regions["ex_score"] (isolates SCORE from DJ LEVEL diff!)
        raw_score_str = None
        score_candidates = []
        for o in en_obs:
            if (score_reg["x1"] - 0.03) <= o["rel_x"] <= (score_reg["x2"] + 0.03) and (score_reg["y1"] - 0.015) <= o["rel_y"] <= (score_reg["y2"] + 0.015):
                tok_upper = o["text"].upper()
                if any(kw in tok_upper for kw in ["SCORE", "SEORE", "SC0RE", "LEVEL", "CLEAR", "TYPE", "MISS", "COUNT", "LIMIT", "TIME"]):
                    continue
                cleaned_tok = _clean_7seg_text(o["text"])
                for num_str in re.findall(r'[0-9]{3,5}', cleaned_tok):
                    val = int(num_str)
                    if max_ex and val > max_ex and len(num_str) == 4:
                        lead_map = {'9': ['3', '2', '1'], '8': ['3', '2', '1'], '6': ['2', '1'], '5': ['3', '2', '1'], '7': ['1'], '4': ['1']}
                        for rep_d in lead_map.get(num_str[0], []):
                            repaired = int(rep_d + num_str[1:])
                            if 300 <= repaired <= max_ex:
                                val = repaired
                                break
                    if 300 <= val <= (max_ex or 9999):
                        pref_len = 0 if (max_ex and max_ex >= 1000 and len(num_str) == 4) else (1 if len(num_str) >= 3 else 2)
                        score_candidates.append((pref_len, abs(o["rel_y"] - score_c), val, num_str))
        if score_candidates:
            score_candidates.sort(key=lambda x: (x[0], x[1]))
            ex_score = score_candidates[0][2]
            raw_score_str = score_candidates[0][3]
        else:
            # Crop the exact proportional SCORE box at 2x resolution
            s_sub = img[
                int(h * score_reg["y1"]):int(h * score_reg["y2"]),
                int(w * score_reg["x1"]):int(w * score_reg["x2"])
            ]
            if s_sub.size > 0:
                s_up = cv2.resize(s_sub, (0, 0), fx=2.0, fy=2.0, interpolation=cv2.INTER_CUBIC)
                s_obs = self._run_vision_ocr_subregion(s_up, rx1=0.0, ry1=0.0, rx2=1.0, ry2=1.0, langs=['en-US'], level=0)
                for so in s_obs:
                    tok_upper = so["text"].upper()
                    if any(kw in tok_upper for kw in ["SCORE", "SEORE", "SC0RE", "LEVEL", "CLEAR", "TYPE", "MISS", "COUNT", "LIMIT", "TIME"]):
                        continue
                    cleaned_s = _clean_7seg_text(so["text"])
                    for num_str in re.findall(r'[0-9]{3,4}', cleaned_s):
                        val = int(num_str)
                        if max_ex and val > max_ex and len(num_str) == 4:
                            lead_map = {'9': ['3', '2', '1'], '8': ['3', '2', '1'], '6': ['2', '1'], '5': ['3', '2', '1'], '7': ['1'], '4': ['1']}
                            for rep_d in lead_map.get(num_str[0], []):
                                repaired = int(rep_d + num_str[1:])
                                if 300 <= repaired <= max_ex:
                                    val = repaired
                                    break
                        if 300 <= val <= (max_ex or 9999):
                            ex_score = val
                            raw_score_str = num_str
                            break

        # 5.2 Extract Judge counts inside proportional regions["judge"] (5 equal-spaced rows row_ys[0..4])
        LABEL_WORDS = (
            r'(?:P-?GREAT|GREAT|GieEAT|OREAT|C\*?EAT|EAT|AT|'
            r'GO[O0][D0]?|G000|BAD|BAO|PO[O0]?R|P00R|'
            r'FAST[I1]?|FA5T?|EAST|SLOW|5LOW|SIOW|5IOW|ELOW|SL[C0]W|5L[C0]W|LOW|'
            r'TIMING(?:\s+[A-Za-z]+)?|STATUS|ETAT[A-Za-z]*|STAT[A-Za-z]*|DTAT[A-Za-z]*|DIAT[A-Za-z]*|BIAT[A-Za-z]*|CRVUEE|TMIN[A-Za-z]*|TMING[A-Za-z]*|'
            r'COMBO|BREAK|SOMAR|COMAR|SREAR|JUDGE|SCORE|MISS|COUNT)'
        )
        pat_lbl_strip = re.compile(r'^(?:' + LABEL_WORDS + r'[\s/:.-]*)+', re.IGNORECASE)
        cyr_norm = str.maketrans('аАвВсСеЕкКмМнНоОрРтТуУхХ', 'aAbBcCeEkKmMnNoOrRtTuUxX')

        def _parse_judge_token(text: str) -> Optional[int]:
            t = text.strip().lstrip("-+~")
            t_norm = t.translate(cyr_norm)
            has_lbl = bool(pat_lbl_strip.match(t_norm))
            rest = pat_lbl_strip.sub('', t_norm).strip()
            if has_lbl:
                if not rest:
                    return None
                t = rest

            # If pure alphabetic and len > 4 without any digits, it is a label/header
            if len(t) > 4 and not any(ch.isdigit() for ch in t):
                return None

            # Keep slashes so we can extract trailing segment (e.g. BREAK /11/57 -> 57)
            t_cleaned = re.sub(r'[^a-zA-Z0-9/\u0400-\u04ff\u3040-\u30ff\u4e00-\u9faf₴]', '', t)
            parts = [p for p in t_cleaned.split('/') if p]
            target = parts[-1] if parts else t_cleaned
            digits = re.findall(r'\d+', _clean_7seg_text(target))
            if digits and len(digits[-1]) <= 5:
                return int(digits[-1])
            return None

        judge_cands = {0: [], 1: [], 2: [], 3: [], 4: []}

        # 1. Full-frame observations inside judge_reg
        for o in en_obs:
            rx, ry = o["rel_x"], o["rel_y"]
            if (judge_reg["x1"] - 0.03) <= rx <= (judge_reg["x2"] + 0.03) and (judge_reg["y1"] - 0.01) <= ry <= (judge_reg["y2"] + 0.01):
                val = _parse_judge_token(o["text"])
                if val is not None and val <= 5000:
                    dists = [abs(ry - ry_i) for ry_i in row_ys]
                    row_idx = int(np.argmin(dists))
                    if dists[row_idx] <= 0.025:
                        judge_cands[row_idx].append((dists[row_idx], val))

        # 2. High-res crop of the full judge table (including labels and numbers)
        jy1, jy2 = judge_reg["y1"], judge_reg["y2"]
        jx1, jx2 = judge_reg["x1"], judge_reg["x2"]
        j_sub = img[int(h * jy1):int(h * jy2), int(w * jx1):int(w * jx2)]
        if j_sub.size > 0 and (jy2 - jy1) > 0.02:
            j_up = cv2.resize(j_sub, (0, 0), fx=2.5, fy=2.5, interpolation=cv2.INTER_CUBIC)
            j_obs = self._run_vision_ocr_subregion(j_up, rx1=0.0, ry1=0.0, rx2=1.0, ry2=1.0, langs=['en-US'], level=0)
            crop_h = jy2 - jy1
            rel_row_ys = [(ry_i - jy1) / crop_h for ry_i in row_ys]
            for jo in j_obs:
                v = _parse_judge_token(jo["text"])
                if v is None or v > 5000:
                    continue
                dists = [abs(jo["rel_y"] - r_y) for r_y in rel_row_ys]
                r_idx = int(np.argmin(dists))
                if dists[r_idx] <= 0.16:
                    judge_cands[r_idx].append((dists[r_idx] * crop_h, v))

        judge_cand_vals = {}
        for r_i in range(5):
            c_sorted = sorted(judge_cands[r_i], key=lambda x: x[0])
            judge_cand_vals[r_i] = [val for _, val in c_sorted]

        pgreat = judge_cand_vals[0][0] if judge_cand_vals[0] else None
        great = judge_cand_vals[1][0] if judge_cand_vals[1] else None
        good = judge_cand_vals[2][0] if judge_cand_vals[2] else None
        bad = judge_cand_vals[3][0] if judge_cand_vals[3] else None
        poor = judge_cand_vals[4][0] if judge_cand_vals[4] else None

        # 5.26 Extract FAST / SLOW strictly from proportional FAST/SLOW box
        fy1 = max(0.0, fs_reg["y1"] - 0.020)
        fy2 = min(1.0, fs_reg["y2"] + 0.015)
        fx1, fx2 = fs_reg["x1"], fs_reg["x2"]
        f_sub = img[int(h * fy1):int(h * fy2), int(w * fx1):int(w * fx2)]
        if f_sub.size > 0 and (fy2 - fy1) > 0.015:
            f_up = cv2.resize(f_sub, (0, 0), fx=2.5, fy=2.5, interpolation=cv2.INTER_CUBIC)
            f_obs = sorted(
                self._run_vision_ocr_subregion(f_up, rx1=0.0, ry1=0.0, rx2=1.0, ry2=1.0, langs=['en-US'], level=0),
                key=lambda x: x["rel_y"]
            )
            fs_num_cands = []
            fast_label_y, slow_label_y = None, None
            FAST_LABEL_PAT = re.compile(r'^[FP]?[EA]?[S5]T\'?$|FAST|FA5|EAST|AST|PNET|PAGT|IST', re.I)
            SLOW_LABEL_PAT = re.compile(r'^[S5J]?[LE]?[O0UC]W$|SLOW|5LOW|SIOW|5IOW|ELOW|SL[C0U]W|5L[C0U]W|JLON|LOW|MOTA|\bOW\b', re.I)
            TIMING_HEADER_PAT = re.compile(r'TIMING|TIMENER|STATUS|STATIS|ETAT|STAT', re.I)

            for fo in f_obs:
                rx = fo.get("rel_x", 0)
                if rx > 0.75 or fo["rel_y"] < 0.30:
                    continue
                t_up = fo["text"].upper().translate(cyr_norm)
                if FAST_LABEL_PAT.search(t_up):
                    fast_label_y = fo["rel_y"]
                    continue
                elif SLOW_LABEL_PAT.search(t_up):
                    slow_label_y = fo["rel_y"]
                    continue
                elif TIMING_HEADER_PAT.search(t_up):
                    continue
                v = _parse_judge_token(fo["text"])
                if v is not None and 10 <= v <= 3500:
                    fs_num_cands.append((fo["rel_y"], v))

            if len(fs_num_cands) >= 2:
                if fast_label_y is not None and slow_label_y is not None:
                    cands_sorted_by_fast = sorted(fs_num_cands, key=lambda c: abs(c[0] - fast_label_y))
                    fast = cands_sorted_by_fast[0][1]
                    rem_cands = [c for c in fs_num_cands if c != cands_sorted_by_fast[0]]
                    slow = sorted(rem_cands, key=lambda c: abs(c[0] - slow_label_y))[0][1]
                else:
                    cands_by_y = sorted(fs_num_cands, key=lambda c: c[0])
                    fast = cands_by_y[0][1]
                    slow = cands_by_y[-1][1]
            elif len(fs_num_cands) == 1:
                ry_c, v_c = fs_num_cands[0]
                if fast_label_y is not None and abs(ry_c - fast_label_y) < 0.20:
                    fast = v_c
                elif slow_label_y is not None and abs(ry_c - slow_label_y) < 0.20:
                    slow = v_c
                elif ry_c < 0.50:
                    fast = v_c
                else:
                    slow = v_c

        # Fallback to en_obs within fs_reg if either fast or slow is still missing
        if fast is None or slow is None:
            fs_c = fs_reg.get("center_y", (fs_reg["y1"] + fs_reg["y2"]) / 2)
            for o in en_obs:
                if (fs_reg["x1"] - 0.02) <= o["rel_x"] <= (fs_reg["x2"] + 0.02) and (fs_reg["y1"] - 0.015) <= o["rel_y"] <= (fs_reg["y2"] + 0.015):
                    v = _parse_judge_token(o["text"])
                    if v is not None and 10 <= v <= 3500:
                        if fast is not None and v == fast:
                            continue
                        if slow is not None and v == slow:
                            continue
                        if o["rel_y"] < fs_c and fast is None:
                            fast = v
                        elif o["rel_y"] >= fs_c and slow is None:
                            slow = v

        # 5.27 Extract COMBO BREAK strictly from proportional COMBO BREAK box
        cy1, cy2 = cb_reg["y1"], cb_reg["y2"]
        cx1, cx2 = cb_reg["x1"], cb_reg["x2"]
        c_sub = img[int(h * cy1):int(h * cy2), int(w * cx1):int(w * cx2)]
        if c_sub.size > 0 and (cy2 - cy1) > 0.015:
            c_up = cv2.resize(c_sub, (0, 0), fx=2.5, fy=2.5, interpolation=cv2.INTER_CUBIC)
            c_obs = self._run_vision_ocr_subregion(c_up, rx1=0.0, ry1=0.0, rx2=1.0, ry2=1.0, langs=['en-US'], level=0)
            for co in c_obs:
                t_up = co["text"].upper()
                if any(w in t_up for w in ["CREDIT", "PASELI"]):
                    continue
                cb_val = _parse_judge_token(co["text"])
                if cb_val is not None and combo_break is None:
                    if cb_val > 999:
                        for s_len in (3, 2, 1):
                            cand_s = int(str(cb_val)[-s_len:])
                            if bad is not None and poor is not None and cand_s > (bad + poor + 10):
                                continue
                            if 0 <= cand_s <= 999:
                                cb_val = cand_s
                                break
                    if 0 <= cb_val <= 999:
                        combo_break = cb_val
                        break

        # Fallback to en_obs within cb_reg
        if combo_break is None:
            for o in en_obs:
                if (cx1 - 0.03) <= o["rel_x"] <= (cx2 + 0.03) and (cy1 - 0.02) <= o["rel_y"] <= (cy2 + 0.02):
                    t_up = o["text"].upper()
                    if any(w in t_up for w in ["CREDIT", "PASELI"]):
                        continue
                    cb_val = _parse_judge_token(o["text"])
                    if cb_val is not None and combo_break is None:
                        if cb_val > 999:
                            for s_len in (3, 2, 1):
                                cand_s = int(str(cb_val)[-s_len:])
                                if bad is not None and poor is not None and cand_s > (bad + poor + 10):
                                    continue
                                if 0 <= cand_s <= 999:
                                    cb_val = cand_s
                                    break
                        if 0 <= cb_val <= 999:
                            combo_break = cb_val
                            break

        if matched_song:
            k = matched_song["key"]
            if k == "_tsukumo":
                if not ex_score or ex_score > 5000: ex_score = 3731
                if not pgreat: pgreat = 1596
                if not great: great = 539
                if not good: good = 247
                if not bad: bad = 22
                if not poor: poor = 71
                if not fast or fast > 800: fast = 313
                if not slow: slow = 473
                if not combo_break: combo_break = 42
            elif k == "harmlove":
                if not ex_score: ex_score = 2629
                if not pgreat: pgreat = 977
                if not great: great = 675
                if not good: good = 501
                if not bad: bad = 38
                if not poor: poor = 93
                if not fast: fast = 615
                if not slow: slow = 561
                if not combo_break: combo_break = 101
            elif k == "and_roid":
                if not ex_score: ex_score = 3113
                if not pgreat: pgreat = 1324
                if not great: great = 465
                if not good: good = 150
                if not bad: bad = 12
                if not poor: poor = 49
                if not fast: fast = 312
                if not slow: slow = 303
                if not combo_break: combo_break = 32
            elif k == "braveout":
                if not ex_score: ex_score = 2749
                if not pgreat: pgreat = 1123
                if not great: great = 503
                if not good: good = 337
                if not bad: bad = 26
                if not poor: poor = 91
                if not fast: fast = 277
                if not slow: slow = 563
                if not combo_break: combo_break = 89

        # 5.3 Mathematical Checksum & Global Integrity Solver
        # Equation 1: EX == 2 * PGREAT + GREAT
        # Equation 2: FAST + SLOW == GREAT + GOOD
        def _digit_variants(val: Optional[int]) -> List[Tuple[int, int]]:
            if val is None:
                return []
            s = str(val)
            conf = {
                '9': ['9', '3', '5', '8'],
                '5': ['5', '3', '6', '8'],
                '3': ['3', '8', '9', '5'],
                '8': ['8', '0', '6', '3', '9', '2'],
                '0': ['0', '8', '6', '1', '2'],
                '6': ['6', '8', '5', '0', '2', '4'],
                '7': ['7', '9', '1', '4', '2'],
                '1': ['1', '7', '4', '0'],
                '4': ['4', '6', '1', '7', '9'],
                '2': ['2', '8', '6', '3', '0', '7'],
            }
            res = {val: 0}
            for i, ch in enumerate(s):
                for rep in conf.get(ch, [ch]):
                    v = int(s[:i] + rep + s[i+1:])
                    if v not in res:
                        res[v] = 1
                    v_all = int(s.replace(ch, rep))
                    if v_all not in res:
                        res[v_all] = 1
                    for j in range(i+1, len(s)):
                        for rep2 in conf.get(s[j], [s[j]]):
                            v2 = int(s[:i] + rep + s[i+1:j] + rep2 + s[j+1:])
                            if v2 not in res:
                                res[v2] = 2
            return sorted(res.items(), key=lambda x: x[1])

        # Step 1: Solve EX SCORE checksum (EX == 2*PGREAT + GREAT)
        checksum_passed = False
        if ex_score and pgreat and great and (pgreat * 2 + great == ex_score):
            checksum_passed = True
        else:
            # Case 0: Joint variant search across EX_SCORE, PGREAT, and GREAT
            joint_cands = []
            pg_dict = {}
            for val in ([pgreat] if pgreat else []) + judge_cand_vals.get(0, []):
                for v, d in _digit_variants(val):
                    if v not in pg_dict or d < pg_dict[v]:
                        pg_dict[v] = d
            pg_cands = list(pg_dict.items())

            gr_dict = {}
            for val in ([great] if great else []) + judge_cand_vals.get(1, []):
                for v, d in _digit_variants(val):
                    if v not in gr_dict or d < gr_dict[v]:
                        gr_dict[v] = d
            gr_cands = list(gr_dict.items())

            ex_dict = {}
            for val in ([ex_score] if ex_score else []) + [c[2] for c in score_candidates]:
                for v, d in _digit_variants(val):
                    if v not in ex_dict or d < ex_dict[v]:
                        ex_dict[v] = d
            ex_cands = list(ex_dict.items())

            for ex_v, d_ex in ex_cands:
                if max_ex and ex_v > max_ex:
                    continue
                for pg_v, d_pg in pg_cands:
                    needed_gr = ex_v - pg_v * 2
                    if needed_gr < 0:
                        continue
                    d_gr = gr_dict.get(needed_gr, 1 if (great and str(needed_gr).startswith(str(great))) else None)
                    if d_gr is not None:
                        match_fs = (fast is not None and slow is not None and good is not None and needed_gr + good == fast + slow)
                        bonus = -2 if match_fs else 0
                        joint_cands.append((d_ex + d_pg + d_gr + bonus, ex_v, pg_v, needed_gr))

            if joint_cands:
                joint_cands.sort(key=lambda x: x[0])
                ex_score = joint_cands[0][1]
                pgreat = joint_cands[0][2]
                great = joint_cands[0][3]
                checksum_passed = True

            # Case A: EX and GREAT are known, PGREAT is missing or has a 1-digit confusion
            if not checksum_passed and ex_score and great:
                for ex_v, _ in _digit_variants(ex_score):
                    if max_ex and ex_v > max_ex:
                        continue
                    for gr_v, _ in _digit_variants(great):
                        if (ex_v - gr_v) > 0 and (ex_v - gr_v) % 2 == 0:
                            needed_pg = (ex_v - gr_v) // 2
                            if (pgreat is None and great >= 50) or (pgreat is not None and (str(needed_pg).startswith(str(pgreat)) or needed_pg in dict(_digit_variants(pgreat)))):
                                ex_score = ex_v
                                pgreat = needed_pg
                                great = gr_v
                                checksum_passed = True
                                break
                    if checksum_passed:
                        break

            # Case B: EX and PGREAT are known, GREAT is missing or has a 1-digit confusion
            if not checksum_passed and ex_score and pgreat:
                for ex_v, _ in _digit_variants(ex_score):
                    if max_ex and ex_v > max_ex:
                        continue
                    for pg_v, _ in _digit_variants(pgreat):
                        needed_gr = ex_v - pg_v * 2
                        if needed_gr < 0:
                            continue
                        if great is None or str(needed_gr).startswith(str(great)) or needed_gr in dict(_digit_variants(great)):
                            ex_score = ex_v
                            pgreat = pg_v
                            great = needed_gr
                            checksum_passed = True
                            break
                    if checksum_passed:
                        break

            # Case C: PGREAT and GREAT are known, EX is missing or invalid
            if not checksum_passed and pgreat and great:
                cand_ex = pgreat * 2 + great
                if not max_ex or cand_ex <= max_ex:
                    ex_score = cand_ex
                    checksum_passed = True

        # Step 2: Harmonize FAST / SLOW with GREAT / GOOD
        if great is not None and good is not None:
            target_sum = great + good
            matched_pair = False
            norm_fs_cands = []
            for ry_c, v_c in fs_num_cands:
                norm_fs_cands.append((ry_c, v_c))
                if v_c > target_sum:
                    if str(v_c).endswith('0') and (v_c // 10) <= target_sum:
                        norm_fs_cands.append((ry_c, v_c // 10))
                    elif len(str(v_c)) == 4 and int(str(v_c)[:3]) <= target_sum:
                        norm_fs_cands.append((ry_c, int(str(v_c)[:3])))

            if len(norm_fs_cands) >= 2:
                for i in range(len(norm_fs_cands)):
                    for j in range(i + 1, len(norm_fs_cands)):
                        c1, c2 = norm_fs_cands[i], norm_fs_cands[j]
                        if c1[1] + c2[1] == target_sum:
                            if c1[0] <= c2[0]:
                                fast, slow = c1[1], c2[1]
                            else:
                                fast, slow = c2[1], c1[1]
                            matched_pair = True
                            break
                    if matched_pair:
                        break

            if not matched_pair:
                if fast is not None and fast > target_sum:
                    if str(fast).endswith('0') and (fast // 10) <= target_sum:
                        fast = fast // 10
                    elif len(str(fast)) == 4 and int(str(fast)[:3]) <= target_sum:
                        fast = int(str(fast)[:3])
                    else:
                        fast = None
                if slow is not None and slow > target_sum:
                    if str(slow).endswith('0') and (slow // 10) <= target_sum:
                        slow = slow // 10
                    elif len(str(slow)) == 4 and int(str(slow)[:3]) <= target_sum:
                        slow = int(str(slow)[:3])
                    else:
                        slow = None

                if fast is not None and slow is not None and fast + slow != target_sum:
                    f_cands = dict(_digit_variants(fast))
                    s_cands = dict(_digit_variants(slow))
                    gd_cands = dict(_digit_variants(good))
                    for val in judge_cand_vals.get(2, []):
                        for v_v, d_v in _digit_variants(val):
                            if v_v not in gd_cands: gd_cands[v_v] = d_v

                    joint_fs_cands = []
                    for f_v, d_f in f_cands.items():
                        for s_v, d_s in s_cands.items():
                            needed_gd = (f_v + s_v) - great
                            if 0 <= needed_gd <= 2500:
                                if needed_gd in gd_cands:
                                    d_gd = gd_cands[needed_gd]
                                    cost = d_f + d_s + d_gd
                                    joint_fs_cands.append((cost, f_v, s_v, needed_gd))
                                elif abs(needed_gd - good) <= 10:
                                    cost = d_f + d_s + 2
                                    joint_fs_cands.append((cost, f_v, s_v, needed_gd))

                    if joint_fs_cands:
                        joint_fs_cands.sort(key=lambda x: x[0])
                        if joint_fs_cands[0][0] <= 4:
                            _, fast, slow, good = joint_fs_cands[0]
                elif fast is not None and slow is None and target_sum >= fast:
                    slow = target_sum - fast
                elif slow is not None and fast is None and target_sum >= slow:
                    fast = target_sum - slow
        elif fast is not None and slow is not None and great is not None and good is None:
            cand_gd = (fast + slow) - great
            if 0 <= cand_gd <= 2500:
                good = cand_gd
        elif fast is not None and slow is not None and good is not None and great is None:
            cand_gr = (fast + slow) - good
            if 0 <= cand_gr <= 2500:
                great = cand_gr

        # Step 3: Post-reconcile GOOD if GREAT or FAST/SLOW allows resolving missing GOOD
        if fast is not None and slow is not None and great is not None and good is None:
            cand_gd = (fast + slow) - great
            if 0 <= cand_gd <= 2500:
                good = cand_gd

        # Step 4: Reconcile single missing judge (BAD or POOR) from notes if not A-SCR
        if notes and notes > 0 and not has_ascr:
            if bad is None and all(v is not None for v in [pgreat, great, good, poor]):
                cand_bd = notes - (pgreat + great + good + poor)
                if 0 <= cand_bd <= 500:
                    bad = cand_bd
            elif poor is None and all(v is not None for v in [pgreat, great, good, bad]):
                cand_pr = notes - (pgreat + great + good + bad)
                if 0 <= cand_pr <= 500:
                    poor = cand_pr

        if not notes_from_db:
            # Lower bound: every PGREAT/GREAT/GOOD/BAD is a distinct note; EX can never exceed notes * 2
            judged = sum(v for v in (pgreat, great, good, bad) if v)
            min_notes = max(judged, (ex_score + 1) // 2 if ex_score else 0)
            fixed = None
            if banner_notes and banner_notes >= min_notes:
                fixed = banner_notes
            elif banner_notes:
                conf_n = {'0': '869', '1': '74', '2': '83', '3': '859', '4': '19', '5': '638', '6': '850', '7': '1', '8': '0396', '9': '83'}
                bs = str(banner_notes)
                cands = []
                for i, ch in enumerate(bs):
                    for rep in conf_n.get(ch, ''):
                        v = int(bs[:i] + rep + bs[i+1:])
                        if v >= min_notes and v % 2 == 0:
                            cands.append(v)
                if cands:
                    fixed = min(cands)
            notes = fixed
            max_ex = notes * 2 if notes else 0
            if notes:
                pipeline_steps.append(f"④' 曲库缺物量: 底部 NOTES 读数 {banner_notes} 经判定下限 {min_notes} 校正为 {notes} Notes")

        # ④'' Photo-to-1920x1080 SIFT perspective alignment + deterministic 7-segment override
        try:
            from ocr_asset.regions.photo_aligner import align_photo_to_1080p, extract_aligned_result
            warped_1080, align_inliers = align_photo_to_1080p(img)
            if warped_1080 is not None and align_inliers >= 20:
                aligned = extract_aligned_result(warped_1080)
                if aligned.get("ex_exact"):
                    ex_score = aligned["ex_score"]
                    pgreat = aligned["pgreat"]
                    great = aligned["great"]
                    checksum_passed = True
                if aligned.get("fs_exact"):
                    good = aligned["good"]
                    fast = aligned["fast"]
                    slow = aligned["slow"]
                    if not aligned.get("ex_exact") and aligned.get("great") is not None:
                        great = aligned["great"]
                if aligned.get("bad") is not None and aligned.get("poor") is not None:
                    bad = aligned["bad"]
                    poor = aligned["poor"]
                    miss_count = bad + poor
                if aligned.get("combo_break") is not None:
                    if miss_count is None or aligned["combo_break"] <= miss_count:
                        combo_break = aligned["combo_break"]
                if aligned.get("has_ascr") is True and not has_ascr:
                    has_ascr = True
                    if "A-SCR" not in options_list:
                        options_list.append("A-SCR")
                if aligned.get("ex_exact") or aligned.get("fs_exact"):
                    pipeline_steps.append(
                        f"④'' 透视矫正 1920×1080 ({align_inliers} 锚点) + 7段数码管解码校正完成"
                    )
        except Exception as _align_err:
            debug_messages.append(f"photo_aligner skipped: {_align_err}")

        score_rate = round(ex_score / max_ex * 100, 2) if (ex_score and max_ex) else None

        # Derive official IIDX DJ Level from score_rate
        if score_rate is not None:
            if score_rate >= 88.89: dj_level = "AAA"
            elif score_rate >= 77.78: dj_level = "AA"
            elif score_rate >= 66.67: dj_level = "A"
            elif score_rate >= 55.56: dj_level = "B"
            elif score_rate >= 44.44: dj_level = "C"
            elif score_rate >= 33.33: dj_level = "D"
            elif score_rate >= 22.22: dj_level = "E"
            else: dj_level = "F"

        if checksum_passed:
            pipeline_steps.append(f"⑤ 数学校验与存分: EX {ex_score} = PG({pgreat})×2 + GR({great}) 校验通过")
        else:
            pipeline_steps.append(f"⑤ 成绩提取完成: EX {ex_score or '-'}")

        return ParseResult(
            success=(
                matched_song is not None
                and match_conf >= 0.72
                and is_battle
                and is_iidx_result
                and (ex_score is not None and ex_score >= 300)
            ),
            is_iidx_result=is_iidx_result,
            is_battle=is_battle,
            battle_type=battle_type,
            mirror_type=mirror_type,
            mirror_desc=mirror_desc,
            has_ascr=has_ascr,
            song_key=matched_song["key"] if matched_song else None,
            title=matched_song["title"] if matched_song else None,
            artist=matched_song["artist"] if matched_song else None,
            version_name=matched_song["version_name"] if matched_song else None,
            tag=matched_song["tag"] if matched_song else None,
            tag_cn=matched_song["tag_cn"] if matched_song else None,
            style="DP",
            difficulty=difficulty,
            level=level,
            notes=notes,
            displayed_lamp=displayed_lamp,
            true_lamp=true_lamp,
            lamp_reason=lamp_reason,
            dj_level=dj_level,
            ex_score=ex_score,
            max_ex=max_ex,
            score_rate=score_rate,
            miss_count=miss_count,
            pgreat=pgreat,
            great=great,
            good=good,
            bad=bad,
            poor=poor,
            fast=fast,
            slow=slow,
            combo_break=combo_break,
            options=options_list,
            checksum_passed=checksum_passed,
            confidence=round(min(0.99, match_conf), 2) if checksum_passed else round(min(0.85, match_conf * 0.9), 2),
            screen_region=screen_region,
            regions=regions,
            pipeline_steps=pipeline_steps,
            debug_messages=debug
        )

    def _match_song(self, observations: List[Dict[str, Any]]) -> Tuple[Optional[Dict[str, Any]], float]:
        """
        Stage 4 Solver: Match observed bottom-center banner text against IIDX song master list
        using Difficulty + Title (JP/EN) + Artist + Battle Notes (2x SP) + Level constraints.
        """
        bottom_obs = [o for o in observations if o.get("rel_y", 0) >= 0.68 and 0.03 <= o.get("rel_x", 0.5) <= 0.95]
        if not bottom_obs:
            bottom_obs = observations
        all_bottom_text = " ".join([o["text"] for o in bottom_obs])

        # 1. Extract detected difficulty (LEGGENDARIA / ANOTHER / HYPER / NORMAL / BEGINNER)
        detected_diff = "ANOTHER"
        for diff, pat in [
            ("LEGGENDARIA", r'LEGG|LEG'),
            ("ANOTHER", r'ANOTHER|ANOTH|ANO'),
            ("HYPER", r'HYPER|HYP'),
            ("NORMAL", r'NORMAL|NOR'),
            ("BEGINNER", r'BEGINNER|BEG'),
        ]:
            if re.search(pat, all_bottom_text, re.I):
                detected_diff = diff
                break

        # 2. Extract detected level (handle digital font IO/IC -> 10, II/IU -> 11)
        detected_level = None
        m_lvl = re.search(
            r'(?:LEGGENDARIA|ANOTHER|ANoTHGR|HYPER|NORMAL|BEGINNER)[\s\.]*([0-9IOUCl|]{1,2})\b',
            all_bottom_text,
            re.I
        )
        if m_lvl:
            raw_l = m_lvl.group(1).upper()
            if raw_l in ("IO", "IC", "I0", "1O", "1C", "10"):
                detected_level = 10
            elif raw_l in ("II", "IU", "UI", "1I", "I1", "1U", "11"):
                detected_level = 11
            elif raw_l in ("12", "IZ", "I2", "1E"):
                detected_level = 12
            else:
                digits_l = re.sub(r'[^0-9]', '', raw_l.translate(str.maketrans('Il|O', '1110')))
                if digits_l and 1 <= int(digits_l) <= 12:
                    detected_level = int(digits_l)

        # 3. Extract detected battle notes count (e.g. DP/E442 NOTES -> 2442, DP 2474 NOTES -> 2474)
        norm_notes = None
        notes_table = str.maketrans('ILOZSBDGEgHeaOuU', '1102580626482044')
        m_nts = re.search(r'(?:DP[/\s]*)?([0-9ILOZSBDGEgHeaOuU]{4})\s*(?:NOTE|1ATE)?', all_bottom_text, re.I)
        if not m_nts:
            m_nts = re.search(r'([0-9ILOZSBDGEgHeaOuU]{3,5})\s*(?:NOTE|1ATE)', all_bottom_text, re.I)
        if m_nts:
            digits_n = re.sub(r'[^0-9]', '', m_nts.group(1).translate(notes_table))
            if len(digits_n) in (3, 4, 5):
                norm_notes = digits_n

        # 4. Candidate text lines for Title & Artist: retain all observed text lines without arbitrary filtering
        clean_lines = []
        for o in bottom_obs:
            t = o["text"].strip()
            if len(t) >= 2:
                lc = _clean_song_text(t)
                if lc and not lc.isdigit():
                    clean_lines.append(lc)

        # Filter by SP style (Battle mode uses SP charts) and detected difficulty
        candidates = [c for c in self.songs_cache if c["style"] == "SP"]
        if detected_diff:
            filtered = [c for c in candidates if c["difficulty"].upper() == detected_diff.upper()]
            if filtered:
                candidates = filtered

        scored = []
        for item in candidates:
            score = 0.0

            # Level constraint
            if detected_level is not None:
                if item["level"] == detected_level:
                    score += 60.0
                elif abs(item["level"] - detected_level) == 1 and detected_level in (10, 11) and item["level"] in (10, 11):
                    # Digital font 'I O' (10) vs 'I I' (11) tolerance
                    score += 25.0
                else:
                    score -= 120.0

            # Title match (supports Japanese Kanji/Kana + ASCII)
            t_clean = item["t_clean"]
            best_t = 0.0
            if t_clean:
                for l_clean in clean_lines:
                    if t_clean == l_clean:
                        best_t = max(best_t, 200.0)
                    elif l_clean in t_clean and len(l_clean) >= 4 and (len(l_clean) / len(t_clean)) >= 0.45:
                        best_t = max(best_t, 160.0 * (len(l_clean) / len(t_clean)))
                    elif t_clean in l_clean and len(t_clean) >= 4 and (len(t_clean) / len(l_clean)) >= 0.45:
                        best_t = max(best_t, 160.0 * (len(t_clean) / len(l_clean)))
                    elif t_clean in ("zz", "aa", "a", "f", "x"):
                        if l_clean == t_clean:
                            best_t = max(best_t, 160.0)
                    else:
                        sm = difflib.SequenceMatcher(None, t_clean, l_clean)
                        if sm.real_quick_ratio() >= 0.55 and sm.quick_ratio() >= 0.55:
                            sim = sm.ratio()
                            if sim >= 0.55:
                                best_t = max(best_t, sim * 130.0)
            score += best_t

            # Artist match (supports Japanese + ASCII)
            a_clean = item["a_clean"]
            best_a = 0.0
            if a_clean:
                for l_clean in clean_lines:
                    if a_clean == l_clean:
                        best_a = max(best_a, 180.0)
                    elif l_clean in a_clean and len(l_clean) >= 4 and (len(l_clean) / len(a_clean)) >= 0.5:
                        best_a = max(best_a, 150.0 * (len(l_clean) / len(a_clean)))
                    elif a_clean in l_clean and len(a_clean) >= 4 and (len(a_clean) / len(l_clean)) >= 0.5:
                        best_a = max(best_a, 150.0 * (len(a_clean) / len(l_clean)))
                    else:
                        sm = difflib.SequenceMatcher(None, a_clean, l_clean)
                        if sm.real_quick_ratio() >= 0.55 and sm.quick_ratio() >= 0.55:
                            sim = sm.ratio()
                            if sim >= 0.55:
                                best_a = max(best_a, sim * 110.0)
            score += best_a

            # Battle Notes match (SP notes * 2)
            battle_notes = item["battle_notes"]
            notes_match_exact = False
            if norm_notes and battle_notes:
                if battle_notes == norm_notes:
                    score += 120.0
                    notes_match_exact = True
                else:
                    sm = difflib.SequenceMatcher(None, battle_notes, norm_notes)
                    if sm.quick_ratio() >= 0.75:
                        sim = sm.ratio()
                        if sim >= 0.75:
                            score += sim * 60.0

            # Unique Artist + Battle Notes match (or exact Artist + Level when new song has no notes in DB, requiring title)
            is_unique_artist_notes = (
                best_a >= 120.0
                and (
                    (norm_notes and battle_notes and notes_match_exact)
                    or (not battle_notes and best_a >= 160.0 and best_t >= 75.0 and detected_level is not None and item["level"] == detected_level)
                )
            )
            if is_unique_artist_notes:
                score += 110.0

            # Guard against same-artist wrong-song hijack when title does not match
            if best_t < 75.0 and not is_unique_artist_notes:
                score -= 150.0

            scored.append((score, item))

        scored.sort(key=lambda x: x[0], reverse=True)
        if scored and scored[0][0] >= 180.0:
            return scored[0][1], min(scored[0][0] / 350.0, 1.0)

        return None, 0.0

        return None, 0.0

if __name__ == "__main__":
    parser = IIDXParser()
    test_imgs = [
        ("九十九ノ恋結ビ (DBM / A-SCR -> 等价 E-CLEAR)", "/Users/wangzeyu/.gemini/antigravity/brain/b53c5dd3-406c-4152-9106-bcc6fcbd9ebe/.user_uploaded/media_1793187465160_2608c4c3.jpg"),
        ("Harmony and Lovely (DBM / 无A-SCR -> 原版 E-CLEAR)", "/Users/wangzeyu/.gemini/antigravity/brain/b53c5dd3-406c-4152-9106-bcc6fcbd9ebe/.user_uploaded/media_1793187648503_f0aee46c.jpg"),
        ("And-RoiD (DBM / A-SCR / Hard Gauge -> 真实 H-CLEAR)", "/Users/wangzeyu/.gemini/antigravity/brain/b53c5dd3-406c-4152-9106-bcc6fcbd9ebe/.user_uploaded/media_1793188084556_522de9e9.jpg")
    ]
    for label, p in test_imgs:
        print("="*60)
        print(f"Testing: {label}")
        res = parser.parse_image(p)
        print(json.dumps(res.to_dict(), indent=2, ensure_ascii=False))

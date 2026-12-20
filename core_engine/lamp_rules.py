"""
CANONICAL IIDX BATTLE TRUE-LAMP RESOLUTION RULES (SINGLE SOURCE OF TRUTH)

DO NOT inline or duplicate clear-lamp resolution logic anywhere else!
Keep in 100% parity with:
  - obs-plugin/src/lamp_rules.hpp
  - server/static/lamp-rules.js
  - tests/test_lamp_rules.py

Strict Order of Evaluation on Result Screen:
  1. Check CLEAR TYPE first (did the song clear?):
     - If CLEAR TYPE is FAILED -> "FAILED" unconditionally (regardless of
       gauge panel color or percentage).
  2. Otherwise the song CLEARED. Determine the gauge panel type:
     - EXHARD                      -> "EXH-CLEAR"
     - HARD                        -> "H-CLEAR"
     - EASY or NORMAL (80% border) -> "E-CLEAR" unconditionally!
       (An 80%-border gauge fails below 80%, so once CLEAR TYPE != FAILED it
        can NEVER be "A-CLEAR", even if percentage reading is 0 / noisy.)
     - ASSIST EASY (60% border)    -> ONLY gauge that checks line position:
       >= 79% -> "E-CLEAR", < 79% -> "A-CLEAR".
"""

from typing import Optional

ASSIST_ECLEAR_THRESHOLD_PCT = 79

PANEL_UNKNOWN = "UNKNOWN"
PANEL_ASSIST_60 = "ASSIST"
PANEL_EASY_OR_NORMAL_80 = "EASY_OR_NORMAL"
PANEL_HARD = "HARD"
PANEL_EXHARD = "EXHARD"


def normalize_gauge_panel(raw: Optional[str]) -> str:
    if not raw:
        return PANEL_UNKNOWN
    s = raw.strip().lower()
    if "exhard" in s or s in ("exh", "ex-hard"):
        return PANEL_EXHARD
    if "hard" in s:
        return PANEL_HARD
    if "assist" in s:
        return PANEL_ASSIST_60
    if "easy" in s or "normal" in s:
        return PANEL_EASY_OR_NORMAL_80
    return PANEL_UNKNOWN


def resolve_true_lamp(
    *,
    is_failed: bool = False,
    displayed_lamp: str = "A-CLEAR",
    result_panel: str = PANEL_UNKNOWN,
    assist_gauge_pct: int = -1,
    play_hint: str = PANEL_UNKNOWN,
    play_end_pct: int = -1,
) -> str:
    disp = (displayed_lamp or "").strip().upper()
    # 1. FAILED always wins unconditionally
    if is_failed or disp == "FAILED":
        return "FAILED"

    # Preserve explicit non-ASCR official clear lamps
    if disp in ("F-COMBO", "FC", "FULLCOMBO"):
        return disp
    if disp in ("EXH-CLEAR", "H-CLEAR", "CLEAR", "E-CLEAR"):
        return disp

    r_panel = result_panel if result_panel in (
        PANEL_EXHARD, PANEL_HARD, PANEL_EASY_OR_NORMAL_80, PANEL_ASSIST_60
    ) else normalize_gauge_panel(result_panel)
    p_panel = play_hint if play_hint in (
        PANEL_EXHARD, PANEL_HARD, PANEL_EASY_OR_NORMAL_80, PANEL_ASSIST_60
    ) else normalize_gauge_panel(play_hint)

    # 2. Survival gauges (EXHARD on Result looks red like HARD, so play_hint can upgrade HARD -> EXHARD)
    if r_panel == PANEL_EXHARD or p_panel == PANEL_EXHARD:
        return "EXH-CLEAR"
    if r_panel == PANEL_HARD or p_panel == PANEL_HARD:
        return "H-CLEAR"

    panel = r_panel if r_panel != PANEL_UNKNOWN else p_panel

    # 3. EASY / NORMAL (80%-border panel): clearing is UNCONDITIONALLY E-CLEAR!
    if panel == PANEL_EASY_OR_NORMAL_80:
        return "E-CLEAR"

    # 4. ASSIST EASY (60%-border panel): ONLY here check final gauge position >= 79%
    if panel == PANEL_ASSIST_60:
        pct = assist_gauge_pct if (assist_gauge_pct is not None and assist_gauge_pct >= 0) else (play_end_pct if play_end_pct is not None else -1)
        return "E-CLEAR" if pct >= ASSIST_ECLEAR_THRESHOLD_PCT else "A-CLEAR"

    # 5. Unknown panel fallback
    if play_end_pct is not None and play_end_pct >= ASSIST_ECLEAR_THRESHOLD_PCT:
        return "E-CLEAR"
    return "A-CLEAR"


def resolve_fallback_lamp(
    *,
    play_gauge: str = PANEL_UNKNOWN,
    play_end_pct: int = -1,
    reached_song_end: bool = True,
    saw_direct_black_fade: bool = True,
) -> str:
    pct = play_end_pct if play_end_pct is not None else -1
    if not reached_song_end or pct <= 0:
        return "FAILED"

    p_panel = play_gauge if play_gauge in (
        PANEL_EXHARD, PANEL_HARD, PANEL_EASY_OR_NORMAL_80, PANEL_ASSIST_60
    ) else normalize_gauge_panel(play_gauge)

    if p_panel == PANEL_EXHARD:
        return "EXH-CLEAR" if saw_direct_black_fade else "FAILED"
    if p_panel == PANEL_HARD:
        return "H-CLEAR" if saw_direct_black_fade else "FAILED"
    if p_panel == PANEL_ASSIST_60:
        if pct >= ASSIST_ECLEAR_THRESHOLD_PCT:
            return "E-CLEAR"
        if pct >= 60:
            return "A-CLEAR"
        return "FAILED"

    return "E-CLEAR" if pct >= ASSIST_ECLEAR_THRESHOLD_PCT else "FAILED"

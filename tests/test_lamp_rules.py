"""
Dedicated unit tests for the Canonical IIDX Battle True-Lamp Rules across ALL THREE runtimes:
  1. Python: core_engine/lamp_rules.py
  2. C++:    obs-plugin/src/lamp_rules.hpp (via test_iidx_vision --test-lamp-rules)
  3. JS:     server/static/lamp-rules.js (via Node.js)

Enforces the non-negotiable IIDX lamp evaluation order:
  1. Check CLEAR TYPE first: if FAILED -> ALWAYS "FAILED" (regardless of gauge panel or %).
  2. If CLEARED (CLEAR TYPE != FAILED), check the gauge panel type:
     - EXHARD                      -> "EXH-CLEAR"
     - HARD                        -> "H-CLEAR"
     - EASY or NORMAL (80% border) -> ALWAYS "E-CLEAR"! (Never "A-CLEAR", even if % is 0/-1/78!)
     - ASSIST EASY (60% border)    -> ONLY panel where final % position matters:
       >= 79% -> "E-CLEAR", < 79% -> "A-CLEAR".
"""

import json
import os
import subprocess
import unittest

from core_engine.lamp_rules import resolve_fallback_lamp, resolve_true_lamp

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
CPP_CLI = os.path.join(REPO_ROOT, "obs-plugin", "build", "test_iidx_vision")
JS_MODULE = os.path.join(REPO_ROOT, "server", "static", "lamp-rules.js")


# Canonical Result-Screen Truth Table:
# (label, is_failed, displayed_lamp, result_panel, assist_pct, play_hint, play_end_pct, expected_true_lamp)
RESULT_CASES = [
    # Rule 1: FAILED always wins unconditionally, no matter what gauge panel or percentage says!
    ("failed_on_easy_100pct",      True,  "FAILED",  "EASY",    100, "EASY",   100, "FAILED"),
    ("failed_on_hard",             True,  "FAILED",  "HARD",    100, "HARD",    58, "FAILED"),
    ("failed_on_exhard",           True,  "FAILED",  "EXHARD",  100, "EXHARD",  80, "FAILED"),
    ("failed_on_assist_90pct",     True,  "FAILED",  "ASSIST",   90, "ASSIST",  90, "FAILED"),
    ("displayed_failed_flag_false", False, "FAILED", "EASY",     84, "EASY",    84, "FAILED"),

    # Rule 2A: Survival gauges (EXHARD / HARD) when cleared
    ("cleared_exhard_panel",       False, "A-CLEAR", "EXHARD",   -1, "UNKNOWN", -1, "EXH-CLEAR"),
    ("cleared_hard_upgraded_exh",  False, "A-CLEAR", "HARD",    100, "EXHARD",  60, "EXH-CLEAR"),
    ("cleared_hard_panel",         False, "A-CLEAR", "HARD",    100, "UNKNOWN", -1, "H-CLEAR"),
    ("cleared_hard_from_play",     False, "A-CLEAR", "UNKNOWN",  -1, "HARD",    34, "H-CLEAR"),

    # Rule 2B: EASY / NORMAL (80%-border panel) when cleared -> UNCONDITIONALLY E-CLEAR!
    # Regression guard: even if percentage misreads as 0%, 65%, 78%, or -1, EASY clear CANNOT be A-CLEAR!
    ("easy_panel_pct_0_regression",  False, "A-CLEAR", "EASY",    0, "UNKNOWN", -1, "E-CLEAR"),
    ("easy_panel_pct_65_regression", False, "A-CLEAR", "EASY",   65, "UNKNOWN", -1, "E-CLEAR"),
    ("easy_panel_pct_78_regression", False, "A-CLEAR", "EASY",   78, "UNKNOWN", -1, "E-CLEAR"),
    ("easy_panel_pct_unknown",       False, "A-CLEAR", "EASY",   -1, "UNKNOWN", -1, "E-CLEAR"),
    ("normal_panel_cleared",         False, "A-CLEAR", "NORMAL", -1, "NORMAL",  82, "E-CLEAR"),

    # Regression guard (夜叉ノ魂): Result gauge box occluded (UNKNOWN), PLAY was EASY -> E-CLEAR!
    ("occluded_result_box_play_easy", False, "A-CLEAR", "UNKNOWN", -1, "EASY",   9, "E-CLEAR"),
    ("occluded_result_box_play_98",   False, "A-CLEAR", "UNKNOWN", -1, "UNKNOWN", 98, "E-CLEAR"),

    # Rule 2C: ASSIST EASY (60%-border panel) -> ONLY panel where 79% split applies!
    ("assist_panel_60pct_aclear",  False, "A-CLEAR", "ASSIST",   60, "ASSIST",  60, "A-CLEAR"),
    ("assist_panel_78pct_aclear",  False, "A-CLEAR", "ASSIST",   78, "ASSIST",  78, "A-CLEAR"),
    ("assist_panel_79pct_eclear",  False, "A-CLEAR", "ASSIST",   79, "ASSIST",  79, "E-CLEAR"),
    ("assist_panel_80pct_eclear",  False, "A-CLEAR", "ASSIST",   80, "ASSIST",  80, "E-CLEAR"),
    ("assist_panel_98pct_eclear",  False, "A-CLEAR", "ASSIST",   98, "ASSIST",  98, "E-CLEAR"),
    ("assist_panel_uses_play_pct", False, "A-CLEAR", "ASSIST",   -1, "ASSIST",  82, "E-CLEAR"),

    # Explicit non-ASCR lamps preserved
    ("explicit_fcombo",            False, "F-COMBO",   "EASY",   90, "EASY",    90, "F-COMBO"),
    ("explicit_exh_clear",         False, "EXH-CLEAR", "UNKNOWN", -1, "UNKNOWN", -1, "EXH-CLEAR"),
    ("explicit_h_clear",           False, "H-CLEAR",   "UNKNOWN", -1, "UNKNOWN", -1, "H-CLEAR"),
    ("explicit_e_clear",           False, "E-CLEAR",   "UNKNOWN", -1, "UNKNOWN", -1, "E-CLEAR"),
]

# Canonical Post-PLAY Blind Fallback Truth Table:
# (label, play_gauge, play_end_pct, reached_song_end, saw_direct_black_fade, expected_lamp)
FALLBACK_CASES = [
    ("mid_song_quit_easy_90",          "EASY",   90, False, True,  "FAILED"),
    ("mid_song_quit_hard_60",          "HARD",   60, False, True,  "FAILED"),
    ("hard_end_shutter_before_black",  "HARD",   42, True,  False, "FAILED"),
    ("hard_end_direct_black_fade",     "HARD",   42, True,  True,  "H-CLEAR"),
    ("exhard_end_shutter_before_black","EXHARD", 70, True,  False, "FAILED"),
    ("exhard_end_direct_black_fade",   "EXHARD", 70, True,  True,  "EXH-CLEAR"),
    ("easy_end_82pct",                 "EASY",   82, True,  True,  "E-CLEAR"),
    ("easy_end_74pct_failed",          "EASY",   74, True,  True,  "FAILED"),
    ("assist_end_78pct_aclear",        "ASSIST", 78, True,  True,  "A-CLEAR"),
    ("assist_end_79pct_eclear",        "ASSIST", 79, True,  True,  "E-CLEAR"),
    ("assist_end_54pct_failed",        "ASSIST", 54, True,  True,  "FAILED"),
]


class TestCanonicalLampRules(unittest.TestCase):
    def test_python_lamp_rules_result_and_fallback(self):
        for label, is_fail, disp, r_pan, a_pct, p_hint, p_pct, expected in RESULT_CASES:
            with self.subTest(runtime="python-result", case=label):
                got = resolve_true_lamp(
                    is_failed=is_fail,
                    displayed_lamp=disp,
                    result_panel=r_pan,
                    assist_gauge_pct=a_pct,
                    play_hint=p_hint,
                    play_end_pct=p_pct,
                )
                self.assertEqual(got, expected, f"{label}: got {got}, expected {expected}")

        for label, p_gauge, p_pct, reached, saw_black, expected in FALLBACK_CASES:
            with self.subTest(runtime="python-fallback", case=label):
                got = resolve_fallback_lamp(
                    play_gauge=p_gauge,
                    play_end_pct=p_pct,
                    reached_song_end=reached,
                    saw_direct_black_fade=saw_black,
                )
                self.assertEqual(got, expected, f"{label}: got {got}, expected {expected}")

    def test_js_lamp_rules_parity_via_node(self):
        script = f"""
        const rules = require({json.dumps(JS_MODULE)});
        const resCases = {json.dumps(RESULT_CASES)};
        const fbCases = {json.dumps(FALLBACK_CASES)};
        const failures = [];
        for (const [label, isFail, disp, rPan, aPct, pHint, pPct, exp] of resCases) {{
          const got = rules.resolveTrueLamp({{
            isFailed: isFail,
            displayedLamp: disp,
            resultPanel: rPan,
            assistGaugePct: aPct,
            playHint: pHint,
            playEndPct: pPct,
          }});
          if (got !== exp) failures.push(`JS result ${{label}}: got ${{got}}, exp ${{exp}}`);
        }}
        for (const [label, pGauge, pPct, reached, sawBlack, exp] of fbCases) {{
          const got = rules.resolveFallbackLamp({{
            playGauge: pGauge,
            playEndPct: pPct,
            reachedSongEnd: reached,
            sawDirectBlackFade: sawBlack,
          }});
          if (got !== exp) failures.push(`JS fallback ${{label}}: got ${{got}}, exp ${{exp}}`);
        }}
        if (failures.length) {{ console.error(failures.join("\\n")); process.exit(1); }}
        console.log("JS_OK:" + (resCases.length + fbCases.length));
        """
        out = subprocess.check_output(["node", "-e", script], stderr=subprocess.STDOUT, text=True, timeout=10)
        self.assertIn(f"JS_OK:{len(RESULT_CASES) + len(FALLBACK_CASES)}", out)

    @unittest.skipUnless(os.path.exists(CPP_CLI), "Native C++ test_iidx_vision binary not built")
    def test_cpp_lamp_rules_parity(self):
        for label, is_fail, disp, r_pan, a_pct, p_hint, p_pct, expected in RESULT_CASES:
            with self.subTest(runtime="cpp-result", case=label):
                out = subprocess.check_output(
                    [
                        CPP_CLI, "--test-lamp-rules", "result",
                        "1" if is_fail else "0",
                        r_pan,
                        str(a_pct),
                        p_hint,
                        str(p_pct),
                        disp or "-",
                    ],
                    stderr=subprocess.STDOUT,
                    text=True,
                    timeout=5,
                ).strip()
                self.assertEqual(out, expected, f"C++ {label}: got {out}, expected {expected}")

        for label, p_gauge, p_pct, reached, saw_black, expected in FALLBACK_CASES:
            with self.subTest(runtime="cpp-fallback", case=label):
                out = subprocess.check_output(
                    [
                        CPP_CLI, "--test-lamp-rules", "fallback",
                        p_gauge,
                        str(p_pct),
                        "1" if reached else "0",
                        "1" if saw_black else "0",
                    ],
                    stderr=subprocess.STDOUT,
                    text=True,
                    timeout=5,
                ).strip()
                self.assertEqual(out, expected, f"C++ {label}: got {out}, expected {expected}")


if __name__ == "__main__":
    unittest.main()

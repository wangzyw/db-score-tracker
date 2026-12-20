/**
 * CANONICAL IIDX BATTLE TRUE-LAMP RESOLUTION RULES (SINGLE SOURCE OF TRUTH)
 *
 * DO NOT inline or duplicate clear-lamp resolution logic anywhere else!
 * Keep in 100% parity with:
 *   - obs-plugin/src/lamp_rules.hpp
 *   - core_engine/lamp_rules.py
 *   - tests/test_lamp_rules.py
 *
 * Strict Order of Evaluation on Result Screen:
 *   1. Check CLEAR TYPE first (did the song clear?):
 *      - If CLEAR TYPE is FAILED -> "FAILED" unconditionally.
 *   2. Otherwise the song CLEARED. Determine the gauge panel type:
 *      - EXHARD                      -> "EXH-CLEAR"
 *      - HARD                        -> "H-CLEAR"
 *      - EASY or NORMAL (80% border) -> "E-CLEAR" unconditionally!
 *        (An 80%-border gauge fails below 80%, so once CLEAR TYPE != FAILED
 *         it can NEVER be "A-CLEAR", even if percentage reading is 0 / noisy.)
 *      - ASSIST EASY (60% border)    -> ONLY gauge that checks line position:
 *        >= 79% -> "E-CLEAR", < 79% -> "A-CLEAR".
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.IIDXLampRules = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const ASSIST_ECLEAR_THRESHOLD_PCT = 79;

  function normalizePanel(raw) {
    if (!raw) return "UNKNOWN";
    const s = String(raw).trim().toLowerCase();
    if (s.includes("exhard") || s === "exh" || s === "ex-hard") return "EXHARD";
    if (s.includes("hard")) return "HARD";
    if (s.includes("assist")) return "ASSIST";
    if (s.includes("easy") || s.includes("normal")) return "EASY_OR_NORMAL";
    return "UNKNOWN";
  }

  /**
   * Resolves canonical Battle true_lamp on a Result screen.
   */
  function resolveTrueLamp(opts) {
    const o = opts || {};
    const disp = String(o.displayedLamp || "").trim().toUpperCase();
    if (o.isFailed || disp === "FAILED") {
      return "FAILED";
    }
    if (disp === "F-COMBO" || disp === "FC" || disp === "FULLCOMBO") return disp;
    if (disp === "EXH-CLEAR" || disp === "H-CLEAR" || disp === "CLEAR" || disp === "E-CLEAR") {
      return disp;
    }

    const rPanel = o.resultPanel ? normalizePanel(o.resultPanel) : "UNKNOWN";
    const pPanel = o.playHint ? normalizePanel(o.playHint) : "UNKNOWN";

    if (rPanel === "EXHARD" || pPanel === "EXHARD") return "EXH-CLEAR";
    if (rPanel === "HARD" || pPanel === "HARD") return "H-CLEAR";

    const panel = rPanel !== "UNKNOWN" ? rPanel : pPanel;
    if (panel === "EASY_OR_NORMAL") {
      return "E-CLEAR";
    }
    if (panel === "ASSIST") {
      const pct = (typeof o.assistGaugePct === "number" && o.assistGaugePct >= 0)
        ? o.assistGaugePct
        : (typeof o.playEndPct === "number" ? o.playEndPct : -1);
      return pct >= ASSIST_ECLEAR_THRESHOLD_PCT ? "E-CLEAR" : "A-CLEAR";
    }

    if (typeof o.playEndPct === "number" && o.playEndPct >= ASSIST_ECLEAR_THRESHOLD_PCT) {
      return "E-CLEAR";
    }
    return "A-CLEAR";
  }

  function resolveFallbackLamp(opts) {
    const o = opts || {};
    const pct = typeof o.playEndPct === "number" ? o.playEndPct : -1;
    if (!o.reachedSongEnd || pct <= 0) {
      return "FAILED";
    }
    const pPanel = normalizePanel(o.playGauge);
    if (pPanel === "EXHARD") return o.sawDirectBlackFade ? "EXH-CLEAR" : "FAILED";
    if (pPanel === "HARD") return o.sawDirectBlackFade ? "H-CLEAR" : "FAILED";
    if (pPanel === "ASSIST") {
      if (pct >= ASSIST_ECLEAR_THRESHOLD_PCT) return "E-CLEAR";
      if (pct >= 60) return "A-CLEAR";
      return "FAILED";
    }
    return pct >= ASSIST_ECLEAR_THRESHOLD_PCT ? "E-CLEAR" : "FAILED";
  }

  return {
    ASSIST_ECLEAR_THRESHOLD_PCT,
    normalizePanel,
    resolveTrueLamp,
    resolveFallbackLamp,
  };
});

#pragma once
// ============================================================================
// CANONICAL IIDX BATTLE TRUE-LAMP RESOLUTION RULES (SINGLE SOURCE OF TRUTH)
//
// DO NOT inline or duplicate clear-lamp resolution logic anywhere else!
// Keep in 100% parity with:
//   - core_engine/lamp_rules.py
//   - server/static/lamp-rules.js
//   - tests/test_lamp_rules.py
//
// Strict Order of Evaluation on Result Screen:
//   1. Check CLEAR TYPE first (did the song clear?):
//      - If CLEAR TYPE is FAILED -> "FAILED" unconditionally (regardless of
//        gauge panel color or percentage).
//   2. Otherwise the song CLEARED. Determine the gauge panel type:
//      - EX-HARD                     -> "EXH-CLEAR"
//      - HARD                        -> "H-CLEAR"
//      - EASY or NORMAL (80% border) -> "E-CLEAR" unconditionally!
//        (An 80%-border gauge dies/fails below 80%, so once CLEAR TYPE != FAILED
//         it can NEVER be "A-CLEAR", even if percentage reading is 0 / noisy.)
//      - ASSIST EASY (60% border)    -> ONLY gauge that checks line position:
//        >= 79% -> "E-CLEAR", < 79% -> "A-CLEAR".
// ============================================================================

#include <string>

namespace iidx {

constexpr int kAssistEclearThresholdPct = 79;

enum class GaugePanelType {
    Unknown,
    Assist60,       // 60% clear border (ASSIST EASY) — ONLY panel where <79% vs >=79% matters
    EasyOrNormal80, // 80% clear border (EASY / NORMAL) — clearing guarantees E-CLEAR
    Hard,           // Red survival gauge
    ExHard          // Yellow/Red survival gauge
};

inline GaugePanelType gauge_panel_from_string(const std::string &s) {
    if (s == "exhard" || s == "EXHARD" || s == "exh" || s == "EXH") return GaugePanelType::ExHard;
    if (s == "hard" || s == "HARD") return GaugePanelType::Hard;
    if (s == "assist" || s == "ASSIST" || s == "assist60" || s == "ASSIST60") return GaugePanelType::Assist60;
    if (s == "easy" || s == "EASY" || s == "normal" || s == "NORMAL" || s == "easy80" || s == "EASY_OR_NORMAL") {
        return GaugePanelType::EasyOrNormal80;
    }
    return GaugePanelType::Unknown;
}

// Only a successful 60%-border Assist result needs the right-edge gauge line.
inline bool requires_assist_endpoint(bool is_failed, GaugePanelType result_panel, GaugePanelType play_hint) {
    if (is_failed || result_panel == GaugePanelType::Hard || result_panel == GaugePanelType::ExHard ||
        play_hint == GaugePanelType::Hard || play_hint == GaugePanelType::ExHard) return false;
    return result_panel == GaugePanelType::Assist60 ||
        (result_panel == GaugePanelType::Unknown && play_hint == GaugePanelType::Assist60);
}

inline bool wait_for_assist_endpoint(bool required, int endpoint_pct, bool timed_out, bool valid_play_end) {
    return required && endpoint_pct < 0 && (!timed_out || !valid_play_end);
}

inline std::string resolve_true_lamp(
    bool is_failed,
    GaugePanelType result_panel,
    int assist_gauge_pct,
    GaugePanelType play_hint = GaugePanelType::Unknown,
    int play_end_pct = -1,
    const std::string &explicit_displayed_lamp = "") {
    // 1. FAILED always wins unconditionally
    if (is_failed || explicit_displayed_lamp == "FAILED") {
        return "FAILED";
    }
    // Preserve explicit higher official lamps when A-SCR is off
    if (explicit_displayed_lamp == "F-COMBO" || explicit_displayed_lamp == "FC" || explicit_displayed_lamp == "FULLCOMBO") {
        return explicit_displayed_lamp;
    }
    if (explicit_displayed_lamp == "EXH-CLEAR") return "EXH-CLEAR";
    if (explicit_displayed_lamp == "H-CLEAR")   return "H-CLEAR";
    if (explicit_displayed_lamp == "CLEAR")     return "CLEAR";
    if (explicit_displayed_lamp == "E-CLEAR")   return "E-CLEAR";

    // 2. Song CLEARED (cabinet showed A-CLEAR due to A-SCR or ASSIST gauge).
    //    EX-HARD on result screen looks red like HARD, so let play_hint upgrade HARD -> EXHARD.
    if (result_panel == GaugePanelType::ExHard || play_hint == GaugePanelType::ExHard) {
        return "EXH-CLEAR";
    }
    if (result_panel == GaugePanelType::Hard || play_hint == GaugePanelType::Hard) {
        return "H-CLEAR";
    }

    GaugePanelType panel = (result_panel != GaugePanelType::Unknown) ? result_panel : play_hint;

    // 3. EASY / NORMAL (80%-border panel): clearing is UNCONDITIONALLY E-CLEAR!
    if (panel == GaugePanelType::EasyOrNormal80) {
        return "E-CLEAR";
    }

    // 4. ASSIST EASY (60%-border panel): ONLY here check final gauge position >= 79%
    if (panel == GaugePanelType::Assist60) {
        int pct = (assist_gauge_pct >= 0) ? assist_gauge_pct : play_end_pct;
        return (pct >= kAssistEclearThresholdPct) ? "E-CLEAR" : "A-CLEAR";
    }

    // 5. Unknown panel (both result gauge box occluded & no PLAY hint): use PLAY end pct if available
    if (play_end_pct >= kAssistEclearThresholdPct) {
        return "E-CLEAR";
    }
    return "A-CLEAR";
}

inline std::string resolve_fallback_lamp(
    GaugePanelType play_gauge,
    int play_end_pct,
    bool reached_song_end,
    bool saw_direct_black_fade) {
    if (!reached_song_end || play_end_pct <= 0) {
        return "FAILED";
    }
    if (play_gauge == GaugePanelType::ExHard) {
        return saw_direct_black_fade ? "EXH-CLEAR" : "FAILED";
    }
    if (play_gauge == GaugePanelType::Hard) {
        return saw_direct_black_fade ? "H-CLEAR" : "FAILED";
    }
    if (play_gauge == GaugePanelType::Assist60) {
        if (play_end_pct >= kAssistEclearThresholdPct) return "E-CLEAR";
        if (play_end_pct >= 60) return "A-CLEAR";
        return "FAILED";
    }
    // EasyOrNormal80 or Unknown
    return (play_end_pct >= kAssistEclearThresholdPct) ? "E-CLEAR" : "FAILED";
}

} // namespace iidx

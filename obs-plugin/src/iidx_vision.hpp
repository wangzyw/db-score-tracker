#pragma once

#include "song_catalog.hpp"
#include <chrono>
#include <array>
#include <cstdint>
#include <optional>
#include <set>
#include <string>

namespace iidx {

struct PlayDetails {
    int ex = -1;
    int pg = -1, gr = -1, gd = -1, bd = -1, pr = -1;
    int cb = -1, fast = -1, slow = -1;
};

// Coordinates in normalized 1920x1080 BGRA. y=333..353 is the settled
// option line. During reveal its baseline slides upward from below.
struct OptionBand {
    static constexpr int w=377, h=64, y=329;
    static constexpr int x(int side) { return side ? 152 : 1492; } // 2P, 1P
    std::array<uint8_t,w*h*4> bytes;
};
struct TailBatch {
    static constexpr size_t capacity=12;
    uint64_t session=0;
    bool shutter=false;
    size_t count=0;
    std::vector<std::array<OptionBand,2>> samples;
};
struct BattleOptions {
    bool battle=false, ascr=false, complete=false, conflict=false;
    std::string mode, mirror;
};
BattleOptions parse_battle_options(const std::string &text);

struct ScoreRecord {
    std::string song_key;
    std::string title;
    std::string artist;
    std::string style = "DP";
    std::string difficulty;
    int level = 0;
    int notes = 0;
    std::string battle_type; // "DBR" or "DBM"
    std::string mirror_type; // "RAN/RAN", "OFF/MIR", "MIR/OFF", "MIR/MIR"
    bool has_ascr = false;
    bool ascr_known = true;
    bool needs_review() const { return battle_type == "DB?" || mirror_type.empty() || !ascr_known || true_lamp.empty(); }
    std::string clear_lamp;
    std::string true_lamp;
    std::string lamp_reason;
    std::string dj_level;
    int score = 0;
    double score_rate = 0.0;
    int miss_count = -1;
    int pgreat = -1, great = -1, good = -1, bad = -1, poor = -1;
    int fast = -1, slow = -1, combo_break = -1;

    std::string to_json(int user_id) const;
};

// Advisory only: these numbers are raw recognition readings, not a score.
struct ResultEvidence {
    std::string reason, side, title, difficulty, mode, song_key;
    std::string difficulty_provenance;
    int independently_read_notes=-1;
    PlayDetails raw;
    unsigned rejected_rows = 0; // EX, PG, GR, GOOD, BAD, POOR (bits 0..5)
    int badge_percent = 0;
    uint64_t session = 0;
};

struct ResultChartRows {
    std::string title, artist, difficulty, notes, resolved_difficulty, difficulty_provenance;
    int battle_notes=-1;
    int badge_x=-1, badge_y=-1;
    std::optional<MatchedChart> matched;
};

struct FrameOutcome {
    std::string state = "IDLE"; // "IDLE", "PLAY", "RESULT"
    std::string status_summary;
    std::optional<ScoreRecord> new_score;
    bool song_near_end = false;  // S->E progress cursor reached bottom E zone
    bool waiting_result = false; // Post-PLAY transition window (<25s after PLAY)
    std::optional<ResultEvidence> debug_result = std::nullopt;
    std::optional<ResultEvidence> accepted_result = std::nullopt;
};

class IidxStreamTracker {
public:
    explicit IidxStreamTracker(const SongCatalog &catalog);

    // Processes a 1920x1080 BGRA frame (stride >= 1920*4).
    // preferred_side: "AUTO", "2P", or "1P"
    FrameOutcome process_frame(
        const uint8_t *bgra,
        int width,
        int height,
        int stride_bytes,
        const std::string &preferred_side = "AUTO",
        bool play_allowed = true); // false for corroborated music-select frames

    using Clock = std::chrono::steady_clock;
    uint64_t session_id() const { return play_session_ ? session_id_ : 0; }
    void accept_tail(const TailBatch &batch, const std::string &side);
    // Preserve the pending result for this transition but do not carry a
    // side lock into another song if the next observed frame is already PLAY.
    void note_music_select_boundary();

    // Exposed for CLI/unit testing
    static bool detect_graph_info_bar(const uint8_t *bgra, int stride, const std::string &side);
    static double match_dp_result_badge(const uint8_t *bgra, int stride, int *x=nullptr, int *y=nullptr);
    static ResultChartRows read_result_chart_rows(const SongCatalog &catalog, const uint8_t *bgra,
        int stride, int badge_x, int badge_y, const std::string &difficulty_hint, int ex);
    static bool is_black_transition(const uint8_t *bgra, int stride);
    static bool is_song_progress_near_end(const uint8_t *bgra, int stride);

private:
    friend struct TailTest;
    const SongCatalog &catalog_;

    struct PlaySession {
        std::string side; // Empty until AUTO resolves a unique recognized title.
        std::string side_setting;
        std::string tentative_side;
        std::string tentative_song;
        std::string tentative_difficulty;
        int side_probes = 0;
        Clock::time_point next_side_probe = Clock::time_point::min();
        std::string gauge_type = "unknown";
        int last_pct = -1;
        bool ever_exh = false;
        bool ever_hard = false;
        bool ever_reached_end = false; // S->E cursor reached E zone (arms end-of-song fallback)
        int graph_votes = 0;
        int no_graph_votes = 0;
        int is_battle = -1; // -1 unknown, 0 DP, 1 BATTLE
        int frames = 0;
        bool tail_closed = false;
        bool select_boundary_seen = false;
        std::array<BattleOptions,2> early;
        std::optional<MatchedChart> matched_song;
        PlayDetails best_details;
        std::chrono::steady_clock::time_point last_seen;
    };

    uint64_t session_id_ = 0;
    std::optional<PlaySession> play_session_;
    int idle_frames_after_play_ = 0;
    std::chrono::steady_clock::time_point idle_start_ts_;
    bool saw_black_after_play_ = false;
    bool saw_nonblack_after_play_ = false;

    std::string last_result_fp_;
    int result_retries_ = 0, option_retries_ = 0;
    Clock::time_point next_result_chart_retry_=Clock::time_point::min();
    bool pending_lamp_read_ = false;
    bool pending_assist_wait_ = false;
    bool pending_assist_clear_confirmed_ = false;
    Clock::time_point pending_assist_since_ = Clock::time_point::min();
    uint64_t pending_chart_session_ = 0;
    bool pending_chart_verified_ = false;
    std::string pending_chart_provenance_;
    std::optional<ScoreRecord> pending_result_snapshot_; // Exact RESULT numbers/mode saved while awaiting CLEAR TYPE
    std::set<std::string> pushed_keys_;

    std::optional<MatchedChart> read_play_song(const uint8_t *bgra, int stride, const std::string &side) const;
    std::optional<ScoreRecord> build_play_idle_fallback();
};

} // namespace iidx

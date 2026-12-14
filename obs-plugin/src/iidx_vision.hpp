#pragma once

#include "song_catalog.hpp"
#include <chrono>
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

struct FrameOutcome {
    std::string state = "IDLE"; // "IDLE", "PLAY", "RESULT"
    std::string status_summary;
    std::optional<ScoreRecord> new_score;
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
        const std::string &preferred_side = "AUTO");

    // Exposed for CLI/unit testing
    static bool detect_graph_info_bar(const uint8_t *bgra, int stride, const std::string &side);
    static double match_dp_result_badge(const uint8_t *bgra, int stride);
    static bool is_black_transition(const uint8_t *bgra, int stride);

private:
    const SongCatalog &catalog_;

    struct PlaySession {
        std::string side = "2P";
        std::string gauge_type = "normal";
        int last_pct = 0;
        bool ever_exh = false;
        bool ever_hard = false;
        int graph_votes = 0;
        int no_graph_votes = 0;
        int is_battle = -1; // -1 unknown, 0 DP, 1 BATTLE
        bool meta_checked = false;
        int frames = 0;
        std::optional<MatchedChart> matched_song;
        PlayDetails best_details;
        std::chrono::steady_clock::time_point last_seen;
    };

    std::optional<PlaySession> play_session_;
    std::optional<MatchedChart> last_play_song_;
    std::chrono::steady_clock::time_point last_play_song_ts_;
    int idle_frames_after_play_ = 0;
    std::chrono::steady_clock::time_point idle_start_ts_;
    bool saw_black_after_play_ = false;
    bool saw_nonblack_after_play_ = false;

    std::string last_result_fp_;
    int result_retries_ = 0;
    std::set<std::string> pushed_keys_;

    std::optional<ScoreRecord> build_play_idle_fallback();
};

} // namespace iidx

#pragma once

#include "song_catalog.hpp"
#include <array>
#include <bitset>
#include <chrono>
#include <cstdint>
#include <string>
#include <unordered_map>
#include <vector>

namespace iidx {

// Rasterize a small, opaque photo-style review badge into top-down BGRA.
// Does not touch any live select overlay buffer.
bool rasterize_result_badge(std::vector<uint8_t> &bgra, int width, int height,
                            const std::string &label, bool is_dbm);

struct ChartOverlayMeta {
    std::string dbr_lamp;
    std::string dbr_tier;
    std::string dbm_lamp;
    std::string dbm_tier;
};

struct OverlayRowItem {
    int y_center = 0;
    bool is_highlighted = false;
    std::string title;
    std::string difficulty;
    std::string lamp;
    std::string tier;
};

class TierScoreStore {
public:
    bool load_dbr_table_json(const std::string &json_bytes);
    bool load_dbm_table_json(const std::string &json_bytes);
    bool load_scores_json(const std::string &json_bytes);

    void update_live_score(const std::string &song_key,
                           const std::string &difficulty,
                           const std::string &battle_type,
                           const std::string &lamp);

    const ChartOverlayMeta *find(const std::string &song_key, const std::string &difficulty) const;
    size_t size() const { return map_.size(); }

private:
    static std::string make_key(const std::string &song_key, const std::string &difficulty);
    std::unordered_map<std::string, ChartOverlayMeta> map_;
};

class SelectOverlayEngine {
public:
    SelectOverlayEngine(const SongCatalog &catalog, const TierScoreStore &store);

    // Fast (<0.1ms) zero-OCR check for 2P Music Select screen at 1920x1080
    static bool is_music_select(const uint8_t *bgra, int stride);

    struct TickResult {
        bool in_select = false;
        bool scrolling = false;
        bool acquiring = false; // short burst for independent stationary frames
        bool overlay_changed = false;
        bool overlay_visible = false;
        int matched_rows = 0;
    };

    // Process one 1920x1080 BGRA frame; mode is "DBR", "DBM", or "OFF".
    // When overlay_visible is true, overlay_bgra() contains a 1920x1080 premultiplied BGRA image.
    TickResult process_frame(const uint8_t *bgra, int stride, const std::string &mode);

    // Worker thread only. Polling the game and presenting the lamps have separate clocks.
    using Clock = std::chrono::steady_clock;
    Clock::time_point next_animation() const;
    bool advance_animation(Clock::time_point now);
    void reset();
    const std::vector<uint8_t> &overlay_bgra() const { return overlay_buf_; }
    const std::vector<OverlayRowItem> &last_rows() const { return last_rows_; }

private:
    friend struct SelectOverlayReplayProbe;
    const SongCatalog &catalog_;
    const TierScoreStore &store_;

    // Binary strokes in the base game's title column, never the rendered lamp area.
    static constexpr int kRows = 15, kStrokeCells = 91 * 15;
    using Stroke = std::bitset<kStrokeCells>;
    using Wheel = std::array<Stroke, kRows>;
    Wheel anchor_{};
    bool has_anchor_ = false, locked_ = false;
    int change_samples_ = 0, acquire_tick_ = 0;
    std::string prev_mode_;
    struct Plate {
        std::string difficulty;
        int level = 0;
        bool operator==(const Plate &p) const {
            return level == p.level && difficulty == p.difficulty;
        }
    };
    struct Title { MatchedChart chart; int y, observations; };
    struct PendingRow {
        Plate candidate, plate;
        std::vector<Title> titles;
        std::unordered_map<std::string, std::optional<MatchedChart>> title_cache;
        OverlayRowItem item;
        int absent_samples = 0;
        bool resolved = false, has_overlay = false;
    };
    std::array<PendingRow, kRows> pending_{};
    bool overlay_visible_ = false;

    struct LampTile {
        int x, y, ticks_per_phase;
        std::vector<std::vector<uint8_t>> phases;
        size_t current = 0;
    };
    std::vector<LampTile> tiles_;
    Clock::time_point next_phase_ = Clock::time_point::max();

    std::vector<OverlayRowItem> last_rows_;
    std::vector<uint8_t> overlay_buf_; // 1920x1080x4 BGRA

    static Wheel capture_wheel_strokes(const uint8_t *bgra, int stride);
    static int changed_rows(const Wheel &before, const Wheel &after);
    static bool displaced_rows(const Wheel &before, const Wheel &after);
    void discard_rows();
    static Plate read_plate(const uint8_t *bgra, int stride, int slot, bool *badge_ink);
    void read_titles(const uint8_t *bgra, int stride);
    void render_overlay(const std::vector<OverlayRowItem> &rows, const std::string &mode);
};

} // namespace iidx

#pragma once

#include <map>
#include <unordered_map>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace iidx {

struct ChartInfo {
    int level = 0;
    int notes = 0; // SP notes (Battle notes = notes * 2, max_ex = notes * 4)
    bool in_ac = false;
    bool dp_fallback = false;
};

struct SongEntry {
    std::string key;
    std::string title;
    std::string artist;
    bool in_ac = false;
    std::map<std::string, ChartInfo> sp_charts; // "A", "H", "N", "L", "B"
    std::string full_title; // includes the separate catalog subtitle
};

struct MatchedChart {
    std::string song_key;
    std::string title;
    std::string artist;
    std::string difficulty; // "ANOTHER", "HYPER", "NORMAL", "LEGGENDARIA", "BEGINNER"
    int level = 0;
    int battle_notes = 0;
    int max_ex = 0;
    float confidence = 0.0f;
};

class SongCatalog {
public:
    bool load_from_json_bytes(const std::string &json_bytes);
    bool load_from_file(const std::string &path);
    size_t size() const { return songs_.size(); }

    std::optional<MatchedChart> match_banner(
        const std::string &banner_text,
        const std::string &difficulty_hint,
        int ex_score = -1) const;

    std::optional<MatchedChart> match_result_rows(const std::string &title, const std::string &artist,
        const std::string &difficulty, int battle_notes, int ex_score, bool exact_title_artist=false) const;

    // Only called after independent visual template reads the complete NOTES field.
    std::optional<MatchedChart> infer_result_difficulty_from_notes(const std::string &title,
        const std::string &artist,int battle_notes,int ex_score) const;

    std::optional<MatchedChart> match_title_only(
        const std::string &title_text,
        const std::string &difficulty, int printed_level) const;

    std::optional<MatchedChart> match_play_header(const std::string &header_text,
                                                  const std::string &badge_text) const;

private:
    std::vector<SongEntry> songs_;
    // Immutable alongside songs_; never cache OCR results between camera frames.
    struct IndexedSong {
        std::string base, full, subtitle, artist;
        std::vector<uint32_t> base_chars, full_chars, artist_chars;
    };
    std::vector<IndexedSong> song_index_;
    // Each normalized base/full/subtitle key points at all colliding song rows.
    std::unordered_map<std::string,std::vector<size_t>> exact_titles_;
    void prepare_song_index();
};

std::string json_escape(const std::string &s);

} // namespace iidx

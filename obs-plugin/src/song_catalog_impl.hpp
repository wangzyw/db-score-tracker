#pragma once
// Include in exactly one catalog translation unit per platform.
#include <cstdio>
#include <cstdint>
#include <utility>
#include "song_catalog.hpp"
#include <algorithm>
#include <cctype>
#include <cmath>
#include <fstream>
#include <regex>
#include <sstream>

namespace iidx {

std::string json_escape(const std::string &s) {
    std::string out;
    out.reserve(s.size() + 8);
    for (unsigned char c : s) {
        switch (c) {
            case '"':  out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    snprintf(buf, sizeof(buf), "\\u%04x", c);
                    out += buf;
                } else {
                    out.push_back((char)c);
                }
        }
    }
    return out;
}

static std::string to_upper_ascii(std::string s) {
    for (char &c : s) c = (char)std::toupper((unsigned char)c);
    return s;
}

// UTF-8 safe normalization: lowercase ASCII, keep UTF-8 multibyte chars (JP/CN), drop ASCII punctuation/spaces
static std::string normalize_utf8(const std::string &s) {
    std::string out;
    out.reserve(s.size());
    for (size_t i = 0; i < s.size(); ++i) {
        unsigned char c = (unsigned char)s[i];
        if (c < 0x80) {
            if (std::isalnum(c)) out.push_back((char)std::tolower(c));
        } else {
            out.push_back((char)c);
        }
    }
    return out;
}

// Decode UTF-8 into codepoints for accurate Levenshtein on Japanese + English strings
static std::vector<uint32_t> utf8_to_codepoints(const std::string &s) {
    std::vector<uint32_t> cp;
    cp.reserve(s.size());
    for (size_t i = 0; i < s.size();) {
        unsigned char c = (unsigned char)s[i];
        if (c < 0x80) {
            cp.push_back(c);
            i += 1;
        } else if ((c & 0xE0) == 0xC0 && i + 1 < s.size()) {
            cp.push_back(((c & 0x1F) << 6) | ((unsigned char)s[i + 1] & 0x3F));
            i += 2;
        } else if ((c & 0xF0) == 0xE0 && i + 2 < s.size()) {
            cp.push_back(((c & 0x0F) << 12) | (((unsigned char)s[i + 1] & 0x3F) << 6) | ((unsigned char)s[i + 2] & 0x3F));
            i += 3;
        } else if ((c & 0xF8) == 0xF0 && i + 3 < s.size()) {
            cp.push_back(((c & 0x07) << 18) | (((unsigned char)s[i + 1] & 0x3F) << 12) | (((unsigned char)s[i + 2] & 0x3F) << 6) | ((unsigned char)s[i + 3] & 0x3F));
            i += 4;
        } else {
            i += 1;
        }
    }
    return cp;
}

static float levenshtein_sim(const std::string &a_str, const std::string &b_str) {
    if (a_str.empty() || b_str.empty()) return 0.0f;
    if (a_str == b_str) return 1.0f;
    auto a = utf8_to_codepoints(a_str);
    auto b = utf8_to_codepoints(b_str);
    size_t m = a.size(), n = b.size();
    if (m == 0 || n == 0) return 0.0f;
    std::vector<int> dp(n + 1);
    for (size_t j = 0; j <= n; ++j) dp[j] = (int)j;
    for (size_t i = 1; i <= m; ++i) {
        int prev = dp[0];
        dp[0] = (int)i;
        for (size_t j = 1; j <= n; ++j) {
            int tmp = dp[j];
            if (a[i - 1] == b[j - 1]) dp[j] = prev;
            else dp[j] = 1 + std::min({prev, dp[j], dp[j - 1]});
            prev = tmp;
        }
    }
    return 1.0f - (float)dp[n] / (float)std::max(m, n);
}

bool SongCatalog::load_from_file(const std::string &path) {
    std::ifstream ifs(path, std::ios::binary);
    if (!ifs) return false;
    std::ostringstream oss;
    oss << ifs.rdbuf();
    return load_from_json_bytes(oss.str());
}

std::optional<MatchedChart> SongCatalog::match_banner(
    const std::string &banner_text,
    const std::string &difficulty_hint,
    int ex_score) const {
    if (songs_.empty() || banner_text.empty()) return std::nullopt;

    std::string upper = to_upper_ascii(banner_text);
    std::string diff;
    if (upper.find("LEGG") != std::string::npos) diff = "LEGGENDARIA";
    else if (upper.find("ANOTHER") != std::string::npos || upper.find("NOTHER") != std::string::npos) diff = "ANOTHER";
    else if (upper.find("HYPER") != std::string::npos || upper.find("HPER") != std::string::npos) diff = "HYPER";
    else if (upper.find("NORMAL") != std::string::npos) diff = "NORMAL";
    if (diff.empty()) diff = difficulty_hint;

    int level = -1;
    int battle_notes = -1;
    try {
        std::smatch m;
        if (std::regex_search(upper, m, std::regex("(?:ANOTHER|HYPER|NORMAL|LEGGENDARIA|BEGINNER|LV\\.?)\\s*(\\d{1,2})"))) {
            level = std::stoi(m[1].str());
        }
        if (std::regex_search(upper, m, std::regex("(\\d{3,4})\\s*NOTES?"))) {
            battle_notes = std::stoi(m[1].str());
        }
    } catch (...) {}

    // Split lines & normalize
    std::vector<std::string> clean_lines;
    std::istringstream iss(banner_text);
    std::string raw_line;
    std::regex tail_re("(?:ANOTHER|HYPER|NORMAL|LEGGENDARIA|BEGINNER|DP|NOTES?).*$", std::regex::icase);
    while (std::getline(iss, raw_line)) {
        std::string stripped = std::regex_replace(raw_line, tail_re, "");
        std::string norm = normalize_utf8(stripped);
        bool all_digits = !norm.empty() && std::all_of(norm.begin(), norm.end(), [](unsigned char c) { return std::isdigit(c); });
        if (norm.size() >= 2 && !all_digits) {
            clean_lines.push_back(norm);
        }
    }
    if (clean_lines.empty()) return std::nullopt;

    std::vector<std::string> diffs;
    if (!diff.empty()) diffs.push_back(diff);
    else diffs = {"ANOTHER", "HYPER", "LEGGENDARIA", "NORMAL"};

    auto diff_to_key = [](const std::string &d) -> std::string {
        if (d == "ANOTHER") return "A";
        if (d == "HYPER") return "H";
        if (d == "NORMAL") return "N";
        if (d == "LEGGENDARIA") return "L";
        return "B";
    };

    float best_score = -1e9f;
    MatchedChart best_match;
    bool found = false;

    for (const auto &d : diffs) {
        std::string ck = diff_to_key(d);
        for (const auto &song : songs_) {
            auto it = song.sp_charts.find(ck);
            if (it == song.sp_charts.end()) continue;
            const ChartInfo &chart = it->second;
            int max_ex_chart = chart.notes > 0 ? chart.notes * 4 : 0;
            if (ex_score > 0 && max_ex_chart > 0 && ex_score > max_ex_chart) continue;

            float score = (song.in_ac || chart.in_ac) ? 12.0f : 0.0f;
            if (level > 0) {
                if (chart.level == level) score += 60.0f;
                else if (std::abs(chart.level - level) == 1) score += 15.0f;
                else score -= 120.0f;
            }

            std::string t_norm = normalize_utf8(song.title);
            std::string a_norm = normalize_utf8(song.artist);
            float best_t = 0.0f, best_a = 0.0f;

            for (const auto &l : clean_lines) {
                if (!t_norm.empty()) {
                    if (t_norm == l) best_t = std::max(best_t, 200.0f);
                    else if ((t_norm.find(l) != std::string::npos || l.find(t_norm) != std::string::npos) &&
                             std::min(t_norm.size(), l.size()) >= 4) {
                        best_t = std::max(best_t, 160.0f);
                    } else {
                        float sim = levenshtein_sim(t_norm, l);
                        if (sim >= 0.52f) best_t = std::max(best_t, sim * 130.0f);
                    }
                }
                if (a_norm.size() >= 3) {
                    if (a_norm == l) best_a = std::max(best_a, 170.0f);
                    else if ((a_norm.find(l) != std::string::npos || l.find(a_norm) != std::string::npos) &&
                             std::min(a_norm.size(), l.size()) >= 4) {
                        best_a = std::max(best_a, 140.0f);
                    } else {
                        float sim = levenshtein_sim(a_norm, l);
                        if (sim >= 0.55f) best_a = std::max(best_a, sim * 105.0f);
                    }
                }
            }
            score += best_t + best_a;

            int exp_notes = chart.notes * 2;
            if (battle_notes > 0 && exp_notes > 0) {
                if (exp_notes == battle_notes) score += 120.0f;
                else if (std::abs(exp_notes - battle_notes) <= 2) score += 70.0f;
            }
            if (best_t < 65.0f && !(best_a >= 110.0f && battle_notes > 0 && exp_notes == battle_notes)) {
                score -= 140.0f;
            }

            if (score > best_score) {
                best_score = score;
                found = true;
                int final_notes = exp_notes > 0 ? exp_notes : std::max(0, battle_notes);
                best_match = MatchedChart{
                    song.key,
                    song.title,
                    song.artist,
                    d,
                    chart.level,
                    final_notes,
                    final_notes * 2,
                    std::min(0.99f, score / 340.0f)
                };
            }
        }
    }

    if (!found || best_score < 175.0f) return std::nullopt;
    return best_match;
}

std::optional<MatchedChart> SongCatalog::match_play_header(
    const std::string &header_text, const std::string &badge_text) const {
    const auto start = badge_text.find_first_not_of(" \t\r\n");
    if (start == std::string::npos) return std::nullopt;
    const auto diff = to_upper_ascii(badge_text.substr(start, badge_text.find_last_not_of(" \t\r\n") - start + 1));
    const char *ck = diff == "ANOTHER" ? "A" : diff == "HYPER" ? "H" :
                     diff == "NORMAL" ? "N" : diff == "LEGGENDARIA" ? "L" :
                     diff == "BEGINNER" ? "B" : nullptr;
    if (!ck) return std::nullopt;

    std::istringstream header(header_text);
    std::string line;
    if (!std::getline(header, line)) return std::nullopt;
    const auto query = normalize_utf8(line);
    const auto query_chars = utf8_to_codepoints(query).size();
    if (query.empty()) return std::nullopt;
    std::vector<std::string> artist_lines;
    while (std::getline(header, line)) {
        auto norm = normalize_utf8(line);
        if (!norm.empty() && norm != query) artist_lines.push_back(std::move(norm));
    }

    float best = 0.0f, runner_up = 0.0f;
    const SongEntry *winner = nullptr;
    // Rank every title before looking up the chart. Do not silently prefer a
    // lookalike because the real title doesn't have this type.
    for (const auto &song : songs_) {
        const auto title = normalize_utf8(song.title);
        if (title.empty()) continue;
        const bool exact = title == query;
        const float title_sim = levenshtein_sim(query, title);
        if (!exact && (query_chars < 6 || title_sim < 0.59f)) continue;
        float artist_sim = 0.0f;
        const auto artist = normalize_utf8(song.artist);
        if (utf8_to_codepoints(artist).size() >= 5)
            for (const auto &a : artist_lines)
                if (utf8_to_codepoints(a).size() >= 5)
                    artist_sim = std::max(artist_sim, levenshtein_sim(artist, a));
        // A noisy title alone cannot qualify. Independent, near-exact artist
        // corroboration is required for substantial title edits, and never
        // outranks an exact title. Artist can disambiguate duplicate titles.
        if (!exact && title_sim < 0.86f && artist_sim < 0.84f) continue;
        const float score = (exact ? 2.0f : title_sim) + (artist_sim >= 0.84f ? artist_sim * 0.12f : 0.0f);
        if (score > best) {
            runner_up = best;
            best = score;
            winner = &song;
        } else {
            runner_up = std::max(runner_up, score);
        }
    }
    if (!winner || best - runner_up < 0.08f) return std::nullopt;
    const auto it = winner->sp_charts.find(ck);
    // PLAY metadata is used only after Battle confirmation for fallback; a DP
    // chart cannot supply the doubled SP note count for that fallback.
    if (it == winner->sp_charts.end() || it->second.dp_fallback) return std::nullopt;
    const auto &chart = it->second;
    const int notes = chart.notes * 2;
    return MatchedChart{winner->key, winner->title, winner->artist, diff, chart.level,
                        notes, notes * 2, std::min(0.99f, best)};
}

std::optional<MatchedChart> SongCatalog::match_title_only(
    const std::string &title_text,
    const std::string &difficulty, int printed_level) const {
    if (songs_.empty() || title_text.empty() || difficulty.empty()) return std::nullopt;
    std::string q = normalize_utf8(title_text);
    if (q.size() < 2) return std::nullopt;

    if (printed_level < 1 || printed_level > 12) return std::nullopt;
    std::string ck;
    if (difficulty == "ANOTHER") ck = "A";
    else if (difficulty == "HYPER") ck = "H";
    else if (difficulty == "NORMAL") ck = "N";
    else if (difficulty == "LEGGENDARIA") ck = "L";
    else if (difficulty == "BEGINNER") ck = "B";

    else return std::nullopt;

    // Rank titles first. Filtering by chart before matching can silently
    // substitute a similar song when the exact title has no such SP chart.
    float best_score = 0.0f;
    bool tied = false;
    MatchedChart best_match;
    bool found = false;

    for (const auto &song : songs_) {
        auto it = song.sp_charts.find(ck);

        std::string t_norm = normalize_utf8(song.title);
        if (t_norm.empty()) continue;

        float sc = 0.0f;
        if (t_norm == q) {
            sc = 200.0f;
        } else if (q.size() >= 6 && t_norm.rfind(q, 0) == 0) {
            // Prefix match (handles right-side jacket popup occluding end of title)
            sc = 165.0f + std::min(20.0f, (float)q.size());
        } else if ((t_norm.find(q) != std::string::npos || q.find(t_norm) != std::string::npos) &&
                   std::min(t_norm.size(), q.size()) >= 5) {
            sc = 150.0f;
        } else {
            float sim = levenshtein_sim(t_norm, q);
            if (sim >= 0.72f) sc = sim * 145.0f;
        }
        if (sc <= 0.0f) continue;
        if (song.in_ac || (it != song.sp_charts.end() && it->second.in_ac)) sc += 10.0f;
        if (sc == best_score) tied = true;

        if (sc > best_score) {
            best_score = sc;
            tied = false;
            found = it != song.sp_charts.end() && !it->second.dp_fallback &&
                    it->second.level == printed_level;
            if (!found) continue;
            const auto &chart = it->second;
            int exp_notes = chart.notes * 2;
            best_match = MatchedChart{
                song.key,
                song.title,
                song.artist,
                difficulty,
                chart.level,
                exp_notes,
                exp_notes * 2,
                std::min(0.99f, sc / 210.0f)
            };
        }
    }

    if (!found || tied || best_score < 110.0f) return std::nullopt;
    return best_match;
}

} // namespace iidx

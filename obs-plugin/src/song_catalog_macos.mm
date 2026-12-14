#import <Foundation/Foundation.h>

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

bool SongCatalog::load_from_json_bytes(const std::string &json_bytes) {
    if (json_bytes.empty()) return false;
    @autoreleasepool {
        NSData *data = [NSData dataWithBytes:json_bytes.data() length:json_bytes.size()];
        NSError *err = nil;
        id obj = [NSJSONSerialization JSONObjectWithData:data options:0 error:&err];
        if (err || ![obj isKindOfClass:[NSArray class]]) return false;

        std::vector<SongEntry> parsed;
        NSArray *arr = (NSArray *)obj;
        parsed.reserve(arr.count);

        for (id item in arr) {
            if (![item isKindOfClass:[NSDictionary class]]) continue;
            NSDictionary *d = (NSDictionary *)item;
            NSString *key = d[@"key"];
            NSString *title = d[@"title"];
            if (![key isKindOfClass:[NSString class]] || ![title isKindOfClass:[NSString class]]) continue;

            SongEntry e;
            e.key = [key UTF8String];
            e.title = [title UTF8String];
            if ([d[@"artist"] isKindOfClass:[NSString class]]) {
                e.artist = [(NSString *)d[@"artist"] UTF8String];
            }
            if ([d[@"tag"] isKindOfClass:[NSString class]]) {
                e.in_ac = [(NSString *)d[@"tag"] isEqualToString:@"ac_current"];
            }

            NSDictionary *sp = [d[@"SP"] isKindOfClass:[NSDictionary class]] ? d[@"SP"] : nil;
            NSDictionary *dp = [d[@"DP"] isKindOfClass:[NSDictionary class]] ? d[@"DP"] : nil;
            for (NSString *ck in @[ @"A", @"H", @"N", @"L", @"B" ]) {
                NSDictionary *c = (sp && [sp[ck] isKindOfClass:[NSDictionary class]]) ? sp[ck] : nil;
                if (!c && dp && [dp[ck] isKindOfClass:[NSDictionary class]]) c = dp[ck];
                if (!c) continue;
                ChartInfo ci;
                ci.level = [c[@"level"] intValue];
                ci.notes = [c[@"notes"] intValue];
                if ([c[@"avail"] isKindOfClass:[NSString class]]) {
                    ci.in_ac = [(NSString *)c[@"avail"] isEqualToString:@"AC"];
                }
                if (ci.level > 0) {
                    e.sp_charts[[ck UTF8String]] = ci;
                }
            }
            if (!e.sp_charts.empty()) {
                parsed.push_back(std::move(e));
            }
        }
        if (parsed.empty()) return false;
        songs_ = std::move(parsed);
        return true;
    }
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

} // namespace iidx

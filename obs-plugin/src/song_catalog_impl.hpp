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
#include <numeric>
#include <functional>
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

static float levenshtein_codepoints(const std::vector<uint32_t> &a, const std::vector<uint32_t> &b) {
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

static float levenshtein_sim(const std::string &a_str, const std::string &b_str) {
    if (a_str.empty() || b_str.empty()) return 0.0f;
    if (a_str == b_str) return 1.0f;
    return levenshtein_codepoints(utf8_to_codepoints(a_str), utf8_to_codepoints(b_str));
}

// This visual fold is only used for the tightly corroborated RESULT retry.
// Do not alter exact catalog identities, title normalization, or PLAY/SELECT.
static std::vector<uint32_t> fold_result_artist(const std::string &artist) {
    auto cp = utf8_to_codepoints(normalize_utf8(artist));
    for (auto &c : cp) {
        switch (c) {
            case U'А': case U'а': c = 'a'; break;
            case U'В': case U'в': c = 'b'; break;
            case U'С': case U'с': c = 'c'; break;
            case U'Е': case U'е': case U'Ё': case U'ё':
            case U'Ë': case U'ë': c = 'e'; break;
            case U'Н': case U'н': c = 'h'; break;
            case U'К': case U'к': c = 'k'; break;
            case U'М': case U'м': c = 'm'; break;
            case U'О': case U'о': c = 'o'; break;
            case U'Р': case U'р': c = 'p'; break;
            case U'Т': case U'т': c = 't'; break;
            case U'Х': case U'х': c = 'x'; break;
            case U'У': case U'у': c = 'y'; break;
            case U'Я': case U'я': c = 'r'; break; // stylized mirrored R
        }
    }
    return cp;
}

static bool corroborates_result_artist(const std::string &ocr, const std::string &artist) {
    const auto a = fold_result_artist(ocr), b = fold_result_artist(artist);
    if (a.size() < 5 || b.size() < 5) return false;
    if (a == b) return true;
    // A single OCR substitution is tolerable only under independent chart
    // checks. No inserted/deleted letters or short-name fuzzy guessing.
    if (a.size() != b.size()) return false;
    return std::inner_product(a.begin(), a.end(), b.begin(), 0,
        std::plus<int>{}, std::not_equal_to<uint32_t>{}) == 1;
}

void SongCatalog::prepare_song_index() {
    song_index_.clear(); song_index_.reserve(songs_.size());
    exact_titles_.clear(); exact_titles_.reserve(songs_.size());
    for (const auto &song:songs_) {
        IndexedSong i;
        i.base=normalize_utf8(song.title);
        i.full=normalize_utf8(song.full_title.empty()?song.title:song.full_title);
        i.artist=normalize_utf8(song.artist);
        if (i.full.size()>i.base.size() && i.full.compare(0,i.base.size(),i.base)==0)
            i.subtitle=i.full.substr(i.base.size());
        i.base_chars=utf8_to_codepoints(i.base);
        i.full_chars=utf8_to_codepoints(i.full);
        i.artist_chars=utf8_to_codepoints(i.artist);
        const auto pos=song_index_.size();
        if (!i.base.empty()) exact_titles_[i.base].push_back(pos);
        if (!i.full.empty() && i.full!=i.base) exact_titles_[i.full].push_back(pos);
        if (!i.subtitle.empty() && i.subtitle!=i.base && i.subtitle!=i.full)
            exact_titles_[i.subtitle].push_back(pos);
        song_index_.push_back(std::move(i));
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
        for (size_t j=0;j<songs_.size();++j) {
            const auto &song=songs_[j];
            const auto &entry=song_index_[j];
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

            const auto &t_norm = entry.base;
            const auto &a_norm = entry.artist;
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

// Independently crop title, artist and printed metadata. Only a unique candidate
// with strong title evidence or corroborating artist + exact notes can win.
std::optional<MatchedChart> SongCatalog::match_result_rows(
    const std::string &title, const std::string &artist, const std::string &difficulty,
    int battle_notes, int ex_score, bool exact_title_artist) const {
    const char *ck = difficulty == "HYPER" ? "H" : difficulty == "ANOTHER" ? "A" :
                     difficulty == "NORMAL" ? "N" : difficulty == "LEGGENDARIA" ? "L" :
                     difficulty == "BEGINNER" ? "B" : nullptr;
    if (!ck) return std::nullopt;
    const auto query = normalize_utf8(title), who = normalize_utf8(artist);
    const auto query_chars=utf8_to_codepoints(query), artist_chars=utf8_to_codepoints(who);
    const auto length = query_chars.size();
    // Do not let wrong OCR metadata replace a clearly different strong title.
    float global_title=0.0f;
    const auto exact=exact_titles_.find(query);
    if (exact != exact_titles_.end())
        for (const auto j:exact->second)
            if (song_index_[j].full==query) {global_title=1.0f;break;}
    if (global_title<1.0f)
        for (const auto &entry:song_index_)
            global_title=std::max(global_title,levenshtein_codepoints(query_chars,entry.full_chars));
    float best = -1.0f, second = -1.0f;
    MatchedChart winner;
    for (size_t j=0;j<songs_.size();++j) {
        const auto &song=songs_[j];
        const auto &entry=song_index_[j];
        const auto it = song.sp_charts.find(ck);
        if (it == song.sp_charts.end() || it->second.dp_fallback || it->second.notes <= 0) continue;
        const auto &chart=it->second;
        const int notes=chart.notes*2;
        if (ex_score>notes*2 || (battle_notes>0 && notes!=battle_notes)) continue;
        const auto &base=entry.base;
        const auto &full=entry.full;
        const auto &composer=entry.artist;
        const bool exact=!query.empty() && full==query;
        const bool exact_artist=!who.empty() && who==composer && artist_chars.size()>=2;
        if(exact_title_artist && (!exact || !exact_artist)) continue;
        const float asim=levenshtein_codepoints(artist_chars,entry.artist_chars);
        float tsim=levenshtein_codepoints(query_chars,entry.full_chars);
        if (full!=base && !query.empty() && query==base) tsim=std::max(tsim,0.74f);
        if (global_title>=0.87f && global_title-tsim>0.15f) continue;
        const bool strong_title=exact || (length>=5 && tsim>=0.85f);
        const bool supported_title=(length>=4 && tsim>=0.62f && (exact_artist || asim>=0.84f)) ||
            (length==3 && exact_artist && tsim>=0.66f);
        const bool reverse=exact_artist && battle_notes>0 && (query.empty() || tsim>=0.45f);
        if (!strong_title && !supported_title && !reverse) continue;
        // Artist disagreement is not proof that the title is wrong (OCR can miss it),
        // but only independent, near-exact evidence is allowed to boost a candidate.
        float score=tsim*1.4f + (exact?0.25f:0.0f) + (asim>=0.84f?asim*0.45f:0.0f)
                    + (battle_notes>0?0.50f:0.0f);
        if (score>best) {
            second=best; best=score;
            winner={song.key,song.full_title.empty()?song.title:song.full_title,song.artist,
                    difficulty,chart.level,notes,notes*2,std::min(0.99f,score/1.65f)};
        } else second=std::max(second,score);
    }
    // Do not override a result already matched by the regular rules or
    // one that was rejected as ambiguous. A retry requires independently
    // read exact difficulty and NOTES and a strong literal title fragment.
    if (best >= 0) {
        if (second >= 0 && best-second < 0.10f) return std::nullopt;
        return winner;
    }
    if (exact_title_artist || battle_notes <= 0 || length < 4 || who.empty())
        return std::nullopt;
    std::optional<MatchedChart> retry;
    for (size_t j=0;j<songs_.size();++j) {
        const auto &song=songs_[j];
        const auto &entry=song_index_[j];
        const auto it = song.sp_charts.find(ck);
        if (it == song.sp_charts.end() || it->second.dp_fallback || it->second.notes <= 0)
            continue;
        const auto &chart = it->second;
        const int notes = chart.notes*2;
        if (notes != battle_notes || ex_score > notes*2) continue;
        const auto &full=entry.full;
        const size_t full_length=entry.full_chars.size();
        if (full_length == 0 || length > full_length ||
            float(length)/float(full_length) < 0.65f ||
            full.size() < query.size() || full.compare(full.size()-query.size(),query.size(),query) != 0) continue;
        const float tsim = levenshtein_codepoints(query_chars,entry.full_chars);
        if (global_title>=0.87f && global_title-tsim>0.15f) continue;
        if (!corroborates_result_artist(artist,song.artist)) continue;
        // All corroborating evidence must identify exactly one chart. Never
        // pick the first of two nearly identical artists/titles.
        if (retry) return std::nullopt;
        retry=MatchedChart{song.key,song.full_title.empty()?song.title:song.full_title,song.artist,
                    difficulty,chart.level,notes,notes*2,0.85f};
    }
    return retry;
}

std::optional<MatchedChart> SongCatalog::infer_result_difficulty_from_notes(
    const std::string &title,const std::string &artist,int battle_notes,int ex_score) const {
    if (battle_notes<=0 || battle_notes%2 || ex_score<0 || ex_score>2*battle_notes)
        return std::nullopt;
    const auto q=normalize_utf8(title), a=normalize_utf8(artist);
    const auto qc=utf8_to_codepoints(q);
    if(qc.size()<4 || a.empty()) return std::nullopt;
    float global=0.0f;
    for(const auto &entry:song_index_)
        global=std::max(global,levenshtein_codepoints(qc,entry.full_chars));
    std::optional<MatchedChart> match;
    for(size_t i=0;i<songs_.size();++i) {
        const auto &song=songs_[i];const auto &entry=song_index_[i];
        const float sim=levenshtein_codepoints(qc,entry.full_chars);
        // Independent title plus artist: require a strong full title, never a
        // common short fragment, and protect any stronger contradictory title.
        if((q!=entry.full && (qc.size()<6 || sim<.85f)) ||
           (global>=.87f && global-sim>.15f)) continue;
        if(a!=entry.artist && !corroborates_result_artist(artist,song.artist)) continue;
        for(const auto &[k,chart]:song.sp_charts) {
            if(chart.dp_fallback || !chart.in_ac || chart.notes*2!=battle_notes) continue;
            const char *diff=k=="H"?"HYPER":k=="A"?"ANOTHER":k=="L"?"LEGGENDARIA":
                             k=="N"?"NORMAL":k=="B"?"BEGINNER":nullptr;
            if(!diff)continue;
            if(match) return std::nullopt; // same count across any eligible chart stays ambiguous
            match=MatchedChart{song.key,song.full_title.empty()?song.title:song.full_title,song.artist,
                diff,chart.level,battle_notes,battle_notes*2,.91f};
        }
    }
    return match;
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
    const auto qcp = utf8_to_codepoints(query);
    const auto query_chars = qcp.size();
    if (query.empty()) return std::nullopt;
    std::vector<std::vector<uint32_t>> artist_lines;
    while (std::getline(header, line)) {
        auto norm = normalize_utf8(line);
        if (!norm.empty() && norm != query) artist_lines.push_back(utf8_to_codepoints(norm));
    }

    float best = 0.0f, runner_up = 0.0f;
    const SongEntry *winner = nullptr;
    // Rank every title before looking up the chart. Do not silently prefer a
    // lookalike because the real title doesn't have this type.
    const auto indexed_exact=exact_titles_.find(query);
    bool direct_exact=false;
    if (indexed_exact!=exact_titles_.end())
        for (const auto j:indexed_exact->second)
            if (song_index_[j].base==query || song_index_[j].full==query) {
                direct_exact=true;break;
            }
    // Some long PLAY titles scroll beyond the base. When only the unique
    // exact subtitle is visible, accept it solely with exact independent
    // artist and a real SP chart of the read difficulty. No note count is
    // invented, and a strong base/full title always takes precedence.
    if (!direct_exact && indexed_exact!=exact_titles_.end() && query_chars>=4) {
        std::optional<MatchedChart> sub;
        for (const auto j:indexed_exact->second) {
            const auto &entry=song_index_[j];
            const auto &song=songs_[j];
            const auto it=song.sp_charts.find(ck);
            if (entry.subtitle!=query || entry.artist_chars.size()<5 ||
                std::find(artist_lines.begin(),artist_lines.end(),entry.artist_chars)==artist_lines.end() ||
                it==song.sp_charts.end() || it->second.dp_fallback || it->second.notes<=0) continue;
            if (sub) return std::nullopt;
            const int n=it->second.notes*2;
            sub=MatchedChart{song.key,song.full_title.empty()?song.title:song.full_title,song.artist,
                diff,it->second.level,n,n*2,0.92f};
        }
        if (sub) return sub;
    }
    const size_t count=direct_exact?indexed_exact->second.size():songs_.size();
    for(size_t k=0;k<count;++k) {
        const size_t j=direct_exact?indexed_exact->second[k]:k;
        if (direct_exact && song_index_[j].base!=query && song_index_[j].full!=query) continue;
        const auto &song=songs_[j];
        const auto &entry=song_index_[j];
        if (entry.base.empty()) continue;
        const bool exact=entry.base==query || entry.full==query;
        const float title_sim=std::max(levenshtein_codepoints(qcp,entry.base_chars),
                                       levenshtein_codepoints(qcp,entry.full_chars));
        if (!exact && (query_chars < 6 || title_sim < 0.59f)) continue;
        float artist_sim = 0.0f;
        if (entry.artist_chars.size() >= 5)
            for (const auto &a : artist_lines)
                if (a.size() >= 5)
                    artist_sim=std::max(artist_sim,levenshtein_codepoints(entry.artist_chars,a));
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
    return MatchedChart{winner->key, winner->full_title.empty()?winner->title:winner->full_title, winner->artist, diff, chart.level,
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

    const auto exact=exact_titles_.find(q);
    // One shared map holds base/full titles. Preserve SELECT's displayed base
    // title priority rather than treating a full-title alias as an exact base.
    bool exact_base=false;
    if (exact!=exact_titles_.end())
        for (auto j:exact->second) if (song_index_[j].base==q) {exact_base=true;break;}
    const auto query_chars=utf8_to_codepoints(q);
    size_t count=exact_base?exact->second.size():songs_.size();
    for (size_t pos=0;pos<count;++pos) {
        size_t index=exact_base?exact->second[pos]:pos;
        if (exact_base && song_index_[index].base!=q) continue;
        const auto &song=songs_[index];
        auto it = song.sp_charts.find(ck);

        const auto &entry=song_index_[index];
        const auto &t_norm=entry.base;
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
            // Insert/delete distance is at least the length difference. Use
            // Unicode scalar lengths and the same float math as the final score.
            const size_t m=entry.base_chars.size(), n=query_chars.size(), hi=std::max(m,n);
            if (!hi || 1.0f-float(hi-std::min(m,n))/float(hi) < 0.72f) continue;
            float sim = levenshtein_codepoints(entry.base_chars, query_chars);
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

#include "iidx_vision.hpp"
#include "result_notes_tpl.hpp"
#include "dp_badge_tpl.hpp"
#include "lamp_rules.hpp"
#include "ocr_engine.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <iomanip>
#include <map>
#include <regex>
#include <sstream>
#include <vector>

namespace iidx {

namespace {

constexpr int REF_W = 1920;
constexpr int REF_H = 1080;
constexpr int PANEL_1P_SHIFT = 1340; // 2P starts at x=1368; 1P translates left to x=28

struct Box { int x, y_bot, w, h; };
struct Rect { int x, y, w, h; };

constexpr Box PLAY_GAUGEPERCENT = {902, 217, 98, 33};
constexpr Box PLAY_GAUGE        = {729, 170, 459, 34};
constexpr Box PLAY_HEADER       = {1541, 975, 369, 60};
constexpr Box PLAY_DIFFICULTY   = {1668, 914, 197, 28}; // chart type only; exclude the numeric LV row
constexpr Box PLAY_PGREAT       = {1626, 213, 62, 16};
constexpr Box PLAY_GREAT        = {1626, 197, 62, 16};
constexpr Box PLAY_GOOD         = {1626, 181, 62, 16};
constexpr Box PLAY_BAD          = {1626, 165, 62, 16};
constexpr Box PLAY_POOR         = {1626, 150, 62, 16};
constexpr Box PLAY_COMBOBREAK   = {1626, 134, 62, 16};
constexpr Box PLAY_FAST         = {1692, 180, 75, 18};
constexpr Box PLAY_SLOW         = {1692, 132, 75, 18};

constexpr Box RESULT_GAUGE      = {1368, 751, 504, 259};
// The graph itself is mirrored differently from the option/digit panel.
// Settled independent BCS/Flamingo result frames put its right interior
// at x548 (1P) and x1870 (2P); the terminal samples stay 3–4px inside.
constexpr Box RESULT_GAUGE_1P   = {48, 751, 504, 259};
constexpr int RESULT_ENDPOINT_1P_X = 545;
constexpr int RESULT_ENDPOINT_2P_X = 1866;
constexpr Box RESULT_OPTION     = {1492, 726, 377, 21};
constexpr Box RESULT_CLEARTYPE  = {1704, 637, 164, 30};
constexpr Box RESULT_SCORE      = {1705, 498, 164, 37};
constexpr Box RESULT_PGREAT     = {1721, 274, 134, 21};
constexpr Box RESULT_GREAT      = {1721, 246, 134, 21};
constexpr Box RESULT_GOOD       = {1721, 218, 134, 21};
constexpr Box RESULT_BAD        = {1721, 190, 134, 21};
constexpr Box RESULT_POOR       = {1721, 163, 134, 21};
constexpr Box RESULT_FAST       = {1433, 87, 83, 15};
constexpr Box RESULT_SLOW       = {1433, 71, 83, 15};
constexpr Box RESULT_COMBOBREAK = {1749, 78, 150, 25};
constexpr Box RESULT_DIFF_2P    = {700, 5, 220, 50};
constexpr Box RESULT_DIFF_1P    = {920, 5, 260, 50};
constexpr Box RESULT_BANNER_2P  = {680, 5, 640, 125};
constexpr Box RESULT_BANNER_1P  = {880, 5, 720, 125};

Rect to_rect(Box b, const std::string &side, bool translate_1p, bool mirror_1p = false) {
    int x = b.x;
    if (mirror_1p && side == "1P") x = REF_W - b.x - b.w;
    else if (translate_1p && side == "1P") x = b.x - PANEL_1P_SHIFT;
    int y = REF_H - b.y_bot - b.h;
    x = std::max(0, std::min(REF_W - 1, x));
    y = std::max(0, std::min(REF_H - 1, y));
    int w = std::min(b.w, REF_W - x);
    int h = std::min(b.h, REF_H - y);
    return {x, y, std::max(1, w), std::max(1, h)};
}

// The six 1P judge values are not an exact mirror of the 2P numerals.
// Keep their row positions and crop only the numerals to the right of the labels.
Rect play_detail_rect(Box box, const std::string &side) {
    if (side == "1P" && box.x == PLAY_PGREAT.x) {
        box.x = 264;
        box.w = 64;
        return to_rect(box, side, false);
    }
    return to_rect(box, side, false, true);
}

// Crop a Rect from 1920x1080 BGRA into a tight BGRA buffer (optionally 2x upscaled for OCR)
std::vector<uint8_t> crop_bgra(const uint8_t *src, int stride, Rect r, int scale = 1) {
    int dw = r.w * scale;
    int dh = r.h * scale;
    std::vector<uint8_t> out((size_t)dw * dh * 4);
    for (int y = 0; y < dh; ++y) {
        int sy = r.y + y / scale;
        const uint8_t *srow = src + (size_t)sy * stride;
        uint8_t *drow = out.data() + (size_t)y * dw * 4;
        for (int x = 0; x < dw; ++x) {
            int sx = r.x + x / scale;
            std::memcpy(drow + x * 4, srow + sx * 4, 4);
        }
    }
    return out;
}

void rgb_to_hsv(int r, int g, int b, int &H, int &S, int &V) {
    int mx = std::max({r, g, b});
    int mn = std::min({r, g, b});
    int d = mx - mn;
    V = mx;
    S = (mx == 0) ? 0 : (d * 255) / mx;
    if (d == 0) {
        H = 0;
    } else {
        double hf = 0.0;
        if (mx == r) hf = std::fmod((double)(g - b) / d, 6.0);
        else if (mx == g) hf = (double)(b - r) / d + 2.0;
        else hf = (double)(r - g) / d + 4.0;
        H = (int)std::llround(hf * 30.0);
        if (H < 0) H += 180;
    }
}

struct CompBox { int x, y, w, h; };

std::vector<CompBox> connected_components(const std::vector<uint8_t> &mask, int w, int h) {
    std::vector<uint8_t> vis((size_t)w * h, 0);
    std::vector<CompBox> out;
    std::vector<int> stk;
    for (int p = 0; p < w * h; ++p) {
        if (!mask[p] || vis[p]) continue;
        vis[p] = 1;
        stk.push_back(p);
        int minx = w, maxx = 0, miny = h, maxy = 0;
        while (!stk.empty()) {
            int q = stk.back();
            stk.pop_back();
            int qx = q % w, qy = q / w;
            minx = std::min(minx, qx);
            maxx = std::max(maxx, qx);
            miny = std::min(miny, qy);
            maxy = std::max(maxy, qy);
            for (int dy = -1; dy <= 1; ++dy) {
                int ny = qy + dy;
                if (ny < 0 || ny >= h) continue;
                for (int dx = -1; dx <= 1; ++dx) {
                    int nx = qx + dx;
                    if (nx < 0 || nx >= w) continue;
                    int np = ny * w + nx;
                    if (mask[np] && !vis[np]) {
                        vis[np] = 1;
                        stk.push_back(np);
                    }
                }
            }
        }
        out.push_back({minx, miny, maxx - minx + 1, maxy - miny + 1});
    }
    return out;
}

enum class SegMode { Default, Cyan, Judge, PureWhite };

int decode_7segment(const uint8_t *bgra, int stride, Rect r, SegMode mode, bool *rejected = nullptr, double judge_peak_factor = 0.0, int purewhite_threshold = 135) {
    int w = r.w, h = r.h;
    std::vector<uint8_t> mask((size_t)w * h, 0);
    if (mode == SegMode::Cyan) {
        int peak_bg = 0;
        for (int y = 0; y < h; ++y) {
            const uint8_t *row = bgra + (size_t)(r.y + y) * stride + r.x * 4;
            for (int x = 0; x < w; ++x) {
                int b = row[x * 4], g = row[x * 4 + 1], rv = row[x * 4 + 2];
                if (b > rv + 15 && g > rv + 10) peak_bg = std::max(peak_bg, std::min(b, g));
            }
        }
        int thr_b = (peak_bg >= 180) ? 165 : std::max(45, (int)(peak_bg * 0.55));
        int thr_g = (peak_bg >= 180) ? 155 : std::max(40, (int)(peak_bg * 0.52));
        for (int y = 0; y < h; ++y) {
            const uint8_t *row = bgra + (size_t)(r.y + y) * stride + r.x * 4;
            for (int x = 0; x < w; ++x) {
                int b = row[x * 4], g = row[x * 4 + 1];
                if (b > thr_b && g > thr_g) mask[y * w + x] = 1;
            }
        }
    } else if (mode == SegMode::PureWhite) {
        for (int y = 0; y < h; ++y) {
            const uint8_t *row = bgra + (size_t)(r.y + y) * stride + r.x * 4;
            for (int x = 0; x < w; ++x) {
                int b = row[x * 4], g = row[x * 4 + 1], rv = row[x * 4 + 2];
                int mn = std::min({rv, g, b}), mx = std::max({rv, g, b});
                if (mn - (int)std::llround((mx - mn) * 1.5) > purewhite_threshold) mask[y * w + x] = 1;
            }
        }
    } else if (mode == SegMode::Judge) {
        int peak_w = 0;
        for (int y = 0; y < h; ++y) {
            const uint8_t *row = bgra + (size_t)(r.y + y) * stride + r.x * 4;
            for (int x = 0; x < w; ++x) {
                int mn = std::min({row[x * 4], row[x * 4 + 1], row[x * 4 + 2]});
                if (mn > peak_w) peak_w = mn;
            }
        }
        int thr_w = judge_peak_factor > 0.0 ? std::max(45, (int)(peak_w * judge_peak_factor))
            : (peak_w >= 200) ? 180 : std::max(45, (int)(peak_w * 0.55));
        for (int y = 0; y < h; ++y) {
            const uint8_t *row = bgra + (size_t)(r.y + y) * stride + r.x * 4;
            for (int x = 0; x < w; ++x) {
                if (std::min({row[x * 4], row[x * 4 + 1], row[x * 4 + 2]}) > thr_w) mask[y * w + x] = 1;
            }
        }
    } else {
        std::vector<uint8_t> gray((size_t)w * h);
        long long sum = 0;
        for (int y = 0; y < h; ++y) {
            const uint8_t *row = bgra + (size_t)(r.y + y) * stride + r.x * 4;
            for (int x = 0; x < w; ++x) {
                uint8_t gv = (uint8_t)(row[x * 4 + 2] * 0.299 + row[x * 4 + 1] * 0.587 + row[x * 4] * 0.114);
                gray[y * w + x] = gv;
                sum += gv;
            }
        }
        int thr = ((double)sum / (w * h)) > 50.0 ? 110 : 60;
        for (int i = 0; i < w * h; ++i) if (gray[i] > thr) mask[i] = 1;
    }

    int min_h = std::max(7, (int)(h * 0.45));
    int max_h = (int)(h * 0.96);
    std::vector<CompBox> boxes;
    for (auto &c : connected_components(mask, w, h)) {
        if (c.h < min_h || c.h > max_h || c.w < 3) continue;
        if (mode == SegMode::Judge && (c.x < 4 || c.w > 38)) continue;
        if (mode == SegMode::Cyan && (c.x < 1 || c.w > 44)) continue;
        boxes.push_back(c);
    }
    if (boxes.empty()) return -1;
    std::sort(boxes.begin(), boxes.end(), [](const CompBox &a, const CompBox &b) { return a.x < b.x; });

    static const std::map<std::string, int> seg_map = {
        {"1111110", 0}, {"1110110", 0}, {"0110000", 1}, {"1101101", 2}, {"1101111", 2},
        {"1111001", 3}, {"0110011", 4}, {"1011011", 5}, {"1011111", 6}, {"1110000", 7},
        {"1110010", 7}, {"1111111", 8}, {"1111011", 9}, {"1110011", 9}
    };

    std::string digits;
    for (const auto &b : boxes) {
        double ratio = (double)b.w / b.h;
        if (ratio > 2.65) continue;
        if (ratio <= 0.65) { digits.push_back('1'); continue; }
        uint8_t cn[15 * 23];
        for (int ny = 0; ny < 15; ++ny) {
            int sy = b.y + std::min(b.h - 1, (ny * b.h) / 15);
            for (int nx = 0; nx < 23; ++nx) {
                int sx = b.x + std::min(b.w - 1, (nx * b.w) / 23);
                cn[ny * 23 + nx] = mask[sy * w + sx] ? 255 : 0;
            }
        }
        auto mean_r = [&](int y0, int y1, int x0, int x1) {
            int s = 0, c = 0;
            for (int yy = y0; yy < y1; ++yy)
                for (int xx = x0; xx < x1; ++xx) { s += cn[yy * 23 + xx]; ++c; }
            return c ? (double)s / c : 0.0;
        };
        std::string key;
        key.push_back(mean_r(0, 3, 6, 17) > 70 ? '1' : '0');
        // RESULT timing/CB glyphs are short: the old right-upper box can
        // graze the middle bar of a 6. Move only this box up two rows and
        // require five of its eight cells. Preserve the Judge/Cyan masks.
        const bool upper_right = mode == SegMode::PureWhite
            ? mean_r(2, 4, 19, 23) >= (255.0 * 5 / 8)
            : mean_r(4, 6, 19, 23) > 70;
        key.push_back(upper_right ? '1' : '0');
        key.push_back(mean_r(10, 12, 19, 23) > 70 ? '1' : '0');
        key.push_back(mean_r(12, 15, 6, 17) > 70 ? '1' : '0');
        key.push_back(mean_r(10, 12, 0, 4) > 70 ? '1' : '0');
        key.push_back(mean_r(4, 6, 0, 4) > 70 ? '1' : '0');
        // This window is 11x4: a clean thin horizontal stroke can occupy
        // exactly one full row. Contrast and all other segment gates stay.
        key.push_back(mean_r(6, 10, 6, 17) >= (255.0 * 11 / 44) ? '1' : '0');
        auto it = seg_map.find(key);
        if (it != seg_map.end()) digits.push_back((char)('0' + it->second));
        else if (rejected && b.w >= 8 && b.h >= 9) *rejected = true; // numeral-sized non-noise component
    }
    return digits.empty() || digits.size() > 4 ? -1 : std::stoi(digits);
}

// Only recover an incomplete number from a visibly faded white digit row.
// These crops contain the exact numerals even during the early reveal; a
// fixed 135 whiteness threshold splits them into disconnected fragments.
int decode_result_white_number(const uint8_t *bgra, int stride, Rect r) {
    bool original_rejected=false;
    const int original=decode_7segment(bgra,stride,r,SegMode::PureWhite,&original_rejected);
    int peak=0;
    for (int y=0;y<r.h;++y) {
        const uint8_t *row=bgra+size_t(r.y+y)*stride+r.x*4;
        for (int x=0;x<r.w;++x) {
            const int mn=std::min({row[x*4],row[x*4+1],row[x*4+2]});
            const int mx=std::max({row[x*4],row[x*4+1],row[x*4+2]});
            peak=std::max(peak,mn-int(std::llround((mx-mn)*1.5)));
        }
    }
    // Preserve confidently decoded bright frames. An actual rejected numeral
    // component still warrants recovery even with another bright pixel in
    // the row (e.g. mixed intensities during a transition). Require agreement
    // of two masks and only recover a strictly longer number.
    if (peak<150 || (peak>=200 && !original_rejected)) return original;
    bool lo_rejected=false,hi_rejected=false;
    const int lo=decode_7segment(bgra,stride,r,SegMode::PureWhite,&lo_rejected,0.0,int(peak*0.45));
    const int hi=decode_7segment(bgra,stride,r,SegMode::PureWhite,&hi_rejected,0.0,int(peak*0.50));
    if (lo>=10 && lo==hi && !lo_rejected && !hi_rejected &&
        (original<0 || std::to_string(lo).size()>std::to_string(original).size()))
        return lo;
    return original;
}

int ocr_digit_box(const uint8_t *bgra, int stride, Rect r) {
    auto buf = crop_bgra(bgra, stride, r, 3);
    std::string txt = ocr_join_lines(ocr_recognize_bgra(buf.data(), r.w * 3, r.h * 3, r.w * 12, false));
    std::string d;
    for (char c : txt) {
        if (c >= '0' && c <= '9') d.push_back(c);
        else if (c == 'O' || c == 'o' || c == 'D') d.push_back('0');
        else if (c == 'I' || c == 'l' || c == '|') d.push_back('1');
        else if (c == 'S') d.push_back('5');
        else if (c == 'B') d.push_back('8');
    }
    if (d.empty() || d.size() > 4) return -1;
    return std::stoi(d);
}

int decode_play_detail(const uint8_t *bgra, int stride, Rect r) {
    static const std::pair<int, const char *> tmpls[] = {
        {0, "0111111111001111111111111000001111110000011111100000111111000001111110000011111100000111111000001111111111111001111111110"},
        {2, "1111111111011111111110000000001110000000011100001111110011111111100111111100011100000000111000000001111111111111111111111"},
        {3, "1111111111111111111111000000001110000000001100001111111000011111110000000111100000000011000000001111111111111111111111110"},
        {4, "0000011111100001111111000111101110001110011100111000111111110001111111111111111111111111000000001110000000011100000000111"},
        {5, "1111111111111111111111111000000001111011000011111111110111111111100000000011100000000111000000011111111111111011111111110"},
        {6, "1111111111111111111111111000000001111110100011111111110111111111111110000011111100000111111000001111111111111101111111110"},
        {7, "1111111111111111111111000000011100000000111000000011100000001110000000011100000001110000000011100000001110000000111100000"},
        {8, "0111111111011111111111111000001111110000011111111111111011111111101111101111111100000111111000001111111111111101111111110"},
        {9, "0111111111011111111111111000001111110000011111100000111111111111111111111111100000001111000000001111111111111111111111110"}
    };
    int w = r.w, h = r.h;
    std::vector<uint8_t> mask((size_t)w * h, 0);
    for (int y = 0; y < h; ++y) {
        const uint8_t *row = bgra + (size_t)(r.y + y) * stride + r.x * 4;
        for (int x = 0; x < w; ++x) {
            int gv = (int)(row[x * 4 + 2] * 0.299 + row[x * 4 + 1] * 0.587 + row[x * 4] * 0.114);
            if (gv > 100) mask[y * w + x] = 1;
        }
    }
    int min_h = std::max(6, (int)(h * 0.45)), max_h = (int)(h * 0.95);
    std::vector<CompBox> boxes;
    for (auto &c : connected_components(mask, w, h)) {
        if (c.h >= min_h && c.h <= max_h && c.w >= 2 && c.w <= 20) boxes.push_back(c);
    }
    if (boxes.empty() || boxes.size() > 4) return -1;
    std::sort(boxes.begin(), boxes.end(), [](const CompBox &a, const CompBox &b) { return a.x < b.x; });

    std::string out;
    for (const auto &b : boxes) {
        if ((double)b.w / b.h <= 0.55) { out.push_back('1'); continue; }
        int best_d = -1, best_sc = -1;
        for (auto &[d, t] : tmpls) {
            int sc = 0;
            for (int ny = 0; ny < 11; ++ny) {
                int sy = b.y + std::min(b.h - 1, (ny * b.h) / 11);
                for (int nx = 0; nx < 11; ++nx) {
                    int sx = b.x + std::min(b.w - 1, (nx * b.w) / 11);
                    char bit = mask[sy * w + sx] ? '1' : '0';
                    if (bit == t[ny * 11 + nx]) ++sc;
                }
            }
            if (sc > best_sc) { best_sc = sc; best_d = d; }
        }
        if (best_sc < 80 || best_d < 0) return -1;
        out.push_back((char)('0' + best_d));
    }
    return out.empty() ? -1 : std::stoi(out);
}

struct ResultGaugeInfo {
    bool has_gauge = false;
    bool is_hard = false;
    bool is_assist = false; // true ONLY for 60%-border ASSIST EASY panel; false for 80%-border EASY/NORMAL
    bool in_red_zone = false;
    int gauge_pct = -1;     // -1 when gauge box is not visible (never misleadingly 0%)
};

ResultGaugeInfo analyze_result_gauge(const uint8_t *bgra, int stride, const std::string &side) {
    Rect r = to_rect(side == "1P" ? RESULT_GAUGE_1P : RESULT_GAUGE, side, false);
    int w = r.w, h = r.h;
    int bot_red = 0, bot_grn = 0, bot_blu = 0, bot_tot = 0;
    for (int y = h / 2; y < h - 4; y += 2) {
        const uint8_t *row = bgra + (size_t)(r.y + y) * stride + r.x * 4;
        for (int x = (int)(w * 0.15); x < (int)(w * 0.85); x += 2) {
            int b = row[x * 4], g = row[x * 4 + 1], rv = row[x * 4 + 2];
            ++bot_tot;
            if (rv > 22 && rv - g >= 10 && rv - b >= 10) ++bot_red;
            else if (g > 18 && g - rv >= 6) ++bot_grn;
            else if (b > 28 && b - rv >= 10) ++bot_blu;
        }
    }
    bool is_hard = (double)bot_red / std::max(1, bot_tot) > 0.35;
    bool is_normal_blue = (double)bot_blu / std::max(1, bot_tot) > 0.25 && bot_blu > bot_grn;
    bool has_g = is_hard || ((double)(bot_grn + bot_blu) / std::max(1, bot_tot) > 0.25);
    if (!has_g) return {};
    if (is_hard) return {true, true, false, false, 100};

    int xlo = (int)(w * 0.22), xhi = (int)(w * 0.82);
    auto med_row = [&](int y, int ch_off) {
        std::vector<int> vals;
        const uint8_t *row = bgra + (size_t)(r.y + y) * stride + r.x * 4;
        for (int x = xlo; x < xhi; x += 3) vals.push_back(row[x * 4 + ch_off]);
        if (vals.empty()) return 0;
        std::nth_element(vals.begin(), vals.begin() + vals.size() / 2, vals.end());
        return vals[vals.size() / 2];
    };
    int y_red_top = 4;
    for (int y = 0; y < (int)(h * 0.25); ++y) {
        if (med_row(y, 2) - std::max(med_row(y, 1), med_row(y, 0)) >= 14) { y_red_top = y; break; }
    }
    int lower_ch = is_normal_blue ? 0 : 1; // B channel for NORMAL blue gauge, G for EASY/ASSIST green
    int border_y = (int)(h * 0.24);
    for (int y = y_red_top + 8; y < (int)(h * 0.70); ++y) {
        if (med_row(y, lower_ch) > med_row(y, 2) + 5) { border_y = y; break; }
    }
    double border_ratio = (double)(border_y - y_red_top) / std::max(1, h - 6 - y_red_top);
    int border_pct = (border_ratio >= 0.32) ? 60 : 80;

    const bool is_assist = border_pct == 60;
    // A clear on an 80% panel needs no endpoint reading.
    if (!is_assist) return {true, false, false, true, -1};

    // The normalized chart has a fixed right-edge sampling column. Only
    // tolerate two pixels of horizontal jitter; never walk backwards through
    // historical HP to find a stronger/older line.
    const int endpoint_x = (side == "1P" ? RESULT_ENDPOINT_1P_X : RESULT_ENDPOINT_2P_X) - r.x;
    auto endpoint_score = [&](int x, int y) {
        const uint8_t *px = bgra + (size_t)(r.y + y) * stride + (r.x + x) * 4;
        int b = px[0], g = px[1], rv = px[2];
        int red = rv >= 75 && rv - std::max(g,b) >= 30 ? rv - med_row(y,2) : 0;
        int green = g >= 60 && g - std::max(rv,b) >= 20 ? g - med_row(y,1) : 0;
        int score = std::max(red,green);
        // Avoid mistaking the horizontal clear border itself for a line.
        if (std::abs(y-border_y) <= 2 && score < 30) return 0;
        return score;
    };
    int end_y = -1, best_score = 24;
    for (int y = y_red_top + 2; y < h - 6; ++y) {
        int score = endpoint_score(endpoint_x,y);
        if (score <= best_score) continue;
        int neighbors = 0;
        for (int dx : {-2,-1,1,2}) {
            for (int dy=-5; dy<=5; ++dy) {
                if (y+dy < y_red_top+2 || y+dy >= h-6) continue;
                if (endpoint_score(endpoint_x+dx,y+dy) >= 20) {
                    ++neighbors;
                    break;
                }
            }
        }
        if (neighbors >= 2) { end_y=y; best_score=score; }
    }
    if (end_y < 0) return {true, false, true, false, -1};

    int pct;
    if (end_y <= border_y) {
        pct = (int)std::llround(border_pct + (100.0-border_pct) * (border_y-end_y) / std::max(1,border_y-y_red_top));
    } else {
        pct = std::min(border_pct-1,(int)std::llround(border_pct * (double)(h-6-end_y) / std::max(1,h-6-border_y)));
    }
    pct = std::clamp(pct,0,100);
    return {true,false,true,pct >= 79,pct};
}

bool detect_cleartype_failed(const uint8_t *bgra, int stride, const std::string &side) {
    Rect r = to_rect(RESULT_CLEARTYPE, side, true);
    int red_only = 0, cool = 0;
    for (int y = 0; y < r.h; ++y) {
        const uint8_t *row = bgra + (size_t)(r.y + y) * stride + r.x * 4;
        for (int x = 0; x < r.w; ++x) {
            int b = row[x * 4], g = row[x * 4 + 1], rv = row[x * 4 + 2];
            if ((rv > 120 && rv - b > 55 && b < 85) || (rv > 170 && rv - g > 60 && rv - b > 60)) ++red_only;
            if (b > 150 && b >= rv - 10) ++cool;
        }
    }
    double ratio = (double)red_only / std::max(1, r.w * r.h);
    return ratio > 0.042 && red_only > (int)(cool * 1.3);
}

std::string classify_diff_color(const uint8_t *bgra, int stride, Rect r, bool inner_roi) {
    int y0 = inner_roi ? (int)(r.h * 0.22) : 0;
    int y1 = inner_roi ? (int)(r.h * 0.78) : r.h;
    int x0 = inner_roi ? (int)(r.w * 0.08) : 0;
    int x1 = inner_roi ? (int)(r.w * 0.92) : r.w;
    int yel = 0, red = 0, pur = 0, blu = 0;
    for (int y = y0; y < y1; ++y) {
        const uint8_t *row = bgra + (size_t)(r.y + y) * stride + r.x * 4;
        for (int x = x0; x < x1; ++x) {
            int H, S, V;
            rgb_to_hsv(row[x * 4 + 2], row[x * 4 + 1], row[x * 4], H, S, V);
            if (S < 95 || V < 120) continue;
            if (H >= 15 && H <= 38) ++yel;
            else if (H <= 10 || H >= 168) ++red;
            else if (H >= 130 && H <= 165) ++pur;
            else if (H >= 92 && H <= 125) ++blu;
        }
    }
    int mx = std::max({yel, red, pur, blu});
    if (mx < 45) return "";
    if (mx == red) return "ANOTHER";
    if (mx == yel) return "HYPER";
    if (mx == pur) return "LEGGENDARIA";
    return "NORMAL";
}

// Dedicated PLAY plate at the fixed top-corner position, not a SELECT level
// square and not the dim unoccupied side. The fill extends across the two
// wings and horizontal rails; requiring the same hue across that shape
// rejects isolated text, the purple frame line and broad artwork fills.
bool has_play_difficulty_plate(const uint8_t *bgra, int stride, const std::string &side) {
    const Rect r = to_rect(PLAY_DIFFICULTY, side, false, side == "1P");
    auto color = [&](int x, int y) {
        const auto *p = bgra + (r.y + y) * stride + (r.x + x) * 4;
        int h,s,v;
        rgb_to_hsv(p[2],p[1],p[0],h,s,v);
        if (s < 100 || v < 55) return 0;
        if (h <= 9 || h >= 170) return 1;  // ANOTHER
        if (h >= 12 && h <= 38) return 2; // HYPER
        if (h >= 39 && h <= 88) return 3; // BEGINNER
        if (h >= 89 && h <= 127) return 4; // NORMAL
        if (h >= 128 && h <= 165) return 5; // LEGGENDARIA
        return 0;
    };
    int left[6]{}, right[6]{}, rails[6]{}, outer[6]{}, dark_edge = 0;
    for (int y = 7; y <= 21; y += 3) {
        for (int x = 17; x <= 41; x += 4) ++left[color(x,y)];
        for (int x = 155; x <= 179; x += 4) ++right[color(x,y)];
    }
    for (int x = 29; x <= 167; x += 6) {
        for (int y : {4, 6, 23, 25}) ++rails[color(x,y)];
        for (int y : {-4, -2, 29, 31}) ++outer[color(x,y)];
        // At least one dark outline rail. Its sampled pixels are outside
        // the saturated badge body even when the fill itself is dim.
        for (int y : {1, 27}) {
            const auto *p = bgra + (r.y+y)*stride + (r.x+x)*4;
            dark_edge += std::max({p[0],p[1],p[2]}) < 58;
        }
    }
    if (dark_edge < 17) return false;
    for (int c = 1; c <= 5; ++c) {
        if (left[c] >= 20 && right[c] >= 20 && rails[c] >= 47 &&
            rails[c] >= outer[c] + 29) return true;
    }
    return false;
}

std::string compute_dj_level(double rate) {
    if (rate >= 88.89) return "AAA";
    if (rate >= 77.78) return "AA";
    if (rate >= 66.67) return "A";
    if (rate >= 55.56) return "B";
    if (rate >= 44.44) return "C";
    if (rate >= 33.33) return "D";
    if (rate >= 22.22) return "E";
    return "F";
}

} // namespace

BattleOptions parse_battle_options(const std::string &text) {
    std::string key;
    for (unsigned char c : text) {
        if (c == '0') c = 'O';
        if (c == '1') c = 'I';
        if (std::isalnum(c)) key += (char)std::toupper(c);
    }
    auto has = [&](const char *s) { return key.find(s) != std::string::npos; };
    BattleOptions o;
    o.battle = has("BATT") || has("ATTLE");
    o.ascr = has("ASCR") || has("AUTOSCR");
    bool mir = has("MIR"), ran = has("RAN");
    if (mir && ran) { o.conflict = true; return o; }
    if (mir) o.mode = "DBM";
    if (ran) o.mode = "DBR";
    if (has("MIROFF")) o.mirror = "MIR/OFF";
    else if (has("OFFMIR")) o.mirror = "OFF/MIR";
    else if (has("MIRMIR")) o.mirror = "MIR/MIR";
    else if (has("RANRAN")) o.mirror = "RAN/RAN";
    o.complete = has("BATTLE") && !o.mirror.empty();
    return o;
}

// Only combine evidence from a single option line, side and PLAY generation.
// A lone MIR/RAN also occurs in ordinary DP; BATTLE alone says nothing about mode.
static BattleOptions read_options(const uint8_t *p, int stride, int h) {
    auto buf = crop_bgra(p, stride, {0,0,OptionBand::w,h},2);
    BattleOptions best;
    for (const auto &line : ocr_recognize_bgra(buf.data(),OptionBand::w*2,h*2,OptionBand::w*8,false)) {
        if (line.confidence < .45f) continue;
        auto o = parse_battle_options(line.text);
        if (!o.battle) continue;
        if (o.complete || o.conflict) return o;
        if (!best.battle || !o.mode.empty()) best = o;
    }
    return best;
}

void IidxStreamTracker::note_music_select_boundary() {
    if (play_session_) {
        play_session_->tail_closed = true;
        play_session_->select_boundary_seen = true;
    }
}

void IidxStreamTracker::accept_tail(const TailBatch &batch, const std::string &side) {
    if (!play_session_ || batch.session != session_id_ ||
        Clock::now() - play_session_->last_seen >= std::chrono::seconds(25)) return;
    auto &ps = *play_session_;
    ps.tail_closed = true;
    if (batch.shutter) saw_nonblack_after_play_ = true;
    else if (!saw_nonblack_after_play_) saw_black_after_play_ = true;
    if (ps.is_battle == 0) return;
    const auto &locked = side == "1P" || side == "2P" ? side : ps.side;
    if (locked.empty()) return;
    const size_t n = std::min(batch.count,TailBatch::capacity);
    // Sample up to four distinct instants, latest first, on the PLAY side only.
    for (int s=0;s<2;++s) {
        if ((locked=="1P" && !s) || (locked=="2P" && s)) continue;
        BattleOptions best;
        for (size_t k=0; k<n; k+=std::max<size_t>(1,(n+3)/4)) {
            const auto &band=batch.samples[(batch.count-1-k)%TailBatch::capacity][s];
            auto o=read_options(band.bytes.data(),OptionBand::w*4,OptionBand::h);
            if (!o.battle || o.mode.empty() || o.conflict) continue;
            if (!best.mode.empty() && o.mode!=best.mode) { best={}; break; }
            if (best.mode.empty() || o.complete || o.ascr) best=o;
            if (o.complete && o.ascr) break;
        }
        ps.early[s]=best;
    }
}

std::string ScoreRecord::to_json(int user_id) const {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(2);
    oss << "{"
        << "\"user_id\":" << user_id << ","
        << "\"song_key\":\"" << json_escape(song_key) << "\","
        << "\"title\":\"" << json_escape(title) << "\","
        << "\"artist\":\"" << json_escape(artist) << "\","
        << "\"style\":\"" << json_escape(style) << "\","
        << "\"difficulty\":\"" << json_escape(difficulty) << "\","
        << "\"level\":" << level << ","
        << "\"notes\":" << notes << ","
        << "\"battle_type\":\"" << json_escape(battle_type) << "\","
        << "\"mirror_type\":" << (mirror_type.empty() ? "null" : "\"" + json_escape(mirror_type) + "\"") << ","
        << "\"mirror_desc\":" << (mirror_type.empty() ? "null" : "\"" + json_escape(mirror_type) + "\"") << ","
        << "\"has_ascr\":" << (!ascr_known ? "null" : has_ascr ? "true" : "false") << ","
        << "\"clear_lamp\":" << (clear_lamp.empty() ? "null" : "\"" + json_escape(clear_lamp) + "\"") << ","
        << "\"displayed_lamp\":" << (clear_lamp.empty() ? "null" : "\"" + json_escape(clear_lamp) + "\"") << ","
        << "\"true_lamp\":\"" << json_escape(true_lamp) << "\","
        << "\"lamp_reason\":\"" << json_escape(lamp_reason) << "\","
        << "\"dj_level\":\"" << json_escape(dj_level) << "\","
        << "\"score\":" << score << ","
        << "\"score_rate\":" << score_rate << ",";
    auto opt_int = [&](const char *k, int v) {
        oss << "\"" << k << "\":";
        if (v >= 0) oss << v; else oss << "null";
        oss << ",";
    };
    opt_int("miss_count", miss_count);
    opt_int("pgreat", pgreat);
    opt_int("great", great);
    opt_int("good", good);
    opt_int("bad", bad);
    opt_int("poor", poor);
    opt_int("fast", fast);
    opt_int("slow", slow);
    opt_int("combo_break", combo_break);
    oss << "\"source\":\"streaming\","
        << "\"image_path\":\"stream:obs-native-plugin\""
        << "}";
    return oss.str();
}

IidxStreamTracker::IidxStreamTracker(const SongCatalog &catalog) : catalog_(catalog) {}

bool IidxStreamTracker::detect_graph_info_bar(const uint8_t *bgra, int stride, const std::string &side) {
    int x0 = (side == "1P") ? 1490 : 0;
    int orange = 0;
    for (int y = 0; y < 64; ++y) {
        const uint8_t *row = bgra + (size_t)y * stride + x0 * 4;
        for (int x = 0; x < 430; ++x) {
            int H, S, V;
            rgb_to_hsv(row[x * 4 + 2], row[x * 4 + 1], row[x * 4], H, S, V);
            if (H >= 8 && H <= 25 && S > 150 && V > 170) ++orange;
        }
    }
    return orange > 2500;
}

bool IidxStreamTracker::is_song_progress_near_end(const uint8_t *bgra, int stride) {
    // DP outer lane S->E song progress tracks at 1920x1080:
    // Left track x=431..439, Right track x=1477..1485; bottom ~15% near 'E' is y=575..680.
    // Glowing amber/orange cursor: H in [8, 32], S > 100, V > 130 (~25-60 pixels per side).
    int l_cnt = 0, r_cnt = 0;
    for (int y = 575; y <= 680; ++y) {
        const uint8_t *row = bgra + (size_t)y * stride;
        for (int x = 431; x <= 439; ++x) {
            int H, S, V;
            rgb_to_hsv(row[x * 4 + 2], row[x * 4 + 1], row[x * 4], H, S, V);
            if (H >= 8 && H <= 32 && S > 100 && V > 130) ++l_cnt;
        }
        for (int x = 1477; x <= 1485; ++x) {
            int H, S, V;
            rgb_to_hsv(row[x * 4 + 2], row[x * 4 + 1], row[x * 4], H, S, V);
            if (H >= 8 && H <= 32 && S > 100 && V > 130) ++r_cnt;
        }
    }
    return (l_cnt >= 10 || r_cnt >= 10);
}

double IidxStreamTracker::match_dp_result_badge(const uint8_t *bgra, int stride, int *x, int *y) {
    // Sub-millisecond TM_CCOEFF_NORMED on bottom-center DP triangle ROI (x: 915..1005, y: 1020..1065)
    constexpr int RX = 915, RY = 1020, RW = 90, RH = 45;
    double gray[RH * RW];
    for (int y = 0; y < RH; ++y) {
        const uint8_t *row = bgra + (size_t)(RY + y) * stride + RX * 4;
        for (int x = 0; x < RW; ++x) {
            // Standard BT.601 luma matching cv::COLOR_BGR2GRAY
            gray[y * RW + x] = 0.114 * row[x * 4] + 0.587 * row[x * 4 + 1] + 0.299 * row[x * 4 + 2];
        }
    }
    // Precompute zero-mean template & norm once
    static thread_local double tpl_zm[kDpBadgeH * kDpBadgeW];
    static thread_local double tpl_norm = 0.0;
    static thread_local bool tpl_init = false;
    if (!tpl_init) {
        double mean = 0.0;
        for (int i = 0; i < kDpBadgeH * kDpBadgeW; ++i) mean += kDpBadgeTpl[i];
        mean /= (double)(kDpBadgeH * kDpBadgeW);
        double ss = 0.0;
        for (int i = 0; i < kDpBadgeH * kDpBadgeW; ++i) {
            tpl_zm[i] = kDpBadgeTpl[i] - mean;
            ss += tpl_zm[i] * tpl_zm[i];
        }
        tpl_norm = std::sqrt(ss);
        tpl_init = true;
    }
    if (tpl_norm < 1e-6) return 0.0;

    double best = -1.0;
    const int n = kDpBadgeH * kDpBadgeW;
    for (int oy = 0; oy <= RH - kDpBadgeH; ++oy) {
        for (int ox = 0; ox <= RW - kDpBadgeW; ++ox) {
            double sum = 0.0;
            for (int ty = 0; ty < kDpBadgeH; ++ty) {
                const double *r = gray + (oy + ty) * RW + ox;
                for (int tx = 0; tx < kDpBadgeW; ++tx) sum += r[tx];
            }
            double mean = sum / n;
            double dot = 0.0, pss = 0.0;
            for (int ty = 0; ty < kDpBadgeH; ++ty) {
                const double *r = gray + (oy + ty) * RW + ox;
                const double *t = tpl_zm + ty * kDpBadgeW;
                for (int tx = 0; tx < kDpBadgeW; ++tx) {
                    double dv = r[tx] - mean;
                    dot += dv * t[tx];
                    pss += dv * dv;
                }
            }
            if (pss > 1e-3) {
                double score = dot / (std::sqrt(pss) * tpl_norm);
                if (score > best) { best = score; if (x) *x = RX+ox; if (y) *y = RY+oy; }
            }
        }
    }
    return best;
}

// Note font, translated by the independently detected DP emblem. Local
// finite differences remove a slowly changing background/brightness. Both
// the full NOTES label and every digit require coherent strokes and a clear
// winner; no catalog digits or arithmetic are consulted by the pixel reader.
static int read_result_notes_template(const uint8_t *bgra,int stride,int bx,int by) {
    auto feature=[&](int x,int y,int w,int h,std::vector<double>& out) {
        if(x<0 || y<0 || x+w>REF_W || y+h>REF_H) return 0.0;
        std::vector<double> lum(w*h);
        for(int yy=0;yy<h;++yy) for(int xx=0;xx<w;++xx) {
            const auto *p=bgra+size_t(y+yy)*stride+(x+xx)*4;
            lum[yy*w+xx]=std::round(.114*p[0]+.587*p[1]+.299*p[2]);
        }
        out.clear();out.reserve(w*(h-1)+(w-1)*h);
        for(int yy=0;yy<h-1;++yy)for(int xx=0;xx<w;++xx)
            out.push_back(lum[(yy+1)*w+xx]-lum[yy*w+xx]);
        for(int yy=0;yy<h;++yy)for(int xx=0;xx<w-1;++xx)
            out.push_back(lum[yy*w+xx+1]-lum[yy*w+xx]);
        double mean=0;for(auto v:out)mean+=v;mean/=out.size();
        double ss=0;for(auto &v:out) {v-=mean;ss+=v*v;}
        double norm=std::sqrt(ss);if(norm>0)for(auto &v:out)v/=norm;
        return norm;
    };
    auto ncc=[](const std::vector<double>& x,const int16_t* t) {
        double dot=0,ss=0;
        for(size_t j=0;j<x.size();++j){dot+=x[j]*t[j];ss+=double(t[j])*t[j];}
        return ss>0?dot/std::sqrt(ss):0.0;
    };
    std::vector<double> v;
    if(feature(bx+166,by+4,kNotesLabelWidth,kNoteHeight,v)<100 ||
       ncc(v,kNotesLabel)<.88) return -1;
    int n=0;
    for(int j=0;j<4;++j) {
        if(feature(bx+65+j*kNotePitch,by+4,kNoteDigitWidth,kNoteHeight,v)<100) return -1;
        double best=-1,second=-1;int digit=-1;
        for(int i=0;i<10;++i) {
            double a=ncc(v,kNoteDigits[i]);
            if(a>best){second=best;best=a;digit=i;}
            else second=std::max(second,a);
        }
        if(best<.84 || best-second<.035 || (j==0&&digit==0))return -1;
        n=n*10+digit;
    }
    return (n>0 && n%2==0)?n:-1;
}

// Direct capture already has fixed scale; the matched DP emblem supplies the
// translation anchor corresponding to the photo flow's chart geometry.
ResultChartRows IidxStreamTracker::read_result_chart_rows(const SongCatalog &catalog,
    const uint8_t *bgra, int stride, int bx, int by, const std::string &hint, int ex) {
    ResultChartRows out; out.badge_x=bx; out.badge_y=by;
    if (bx<915 || bx>955 || by<1020 || by>1049) return out;
    auto read=[&](int x,int y,int w,int h,bool jp,int scale=2) {
        const int right=std::min(REF_W,x+w), bottom=std::min(REF_H,y+h);
        x=std::max(0,x); y=std::max(0,y);
        Rect r{x,y,right-x,bottom-y};
        if (r.w<=0 || r.h<=0) return std::string{};
        const auto pixels=crop_bgra(bgra,stride,r,scale);
        return ocr_join_lines(ocr_recognize_bgra(pixels.data(),r.w*scale,r.h*scale,r.w*scale*4,jp));
    };
    auto mask_read=[&](int x,int y,int w,int h,int threshold,bool jp) {
        constexpr int scale=3,pad=12;
        if(x<0||y<0||x+w>REF_W||y+h>REF_H) return std::string{};
        const int ww=w*scale+pad*2,hh=h*scale+pad*2;
        std::vector<uint8_t> pixels(size_t(ww)*hh*4,255);
        for(int dy=0;dy<h*scale;++dy) for(int dx=0;dx<w*scale;++dx) {
            const auto *p=bgra+size_t(y+dy/scale)*stride+(x+dx/scale)*4;
            const uint8_t v=std::min({p[0],p[1],p[2]})>threshold?0:255;
            auto *q=pixels.data()+(size_t(dy+pad)*ww+dx+pad)*4; q[0]=q[1]=q[2]=v;
        }
        return ocr_join_lines(ocr_recognize_bgra(pixels.data(),ww,hh,ww*4,jp));
    };
    // Separate horizontal lines, intentionally wider than the old banner.
    // 1920x1080 title / artist both center on DP; never search the full frame.
    out.title=read(bx-374,by-84,780,45,true);
    out.artist=read(bx-374,by-40,780,35,true);
    out.difficulty=read(bx-230,by-4,230,32,false);
    out.notes=read(bx+55,by-4,230,32,false);
    auto upper=[](std::string s){for(char &c:s) if(c>='a'&&c<='z') c=char(c-'a'+'A');return s;};
    const auto d=upper(out.difficulty);
    for (const auto *v:{"LEGGENDARIA","ANOTHER","HYPER","NORMAL","BEGINNER"})
        if (d.find(v)!=std::string::npos) {out.resolved_difficulty=v; break;}
    if (!out.resolved_difficulty.empty()) out.difficulty_provenance="ocr";
    if (out.resolved_difficulty.empty() && !hint.empty()) {
        out.resolved_difficulty=hint;out.difficulty_provenance="color";
    }
    if (!hint.empty() && !out.resolved_difficulty.empty() && hint!=out.resolved_difficulty)
        return out;
    auto parse_notes=[&](const std::string &raw) {
        std::smatch m; const auto n=upper(raw);
        if (std::regex_search(n,m,std::regex("(?:^|[^0-9])([0-9]{3,4})\\s*NOTES?\\b"))) {
            const int v=std::stoi(m[1].str()); if (v>0 && v%2==0 && ex<=2*v) return v;
        }
        return -1;
    };
    out.battle_notes=parse_notes(out.notes);
    // A faint digit may look like a letter. Re-read an independent metadata
    // row with a wider context; never turn letters into guessed digits.
    if (out.battle_notes<0) {
        // Same white-letter mask and padded crop used by the photo recognizer.
        const auto masked=mask_read(bx+63,by-1,212,28,100,false);
        const int n=parse_notes(masked);
        if(n>0) {out.battle_notes=n;out.notes=masked;}
    }
    if (out.battle_notes<0) {
        const auto alt=read(bx-230,by-9,535,44,true,3);
        const int n=parse_notes(alt);
        if(n>0) {out.battle_notes=n;out.notes=alt;}
    }
    out.matched=catalog.match_result_rows(out.title,out.artist,out.resolved_difficulty,out.battle_notes,ex);
    if(!out.matched && out.battle_notes>0) {
        // A single NOTES OCR read is fallible. Ignore a conflicting number
        // only when separate title and artist are both exact and uniquely
        // identify this chart type; use the catalog note count, not the OCR.
        auto m=catalog.match_result_rows(out.title,out.artist,out.resolved_difficulty,-1,ex,true);
        if(m) {out.battle_notes=-1;out.matched=std::move(m);}
    }
    if(!out.matched && out.title.size()<=9 && !out.artist.empty()) {
        // A tiny title can lose one character. The independent artist must
        // corroborate the alternate mask read; the catalog still refuses ties.
        const auto alternate=mask_read(bx-374,by-84,780,45,100,true);
        auto m=catalog.match_result_rows(alternate,out.artist,out.resolved_difficulty,out.battle_notes,ex);
        if(m) {out.title=alternate;out.matched=std::move(m);}
    }
    // Only unresolved charts take the inexpensive font-template path. If the
    // normal OCR read a valid but conflicting NOTES count, do not overwrite it.
    if(!out.matched) {
        const int visual=read_result_notes_template(bgra,stride,bx,by);
        if(visual>0 && ex<=2*visual &&
           (out.battle_notes<=0 || visual==out.battle_notes)) {
            out.battle_notes=visual;out.notes=std::to_string(visual)+" NOTES (visual template)";
            if(!out.resolved_difficulty.empty()) {
                out.matched=catalog.match_result_rows(out.title,out.artist,out.resolved_difficulty,visual,ex);
            } else {
                auto m=catalog.infer_result_difficulty_from_notes(out.title,out.artist,visual,ex);
                if(m) {
                    out.resolved_difficulty=m->difficulty;
                    out.difficulty_provenance="unique-chart-from-visual-notes";
                    out.matched=std::move(m);
                }
            }
        }
    }
    return out;
}

bool IidxStreamTracker::is_black_transition(const uint8_t *bgra, int stride) {
    // Subsample 1920x1080 every 12px (160x90) and check mean V < 22
    double sum_v = 0.0;
    int cnt = 0;
    for (int y = 0; y < REF_H; y += 12) {
        const uint8_t *row = bgra + (size_t)y * stride;
        for (int x = 0; x < REF_W; x += 12) {
            int b = row[x * 4], g = row[x * 4 + 1], r = row[x * 4 + 2];
            sum_v += std::max({r, g, b});
            ++cnt;
        }
    }
    return cnt > 0 && (sum_v / cnt) < 22.0;
}

std::optional<ScoreRecord> IidxStreamTracker::build_play_idle_fallback() {
    auto compute_fallback_lamp = [&](const PlaySession &ps) -> std::string {
        GaugePanelType pg = ps.ever_exh
            ? GaugePanelType::ExHard
            : (ps.ever_hard ? GaugePanelType::Hard : gauge_panel_from_string(ps.gauge_type));
        return resolve_fallback_lamp(pg, ps.last_pct, ps.ever_reached_end, saw_black_after_play_);
    };

    // Prefer exact RESULT snapshot (saved while waiting for CLEAR TYPE fade-in) over rough PLAY HUD numbers!
    if (!play_session_ || play_session_->side.empty() || play_session_->is_battle != 1) return std::nullopt;
    if (pending_result_snapshot_) {
        ScoreRecord rec = *pending_result_snapshot_;
        pending_result_snapshot_.reset();
        pending_chart_verified_=false;pending_chart_session_=0;
        if (play_session_->matched_song &&
            (rec.song_key!=play_session_->matched_song->song_key ||
             rec.difficulty!=play_session_->matched_song->difficulty))
            return std::nullopt;
        std::string lamp = pending_lamp_read_ ? rec.true_lamp : compute_fallback_lamp(*play_session_);
        if (pending_assist_wait_) {
            const auto &ps = *play_session_;
            if (!ps.ever_reached_end || ps.last_pct < 0) lamp.clear();
            else if (pending_assist_clear_confirmed_)
                lamp = resolve_true_lamp(false,GaugePanelType::Assist60,-1,GaugePanelType::Assist60,ps.last_pct);
        }
        pending_assist_wait_ = false;
        pending_assist_since_ = Clock::time_point::min();
        rec.true_lamp = lamp;
        rec.clear_lamp = lamp == "FAILED" ? lamp :
            (!rec.ascr_known || lamp.empty() ? "" : rec.has_ascr ? "A-CLEAR" : lamp);
        if (!pending_lamp_read_) rec.lamp_reason += "; RESULT digits + PLAY fallback lamp";
        std::string key = rec.song_key + ":" + rec.difficulty + ":" + rec.battle_type + ":" + std::to_string(rec.score) + ":" + lamp;
        if (!rec.needs_review() && !pushed_keys_.insert(key).second) return std::nullopt;
        return rec;
    }

    if (!play_session_->matched_song) return std::nullopt;
    const auto &ps = *play_session_;
    // AUTO can read the corrected 1P detail for display. Keep PLAY-only
    // submission disabled until a separate scoreboard consistency check.
    if (ps.side_setting == "AUTO" && ps.side == "1P") return std::nullopt;
    const auto &d = ps.best_details;
    const auto &song = *ps.matched_song;
    if (d.ex < 200 || (song.max_ex>0 && d.ex>song.max_ex)) return std::nullopt;

    std::string lamp = compute_fallback_lamp(ps);
    const auto &opt = ps.early[ps.side == "1P" ? 1 : 0];
    const std::string mode = opt.mode.empty() ? "DB?" : opt.mode;

    ScoreRecord rec;
    rec.song_key = song.song_key;
    rec.title = song.title;
    rec.artist = song.artist;
    rec.difficulty = song.difficulty;
    rec.level = song.level;
    rec.notes = song.battle_notes;
    rec.battle_type = mode;
    rec.mirror_type = opt.mirror;
    rec.has_ascr = opt.ascr;
    rec.ascr_known = opt.ascr; // brief/cropped evidence cannot establish absence
    rec.clear_lamp = lamp == "FAILED" ? lamp : (opt.ascr ? "A-CLEAR" : "");
    rec.true_lamp = lamp;
    std::string key = song.song_key + ":" + song.difficulty + ":" + mode + ":" + std::to_string(d.ex) + ":" + lamp;
    if (!rec.needs_review() && !pushed_keys_.insert(key).second) return std::nullopt;
    rec.lamp_reason = "OBS C++ PLAY->IDLE fallback (" + ps.gauge_type + " " + std::to_string(ps.last_pct) + "%)";
    rec.score = d.ex;
    rec.score_rate = song.max_ex > 0 ? (100.0 * d.ex / song.max_ex) : 0.0;
    rec.dj_level = compute_dj_level(rec.score_rate);
    rec.miss_count = (d.bd >= 0 && d.pr >= 0) ? (d.bd + d.pr) : -1;
    rec.pgreat = d.pg; rec.great = d.gr; rec.good = d.gd; rec.bad = d.bd; rec.poor = d.pr;
    rec.fast = d.fast; rec.slow = d.slow; rec.combo_break = d.cb;
    return rec;
}

std::optional<MatchedChart> IidxStreamTracker::read_play_song(
    const uint8_t *bgra, int stride, const std::string &side) const {
    const bool mirror = side == "1P";
    Rect hdr = to_rect(PLAY_HEADER, side, false, mirror);
    auto hbuf = crop_bgra(bgra, stride, hdr, 2);
    auto text = ocr_join_lines(ocr_recognize_bgra(hbuf.data(), hdr.w * 2, hdr.h * 2, hdr.w * 8, true));
    if (text.empty()) return std::nullopt;
    Rect diff = to_rect(PLAY_DIFFICULTY, side, false, mirror);
    auto dbuf = crop_bgra(bgra, stride, diff, 2);
    const auto type = ocr_join_lines(ocr_recognize_bgra(dbuf.data(), diff.w * 2, diff.h * 2, diff.w * 8, false));
    return catalog_.match_play_header(text, type);
}

FrameOutcome IidxStreamTracker::process_frame(
    const uint8_t *bgra,
    int width,
    int height,
    int stride_bytes,
    const std::string &preferred_side, bool play_allowed) {
    if (!bgra || width != REF_W || height != REF_H) {
        return {"IDLE", "Frame must be 1920x1080 BGRA", std::nullopt};
    }

    auto now = std::chrono::steady_clock::now();

    // 1. Sub-millisecond DP triangle badge RESULT check (<0.2ms, 0 OCR, works even on faded frames & ignores SP)
    int badge_x=-1,badge_y=-1;
    double dp_score = match_dp_result_badge(bgra, stride_bytes, &badge_x, &badge_y);
    if (dp_score >= 0.80) {
        if (play_session_) play_session_->tail_closed = true;
        std::vector<std::string> sides;
        if (preferred_side == "1P") sides = {"1P"};
        else if (preferred_side == "2P") sides = {"2P"};
        else sides = {"2P", "1P"};

        std::string dbg_digits;
        std::optional<ResultEvidence> digit_failure;
        for (const auto &side : sides) {
            const bool recent_battle = play_session_ && !play_session_->select_boundary_seen &&
                play_session_->is_battle == 1 &&
                (play_session_->side.empty() || play_session_->side == side) &&
                now - play_session_->last_seen < std::chrono::seconds(25);
            ResultEvidence evidence;
            evidence.side = side;
            evidence.badge_percent = (int)(dp_score * 100);
            evidence.session = recent_battle ? session_id_ : 0;
            if (recent_battle && play_session_->matched_song) {
                evidence.title = play_session_->matched_song->title;
                evidence.difficulty = play_session_->matched_song->difficulty;
                evidence.song_key = play_session_->matched_song->song_key;
            }
            auto read_field = [&](Box box, SegMode mode, unsigned bit) {
                bool rejected = false;
                const auto rect = to_rect(box, side, true);
                int value = decode_7segment(bgra, stride_bytes, rect, mode, &rejected);
                // For any entirely unreadable judge row, an isolated bright
                // pixel can force the 180 threshold during fade-in. Retry only
                // the unreadable row at two relative thresholds, require
                // agreement and no rejected numeral, and never replace a value
                // the normal reader returned. Primary PG/GR are independently
                // verified by the EX checksum below.
                if (mode == SegMode::Judge && value < 0) {
                    bool low_rejected=false, high_rejected=false;
                    const int low=decode_7segment(bgra,stride_bytes,rect,mode,&low_rejected,0.55);
                    const int high=decode_7segment(bgra,stride_bytes,rect,mode,&high_rejected,0.60);
                    if (low >= 0 && low == high && !low_rejected && !high_rejected) {
                        value=low;
                        rejected=false;
                    }
                }
                if (rejected) evidence.rejected_rows |= 1u << bit;
                return value;
            };
            auto read_secondary = [&] {
                evidence.raw.gd = read_field(RESULT_GOOD, SegMode::Judge, 3);
                evidence.raw.bd = read_field(RESULT_BAD, SegMode::Judge, 4);
                evidence.raw.pr = read_field(RESULT_POOR, SegMode::Judge, 5);
            };
            auto advisory = [&](FrameOutcome out, std::string reason, bool eligible) {
                if (eligible) {
                    evidence.reason = std::move(reason);
                    out.debug_result = evidence;
                }
                return out;
            };
            auto g = analyze_result_gauge(bgra, stride_bytes, side);
            int ex = evidence.raw.ex = read_field(RESULT_SCORE, SegMode::Cyan, 0);
            int pg = evidence.raw.pg = read_field(RESULT_PGREAT, SegMode::Judge, 1);
            int gr = evidence.raw.gr = read_field(RESULT_GREAT, SegMode::Judge, 2);
            // If 7-segment dropped a digit (e.g. dimmed fade-out or upscaled JPEG), fall back to Apple Vision OCR
            if (!(ex >= 100 && pg >= 0 && gr >= 0 && ex == pg * 2 + gr)) {
                int ex_o = ocr_digit_box(bgra, stride_bytes, to_rect(RESULT_SCORE, side, true));
                int pg_o = ocr_digit_box(bgra, stride_bytes, to_rect(RESULT_PGREAT, side, true));
                int gr_o = ocr_digit_box(bgra, stride_bytes, to_rect(RESULT_GREAT, side, true));
                if (ex_o >= 100 && pg_o >= 0 && gr_o >= 0 && ex_o == pg_o * 2 + gr_o) {
                    ex = ex_o; pg = pg_o; gr = gr_o;
                } else if (ex >= 100 && pg_o >= 0 && gr_o >= 0 && ex == pg_o * 2 + gr_o) {
                    pg = pg_o; gr = gr_o;
                } else if (ex_o >= 100 && pg >= 0 && gr >= 0 && ex_o == pg * 2 + gr) {
                    ex = ex_o;
                }
            }
            dbg_digits += " " + side + "=" + std::to_string(ex) + "/" + std::to_string(pg) + "/" + std::to_string(gr);
            if (ex >= 100 && pg >= 0 && gr >= 0 && ex == pg * 2 + gr) {
                std::string fp = side + ":" + std::to_string(ex) + ":" + std::to_string(pg) + ":" + std::to_string(gr);
                if (fp == last_result_fp_) {
                    if (result_retries_>0) {
                        if(now<next_result_chart_retry_)
                            return {"RESULT","Waiting for next chart retry",std::nullopt,false,true};
                    } else {
                        return {"RESULT", "Duplicate result frame", std::nullopt};
                    }
                }
                last_result_fp_ = fp;

                read_secondary();
                int gd = evidence.raw.gd, bd = evidence.raw.bd, pr = evidence.raw.pr;
                int miss = (bd >= 0 && pr >= 0) ? (bd + pr) : -1;

                const int fast = evidence.raw.fast = decode_result_white_number(bgra, stride_bytes, to_rect(RESULT_FAST, side, true));
                const int slow = evidence.raw.slow = decode_result_white_number(bgra, stride_bytes, to_rect(RESULT_SLOW, side, true));
                int cb = evidence.raw.cb = decode_result_white_number(bgra, stride_bytes, to_rect(RESULT_COMBOBREAK, side, true));
                if (cb >= 0 && miss >= 0 && cb > miss) cb = -1;

                // Prefer the full current frame. A valid earlier line can bridge
                // fade-out, but never transfer cached options to another chart.
                const int si = side == "1P" ? 1 : 0;
                auto opt = read_options(bgra + OptionBand::y*stride_bytes + OptionBand::x(si)*4,
                                        stride_bytes, OptionBand::h);
                if (!opt.complete && !opt.conflict) {
                    auto r = to_rect(RESULT_OPTION,side,true);
                    auto narrow = read_options(bgra + r.y*stride_bytes + r.x*4,stride_bytes,r.h);
                    if (narrow.complete || !opt.battle) opt=narrow;
                }
                bool used_early = false;
                const bool matched_play_side = play_session_ && play_session_->is_battle == 1 &&
                    play_session_->side == side && now - play_session_->last_seen < std::chrono::seconds(25);
                if (!opt.conflict && !opt.complete && matched_play_side) {
                    const auto &early = play_session_->early[si];
                    if (early.battle && !early.mode.empty() && (opt.mode.empty() || opt.mode==early.mode)) {
                        bool ascr = opt.ascr;
                        opt=early;
                        opt.ascr |= ascr;
                        used_early=true;
                    }
                }
                if (!opt.battle || opt.conflict || opt.mode.empty()) {
                    if (!matched_play_side) {
                        // Ordinary DP may show the same MIR/RAN. Bound repeated
                        // option OCR while the same unconfirmed result sits still.
                        bool retry=++option_retries_ < 3;
                        if (retry) last_result_fp_.clear();
                        return advisory({"RESULT","No confirmed BATTLE options",std::nullopt,false,retry},
                                        "battle_options_unconfirmed", recent_battle);
                    }
                    opt={};
                    opt.mode="DB?";
                    used_early=true; // require the same PLAY chart below
                }
                option_retries_=0;
                const auto &battle_type=opt.mode;
                evidence.mode = battle_type;
                const auto &mirror_type=opt.mirror;
                bool has_ascr=opt.ascr;

                bool is_failed = detect_cleartype_failed(bgra, stride_bytes, side);
                bool cleartype_pending = false;
                if (!is_failed) {
                    // Verify CLEAR TYPE box via fast Apple Vision OCR (~5ms) so dimmed/fade-in
                    // FAILED text on HARD gauge is never mistaken for H-CLEAR!
                    Rect ct_r = to_rect(RESULT_CLEARTYPE, side, true);
                    auto ct_buf = crop_bgra(bgra, stride_bytes, ct_r, 2);
                    std::string ct_txt = ocr_join_lines(ocr_recognize_bgra(ct_buf.data(), ct_r.w * 2, ct_r.h * 2, ct_r.w * 8, false));
                    for (char &c : ct_txt) c = (char)std::toupper((unsigned char)c);
                    if (ct_txt.find("FAIL") != std::string::npos || ct_txt.find("FA1L") != std::string::npos) {
                        is_failed = true;
                    } else if (ct_txt.find("CLEAR") == std::string::npos && ct_txt.find("COMBO") == std::string::npos) {
                        // CLEAR TYPE text hasn't finished fading in yet: still extract song & exact digits
                        // into pending_result_snapshot_ so if user skips out early, ONLY clear_lamp uses fallback!
                        cleartype_pending = true;
                    }
                }
                GaugePanelType play_hint = GaugePanelType::Unknown;
                int recent_pct = -1;
                if (play_session_ && std::chrono::duration_cast<std::chrono::seconds>(now - play_session_->last_seen).count() < 45) {
                    if (play_session_->ever_exh) play_hint = GaugePanelType::ExHard;
                    else if (play_session_->ever_hard) play_hint = GaugePanelType::Hard;
                    else play_hint = gauge_panel_from_string(play_session_->gauge_type);
                    recent_pct = play_session_->last_pct;
                }
                GaugePanelType result_panel = GaugePanelType::Unknown;
                if (g.has_gauge) {
                    if (g.is_hard) result_panel = GaugePanelType::Hard;
                    else if (g.is_assist) result_panel = GaugePanelType::Assist60;
                    else result_panel = GaugePanelType::EasyOrNormal80;
                }
                // Delegate exclusively to canonical single-source-of-truth lamp_rules.hpp!
                const bool assist_required = requires_assist_endpoint(is_failed,result_panel,play_hint);
                const bool assist_endpoint_missing = assist_required && g.gauge_pct < 0;
                const bool valid_play_end = recent_battle && play_session_->ever_reached_end && recent_pct >= 0;
                const bool assist_timed_out = pending_assist_since_ != Clock::time_point::min() &&
                    now - pending_assist_since_ >= std::chrono::seconds(3);
                const bool assist_pending = wait_for_assist_endpoint(assist_required,g.gauge_pct,assist_timed_out,valid_play_end);
                std::string true_lamp = resolve_true_lamp(is_failed, result_panel, g.gauge_pct, play_hint, recent_pct);
                if (assist_pending) true_lamp.clear();
                std::string disp_lamp = (true_lamp == "FAILED") ? "FAILED" : (has_ascr ? "A-CLEAR" : true_lamp);
                // Apple Vision OCR on bottom song banner (ja-JP + en-US in a single ~20ms Neural Engine call!)
                Rect diff_r = to_rect(side == "1P" ? RESULT_DIFF_1P : RESULT_DIFF_2P, "2P", false);
                std::string diff_col = classify_diff_color(bgra, stride_bytes, diff_r, true);
                Rect ban_r = to_rect(side == "1P" ? RESULT_BANNER_1P : RESULT_BANNER_2P, "2P", false);
                auto rows = read_result_chart_rows(catalog_,bgra,stride_bytes,badge_x,badge_y,diff_col,ex);
                auto matched = rows.matched;
                std::string ban_text=rows.title;
                bool used_verified_snapshot=false;
                // Keep the first verified chart when the next same-play
                // RESULT frame fades further or its header disappears.
                if (!matched && recent_battle && pending_chart_verified_ &&
                    pending_chart_session_==session_id_ && pending_result_snapshot_) {
                    const auto &p=*pending_result_snapshot_;
                    if (p.battle_type==battle_type && p.score==ex &&
                        p.pgreat==pg && p.great==gr && p.good==gd && p.bad==bd && p.poor==pr &&
                        (rows.battle_notes<=0 || rows.battle_notes==p.notes) &&
                        (rows.resolved_difficulty.empty() || rows.resolved_difficulty==p.difficulty)) {
                        matched=MatchedChart{p.song_key,p.title,p.artist,p.difficulty,p.level,
                            p.notes,p.notes*2,.99f};
                        used_verified_snapshot=true;
                        rows.difficulty_provenance="same-result-snapshot ("+pending_chart_provenance_+")";
                    }
                }
                // Keep the known legacy path for poorly illuminated/faded rows;
                // do not perform its OCR when separate rows already matched.
                if (!matched) {
                    auto ban_buf = crop_bgra(bgra, stride_bytes, ban_r, 2);
                    ban_text=ocr_join_lines(ocr_recognize_bgra(ban_buf.data(),ban_r.w*2,ban_r.h*2,ban_r.w*8,true));
                    matched=catalog_.match_banner(ban_text,diff_col,ex);
                }
                // Only reuse the locked identity from this BATTLE play
                // session. Reject any conflicting directly read chart metadata.
                if (!matched && recent_battle && play_session_->matched_song) {
                    const auto &locked=*play_session_->matched_song;
                    if (ex<=locked.max_ex &&
                        (rows.resolved_difficulty.empty() || rows.resolved_difficulty==locked.difficulty) &&
                        (rows.battle_notes<=0 || rows.battle_notes==locked.battle_notes)) {
                        matched=locked;
                        rows.difficulty_provenance="same-play-lock";
                    }
                }
                // A faded RESULT can be superficially matched to a different
                // song with the same author. Never submit a conflicting chart
                // against the locked current PLAY. Keep the last safe snapshot
                // and allow the next real frame to resolve the discrepancy.
                if (matched && recent_battle && play_session_->matched_song &&
                    (play_session_->matched_song->song_key!=matched->song_key ||
                     play_session_->matched_song->difficulty!=matched->difficulty)) {
                    const auto &locked=*play_session_->matched_song;
                    if (!rows.matched && rows.battle_notes==locked.battle_notes &&
                        (rows.resolved_difficulty.empty() || rows.resolved_difficulty==locked.difficulty)) {
                        matched=locked;
                        rows.difficulty_provenance="same-play-lock";
                    } else {
                        ++result_retries_;
                        if(result_retries_<4) last_result_fp_.clear();
                        else next_result_chart_retry_=now+std::chrono::seconds(1);
                        return advisory({"RESULT","Waiting for PLAY/RESULT chart agreement",std::nullopt,false,true},
                                        "play_result_chart_conflict",true);
                    }
                }
                if (!matched) {
                    ++result_retries_;
                    if (result_retries_ < 4) last_result_fp_.clear();
                    else next_result_chart_retry_=now+std::chrono::seconds(1);
                    return advisory({"RESULT", "Song unmatched: " + ban_text, std::nullopt, false, true},
                                    "song_unmatched", recent_battle || opt.battle);
                }
                if (used_early && (!play_session_->matched_song ||
                    play_session_->matched_song->song_key != matched->song_key ||
                    play_session_->matched_song->difficulty != matched->difficulty)) {
                    last_result_fp_.clear();
                    return advisory({"RESULT","Early options do not match chart",std::nullopt,false,true},
                                    "early_options_chart_mismatch", true);
                }
                result_retries_ = 0;
                evidence.title = matched->title;
                evidence.difficulty = matched->difficulty;
                evidence.song_key = matched->song_key;
                evidence.difficulty_provenance=rows.difficulty_provenance;
                evidence.independently_read_notes=rows.battle_notes;

                std::string push_key = matched->song_key + ":" + matched->difficulty + ":" + battle_type + ":" + std::to_string(ex) + ":" + true_lamp;
                if (assist_pending && pending_assist_since_ == Clock::time_point::min())
                    pending_assist_since_ = now;
                if (!cleartype_pending && !assist_pending && pushed_keys_.count(push_key)) {
                    pending_assist_since_ = Clock::time_point::min();pending_assist_wait_=false;
                    pending_result_snapshot_.reset();
                    play_session_.reset();
                    return advisory({"RESULT", "Already pushed: " + matched->title, std::nullopt},
                                    "digit_component_rejected", evidence.rejected_rows != 0);
                }


                ScoreRecord rec;
                rec.song_key = matched->song_key;
                rec.title = matched->title;
                rec.artist = matched->artist;
                rec.difficulty = matched->difficulty;
                rec.level = matched->level;
                rec.notes = matched->battle_notes;
                rec.battle_type = battle_type;
                rec.mirror_type = mirror_type;
                rec.has_ascr = has_ascr;
                rec.ascr_known = has_ascr || (!used_early && opt.complete && !cleartype_pending);
                rec.clear_lamp = !assist_pending && (rec.ascr_known || is_failed) ? disp_lamp : "";
                rec.true_lamp = true_lamp;
                std::string g_desc = g.has_gauge
                    ? (std::string(g.is_hard ? "HARD" : (g.is_assist ? "ASSIST" : "EASY")) +
                       (g.gauge_pct >= 0 ? " " + std::to_string(g.gauge_pct) + "%" : (g.is_assist ? " endpoint unavailable" : "")))
                    : ("PLAY-fallback " + std::to_string(recent_pct) + "%");
#ifdef _WIN32
                rec.lamp_reason = "OBS C++ Tesseract (" + side + " " + g_desc + ")";
#else
                rec.lamp_reason = "OBS C++ Apple Vision (" + side + " " + g_desc + ")";
#endif
                if (rows.difficulty_provenance=="unique-chart-from-visual-notes")
                    rec.lamp_reason += "; difficulty inferred from independently read NOTES";
                else if (rows.difficulty_provenance=="same-play-lock")
                    rec.lamp_reason += "; chart from same PLAY lock";
                else if (used_verified_snapshot)
                    rec.lamp_reason += "; chart from "+rows.difficulty_provenance;
                rec.score = ex;
                rec.score_rate = matched->max_ex > 0 ? (100.0 * ex / matched->max_ex) : 0.0;
                rec.dj_level = compute_dj_level(rec.score_rate);
                rec.miss_count = miss;
                rec.pgreat = pg; rec.great = gr; rec.good = gd; rec.bad = bd; rec.poor = pr;
                rec.fast = fast; rec.slow = slow; rec.combo_break = cb;
                if (assist_endpoint_missing && !assist_pending)
                    rec.lamp_reason += "; Assist endpoint timeout; PLAY END " + std::to_string(recent_pct) + "%";
                if (cleartype_pending || assist_pending || rec.needs_review()) {
                    if (!pending_result_snapshot_ || pending_result_snapshot_->battle_type=="DB?" ||
                        rec.battle_type!="DB?") {
                        pending_result_snapshot_ = rec;
                        pending_lamp_read_ = !cleartype_pending && !assist_pending;
                        pending_assist_wait_ = assist_pending;
                        pending_assist_clear_confirmed_ = !cleartype_pending;
                        pending_chart_session_=recent_battle?session_id_:0;
                        if (!used_verified_snapshot) pending_chart_provenance_=rows.difficulty_provenance;
                        pending_chart_verified_=recent_battle &&
                            (used_verified_snapshot || rows.difficulty_provenance=="same-play-lock" ||
                            (rows.matched && rows.battle_notes==rec.notes &&
                             rows.resolved_difficulty==rec.difficulty));
                    }
                    last_result_fp_.clear();
                    return advisory({"RESULT", std::string(assist_pending && !cleartype_pending ? "Waiting for ASSIST endpoint (" : "Waiting for CLEAR TYPE / options (") + rec.title + " EX " + std::to_string(ex) + ")", std::nullopt, false, true},
                                    assist_pending && !cleartype_pending ? "assist_endpoint_pending" : "lamp_or_options_unconfirmed", true);
                }
                pushed_keys_.insert(push_key);
                pending_assist_since_=Clock::time_point::min();pending_assist_wait_=false;
                pending_result_snapshot_.reset();
                play_session_.reset();
                auto out = advisory({"RESULT", "Matched " + rec.title + " (" + rec.difficulty + ") EX " + std::to_string(ex) + " " + true_lamp, rec},
                                    "digit_component_rejected", evidence.rejected_rows != 0);
                evidence.reason = "recognition_accepted";
                evidence.raw.ex = ex; evidence.raw.pg = pg; evidence.raw.gr = gr;
                evidence.raw.gd = gd; evidence.raw.bd = bd; evidence.raw.pr = pr;
                out.accepted_result = evidence; // before network or any upload result
                return out;
            } else if (!digit_failure && (recent_battle || (ex >= 100 && (pg >= 0 || gr >= 0))) &&
                       (ex >= 100 || (pg >= 0 && gr >= 0))) {
                // Keep the first real RESULT with visible numeric material;
                // an early all-blank animation frame is not useful evidence.
                read_secondary();
                evidence.reason = "ex_checksum_unconfirmed";
                digit_failure = evidence;
            }
        }
        FrameOutcome out{"RESULT", "DP badge hit (" + std::to_string((int)(dp_score * 100)) + "%) awaiting digits" + dbg_digits, std::nullopt, false, true};
        out.debug_result = std::move(digit_failure);
        return out;
    }

    // 2. The top-corner difficulty plate is PLAY evidence. The life gauge
    // can be empty mid-song; its fill and OCR are metrics, never state gates.
    const bool has_play_plate = play_allowed &&
        ((preferred_side != "2P" && has_play_difficulty_plate(bgra, stride_bytes, "1P")) ||
         (preferred_side != "1P" && has_play_difficulty_plate(bgra, stride_bytes, "2P")));
    if (pending_assist_wait_ && pending_result_snapshot_ &&
        (!play_allowed || has_play_plate) && !is_black_transition(bgra,stride_bytes)) {
        auto fb = build_play_idle_fallback();
        pending_result_snapshot_.reset();
        pending_assist_since_=Clock::time_point::min();pending_assist_wait_=false;
        play_session_.reset();
        if (fb) return {"RESULT","Assist endpoint skipped; PLAY END fallback: "+fb->title,fb,false,false};
    }
    if (has_play_plate && !is_black_transition(bgra, stride_bytes)) {
        Rect pg_r = to_rect(PLAY_GAUGE, "2P", false);
        // Gauge cell colors: EASY/NORMAL = 20% red + 80% green/blue, ASSIST EASY = 40% red + 60% green
        // (NO purple cells), HARD = all red, EXHARD = all yellow. Unlit cells keep a dim tint of
        // their zone color, so a per-column red-vs-cool vote measures the red zone width
        // regardless of current gauge % and fill direction.
        int red = 0, yel = 0, grn = 0, cyn = 0, act = 0;
        std::vector<int> col_red(pg_r.w, 0), col_cool(pg_r.w, 0);
        for (int y = 0; y < pg_r.h; ++y) {
            const uint8_t *row = bgra + (size_t)(pg_r.y + y) * stride_bytes + pg_r.x * 4;
            bool inner = (y >= 4 && y < pg_r.h - 4);
            for (int x = 0; x < pg_r.w; ++x) {
                int H, S, V;
                rgb_to_hsv(row[x * 4 + 2], row[x * 4 + 1], row[x * 4], H, S, V);
                if (inner && S > 45 && V > 18) {
                    if (H <= 12 || H >= 165) ++col_red[x];
                    else if (H >= 36 && H <= 130) ++col_cool[x];
                }
                if (S < 65 || V < 65) continue;
                ++act;
                if (H <= 10 || H >= 170) ++red;
                else if (H >= 15 && H <= 34) ++yel;
                else if (H >= 38 && H <= 88) ++grn;
                else if (H >= 89 && H <= 130) ++cyn;
            }
        }
        int valid_cols = 0, red_cols = 0;
        for (int x = 0; x < pg_r.w; ++x) {
            if (col_red[x] + col_cool[x] < 4) continue;
            ++valid_cols;
            if (col_red[x] > col_cool[x]) ++red_cols;
        }
        double red_zone = valid_cols > 0 ? (double)red_cols / valid_cols : 0.0;
        int pct = decode_7segment(bgra, stride_bytes, to_rect(PLAY_GAUGEPERCENT, "2P", false), SegMode::Default);
        std::string gtype = "normal";
        if (act && (double)yel / act > 0.30) gtype = "exhard";
        else if (act && red_zone >= 0.80 && (double)grn / act < 0.10 && (double)cyn / act < 0.10) gtype = "hard";
        else if (red_zone >= 0.31 && red_zone <= 0.60) gtype = "assist";   // 40% red / 60% green
        else if (red_zone > 0.0 && red_zone < 0.31) gtype = (grn >= cyn) ? "easy" : "normal"; // 20% red / 80% green|blue

        const std::string setting = preferred_side == "1P" || preferred_side == "2P" ? preferred_side : "AUTO";
        if (!play_session_ || play_session_->tail_closed || play_session_->side_setting != setting ||
            now - play_session_->last_seen > std::chrono::seconds(25)) {
            ++session_id_;
            play_session_ = PlaySession{};
            play_session_->side_setting = setting;
            if (setting != "AUTO") play_session_->side = setting;
            pending_result_snapshot_.reset();
            pending_chart_session_=0;pending_chart_verified_=false;
            pending_assist_since_=Clock::time_point::min();pending_assist_wait_=false;
            result_retries_ = option_retries_ = 0;
        }
        auto &ps = *play_session_;
        ps.frames++;
        // Keep the last trustworthy type through dark/low fill. Read
        // the numeric gauge independently; a failed read is not 0%.
        if (act * 100 >= 14 * pg_r.w * pg_r.h) {
            ps.gauge_type = gtype;
            if (gtype == "exhard") ps.ever_exh = true;
            if (gtype == "hard") ps.ever_hard = true;
        }
        // Guard against 1-frame fade-out digit clipping (e.g. 98% -> 9% right as PLAY fades out)
        const bool pct_valid = pct >= 0 && pct <= 100;
        if (pct_valid && !(ps.ever_reached_end && ps.last_pct >= 50 && pct < 20 && pct > 0)) {
            ps.last_pct = pct;
        }
        ps.last_seen = now;
        idle_frames_after_play_ = 0;
        saw_black_after_play_ = false;
        saw_nonblack_after_play_ = false;
        last_result_fp_.clear();

        auto remember = [&](std::optional<MatchedChart> m) {
            if (!m) return;
            ps.matched_song = std::move(m);
        };

        if (setting == "AUTO") {
            // Require two consecutive, unique confirmations of the same
            // song/chart. Two valid headers (even if equal) are ambiguous;
            // blank/blurred reads never silently turn into "2P".
            constexpr int max_probes = 6;
            if (ps.side.empty() && ps.frames >= 2 && now >= ps.next_side_probe) {
                ++ps.side_probes;
                ps.next_side_probe = now + std::chrono::seconds(ps.side_probes<max_probes?1:10);
                auto left = read_play_song(bgra, stride_bytes, "1P");
                auto right = read_play_song(bgra, stride_bytes, "2P");
                if (static_cast<bool>(left) != static_cast<bool>(right)) {
                    const char *probe_side = left ? "1P" : "2P";
                    auto &m = left ? left : right;
                    if (ps.tentative_side == probe_side && ps.tentative_song == m->song_key &&
                        ps.tentative_difficulty == m->difficulty) {
                        ps.side = probe_side;
                        remember(std::move(m));
                    } else {
                        ps.tentative_side = probe_side;
                        ps.tentative_song = m->song_key;
                        ps.tentative_difficulty = m->difficulty;
                    }
                } else {
                    ps.tentative_side.clear();
                    ps.tentative_song.clear();
                    ps.tentative_difficulty.clear();
                }
            }
        } else if (ps.frames >= 2 && !ps.matched_song && now>=ps.next_side_probe) {
            // Manual 1P/2P: don't permanently discard the title after one
            // unreadable frame. Fast retries while header text scrolls, then
            // back off to one probe per 10 seconds until a credible lock.
            // A successful lock stops all further PLAY title OCR this song.
            ++ps.side_probes;
            ps.next_side_probe=now+std::chrono::seconds(ps.side_probes<6?2:10);
            remember(read_play_song(bgra, stride_bytes, ps.side));
        }
        const auto &pside = ps.side;
        if (!pside.empty()) {
            if (detect_graph_info_bar(bgra, stride_bytes, pside)) ++ps.graph_votes;
            else ++ps.no_graph_votes;
            if (ps.graph_votes + ps.no_graph_votes >= 2)
                ps.is_battle = ps.no_graph_votes > ps.graph_votes ? 1 : 0;
        }

        bool near_end = is_song_progress_near_end(bgra, stride_bytes);
        if (near_end) ps.ever_reached_end = true;

        // Real-time 11x11 judge detail decoding:
        // Starts immediately once S->E cursor reaches E zone (and runs at 0.25s high speed)
        // so the end-of-song fallback score is captured accurately without wasting mid-song work.
        if (ps.ever_reached_end && !pside.empty()) {
            PlayDetails det;
            det.pg = decode_play_detail(bgra, stride_bytes, play_detail_rect(PLAY_PGREAT, pside));
            det.gr = decode_play_detail(bgra, stride_bytes, play_detail_rect(PLAY_GREAT, pside));
            det.gd = decode_play_detail(bgra, stride_bytes, play_detail_rect(PLAY_GOOD, pside));
            det.bd = decode_play_detail(bgra, stride_bytes, play_detail_rect(PLAY_BAD, pside));
            det.pr = decode_play_detail(bgra, stride_bytes, play_detail_rect(PLAY_POOR, pside));
            det.cb = decode_play_detail(bgra, stride_bytes, play_detail_rect(PLAY_COMBOBREAK, pside));
            det.fast = decode_play_detail(bgra, stride_bytes, play_detail_rect(PLAY_FAST, pside));
            det.slow = decode_play_detail(bgra, stride_bytes, play_detail_rect(PLAY_SLOW, pside));
            if (det.pg >= 0 && det.gr >= 0) {
                det.ex = det.pg * 2 + det.gr;
                if (det.ex >= ps.best_details.ex) ps.best_details = det;
            }
        }

        std::string tag = ps.is_battle == 1 ? "DB" : (ps.is_battle == 0 ? "DP" : "?");
        std::string sum = "PLAY(" + tag + ") " + ps.gauge_type + " " +
                          (pct_valid ? std::to_string(pct) + "%" : "?%");
        if (setting == "AUTO") sum += pside.empty() ? " [AUTO: unresolved]" : " [AUTO: " + pside + "]";
        if (ps.ever_reached_end) sum += " [END]";
        if (ps.matched_song) sum += " | " + ps.matched_song->title;
        if (ps.best_details.ex >= 0) sum += " | EX " + std::to_string(ps.best_details.ex);
        return {"PLAY", sum, std::nullopt, ps.ever_reached_end, false};
    }

    // 3. IDLE + post-PLAY fast-skip fallback (5s when S->E reached end, 10s otherwise)
    last_result_fp_.clear();
    option_retries_=0;
    if (play_session_ && std::chrono::duration_cast<std::chrono::seconds>(now - play_session_->last_seen).count() < 25) {
        if (idle_frames_after_play_ == 0) idle_start_ts_ = now;
        ++idle_frames_after_play_;
        bool is_black = is_black_transition(bgra, stride_bytes);
        if (is_black) {
            if (!saw_nonblack_after_play_) saw_black_after_play_ = true;
        } else {
            saw_nonblack_after_play_ = true;
        }
        double idle_sec = std::chrono::duration<double>(now - idle_start_ts_).count();
        double fb_wait = play_session_->ever_reached_end ? 5.0 : 10.0;
        if (!is_black && idle_sec >= fb_wait) {
            auto fb = build_play_idle_fallback();
            pending_result_snapshot_.reset();
            pending_assist_since_=Clock::time_point::min();pending_assist_wait_=false;
            play_session_.reset();
            idle_frames_after_play_ = 0;
            saw_black_after_play_ = false;
            saw_nonblack_after_play_ = false;
            if (fb) return {"RESULT", "PLAY->IDLE fallback: " + fb->title, fb, false, false};
            return {"IDLE", "IDLE", std::nullopt, false, false};
        }
        return {"IDLE", "WAIT_RESULT", std::nullopt, false, true};
    }
    return {"IDLE", "IDLE", std::nullopt, false, false};
}

} // namespace iidx

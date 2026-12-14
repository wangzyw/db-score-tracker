#include "iidx_vision.hpp"
#include "dp_badge_tpl.hpp"
#include "ocr_engine.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <iomanip>
#include <map>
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
constexpr Box PLAY_DIFFICULTY   = {1668, 890, 197, 52};
constexpr Box PLAY_PGREAT       = {1626, 213, 62, 16};
constexpr Box PLAY_GREAT        = {1626, 197, 62, 16};
constexpr Box PLAY_GOOD         = {1626, 181, 62, 16};
constexpr Box PLAY_BAD          = {1626, 165, 62, 16};
constexpr Box PLAY_POOR         = {1626, 150, 62, 16};
constexpr Box PLAY_COMBOBREAK   = {1626, 134, 62, 16};
constexpr Box PLAY_FAST         = {1692, 180, 75, 18};
constexpr Box PLAY_SLOW         = {1692, 132, 75, 18};

constexpr Box RESULT_GAUGE      = {1368, 751, 504, 259};
constexpr Box RESULT_OPTION     = {1492, 726, 377, 21};
constexpr Box RESULT_CLEARTYPE  = {1704, 637, 164, 30};
constexpr Box RESULT_CENTER_FAIL = {550, 440, 820, 200};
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

int decode_7segment(const uint8_t *bgra, int stride, Rect r, SegMode mode) {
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
                if (mn - (int)std::llround((mx - mn) * 1.5) > 135) mask[y * w + x] = 1;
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
        int thr_w = (peak_w >= 200) ? 180 : std::max(45, (int)(peak_w * 0.55));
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
        {"1111110", 0}, {"1110110", 0}, {"0110000", 1}, {"1101101", 2}, {"1111001", 3},
        {"0110011", 4}, {"1011011", 5}, {"1011111", 6}, {"1110000", 7},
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
        key.push_back(mean_r(3, 6, 19, 23) > 70 ? '1' : '0');
        key.push_back(mean_r(10, 12, 19, 23) > 70 ? '1' : '0');
        key.push_back(mean_r(12, 15, 6, 17) > 70 ? '1' : '0');
        key.push_back(mean_r(10, 12, 0, 4) > 70 ? '1' : '0');
        key.push_back(mean_r(4, 6, 0, 4) > 70 ? '1' : '0');
        key.push_back(mean_r(6, 10, 6, 17) > 70 ? '1' : '0');
        auto it = seg_map.find(key);
        if (it != seg_map.end()) digits.push_back((char)('0' + it->second));
    }
    return digits.empty() || digits.size() > 4 ? -1 : std::stoi(digits);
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
    bool in_red_zone = false;
    int gauge_pct = 0;
};

ResultGaugeInfo analyze_result_gauge(const uint8_t *bgra, int stride, const std::string &side) {
    Rect r = to_rect(RESULT_GAUGE, side, true);
    int w = r.w, h = r.h;
    int bot_red = 0, bot_grn = 0, bot_tot = 0;
    for (int y = h / 2; y < h - 4; y += 2) {
        const uint8_t *row = bgra + (size_t)(r.y + y) * stride + r.x * 4;
        for (int x = (int)(w * 0.15); x < (int)(w * 0.85); x += 2) {
            int b = row[x * 4], g = row[x * 4 + 1], rv = row[x * 4 + 2];
            ++bot_tot;
            if (rv > 55 && rv - g >= 18 && rv - b >= 18) ++bot_red;
            else if (g > 35 && g - rv >= 8) ++bot_grn;
        }
    }
    bool is_hard = (double)bot_red / std::max(1, bot_tot) > 0.35;
    bool has_g = is_hard || ((double)bot_grn / std::max(1, bot_tot) > 0.25);
    if (!has_g) return {};
    if (is_hard) return {true, true, false, 100};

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
        if (med_row(y, 2) - med_row(y, 1) >= 18) { y_red_top = y; break; }
    }
    int border_y = (int)(h * 0.24);
    for (int y = y_red_top + 8; y < (int)(h * 0.70); ++y) {
        if (med_row(y, 1) > med_row(y, 2) + 5) { border_y = y; break; }
    }
    double border_ratio = (double)(border_y - y_red_top) / std::max(1, h - 6 - y_red_top);
    int border_pct = (border_ratio >= 0.32) ? 60 : 80;

    int mid_red_bg = med_row(std::min(border_y - 4, y_red_top + 8), 2);
    int mid_grn_bg = med_row(std::min(h - 10, border_y + 14), 1);
    int line_band = std::max(2, (int)(h * 0.012));
    std::vector<int> pts;
    for (int x = w - 4; x >= (int)(w * 0.85); --x) {
        int best_y = -1;
        double best_v = 55.0;
        for (int y = y_red_top + 2; y < h - 6; ++y) {
            bool near_b = std::abs(y - border_y) <= line_band;
            const uint8_t *px = bgra + (size_t)(r.y + y) * stride + (r.x + x) * 4;
            int b = px[0], g = px[1], rv = px[2];
            double gv = g - std::max(rv, b) + (g - mid_grn_bg);
            double rvv = rv - std::max(g, b) + (rv - mid_red_bg);
            if (!near_b && g >= 95 && g - mid_grn_bg >= 28 && g >= rv && gv >= best_v) {
                best_y = y; best_v = gv;
            }
            if (rv >= 135 && rv - mid_red_bg >= 30 && (!near_b || rv - std::max(g, b) >= 45) && rvv >= best_v) {
                best_y = y; best_v = rvv;
            }
        }
        if (best_y >= 0) pts.push_back(best_y);
        if (pts.size() >= 6) break;
    }

    int pct = 65;
    if (!pts.empty()) {
        std::sort(pts.begin(), pts.end());
        int end_y = pts[pts.size() / 2];
        if (end_y <= border_y) {
            pct = (int)std::llround(border_pct + (100.0 - border_pct) * (border_y - end_y) / std::max(1, border_y - y_red_top));
        } else {
            pct = std::min(border_pct - 1, (int)std::llround(border_pct * (double)(h - 6 - end_y) / std::max(1, h - 6 - border_y)));
        }
        pct = std::max(0, std::min(100, pct));
    }
    bool is_assist = (border_ratio >= 0.32);
    return {true, false, (!is_assist || pct >= 79), pct};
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
        << "\"mirror_type\":\"" << json_escape(mirror_type) << "\","
        << "\"has_ascr\":" << (has_ascr ? "true" : "false") << ","
        << "\"clear_lamp\":\"" << json_escape(clear_lamp) << "\","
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

double IidxStreamTracker::match_dp_result_badge(const uint8_t *bgra, int stride) {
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
    static double tpl_zm[kDpBadgeH * kDpBadgeW];
    static double tpl_norm = 0.0;
    static bool tpl_init = false;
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
                if (score > best) best = score;
            }
        }
    }
    return best;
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
    if (!play_session_ || play_session_->is_battle == 0 || !play_session_->matched_song) return std::nullopt;
    const auto &ps = *play_session_;
    const auto &d = ps.best_details;
    if (d.ex < 200) return std::nullopt;
    const auto &song = *ps.matched_song;

    std::string lamp = "FAILED";
    if (ps.last_pct > 0) {
        // PLAY -> 黑屏 (无前置非黑屏关门) = 正常打完；PLAY -> 非黑屏关门 -> 黑屏 = 中途死血
        if (ps.ever_exh) lamp = saw_black_after_play_ ? "EXH-CLEAR" : "FAILED";
        else if (ps.ever_hard) lamp = saw_black_after_play_ ? "H-CLEAR" : "FAILED";
        else if (ps.last_pct >= 80) lamp = "E-CLEAR";
        else if (ps.gauge_type == "assist" && ps.last_pct >= 60) lamp = "A-CLEAR";
    }
    std::string key = song.song_key + ":DBR:" + std::to_string(d.ex) + ":" + lamp;
    if (pushed_keys_.count(key)) return std::nullopt;
    pushed_keys_.insert(key);

    ScoreRecord rec;
    rec.song_key = song.song_key;
    rec.title = song.title;
    rec.artist = song.artist;
    rec.difficulty = song.difficulty;
    rec.level = song.level;
    rec.notes = song.battle_notes;
    rec.battle_type = "DBR";
    rec.mirror_type = "RAN/RAN";
    rec.has_ascr = true;
    rec.clear_lamp = (lamp == "FAILED") ? "FAILED" : "A-CLEAR";
    rec.true_lamp = lamp;
    rec.lamp_reason = "OBS C++ PLAY->IDLE fallback (" + ps.gauge_type + " " + std::to_string(ps.last_pct) + "%)";
    rec.score = d.ex;
    rec.score_rate = song.max_ex > 0 ? (100.0 * d.ex / song.max_ex) : 0.0;
    rec.dj_level = compute_dj_level(rec.score_rate);
    rec.miss_count = (d.bd >= 0 && d.pr >= 0) ? (d.bd + d.pr) : -1;
    rec.pgreat = d.pg; rec.great = d.gr; rec.good = d.gd; rec.bad = d.bd; rec.poor = d.pr;
    rec.fast = d.fast; rec.slow = d.slow; rec.combo_break = d.cb;
    return rec;
}

FrameOutcome IidxStreamTracker::process_frame(
    const uint8_t *bgra,
    int width,
    int height,
    int stride_bytes,
    const std::string &preferred_side) {
    if (!bgra || width != REF_W || height != REF_H) {
        return {"IDLE", "Frame must be 1920x1080 BGRA", std::nullopt};
    }

    auto now = std::chrono::steady_clock::now();

    // 1. Sub-millisecond DP triangle badge RESULT check (<0.2ms, 0 OCR, works even on faded frames & ignores SP)
    double dp_score = match_dp_result_badge(bgra, stride_bytes);
    if (dp_score >= 0.80) {
        std::vector<std::string> sides;
        if (preferred_side == "1P") sides = {"1P"};
        else if (preferred_side == "2P") sides = {"2P"};
        else sides = {"2P", "1P"};

        std::string dbg_digits;
        for (const auto &side : sides) {
            auto g = analyze_result_gauge(bgra, stride_bytes, side);
            int ex = decode_7segment(bgra, stride_bytes, to_rect(RESULT_SCORE, side, true), SegMode::Cyan);
            int pg = decode_7segment(bgra, stride_bytes, to_rect(RESULT_PGREAT, side, true), SegMode::Judge);
            int gr = decode_7segment(bgra, stride_bytes, to_rect(RESULT_GREAT, side, true), SegMode::Judge);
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
                    return {"RESULT", "Duplicate result frame", std::nullopt};
                }
                last_result_fp_ = fp;

                int gd = decode_7segment(bgra, stride_bytes, to_rect(RESULT_GOOD, side, true), SegMode::Judge);
                int bd = decode_7segment(bgra, stride_bytes, to_rect(RESULT_BAD, side, true), SegMode::Judge);
                int pr = decode_7segment(bgra, stride_bytes, to_rect(RESULT_POOR, side, true), SegMode::Judge);
                int miss = (bd >= 0 && pr >= 0) ? (bd + pr) : -1;

                int fast = decode_7segment(bgra, stride_bytes, to_rect(RESULT_FAST, side, true), SegMode::PureWhite);
                int slow = decode_7segment(bgra, stride_bytes, to_rect(RESULT_SLOW, side, true), SegMode::PureWhite);
                if (gr >= 0 && gd >= 0) {
                    int target_fs = gr + gd;
                    if (slow >= 0 && slow <= target_fs && (fast < 0 || fast + slow != target_fs)) fast = target_fs - slow;
                    else if (fast >= 0 && fast <= target_fs && (slow < 0 || fast + slow != target_fs)) slow = target_fs - fast;
                }
                int cb = decode_7segment(bgra, stride_bytes, to_rect(RESULT_COMBOBREAK, side, true), SegMode::PureWhite);
                if (cb >= 0 && miss >= 0 && cb > miss) cb = -1;

                // Apple Vision OCR on USE OPTION (fast en-US)
                Rect opt_r = to_rect(RESULT_OPTION, side, true);
                auto opt_buf = crop_bgra(bgra, stride_bytes, opt_r, 2);
                std::string opt_text = ocr_join_lines(ocr_recognize_bgra(opt_buf.data(), opt_r.w * 2, opt_r.h * 2, opt_r.w * 8, false));
                std::string opt_up;
                for (char c : opt_text) {
                    if (std::isspace((unsigned char)c)) continue;
                    char u = (char)std::toupper((unsigned char)c);
                    if (u == '0') u = 'O';
                    else if (u == '1') u = 'I';
                    opt_up.push_back(u);
                }

                // Strictly require BATTLE marker (Normal DP also shows OFF/MIR or RAN/RAN!)
                bool is_battle = (opt_up.find("BATT") != std::string::npos ||
                                  opt_up.find("ATTLE") != std::string::npos ||
                                  opt_up.find("TTLE") != std::string::npos);
                if (!is_battle) {
                    return {"RESULT", "Skipped non-BATTLE (" + opt_up + ")", std::nullopt};
                }
                std::string battle_type = (opt_up.find("MIR") != std::string::npos) ? "DBM"
                                        : ((opt_up.find("RAN") != std::string::npos) ? "DBR" : "DBM");
                std::string mirror_type = "RAN/RAN";
                if (battle_type == "DBM") {
                    if (opt_up.find("MIR/OFF") != std::string::npos || opt_up.find("MIROFF") != std::string::npos) mirror_type = "MIR/OFF";
                    else if (opt_up.find("MIR/MIR") != std::string::npos || opt_up.find("MIRMIR") != std::string::npos) mirror_type = "MIR/MIR";
                    else mirror_type = "OFF/MIR";
                }
                bool has_ascr = (opt_up.find("SCR") != std::string::npos || opt_up.find("ASC") != std::string::npos);

                bool is_failed = detect_cleartype_failed(bgra, stride_bytes, side);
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
                        // CLEAR TYPE text has not finished fading in yet — wait for next frame instead of guessing!
                        last_result_fp_.clear();
                        return {"RESULT", "Waiting for CLEAR TYPE text (" + ct_txt + ")", std::nullopt};
                    }
                }
                bool recent_exh = false, recent_hard = false;
                if (play_session_ && std::chrono::duration_cast<std::chrono::seconds>(now - play_session_->last_seen).count() < 45) {
                    recent_exh = play_session_->ever_exh;
                    recent_hard = play_session_->ever_hard;
                }
                std::string true_lamp = "A-CLEAR", disp_lamp = "A-CLEAR";
                if (is_failed) {
                    true_lamp = disp_lamp = "FAILED";
                } else if (recent_exh) {
                    true_lamp = "EXH-CLEAR";
                    disp_lamp = has_ascr ? "A-CLEAR" : "EXH-CLEAR";
                } else if (g.is_hard || recent_hard) {
                    true_lamp = "H-CLEAR";
                    disp_lamp = has_ascr ? "A-CLEAR" : "H-CLEAR";
                } else if (g.in_red_zone) {
                    true_lamp = "E-CLEAR";
                    disp_lamp = has_ascr ? "A-CLEAR" : "E-CLEAR";
                }
                play_session_.reset();
                idle_frames_after_play_ = 0;
                saw_black_after_play_ = false;
                saw_nonblack_after_play_ = false;

                // Apple Vision OCR on bottom song banner (ja-JP + en-US in a single ~20ms Neural Engine call!)
                Rect diff_r = to_rect(side == "1P" ? RESULT_DIFF_1P : RESULT_DIFF_2P, "2P", false);
                std::string diff_col = classify_diff_color(bgra, stride_bytes, diff_r, true);
                Rect ban_r = to_rect(side == "1P" ? RESULT_BANNER_1P : RESULT_BANNER_2P, "2P", false);
                auto ban_buf = crop_bgra(bgra, stride_bytes, ban_r, 2);
                std::string ban_text = ocr_join_lines(ocr_recognize_bgra(ban_buf.data(), ban_r.w * 2, ban_r.h * 2, ban_r.w * 8, true));

                auto matched = catalog_.match_banner(ban_text, diff_col, ex);
                if (!matched && last_play_song_ &&
                    std::chrono::duration_cast<std::chrono::seconds>(now - last_play_song_ts_).count() < 180) {
                    if (last_play_song_->max_ex == 0 || ex <= last_play_song_->max_ex) {
                        matched = last_play_song_;
                    }
                }
                if (!matched) {
                    ++result_retries_;
                    if (result_retries_ < 4) last_result_fp_.clear();
                    return {"RESULT", "Song unmatched: " + ban_text, std::nullopt};
                }
                result_retries_ = 0;

                std::string push_key = matched->song_key + ":" + battle_type + ":" + std::to_string(ex) + ":" + true_lamp;
                if (pushed_keys_.count(push_key)) {
                    return {"RESULT", "Already pushed: " + matched->title, std::nullopt};
                }
                pushed_keys_.insert(push_key);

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
                rec.clear_lamp = disp_lamp;
                rec.true_lamp = true_lamp;
                rec.lamp_reason = "OBS C++ Apple Vision (" + side + " Gauge " + std::to_string(g.gauge_pct) + "%)";
                rec.score = ex;
                rec.score_rate = matched->max_ex > 0 ? (100.0 * ex / matched->max_ex) : 0.0;
                rec.dj_level = compute_dj_level(rec.score_rate);
                rec.miss_count = miss;
                rec.pgreat = pg; rec.great = gr; rec.good = gd; rec.bad = bd; rec.poor = pr;
                rec.fast = fast; rec.slow = slow; rec.combo_break = cb;
                return {"RESULT", "Matched " + rec.title + " (" + rec.difficulty + ") EX " + std::to_string(ex) + " " + true_lamp, rec};
            }
        }
        return {"RESULT", "DP badge hit (" + std::to_string((int)(dp_score * 100)) + "%) awaiting digits" + dbg_digits, std::nullopt};
    }

    // 2. Fast pixel-exact PLAY check (<1ms, 0 OCR)
    Rect pg_r = to_rect(PLAY_GAUGE, "2P", false);
    int red = 0, yel = 0, grn = 0, cyn = 0, act = 0;
    for (int y = 0; y < pg_r.h; ++y) {
        const uint8_t *row = bgra + (size_t)(pg_r.y + y) * stride_bytes + pg_r.x * 4;
        for (int x = 0; x < pg_r.w; ++x) {
            int H, S, V;
            rgb_to_hsv(row[x * 4 + 2], row[x * 4 + 1], row[x * 4], H, S, V);
            if (S < 65 || V < 65) continue;
            ++act;
            if (H <= 10 || H >= 170) ++red;
            else if (H >= 15 && H <= 34) ++yel;
            else if (H >= 38 && H <= 85) ++grn;
            else if (H >= 86 && H <= 130) ++cyn;
        }
    }
    if ((double)act / std::max(1, pg_r.w * pg_r.h) >= 0.14) {
        int pct = decode_7segment(bgra, stride_bytes, to_rect(PLAY_GAUGEPERCENT, "2P", false), SegMode::Default);
        if (pct >= 0 && pct <= 100) {
            std::string gtype = "normal";
            if ((double)yel / act > 0.30) gtype = "exhard";
            else if ((double)red / act > 0.55 && (double)grn / act < 0.10 && (double)cyn / act < 0.10) gtype = "hard";
            else if ((double)grn / act > 0.25) gtype = ((double)red / std::max(1, red + grn) > 0.30) ? "assist" : "easy";

            std::string pside = (preferred_side == "1P") ? "1P" : "2P";
            if (!play_session_ || std::chrono::duration_cast<std::chrono::seconds>(now - play_session_->last_seen).count() > 25) {
                play_session_ = PlaySession{};
                play_session_->side = pside;
                last_play_song_.reset();
                result_retries_ = 0;
            }
            auto &ps = *play_session_;
            ps.frames++;
            ps.gauge_type = gtype;
            ps.last_pct = pct;
            if (gtype == "exhard") ps.ever_exh = true;
            if (gtype == "hard") ps.ever_hard = true;
            ps.last_seen = now;
            idle_frames_after_play_ = 0;
            saw_black_after_play_ = false;
            saw_nonblack_after_play_ = false;
            last_result_fp_.clear();

            // Per-frame GRAPH INFORMATION orange-bar vote (<0.2ms)
            if (detect_graph_info_bar(bgra, stride_bytes, pside)) ps.graph_votes++;
            else ps.no_graph_votes++;
            if (ps.graph_votes + ps.no_graph_votes >= 2) {
                ps.is_battle = (ps.no_graph_votes > ps.graph_votes) ? 1 : 0;
            }

            // Preload song title once after 2 stable PLAY frames via Apple Vision
            if (ps.frames >= 2 && !ps.meta_checked) {
                ps.meta_checked = true;
                bool mir = (pside == "1P");
                Rect hdr_r = to_rect(PLAY_HEADER, pside, false, mir);
                Rect dif_r = to_rect(PLAY_DIFFICULTY, pside, false, mir);
                std::string dcol = classify_diff_color(bgra, stride_bytes, dif_r, false);
                auto hbuf = crop_bgra(bgra, stride_bytes, hdr_r, 2);
                auto dbuf = crop_bgra(bgra, stride_bytes, dif_r, 2);
                std::string text = ocr_join_lines(ocr_recognize_bgra(hbuf.data(), hdr_r.w * 2, hdr_r.h * 2, hdr_r.w * 8, true))
                                 + "\n" + dcol + " "
                                 + ocr_join_lines(ocr_recognize_bgra(dbuf.data(), dif_r.w * 2, dif_r.h * 2, dif_r.w * 8, false));
                auto m = catalog_.match_banner(text, dcol);
                if (m) {
                    ps.matched_song = m;
                    last_play_song_ = m;
                    last_play_song_ts_ = now;
                }
            }

            // Real-time 11x11 judge detail decoding
            bool mir = (pside == "1P");
            PlayDetails det;
            det.pg = decode_play_detail(bgra, stride_bytes, to_rect(PLAY_PGREAT, pside, false, mir));
            det.gr = decode_play_detail(bgra, stride_bytes, to_rect(PLAY_GREAT, pside, false, mir));
            det.gd = decode_play_detail(bgra, stride_bytes, to_rect(PLAY_GOOD, pside, false, mir));
            det.bd = decode_play_detail(bgra, stride_bytes, to_rect(PLAY_BAD, pside, false, mir));
            det.pr = decode_play_detail(bgra, stride_bytes, to_rect(PLAY_POOR, pside, false, mir));
            det.cb = decode_play_detail(bgra, stride_bytes, to_rect(PLAY_COMBOBREAK, pside, false, mir));
            det.fast = decode_play_detail(bgra, stride_bytes, to_rect(PLAY_FAST, pside, false, mir));
            det.slow = decode_play_detail(bgra, stride_bytes, to_rect(PLAY_SLOW, pside, false, mir));
            if (det.pg >= 0 && det.gr >= 0) {
                det.ex = det.pg * 2 + det.gr;
                if (det.ex >= ps.best_details.ex) ps.best_details = det;
            }

            std::string tag = ps.is_battle == 1 ? "DB" : (ps.is_battle == 0 ? "DP" : "?");
            std::string sum = "PLAY(" + tag + ") " + gtype + " " + std::to_string(pct) + "%";
            if (ps.matched_song) sum += " | " + ps.matched_song->title;
            if (ps.best_details.ex >= 0) sum += " | EX " + std::to_string(ps.best_details.ex);
            return {"PLAY", sum, std::nullopt};
        }
    }

    // 3. IDLE + time-based (10s) PLAY->IDLE fast-skip fallback with black-transition check
    last_result_fp_.clear();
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
        if (!is_black && idle_sec >= 10.0) {
            auto fb = build_play_idle_fallback();
            play_session_.reset();
            idle_frames_after_play_ = 0;
            saw_black_after_play_ = false;
            saw_nonblack_after_play_ = false;
            if (fb) return {"RESULT", "PLAY->IDLE fallback: " + fb->title, fb};
        }
    }
    return {"IDLE", "IDLE", std::nullopt};
}

} // namespace iidx

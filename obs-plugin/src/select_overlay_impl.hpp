#pragma once
// Include in exactly one wheel translation unit per platform.
#include <cctype>
#include <utility>
#include "select_overlay.hpp"
#include "ocr_engine.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace iidx {

namespace {

constexpr int kW = 1920;
constexpr int kH = 1080;

inline void rgb_to_hsv_u8(int r, int g, int b, int &H, int &S, int &V) {
    int mx = std::max({r, g, b});
    int mn = std::min({r, g, b});
    int d = mx - mn;
    V = mx;
    S = (mx == 0) ? 0 : (255 * d) / mx;
    if (d == 0) {
        H = 0;
    } else if (mx == r) {
        H = (30 * (g - b)) / d;
        if (H < 0) H += 180;
    } else if (mx == g) {
        H = 60 + (30 * (b - r)) / d;
    } else {
        H = 120 + (30 * (r - g)) / d;
    }
}

int lamp_rank(const std::string &lamp) {
    if (lamp == "FC" || lamp == "FULLCOMBO") return 7;
    if (lamp == "EXH" || lamp == "EXH-CLEAR") return 6;
    if (lamp == "H-CLEAR") return 5;
    if (lamp == "CLEAR") return 4;
    if (lamp == "E-CLEAR") return 3;
    if (lamp == "A-CLEAR") return 2;
    if (lamp == "FAILED") return 1;
    return 0;
}

std::string canonicalize_wheel_title(const std::string &text) {
    std::string ascii;
    ascii.reserve(text.size());
    // OCR often emits the full-width parentheses of Season 2 and the full-
    // width question marks of the locked-folder tile. Canonicalize only the
    // width variants of ASCII (not arbitrary Japanese title letters).
    for (size_t i = 0; i < text.size();) {
        if (static_cast<unsigned char>(text[i]) == 0xef && i + 2 < text.size()) {
            const auto middle = static_cast<unsigned char>(text[i+1]);
            const auto tail = static_cast<unsigned char>(text[i+2]);
            if ((middle == 0xbc && tail >= 0x81 && tail <= 0xbf) ||
                (middle == 0xbd && tail >= 0x80 && tail <= 0x9e)) {
                ascii.push_back(char((middle == 0xbc ? 0x20 : 0x60) + tail - 0x80));
                i += 3;
                continue;
            }
        }
        ascii.push_back(text[i++]);
    }
    return ascii;
}

std::string strip_jacket_caption(std::string text) {
    // The panel behind an occluding jacket can put radar labels on the same
    // OCR line as the title. Trim only when both of these UI labels occur.
    std::string upper = text;
    std::transform(upper.begin(), upper.end(), upper.begin(),
                   [](unsigned char c) { return char(std::toupper(c)); });
    const auto notes = upper.find("NOTES");
    if (notes != std::string::npos && upper.find("CHORD", notes) != std::string::npos) {
        const auto separator = text.find_last_of("~", notes);
        if (separator != std::string::npos) return text.substr(0, separator);
        for (const char *mark : {"〜", "～"}) {
            const auto sep = text.rfind(mark, notes);
            if (sep != std::string::npos) return text.substr(0, sep);
        }
    }
    return text;
}

// A real difficulty chip has an enclosed badge socket. The right seam
// occurs before the title, also with the highlight's inset. Sample just
// that seam in two horizontal bands; never classify using title-row colors.
int plate_seam(const uint8_t *bgra, int stride, int slot, int *strongest = nullptr) {
    const int cy = 250 + 50*slot, cx = slot == 6 ? 1240 : 1270;
    auto band = [&](int y0) {
        int inside=0, outside=0, n=0;
        for (int y=y0; y<y0+6; ++y)
            for (int x=0; x<8; ++x) {
                const auto *a=bgra+size_t(cy+y)*stride+(cx+19+x)*4;
                const auto *b=bgra+size_t(cy+y)*stride+(cx+34+x)*4;
                inside+=(77*a[2]+150*a[1]+29*a[0])>>8;
                outside+=(77*b[2]+150*b[1]+29*b[0])>>8;
                ++n;
            }
        return (inside-outside)/n;
    };
    const int above=band(-20), below=band(15);
    if (strongest) *strongest=std::max(above,below);
    return std::min(above,below);
}

// A local amber decoration can occupy the socket without being a chart
// number (e.g. RANDOM). Confirm the narrow, isolated lower ink below the
// upper broad band, not a continuous bottom stroke (8/9/0) or a title word.
bool nonnumeric_plate_marker(const uint8_t *bgra, int stride, int slot) {
    const int cy=250+50*slot, cx=slot==6?1240:1270;
    auto amber = [&](int dx,int dy,int w,int h) {
        int count=0;
        for(int j=0;j<h;++j) {
            const auto *p=bgra+size_t(cy+dy+j)*stride+(cx+dx)*4;
            for(int i=0;i<w;++i,p+=4)
                count+=(p[2]>=140 && int(p[2])-p[1]>=35 && int(p[1])-p[0]>=8);
        }
        return count;
    };
    return amber(-10,-10,20,7)>=62 && amber(-3,9,7,4)>=7 &&
           amber(-4,7,9,1)<=8 && amber(-11,-2,6,11)<=12 &&
           amber(7,9,14,5)<=12;
}

} // namespace

std::string TierScoreStore::make_key(const std::string &song_key, const std::string &difficulty) {
    return song_key + "|" + difficulty;
}

void TierScoreStore::update_live_score(const std::string &song_key,
                                       const std::string &difficulty,
                                       const std::string &battle_type,
                                       const std::string &lamp) {
    if (song_key.empty() || difficulty.empty()) return;
    auto &entry = map_[make_key(song_key, difficulty)];
    if (battle_type == "DBM") {
        if (lamp_rank(lamp) > lamp_rank(entry.dbm_lamp)) entry.dbm_lamp = lamp;
    } else if (battle_type == "DBR") {
        if (lamp_rank(lamp) > lamp_rank(entry.dbr_lamp)) entry.dbr_lamp = lamp;
    }
}

const ChartOverlayMeta *TierScoreStore::find(const std::string &song_key, const std::string &difficulty) const {
    auto it = map_.find(make_key(song_key, difficulty));
    return (it == map_.end()) ? nullptr : &it->second;
}

// ---------------- SelectOverlayEngine ----------------

SelectOverlayEngine::SelectOverlayEngine(const SongCatalog &catalog, const TierScoreStore &store)
    : catalog_(catalog), store_(store) {}

void SelectOverlayEngine::discard_rows() {
    pending_ = {};
    acquire_tick_ = 0;
    locked_ = false;
    overlay_visible_ = false;
    last_rows_.clear();
}

void SelectOverlayEngine::reset() {
    discard_rows();
    has_anchor_ = false;
    change_samples_ = 0;
    prev_mode_.clear();
}

bool SelectOverlayEngine::is_music_select(const uint8_t *bgra, int stride) {
    if (!bgra) return false;
    // 1) Highlighted cyan selection bar around Row 6: x=1200..1780, y=516..525 & y=572..581
    int cyan_top = 0, cyan_bot = 0;
    for (int x = 1200; x <= 1780; x += 6) {
        for (int y = 516; y <= 525; y += 2) {
            const uint8_t *p = bgra + (size_t)y * stride + x * 4;
            int H, S, V;
            rgb_to_hsv_u8(p[2], p[1], p[0], H, S, V);
            if (H >= 82 && H <= 108 && S >= 100 && V >= 140) { ++cyan_top; break; }
        }
        for (int y = 572; y <= 581; y += 2) {
            const uint8_t *p = bgra + (size_t)y * stride + x * 4;
            int H, S, V;
            rgb_to_hsv_u8(p[2], p[1], p[0], H, S, V);
            if (H >= 82 && H <= 108 && S >= 100 && V >= 140) { ++cyan_bot; break; }
        }
    }
    if (cyan_top < 35 || cyan_bot < 35) return false;

    // 2) Orange "楽曲" breadcrumb pill at x=1585..1695, y=78..98
    int orange_tab = 0;
    for (int y = 80; y <= 96; y += 3) {
        const uint8_t *row = bgra + (size_t)y * stride;
        for (int x = 1590; x <= 1690; x += 4) {
            int H, S, V;
            rgb_to_hsv_u8(row[x * 4 + 2], row[x * 4 + 1], row[x * 4], H, S, V);
            if (H >= 8 && H <= 28 && S >= 100 && V >= 120) ++orange_tab;
        }
    }
    return orange_tab >= 40;
}

SelectOverlayEngine::Wheel SelectOverlayEngine::capture_wheel_strokes(
    const uint8_t *bgra, int stride) {
    Wheel signature{};
    // A title's high-contrast horizontal strokes survive small brightness/color
    // shifts. Broad glow and moving scenery without letter edges do not.
    auto luma = [](const uint8_t *p) { return (77*p[2] + 150*p[1] + 29*p[0]) >> 8; };
    auto textish = [](const uint8_t *p) {
        const int hi = std::max({int(p[0]), int(p[1]), int(p[2])});
        const int lo = std::min({int(p[0]), int(p[1]), int(p[2])});
        return lo >= 85 && hi - lo <= 115;
    };
    for (int slot = 0; slot < kRows; ++slot) {
        int cell = 0;
        const int cy = 250 + slot * 50;
        for (int y = cy - 14; y <= cy + 14; y += 2) {
            const auto *row = bgra + size_t(y) * stride;
            for (int x = slot == 6 ? 1286 : 1306; x <= 1646; x += 4, ++cell) {
                const auto *a = row + (x - 2)*4, *b = row + (x + 2)*4;
                const int la = luma(a), lb = luma(b);
                if (std::abs(la - lb) >= 34 && textish(la > lb ? a : b))
                    signature[slot].set(cell);
            }
        }
    }
    return signature;
}

int SelectOverlayEngine::changed_rows(const Wheel &before, const Wheel &after) {
    int n = 0;
    for (int i = 0; i < kRows; ++i) {
        const auto total = (before[i] | after[i]).count();
        if (total >= 32 && (before[i] & after[i]).count() * 100 < total * 43) ++n;
    }
    return n;
}

bool SelectOverlayEngine::displaced_rows(const Wheel &before, const Wheel &after) {
    for (int offset : {-2, -1, 1, 2}) {
        int n = 0;
        for (int i = 0; i < kRows; ++i) {
            const int j = i + offset;
            if (j < 0 || j >= kRows || i == 6 || j == 6) continue;
            const auto incoming = (before[i] | after[j]).count();
            const auto old_slot = (before[j] | after[j]).count();
            if (incoming >= 34 &&
                (before[i] & after[j]).count() * 100 >= incoming * 53 &&
                (before[j] & after[j]).count() * 100 < old_slot * 43)
                if (++n >= 3) return true;
        }
    }
    return false;
}

// The level plate is fixed on the 50 px wheel grid, independently of OCR
// baselines. Read only its coloured ink, never the animated lamp or cyan rim.
SelectOverlayEngine::Plate SelectOverlayEngine::read_plate(
    const uint8_t *bgra, int stride, int slot, bool *badge_ink) {
    const int cy = 250 + slot * 50, cx = cy == 550 ? 1240 : 1270;
    constexpr int w = 50, h = 32;
    bool ink[h][w] = {};
    int8_t ink_color[h][w];
    std::memset(ink_color, -1, sizeof(ink_color));
    int votes[4] = {};
    for (int y = 0; y < h; ++y) {
        const uint8_t *p = bgra + (size_t)(cy + y - h/2) * stride + (cx - w/2) * 4;
        for (int x = 0; x < w; ++x, p += 4) {
            int H, S, V;
            rgb_to_hsv_u8(p[2], p[1], p[0], H, S, V);
            if (S < 90 || V < 110) continue;
            int c = -1;
            if (H >= 95 && H <= 130) c = 0;
            else if (H >= 13 && H <= 38) c = 1;
            else if (H <= 10 || H >= 168) c = 2;
            else if (H >= 132 && H <= 166) c = 3;
            if (c < 0) continue;
            ++votes[c];
            ink_color[y][x] = static_cast<int8_t>(c);
        }
    }
    const int best = int(std::max_element(votes, votes+4) - votes);
    const int total = votes[0] + votes[1] + votes[2] + votes[3];
    // Competing saturated cyan highlight pixels are not part of the numeral.
    // Color confidence and printed level are still derived independently of title.
    // A compact glyph may touch one edge under compression/cropping. An
    // uninterrupted fill on two ROI edges is not evidence of an independent
    // numeral; it cannot substitute for a socket edge on a blurry chart.
    int edge_top=0, edge_bottom=0, edge_left=0, edge_right=0;
    for (int y=0;y<h;++y) for(int x=0;x<w;++x) {
        if (ink_color[y][x]!=best) continue;
        if(y<5) ++edge_top;
        if(y>=h-5) ++edge_bottom;
        if(x<5) ++edge_left;
        if(x>=w-5) ++edge_right;
    }
    const int boundary_fill=int(edge_top>5*w*.45)+int(edge_bottom>5*w*.45)+
                            int(edge_left>5*h*.45)+int(edge_right>5*h*.45);
    *badge_ink = votes[best] >= 65 && boundary_fill < 2;
    if (votes[best] < 75 || votes[best] * 100 < total * 63) return {};
    int cols[w] = {}, rows[h] = {};
    for (int y = 0; y < h; ++y) for (int x = 0; x < w; ++x) {
        if (ink_color[y][x] != best) continue;
        ink[y][x] = true;
        ++cols[x];
        ++rows[y];
    }
    const char *names[] = {"NORMAL", "HYPER", "ANOTHER", "LEGGENDARIA"};

    // Read the squared wheel font by stroke occupancy. Ignore isolated
    // compression specks and reject uncertain strokes rather than guessing A.
    int x0 = 0, x1 = w-1, y0 = 0, y1 = h-1;
    while (x0 < w && cols[x0] < 4) ++x0;
    while (x1 >= 0 && cols[x1] < 4) --x1;
    while (y0 < h && rows[y0] < 4) ++y0;
    while (y1 >= 0 && rows[y1] < 4) --y1;
    const int width = x1-x0+1, height = y1-y0+1;
    if (height < 19 || height > 30 || width < 6 || width > 47 ||
        std::abs(y0+y1 - (h-1)) > 5 || std::abs(x0+x1 - (w-1)) > 7) return {};
    auto coverage = [&](int x, int y, int dx, int dy) {
        int n = 0, hits = 0;
        for (int j = std::max(0,y-dy); j <= std::min(h-1,y+dy); ++j)
            for (int i = std::max(0,x-dx); i <= std::min(w-1,x+dx); ++i) {
                ++n;
                hits += ink[j][i];
            }
        return n ? (100*hits)/n : 0;
    };
    auto stem = [&](int x) {
        return coverage(x, (y0+y1)/2, 1, height/3) >= 75;
    };
    if (width <= 14) return stem((x0+x1)/2) ? Plate{names[best],1} : Plate{};
    if (width <= 25) {
        if (stem(x0+4) && stem(x1-3) && coverage((x0+x1)/2,(y0+y1)/2,0,6) < 35)
            return {names[best],11};
        return {};
    }
    bool tens = width >= 38;
    if (tens && !stem(x0+5)) return {};
    if (tens) x0 += 11;
    int mx = (x0+x1)/2, my = (y0+y1)/2;
    int top = y0 + height/3, bottom = y1 - height/3;
    int samples[] = {
        coverage(mx,y0+3,4,1), coverage(x1-3,top,1,1),
        coverage(x1-3,bottom,1,1), coverage(mx,y1-3,4,1),
        // Move the lower-left probe past the middle stroke. The soft lip
        // on a 9 crosses the old probe but does not form an 8's left stem.
        coverage(x0+3,bottom+2,1,1), coverage(x0+3,top,1,1),
        coverage(mx,my,4,1)
    };
    // The only two-digit levels are 10, 11 and 12. With the independent
    // tens stem already confirmed, five of six strong perimeter strokes
    // and an empty middle distinguish 10 from 11/12 even when one outer
    // stroke is darkened by the animated selection highlight.
    if (tens && samples[6] <= 35 &&
        std::count_if(samples, samples+6, [](int v){ return v >= 65; }) >= 5)
        return {names[best],10};
    unsigned bits = 0;
    for (int i = 0; i < 7; ++i) {
        if (samples[i] >= 65) bits |= 1u << i;
        else if (samples[i] > 35) return {};
    }
    static constexpr unsigned patterns[] = {
        0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f
    };
    for (int d = 0; d < 10; ++d) {
        if (patterns[d] != bits) continue;
        int level = d + (tens ? 10 : 0);
        if (level >= 1 && level <= 12) return {names[best],level};
    }
    return {};
}

void SelectOverlayEngine::read_titles(const uint8_t *bgra, int stride) {
    if (std::none_of(pending_.begin(),pending_.end(),[](const PendingRow &row) {
        return row.candidate.level && !row.resolved && !row.absent_samples;
    })) return;
    // Single-pass Apple Vision OCR on the full song title column (x=1280..1755, y=220..975)
    // Mask out x=1280..1304 on non-highlighted rows so the right edge of the level box (x=1244..1294)
    // doesn't bleed "0 " into normal row titles, while keeping highlighted row titles (x=1285+) intact.
    constexpr int RX = 1280, RY = 220, RW = 475, RH = 755;
    std::vector<uint8_t> crop((size_t)RW * RH * 4);
    for (int y = 0; y < RH; ++y) {
        uint8_t *dst_row = crop.data() + (size_t)y * RW * 4;
        std::memcpy(dst_row,
                    bgra + (size_t)(RY + y) * stride + RX * 4,
                    (size_t)RW * 4);
        int abs_y = RY + y;
        const int row = (abs_y - 225) / 50;
        if (abs_y < 225 || row >= kRows || !pending_[row].candidate.level ||
            pending_[row].resolved || pending_[row].absent_samples) {
            std::memset(dst_row, 0, (size_t)RW * 4);
            continue;
        }
        if (abs_y < 522 || abs_y > 576) {
            std::memset(dst_row, 0, (size_t)26 * 4); // blank x=1280..1305
        }
    }

    auto lines = ocr_recognize_bgra(crop.data(), RW, RH, RW * 4, true);

    std::array<std::vector<std::string>, kRows> seen;
    for (const auto &ln : lines) {
        if (ln.text.size() < 2) continue;
        // Ignore jacket/popup text that starts far right (x_min > 0.45 of crop)
        if (ln.x_min > 0.45f) continue;

        int row_y = RY + (int)std::round(ln.y_center * RH);
        if (row_y < 230 || row_y > 965) continue;

        const int slot = (row_y - 225) / 50;
        auto &row = pending_[slot];
        if (row.resolved || !row.candidate.level || row.absent_samples) continue;
        const auto text=canonicalize_wheel_title(strip_jacket_caption(ln.text));
        // Cache both matches and misses per witnessed chart. Recognition can
        // spell the same title two ways; count independent images by agreed
        // catalog identity, not by byte-identical OCR spelling.
        auto cached=row.title_cache.find(text);
        if (cached==row.title_cache.end()) {
            if (row.title_cache.size()>=16) row.title_cache.clear();
            cached=row.title_cache.emplace(text, catalog_.match_title_only(
                text, row.candidate.difficulty, row.candidate.level)).first;
        }
        if (!cached->second) continue;
        const auto &match=*cached->second;
        if (std::find(seen[slot].begin(),seen[slot].end(),match.song_key)!=seen[slot].end()) continue;
        seen[slot].push_back(match.song_key); // at most one vote per scan
        auto repeated=std::find_if(row.titles.begin(),row.titles.end(),[&](const Title &t) {
            return t.chart.song_key==match.song_key;
        });
        if (repeated!=row.titles.end()) {
            ++repeated->observations;
            if (match.confidence>repeated->chart.confidence) {
                repeated->chart=match;
                repeated->y=row_y;
            }
        } else if (row.titles.size()<6) {
            row.titles.push_back({match,row_y,1});
        }
    }
}

SelectOverlayEngine::TickResult SelectOverlayEngine::process_frame(
    const uint8_t *bgra, int stride, const std::string &mode) {
    TickResult tr;
    if (mode == "OFF" || !is_music_select(bgra, stride)) {
        tr.overlay_changed = overlay_visible_;
        reset();
        return tr;
    }

    tr.in_select = true;
    if (mode != prev_mode_) {
        tr.overlay_changed = overlay_visible_;
        reset();
        prev_mode_ = mode;
    }
    auto sample = capture_wheel_strokes(bgra, stride);
    if (!has_anchor_) {
        anchor_ = sample;
        has_anchor_ = true;
        tr.acquiring = true;
        return tr; // Need another agreeing image before acquiring rows.
    }

    const int changed = changed_rows(anchor_, sample);
    if (changed >= 3) {
        // A recognized ordered displacement is immediately a scroll; the
        // lower-specificity whole-list test needs two consecutive changes.
        if (++change_samples_ >= 2 || displaced_rows(anchor_, sample)) {
            tr.scrolling = true;
            tr.overlay_changed |= overlay_visible_;
            discard_rows();
            anchor_ = sample;
            change_samples_ = 0;
        }
        tr.overlay_visible = overlay_visible_;
        tr.matched_rows = int(last_rows_.size());
        return tr; // Never OCR a possibly moving frame.
    }
    change_samples_ = 0;

    if (!locked_) {
        // Pending rows are private: confirmation of one row cannot cause a
        // publication. Retry only while stationary, with a bounded duty cycle
        // for rows that remain unclear. There is no timeout-to-partial path.
        if (acquire_tick_ >= 28) acquire_tick_ = 19;
        ++acquire_tick_;
        const bool read_now = acquire_tick_ <= 9 || acquire_tick_ == 13 ||
                              acquire_tick_ == 14 || acquire_tick_ >= 27;
        // Early acquisitions use each already-throttled frame rather than
        // leaving holes while one row is still unreadable. Once a page is
        // stuck we go back to the same slow retries as before.
        const bool try_titles = (acquire_tick_ >= 1 && acquire_tick_ <= 9) ||
                                acquire_tick_ == 14 || acquire_tick_ == 28;
        if (read_now) for (int i=0; i<kRows; ++i) {
            auto &row=pending_[i];
            bool badge_ink=false;
            const auto plate=read_plate(bgra,stride,i,&badge_ink);
            int strongest_seam=0;
            const int seam=plate_seam(bgra,stride,i,&strongest_seam);
            // The valid digit is positive evidence by itself inside a clear
            // independent socket. A blurry digit or ambiguous seam is unknown.
            const bool marker=seam>=12 && nonnumeric_plate_marker(bgra,stride,i);
            const bool chart=plate.level && seam>=7 && !marker;
            const bool absent=!plate.level && !badge_ink && strongest_seam<8;
            // The animated amber marker can look like a number for one
            // frame. Two positive local marker observations beat one
            // speculative digit, never an ambiguous/no-ink observation.
            if (marker) {
                if (!row.plate.level) { row.candidate={}; row.titles.clear(); row.title_cache.clear(); }
                if (row.resolved && !row.plate.level) continue;
                if (++row.absent_samples>=2) {
                    row=PendingRow{};
                    row.resolved=true;
                }
                continue;
            }
            if (row.resolved) {
                if ((chart && !(plate==row.plate)) ||
                    (!row.plate.level && !absent)) {
                    row=PendingRow{};
                } else continue;
            }
            if (chart) {
                row.absent_samples=0;
                if (plate==row.candidate) row.plate=plate;
                else {
                    row.plate={};
                    row.titles.clear();
                    row.title_cache.clear();
                }
                row.candidate=plate;
            } else if (absent && !row.candidate.level && !row.plate.level) {
                if (++row.absent_samples>=2) row.resolved=true;
            } else {
                row.absent_samples=0; // a missing read is not an absence vote
                if (!row.plate.level) {
                    row.candidate={};
                    row.titles.clear();
                    row.title_cache.clear();
                }
            }
        }
        if (try_titles) read_titles(bgra, stride);
        if (read_now) {
            for (int i=0;i<kRows;++i) {
                auto &row=pending_[i];
                if (row.resolved || !row.plate.level || row.absent_samples) continue;
                const Title *chosen=nullptr;
                const MatchedChart *best=nullptr;
                bool ambiguous=false;
                for (const auto &title : row.titles) {
                    if (title.observations < 2) continue;
                    const auto &match=title.chart;
                    if (best && best->song_key != match.song_key) ambiguous=true;
                    if (!best || match.confidence > best->confidence) {
                        chosen=&title;
                        best=&match;
                    }
                }
                if (!best || ambiguous) continue;
                row.resolved = true; // A known chart with no lamp/tier is accounted for.
                const auto *meta = store_.find(best->song_key, best->difficulty);
                if (meta) {
                    auto lamp = mode == "DBM" ? meta->dbm_lamp : meta->dbr_lamp;
                    if (lamp == "NO_PLAY") lamp.clear();
                    const auto &tier = mode == "DBM" ? meta->dbm_tier : meta->dbr_tier;
                    if (!lamp.empty() || !tier.empty()) {
                        row.item = {chosen->y, i == 6, best->title, best->difficulty,
                                    std::move(lamp), tier};
                        row.has_overlay = true;
                    }
                }
            }
        }
        if (std::all_of(pending_.begin(), pending_.end(),
                        [](const PendingRow &r) { return r.resolved; })) {
            locked_ = true;
            for (const auto &r : pending_) if (r.has_overlay) last_rows_.push_back(r.item);
            if (!last_rows_.empty()) {
                render_overlay(last_rows_, mode);
                overlay_visible_ = true;
                tr.overlay_changed = true;
            }
        }
    }
    tr.acquiring = !locked_ && acquire_tick_ < 8;
    tr.overlay_visible = overlay_visible_;
    tr.matched_rows = int(last_rows_.size());
    return tr;
}

constexpr int kTileW = 36, kTileH = 50;

SelectOverlayEngine::Clock::time_point SelectOverlayEngine::next_animation() const {
    return overlay_visible_ ? next_phase_ : Clock::time_point::max();
}

bool SelectOverlayEngine::advance_animation(Clock::time_point now) {
    if (now < next_animation()) return false;
    // Absolute ticks keep equal grades synchronized even across a rescan or a late wake.
    using Tick = std::chrono::duration<int64_t, std::ratio<1, 30>>;
    auto tick = std::chrono::duration_cast<Tick>(now.time_since_epoch()).count();
    next_phase_ = Clock::time_point::max();
    bool changed = false;
    for (auto &tile : tiles_) {
        auto step = tick / tile.ticks_per_phase;
        auto deadline = Tick((step + 1) * tile.ticks_per_phase);
        next_phase_ = std::min(next_phase_, Clock::time_point(std::chrono::ceil<Clock::duration>(deadline)));
        size_t phase = step % tile.phases.size();
        if (phase == tile.current) continue;
        tile.current = phase;
        for (int y = 0; y < kTileH; ++y) {
            std::memcpy(overlay_buf_.data() + ((tile.y + y) * kW + tile.x) * 4,
                        tile.phases[phase].data() + y * kTileW * 4, kTileW * 4);
        }
        changed = true;
    }
    return changed;
}

} // namespace iidx

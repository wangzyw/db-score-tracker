#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <objidl.h>
#include <gdiplus.h>

#include "select_overlay.hpp"
#include <algorithm>
#include <cmath>
#include <utility>

namespace iidx {
namespace {
using namespace Gdiplus;
constexpr int kW = 1920, kH = 1080, kTileW = 36, kTileH = 50;

struct GdiSession {
    ULONG_PTR token = 0;
    GdiSession() {
        GdiplusStartupInput input;
        if (GdiplusStartup(&token, &input, nullptr) != Ok) token = 0;
    }
    ~GdiSession() { if (token) GdiplusShutdown(token); }
};

struct Rgb { int r, g, b; };
Color rgba(Rgb c, int a = 255) {
    return Color(static_cast<BYTE>(a), static_cast<BYTE>(c.r),
                 static_cast<BYTE>(c.g), static_cast<BYTE>(c.b));
}

bool is_fc(const std::string &lamp) {
    return lamp == "FC" || lamp == "FULLCOMBO" || lamp == "F-COMBO";
}
bool is_exh(const std::string &lamp) {
    return lamp == "EXH" || lamp == "EXH-CLEAR";
}
Rgb lamp_color(const std::string &lamp, int phase, bool lens) {
    if (is_fc(lamp)) {
        constexpr Rgb colors[]{ {0, 235, 255}, {255, 240, 26}, {255, 77, 242} };
        return colors[phase % 3];
    }
    if (is_exh(lamp)) return phase % 2 ? Rgb{255, 20, 36} : Rgb{255, 240, 13};
    if (lamp == "H-CLEAR") return lens ? Rgb{240, 242, 242} : Rgb{255, 255, 255};
    if (lamp == "CLEAR") return lens ? Rgb{74, 214, 237} : Rgb{13, 217, 255};
    if (lamp == "E-CLEAR") return lens ? Rgb{54, 255, 64} : Rgb{20, 250, 64};
    if (lamp == "A-CLEAR") return {199, 56, 255};
    if (lamp == "FAILED") {
        const double v = 0.5 + 0.5 * std::cos(phase * 6.283185307179586 / 6.0);
        return {int(255 * (0.19 + 0.57 * v)), int(255 * (0.06 - 0.04 * v)),
                int(255 * (0.09 + 0.03 * v))};
    }
    return {0, 0, 0};
}

void configure(Graphics &g) {
    g.SetPageUnit(UnitPixel);
    g.SetSmoothingMode(SmoothingModeAntiAlias);
    g.SetTextRenderingHint(TextRenderingHintAntiAliasGridFit);
}

void plate(Graphics &g, const RectF &rect, REAL radius, Color fill, Color stroke, REAL width) {
    const REAL x = rect.X, y = rect.Y, w = rect.Width, h = rect.Height, d = 2 * radius;
    GraphicsPath path;
    path.AddArc(x, y, d, d, 180, 90);
    path.AddArc(x + w - d, y, d, d, 270, 90);
    path.AddArc(x + w - d, y + h - d, d, d, 0, 90);
    path.AddArc(x, y + h - d, d, d, 90, 90);
    path.CloseFigure();
    SolidBrush brush(fill);
    Pen pen(stroke, width);
    g.FillPath(&brush, &path);
    g.DrawPath(&pen, &path);
}

std::wstring label_text(const std::string &utf8) {
    // All chart tiers and the mode name originate as UTF-8.
    if (utf8.empty() || utf8.size() > 1024) return {};
    const int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8.data(),
                                      static_cast<int>(utf8.size()), nullptr, 0);
    std::wstring text(n, L'\0');
    if (n && !MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8.data(),
                                  static_cast<int>(utf8.size()), text.data(), n)) return {};
    return text;
}

void center_text(Graphics &g, const FontFamily &family, const RectF &rect,
                 const std::wstring &text, REAL size) {
    if (text.empty()) return;
    const int style = family.IsStyleAvailable(FontStyleBold) ? FontStyleBold : FontStyleRegular;
    Font font(&family, size, style, UnitPixel);
    StringFormat format;
    format.SetAlignment(StringAlignmentCenter);
    format.SetLineAlignment(StringAlignmentCenter);
    format.SetFormatFlags(StringFormatFlagsNoWrap);
    format.SetTrimming(StringTrimmingEllipsisCharacter);
    SolidBrush white(Color(255, 255, 255, 255));
    g.DrawString(text.data(), static_cast<int>(text.size()), &font, rect, &format, &white);
}

void lamp_bar(Graphics &g, int x, int y, const std::string &lamp, int phase) {
    const Rgb c = lamp_color(lamp, phase, true);
    if (c.r == 0 && c.g == 0 && c.b == 0) return;
    const PointF profile[] = {
        {0, 5}, {5, 0}, {25, 0}, {25, 5}, {20, 5},
        {20, 43}, {25, 43}, {25, 48}, {5, 48}, {0, 43},
    };
    const auto root = g.Save();
    g.SetClip(Rect(x - 6, y - 1, kTileW, kTileH), CombineModeIntersect);
    g.TranslateTransform(static_cast<REAL>(x), static_cast<REAL>(y));
    g.ScaleTransform(24.0f / 25.0f, 1);
    GraphicsPath outline;
    outline.AddPolygon(profile, static_cast<INT>(sizeof profile / sizeof *profile));

    // Concentric low-opacity outlines approximate the Mac lamp's glow;
    // clip to the same cached animation tile bounds as the shared animator.
    for (const int width : {10, 8, 6, 4, 2}) {
        Pen glow(rgba(c, 11 + (10 - width) * 3), static_cast<REAL>(width));
        glow.SetLineJoin(LineJoinRound);
        g.DrawPath(&glow, &outline);
    }
    SolidBrush tint(rgba(c));
    g.FillPath(&tint, &outline);
    g.SetClip(&outline, CombineModeIntersect);
    auto band = [&](int px, int py, int w, int h, BYTE grey, BYTE a) {
        SolidBrush brush(Color(a, grey, grey, grey));
        g.FillRectangle(&brush, px, py, w, h);
    };
    band(0, 0, 2, 48, 0, 46);
    band(2, 0, 1, 48, 255, 117);
    band(3, 0, 1, 48, 255, 46);
    band(16, 5, 2, 38, 255, 69);
    band(1, 43, 23, 3, 255, 31);
    band(1, 2, 23, 3, 255, 41);
    band(18, 5, 2, 38, 0, 61);
    band(0, 46, 25, 2, 0, 36);
    band(0, 0, 25, 2, 255, 84);
    Pen rim(Color(82, 0, 0, 0), 2.0f);
    g.DrawPath(&rim, &outline);
    g.Restore(root);
}
} // namespace

void SelectOverlayEngine::render_overlay(const std::vector<OverlayRowItem> &rows, const std::string &mode) {
    tiles_.clear();
    next_phase_ = Clock::time_point::max();
    overlay_buf_.resize(static_cast<size_t>(kW) * kH * 4);
    std::fill(overlay_buf_.begin(), overlay_buf_.end(), 0);
    if (rows.empty()) return;

    // Do not use a static DLL destructor: GDI+ shutdown must run outside DllMain.
    // Full renders occur only after OCR, never for a cached lamp animation tick.
    const GdiSession session;
    if (!session.token) return;
    Bitmap bitmap(kW, kH, kW * 4, PixelFormat32bppPARGB, overlay_buf_.data());
    Graphics g(&bitmap);
    if (g.GetLastStatus() != Ok) return;
    configure(g);

    const bool dbm = mode == "DBM";
    const FontFamily segoe(L"Segoe UI");
    const FontFamily &family = segoe.GetLastStatus() == Ok ? segoe : *FontFamily::GenericSansSerif();
    const RectF mode_box(1126, 182, 108, 28);
    plate(g, mode_box, 6.0f, dbm ? Color(230, 20, 56, 87) : Color(230, 61, 26, 87),
          dbm ? Color(230, 64, 217, 255) : Color(230, 199, 115, 255), 1.5f);
    center_text(g, family, mode_box, label_text(mode + " OVERLAY"), 13.0f);
    for (const auto &row : rows) {
        const int snapped_y = static_cast<int>(50.0 * std::round(row.y_center / 50.0));
        const int x = row.is_highlighted ? 1188 : 1218, y = snapped_y - 24;
        if (!row.lamp.empty()) {
            lamp_bar(g, x, y, row.lamp, 0);
            const bool fc = is_fc(row.lamp), failed = row.lamp == "FAILED";
            const int count = fc ? 3 : failed ? 6 : is_exh(row.lamp) ? 2 : 0;
            // Shared animate() directly copies a full tile, never outside the frame.
            if (count && y - 1 >= 0 && y - 1 + kTileH <= kH) {
                LampTile tile{x - 6, y - 1, failed ? 1 : fc ? 6 : 2, {}};
                bool ok = true;
                for (int phase = 0; phase < count; ++phase) {
                    auto &pixels = tile.phases.emplace_back(kTileW * kTileH * 4, 0);
                    Bitmap tile_bitmap(kTileW, kTileH, kTileW * 4, PixelFormat32bppPARGB, pixels.data());
                    Graphics tg(&tile_bitmap);
                    if (tg.GetLastStatus() != Ok) { ok = false; break; }
                    configure(tg);
                    lamp_bar(tg, 6, 1, row.lamp, phase);
                    tg.Flush(FlushIntentionSync);
                }
                if (ok) {
                    tiles_.push_back(std::move(tile));
                    next_phase_ = Clock::time_point{};
                }
            }
        }
        if (!row.tier.empty()) {
            const RectF pill(row.is_highlighted ? 1092.0f : 1124.0f,
                             static_cast<REAL>(row.y_center) - 18, 86, 36);
            const Rgb rgb = lamp_color(row.lamp, 0, false);
            const auto stroke = row.lamp != "FAILED" && (rgb.r || rgb.g || rgb.b)
                ? rgba(rgb, 235) : dbm ? Color(199, 77, 209, 255) : Color(199, 194, 122, 255);
            plate(g, pill, 7, Color(224, 13, 18, 33), stroke, 1.8f);
            const auto title = label_text(row.tier);
            center_text(g, family, pill, title, title.size() >= 4 ? 15.0f : 19.0f);
        }
    }
    g.Flush(FlushIntentionSync);
}

bool rasterize_result_badge(std::vector<uint8_t> &bgra, int width, int height,
                            const std::string &label, bool is_dbm) {
    if (width <= 0 || height <= 0 || bgra.size() != size_t(width)*height*4) return false;
    const auto text = label_text(label);
    if (text.empty()) return false;
    GdiSession session;
    if (!session.token) return false;
    Bitmap bitmap(width, height, width*4, PixelFormat32bppPARGB, bgra.data());
    Graphics graphics(&bitmap);
    if (graphics.GetLastStatus() != Ok) return false;
    configure(graphics);
    const Color accent = is_dbm ? Color(255,252,212,77) : Color(255,56,189,248);
    RectF bounds(1,1,static_cast<REAL>(width-2),static_cast<REAL>(height-2));
    plate(graphics,bounds,6,Color(245,11,16,32),accent,1.6f);
    FontFamily family(L"Segoe UI");
    Font font(&family,18,FontStyleBold,UnitPixel);
    StringFormat format;
    format.SetAlignment(StringAlignmentCenter);
    format.SetLineAlignment(StringAlignmentCenter);
    format.SetFormatFlags(StringFormatFlagsNoWrap);
    format.SetTrimming(StringTrimmingEllipsisCharacter);
    SolidBrush brush(accent);
    return graphics.DrawString(text.data(), static_cast<int>(text.size()), &font,
                               bounds, &format, &brush) == Ok;
}
} // namespace iidx

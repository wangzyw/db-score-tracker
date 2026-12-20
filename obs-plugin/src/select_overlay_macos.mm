#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreText/CoreText.h>

#include "select_overlay_impl.hpp"

namespace iidx {
namespace {
struct RgbaColor {
    CGFloat r, g, b, a;
};

RgbaColor lamp_color(const std::string &lamp, int anim_tick = 0) {
    if (lamp == "FC" || lamp == "FULLCOMBO") {
        int p = anim_tick % 3;
        if (p == 0) return {0.00, 0.92, 1.00, 1.00};
        if (p == 1) return {1.00, 0.94, 0.10, 1.00};
        return {1.00, 0.30, 0.95, 1.00};
    }
    if (lamp == "EXH" || lamp == "EXH-CLEAR") {
        // Yellow <-> red; the select wheel advances every four 60 Hz frames.
        return (anim_tick % 2 == 0)
            ? RgbaColor{1.00, 0.94, 0.05, 1.00}
            : RgbaColor{1.00, 0.08, 0.14, 1.00};
    }
    if (lamp == "H-CLEAR") return {1.00, 1.00, 1.00, 1.00}; // 纯白灯
    if (lamp == "CLEAR")   return {0.05, 0.85, 1.00, 1.00}; // 电光蓝
    if (lamp == "E-CLEAR") return {0.08, 0.98, 0.25, 1.00}; // 电光绿
    if (lamp == "A-CLEAR") return {0.78, 0.22, 1.00, 1.00}; // 电光紫
    if (lamp == "FAILED") {
        return (anim_tick % 2 == 0)
            ? RgbaColor{0.92, 0.08, 0.15, 0.95}
            : RgbaColor{0.48, 0.04, 0.08, 0.92};
    }
    return {0.0, 0.0, 0.0, 0.0};
}

bool is_animated_lamp(const std::string &lamp) {
    return lamp == "EXH" || lamp == "EXH-CLEAR" || lamp == "FC" || lamp == "FULLCOMBO" || lamp == "FAILED";
}

std::string ns_str(id obj) {
    if ([obj isKindOfClass:[NSString class]]) {
        const char *utf8 = [(NSString *)obj UTF8String];
        return utf8 ? std::string(utf8) : std::string();
    }
    return {};
}

void draw_rounded_rect(CGContextRef cg, CGRect rect, CGFloat radius) {
    CGFloat minx = CGRectGetMinX(rect), midx = CGRectGetMidX(rect), maxx = CGRectGetMaxX(rect);
    CGFloat miny = CGRectGetMinY(rect), midy = CGRectGetMidY(rect), maxy = CGRectGetMaxY(rect);
    CGContextBeginPath(cg);
    CGContextMoveToPoint(cg, minx, midy);
    CGContextAddArcToPoint(cg, minx, miny, midx, miny, radius);
    CGContextAddArcToPoint(cg, maxx, miny, maxx, midy, radius);
    CGContextAddArcToPoint(cg, maxx, maxy, midx, maxy, radius);
    CGContextAddArcToPoint(cg, minx, maxy, minx, midy, radius);
    CGContextClosePath(cg);
}

void draw_iidx_lamp_bar(CGContextRef cg, CGRect bar, const std::string &lamp, int anim_tick) {
    RgbaColor c = lamp_color(lamp, anim_tick);
    if (c.a <= 0.01 || CGRectIsEmpty(bar)) return;

    // Keep the tier badge colours independent of the wheel lens.
    if (lamp == "CLEAR") c = {0.29, 0.84, 0.93, 1.0};
    else if (lamp == "E-CLEAR") c = {0.21, 1.0, 0.25, 1.0};
    else if (lamp == "H-CLEAR") c = {0.94, 0.95, 0.95, 1.0};
    else if (lamp == "FAILED") {
        // Approximate the 12-frame red pulse at two-frame intervals.
        double v = 0.5 + 0.5 * std::cos(anim_tick * (2.0 * M_PI / 6.0));
        c = {0.19 + 0.57 * v, 0.06 - 0.04 * v, 0.09 + 0.03 * v, 1.0};
    }

    // Device-independent 25 x 48 design grid. The two tabs straddle the
    // level plate; never paint a solid column across the plate's left lip.
    CGContextSaveGState(cg);
    CGContextTranslateCTM(cg, CGRectGetMinX(bar), CGRectGetMinY(bar));
    CGContextScaleCTM(cg, bar.size.width / 25.0, bar.size.height / 48.0);
    const CGPoint outline[] = {
        {0, 5}, {5, 0}, {25, 0}, {25, 5}, {20, 5},
        {20, 43}, {25, 43}, {25, 48}, {5, 48}, {0, 43}
    };
    auto path = [&] {
        CGContextBeginPath(cg);
        CGContextAddLines(cg, outline, sizeof(outline) / sizeof(outline[0]));
        CGContextClosePath(cg);
    };
    CGContextClipToRect(cg, CGRectMake(-6, -1, 36, 50));
    CGContextSaveGState(cg);
    CGColorRef halo = CGColorCreateGenericRGB(c.r, c.g, c.b, 0.55 * c.a);
    CGContextSetShadowWithColor(cg, CGSizeZero, 6, halo);
    CGColorRelease(halo);
    path();
    CGContextSetRGBFillColor(cg, c.r, c.g, c.b, c.a);
    CGContextFillPath(cg);
    CGContextRestoreGState(cg);

    // A tinted lens with a slim specular edge, not a white capsule.
    path();
    CGContextClip(cg);
    auto band = [&](CGRect rect, CGFloat grey, CGFloat alpha) {
        CGContextSetRGBFillColor(cg, grey, grey, grey, alpha);
        CGContextFillRect(cg, rect);
    };
    band(CGRectMake(0, 0, 2, 48), 0, 0.18);
    band(CGRectMake(2, 0, 1, 48), 1, 0.46);
    band(CGRectMake(3, 0, 1, 48), 1, 0.18);
    band(CGRectMake(16, 5, 2, 38), 1, 0.27);
    band(CGRectMake(1, 2, 23, 3), 1, 0.12);
    band(CGRectMake(1, 43, 23, 3), 1, 0.16);
    band(CGRectMake(18, 5, 2, 38), 0, 0.24);
    band(CGRectMake(0, 0, 25, 2), 0, 0.14);
    band(CGRectMake(0, 46, 25, 2), 1, 0.33);
    path();
    CGContextSetLineWidth(cg, 2);
    CGContextSetRGBStrokeColor(cg, 0, 0, 0, 0.32);
    CGContextStrokePath(cg);
    CGContextRestoreGState(cg);
}

} // namespace

// ---------------- TierScoreStore ----------------

bool TierScoreStore::load_dbr_table_json(const std::string &json_bytes) {
    @autoreleasepool {
        NSData *data = [NSData dataWithBytes:json_bytes.data() length:json_bytes.size()];
        NSError *err = nil;
        id root = [NSJSONSerialization JSONObjectWithData:data options:0 error:&err];
        if (err || ![root isKindOfClass:[NSDictionary class]]) return false;

        NSArray *tiers = ((NSDictionary *)root)[@"tiers"];
        if (![tiers isKindOfClass:[NSArray class]]) return false;

        for (id tObj in tiers) {
            if (![tObj isKindOfClass:[NSDictionary class]]) continue;
            NSDictionary *td = (NSDictionary *)tObj;
            std::string tier_name = ns_str(td[@"tier"]);
            NSArray *charts = td[@"charts"];
            if (![charts isKindOfClass:[NSArray class]]) continue;

            for (id cObj in charts) {
                if (![cObj isKindOfClass:[NSDictionary class]]) continue;
                NSDictionary *cd = (NSDictionary *)cObj;
                std::string sk = ns_str(cd[@"song_key"]);
                std::string diff = ns_str(cd[@"difficulty"]);
                if (sk.empty() || diff.empty()) continue;

                auto &entry = map_[make_key(sk, diff)];
                if (!tier_name.empty() && tier_name != "未划分") {
                    bool is_cn = [cd[@"is_cn_isolated"] respondsToSelector:@selector(boolValue)] &&
                                 [cd[@"is_cn_isolated"] boolValue];
                    entry.dbr_tier = is_cn ? (tier_name + "CN") : tier_name;
                }
                std::string lamp = ns_str(cd[@"lamp"]);
                if (lamp_rank(lamp) > lamp_rank(entry.dbr_lamp)) {
                    entry.dbr_lamp = lamp;
                }
            }
        }
        return true;
    }
}

bool TierScoreStore::load_dbm_table_json(const std::string &json_bytes) {
    @autoreleasepool {
        NSData *data = [NSData dataWithBytes:json_bytes.data() length:json_bytes.size()];
        NSError *err = nil;
        id root = [NSJSONSerialization JSONObjectWithData:data options:0 error:&err];
        if (err || ![root isKindOfClass:[NSDictionary class]]) return false;

        NSArray *tiers = ((NSDictionary *)root)[@"tiers"];
        if (![tiers isKindOfClass:[NSArray class]]) return false;

        for (id tObj in tiers) {
            if (![tObj isKindOfClass:[NSDictionary class]]) continue;
            NSDictionary *td = (NSDictionary *)tObj;
            std::string tier_name = ns_str(td[@"tier"]);
            NSArray *charts = td[@"charts"];
            if (![charts isKindOfClass:[NSArray class]]) continue;

            for (id cObj in charts) {
                if (![cObj isKindOfClass:[NSDictionary class]]) continue;
                NSDictionary *cd = (NSDictionary *)cObj;
                std::string sk = ns_str(cd[@"song_key"]);
                std::string diff = ns_str(cd[@"difficulty"]);
                if (sk.empty() || diff.empty()) continue;

                auto &entry = map_[make_key(sk, diff)];
                if (!tier_name.empty() && tier_name != "未划分") {
                    entry.dbm_tier = tier_name;
                }
                std::string lamp = ns_str(cd[@"lamp"]);
                if (lamp_rank(lamp) > lamp_rank(entry.dbm_lamp)) {
                    entry.dbm_lamp = lamp;
                }
            }
        }
        return true;
    }
}

bool TierScoreStore::load_scores_json(const std::string &json_bytes) {
    @autoreleasepool {
        NSData *data = [NSData dataWithBytes:json_bytes.data() length:json_bytes.size()];
        NSError *err = nil;
        id root = [NSJSONSerialization JSONObjectWithData:data options:0 error:&err];
        if (err || ![root isKindOfClass:[NSDictionary class]]) return false;

        NSArray *scores = ((NSDictionary *)root)[@"scores"];
        if (![scores isKindOfClass:[NSArray class]]) return false;

        for (id sObj in scores) {
            if (![sObj isKindOfClass:[NSDictionary class]]) continue;
            NSDictionary *sd = (NSDictionary *)sObj;
            std::string sk = ns_str(sd[@"song_key"]);
            std::string diff = ns_str(sd[@"difficulty"]);
            std::string bt = ns_str(sd[@"battle_type"]);
            std::string lamp = ns_str(sd[@"true_lamp"]);
            if (lamp.empty()) lamp = ns_str(sd[@"clear_lamp"]);
            if (sk.empty() || diff.empty() || lamp.empty()) continue;

            update_live_score(sk, diff, bt, lamp);
        }
        return true;
    }
}

void SelectOverlayEngine::render_overlay(const std::vector<OverlayRowItem> &rows, const std::string &mode) {
    tiles_.clear();
    next_phase_ = Clock::time_point::max();
    if (overlay_buf_.size() != (size_t)kW * kH * 4) {
        overlay_buf_.resize((size_t)kW * kH * 4);
    }
    std::memset(overlay_buf_.data(), 0, overlay_buf_.size());
    if (rows.empty()) return;

    @autoreleasepool {
        CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
        CGBitmapInfo bi = kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst; // BGRA
        CGContextRef cg = CGBitmapContextCreate(
            overlay_buf_.data(), kW, kH, 8, kW * 4, cs, bi);
        CGColorSpaceRelease(cs);
        if (!cg) return;

        // CoreGraphics origin is bottom-left; keep standard CG coords and map y_cg = kH - y_top
        CGContextSetAllowsAntialiasing(cg, true);
        CGContextSetShouldAntialias(cg, true);
        CGContextSetAllowsFontSmoothing(cg, true);

        // Mode indicator tag at top of wheel column (subtle pill at x=1126, y_top=185)
        {
            CGFloat px = 1126.0, py_top = 182.0, pw = 108.0, ph = 28.0;
            CGRect pill = CGRectMake(px, kH - py_top - ph, pw, ph);
            draw_rounded_rect(cg, pill, 6.0);
            if (mode == "DBM") {
                CGContextSetRGBFillColor(cg, 0.08, 0.22, 0.34, 0.90);
                CGContextFillPath(cg);
                draw_rounded_rect(cg, pill, 6.0);
                CGContextSetRGBStrokeColor(cg, 0.25, 0.85, 1.00, 0.90);
            } else {
                CGContextSetRGBFillColor(cg, 0.24, 0.10, 0.34, 0.90);
                CGContextFillPath(cg);
                draw_rounded_rect(cg, pill, 6.0);
                CGContextSetRGBStrokeColor(cg, 0.78, 0.45, 1.00, 0.90);
            }
            CGContextSetLineWidth(cg, 1.5);
            CGContextStrokePath(cg);

            NSString *tagStr = [NSString stringWithUTF8String:(mode + " OVERLAY").c_str()];
            CTFontRef font = CTFontCreateWithName(CFSTR("HelveticaNeue-Bold"), 13.0, nullptr);
            CGColorRef tagWhite = CGColorCreateGenericRGB(1.0, 1.0, 1.0, 1.0);
            NSDictionary *attrs = @{
                (id)kCTFontAttributeName: (__bridge id)font,
                (id)kCTForegroundColorAttributeName: (__bridge id)tagWhite
            };
            NSAttributedString *as = [[NSAttributedString alloc] initWithString:tagStr attributes:attrs];
            CTLineRef ctLine = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)as);
            CGRect tb = CTLineGetBoundsWithOptions(ctLine, 0);
            CGFloat tx = CGRectGetMidX(pill) - tb.size.width * 0.5;
            CGFloat ty = CGRectGetMidY(pill) - tb.size.height * 0.38;
            CGContextSetTextPosition(cg, tx, ty);
            CTLineDraw(ctLine, cg);
            CFRelease(ctLine);
            CGColorRelease(tagWhite);
            CFRelease(font);
        }

        CTFontRef tierFont = CTFontCreateWithName(CFSTR("HiraginoSans-W6"), 19.0, nullptr);
        if (!tierFont) tierFont = CTFontCreateWithName(CFSTR("HelveticaNeue-Bold"), 19.0, nullptr);
        CTFontRef tierFontSmall = CTFontCreateWithName(CFSTR("HiraginoSans-W6"), 15.0, nullptr);
        if (!tierFontSmall) tierFontSmall = CTFontCreateWithName(CFSTR("HelveticaNeue-Bold"), 15.0, nullptr);

        for (const auto &r : rows) {
            CGFloat shift = r.is_highlighted ? 32.0 : 0.0;
            CGFloat yc = (CGFloat)(kH - r.y_center);

            // 1) Inset lamp slot next to the level plate (50 px row pitch).
            if (!r.lamp.empty()) {
                // Snap OCR baselines to the fixed wheel grid, not the glyph bounds.
                CGFloat slotY = kH - 50.0 * std::round(r.y_center / 50.0);
                CGRect bar = CGRectMake(r.is_highlighted ? 1188.0 : 1218.0,
                                        slotY - 24.0, 24.0, 48.0);
                draw_iidx_lamp_bar(cg, bar, r.lamp, 0);
                if (is_animated_lamp(r.lamp)) {
                    const bool fc = r.lamp == "FC" || r.lamp == "FULLCOMBO";
                    const bool failed = r.lamp == "FAILED";
                    // FAILED: six steps per 200ms. EXH: two per 133ms. FC keeps 200ms per colour.
                    LampTile tile{int(bar.origin.x) - 6, kH - int(slotY) - 25, failed ? 1 : fc ? 6 : 2, {}};
                    const int count = failed ? 6 : fc ? 3 : 2;
                    for (int p = 0; p < count; ++p) {
                        tile.phases.emplace_back(kTileW * kTileH * 4, 0);
                        auto tc = CGBitmapContextCreate(tile.phases.back().data(), kTileW, kTileH,
                                                        8, kTileW * 4, CGBitmapContextGetColorSpace(cg), bi);
                        if (!tc) { tile.phases.clear(); break; }
                        draw_iidx_lamp_bar(tc, CGRectMake(6, 1, 24, 48), r.lamp, p);
                        CGContextRelease(tc);
                    }
                    if (!tile.phases.empty()) {
                        tiles_.push_back(std::move(tile));
                        next_phase_ = Clock::time_point{};
                    }
                }
            }

            // 2) Floating Tier Badge pill flush to the left of lamp bar
            if (!r.tier.empty()) {
                CGRect pill = CGRectMake(1124.0 - shift, yc - 18.0, 86.0, 36.0);
                draw_rounded_rect(cg, pill, 7.0);
                CGContextSetRGBFillColor(cg, 0.05, 0.07, 0.13, 0.88);
                CGContextFillPath(cg);

                // Accent border colored by lamp if cleared, else cyan/purple by mode
                draw_rounded_rect(cg, pill, 7.0);
                if (!r.lamp.empty() && r.lamp != "FAILED") {
                    RgbaColor c = lamp_color(r.lamp);
                    CGContextSetRGBStrokeColor(cg, c.r, c.g, c.b, 0.92);
                } else if (mode == "DBM") {
                    CGContextSetRGBStrokeColor(cg, 0.30, 0.82, 1.00, 0.78);
                } else {
                    CGContextSetRGBStrokeColor(cg, 0.76, 0.48, 1.00, 0.78);
                }
                CGContextSetLineWidth(cg, 1.8);
                CGContextStrokePath(cg);

                NSString *tStr = [NSString stringWithUTF8String:r.tier.c_str()];
                CTFontRef useFont = (tStr.length >= 4) ? tierFontSmall : tierFont;
                CGColorRef whiteCol = CGColorCreateGenericRGB(1.0, 1.0, 1.0, 1.0);
                NSDictionary *attrs = @{
                    (id)kCTFontAttributeName: (__bridge id)useFont,
                    (id)kCTForegroundColorAttributeName: (__bridge id)whiteCol
                };
                NSAttributedString *as = [[NSAttributedString alloc] initWithString:tStr attributes:attrs];
                CTLineRef ctLine = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)as);
                CGRect tb = CTLineGetBoundsWithOptions(ctLine, 0);
                CGFloat tx = CGRectGetMidX(pill) - tb.size.width * 0.5;
                CGFloat ty = CGRectGetMidY(pill) - tb.size.height * 0.36;
                CGContextSetTextPosition(cg, tx, ty);
                CTLineDraw(ctLine, cg);
                CFRelease(ctLine);
                CGColorRelease(whiteCol);
            }
        }

        if (tierFont) CFRelease(tierFont);
        if (tierFontSmall) CFRelease(tierFontSmall);
        CGContextRelease(cg);
    }
}


bool rasterize_result_badge(std::vector<uint8_t> &bgra, int width, int height,
                            const std::string &label, bool is_dbm) {
    @autoreleasepool {
        if (width <= 0 || height <= 0 || bgra.size() != size_t(width) * height * 4) return false;
        NSString *label_ns = [NSString stringWithUTF8String:label.c_str()];
        if (!label_ns) return false;
        CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
        CGContextRef cg = CGBitmapContextCreate(bgra.data(), width, height, 8, width*4, cs,
            kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst);
        CGColorSpaceRelease(cs);
        if (!cg) return false;
        CGRect pill = CGRectMake(1, 1, width-2, height-2);
        draw_rounded_rect(cg, pill, 6);
        CGContextSetRGBFillColor(cg, .043, .063, .125, 0.96);
        CGContextFillPath(cg);
        const CGFloat r = is_dbm ? .99 : .22, g = is_dbm ? .83 : .74, b = is_dbm ? .30 : .97;
        draw_rounded_rect(cg, pill, 6);
        CGContextSetRGBStrokeColor(cg, r, g, b, 1);
        CGContextSetLineWidth(cg, 1.6);
        CGContextStrokePath(cg);
        CTFontRef font = CTFontCreateWithName(CFSTR("HiraginoSans-W6"), 18, nullptr);
        if (!font) font = CTFontCreateWithName(CFSTR("HelveticaNeue-Bold"), 18, nullptr);
        if (!font) { CGContextRelease(cg); return false; }
        CGColorRef color = CGColorCreateGenericRGB(r,g,b,1);
        NSAttributedString *attr = [[NSAttributedString alloc] initWithString:label_ns attributes:@{
            (id)kCTFontAttributeName: (__bridge id)font,
            (id)kCTForegroundColorAttributeName: (__bridge id)color
        }];
        CTLineRef raw = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)attr);
        CTLineRef trimmed = CTLineCreateTruncatedLine(raw, width-10, kCTLineTruncationEnd, nullptr);
        CTLineRef line = trimmed ? trimmed : raw;
        CGFloat a=0,d=0;
        double text_width = CTLineGetTypographicBounds(line, &a, &d, nullptr);
        CGContextSetTextPosition(cg, std::max(5.0,(width-text_width)*.5), (height-a+d)*.5);
        CTLineDraw(line,cg);
        if (trimmed) CFRelease(trimmed);
        CFRelease(raw); CGColorRelease(color); CFRelease(font); CGContextRelease(cg);
        return true;
    }
}
} // namespace iidx

#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <CoreGraphics/CoreGraphics.h>

#include "iidx_vision.hpp"
#include "lamp_rules.hpp"
#include "select_overlay.hpp"
#include "song_catalog.hpp"

#include <chrono>
#include <fstream>
#include <iostream>
#include <sstream>
#include <vector>

static bool load_image_1080p_bgra(const std::string &path, std::vector<uint8_t> &out) {
    @autoreleasepool {
        NSString *nsPath = [NSString stringWithUTF8String:path.c_str()];
        NSURL *url = [NSURL fileURLWithPath:nsPath];
        CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)url, nullptr);
        if (!src) return false;
        CGImageRef img = CGImageSourceCreateImageAtIndex(src, 0, nullptr);
        CFRelease(src);
        if (!img) return false;

        constexpr int W = 1920, H = 1080;
        out.assign((size_t)W * H * 4, 0);
        CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
        CGBitmapInfo bi = kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst; // BGRA
        CGContextRef ctx = CGBitmapContextCreate(out.data(), W, H, 8, W * 4, cs, bi);
        CGColorSpaceRelease(cs);
        if (!ctx) {
            CGImageRelease(img);
            return false;
        }
        CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
        CGContextDrawImage(ctx, CGRectMake(0, 0, W, H), img);
        CGContextRelease(ctx);
        CGImageRelease(img);
        return true;
    }
}

static bool save_composite_png(const std::string &path, const std::vector<uint8_t> &base, const std::vector<uint8_t> &ov) {
    @autoreleasepool {
        constexpr int W = 1920, H = 1080;
        std::vector<uint8_t> comp = base;
        for (size_t i = 0; i < comp.size(); i += 4) {
            uint8_t a = ov[i + 3];
            if (a == 0) continue;
            uint32_t inv = 255 - a;
            // ov is premultiplied BGRA
            comp[i + 0] = (uint8_t)std::min(255u, (uint32_t)ov[i + 0] + ((uint32_t)comp[i + 0] * inv) / 255);
            comp[i + 1] = (uint8_t)std::min(255u, (uint32_t)ov[i + 1] + ((uint32_t)comp[i + 1] * inv) / 255);
            comp[i + 2] = (uint8_t)std::min(255u, (uint32_t)ov[i + 2] + ((uint32_t)comp[i + 2] * inv) / 255);
            comp[i + 3] = 255;
        }
        CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
        CGBitmapInfo bi = kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst;
        CGContextRef ctx = CGBitmapContextCreate(comp.data(), W, H, 8, W * 4, cs, bi);
        CGColorSpaceRelease(cs);
        if (!ctx) return false;
        CGImageRef img = CGBitmapContextCreateImage(ctx);
        CGContextRelease(ctx);
        if (!img) return false;
        NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path.c_str()]];
        CGImageDestinationRef dst = CGImageDestinationCreateWithURL((__bridge CFURLRef)url, CFSTR("public.png"), 1, nullptr);
        if (!dst) { CGImageRelease(img); return false; }
        CGImageDestinationAddImage(dst, img, nullptr);
        bool ok = CGImageDestinationFinalize(dst);
        CFRelease(dst);
        CGImageRelease(img);
        return ok;
    }
}

static std::string read_file_bytes(const std::string &path) {
    std::ifstream ifs(path, std::ios::binary);
    std::ostringstream oss;
    oss << ifs.rdbuf();
    return oss.str();
}

int main(int argc, char **argv) {
    if (argc >= 3 && std::string(argv[1]) == "--test-lamp-rules") {
        std::string kind = argv[2];
        if (kind == "result" && argc >= 9) {
            bool is_failed = std::string(argv[3]) == "1";
            auto r_panel = iidx::gauge_panel_from_string(argv[4]);
            int assist_pct = std::stoi(argv[5]);
            auto p_hint = iidx::gauge_panel_from_string(argv[6]);
            int p_pct = std::stoi(argv[7]);
            std::string disp = argv[8] == std::string("-") ? "" : argv[8];
            std::cout << iidx::resolve_true_lamp(is_failed, r_panel, assist_pct, p_hint, p_pct, disp) << "\n";
            return 0;
        }
        if (kind == "fallback" && argc >= 7) {
            auto p_gauge = iidx::gauge_panel_from_string(argv[3]);
            int p_pct = std::stoi(argv[4]);
            bool reached_end = std::string(argv[5]) == "1";
            bool saw_black = std::string(argv[6]) == "1";
            std::cout << iidx::resolve_fallback_lamp(p_gauge, p_pct, reached_end, saw_black) << "\n";
            return 0;
        }
        std::cerr << "Invalid --test-lamp-rules arguments\n";
        return 1;
    }

    if (argc >= 7 && std::string(argv[1]) == "--select-test") {
        // --select-test <catalog.json> <DBR|DBM> <dbr.json> <dbm.json> <select.jpg> [out.png]
        iidx::SongCatalog catalog;
        if (!catalog.load_from_file(argv[2])) { std::cerr << "Failed catalog\n"; return 1; }
        std::string mode = argv[3];
        iidx::TierScoreStore store;
        store.load_dbr_table_json(read_file_bytes(argv[4]));
        store.load_dbm_table_json(read_file_bytes(argv[5]));
        std::vector<uint8_t> bgra;
        if (!load_image_1080p_bgra(argv[6], bgra)) { std::cerr << "Failed image\n"; return 1; }
        iidx::SelectOverlayEngine eng(catalog, store);
        // Frame 1: initial (scroll=true), Frame 2: same frame (stopped -> OCR + render)
        auto r1 = eng.process_frame(bgra.data(), 1920 * 4, mode);
        auto t0 = std::chrono::steady_clock::now();
        auto r2 = eng.process_frame(bgra.data(), 1920 * 4, mode);
        auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                      std::chrono::steady_clock::now() - t0).count();
        std::cout << "Select=" << (r2.in_select ? "YES" : "NO")
                  << " | Frame1Scroll=" << (r1.scrolling ? "YES" : "NO")
                  << " | Visible=" << (r2.overlay_visible ? "YES" : "NO")
                  << " | Rows=" << r2.matched_rows
                  << " | OCR+Render=" << ms << "ms\n";
        for (const auto &row : eng.last_rows()) {
            std::cout << "  y=" << row.y_center << (row.is_highlighted ? "*" : " ")
                      << " [" << row.difficulty << "] " << row.title
                      << " | lamp=" << (row.lamp.empty() ? "-" : row.lamp)
                      << " | tier=" << (row.tier.empty() ? "-" : row.tier) << "\n";
        }
        if (argc >= 8 && r2.overlay_visible) {
            save_composite_png(argv[7], bgra, eng.overlay_bgra());
            std::cout << "Saved composite: " << argv[7] << "\n";
        }
        return 0;
    }

    if (argc < 3) {
        std::cerr << "Usage: test_iidx_vision <iidx_database.json> <image1.png|jpg|bmp> [image2 ...]\n";
        return 1;
    }

    iidx::SongCatalog catalog;
    if (!catalog.load_from_file(argv[1])) {
        std::cerr << "Failed to load catalog: " << argv[1] << "\n";
        return 1;
    }
    std::cout << "Loaded " << catalog.size() << " songs.\n";

    iidx::IidxStreamTracker tracker(catalog);
    for (int i = 2; i < argc; ++i) {
        std::vector<uint8_t> bgra;
        if (!load_image_1080p_bgra(argv[i], bgra)) {
            std::cerr << "Failed to load image: " << argv[i] << "\n";
            continue;
        }
        auto t0 = std::chrono::steady_clock::now();
        bool has_graph_2p = iidx::IidxStreamTracker::detect_graph_info_bar(bgra.data(), 1920 * 4, "2P");
        auto out = tracker.process_frame(bgra.data(), 1920, 1080, 1920 * 4, "AUTO");
        auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                      std::chrono::steady_clock::now() - t0).count();

        std::cout << "\n=== " << argv[i] << " (" << ms << " ms) ===\n";
        std::cout << "State: " << out.state << " | Summary: " << out.status_summary
                  << " | DP Graph Bar(2P): " << (has_graph_2p ? "YES" : "NO") << "\n";
        if (out.debug_result) {
            const auto &e = *out.debug_result;
            std::cout << "RESULT debug: " << e.reason << " [" << e.side << "] raw EX/PG/GR/GD/BD/PR="
                      << e.raw.ex << "/" << e.raw.pg << "/" << e.raw.gr << "/" << e.raw.gd << "/"
                      << e.raw.bd << "/" << e.raw.pr << " rejected_rows=" << e.rejected_rows << "\n";
        }
        if (out.new_score) {
            std::cout << "JSON: " << out.new_score->to_json(1) << "\n";
        }
    }
    return 0;
}

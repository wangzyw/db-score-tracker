#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <CoreGraphics/CoreGraphics.h>

#include "iidx_vision.hpp"
#include "song_catalog.hpp"

#include <chrono>
#include <iostream>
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

int main(int argc, char **argv) {
    if (argc < 3) {
        std::cerr << "Usage: test_iidx_vision <iidx_database.json> <image1.png|jpg> [image2 ...]\n";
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
        if (out.new_score) {
            std::cout << "JSON: " << out.new_score->to_json(1) << "\n";
        }
    }
    return 0;
}

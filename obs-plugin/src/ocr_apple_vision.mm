#import <Foundation/Foundation.h>
#import <Vision/Vision.h>
#import <CoreGraphics/CoreGraphics.h>

#include "ocr_engine.hpp"
#include <sstream>

namespace iidx {

std::vector<OcrLine> ocr_recognize_bgra(
    const uint8_t *bgra,
    int width,
    int height,
    int stride_bytes,
    bool include_japanese) {
    std::vector<OcrLine> out;
    if (!bgra || width <= 0 || height <= 0 || stride_bytes < width * 4) {
        return out;
    }

    @autoreleasepool {
        CGColorSpaceRef colorSpace = CGColorSpaceCreateDeviceRGB();
        CGBitmapInfo bitmapInfo = kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst; // BGRA
        CGDataProviderRef provider = CGDataProviderCreateWithData(
            nullptr, bgra, (size_t)stride_bytes * (size_t)height, nullptr);
        CGImageRef cgImg = CGImageCreate(
            (size_t)width,
            (size_t)height,
            8,
            32,
            (size_t)stride_bytes,
            colorSpace,
            bitmapInfo,
            provider,
            nullptr,
            false,
            kCGRenderingIntentDefault);
        CGDataProviderRelease(provider);
        CGColorSpaceRelease(colorSpace);

        if (!cgImg) {
            return out;
        }

        VNRecognizeTextRequest *req = [[VNRecognizeTextRequest alloc] init];
        req.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
        req.usesLanguageCorrection = NO;
        if (include_japanese) {
            req.recognitionLanguages = @[ @"ja-JP", @"en-US" ];
        } else {
            req.recognitionLanguages = @[ @"en-US" ];
        }

        NSError *err = nil;
        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:cgImg options:@{}];
        BOOL ok = [handler performRequests:@[ req ] error:&err];
        CGImageRelease(cgImg);

        if (!ok || err != nil) {
            return out;
        }

        for (VNRecognizedTextObservation *obs in req.results) {
            VNRecognizedText *top = [[obs topCandidates:1] firstObject];
            if (!top || top.string.length == 0) continue;
            OcrLine line;
            line.text = std::string([top.string UTF8String]);
            line.confidence = top.confidence;
            CGRect bb = obs.boundingBox;
            line.y_center = (float)(1.0 - (bb.origin.y + bb.size.height * 0.5));
            line.x_min = (float)bb.origin.x;
            out.push_back(std::move(line));
        }
    }

    return out;
}

std::string ocr_join_lines(const std::vector<OcrLine> &lines) {
    std::ostringstream oss;
    for (size_t i = 0; i < lines.size(); ++i) {
        if (i > 0) oss << "\n";
        oss << lines[i].text;
    }
    return oss.str();
}

} // namespace iidx

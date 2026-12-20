#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace iidx {

struct OcrLine {
    std::string text;
    float confidence = 0.0f;
    float y_center = 0.5f; // normalized 0.0 (top) .. 1.0 (bottom)
    float x_min = 0.0f;    // normalized 0.0 (left) .. 1.0 (right)
};

// Cross-platform OCR interface.
// macOS: implemented via Apple Vision (VNRecognizeTextRequest) in ocr_apple_vision.mm
// Windows (future): WinRT Windows.Media.Ocr or ONNX Runtime
std::vector<OcrLine> ocr_recognize_bgra(
    const uint8_t *bgra,
    int width,
    int height,
    int stride_bytes,
    bool include_japanese = true);

std::string ocr_join_lines(const std::vector<OcrLine> &lines);

} // namespace iidx

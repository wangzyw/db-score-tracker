# IIDXDOG Native OBS Studio Plugin (C++17 + Apple Vision)

A zero-WebSocket, zero-Python, zero-Tesseract native OBS Studio plugin for automatic beatmania IIDX BATTLE (`DBR` / `DBM`) score tracking to `https://iidx.dog`.

## Why Native C++?
- **Direct OBS Video Tap** (`obs_add_raw_video_callback`, `1920×1080 BGRA`): Zero WebSocket setup, zero browser dock caching issues, works across all scenes automatically.
- **Native Apple Vision Neural Engine (`VNRecognizeTextRequest`)**: ~15–30ms hardware-accelerated Japanese + English OCR on macOS with far higher accuracy than browser Tesseract.js.
- **Zero External Dependencies**: Pure C++17 7-segment & 11×11 bitmap decoders, HSV `GRAPH INFORMATION` orange-bar DB/DP detector, EASY(80%)/ASSIST(60%) gauge analyzer, and native `NSURLSession` HTTP push.

## Build & Install (macOS arm64 / OBS 33+)

```bash
cd obs-plugin
chmod +x build_macos.sh
./build_macos.sh --install
```

Then restart **OBS Studio**:
1. In any scene, click **`+` (Add Source)** → select **`IIDXDOG 自动推分器 (Native C++ / Apple Vision)`**.
2. Fill in your **`User ID`** and **`个人 API Token`** (from `https://iidx.dog` → `Data → OBS 插件推分`).
3. Done — every BATTLE (`DBR` / `DBM`) result is automatically recognized and pushed to `iidx.dog`. Check `OBS → Help → Log Files → View Current Log` (filter `[IIDXDOG]`) to see live logs.

## Standalone CLI Verification

```bash
./build/test_iidx_vision ../server/static/ocr/iidx_database.json path/to/result_1080p.png
```

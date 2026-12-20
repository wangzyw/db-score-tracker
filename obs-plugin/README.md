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

### Result recognition evidence

An unreadable or inconsistent DP BATTLE result, including a numeral-shaped component that the
digit decoder cannot classify, can leave a local **manual review** bundle. Each bundle pairs the
full-resolution tracker frame (`result-<timestamp>-<sequence>.bmp`, lossless 1920×1080 BGRA, no crops) with a same-name `.json` sidecar (UTC time, recognition warning, observed title/mode
when available, and raw numbers; null means unread). The first usable suspect frame in a result
episode is kept so a quick exit cannot erase it. Ordinary PLAY/SELECT frames are not archived.
Debug Mode defaults on, with a **Session Retain** value of 5. One session means a whole
OBS plugin load-to-stop run (including runs with no screenshots); the writer drains at shutdown
and then applies the configured limit. Zero/negative means never clean. Multiple sources share
the session: debug-off sources don't capture or authorize cleanup, the largest positive limit
wins, and any debug-on source opting out protects all sessions for that run. Older archives are not migrated; original nested captures inside a session still participate in
normal session retention. Legacy archives outside a session and unrelated files are left alone.

**Add Difficulty Overlay** defaults on. If the song, chart and DBR/DBM mode have a matching table
tier, a small photo-style tier badge appears beside the title in the saved BMP only. In that
case the JSON locates the badge rectangle and the same-name `.bgra` sidecar holds its exact
unannotated pixels (packed top-down BGRA) so the full raw input can be reconstructed without a
second screenshot. **Screenshot on Successful Recognition** is off by default. If enabled,
a valid RESULT is captured before the upload attempt; a prior suspect capture is never replaced.

- macOS: `~/Library/Application Support/iidx-dog-tracker/debug/results/`
- Windows: `%LOCALAPPDATA%\iidx-dog-tracker\debug\results\`

These bundles never upload footage or submit a score. Existing verified-score handling is unchanged;
a stored result can also have a debug bundle if a secondary judge count was questionable.
Review the screenshot before manually backfilling anything. On macOS, the offline
`build/test_iidx_vision <catalog.json> <result-….bmp>` verifier can read the screenshot without OBS.

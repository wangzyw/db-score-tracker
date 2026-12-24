# IIDX.DOG — beatmania IIDX DBR / DBM Score Tracker & OCR Scanner

A lightweight, self-hosted web application and live-stream recognition suite built specifically for **beatmania IIDX BATTLE mode (`DBR` / `DBM`)** players.

Live site: **https://iidx.dog**

---

## Features

- **DBR & DBM Difficulty Tables**
  - Full tier tables with per-chapter / per-tier clear rate breakdowns, lamp filtering, search, community tier voting, and Bingo export.
  - Pre-compressed in-memory API caching with automatic SQLite `mtime` invalidation.
- **Browser-Local Photo OCR (Zero Cloud CPU Load)**
  - Runs directly on the user's device (iOS Chrome/Safari, Android, macOS, Windows) via HTML5 Canvas + learned 12×16 arcade digit bitmap templates + Tesseract.js WASM.
  - Extracts song title, difficulty, EX score, PGREAT/GREAT/GOOD/BAD/POOR, FAST/SLOW, COMBO BREAK, MISS COUNT, `USE OPTION` (`BATTLE`, `RAN/RAN` / `OFF/MIR`, `A-SCR`), and gauge-based true clear lamp (`E-CLEAR` / `H-CLEAR` / `EXH-CLEAR` / `FAILED`).
  - Enforces mathematical invariants (`EX = 2 × PG + GR`, `FAST + SLOW = GR + GD`, `CB ≤ BD + PR`).
- **Pluggable Python OCR Engine (`ocr_asset/`)**
  - Unified OCR interface with automatic backend selection:
    - **Apple Vision** (`VNRecognizeTextRequest`) on macOS
    - **RapidOCR** (`rapidocr-onnxruntime`) on Linux / Windows
  - Two-stage SIFT perspective alignment onto a canonical `1920×1080` canvas (`canvas/result_template_1920x1080.png`) + deterministic 7-segment scoreboard decoding.
- **Live Stream State Machine (`stream_detect/` & `core_engine/`)**
  - Tracks `DECIDE → PLAY → RESULT` transitions from 1080p arcade streams, strictly filters out non-BATTLE plays, reconciles end-of-play vs result judgments, and pushes verified DBR/DBM scores directly to `/api/scores`.
  - Unified score upsert (`core_engine/score_upsert.py`) guarantees 1 row per `(user, song, difficulty, battle_type)` while preserving the highest EX score detail and best clear lamp.

---

## Project Structure

```text
.
├── server/                 # FastAPI backend & static web frontend
│   ├── main.py             # REST API, pre-gzipped table cache, score upsert
│   └── static/             # SPA frontend (index.html, app.js, local-recognition.js, obs_overlay.html)
├── core_engine/            # Photo parser, live stream tracker, score upsert, VOD scanner
├── ocr_asset/              # Unified OCR package
│   ├── engine.py           # Auto-selecting OCR dispatcher (IIDX_OCR_ENGINE=auto|apple_vision|rapidocr)
│   ├── engines/            # Pluggable backends (AppleVisionEngine, RapidOCREngine)
│   └── regions/            # Canonical ROI layout & two-stage SIFT photo aligner
├── stream_detect/          # 1080p screen classifier & DECIDE / PLAY / RESULT pixel decoders
├── canvas/                 # Canonical 1920x1080 result template & 1P/2P coordinate scaling
├── data/                   # Song catalog, DBR/DBM difficulty JSONs & DB builder scripts
└── tests/                  # Unit tests
```

---

## Setup & Installation

Large third-party browser OCR binaries (`server/static/vendor/tesseract/`, `server/static/ocr/lang/`) and runtime SQLite databases/uploads are excluded via `.gitignore`.

### 1. Python Backend Dependencies

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install fastapi uvicorn python-multipart opencv-python-headless numpy yt-dlp

# Optional: enable cross-platform RapidOCR backend on Linux/Windows
# (macOS automatically uses native Apple Vision)
pip install rapidocr-onnxruntime
```

### 2. Download Browser-Local OCR Assets (Tesseract.js WASM + Models)

```bash
mkdir -p server/static/vendor/tesseract/core server/static/ocr/lang

# Tesseract.js 6.0.1 runtime & compatible v6 WASM cores (current deployed runtime)
curl -L https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js -o server/static/vendor/tesseract/tesseract.min.js
curl -L https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js -o server/static/vendor/tesseract/worker.min.js
curl -L https://cdn.jsdelivr.net/npm/tesseract.js-core@6/tesseract-core-simd-lstm.wasm.js -o server/static/vendor/tesseract/core/tesseract-core-simd-lstm.wasm.js
curl -L https://cdn.jsdelivr.net/npm/tesseract.js-core@6/tesseract-core-simd-lstm.wasm -o server/static/vendor/tesseract/core/tesseract-core-simd-lstm.wasm
curl -L https://cdn.jsdelivr.net/npm/tesseract.js-core@6/tesseract-core-lstm.wasm.js -o server/static/vendor/tesseract/core/tesseract-core-lstm.wasm.js
curl -L https://cdn.jsdelivr.net/npm/tesseract.js-core@6/tesseract-core-lstm.wasm -o server/static/vendor/tesseract/core/tesseract-core-lstm.wasm

# Enable cancellation of failed/stalled browser Worker initialization
python3 server/patch_tesseract_worker.py

# English & Japanese fast traineddata models
curl -L https://tessdata.projectnaptha.com/4.0.0_fast/eng.traineddata.gz -o server/static/ocr/lang/eng.traineddata.gz
curl -L https://tessdata.projectnaptha.com/4.0.0_fast/jpn.traineddata.gz -o server/static/ocr/lang/jpn.traineddata.gz
```

### 3. Initialize the SQLite Database

```bash
python3 data/build_database.py
python3 data/import_dbr_difficulty.py
python3 data/import_dbm_difficulty.py
```

### 4. Run the Server

```bash
uvicorn server.main:app --host 0.0.0.0 --port 8080
```

Open **`http://localhost:8080`** in your browser. For mobile live camera scanning (`getUserMedia`), serve behind HTTPS (e.g., Caddy reverse proxy with automatic Let's Encrypt TLS).

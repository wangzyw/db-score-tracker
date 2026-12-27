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
- **OBS recognition**
  - The [native OBS plugin](obs-plugin/README.md) and browser dock (`/obs-dock`) recognize plays locally and submit results to `/api/scores`. Use one uploader at a time.
  - The server authenticates clients and preserves best-score details and the best clear lamp.

### Migration from Python recognition

The server-side Python recognizer, VOD scanning, live state overlays and downloadable Python OBS script have been retired. Use the native plugin or browser dock for live uploads and the web scanner for result photos. There is no replacement for server-side VOD scans or live event polling. Previously saved scores remain available. Stop old watcher scripts before switching uploaders.

---

## Project Structure

```text
.
├── server/                 # FastAPI backend & static web frontend
│   ├── main.py             # REST API, pre-gzipped table cache, score upsert
│   └── static/             # Browser OCR, OBS dock, tables and score dashboard
├── core_engine/            # Score input, persistence, projections and lamp rules
├── obs-plugin/             # Native OBS recognition and automatic uploads
├── ios-ar-overlay/         # iOS camera overlay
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
pip install fastapi uvicorn python-multipart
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

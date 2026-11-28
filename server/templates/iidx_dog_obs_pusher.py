#!/usr/bin/env python3
"""
IIDXDOG — Standalone OBS Studio Auto-Pusher Plugin
===================================================
Captures your beatmania IIDX 1080p Result screen directly from OBS Studio
(via built-in OBS WebSocket v5), decodes BATTLE (DBR/DBM) scores locally on
your PC/Mac, and pushes verified results to https://iidx.dog automatically.

Pre-configured for:
  DJ NAME : __DJ_NAME__
  USER ID : __USER_ID__

Quick Start:
  1. In OBS Studio (v28+), open Tools -> WebSocket Server Settings -> Enable WebSocket Server.
  2. Install dependencies:
       pip install obsws-python opencv-python numpy
       # On Windows/Linux, also install RapidOCR (macOS uses native Apple Vision if pyobjc-framework-Vision is installed):
       pip install rapidocr-onnxruntime
  3. Run:
       python3 iidx_dog_obs_pusher.py
     (Optional flags: --source "Capture Card" --password "obs_pw" --port 4455 --interval 1.5)
"""

import argparse
import base64
import difflib
import json
import os
import re
import sys
import time
import unicodedata
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np

# =========================================================================
# PRE-FILLED ACCOUNT CONFIGURATION (Personalized from https://iidx.dog)
# =========================================================================
SERVER_URL = "__SERVER_URL__"
USER_ID = __USER_ID__
DJ_NAME = "__DJ_NAME__"
API_TOKEN = "__API_TOKEN__"
CATALOG_CACHE_PATH = os.path.expanduser("~/.iidx_dog_catalog.json")

# =========================================================================
# OCR BACKEND (Apple Vision on macOS -> RapidOCR fallback on Windows/Linux)
# =========================================================================
_OCR_ENGINE = None
_OCR_KIND = "none"

try:
    import objc  # type: ignore
    from Foundation import NSData  # type: ignore

    objc.loadBundle("Vision", globals(), bundle_path="/System/Library/Frameworks/Vision.framework")
    _OCR_KIND = "apple_vision"
except Exception:
    try:
        from rapidocr_onnxruntime import RapidOCR  # type: ignore

        _OCR_ENGINE = RapidOCR()
        _OCR_KIND = "rapidocr"
    except Exception:
        _OCR_KIND = "none"


def ocr_lines(crop: np.ndarray, langs: Optional[List[str]] = None) -> List[str]:
    if crop is None or crop.size == 0 or _OCR_KIND == "none":
        return []
    h, w = crop.shape[:2]
    if h <= 26:
        crop = cv2.copyMakeBorder(crop, 8, 8, 8, 8, cv2.BORDER_CONSTANT, value=[0, 0, 0])
        h, w = crop.shape[:2]
    if h < 44 or w < 90:
        f = max(2, int(64 / max(1, h)))
        crop = cv2.resize(crop, (w * f, h * f), interpolation=cv2.INTER_CUBIC)

    if _OCR_KIND == "apple_vision":
        ok, buf = cv2.imencode(".png", crop)
        if not ok:
            return []
        ns_data = NSData.dataWithBytes_length_(buf.tobytes(), len(buf))
        req = VNRecognizeTextRequest.alloc().init()  # noqa: F821
        req.setRecognitionLevel_(0)
        req.setUsesLanguageCorrection_(False)
        req.setRecognitionLanguages_(langs or ["ja-JP", "en-US"])
        handler = VNImageRequestHandler.alloc().initWithData_options_(ns_data, None)  # noqa: F821
        handler.performRequests_error_([req], None)
        out = []
        for obs in req.results() or []:
            cands = obs.topCandidates_(1)
            if cands:
                txt = cands[0].string().strip()
                if txt:
                    out.append(txt)
        return out

    if _OCR_KIND == "rapidocr" and _OCR_ENGINE is not None:
        try:
            res, _ = _OCR_ENGINE(crop, use_det=True, use_cls=False, use_rec=True)
            return [str(item[1]).strip() for item in (res or []) if item and len(item) >= 2 and str(item[1]).strip()]
        except Exception:
            return []
    return []


# =========================================================================
# 1920x1080 RESULT SCREEN DETERMINISTIC 7-SEGMENT & GAUGE DECODERS
# =========================================================================
# Boxes in [x, y_from_bottom, w, h] on canonical 1920x1080 2P scoreboard
BOX_SCORE = [1705, 498, 164, 37]
BOX_PG = [1721, 274, 134, 21]
BOX_GR = [1721, 246, 134, 21]
BOX_GD = [1721, 218, 134, 21]
BOX_BD = [1721, 190, 134, 21]
BOX_PR = [1721, 163, 134, 21]
BOX_FAST = [1433, 87, 83, 15]
BOX_SLOW = [1433, 71, 83, 15]
BOX_CB = [1749, 78, 150, 25]
BOX_CLEAR = [1704, 637, 164, 30]

SEG_MAP = {
    (True, True, True, True, True, True, False): 0,
    (False, True, True, False, False, False, False): 1,
    (True, True, False, True, True, False, True): 2,
    (True, True, True, True, False, False, True): 3,
    (False, True, True, False, False, True, True): 4,
    (True, False, True, True, False, True, True): 5,
    (True, False, True, True, True, True, True): 6,
    (True, True, True, False, False, False, False): 7,
    (True, True, True, False, False, True, False): 7,
    (True, True, True, True, True, True, True): 8,
    (True, True, True, True, False, True, True): 9,
    (True, True, True, False, False, True, True): 9,
}


def crop_bottom_left(img: np.ndarray, box: List[int]) -> np.ndarray:
    h, w = img.shape[:2]
    x, yb, bw, bh = box
    y1 = max(0, h - yb - bh)
    y2 = min(h, h - yb)
    x1 = max(0, x)
    x2 = min(w, x + bw)
    return img[y1:y2, x1:x2]


def decode_7seg(crop: np.ndarray, is_cyan: bool = False, is_judge: bool = False) -> Optional[int]:
    if crop is None or crop.size == 0:
        return None
    if is_cyan:
        mask = ((crop[:, :, 0] > 165) & (crop[:, :, 1] > 155)).astype(np.uint8) * 255
    elif is_judge:
        mask = (np.min(crop, axis=2) > 180).astype(np.uint8) * 255
    else:
        gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
        th = 110 if gray.mean() > 50 else 60
        _, mask = cv2.threshold(gray, th, 255, cv2.THRESH_BINARY)

    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    min_h = max(7, int(crop.shape[0] * 0.45))
    max_h = int(crop.shape[0] * 0.96)
    boxes = [cv2.boundingRect(c) for c in contours if min_h <= cv2.boundingRect(c)[3] <= max_h and cv2.boundingRect(c)[2] >= 3]
    if is_judge:
        boxes = [b for b in boxes if b[0] >= 12 and b[2] <= 32]
    elif is_cyan:
        boxes = [b for b in boxes if b[0] >= 5 and b[2] <= 38]
    if not boxes:
        return None
    boxes.sort(key=lambda b: b[0])

    digits = []
    for bx, by, bw, bh in boxes:
        if bw / float(bh) < 0.36:
            digits.append("1")
            continue
        roi = mask[by : by + bh, bx : bx + bw]
        rh, rw = roi.shape
        segs = (
            roi[0 : max(2, rh // 4), rw // 4 : 3 * rw // 4].mean() > 60,
            roi[rh // 8 : rh // 2, rw // 2 :].mean() > 60,
            roi[rh // 2 : 7 * rh // 8, rw // 2 :].mean() > 60,
            roi[3 * rh // 4 :, rw // 4 : 3 * rw // 4].mean() > 60,
            roi[rh // 2 : 7 * rh // 8, : rw // 2].mean() > 60,
            roi[rh // 8 : rh // 2, : rw // 2].mean() > 60,
            roi[int(rh * 0.38) : int(rh * 0.62), rw // 4 : 3 * rw // 4].mean() > 60,
        )
        d = SEG_MAP.get(segs)
        if d is not None:
            digits.append(str(d))
    return int("".join(digits)) if digits else None


def classify_difficulty_color(img: np.ndarray) -> str:
    # Bottom difficulty badge on 1920x1080 result screen
    crop = img[1015:1058, 595:760]
    if crop.size == 0:
        return "ANOTHER"
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    sat_mask = (hsv[:, :, 1] > 90) & (hsv[:, :, 2] > 90)
    if np.count_nonzero(sat_mask) < 20:
        return "ANOTHER"
    hues = hsv[:, :, 0][sat_mask]
    med = float(np.median(hues))
    if med < 12 or med >= 165:
        return "ANOTHER"
    if 15 <= med <= 38:
        return "HYPER"
    if 40 <= med <= 82:
        return "BEGINNER"
    if 88 <= med <= 128:
        return "NORMAL"
    if 130 <= med <= 164:
        return "LEGGENDARIA"
    return "ANOTHER"


def detect_true_lamp(img: np.ndarray, displayed_text: str) -> Tuple[str, str]:
    up = displayed_text.upper()
    if "FAILED" in up or "FAIL" in up:
        return "FAILED", "FAILED"
    if "FULL" in up or "COMBO" in up:
        return "F-COMBO", "F-COMBO"

    # Inspect 2P result gauge box (top-right)
    gauge = img[95:315, 1220:1875]
    if gauge.size == 0:
        return "A-CLEAR", "E-CLEAR"
    hsv = cv2.cvtColor(gauge, cv2.COLOR_BGR2HSV)
    # Yellow (EX-HARD), Red (HARD), Green/Teal (EASY)
    yellow_px = int(np.count_nonzero((hsv[:, :, 0] >= 18) & (hsv[:, :, 0] <= 34) & (hsv[:, :, 1] > 120) & (hsv[:, :, 2] > 130)))
    green_px = int(np.count_nonzero((hsv[:, :, 0] >= 36) & (hsv[:, :, 0] <= 95) & (hsv[:, :, 1] > 80) & (hsv[:, :, 2] > 70)))
    red_px = int(np.count_nonzero(((hsv[:, :, 0] <= 10) | (hsv[:, :, 0] >= 170)) & (hsv[:, :, 1] > 110) & (hsv[:, :, 2] > 80)))

    if yellow_px > 2500:
        return ("A-CLEAR" if "A-CLEAR" in up else "EXH-CLEAR"), "EXH-CLEAR"
    if green_px > 12000:
        return ("A-CLEAR" if "A-CLEAR" in up else "E-CLEAR"), "E-CLEAR"
    if red_px > 18000 and green_px < 4000:
        return ("A-CLEAR" if "A-CLEAR" in up else "H-CLEAR"), "H-CLEAR"
    return "A-CLEAR", "E-CLEAR"


# =========================================================================
# SONG CATALOG LOADER & MATCHER (Fetched automatically from https://iidx.dog)
# =========================================================================
def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKC", s or "").lower()
    return re.sub(r"[^a-z0-9\u3040-\u30ff\u4e00-\u9fff]", "", s)


def load_song_catalog() -> List[Dict[str, Any]]:
    if not os.path.exists(CATALOG_CACHE_PATH) or (time.time() - os.path.getmtime(CATALOG_CACHE_PATH) > 86400 * 7):
        url = SERVER_URL.rstrip("/") + "/ocr/iidx_database.json"
        print(f"Downloading song catalog from {url} ...")
        req = urllib.request.Request(url, headers={"User-Agent": "IIDXDOG-OBS-Pusher/1.0"})
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read()
        with open(CATALOG_CACHE_PATH, "wb") as f:
            f.write(raw)
    with open(CATALOG_CACHE_PATH, "r", encoding="utf-8") as f:
        data = json.load(f)
    for item in data:
        item["_norm"] = _norm(item.get("full_title") or item.get("title") or "")
    return data


def match_song(raw_title: str, catalog: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    q = _norm(raw_title)
    if not q:
        return None
    for s in catalog:
        if s["_norm"] == q:
            return s
    if len(q) >= 3:
        best, best_ratio = None, 0.0
        for s in catalog:
            cand = s["_norm"]
            if not cand:
                continue
            r = difflib.SequenceMatcher(None, q, cand).ratio()
            if r > best_ratio:
                best_ratio, best = r, s
        if best and best_ratio >= 0.72:
            return best
    return None


def push_score(payload: Dict[str, Any]) -> bool:
    url = SERVER_URL.rstrip("/") + "/api/scores"
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {API_TOKEN}",
    }
    try:
        req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=10) as resp:
            res = json.loads(resp.read().decode("utf-8"))
            return bool(res.get("success"))
    except Exception as e:
        print(f"[{time.strftime('%H:%M:%S')}] Push failed: {e}", flush=True)
        return False


def main():
    parser = argparse.ArgumentParser(description="IIDXDOG OBS Studio Auto-Pusher")
    parser.add_argument("--source", default="", help="OBS Source name (leave blank to auto-use active scene)")
    parser.add_argument("--host", default="127.0.0.1", help="OBS WebSocket host (default 127.0.0.1)")
    parser.add_argument("--port", type=int, default=4455, help="OBS WebSocket port (default 4455)")
    parser.add_argument("--password", default="", help="OBS WebSocket password (if enabled)")
    parser.add_argument("--interval", type=float, default=1.5, help="Frame check interval in seconds")
    args = parser.parse_args()

    try:
        import obsws_python as obs  # type: ignore
    except ImportError:
        print("Missing dependency: obsws-python. Install with:\n  pip install obsws-python opencv-python numpy rapidocr-onnxruntime")
        sys.exit(1)

    if _OCR_KIND == "none":
        print("No local OCR backend found! Install RapidOCR:\n  pip install rapidocr-onnxruntime")
        sys.exit(1)

    print("==================================================")
    print(f"IIDXDOG OBS Auto-Pusher | DJ {DJ_NAME} (user_id={USER_ID})")
    print(f"Server : {SERVER_URL}")
    print(f"OCR    : {_OCR_KIND}")
    print(f"OBS WS : ws://{args.host}:{args.port}")
    print("==================================================")

    catalog = load_song_catalog()
    print(f"Loaded {len(catalog)} songs from catalog.")

    client = obs.ReqClient(host=args.host, port=args.port, password=args.password, timeout=5)
    ver = client.get_version()
    print(f"Connected to OBS Studio {ver.obs_version} (WS {ver.obs_web_socket_version}). Waiting for BATTLE Result screen...")

    last_pushed_sig = None

    while True:
        try:
            src_name = args.source
            if not src_name:
                src_name = client.get_current_program_scene().current_program_scene_name

            shot = client.get_source_screenshot(src_name, "jpg", 1920, 1080, 85)
            b64 = shot.image_data.split(",", 1)[-1]
            frame = cv2.imdecode(np.frombuffer(base64.b64decode(b64), dtype=np.uint8), cv2.IMREAD_COLOR)
            if frame is None:
                time.sleep(args.interval)
                continue
            if frame.shape[1] != 1920 or frame.shape[0] != 1080:
                frame = cv2.resize(frame, (1920, 1080), interpolation=cv2.INTER_AREA)

            # 1. Quick Result screen check via top header + USE OPTION bar
            top_txt = " ".join(ocr_lines(frame[40:105, 520:1120], ["en-US"])).upper()
            if "RESULT" not in top_txt:
                time.sleep(args.interval)
                continue

            opt_txt = " ".join(ocr_lines(frame[325:365, 1480:1885], ["en-US"])).upper()
            opt_alnum = re.sub(r"[^A-Z0-9]", "", opt_txt)
            if "BATTLE" not in opt_alnum and "RANRAN" not in opt_alnum and "OFFMIR" not in opt_alnum and "MIROFF" not in opt_alnum:
                # Non-battle (Normal DP/SP) -> strictly ignore
                time.sleep(args.interval)
                continue

            b_type = "DBR" if ("RAN" in opt_alnum) else "DBM"
            m_type = "RAN/RAN" if b_type == "DBR" else ("MIR/OFF" if "MIROFF" in opt_alnum else "OFF/MIR")
            has_ascr = ("ASCR" in opt_alnum) or ("AUTOSCR" in opt_alnum)

            # 2. Deterministic 7-segment score & judge decode
            ex = decode_7seg(crop_bottom_left(frame, BOX_SCORE), is_cyan=True)
            pg = decode_7seg(crop_bottom_left(frame, BOX_PG), is_judge=True)
            gr = decode_7seg(crop_bottom_left(frame, BOX_GR), is_judge=True)
            gd = decode_7seg(crop_bottom_left(frame, BOX_GD), is_judge=True)
            bd = decode_7seg(crop_bottom_left(frame, BOX_BD), is_judge=True)
            pr = decode_7seg(crop_bottom_left(frame, BOX_PR), is_judge=True)
            fa = decode_7seg(crop_bottom_left(frame, BOX_FAST))
            sl = decode_7seg(crop_bottom_left(frame, BOX_SLOW))
            cb = decode_7seg(crop_bottom_left(frame, BOX_CB), is_judge=True)

            if ex is None and pg is not None and gr is not None:
                ex = pg * 2 + gr
            if not ex or ex < 50:
                time.sleep(args.interval)
                continue

            # 3. Song title, difficulty & clear lamp
            title_txt = " ".join(ocr_lines(frame[945:995, 570:1340], ["ja-JP", "en-US"]))
            song = match_song(title_txt, catalog)
            if not song:
                time.sleep(args.interval)
                continue

            diff = classify_difficulty_color(frame)
            clr_txt = " ".join(ocr_lines(crop_bottom_left(frame, BOX_CLEAR), ["en-US"]))
            disp_lamp, true_lamp = detect_true_lamp(frame, clr_txt)

            sig = (song["key"], diff, b_type, ex, true_lamp, pg, gr, gd, bd, pr, fa, sl, cb)
            if sig == last_pushed_sig:
                time.sleep(args.interval)
                continue

            mc = (bd + pr) if (bd is not None and pr is not None) else None
            payload = {
                "song_key": song["key"],
                "user_id": USER_ID,
                "style": "DP",
                "difficulty": diff,
                "battle_type": b_type,
                "mirror_type": m_type,
                "mirror_desc": opt_txt,
                "has_ascr": has_ascr,
                "displayed_lamp": disp_lamp,
                "true_lamp": true_lamp,
                "clear_lamp": true_lamp,
                "lamp_reason": "OBS Auto-Pusher",
                "dj_level": "B",
                "score": int(ex),
                "miss_count": mc,
                "pgreat": pg,
                "great": gr,
                "good": gd,
                "bad": bd,
                "poor": pr,
                "fast": fa,
                "slow": sl,
                "combo_break": cb,
                "source": "streaming",
            }
            if push_score(payload):
                last_pushed_sig = sig
                print(
                    f"[{time.strftime('%H:%M:%S')}] Pushed: {song.get('title')} [{b_type} {diff}] "
                    f"EX {ex} ({true_lamp}) | PG {pg} GR {gr} GD {gd} BD {bd} PR {pr}",
                    flush=True,
                )

            time.sleep(args.interval)
        except KeyboardInterrupt:
            print("\nStopped OBS Auto-Pusher.")
            break
        except Exception as e:
            print(f"[{time.strftime('%H:%M:%S')}] Loop warning: {e}", flush=True)
            time.sleep(3)


if __name__ == "__main__":
    main()

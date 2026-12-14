/**
 * IIDXDOG 1080p Direct-Capture OBS Stream Engine (Zero-Install Browser Dock)
 *
 * Ports the exact 1920x1080 direct-capture pipeline to the browser:
 *  - OBS WebSocket v5 client (WebCrypto SHA-256 auth + GetSourceScreenshot)
 *  - IDLE -> PLAY -> RESULT state machine with live PLAY gauge tracking (EXH / HARD / EASY / ASSIST)
 *  - Pixel-exact 1920x1080 7-segment decoder for EX / PG / GR / GD / BD / PR / FAST / SLOW / CB
 *  - Local Tesseract.js (eng + jpn) ONLY for song banner & USE OPTION on unique RESULT frames
 *  - Lightweight JSON auto-push to /api/scores
 */
(() => {
  const REF_W = 1920;
  const REF_H = 1080;

  // 1920x1080 bottom-left coordinate boxes (reference_side = "2P")
  const BOXES = {
    PLAY_GAUGEPERCENT: [902, 217, 98, 33],
    PLAY_GAUGE:        [729, 170, 459, 34],
    PLAY_EXSCORE:      [464, 144, 150, 31],
    PLAY_SONGTITLE:    [1541, 1000, 369, 31],
    PLAY_ARTIST:       [1541, 980, 369, 19],
    PLAY_DIFFICULTY:   [1668, 890, 197, 52],
    PLAY_HEADER:       [1541, 975, 369, 60],
    PLAY_GRAPH_HEADER: [90, 1045, 240, 30],
    PLAY_GRAPH_MYBEST: [140, 195, 250, 35],
    PLAY_PGREAT:       [1626, 213, 62, 16],
    PLAY_GREAT:        [1626, 197, 62, 16],
    PLAY_GOOD:         [1626, 181, 62, 16],
    PLAY_BAD:          [1626, 165, 62, 16],
    PLAY_POOR:         [1626, 150, 62, 16],
    PLAY_COMBOBREAK:   [1626, 134, 62, 16],
    PLAY_FAST:         [1692, 180, 75, 18],
    PLAY_SLOW:         [1692, 132, 75, 18],
    RESULT_GAUGE:      [1368, 751, 504, 259],
    RESULT_OPTION:     [1492, 726, 377, 21],
    RESULT_CLEARTYPE:  [1704, 637, 164, 30],
    RESULT_SCORE:      [1705, 498, 164, 37],
    RESULT_PGREAT:     [1721, 274, 134, 21],
    RESULT_GREAT:      [1721, 246, 134, 21],
    RESULT_GOOD:       [1721, 218, 134, 21],
    RESULT_BAD:        [1721, 190, 134, 21],
    RESULT_POOR:       [1721, 163, 134, 21],
    RESULT_FAST:       [1433, 87, 83, 15],
    RESULT_SLOW:       [1433, 71, 83, 15],
    RESULT_COMBOBREAK: [1749, 78, 150, 25],
    RESULT_DIFFICULTY: [700, 5, 220, 50],
    RESULT_DIFFICULTY_1P: [920, 5, 260, 50],
    RESULT_BANNER:     [680, 5, 640, 125],
    RESULT_BANNER_1P:  [880, 5, 720, 125]
  };
  const PANEL_1P_SHIFT = 1320; // 2P panel starts at x=1368 (48px right margin); 1P panel translates left to x=48 (NOT mirrored)

  // =========================================================================
  // 1. OBS WebSocket v5 Client
  // =========================================================================
  class ObsWsV5Client {
    constructor() {
      this.ws = null;
      this.pending = new Map();
      this.reqId = 1;
      this.connected = false;
      this.onStatus = null;
    }

    async _sha256Base64(text) {
      const data = new TextEncoder().encode(text);
      const hash = await crypto.subtle.digest("SHA-256", data);
      let bin = "";
      const bytes = new Uint8Array(hash);
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin);
    }

    connect(url, password = "") {
      this.disconnect();
      return new Promise((resolve, reject) => {
        let settled = false;
        const ws = new WebSocket(url);
        this.ws = ws;

        const fail = (msg) => {
          if (!settled) {
            settled = true;
            reject(new Error(msg));
          }
        };

        ws.onerror = () => fail("无法连接到 OBS WebSocket（请确认 OBS 已开启 WebSocket 服务器，默认端口 4455）");
        ws.onclose = (ev) => {
          this.connected = false;
          for (const [, p] of this.pending) p.reject(new Error("OBS 连接已断开"));
          this.pending.clear();
          if (this.onStatus) this.onStatus("disconnected", ev.reason || "连接已断开");
          fail(`OBS WebSocket 关闭 (${ev.code})`);
        };

        ws.onmessage = async (ev) => {
          let msg;
          try {
            msg = JSON.parse(ev.data);
          } catch (_) {
            return;
          }
          if (msg.op === 0) {
            // Hello
            const auth = msg.d && msg.d.authentication;
            const identify = { rpcVersion: 1, eventSubscriptions: 0 };
            if (auth && auth.challenge && auth.salt) {
              if (!password) {
                ws.close();
                fail("OBS WebSocket 已开启密码保护，请填写密码");
                return;
              }
              const secret = await this._sha256Base64(password + auth.salt);
              identify.authentication = await this._sha256Base64(secret + auth.challenge);
            }
            ws.send(JSON.stringify({ op: 1, d: identify }));
          } else if (msg.op === 2) {
            // Identified
            this.connected = true;
            if (this.onStatus) this.onStatus("connected", "已连接 OBS");
            if (!settled) {
              settled = true;
              resolve();
            }
          } else if (msg.op === 7) {
            // RequestResponse
            const d = msg.d || {};
            const p = this.pending.get(d.requestId);
            if (p) {
              this.pending.delete(d.requestId);
              if (d.requestStatus && d.requestStatus.result) {
                p.resolve(d.responseData || {});
              } else {
                p.reject(new Error((d.requestStatus && d.requestStatus.comment) || "OBS 请求失败"));
              }
            }
          }
        };
      });
    }

    call(requestType, requestData = {}) {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return Promise.reject(new Error("OBS 未连接"));
      }
      const requestId = `req_${this.reqId++}`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (this.pending.has(requestId)) {
            this.pending.delete(requestId);
            reject(new Error(`OBS 请求超时: ${requestType}`));
          }
        }, 6000);
        this.pending.set(requestId, {
          resolve: (data) => { clearTimeout(timer); resolve(data); },
          reject: (err) => { clearTimeout(timer); reject(err); }
        });
        this.ws.send(JSON.stringify({
          op: 6,
          d: { requestType, requestId, requestData }
        }));
      });
    }

    async getSources() {
      const [scenesRes, inputsRes] = await Promise.all([
        this.call("GetSceneList").catch(() => ({ scenes: [], currentProgramSceneName: "" })),
        this.call("GetInputList").catch(() => ({ inputs: [] }))
      ]);
      return {
        currentScene: scenesRes.currentProgramSceneName || "",
        scenes: (scenesRes.scenes || []).map((s) => s.sceneName),
        inputs: (inputsRes.inputs || []).map((i) => i.inputName)
      };
    }

    async getScreenshotDataUrl(sourceName) {
      let target = sourceName;
      if (!target) {
        const cur = await this.call("GetCurrentProgramScene");
        target = cur.currentProgramSceneName;
      }
      const res = await this.call("GetSourceScreenshot", {
        sourceName: target,
        imageFormat: "jpeg",
        imageWidth: REF_W,
        imageHeight: REF_H,
        imageCompressionQuality: 92
      });
      return res.imageData || null;
    }

    disconnect() {
      if (this.ws) {
        try { this.ws.close(); } catch (_) {}
        this.ws = null;
      }
      this.connected = false;
    }
  }

  // =========================================================================
  // 2. 1080p Coordinate Cropping & Pixel-Exact 7-Segment Decoder
  // =========================================================================
  function cropBoxRect(box, side = "2P", translateFor1P = true, mirrorFor1P = false) {
    let [x, yBot, w, h] = box;
    if (mirrorFor1P && side === "1P") {
      x = REF_W - x - w;
    } else if (translateFor1P && side === "1P") {
      x = x - PANEL_1P_SHIFT;
    }
    const yTop = REF_H - yBot - h;
    return {
      x: Math.max(0, Math.min(REF_W - 1, Math.round(x))),
      y: Math.max(0, Math.min(REF_H - 1, Math.round(yTop))),
      w: Math.max(1, Math.round(w)),
      h: Math.max(1, Math.round(h))
    };
  }

  function getBoxImageData(ctx, box, side = "2P", translateFor1P = true, mirrorFor1P = false) {
    const r = cropBoxRect(box, side, translateFor1P, mirrorFor1P);
    return ctx.getImageData(r.x, r.y, r.w, r.h);
  }

  // Exact 11x11 bitmap digit templates from stream_detect/play/play_detail.py
  const PLAY_DIGIT_TEMPLATES = {
    0: "0111111111001111111111111000001111110000011111100000111111000001111110000011111100000111111000001111111111111001111111110",
    2: "1111111111011111111110000000001110000000011100001111110011111111100111111100011100000000111000000001111111111111111111111",
    3: "1111111111111111111111000000001110000000001100001111111000011111110000000111100000000011000000001111111111111111111111110",
    4: "0000011111100001111111000111101110001110011100111000111111110001111111111111111111111111000000001110000000011100000000111",
    5: "1111111111111111111111111000000001111011000011111111110111111111100000000011100000000111000000011111111111111011111111110",
    6: "1111111111111111111111111000000001111110100011111111110111111111111110000011111100000111111000001111111111111101111111110",
    7: "1111111111111111111111000000011100000000111000000011100000001110000000011100000001110000000011100000001110000000111100000",
    8: "0111111111011111111111111000001111110000011111111111111011111111101111101111111100000111111000001111111111111101111111110",
    9: "0111111111011111111111111000001111110000011111100000111111111111111111111111100000001111000000001111111111111111111111110"
  };

  function decodePlayDetailCrop(imgData) {
    const { data, width: w, height: h } = imgData;
    const mask = new Uint8Array(w * h);
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      const g = Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
      if (g > 100) mask[p] = 1;
    }
    const visited = new Uint8Array(w * h);
    const minH = Math.max(6, Math.floor(h * 0.45));
    const maxH = Math.floor(h * 0.95);
    const boxes = [];
    const stack = [];
    for (let p = 0; p < mask.length; p++) {
      if (!mask[p] || visited[p]) continue;
      visited[p] = 1;
      stack.push(p);
      let minX = w, maxX = 0, minY = h, maxY = 0;
      while (stack.length) {
        const q = stack.pop();
        const qx = q % w, qy = (q - qx) / w;
        if (qx < minX) minX = qx;
        if (qx > maxX) maxX = qx;
        if (qy < minY) minY = qy;
        if (qy > maxY) maxY = qy;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = qy + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = qx + dx;
            if (nx < 0 || nx >= w) continue;
            const np = ny * w + nx;
            if (mask[np] && !visited[np]) { visited[np] = 1; stack.push(np); }
          }
        }
      }
      const bw = maxX - minX + 1, bh = maxY - minY + 1;
      if (bh >= minH && bh <= maxH && bw >= 2 && bw <= 20) {
        boxes.push({ x: minX, y: minY, w: bw, h: bh });
      }
    }
    if (!boxes.length || boxes.length > 4) return null;
    boxes.sort((a, b) => a.x - b.x);
    const out = [];
    for (const b of boxes) {
      if (b.w / b.h <= 0.55) { out.push(1); continue; }
      let bestD = null, bestSc = -1;
      for (const [dStr, tmpl] of Object.entries(PLAY_DIGIT_TEMPLATES)) {
        let sc = 0;
        for (let ny = 0; ny < 11; ny++) {
          const sy = b.y + Math.min(b.h - 1, Math.floor((ny * b.h) / 11));
          for (let nx = 0; nx < 11; nx++) {
            const sx = b.x + Math.min(b.w - 1, Math.floor((nx * b.w) / 11));
            const bit = mask[sy * w + sx] ? "1" : "0";
            if (bit === tmpl[ny * 11 + nx]) sc++;
          }
        }
        if (sc > bestSc) { bestSc = sc; bestD = Number(dStr); }
      }
      if (bestSc < 80 || bestD === null) return null;
      out.push(bestD);
    }
    return out.length ? parseInt(out.join(""), 10) : null;
  }

  function readPlayDetails(ctx, side) {
    const mirror = side === "1P";
    const pg = decodePlayDetailCrop(getBoxImageData(ctx, BOXES.PLAY_PGREAT, side, false, mirror));
    const gr = decodePlayDetailCrop(getBoxImageData(ctx, BOXES.PLAY_GREAT, side, false, mirror));
    const gd = decodePlayDetailCrop(getBoxImageData(ctx, BOXES.PLAY_GOOD, side, false, mirror));
    const bd = decodePlayDetailCrop(getBoxImageData(ctx, BOXES.PLAY_BAD, side, false, mirror));
    const pr = decodePlayDetailCrop(getBoxImageData(ctx, BOXES.PLAY_POOR, side, false, mirror));
    const cb = decodePlayDetailCrop(getBoxImageData(ctx, BOXES.PLAY_COMBOBREAK, side, false, mirror));
    const fa = decodePlayDetailCrop(getBoxImageData(ctx, BOXES.PLAY_FAST, side, false, mirror));
    const sl = decodePlayDetailCrop(getBoxImageData(ctx, BOXES.PLAY_SLOW, side, false, mirror));
    const ex = (pg != null && gr != null) ? (pg * 2 + gr) : null;
    return { ex, pg, gr, gd, bd, pr, cb, fa, sl };
  }

  const SEG_MAP = {
    "1111110": 0,
    "0110000": 1,
    "1101101": 2,
    "1111001": 3,
    "0110011": 4,
    "1011011": 5,
    "1011111": 6,
    "1110000": 7,
    "1110010": 7,
    "1111111": 8,
    "1111011": 9,
    "1110011": 9
  };

  function decode7Segment(imgData, { isCyan = false, isJudge = false, isPureWhite = false } = {}) {
    const { data, width: w, height: h } = imgData;
    const mask = new Uint8Array(w * h);

    if (isCyan) {
      for (let i = 0, p = 0; i < data.length; i += 4, p++) {
        // BGR in Python was crop[:,:,0] > 165 & crop[:,:,1] > 155 => B > 165 && G > 155
        if (data[i + 2] > 165 && data[i + 1] > 155) mask[p] = 1;
      }
    } else if (isPureWhite) {
      for (let i = 0, p = 0; i < data.length; i += 4, p++) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const minC = Math.min(r, g, b), maxC = Math.max(r, g, b);
        if (minC - Math.round((maxC - minC) * 1.5) > 135) mask[p] = 1;
      }
    } else if (isJudge) {
      for (let i = 0, p = 0; i < data.length; i += 4, p++) {
        if (Math.min(data[i], data[i + 1], data[i + 2]) > 180) mask[p] = 1;
      }
    } else {
      let sum = 0;
      const gray = new Uint8Array(w * h);
      for (let i = 0, p = 0; i < data.length; i += 4, p++) {
        const v = Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
        gray[p] = v;
        sum += v;
      }
      const thr = (sum / (w * h)) > 50 ? 110 : 60;
      for (let p = 0; p < gray.length; p++) {
        if (gray[p] > thr) mask[p] = 1;
      }
    }

    // Connected components (8-connected)
    const visited = new Uint8Array(w * h);
    const minH = Math.max(7, Math.floor(h * 0.45));
    const maxH = Math.floor(h * 0.96);
    const boxes = [];
    const stack = [];

    for (let p = 0; p < mask.length; p++) {
      if (!mask[p] || visited[p]) continue;
      visited[p] = 1;
      stack.push(p);
      let minX = w, maxX = 0, minY = h, maxY = 0;
      while (stack.length) {
        const q = stack.pop();
        const qx = q % w, qy = (q - qx) / w;
        if (qx < minX) minX = qx;
        if (qx > maxX) maxX = qx;
        if (qy < minY) minY = qy;
        if (qy > maxY) maxY = qy;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = qy + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = qx + dx;
            if (nx < 0 || nx >= w) continue;
            const np = ny * w + nx;
            if (mask[np] && !visited[np]) {
              visited[np] = 1;
              stack.push(np);
            }
          }
        }
      }
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bh >= minH && bh <= maxH && bw >= 3) {
        if (isJudge && (minX < 12 || bw > 32)) continue;
        if (isCyan && (minX < 5 || bw > 38)) continue;
        boxes.push({ x: minX, y: minY, w: bw, h: bh });
      }
    }

    if (!boxes.length) return null;
    boxes.sort((a, b) => a.x - b.x);

    const digits = [];
    for (const b of boxes) {
      const ratio = b.w / b.h;
      if (ratio > 2.1) continue; // ignore '--'
      if (ratio <= 0.65) {
        digits.push(1);
        continue;
      }
      // Nearest-neighbor resize to 23x15
      const cn = new Uint8Array(23 * 15);
      for (let ny = 0; ny < 15; ny++) {
        const sy = b.y + Math.min(b.h - 1, Math.floor((ny * b.h) / 15));
        for (let nx = 0; nx < 23; nx++) {
          const sx = b.x + Math.min(b.w - 1, Math.floor((nx * b.w) / 23));
          cn[ny * 23 + nx] = mask[sy * w + sx] ? 255 : 0;
        }
      }
      const meanRect = (y0, y1, x0, x1) => {
        let s = 0, c = 0;
        for (let yy = y0; yy < y1; yy++) {
          for (let xx = x0; xx < x1; xx++) { s += cn[yy * 23 + xx]; c++; }
        }
        return c ? s / c : 0;
      };
      const key = [
        meanRect(0, 3, 6, 17) > 85 ? "1" : "0",
        meanRect(3, 6, 19, 23) > 85 ? "1" : "0",
        meanRect(10, 12, 19, 23) > 85 ? "1" : "0",
        meanRect(12, 15, 6, 17) > 85 ? "1" : "0",
        meanRect(10, 12, 0, 4) > 85 ? "1" : "0",
        meanRect(4, 6, 0, 4) > 85 ? "1" : "0",
        meanRect(6, 10, 6, 17) > 85 ? "1" : "0"
      ].join("");
      const d = SEG_MAP[key];
      if (d !== undefined) digits.push(d);
    }

    if (!digits.length || digits.length > 4) return null;
    return parseInt(digits.join(""), 10);
  }

  // =========================================================================
  // 3. Pixel-Exact Gauge & Difficulty Analysis (PLAY + RESULT)
  // =========================================================================
  function rgbToHsv(r, g, b) {
    const rn = r / 255, gn = g / 255, bn = b / 255;
    const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
    const d = max - min;
    let h = 0;
    if (d > 0) {
      if (max === rn) h = ((gn - bn) / d) % 6;
      else if (max === gn) h = (bn - rn) / d + 2;
      else h = (rn - gn) / d + 4;
      h = Math.round(h * 30); // OpenCV 0..179 scale
      if (h < 0) h += 180;
    }
    const s = max === 0 ? 0 : Math.round((d / max) * 255);
    const v = Math.round(max * 255);
    return [h, s, v];
  }

  function analyzePlayGauge(ctx) {
    const img = getBoxImageData(ctx, BOXES.PLAY_GAUGE, "2P", false);
    const { data, width: w, height: h } = img;
    let red = 0, yellow = 0, green = 0, cyan = 0, active = 0;
    const total = w * h;
    for (let i = 0; i < data.length; i += 4) {
      const [H, S, V] = rgbToHsv(data[i], data[i + 1], data[i + 2]);
      if (S < 65 || V < 65) continue;
      active++;
      if (H <= 10 || H >= 170) red++;
      else if (H >= 15 && H <= 34) yellow++;
      else if (H >= 38 && H <= 85) green++;
      else if (H >= 86 && H <= 130) cyan++;
    }
    const activeRatio = active / Math.max(1, total);
    if (activeRatio < 0.14) return null;
    const pct = decode7Segment(getBoxImageData(ctx, BOXES.PLAY_GAUGEPERCENT, "2P", false));
    if (pct === null || pct < 0 || pct > 100) return null;

    let gaugeType = "normal";
    if (yellow / Math.max(1, active) > 0.30) gaugeType = "exhard";
    else if (red / Math.max(1, active) > 0.55 && green / Math.max(1, active) < 0.10 && cyan / Math.max(1, active) < 0.10) gaugeType = "hard";
    else if (green / Math.max(1, active) > 0.25) {
      gaugeType = (red / Math.max(1, red + green) > 0.30) ? "assist" : "easy";
    }
    return { gaugeType, pct };
  }

  function analyzeResultGauge(ctx, side) {
    const img = getBoxImageData(ctx, BOXES.RESULT_GAUGE, side, true);
    const { data, width: w, height: h } = img;

    // 1. Check bottom half for Hard (all-red) vs Normal/Easy (dark green)
    let botRed = 0, botGreen = 0, botTot = 0;
    const midY = Math.floor(h * 0.5);
    for (let y = midY; y < h - 4; y += 2) {
      for (let x = Math.floor(w * 0.15); x < Math.floor(w * 0.85); x += 2) {
        const i = (y * w + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        botTot++;
        if (r > 55 && r - g >= 18 && r - b >= 18) botRed++;
        else if (g > 35 && g - r >= 8) botGreen++;
      }
    }
    const isHard = botRed / Math.max(1, botTot) > 0.35;
    const isGauge = isHard || (botGreen / Math.max(1, botTot) > 0.25);
    if (!isGauge) return { hasGauge: false };

    if (isHard) {
      return { hasGauge: true, isHard: true, inRedZone: false, gaugePct: 100, borderRatio: 1 };
    }

    // 2. Find exact yRedTop & borderY (80% for EASY, 60% for ASSIST EASY)
    const xLo = Math.floor(w * 0.22), xHi = Math.floor(w * 0.82);
    const medRow = (y, ch) => {
      const arr = [];
      for (let x = xLo; x < xHi; x += 3) arr.push(data[(y * w + x) * 4 + ch]);
      arr.sort((a, b) => a - b);
      return arr[arr.length >> 1] || 0;
    };
    let yRedTop = 4;
    for (let y = 0; y < Math.floor(h * 0.25); y++) {
      if (medRow(y, 0) - medRow(y, 1) >= 18) { yRedTop = y; break; }
    }
    let borderY = Math.floor(h * 0.24);
    for (let y = yRedTop + 8; y < Math.floor(h * 0.7); y++) {
      if (medRow(y, 1) > medRow(y, 0) + 5) { borderY = y; break; }
    }
    const borderRatio = (borderY - yRedTop) / Math.max(1, h - 6 - yRedTop);
    const borderPct = borderRatio >= 0.32 ? 60 : 80;

    // 3. Track rightmost curve pixel (bright red or bright green)
    const midRedBg = medRow(Math.min(borderY - 4, yRedTop + 8), 0);
    const midGrnBg = medRow(Math.min(h - 10, borderY + 14), 1);
    const lineBand = Math.max(2, Math.floor(h * 0.012));
    const pts = [];
    for (let x = w - 4; x >= Math.floor(w * 0.85); x--) {
      let bestY = null, bestV = 55;
      for (let y = yRedTop + 2; y < h - 6; y++) {
        const nearB = Math.abs(y - borderY) <= lineBand;
        const i = (y * w + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const gV = g - Math.max(r, b) + (g - midGrnBg);
        const rV = r - Math.max(g, b) + (r - midRedBg);
        if (!nearB && g >= 95 && g - midGrnBg >= 28 && g >= r && gV >= bestV) {
          bestY = y; bestV = gV;
        }
        if (r >= 135 && r - midRedBg >= 30 && (!nearB || r - Math.max(g, b) >= 45) && rV >= bestV) {
          bestY = y; bestV = rV;
        }
      }
      if (bestY !== null) pts.push(bestY);
      if (pts.length >= 6) break;
    }

    let gaugePct = 65;
    if (pts.length) {
      pts.sort((a, b) => a - b);
      const endY = pts[pts.length >> 1];
      if (endY <= borderY) {
        gaugePct = Math.round(borderPct + (100 - borderPct) * (borderY - endY) / Math.max(1, borderY - yRedTop));
      } else {
        gaugePct = Math.min(borderPct - 1, Math.round(borderPct * (h - 6 - endY) / Math.max(1, h - 6 - borderY)));
      }
      gaugePct = Math.max(0, Math.min(100, gaugePct));
    }

    const isAssistGauge = borderRatio >= 0.32;
    return {
      hasGauge: true,
      isHard: false,
      inRedZone: !isAssistGauge || gaugePct >= 79,
      gaugePct,
      borderRatio: Number(borderRatio.toFixed(3))
    };
  }

  function detectClearTypeFailed(ctx, side) {
    const img = getBoxImageData(ctx, BOXES.RESULT_CLEARTYPE, side, true);
    const { data, width: w, height: h } = img;
    let redOnly = 0, coolText = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if ((r > 120 && r - b > 55 && b < 85) || (r > 170 && r - g > 60 && r - b > 60)) redOnly++;
      // Bright blue/cyan/purple/white letters from A-CLEAR / E-CLEAR / CLEAR
      if (b > 150 && b >= r - 10) coolText++;
    }
    const redRatio = redOnly / Math.max(1, w * h);
    return redRatio > 0.042 && redOnly > coolText * 1.3;
  }

  function classifyDifficultyByColor(ctx, side = "2P") {
    const box = side === "1P" ? BOXES.RESULT_DIFFICULTY_1P : BOXES.RESULT_DIFFICULTY;
    const img = getBoxImageData(ctx, box, "2P", false);
    const { data, width: w, height: h } = img;
    const y0 = Math.floor(h * 0.22), y1 = Math.floor(h * 0.78);
    const x0 = Math.floor(w * 0.08), x1 = Math.floor(w * 0.92);
    let yellow = 0, red = 0, purple = 0, blue = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * w + x) * 4;
        const [H, S, V] = rgbToHsv(data[i], data[i + 1], data[i + 2]);
        if (S < 95 || V < 120) continue;
        if (H >= 15 && H <= 38) yellow++;
        else if (H <= 10 || H >= 168) red++;
        else if (H >= 130 && H <= 165) purple++;
        else if (H >= 92 && H <= 125) blue++;
      }
    }
    const max = Math.max(yellow, red, purple, blue);
    if (max < 45) return null;
    if (max === red) return "ANOTHER";
    if (max === yellow) return "HYPER";
    if (max === purple) return "LEGGENDARIA";
    if (max === blue) return "NORMAL";
    return null;
  }

  // =========================================================================
  // 4. Local OCR & Song Catalog Matcher (invoked ONLY once per unique RESULT)
  // =========================================================================
  const workers = {};
  let songsPromise = null;

  async function getWorker(lang) {
    if (!workers[lang]) {
      if (!window.Tesseract || typeof window.Tesseract.createWorker !== "function") {
        throw new Error("Tesseract.js 未加载");
      }
      workers[lang] = window.Tesseract.createWorker(lang, 1, {
        workerPath: "/vendor/tesseract/worker.min.js",
        corePath: "/vendor/tesseract/core",
        langPath: "/ocr/lang"
      }).then(async (w) => {
        await w.setParameters({ tessedit_pageseg_mode: "6" });
        return w;
      });
    }
    return workers[lang];
  }

  function loadSongs() {
    if (!songsPromise) {
      songsPromise = fetch("/ocr/iidx_database.json")
        .then((r) => {
          if (!r.ok) throw new Error(`曲库加载失败 (${r.status})`);
          return r.json();
        })
        .catch((err) => {
          songsPromise = null;
          throw err;
        });
    }
    return songsPromise;
  }

  function cropToCanvas(srcCanvas, box, side = "2P", translateFor1P = true, scale = 2, mirrorFor1P = false) {
    const r = cropBoxRect(box, side, translateFor1P, mirrorFor1P);
    const out = document.createElement("canvas");
    out.width = r.w * scale;
    out.height = r.h * scale;
    const octx = out.getContext("2d");
    octx.imageSmoothingEnabled = true;
    octx.drawImage(srcCanvas, r.x, r.y, r.w, r.h, 0, 0, out.width, out.height);
    return out;
  }

  // Normal DP shows a "GRAPH INFORMATION" orange header bar at the very top of the opposite-side panel
  // (2P player -> top-left, 1P player -> top-right). BATTLE (dual BGA) never has it. Pure pixel check.
  function detectGraphInfoBar(ctx, side) {
    const x = side === "1P" ? 1490 : 0;
    const img = ctx.getImageData(x, 0, 430, 64);
    const { data } = img;
    let orange = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [H, S, V] = rgbToHsv(data[i], data[i + 1], data[i + 2]);
      if (H >= 8 && H <= 25 && S > 150 && V > 170) orange++;
    }
    return orange > 2500; // full bar ~406x20 = ~8000px at 1080p
  }

  function classifyPlayDiffColor(ctx, side) {
    const img = getBoxImageData(ctx, BOXES.PLAY_DIFFICULTY, side, false, side === "1P");
    const { data } = img;
    let yellow = 0, red = 0, purple = 0, blue = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [H, S, V] = rgbToHsv(data[i], data[i + 1], data[i + 2]);
      if (S < 80 || V < 110) continue;
      if (H >= 15 && H <= 38) yellow++;
      else if (H <= 10 || H >= 168) red++;
      else if (H >= 130 && H <= 165) purple++;
      else if (H >= 90 && H <= 128) blue++;
    }
    const max = Math.max(yellow, red, purple, blue);
    if (max < 40) return null;
    if (max === red) return "ANOTHER";
    if (max === yellow) return "HYPER";
    if (max === purple) return "LEGGENDARIA";
    if (max === blue) return "NORMAL";
    return null;
  }

  function normalizeText(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "");
  }

  function levenshteinSim(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const m = a.length, n = b.length;
    const dp = new Int32Array(n + 1);
    for (let j = 0; j <= n; j++) dp[j] = j;
    for (let i = 1; i <= m; i++) {
      let prev = dp[0];
      dp[0] = i;
      for (let j = 1; j <= n; j++) {
        const tmp = dp[j];
        dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
        prev = tmp;
      }
    }
    return 1 - dp[n] / Math.max(m, n);
  }

  function matchSongFromBanner(bannerText, difficultyHint, songs, exScore = null) {
    const lines = String(bannerText || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 2);
    const upper = String(bannerText || "").toUpperCase();

    let diff = null;
    if (/LEGG/.test(upper)) diff = "LEGGENDARIA";
    else if (/ANOTHER|NOTHER/.test(upper)) diff = "ANOTHER";
    else if (/HYPER|HPER/.test(upper)) diff = "HYPER";
    else if (/NORMAL/.test(upper)) diff = "NORMAL";
    if (!diff) diff = difficultyHint;
    const lvlMatch = upper.match(/(?:ANOTHER|HYPER|NORMAL|LEGGENDARIA|BEGINNER)\s*(\d{1,2})/);
    const level = lvlMatch ? parseInt(lvlMatch[1], 10) : null;
    const notesMatch = upper.match(/(\d{3,4})\s*NOTES?/);
    const battleNotes = notesMatch ? parseInt(notesMatch[1], 10) : null;

    const cleanLines = lines
      .map((l) => normalizeText(l.replace(/(?:ANOTHER|HYPER|NORMAL|LEGGENDARIA|BEGINNER|DP|NOTES?).*$/i, "")))
      .filter((l) => l.length >= 2 && !/^\d+$/.test(l));

    const diffs = diff ? [diff] : ["ANOTHER", "HYPER", "LEGGENDARIA", "NORMAL"];
    const diffKeyMap = { ANOTHER: "A", HYPER: "H", NORMAL: "N", LEGGENDARIA: "L", BEGINNER: "B" };

    let best = null;
    for (const d of diffs) {
      const ck = diffKeyMap[d];
      for (const song of songs) {
        const sp = song.SP || {};
        const chart = sp[ck] || (song.DP && song.DP[ck]);
        if (!chart || !chart.level) continue;
        // Mathematical impossibility check: EX Score cannot exceed max_ex (SP notes * 4)
        const maxExForChart = chart.notes ? chart.notes * 4 : 0;
        if (exScore != null && maxExForChart > 0 && exScore > maxExForChart) continue;
        let score = (song.tag === "ac_current" || chart.avail === "AC") ? 12 : 0; // Prioritize AC songs
        if (level != null) {
          if (chart.level === level) score += 60;
          else if (Math.abs(chart.level - level) === 1) score += 15;
          else score -= 120;
        }
        const tNorm = normalizeText(song.title);
        const aNorm = normalizeText(song.artist || "");
        let bestT = 0, bestA = 0;
        for (const l of cleanLines) {
          if (tNorm && (tNorm === l)) bestT = Math.max(bestT, 200);
          else if (tNorm && (tNorm.includes(l) || l.includes(tNorm)) && Math.min(tNorm.length, l.length) >= 4) {
            bestT = Math.max(bestT, 160);
          } else if (tNorm) {
            const sim = levenshteinSim(tNorm, l);
            if (sim >= 0.52) bestT = Math.max(bestT, sim * 130);
          }
          if (aNorm && aNorm.length >= 3) {
            if (aNorm === l) bestA = Math.max(bestA, 170);
            else if ((aNorm.includes(l) || l.includes(aNorm)) && Math.min(aNorm.length, l.length) >= 4) {
              bestA = Math.max(bestA, 140);
            } else {
              const sim = levenshteinSim(aNorm, l);
              if (sim >= 0.55) bestA = Math.max(bestA, sim * 105);
            }
          }
        }
        score += bestT + bestA;

        const expNotes = chart.notes ? chart.notes * 2 : 0;
        if (battleNotes != null && expNotes > 0) {
          if (expNotes === battleNotes) score += 120;
          else if (Math.abs(expNotes - battleNotes) <= 2) score += 70;
        }
        if (bestT < 65 && !(bestA >= 110 && battleNotes != null && expNotes === battleNotes)) {
          score -= 140;
        }
        if (!best || score > best.score) {
          best = { song, chart, diff: d, score };
        }
      }
    }
    if (!best || best.score < 175) return null;
    const notes = best.chart.notes ? best.chart.notes * 2 : (battleNotes || 0);
    return {
      song_key: best.song.key,
      title: best.song.title,
      artist: best.song.artist || "",
      difficulty: best.diff,
      level: best.chart.level,
      notes,
      max_ex: notes * 2,
      confidence: Math.min(0.99, best.score / 340)
    };
  }

  // =========================================================================
  // 5. Direct-Capture 1080p State Machine
  // =========================================================================
  class DirectCapture1080pEngine {
    constructor() {
      this.canvas = document.createElement("canvas");
      this.canvas.width = REF_W;
      this.canvas.height = REF_H;
      this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });

      this.state = "IDLE";
      this.playSession = null;
      this.idleFramesAfterPlay = 0;
      this.lastResultFingerprint = null;
      this.pushedFingerprints = new Set();
      this.lastDebugWarnMs = 0;
      this.lastFallbackScanMs = 0;
      this.fallbackGaugePresent = false;
    }

    async _initPlayMetadata(side) {
      if (!this.playSession || this.playSession.metaChecked) return;
      this.playSession.metaChecked = true;
      try {
        const [engWorker, songs] = await Promise.all([getWorker("eng"), loadSongs()]);
        const mirror = side === "1P";

        // Preload Song Title + Artist + Difficulty during PLAY
        const diffColor = classifyPlayDiffColor(this.ctx, side);
        const titleCanvas = cropToCanvas(this.canvas, BOXES.PLAY_HEADER, side, false, 2, mirror);
        const diffCanvas = cropToCanvas(this.canvas, BOXES.PLAY_DIFFICULTY, side, false, 2, mirror);
        const [tRec, dRec] = await Promise.all([
          engWorker.recognize(titleCanvas),
          engWorker.recognize(diffCanvas)
        ]);
        let combinedText = `${tRec.data.text || ""}\n${diffColor || ""} ${dRec.data.text || ""}`;
        let matched = matchSongFromBanner(combinedText, diffColor, songs);
        if (!matched || matched.confidence < 0.72) {
          const jpnWorker = await getWorker("jpn");
          const jaRec = await jpnWorker.recognize(titleCanvas);
          combinedText = `${combinedText}\n${jaRec.data.text || ""}`;
          matched = matchSongFromBanner(combinedText, diffColor, songs);
        }
        if (matched) {
          this.playSession.matchedSong = matched;
          this.lastPlaySong = { song: matched, ts: Date.now() };
        }
      } catch (_) {}
    }

    _buildPlayIdleFallback() {
      const ps = this.playSession;
      if (!ps || ps.isBattle === false || !ps.matchedSong || !ps.bestDetails) return null;
      const d = ps.bestDetails;
      const ex = d.ex;
      if (ex == null || ex < 200) return null;
      const song = ps.matchedSong;
      const judged = (d.pg || 0) + (d.gr || 0) + (d.gd || 0) + (d.bd || 0) + (d.pr || 0);
      // Require either >= 65% of chart notes played OR dead gauge (failed) so we don't save quick-restarts
      if (song.notes > 0 && judged < song.notes * 0.65 && ps.lastPct > 0) return null;

      let trueLamp = "FAILED";
      if (ps.lastPct > 0) {
        if (ps.everExh) trueLamp = "EXH-CLEAR";
        else if (ps.everHard) trueLamp = "H-CLEAR";
        else if (ps.lastPct >= 80) trueLamp = "E-CLEAR";
        else if (ps.gaugeType === "assist" && ps.lastPct >= 60) trueLamp = "A-CLEAR";
      }
      const pushKey = `${song.song_key}:${song.difficulty}:DBR:${ex}:${trueLamp}`;
      if (this.pushedFingerprints.has(pushKey)) return null;
      this.pushedFingerprints.add(pushKey);

      const scoreRate = song.max_ex > 0 ? Number(((ex / song.max_ex) * 100).toFixed(2)) : null;
      const djLevel = scoreRate == null ? null
        : (scoreRate >= 88.89 ? "AAA" : scoreRate >= 77.78 ? "AA" : scoreRate >= 66.67 ? "A"
          : scoreRate >= 55.56 ? "B" : scoreRate >= 44.44 ? "C" : scoreRate >= 33.33 ? "D"
            : scoreRate >= 22.22 ? "E" : "F");
      const missCount = (d.bd != null && d.pr != null) ? (d.bd + d.pr) : null;

      return {
        song_key: song.song_key,
        title: song.title,
        artist: song.artist || "",
        style: "DP",
        difficulty: song.difficulty,
        level: song.level,
        notes: song.notes,
        battle_type: "DBR",
        mirror_type: "RAN/RAN",
        has_ascr: true,
        clear_lamp: trueLamp === "FAILED" ? "FAILED" : "A-CLEAR",
        true_lamp: trueLamp,
        lamp_reason: `OBS PLAY→IDLE 秒切兜底 (${ps.gaugeType.toUpperCase()} ${ps.lastPct}%)`,
        dj_level: djLevel,
        score: ex,
        score_rate: scoreRate,
        miss_count: missCount,
        pgreat: d.pg,
        great: d.gr,
        good: d.gd,
        bad: d.bd,
        poor: d.pr,
        fast: d.fa,
        slow: d.sl,
        combo_break: d.cb,
        source: "streaming",
        image_path: "stream:obs-dock"
      };
    }

    async _drawDataUrl(dataUrl) {
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = dataUrl;
      });
      this.ctx.drawImage(img, 0, 0, REF_W, REF_H);
    }

    _detectResultSide(preferredSide) {
      const sides = preferredSide === "1P" ? ["1P"] : (preferredSide === "2P" ? ["2P"] : ["2P", "1P"]);
      let gaugeDebug = null;
      for (const s of sides) {
        const g = analyzeResultGauge(this.ctx, s);
        if (!g.hasGauge) continue;
        const ex = decode7Segment(getBoxImageData(this.ctx, BOXES.RESULT_SCORE, s, true), { isCyan: true });
        const pg = decode7Segment(getBoxImageData(this.ctx, BOXES.RESULT_PGREAT, s, true), { isJudge: true });
        const gr = decode7Segment(getBoxImageData(this.ctx, BOXES.RESULT_GREAT, s, true), { isJudge: true });
        if (ex != null && pg != null && gr != null && ex >= 100 && ex === pg * 2 + gr) {
          return { side: s, gauge: g, ex, pg, gr };
        }
        gaugeDebug = { side: s, ex, pg, gr, gaugePct: g.gaugePct };
      }
      return gaugeDebug ? { mismatch: gaugeDebug } : null;
    }

    async processFrame(dataUrl, preferredSide = "AUTO") {
      await this._drawDataUrl(dataUrl);

      // 1. Fast pixel-exact RESULT check (<2ms, 0 OCR)
      const resHit = this._detectResultSide(preferredSide);
      if (resHit && !resHit.mismatch) {
        this.fallbackGaugePresent = true;
        this.state = "RESULT";
        const fp = `${resHit.side}:${resHit.ex}:${resHit.pg}:${resHit.gr}`;
        if (fp === this.lastResultFingerprint) {
          return { state: "RESULT", duplicate: true };
        }
        this.lastResultFingerprint = fp;

        const { side, gauge, ex, pg, gr } = resHit;
        const gd = decode7Segment(getBoxImageData(this.ctx, BOXES.RESULT_GOOD, side, true), { isJudge: true });
        const bd = decode7Segment(getBoxImageData(this.ctx, BOXES.RESULT_BAD, side, true), { isJudge: true });
        const pr = decode7Segment(getBoxImageData(this.ctx, BOXES.RESULT_POOR, side, true), { isJudge: true });
        const missCount = (bd != null && pr != null) ? (bd + pr) : null;

        let fast = decode7Segment(getBoxImageData(this.ctx, BOXES.RESULT_FAST, side, true), { isPureWhite: true });
        let slow = decode7Segment(getBoxImageData(this.ctx, BOXES.RESULT_SLOW, side, true), { isPureWhite: true });
        if (gr != null && gd != null) {
          const targetFS = gr + gd;
          if (slow != null && slow >= 0 && slow <= targetFS && (fast == null || fast + slow !== targetFS)) {
            fast = targetFS - slow;
          } else if (fast != null && fast >= 0 && fast <= targetFS && (slow == null || fast + slow !== targetFS)) {
            slow = targetFS - fast;
          }
        }
        let cb = decode7Segment(getBoxImageData(this.ctx, BOXES.RESULT_COMBOBREAK, side, true), { isJudge: true, isPureWhite: true });
        if (cb != null && missCount != null && cb > missCount) cb = null;

        // OCR USE OPTION (fast eng)
        const [engWorker, songs] = await Promise.all([getWorker("eng"), loadSongs()]);
        const optCanvas = cropToCanvas(this.canvas, BOXES.RESULT_OPTION, side, true, 3);
        const optRec = await engWorker.recognize(optCanvas);
        const optUpper = String(optRec.data.text || "").toUpperCase().replace(/\s+/g, "");
        const optAlpha = optUpper.replace(/0/g, "O").replace(/1/g, "I");
        // Strictly require BATTLE marker (Normal DP also shows OFF/MIR or RAN/RAN!)
        const isBattle = /BATT|ATTLE|TTLE/.test(optAlpha);
        if (!isBattle) {
          return { state: "RESULT", skipped: true, reason: `非 BATTLE 模式 (${optUpper || "无选项"})` };
        }
        const battleType = /MIR/.test(optAlpha) ? "DBM" : (/RAN|RAIN|RAK/.test(optAlpha) ? "DBR" : "DBM");
        const mirrorType = battleType === "DBR" ? "RAN/RAN"
          : (/MIR\/?OFF/.test(optUpper) ? "MIR/OFF"
            : (/MIR\/?MIR/.test(optUpper) ? "MIR/MIR" : "OFF/MIR"));
        const hasAscr = /A.?SCR|ASCR|SGR|ASC|ASCH/.test(optUpper);

        // Determine True Lamp combining PLAY session + RESULT gauge + FAILED badge
        const isFailed = detectClearTypeFailed(this.ctx, side);
        const recentPlay = this.playSession && (Date.now() - this.playSession.lastSeenMs < 45000) ? this.playSession : null;
        let trueLamp = "A-CLEAR";
        let displayedLamp = "A-CLEAR";
        if (isFailed) {
          trueLamp = "FAILED";
          displayedLamp = "FAILED";
        } else if (recentPlay && recentPlay.everExh) {
          trueLamp = "EXH-CLEAR";
          displayedLamp = hasAscr ? "A-CLEAR" : "EXH-CLEAR";
        } else if (gauge.isHard || (recentPlay && recentPlay.everHard)) {
          trueLamp = "H-CLEAR";
          displayedLamp = hasAscr ? "A-CLEAR" : "H-CLEAR";
        } else if (gauge.inRedZone) {
          trueLamp = "E-CLEAR";
          displayedLamp = hasAscr ? "A-CLEAR" : "E-CLEAR";
        } else {
          trueLamp = "A-CLEAR";
          displayedLamp = "A-CLEAR";
        }
        // Reset play session once consumed by RESULT
        this.playSession = null;

        // OCR Bottom Song Banner (eng first, jpn fallback)
        const diffColor = classifyDifficultyByColor(this.ctx, side);
        const bannerBox = side === "1P" ? BOXES.RESULT_BANNER_1P : BOXES.RESULT_BANNER;
        const bannerCanvas = cropToCanvas(this.canvas, bannerBox, "2P", false, 2);
        const enBanner = await engWorker.recognize(bannerCanvas);
        let bannerText = enBanner.data.text || "";
        let matched = matchSongFromBanner(bannerText, diffColor, songs, ex);
        if (!matched || matched.confidence < 0.72) {
          const jpnWorker = await getWorker("jpn");
          const jaBanner = await jpnWorker.recognize(bannerCanvas);
          bannerText = `${bannerText}\n${jaBanner.data.text || ""}`;
          matched = matchSongFromBanner(bannerText, diffColor, songs, ex);
        }
        if (!matched) {
          // Fallback: reuse song locked during PLAY (kept 3 min, survives PLAY->IDLE transitions)
          const ps = this.lastPlaySong && (Date.now() - this.lastPlaySong.ts < 180000) ? this.lastPlaySong.song : null;
          if (ps && (!ps.max_ex || ex <= ps.max_ex)) matched = ps;
        }
        if (!matched) {
          // Allow retry on the next frames (banner text may still be fading in)
          this.resultRetries = (this.resultRetries || 0) + 1;
          if (this.resultRetries < 4) this.lastResultFingerprint = null;
          return { state: "RESULT", skipped: true, reason: `曲目未匹配 (${bannerText.replace(/\s+/g, " ").slice(0, 40)})` };
        }
        this.resultRetries = 0;

        const scoreRate = matched.max_ex > 0 ? Number(((ex / matched.max_ex) * 100).toFixed(2)) : null;
        const djLevel = scoreRate == null ? null
          : (scoreRate >= 88.89 ? "AAA" : scoreRate >= 77.78 ? "AA" : scoreRate >= 66.67 ? "A"
            : scoreRate >= 55.56 ? "B" : scoreRate >= 44.44 ? "C" : scoreRate >= 33.33 ? "D"
              : scoreRate >= 22.22 ? "E" : "F");

        const pushKey = `${matched.song_key}:${battleType}:${ex}:${trueLamp}`;
        if (this.pushedFingerprints.has(pushKey)) {
          return { state: "RESULT", duplicate: true };
        }
        this.pushedFingerprints.add(pushKey);

        return {
          state: "RESULT",
          result: {
            song_key: matched.song_key,
            title: matched.title,
            artist: matched.artist,
            style: "DP",
            difficulty: matched.difficulty,
            level: matched.level,
            notes: matched.notes,
            battle_type: battleType,
            mirror_type: mirrorType,
            has_ascr: hasAscr,
            clear_lamp: displayedLamp,
            true_lamp: trueLamp,
            lamp_reason: `OBS 内录停靠面板识别 (${side} · Gauge ${gauge.gaugePct}%)`,
            dj_level: djLevel,
            score: ex,
            score_rate: scoreRate,
            miss_count: missCount,
            pgreat: pg,
            great: gr,
            good: gd,
            bad: bd,
            poor: pr,
            fast,
            slow,
            combo_break: cb,
            source: "streaming",
            image_path: "stream:obs-dock"
          }
        };
      }

      // 2. Fast pixel-exact PLAY screen check (<1ms, 0 OCR) — MUST run before Stage 2 fallback
      // so red/green BGA frames during PLAY never false-trigger the RESULT gauge fallback!
      const playHit = analyzePlayGauge(this.ctx);
      if (playHit) {
        this.fallbackGaugePresent = false;
        this.state = "PLAY";
        this.idleFramesAfterPlay = 0;
        this.lastResultFingerprint = null;
        const playSide = preferredSide === "1P" ? "1P" : "2P";
        if (!this.playSession || Date.now() - this.playSession.lastSeenMs > 25000) {
          this.lastPlaySong = null; // new song started — forget previous song lock
          this.resultRetries = 0;
          this.playSession = {
            side: playSide,
            gaugeType: playHit.gaugeType,
            lastPct: playHit.pct,
            everExh: playHit.gaugeType === "exhard",
            everHard: playHit.gaugeType === "hard",
            isBattle: null,
            matchedSong: null,
            metaChecked: false,
            bestDetails: null,
            frames: 1,
            lastSeenMs: Date.now()
          };
        } else {
          this.playSession.frames++;
          this.playSession.gaugeType = playHit.gaugeType;
          this.playSession.lastPct = playHit.pct;
          if (playHit.gaugeType === "exhard") this.playSession.everExh = true;
          if (playHit.gaugeType === "hard") this.playSession.everHard = true;
          this.playSession.lastSeenMs = Date.now();
        }

        // Per-frame GRAPH INFORMATION orange-bar vote (pixel only, <1ms)
        if (detectGraphInfoBar(this.ctx, playSide)) this.playSession.graphVotes = (this.playSession.graphVotes || 0) + 1;
        else this.playSession.noGraphVotes = (this.playSession.noGraphVotes || 0) + 1;
        const gv = this.playSession.graphVotes || 0, nv = this.playSession.noGraphVotes || 0;
        if (gv + nv >= 2) this.playSession.isBattle = nv > gv;

        // Preload song title once after 2 frames of stable PLAY
        if (this.playSession.frames >= 2 && !this.playSession.metaChecked) {
          await this._initPlayMetadata(playSide);
        }

        // Real-time 11x11 bitmap judge + EX tracking (for fast-skip RESULT fallback)
        const details = readPlayDetails(this.ctx, playSide);
        if (details && details.ex != null) {
          const prevEx = this.playSession.bestDetails ? (this.playSession.bestDetails.ex || 0) : 0;
          if (details.ex >= prevEx) {
            this.playSession.bestDetails = details;
          }
        }

        return {
          state: "PLAY",
          play: {
            ...playHit,
            isBattle: this.playSession.isBattle,
            song: this.playSession.matchedSong,
            ex: this.playSession.bestDetails ? this.playSession.bestDetails.ex : null
          }
        };
      }

      // 3. Stage 2 Dynamic Gauge-Relative Fallback (handles shifted/cropped/scaled OBS Browser Sources!)
      if (typeof window.analyzeGaugeAndMaskCanvas === "function" && typeof window.recognizeIIDXLocally === "function") {
        const dynGauge = window.analyzeGaugeAndMaskCanvas(this.canvas);
        if (dynGauge && dynGauge.has_gauge) {
          const now = Date.now();
          if (this.fallbackGaugePresent && (now - this.lastFallbackScanMs < 12000)) {
            return { state: "RESULT", duplicate: true };
          }
          this.fallbackGaugePresent = true;
          this.lastFallbackScanMs = now;

          const rec = await window.recognizeIIDXLocally(this.canvas);
          // Only treat as a real RESULT screen if checksum passed (prevents menu/BGA spam)
          if (!rec || !rec.is_iidx_result || !rec.checksum_passed) {
            return { state: "IDLE" };
          }
          this.state = "RESULT";
          if (!rec.is_battle) {
            return { state: "RESULT", skipped: true, reason: "非 BATTLE 模式（自适应扫描）" };
          }
          if (!rec.success || !rec.song_key || !rec.ex_score) {
            return {
              state: "RESULT",
              skipped: true,
              reason: `自适应扫描校验未通过 (曲目=${rec.title || "?"}, EX=${rec.ex_score ?? "-"}, PG=${rec.pgreat ?? "-"}, GR=${rec.great ?? "-"})`
            };
          }

          const recentPlay = this.playSession && (Date.now() - this.playSession.lastSeenMs < 45000) ? this.playSession : null;
          let trueLamp = rec.true_lamp || rec.displayed_lamp || "A-CLEAR";
          let displayedLamp = rec.displayed_lamp || trueLamp;
          if (trueLamp !== "FAILED" && recentPlay && recentPlay.everExh) {
            trueLamp = "EXH-CLEAR";
            displayedLamp = rec.has_ascr ? "A-CLEAR" : "EXH-CLEAR";
          }
          this.playSession = null;

          const pushKey = `${rec.song_key}:${rec.battle_type}:${rec.ex_score}:${trueLamp}`;
          if (this.pushedFingerprints.has(pushKey)) {
            return { state: "RESULT", duplicate: true };
          }
          this.pushedFingerprints.add(pushKey);

          return {
            state: "RESULT",
            result: {
              song_key: rec.song_key,
              title: rec.title,
              artist: rec.artist || "",
              style: "DP",
              difficulty: rec.difficulty || "ANOTHER",
              level: rec.level,
              notes: rec.notes,
              battle_type: rec.battle_type || "DBR",
              mirror_type: rec.mirror_type || "RAN/RAN",
              has_ascr: Boolean(rec.has_ascr),
              clear_lamp: displayedLamp,
              true_lamp: trueLamp,
              lamp_reason: `OBS 停靠面板自适应识别 (${dynGauge.player_side || "?"} · Gauge ${dynGauge.gauge_pct}%)`,
              dj_level: rec.dj_level,
              score: rec.ex_score,
              score_rate: rec.score_rate,
              miss_count: rec.miss_count,
              pgreat: rec.pgreat,
              great: rec.great,
              good: rec.good,
              bad: rec.bad,
              poor: rec.poor,
              fast: rec.fast,
              slow: rec.slow,
              combo_break: rec.combo_break,
              source: "streaming",
              image_path: "stream:obs-dock"
            }
          };
        }
      }
      this.fallbackGaugePresent = false;

      // 4. IDLE / Menu — check PLAY -> IDLE fast-skip fallback!
      // Wait 6 consecutive IDLE frames (~9s) so normal PLAY -> STAGE CLEAR -> RESULT transitions (4-6s)
      // never prematurely trigger fallback before the RESULT screen appears.
      this.state = "IDLE";
      this.lastResultFingerprint = null;
      if (this.playSession && Date.now() - this.playSession.lastSeenMs < 20000) {
        this.idleFramesAfterPlay++;
        if (this.idleFramesAfterPlay >= 6) {
          const fallbackRec = this._buildPlayIdleFallback();
          this.playSession = null;
          this.idleFramesAfterPlay = 0;
          if (fallbackRec) {
            return { state: "RESULT", result: fallbackRec, fromPlayFallback: true };
          }
        }
      }
      return { state: "IDLE" };
    }
  }

  window.ObsWsV5Client = ObsWsV5Client;
  window.DirectCapture1080pEngine = DirectCapture1080pEngine;
})();

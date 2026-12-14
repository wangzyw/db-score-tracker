(function() {
function analyzeGaugeAndMaskCanvas(canvas) {
  try {
    const w = canvas.width;
    const h = canvas.height;
    const ctx = canvas.getContext("2d");
    if (!ctx || w < h || w < 200 || h < 150) {
      return { has_gauge: false };
    }

  // Helper to scan a horizontal side [xStartRatio..xEndRatio] for the Gauge Box above USE OPTION
  function scanSide(xStartRatio, xEndRatio, sideLabel) {
    const sx1 = Math.floor(w * xStartRatio);
    const sx2 = Math.floor(w * xEndRatio);
    const sy1 = Math.floor(h * 0.02);
    const sy2 = sideLabel === "1P" ? Math.floor(h * 0.35) : Math.floor(h * 0.42);
    const sw = sx2 - sx1;
    const sh = sy2 - sy1;
    const refH = sideLabel === "1P" ? (h * 0.33) : (h * 0.32);
    const imgData = ctx.getImageData(sx1, sy1, sw, sh).data;

    const bgMask = new Uint8Array(sw * sh);
    const colHits = new Float32Array(sw);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const idx = (y * sw + x) * 4;
        const r = imgData[idx];
        const g = imgData[idx + 1];
        const b = imgData[idx + 2];
        const isRedBg = r > 34 && r - g >= 20 && r * 10 >= g * 16 && g < 65 && b < 85;
        const isGrnBg = g > 16 && g - r >= 6 && g * 10 >= r * 13 && r < 55 && b < 85 && b <= g + 12;
        if (isRedBg || isGrnBg) {
          bgMask[y * sw + x] = isRedBg ? 2 : 1;
          colHits[x]++;
        }
      }
    }

    let cFirst = -1, cLast = -1, activeCols = 0;
    for (let x = 0; x < sw; x++) {
      if (colHits[x] / refH > 0.26) {
        if (cFirst === -1) cFirst = x;
        cLast = x;
        activeCols++;
      }
    }
    if (sideLabel === "1P" && cFirst >= 0) {
      const minW = Math.floor(w * 0.25);
      let gap = 0;
      for (let x = cFirst + minW; x <= cLast; x++) {
        if (colHits[x] / refH < 0.15) {
          gap++;
          if (gap >= 6) {
            cLast = x - gap;
            break;
          }
        } else {
          gap = 0;
        }
      }
    } else if (sideLabel === "2P" && cFirst >= 0 && (cLast - cFirst) > Math.floor(w * 0.345)) {
      const searchLo = Math.max(cFirst, cLast - Math.floor(w * 0.33));
      const searchHi = Math.max(searchLo, cLast - Math.floor(w * 0.28));
      let minVal = Infinity, bestX = searchLo;
      for (let x = searchLo; x <= searchHi; x++) {
        if (colHits[x] < minVal) {
          minVal = colHits[x];
          bestX = x;
        }
      }
      cFirst = bestX;
    }

    const cSpan = Math.max(1, cLast - cFirst + 1);
    const rowHits = new Float32Array(sh);
    let rFirst = -1, rLast = -1, activeRows = 0;
    if (cFirst >= 0 && cLast > cFirst) {
      for (let y = 0; y < sh; y++) {
        let rCount = 0;
        for (let x = cFirst; x <= cLast; x++) {
          if (bgMask[y * sw + x] > 0) rCount++;
        }
        rowHits[y] = rCount / cSpan;
      }
      const minH = Math.floor(cSpan * 0.48);
      let gap = 0;
      for (let y = 0; y < sh; y++) {
        if (rowHits[y] > 0.42) {
          if (rFirst === -1) rFirst = y;
          rLast = y;
          gap = 0;
          activeRows++;
        } else if (rFirst !== -1 && rowHits[y] < 0.18) {
          gap++;
          if (y - rFirst < minH && gap >= 4) {
            rFirst = -1;
            rLast = -1;
            activeRows = 0;
            gap = 0;
          }
        } else {
          gap = 0;
        }
      }
      if (rFirst >= 0) {
        gap = 0;
        for (let y = rFirst + minH; y <= rLast; y++) {
          if (rowHits[y] < 0.18) {
            gap++;
            if (gap >= 3) {
              rLast = y - gap;
              break;
            }
          } else {
            gap = 0;
          }
        }
        let peakRow = 0;
        for (let y = Math.max(rFirst, rLast - 25); y <= rLast; y++) {
          if (rowHits[y] > peakRow) peakRow = rowHits[y];
        }
        if (peakRow >= 0.82) {
          let trim = 0;
          while (rLast > rFirst + minH && trim < 10 && rowHits[rLast] < 0.78) {
            rLast--;
            trim++;
          }
        }
      }
    }
    return {
      hasGauge: activeRows >= 10 && activeCols >= 15,
      score: activeRows * activeCols,
      side: sideLabel,
      gx1: sx1 + Math.max(0, cFirst),
      gx2: sx1 + Math.max(10, cLast),
      gy1: sy1 + Math.max(0, rFirst),
      gy2: sy1 + Math.max(10, rLast)
    };
  }

  // Check 2P right side and 1P left side
  const rightCand = scanSide(0.50, 0.98, "2P");
  const leftCand = scanSide(0.01, 0.48, "1P");
  const best = (leftCand.hasGauge && (!rightCand.hasGauge || leftCand.score > rightCand.score * 1.15)) ? leftCand : rightCand;

  const hasGauge = best.hasGauge;
  const playerSide = best.side;
  const gy1 = hasGauge ? best.gy1 : (playerSide === "1P" ? Math.floor(h * 0.04) : Math.floor(h * 0.175));
  let gy2 = hasGauge ? best.gy2 : (playerSide === "1P" ? Math.floor(h * 0.28) : Math.floor(h * 0.375));
  const gx1 = hasGauge ? best.gx1 : (playerSide === "1P" ? Math.floor(w * 0.02) : Math.floor(w * 0.620));
  const gx2 = hasGauge ? best.gx2 : (playerSide === "1P" ? Math.floor(w * 0.36) : Math.floor(w * 0.925));
  const bw = Math.max(10, gx2 - gx1);

  // Critical safeguard: if only the top red 80%..100% strip was matched (because the lower green half was very dark),
  // enforce the full Gauge Box height right down to above USE OPTION (~0.55 * bw)!
  if (gy2 - gy1 < bw * 0.45) {
    gy2 = Math.max(gy2, Math.min(Math.floor(h * 0.395), gy1 + Math.floor(bw * 0.55)));
  }
  let bh = Math.max(10, gy2 - gy1);

  function medianOf(arr) {
    if (!arr.length) return 0;
    const s = Float32Array.from(arr).sort();
    const m = s.length >> 1;
    return s.length & 1 ? s[m] : (s[m - 1] + s[m]) * 0.5;
  }

  // Step 1b: Rectify tilted Gauge Box into an upright horizontal rectangle before measuring!
  // The top 20% of the Gauge Box is always dark red background across its width; fit its slope kTilt (dy/dx)
  // and vertically de-skew each column x by dy = Math.round(kTilt * (x - bw * 0.5)).
  const padY = Math.min(Math.floor(bw * 0.12), gy1, h - gy2);
  const rawY1 = Math.max(0, gy1 - padY);
  const rawY2 = Math.min(h, gy2 + padY);
  const rawH = Math.max(10, rawY2 - rawY1);
  const rawData = ctx.getImageData(gx1, rawY1, bw, rawH).data;

  const xsT = [], ysT = [];
  const ySearchHi = Math.min(rawH - 7, padY + Math.floor(bh * 0.45));
  for (let x = Math.floor(bw * 0.08); x < Math.floor(bw * 0.92); x++) {
    for (let y = 0; y < ySearchHi; y++) {
      let redRun = 0;
      for (let dy = 0; dy < 6; dy++) {
        const i = ((y + dy) * bw + x) * 4;
        const r = rawData[i], g = rawData[i + 1], b = rawData[i + 2];
        if (r > 34 && r - g >= 20 && r * 10 >= g * 16 && g < 65 && b < 85) redRun++;
      }
      if (redRun >= 5) {
        xsT.push(x);
        ysT.push(y);
        break;
      }
    }
  }

  const xsB = [], ysB = [];
  const yBotLo = Math.max(6, padY + Math.floor(bh * 0.50));
  for (let x = Math.floor(bw * 0.08); x < Math.floor(bw * 0.92); x++) {
    for (let y = rawH - 1; y > yBotLo; y--) {
      let boxRun = 0;
      for (let dy = 0; dy < 6; dy++) {
        const i = ((y - dy) * bw + x) * 4;
        const r = rawData[i], g = rawData[i + 1], b = rawData[i + 2];
        const isRed = r > 34 && r - g >= 20 && r * 10 >= g * 16 && g < 65 && b < 85;
        const isGrn = g > 16 && g - r >= 6 && g * 10 >= r * 13 && r < 55 && b < 85 && b <= g + 12;
        if (isRed || isGrn) boxRun++;
      }
      if (boxRun >= 5) {
        xsB.push(x);
        ysB.push(y);
        break;
      }
    }
  }

  let kTop = 0, kBot = 0;
  if (xsT.length >= 20) {
    const mid = xsT.length >> 1;
    const xl = medianOf(xsT.slice(0, mid)), yl = medianOf(ysT.slice(0, mid));
    const xr = medianOf(xsT.slice(mid)), yr = medianOf(ysT.slice(mid));
    if (xr > xl + 10) kTop = Math.max(-0.18, Math.min(0.18, (yr - yl) / (xr - xl)));
  }
  if (xsB.length >= 20) {
    const mid = xsB.length >> 1;
    const xl = medianOf(xsB.slice(0, mid)), yl = medianOf(ysB.slice(0, mid));
    const xr = medianOf(xsB.slice(mid)), yr = medianOf(ysB.slice(mid));
    if (xr > xl + 10) kBot = Math.max(-0.18, Math.min(0.18, (yr - yl) / (xr - xl)));
  }

  let kTilt = 0;
  if (Math.abs(kTop) >= 0.045) {
    if (kTop * kBot > 0) {
      kTilt = (kTop + kBot) * 0.5;
    } else {
      kTilt = kTop;
    }
  } else if (Math.abs(kBot) >= 0.045) {
    kTilt = kBot;
  }

  let boxData;
  if (Math.abs(kTilt) >= 0.045) {
    const uData = new Uint8ClampedArray(bw * rawH * 4);
    const xMid = bw * 0.5;
    for (let x = 0; x < bw; x++) {
      const dy = Math.round(kTilt * (x - xMid));
      for (let y = 0; y < rawH; y++) {
        const sy = y + dy;
        if (sy >= 0 && sy < rawH) {
          const dstIdx = (y * bw + x) * 4;
          const srcIdx = (sy * bw + x) * 4;
          uData[dstIdx] = rawData[srcIdx];
          uData[dstIdx + 1] = rawData[srcIdx + 1];
          uData[dstIdx + 2] = rawData[srcIdx + 2];
          uData[dstIdx + 3] = 255;
        }
      }
    }
    const uHits = new Float32Array(rawH);
    let uFirst = -1, uLast = -1;
    for (let y = 0; y < rawH; y++) {
      let rCount = 0, redCount = 0;
      for (let x = 0; x < bw; x++) {
        const i = (y * bw + x) * 4;
        const r = uData[i], g = uData[i + 1], b = uData[i + 2];
        const isRed = r > 34 && r - g >= 20 && r * 10 >= g * 16 && g < 65 && b < 85;
        const isGrn = g > 16 && g - r >= 6 && g * 10 >= r * 13 && r < 55 && b < 85 && b <= g + 12;
        if (isRed || isGrn) {
          rCount++;
          if (isRed) redCount++;
        }
      }
      uHits[y] = rCount / bw;
      if (uFirst === -1) {
        if (redCount / bw > 0.35) {
          uFirst = y;
          uLast = y;
        }
      } else if (uHits[y] > 0.42) {
        uLast = y;
      }
    }
    if (uFirst >= 0 && (uLast - uFirst) >= 20) {
      const minH = Math.floor(bw * 0.48);
      let gap = 0;
      for (let y = uFirst + minH; y <= uLast; y++) {
        if (uHits[y] < 0.18) {
          gap++;
          if (gap >= 3) {
            uLast = y - gap;
            break;
          }
        } else {
          gap = 0;
        }
      }
      if (uLast - uFirst < bw * 0.45) {
        uLast = Math.min(rawH - 1, uFirst + Math.floor(bw * 0.55));
      }
      bh = uLast - uFirst + 1;
      boxData = uData.subarray(uFirst * bw * 4, (uLast + 1) * bw * 4);
    } else {
      boxData = uData.subarray(padY * bw * 4, (padY + bh) * bw * 4);
    }
  } else {
    boxData = rawData.subarray(padY * bw * 4, (padY + bh) * bw * 4);
  }

  // Step 2a: Distinguish Gauge Type strictly by Lower-Half background color (y = 55%..88%, x = 42%..85%)
  const lowR = [], lowG = [];
  for (let y = Math.floor(bh * 0.55); y < Math.floor(bh * 0.88); y += 2) {
    for (let x = Math.floor(bw * 0.42); x < Math.floor(bw * 0.85); x += 2) {
      const i = (y * bw + x) * 4;
      lowR.push(boxData[i]);
      lowG.push(boxData[i + 1]);
    }
  }
  const lowRMean = medianOf(lowR);
  const lowGMean = medianOf(lowG);
  const isHard = lowRMean > lowGMean + 25 && lowRMean > 32;

  // Step 2b: Self-calibrating Red Zone bounds [yRedTop .. borderY] using row medians
  const xLo = Math.floor(bw * 0.30), xHi = Math.floor(bw * 0.75);
  const midR = new Float32Array(bh);
  const midG = new Float32Array(bh);
  for (let y = 0; y < bh; y++) {
    const rRow = [], gRow = [];
    for (let x = xLo; x < xHi; x += 2) {
      const i = (y * bw + x) * 4;
      rRow.push(boxData[i]);
      gRow.push(boxData[i + 1]);
    }
    midR[y] = medianOf(rRow);
    midG[y] = medianOf(gRow);
  }

  let yRedTop = Math.floor(bh * 0.04);
  for (let y = 0; y < bh; y++) {
    if (midR[y] - midG[y] >= 18) {
      yRedTop = y;
      break;
    }
  }

  let borderY = Math.floor(bh * 0.44);
  if (!isHard) {
    for (let y = yRedTop + 9; y < bh; y++) {
      if (midG[y] > midR[y] + 5) {
        borderY = y;
        break;
      }
    }
  }
  const redZoneH = Math.max(10, borderY - yRedTop);
  const borderRatio = Number((redZoneH / Math.max(1, bh - yRedTop)).toFixed(3));

  // Step 2c: Dual-zone Continuous Curve Tracking (using median background reference)
  const midRedBg = (() => {
    const vals = [];
    const yEnd = Math.max(yRedTop + 5, borderY - 5);
    for (let y = yRedTop + 4; y < yEnd; y++) {
      for (let x = xLo; x < xHi; x += 2) {
        vals.push(boxData[(y * bw + x) * 4]);
      }
    }
    return vals.length ? medianOf(vals) : 80;
  })();

  const midGrnBg = (() => {
    const vals = [];
    for (let y = borderY + 6; y < bh - 6; y++) {
      for (let x = xLo; x < xHi; x += 2) {
        vals.push(boxData[(y * bw + x) * 4 + 1]);
      }
    }
    return vals.length ? medianOf(vals) : 32;
  })();

  let gaugePct = 65;
  if (!isHard) {
    const yScanLo = yRedTop + 2;
    const yScanHi = bh - 6;
    const lineBand = Math.max(2, Math.floor(bh * 0.012));

    function lineY(x) {
      let bestY = null, bestV = 60.0;
      for (let y = yScanLo; y < yScanHi; y++) {
        const nearBorder = Math.abs(y - borderY) <= lineBand;
        const i = (y * bw + x) * 4;
        const pr = boxData[i], pg = boxData[i + 1], pb = boxData[i + 2];
        const gV = pg - Math.max(pr, pb) + (pg - midGrnBg);
        const rV = pr - Math.max(pg, pb) + (pr - midRedBg);
        // Only skip the faint border divider for green/weak pixels; a bright red curve
        // sitting right at 80% (on/just above borderY) must still be tracked!
        if (!nearBorder && pg >= 90 && pg - midGrnBg >= 28 && pg >= pr && pg >= pb - 5 && gV >= bestV) {
          bestY = y;
          bestV = gV;
        }
        const rThr = Math.abs(kTilt) >= 0.045 ? 135 : 140;
        const rDiff = Math.abs(kTilt) >= 0.045 ? 30 : 35;
        if (pr >= rThr && pr - midRedBg >= rDiff && (!nearBorder || pr - Math.max(pg, pb) >= 45) && rV >= bestV) {
          bestY = y;
          bestV = rV;
        }
      }
      return bestY;
    }

    const linePts = {};
    const xs = [];
    for (let x = bw - 2; x > Math.floor(bw * 0.5); x--) {
      const ly = lineY(x);
      if (ly !== null) {
        linePts[x] = ly;
        xs.push(x);
      }
    }

    let endY = null;
    const tol = Math.max(8, bh * 0.08);
    for (const x of xs) {
      const nb = [];
      for (let xx = x - 6; xx < x; xx++) {
        if (linePts[xx] !== undefined && Math.abs(linePts[xx] - linePts[x]) <= tol) {
          nb.push(linePts[xx]);
        }
      }
      if (nb.length >= 4) {
        const vals = [linePts[x], ...nb.slice(-3)].sort((a, b) => a - b);
        endY = (vals[Math.floor((vals.length - 1) / 2)] + vals[Math.ceil((vals.length - 1) / 2)]) / 2;
        break;
      }
    }

    if (endY !== null) {
      const scaleBot = bh - 6;
      const scaleTop = yRedTop;
      // Detect EASY GAUGE (red zone ~20-25% height, borderY = 80%)
      // vs ASSIST EASY GAUGE (red zone ~40-44% height, borderY = 60%)!
      const borderPct = borderRatio >= 0.32 ? 60 : 80;
      if (endY <= borderY) {
        gaugePct = Math.round(borderPct + (100 - borderPct) * (borderY - endY) / Math.max(1, borderY - scaleTop));
      } else {
        gaugePct = Math.round(borderPct * (scaleBot - endY) / Math.max(1, scaleBot - borderY));
        gaugePct = Math.min(borderPct - 1, gaugePct);
      }
      gaugePct = Math.max(0, Math.min(100, gaugePct));
    }
  } else {
    gaugePct = 100;
  }

  const inRedZone = !isHard && gaugePct >= 80;

  // Quick CLEAR TYPE red-FAILED check below USE OPTION
  let isFailed = false;
  try {
    const bwNorm = Math.max(0.14, (gx2 - gx1) / w);
    const gy2Norm = gy2 / h;
    const aspect = (w && h) ? (w / h) : (4 / 3);
    const vUnit = Math.min(bwNorm * aspect * 0.725, (0.985 - gy2Norm) / 1.92);
    const cx1 = Math.max(0, Math.floor((gx1 / w + 0.54 * bwNorm) * w));
    const cy1 = Math.max(0, Math.floor((gy2Norm + 0.24 * vUnit) * h));
    const cx2 = Math.min(w, Math.ceil((gx1 / w + 0.90 * bwNorm) * w));
    const cy2 = Math.min(h, Math.ceil((gy2Norm + 0.38 * vUnit) * h));
    if (cx2 > cx1 + 4 && cy2 > cy1 + 4) {
      const cpx = ctx.getImageData(cx1, cy1, cx2 - cx1, cy2 - cy1).data;
      let redOnly = 0;
      const ctot = (cx2 - cx1) * (cy2 - cy1);
      for (let i = 0; i < cpx.length; i += 4) {
        const cr = cpx[i], cg = cpx[i + 1], cb = cpx[i + 2];
        if ((cr > 110 && cr - cb > 45 && cb < 90) || (cr > 165 && cr - cg > 55 && cr - cb > 55)) redOnly++;
      }
      isFailed = redOnly / ctot > 0.024;
    }
  } catch (_) {}

  return {
    has_gauge: hasGauge,
    player_side: playerSide,
    gauge_box: {
      x1: Number((gx1 / w).toFixed(3)),
      y1: Number((gy1 / h).toFixed(3)),
      x2: Number((gx2 / w).toFixed(3)),
      y2: Number((gy2 / h).toFixed(3))
    },
    border_80_ratio: borderRatio,
    is_hard: isHard,
    is_failed: isFailed,
    green_ratio_bottom: isHard ? 0.0 : 1.0,
    gauge_pct: gaugePct,
    red_zone_spike: 0,
    green_zone_spike: 0,
    in_red_zone: inRedZone
  };
  } catch (err) {
    console.warn("analyzeGaugeAndMaskCanvas error:", err);
    return { has_gauge: false };
  }
}
window.analyzeGaugeAndMaskCanvas = analyzeGaugeAndMaskCanvas;

})();

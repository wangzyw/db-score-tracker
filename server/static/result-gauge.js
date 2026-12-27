/* Gauge geometry and lamp measurement; side hint is optional. */
(function(global){
"use strict";
function analyzeGaugeAndMaskCanvas(canvas,sideHint=null) {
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

    let frame1P=null, frameUncertain=false;
    function fitGaugeRightFrame1P(){
      // Coarse scan restricted to the right side of the 1P gauge. On FAILED
      // screens the dark-red mask can continue past the player panel; it is
      // used as inside evidence only, never to certify the location of the rim.
      const span=cLast-cFirst;
      if(span<.20*w)return null;
      const xLo=Math.max(cFirst+Math.floor(w*.20),4);
      const xHi=Math.min(sw-5,cLast+Math.floor(w*.025),cFirst+Math.floor(w*.44));
      const dy=Math.max(2,Math.round(w/550));
      const yLo=Math.floor(h*.07)-sy1, yHi=Math.min(sh-5,Math.floor(h*.255)-sy1);
      const ym=(yLo+yHi)/2, candidates=[];
      const value=(x,y)=>{
        const i=(y*sw+x)*4;
        return Math.min(imgData[i],imgData[i+1],imgData[i+2]);
      };
      for(let y=yLo;y<=yHi;y+=dy){
        for(let x=xLo;x<=xHi;x++){
          const ridge=value(x,y);
          if(ridge<68 || ridge<value(x-1,y) || ridge<value(x+1,y))continue;
          if(ridge-Math.max(value(x-3,y),value(x+3,y))<27)continue;
          if(!bgMask[y*sw+x-3]&&!bgMask[y*sw+x-5]&&!bgMask[y*sw+x-8])continue;
          candidates.push([x,y,ridge]);
        }
      }
      if(!candidates.length)return null;
      const bins=new Float32Array(sw);
      let best=null;
      for(let q=-12;q<=12;q++){
        const a=q*.01;bins.fill(0);
        for(const [x,y,v] of candidates){
          const b=Math.round(x-a*(y-ym));
          if(b>=0&&b<sw)bins[b]+=Math.min(v,150);
        }
        for(let b=xLo;b<=xHi;b++){
          const score=bins[b]+.60*((bins[b-1]||0)+(bins[b+1]||0));
          if(!best||score>best.score)best={a,b,score};
        }
      }
      const points=candidates.filter(([x,y])=>Math.abs(x-best.b-best.a*(y-ym))<2);
      const distinct=new Set(points.map(p=>p[1]));
      const scanCount=Math.floor((yHi-yLo)/dy)+1;
      if(distinct.size<scanCount*.48||
         Math.max(...distinct)-Math.min(...distinct)<(yHi-yLo)*.72)return null;
      const n=points.length,mx=points.reduce((z,p)=>z+p[0],0)/n,my=points.reduce((z,p)=>z+p[1],0)/n;
      const denom=points.reduce((z,p)=>z+(p[1]-my)**2,0);
      if(denom<100)return null;
      const a=points.reduce((z,p)=>z+(p[1]-my)*(p[0]-mx),0)/denom;
      if(Math.abs(a)>.14)return null;
      const f=y=>sx1+mx+a*(y-my);
      return {rightCenter:f(ym), rightLine:[[f(yLo),yLo+sy1],[f(yHi),yHi+sy1]],
        support:distinct.size/scanCount, slope:a};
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
      frame1P=fitGaugeRightFrame1P();
      // Never cut a 1P gauge because its color seed is wider than a ratio alone.
      // The silver rim is measured independently of the color's right extent.
      if(frame1P){
        frame1P.seedRight=sx1+cLast;
        const inset=Math.max(1,Math.round(w/720));
        const edge=Math.min(sw-1,Math.round(frame1P.rightCenter-sx1)-inset);
        if(edge>cFirst) cLast=edge;
        frame1P.usedRight=sx1+cLast;
      }else if(cLast-cFirst>Math.floor(w*.345)){
        frameUncertain=true;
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
    const candGx1 = sx1 + Math.max(0, cFirst);
    const candGx2 = sx1 + Math.max(10, cLast);
    const candGy1 = sy1 + Math.max(0, rFirst);
    const candGy2 = sy1 + Math.max(10, rLast);
    const candHasGauge = activeRows >= 10 && activeCols >= 15;
    let score = activeRows * activeCols;

    // Discriminate true Gauge Box from dark-red FAILED checkerboard background:
    // 1) Normal/Easy/Assist gauge has a dark-green lower half (bgMask === 1)
    // 2) ALL gauges (including HARD) have the orange "USE OPTION" pill directly below the left ~28% of the box
    if (candHasGauge && cLast > cFirst && rLast > rFirst) {
      let lowGrn = 0, lowTot = 0;
      const yMid = rFirst + Math.floor((rLast - rFirst) * 0.45);
      for (let y = yMid; y <= rLast; y += 2) {
        for (let x = cFirst; x <= cLast; x += 2) {
          lowTot++;
          if (bgMask[y * sw + x] === 1) lowGrn++;
        }
      }
      if (lowTot > 0 && (lowGrn / lowTot) >= 0.25) score *= 2.0;

      const candBw = Math.max(10, candGx2 - candGx1);
      const ox1 = Math.max(0, candGx1);
      const ox2 = Math.min(w, candGx1 + Math.floor(candBw * 0.28));
      const oy1 = Math.min(h - 1, candGy2);
      const oy2 = Math.min(h, candGy2 + Math.max(6, Math.floor(candBw * 0.14)));
      if (ox2 > ox1 + 4 && oy2 > oy1 + 3) {
        const opx = ctx.getImageData(ox1, oy1, ox2 - ox1, oy2 - oy1).data;
        let orangeCnt = 0;
        const oTot = (ox2 - ox1) * (oy2 - oy1);
        for (let i = 0; i < opx.length; i += 4) {
          const or = opx[i], og = opx[i + 1], ob = opx[i + 2];
          if (or > 160 && og > 80 && og < 220 && ob < 95 && or - ob > 85) orangeCnt++;
        }
        if (orangeCnt / oTot >= 0.08) score *= 3.0;
      }
    }

    return {
      hasGauge: candHasGauge,
      score,
      side: sideLabel,
      gx1: candGx1,
      gx2: candGx2,
      gy1: candGy1,
      gy2: candGy2,
      frame1P,frameUncertain
    };
  }

  // Check 2P right side and 1P left side
  // A unique independently matched USE OPTION tab fixes the candidate side.
  // With no orientation evidence, retain the original two-side scan.
  let best;
  if(sideHint==="1P")best=scanSide(0.01,0.48,"1P");
  else if(sideHint==="2P")best=scanSide(0.50,0.98,"2P");
  else{
    const rightCand=scanSide(0.50,0.98,"2P"),leftCand=scanSide(0.01,0.48,"1P");
    best=(leftCand.hasGauge&&(!rightCand.hasGauge||leftCand.score>rightCand.score))?leftCand:rightCand;
  }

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

  const {borderRatio,isHard,gaugePct,inRedZone}=global.IIDXResultLamp.readGaugeCurve({boxData,bw,bh,kTilt,medianOf});
  const isFailed=global.IIDXResultLamp.quickFailed({ctx,gx1,gx2,gy2,w,h});

  return {
    has_gauge: hasGauge,
    player_side: playerSide,
    gaugeFrame1P: best.frame1P || null,
    gaugeFrameUncertain: best.frameUncertain===true,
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

 global.IIDXResultGauge={analyze:analyzeGaugeAndMaskCanvas};
})(window);

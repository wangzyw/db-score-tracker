/* BATTLE option text: extraction, OCR corroboration and pure token parsing. */
(function(global){
"use strict";
  function cleanText(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }

  function extractOptionBandCanvas(canvas, rect) {
    const x1 = Math.max(0, Math.floor(rect.x1 * canvas.width));
    const y1 = Math.max(0, Math.floor(rect.y1 * canvas.height));
    const x2 = Math.min(canvas.width, Math.ceil(rect.x2 * canvas.width));
    const y2 = Math.min(canvas.height, Math.ceil(rect.y2 * canvas.height));
    const sw = Math.max(1, x2 - x1), sh = Math.max(1, y2 - y1);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const px = ctx.getImageData(x1, y1, sw, sh).data;
    const gray = new Uint8Array(sw * sh);
    let minV = 255, maxV = 0;
    for (let i = 0, p = 0; i < px.length; i += 4, p++) {
      const v = Math.min(px[i], px[i + 1], px[i + 2]);
      gray[p] = v;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const thresh = Math.max(95, (minV + maxV) * 0.48);
    const mask = new Uint8Array(sw * sh);
    for (let p = 0; p < gray.length; p++) mask[p] = gray[p] > thresh ? 1 : 0;
    const maxRun = Math.round(sw * 0.18);
    for (let y = 0; y < sh; y++) {
      let x = 0;
      while (x < sw) {
        if (!mask[y * sw + x]) { x++; continue; }
        let e = x;
        while (e < sw && mask[y * sw + e]) e++;
        if (e - x > maxRun) for (let k = x; k < e; k++) mask[y * sw + k] = 0;
        x = e;
      }
    }
    const rowOn = [];
    for (let y = 0; y < sh; y++) {
      let cnt = 0;
      for (let x = 0; x < sw; x++) cnt += mask[y * sw + x];
      rowOn.push(cnt >= Math.max(3, sw * 0.03) && cnt <= sw * 0.65);
    }
    let bestY1 = 0, bestY2 = sh, bestScore = -1, curS = -1;
    for (let y = 0; y <= sh; y++) {
      if (y < sh && rowOn[y]) {
        if (curS < 0) curS = y;
      } else if (curS >= 0) {
        const h = y - curS;
        if (h >= 5 && h <= sh * 0.68) {
          let sum = 0;
          for (let yy = curS; yy < y; yy++) for (let xx = 0; xx < sw; xx++) sum += mask[yy * sw + xx];
          if (sum > bestScore) { bestScore = sum; bestY1 = curS; bestY2 = y; }
        }
        curS = -1;
      }
    }
    const bh = Math.max(4, bestY2 - bestY1);
    const tmp = document.createElement("canvas");
    tmp.width = sw;
    tmp.height = bh;
    const tctx = tmp.getContext("2d");
    const id = tctx.createImageData(sw, bh);
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < sw; x++) {
        const v = mask[(bestY1 + y) * sw + x] ? 0 : 255;
        const p = (y * sw + x) * 4;
        id.data[p] = id.data[p + 1] = id.data[p + 2] = v;
        id.data[p + 3] = 255;
      }
    }
    tctx.putImageData(id, 0, 0);
    const out = document.createElement("canvas");
    out.width = sw * 2 + 24;
    out.height = bh * 2 + 24;
    const octx = out.getContext("2d");
    octx.fillStyle = "#fff";
    octx.fillRect(0, 0, out.width, out.height);
    octx.drawImage(tmp, 12, 12, sw * 2, bh * 2);
    return out;
  }

  function parse(optionText){
    const optUpper = optionText.toUpperCase().replace(/\s+/g, "");

    const optAlpha = optUpper.replace(/0/g, "O").replace(/1/g, "I");
    // Strictly require BATTLE marker (with common OCR typo tolerance) so Normal DP with OFF/MIR or RAN/RAN is rejected
    const isBattle = /BATT|BATL|BAIT|ATTLE|TTLE|8ATT|RATT/.test(optAlpha);
    const battleType = /MIR/.test(optAlpha) ? "DBM" : (/RAN|RAIN|RAK/.test(optAlpha) ? "DBR" : "DBM");
    const mirrorType = battleType === "DBR" ? "RAN/RAN"
      : (/MIR\/?OFF/.test(optUpper) ? "MIR/OFF"
        : (/MIR\/?MIR/.test(optUpper) ? "MIR/MIR" : "OFF/MIR"));
    const mirrorDesc = mirrorType === "RAN/RAN" ? "随机 (DBR: 1P/2P RAN)"
      : (mirrorType === "MIR/OFF" ? "左M (1P MIR / 2P OFF)"
        : (mirrorType === "MIR/MIR" ? "双M (1P MIR / 2P MIR)" : "右M (1P OFF / 2P MIR)"));
    const hasAscr = /A.?SCR|A.?SC[IR]|ASCR|SGR|ASC|ASCH/i.test(optUpper);

    return {isBattle,battleType,mirrorType,mirrorDesc,hasAscr};
  }
  async function read({canvas,worker,optRect,optionAnchor,recognizeRegion}){
    const optCanvas = optionAnchor?null:extractOptionBandCanvas(canvas, optRect);
    const optRec = optionAnchor?null:await worker.recognize(optCanvas);
    let optionText = optionAnchor?.optionText || cleanText(optRec?.data.text || "");
    if (!/BATT|BATL|BAIT|ATTLE|TTLE|8ATT|RATT/.test(optionText.toUpperCase().replace(/\s+/g, "").replace(/0/g, "O").replace(/1/g, "I"))) {
      // The white-component mask may erase a tilted option row. Retry the same region without it.
      const retry = await recognizeRegion(worker, canvas, optRect, 3);
      const battleLine = retry.text.split(/\r?\n/).find(line =>
        /\bBATTLE\b/i.test(line) && /\b(?:RAN|MIR|OFF|A[- ]?SCR)\b/i.test(line)
      );
      if (battleLine) optionText = cleanText(battleLine);
    }
    return {optionText,...parse(optionText)};
  }
  async function readAnchored({worker,canvas,q,textLeft,textRight,textHeight,edgeY,rightPanel,independentRight,prior,W,H,slope,channel,clamp}){
      const opts=document.createElement("canvas");
      opts.width=(textRight-textLeft)*3+24;opts.height=textHeight*3+24;
      const oc=opts.getContext("2d");oc.fillStyle="white";oc.fillRect(0,0,opts.width,opts.height);
      global.IIDXResultGeometry.drawRectifiedColumns(canvas,oc,{
        left:textLeft,right:textRight,topAt:edgeY,heightAt:textHeight,targetHeight:textHeight*3,scaleX:3,padX:12,padY:12
      });
      let text=cleanText((await worker.recognize(opts)).data.text||"");
      const reliableOptionText=t=>/BATTLE/.test(t.toUpperCase()) && (independentRight?/(?:OFF|RAN|MIR)(?:OFF|RAN|MIR)/.test(t.toUpperCase().replace(/[^A-Z]/g,"")):/(?:OFF|RAN|MIR)/.test(t.toUpperCase()));
      const needsSuffixRead=()=>!text.toUpperCase().replace(/[^A-Z]/g,"").includes("ASCR") &&
        (q.clippedTemplate || (rightPanel && /(?:OFF|MIR|RAN)[^A-Z]*A.{0,7}$/i.test(text)));
      if(!reliableOptionText(text)||needsSuffixRead()){
        const cand=[];
        const append=(canvas,m,dy,minWhite)=>{
          const pc=canvas.getContext("2d"), px=pc.getImageData(0,0,canvas.width,canvas.height);
          for(let k=0;k<px.data.length;k+=4){
            const ink=Math.min(px.data[k],px.data[k+1],px.data[k+2]);
            const v=m===1?(ink>=minWhite?0:255):255-Math.max(0,Math.min(255,(ink-64)*1.52));
            px.data[k]=px.data[k+1]=px.data[k+2]=v;
          }
          pc.putImageData(px,0,0);
        };
        await worker.setParameters({tessedit_pageseg_mode:"7"});
        try{
          for(const [dy,m,t] of [[-2,1,136],[1,1,147],[0,2,135],[-3,2,135]]){
            const c=document.createElement("canvas"); c.width=(textRight-textLeft)*3+30;c.height=(textHeight+4)*3+24;
            const pc=c.getContext("2d");pc.fillStyle="#000";pc.fillRect(0,0,c.width,c.height);
            global.IIDXResultGeometry.drawRectifiedColumns(canvas,pc,{
              left:textLeft,right:textRight,topAt:x=>edgeY(x)+dy-2,heightAt:textHeight+4,
              targetHeight:(textHeight+4)*3,scaleX:3,padX:15,padY:12
            });
            append(c,m,dy,t);
            const s=cleanText((await worker.recognize(c)).data.text||"");cand.push(s);
            if(reliableOptionText(s)&&(!reliableOptionText(text)||/ASCR/.test(s.toUpperCase().replace(/[^A-Z]/g,"")))){text=s;if(/ASCR/.test(s.toUpperCase().replace(/[^A-Z]/g,"")))break;}
          }
        } finally {await worker.setParameters({tessedit_pageseg_mode:"6"});}

      }
      const label=document.createElement("canvas"), tx=q.start+5, ty=q.first+2;
      const tw=q.width-12, th=q.last-q.first-3;
      label.width=tw*4+24;label.height=th*4+24;
      const cc=label.getContext("2d");cc.fillStyle="#fff";cc.fillRect(0,0,label.width,label.height);
      for(let y=0;y<th;y++)for(let x=0;x<tw;x++){
        const r=channel(x+tx,y+ty,0),g=channel(x+tx,y+ty,1);
        const value=clamp((r*.55+g*.45-84)*3.8,0,255);
        cc.fillStyle="rgb("+value+","+value+","+value+")";cc.fillRect(x*4+12,y*4+12,4,4);
      }
      const words=q.textConfirmedOnly?cleanText((await worker.recognize(label)).data.text||"").toUpperCase().replace(/[^A-Z]/g,""):"";
      // On a low-resolution 2P photo the small black letters in USE OPTION
      // can be unreadable even though the sloping orange band and adjacent
      // BATTLE text are clear. Corroborate the tab against the independently
      // detected gauge's bottom-left corner. Never infer BATTLE from shape.
      const gb=prior?.gauge_box,gw=gb?(gb.x2-gb.x1)*W:0;
      const gaugeAgrees=rightPanel && gw>0 && Math.abs(q.start-gb.x1*W)<gw*.075 &&
        Math.abs(q.first-gb.y2*H)<gw*.085 && q.width/gw>.17 && q.width/gw<.29;
      if((q.textConfirmedOnly&&!gaugeAgrees&&!/^USEO[PF]TION$/.test(words))||!reliableOptionText(text)){return {accepted:false,words,text};}
      if(needsSuffixRead()){
        let confirmed=0;
        await worker.setParameters({tessedit_pageseg_mode:"7",tessedit_char_whitelist:"ABCDEFGHIJKLMNOPQRSTUVWXYZ /-"});
        try{
          for(const [sk,offset] of [[slope,0],[slope,3],[0,0],[0,3],[0,6]]){
            const c=document.createElement("canvas");c.width=384;c.height=86;
            const cx=c.getContext("2d");cx.fillStyle="#111";cx.fillRect(0,0,c.width,c.height);
            const x0=textLeft+(textRight-textLeft)*.54,x1=Math.min(W-3,textRight+(textRight-textLeft)*.095);
            const mid=(textLeft+textRight)/2, top=(edgeY(textLeft)+edgeY(textRight))/2+offset;
            for(let u=0;u<360;u++){
              const x=x0+(x1-x0)*u/359;
              cx.drawImage(canvas,x,top+sk*(x-mid)-3,1,textHeight+8,12+u,12,1,62);
            }
            const g=cx.getImageData(0,0,c.width,c.height);
            for(let k=0;k<g.data.length;k+=4){const z=g.data,v=Math.min(z[k],z[k+1],z[k+2]);z[k]=z[k+1]=z[k+2]=255-Math.min(255,Math.max(0,(v-86)*2.3));}
            cx.putImageData(g,0,0);
            const s=cleanText((await worker.recognize(c)).data.text||"").toUpperCase().replace(/[^A-Z]/g,"");
            if(s.includes("ASCR"))confirmed++;
          }
        }finally{await worker.setParameters({tessedit_pageseg_mode:"6",tessedit_char_whitelist:""});}
        if(confirmed>=2)text+=" A-SCR";
      }
      return {accepted:true,text};
  }
  async function readLongRail({worker,canvas,textLeft,textRight,h,top,text}){
        const shortText=text;
        const corrected=document.createElement("canvas");
        corrected.width=(textRight-textLeft)*3+24;corrected.height=h*3+24;
        const cc=corrected.getContext("2d");cc.fillStyle="#fff";cc.fillRect(0,0,corrected.width,corrected.height);
        global.IIDXResultGeometry.drawRectifiedColumns(canvas,cc,{left:textLeft,right:textRight,topAt:top,heightAt:h,targetHeight:h*3,scaleX:3,padX:12,padY:12});
        const longText=cleanText((await worker.recognize(corrected)).data.text||"");
        const cleanOptions=t=>t.toUpperCase().replace(/[^A-Z]/g,"");
        const code=t=>{const z=cleanOptions(t);return [z.includes("BATTLE"),z.match(/(OFF|RAN|MIR)(OFF|RAN|MIR)/)?.[0]||"",z.includes("ASCR")];};
        // The short tab corroborated the exact candidate and its existing
        // text. Prefer the full-long-rail OCR only when the option tokens
        // agree, otherwise retain the proven text while exposing both reads.
        const a=code(shortText),b=code(longText);
        if(a[0]&&a[1]&&a.every((v,i)=>v===b[i]))text=longText;
        return {text,longText,shortText};
  }
  global.IIDXBattleOption={cleanText,parse,read,readAnchored,readLongRail};
})(window);

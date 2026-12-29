/* One badge renderer for single-photo preview and multi-photo exports. */
(function(global){
  "use strict";
  function classified(value){
    const text=String(value??"").trim();
    return text&&!/^(?:(?:\d+)?DBM\s+)?(?:未划分|未分類|未分类|unclassified|null|none|[-—])$/i.test(text)?text:null;
  }
  function badgeLabelFor(data,tier){
    const mode=String(data?.battle_type||"").toUpperCase();
    if(mode==="DBM"){
      const label=classified(tier?.dbm_label);
      return label?label.replace(/\s+/," · "):null;
    }
    if(mode==="DBR"){
      const label=classified(tier?.dbr_tier);
      return label?`DBR · ${label}`:null;
    }
    return null;
  }
  async function fetchTier(data,cache){
    if(!data?.song_key)return null;
    const q=new URLSearchParams({song_key:data.song_key,difficulty:data.difficulty||"ANOTHER"});
    const key=q.toString();
    if(cache?.has(key))return cache.get(key);
    const pending=fetch(`/api/chart-tier?${key}`).then(res=>{
      if(!res.ok)throw Error(`分级查询失败 (${res.status})`);
      return res.json();
    });
    cache?.set(key,pending);
    return pending;
  }
  function fileNameFor(data,badgeLabel){
    const title=String(data.title||"result").replace(/[^a-zA-Z0-9\u3040-\u30ff\u4e00-\u9fff_-]/g,"_").slice(0,32);
    return `${title}_${badgeLabel.replace(/[\s/\\:*?"<>|]/g,"_")}.jpg`;
  }
  async function render(file,data,tierInfo){
    if(!file||!data?.song_key)return null;
    const badgeLabel=badgeLabelFor(data,tierInfo??await fetchTier(data));
    if(!badgeLabel||!data.overlay_anchor)return null;
    const isDbm=String(data.battle_type).toUpperCase()==="DBM";
    const imgUrl=URL.createObjectURL(file);
    let canvas;
    try{
      const img=await new Promise((resolve,reject)=>{
        const image=new Image();
        image.onload=()=>resolve(image);
        image.onerror=()=>reject(Error("图片无法解码"));
        image.src=imgUrl;
      });
      const maxW = 1920;
      const scale = img.naturalWidth > maxW ? maxW / img.naturalWidth : 1;
      const cw = Math.round(img.naturalWidth * scale);
      const ch = Math.round(img.naturalHeight * scale);

      canvas = document.createElement("canvas");
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, cw, ch);

      // Compact badge matching the measured artist row, never difficulty or gauge geometry.
      const anchor = data.overlay_anchor || null;
      if (!anchor || anchor.artist_x0 == null || anchor.artist_y0 == null || anchor.artist_y1 == null) return null;
      const artistPxH = (anchor.artist_y1 - anchor.artist_y0) * ch;
      if (artistPxH <= 5 || artistPxH >= ch * .06) return null;
      const fontSize = Math.max(11, Math.min(Math.round(ch * 0.018), Math.round(artistPxH * 0.80)));
      const padX = Math.max(6, Math.round(fontSize * 0.48));
      const padY = Math.max(2, Math.round(fontSize * 0.18));

      ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      // Replace hard-to-read Unicode circled digits (①-⑳) with a crisp canvas-drawn filled circle + bold numeral
      const circledMatch = badgeLabel.match(/^(.*?)([\u2460-\u2473])(.*)$/);
      let circledInfo = null;
      let contentW = 0;
      let boxH = Math.round(fontSize + padY * 2);
      if (circledMatch) {
        const prefix = circledMatch[1];
        const numStr = String(circledMatch[2].charCodeAt(0) - 0x2460 + 1);
        const suffix = circledMatch[3];
        const prefixW = prefix ? ctx.measureText(prefix).width : 0;
        const suffixW = suffix ? ctx.measureText(suffix).width : 0;
        const circleR = Math.max(7, Math.round(fontSize * (numStr.length > 1 ? 0.62 : 0.56)));
        const gap = Math.max(2, Math.round(fontSize * 0.10));
        contentW = prefixW + (prefix ? gap : 0) + circleR * 2 + (suffix ? gap + suffixW : 0);
        boxH = Math.max(boxH, circleR * 2 + Math.max(4, Math.round(padY * 1.5)));
        circledInfo = { prefix, numStr, suffix, prefixW, circleR, gap };
      } else {
        contentW = ctx.measureText(badgeLabel).width;
      }
      const boxW = Math.round(contentW + padX * 2);

      const position=window.IIDXResultGeometry.placeArtistBadge(anchor,cw,ch,boxW,boxH,fontSize);
      if(!position)return null;
      const {bx,by}=position;
      const radius = Math.round(boxH * 0.26);

      ctx.save();
      ctx.shadowColor = "rgba(0, 0, 0, 0.7)";
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 2;

      ctx.beginPath();
      ctx.moveTo(bx + radius, by);
      ctx.lineTo(bx + boxW - radius, by);
      ctx.quadraticCurveTo(bx + boxW, by, bx + boxW, by + radius);
      ctx.lineTo(bx + boxW, by + boxH - radius);
      ctx.quadraticCurveTo(bx + boxW, by + boxH, bx + boxW - radius, by + boxH);
      ctx.lineTo(bx + radius, by + boxH);
      ctx.quadraticCurveTo(bx, by + boxH, bx, by + boxH - radius);
      ctx.lineTo(bx, by + radius);
      ctx.quadraticCurveTo(bx, by, bx + radius, by);
      ctx.closePath();

      ctx.fillStyle = "rgba(11, 16, 32, 0.88)";
      ctx.fill();

      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      ctx.lineWidth = Math.max(1.2, ch * 0.0016);
      ctx.strokeStyle = isDbm ? "#fcd34d" : "#38bdf8";
      ctx.stroke();

      const accentColor = isDbm ? "#fcd34d" : "#38bdf8";
      ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      ctx.fillStyle = accentColor;
      ctx.textBaseline = "middle";
      const midY = by + boxH / 2;
      if (circledInfo) {
        let curX = bx + padX;
        if (circledInfo.prefix) {
          ctx.textAlign = "left";
          ctx.fillText(circledInfo.prefix, curX, midY + 0.5);
          curX += circledInfo.prefixW + circledInfo.gap;
        }
        const cx = curX + circledInfo.circleR;
        ctx.beginPath();
        ctx.arc(cx, midY, circledInfo.circleR, 0, Math.PI * 2);
        ctx.fillStyle = accentColor;
        ctx.fill();

        const numFont = Math.max(10, Math.round(fontSize * (circledInfo.numStr.length > 1 ? 0.74 : 0.88)));
        ctx.font = `900 ${numFont}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.fillStyle = "#0b1020";
        ctx.textAlign = "center";
        ctx.fillText(circledInfo.numStr, cx, midY + 0.5);

        if (circledInfo.suffix) {
          curX += circledInfo.circleR * 2 + circledInfo.gap;
          ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
          ctx.fillStyle = accentColor;
          ctx.textAlign = "left";
          ctx.fillText(circledInfo.suffix, curX, midY + 0.5);
        }
      } else {
        ctx.textAlign = "left";
        ctx.fillText(badgeLabel, bx + padX, midY + 0.5);
      }
      ctx.restore();

      const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.92));
      return blob?{blob,fileName:fileNameFor(data,badgeLabel),badgeLabel}:null;
    }finally{
      URL.revokeObjectURL(imgUrl);
      if(canvas){canvas.width=0;canvas.height=0;}
    }
  }

  // JPEG is already compressed. Store each JPEG directly in a standards-
  // compliant UTF-8 ZIP; no dependency, base64 expansion, or server upload.
  const crcTable=Uint32Array.from({length:256},(_,i)=>{
    for(let k=0;k<8;k++)i=(i&1)?0xedb88320^(i>>>1):i>>>1;
    return i>>>0;
  });
  function crc32(bytes){
    let c=0xffffffff;
    for(const b of bytes)c=crcTable[(c^b)&255]^(c>>>8);
    return (c^0xffffffff)>>>0;
  }
  async function zipFiles(files){
    if(files.length>65535)throw Error("图片数量超出 ZIP 上限");
    const local=[],central=[],encoder=new TextEncoder();
    let offset=0,centralSize=0;
    for(const file of files){
      const name=encoder.encode(file.name),bytes=new Uint8Array(await file.arrayBuffer());
      const crc=crc32(bytes),size=bytes.length;
      if(name.length>65535||size>0xffffffff||offset+30+name.length+size>0xffffffff)throw Error("图片过大");
      const header=new Uint8Array(30),h=new DataView(header.buffer);
      h.setUint32(0,0x04034b50,true);h.setUint16(4,20,true);h.setUint16(6,0x800,true);
      h.setUint16(12,0x21,true);h.setUint32(14,crc,true);
      h.setUint32(18,size,true);h.setUint32(22,size,true);h.setUint16(26,name.length,true);
      const entry=new Uint8Array(46),e=new DataView(entry.buffer);
      e.setUint32(0,0x02014b50,true);e.setUint16(4,20,true);e.setUint16(6,20,true);
      e.setUint16(8,0x800,true);e.setUint16(14,0x21,true);e.setUint32(16,crc,true);
      e.setUint32(20,size,true);e.setUint32(24,size,true);e.setUint16(28,name.length,true);
      e.setUint32(42,offset,true);
      local.push(header,name,file);central.push(entry,name);
      offset+=header.length+name.length+size;centralSize+=entry.length+name.length;
    }
    if(offset+centralSize+22>0xffffffff)throw Error("ZIP 超过容量上限");
    const end=new Uint8Array(22),v=new DataView(end.buffer);
    v.setUint32(0,0x06054b50,true);v.setUint16(8,files.length,true);v.setUint16(10,files.length,true);
    v.setUint32(12,centralSize,true);v.setUint32(16,offset,true);
    return new Blob([...local,...central,end],{type:"application/zip"});
  }

  async function renderBatch(items,{isCurrent=()=>true,onProgress=()=>{}}={}){
    const files=[],cache=new Map();let unclassified=0,unplaced=0,failed=0;
    for(const [i,data] of items.entries()){
      if(!isCurrent())return null;
      onProgress(i+1,items.length);
      try{
        const tier=await fetchTier(data,cache);
        if(!badgeLabelFor(data,tier)){unclassified++;continue;}
        if(!data._previewUrl||!data.overlay_anchor){unplaced++;continue;}
        const response=await fetch(data._previewUrl);
        if(!response.ok)throw Error("本地照片已失效");
        const out=await render(await response.blob(),data,tier);
        if(!out){unplaced++;continue;}
        const index=String(i+1).padStart(String(items.length).length+1,"0");
        files.push(new File([out.blob],`${index}_${out.fileName}`,{type:"image/jpeg"}));
      }catch(error){console.warn("Tier overlay export skipped:",error);failed++;}
    }
    return isCurrent()?{files,unclassified,unplaced,failed}:null;
  }
  global.IIDXTierOverlay={render,renderBatch,zipFiles,badgeLabelFor};
})(window);

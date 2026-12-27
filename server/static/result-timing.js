/* FAST/SLOW and COMBO BREAK; shared digit decoding on measured geometry. */
(function(global){
  "use strict";
  const {median}=global.IIDXResultGeometry;
  const {whitenessMask,extractRowDigitComps,groupCompsIntoRows,refineRowBoxes,resizeGlyphToGrid,scoreDigit,topNumberCandidates,compactRightDigits,measuredDigits,readCommonTimingRow,drawMeasured,hasTwoCounters,TIMING_BITMAP_THRESHOLDS}=global.IIDXResultDigits;
  const {cleanText}=global.IIDXBattleOption;
  function anchoredTimingRows(canvas, rx1, rx2, ry1, ry2, bw) {
    const W=canvas.width,H=canvas.height, l=Math.floor(rx1*W),t=Math.floor(ry1*H);
    const w=Math.ceil(rx2*W)-l,h=Math.ceil(ry2*H)-t;
    if(w<20||h<10)return null;
    const rgba=canvas.getContext("2d").getImageData(l,t,w,h).data;
    const span=bw*W, minRun=span*.105, maxRun=span*.30;
    const rows=[[],[]];
    for(let y=0;y<h;y++)for(let k=0;k<2;k++){
      let x=0; while(x<w){
        const on=x=>{
          const i=(y*w+x)*4,r=rgba[i],g=rgba[i+1],b=rgba[i+2];
          if(k===0)return b>=112 && (b-r)>=52 && (g-r)>=10 && g>=72;
          return r>=120 && (r-g)>=60 && (r-b)>=30;
        };
        if(!on(x)){x++;continue;}
        let e=x+1;while(e<w&&on(e)) e++;
        if(e-x>=minRun && e-x<=maxRun)rows[k].push({x,y,len:e-x}); x=e;
      }
    }
    let best=null;
    for(const a of rows[0])for(const b of rows[1]){
      const dy=b.y-a.y;
      if(dy<span*.016||dy>span*.047||Math.abs(a.x-b.x)>span*.02||Math.abs(a.len-b.len)>span*.075)continue;
      const sc=a.len+b.len-4*Math.abs(a.x-b.x)-Math.abs(a.len-b.len);
      if(!best||sc>best.sc)best={a,b,sc};
    }
    if(!best)return null;
    // The white digits end just before both aligned color bars. A narrow, independent
    // row crop excludes FAST/SLOW labels and the colored graph, unlike ranking the two
    // strongest white rows inside the whole panel.
    return [best.a,best.b].map(r=>{
      const k=r===best.a?0:1;
      const nearby=rows[k].filter(z=>Math.abs(z.x-r.x)<span*.018&&Math.abs(z.y-r.y)<span*.032&&Math.abs(z.len-r.len)<span*.045);
      if (new Set(nearby.map(z => z.y)).size < 2) return null;
      const xs=median(nearby.map(z=>z.x))+l, ys=median(nearby.map(z=>z.y))+t;
      const X=Math.round(xs-span*.111);
      const ww=Math.round(xs-span*.006)-X, hh=Math.round(span*.04);
      if (X<0 || X+ww>W || ww<10 || hh<6) return null;
      const votes=new Map();
      // Small y shifts accommodate the slope between the bar and the digits; do
      // not expand sideways into the labels or accept a read seen only once.
      for(const yOffset of [-.008,0,.008]){
        const Y=Math.round(ys+span*(yOffset-.020));
        if(Y<0||Y+hh>H)continue;
        const aa=canvas.getContext("2d").getImageData(X,Y,ww,hh).data;
        const mask=new Uint8Array(ww*hh);
        for(let z=0;z<mask.length;z++){
          const p=z*4, luma=Math.min(aa[p],aa[p+1],aa[p+2]),high=Math.max(aa[p],aa[p+1],aa[p+2]);
          mask[z]=luma-(high-luma)*.45>180?1:0;
        }
        const m={mask,w:ww,h:hh};
        const comps=extractRowDigitComps(m,Math.max(3,Math.floor(span*.013)),Math.ceil(span*.037)).filter(z=>z.cw<=span*.08);
        const choices=groupCompsIntoRows(comps,span*.016).map(row=>({boxes:refineRowBoxes(row.comps,m,4),cy:row.cy})).filter(row=>row.boxes.length);
        const row=choices.sort((a,b)=>b.boxes.length-a.boxes.length||Math.abs(a.cy-hh/2)-Math.abs(b.cy-hh/2))[0];
        const end=row&&row.boxes[row.boxes.length-1];
        if (!end || ww-(end.x+end.cw)>span*.031) continue;
        const glyphs=row.boxes.map(b=>({grid:resizeGlyphToGrid(m,b),ratio:b.cw/b.ch}));
        const val=topNumberCandidates(glyphs)[0]?.[0];
        if(val==null||val>4000)continue;
        votes.set(val,(votes.get(val)||0)+1);
      }
      return [...votes].find(([,votesForValue])=>votesForValue>=2)?.[0]??null;
    });
  }

  function read1PPhotoTiming(canvas,gauge,poorBottomY,vUnit) {
    // Identify the short adjacent blue/red timing bars on the player's side;
    // decode each row separately, from the white digits immediately before it.
    const W=canvas.width,H=canvas.height, g=gauge.gauge_box;
    const gx=g.x1*W, span=(g.x2-g.x1)*W;
    const left=Math.floor(gx+span*.16),right=Math.ceil(gx+span*.57);
    const top=Math.max(0,Math.floor((poorBottomY-.01*vUnit)*H));
    const bottom=Math.min(H,Math.ceil((poorBottomY+.31*vUnit)*H));
    if(right<=left||bottom<=top)return null;
    const w=right-left,h=bottom-top;
    const c=canvas.getContext("2d").getImageData(left,top,w,h).data;
    const runs=[[],[]];
    for(let y=0;y<h;y++)for(let color=0;color<2;color++){
      const on=x=>{
        const i=(y*w+x)*4,r=c[i],g=c[i+1],b=c[i+2];
        return color?(r>=105&&r-g>=38&&r-b>=25):(b>=105&&b-r>=43&&g-r>=9);
      };
      for(let x=0;x<w;){
        if(!on(x)){x++;continue;}
        let e=x+1;while(e<w&&on(e))e++;
        if(x+left>gx+span*.22&&x+left<gx+span*.37&&e-x>=span*.10)runs[color].push({x:x+left,y:y+top,len:e-x});
        x=e;
      }
    }
    let best=null;
    for(const b of runs[0])for(const r of runs[1]){
      const dy=r.y-b.y, dx=Math.abs(r.x-b.x);
      if(dy<span*.018||dy>span*.047||dx>span*.019)continue;
      const value=b.len+r.len-dx*4-Math.abs(dy-span*.027)*2;
      if(!best||value>best.value)best={b,r,value};
    }
    if(!best)return null;
    const bars=[best.b,best.r].map((r,k)=>{
      const group=runs[k].filter(p=>Math.abs(p.y-r.y)<span*.019&&Math.abs(p.x-r.x)<span*.012);
      if(group.length<3)return null;
      return {x:median(group.map(x=>x.x)),y:median(group.map(x=>x.y)),maxY:Math.max(...group.map(p=>p.y))};
    });
    if(!bars[0]||!bars[1])return null;
    const gap=bars[1].y-bars[0].y;
    const decode=(label,x1,y1,x2,y2,mode,refHeight)=>{
      if(x1<0||x2>W||y1<0||y2>H||x2<=x1||y2<=y1)return null;
      const rect={x1:x1/W,y1:y1/H,x2:x2/W,y2:y2/H};
      const native=Math.max(3,Math.floor(refHeight*.48));
      const mask=whitenessMask(canvas,rect,mode,.44);
      const boxes=extractRowDigitComps(mask,native,Math.ceil(refHeight*1.30));
      const rows=groupCompsIntoRows(boxes,refHeight*.45)
           .map(row=>refineRowBoxes(row.comps,mask,4)).filter(row=>row.length);
      if(rows.length!==1||rows[0].length<1||rows[0].length>4)return null;
      const row=rows[0],end=row.at(-1);
      if(mask.w-(end.x+end.cw)>span*(label==="COMBO BREAK"?.049:.029))return null;
      const glyphs=row.map(b=>({grid:resizeGlyphToGrid(mask,b),ratio:b.cw/b.ch}));
      const val=topNumberCandidates(glyphs)[0]?.[0];
      if(val==null||val>4000)return null;
      const l=Math.floor(rect.x1*W),t=Math.floor(rect.y1*H);
      return {name:label,value:val,corners:[[l,t],[l+mask.w,t],[l+mask.w,t+mask.h],[l,t+mask.h]],
        digitQuads:row.map(b=>[[l+b.x,t+b.y],[l+b.x+b.cw,t+b.y],[l+b.x+b.cw,t+b.y+b.ch],[l+b.x,t+b.y+b.ch]])};
    };
    const stabilize=(trials)=>{
      const votes=new Map();
      for(const r of trials){if(r){const a=votes.get(r.value)||[];a.push(r);votes.set(r.value,a);}}
      const stable=[...votes.values()].filter(a=>a.length>=2);
      return stable.length===1?stable[0][Math.floor(stable[0].length/2)]:null;
    };
    const timing=bars.map((r,i)=>{
      const x1=Math.floor(r.x-span*.112),x2=Math.floor(r.x-span*.004);
      const label=i===0?"FAST":"SLOW";
      return stabilize([-1,0,1].map(d=>decode(label,x1,Math.round(r.y-gap*.57)+d,
          x2,Math.round(r.y+gap*.53)+d,"white",gap)));
    });
    const cb=stabilize([-1,0,1].map(d=>decode("COMBO BREAK",Math.floor(gx+span*.79),
      Math.round(bars[0].y-gap*.72)+d,Math.ceil(gx+span*.973),Math.round(bars[0].y+gap*.83)+d,"white",gap*1.25)));
    return [...timing,cb];
  }

  function rightDigitsWithRetry(canvas,l,t,r,b,slope,combo=false){
    const primary=compactRightDigits(canvas,l,t,r,b,slope,undefined,true,combo);
    if(primary&&(!primary.adaptive||!primary.verticalClipped))return {value:primary,crops:1};
    const a=compactRightDigits(canvas,l,t-1,r,b-1,slope,undefined,true,combo),
          z=compactRightDigits(canvas,l,t+1,r,b+1,slope,undefined,true,combo);
    const agree=a&&z&&a.value===z.value?a:null;
    const intact=primary&&[a,z].find(q=>q&&!q.verticalClipped&&q.value===primary.value);
    return {value:intact||agree,crops:3};
  }
  function maxH(gap,span){return Math.max(span*.033,gap*1.06);}
  // White digit rows, not the bar centroids, set the shared crop height.
  // Only accept two physically aligned bands beside the detected colored bars.
  function readRightSmallTiming(canvas,gauge,poorY){
    const {x1:l,x2:r,span,slope}=window.IIDXResultGeometry.projectLine(gauge.optionGaugeBottomLine);
    const W=canvas.width,H=canvas.height,x0=Math.max(0,Math.round(l+span*.08)),x1=Math.min(W,Math.round(l+span*.49)),
      y0=Math.max(0,Math.round(poorY*H+span*.04)),y1=Math.min(H,Math.round(poorY*H+span*.24));
    if(x1-x0<30||y1-y0<15)return null;
    const p=canvas.getContext("2d").getImageData(x0,y0,x1-x0,y1-y0).data,w=x1-x0,h=y1-y0,rows=[[],[]];
    for(let y=0;y<h;y++)for(let k=0;k<2;k++){
      const on=x=>{const i=(y*w+x)*4,R=p[i],G=p[i+1],B=p[i+2];return k===0?B>=75&&B-R>=35&&G-R>=7:G+30<=R&&B+12<=R&&R>=75;};
      for(let x=0;x<w;){if(!on(x)){x++;continue;}let e=x+1;while(e<w&&on(e))e++;if(e-x>=span*.09&&e-x<=span*.30)rows[k].push({x:x+x0,y:y+y0,len:e-x});x=e;}
    }
    let best=null;
    for(const a of rows[0])for(const b of rows[1]){
      const d=b.y-a.y;
      if(d<span*.016||d>span*.05||Math.abs(a.x-b.x)>span*.018||Math.abs(a.len-b.len)>span*.075)continue;
      const score=a.len+b.len-4*Math.abs(a.x-b.x)-Math.abs(a.len-b.len);
      if(!best||score>best.score)best={a,b,score};
    }
    if(!best)return null;
    const centers=[best.a,best.b].map((row,i)=>{
      const nearby=rows[i].filter(z=>Math.abs(z.x-row.x)<span*.018&&Math.abs(z.y-row.y)<span*.026&&Math.abs(z.len-row.len)<span*.045);
      return {xs:median(nearby.map(z=>z.x)),ys:median(nearby.map(z=>z.y))};
    });
    const glyphBands=gauge.independentOptionAnchor
      ?window.IIDXResultGeometry.measureTimingGlyphBands(canvas,centers,span,slope):null;
    if(gauge.independentOptionAnchor&&!glyphBands)return null;
    const vals=centers.map(({xs,ys},i)=>{
      const tilt=slope;
      const rowGap=best.b.y-best.a.y;
      const l0=Math.round(xs-span*.115),r0=Math.round(xs-span*.004);
      const band=glyphBands?.[i];
      const y=band?band.center+tilt*((l0+r0)/2-band.cx):ys-tilt*span*.058,h=band?band.height:maxH(rowGap,span);
      const result=rightDigitsWithRetry(canvas,l0,Math.round(y-h/2),r0,Math.round(y+h/2),tilt);
      const read=result.value,selected=read;
      const counts=new Map(read?[[read.value,[read]]]:[]);
      return {best:selected,counts:[...counts].map(([v,a])=>[v,a.length]),xs,ys,crops:result.crops};
    });
    return {vals,best};
  }
  function readRightSmallCB(canvas,gauge,timing){
    const geo=window.IIDXResultGeometry.locateRightSmallCB(canvas,gauge,timing);
    if(!geo)return null;
    const {edge,ym,runs,span,tilt,hh,y}=geo,rows=[];
    const result=rightDigitsWithRetry(canvas,Math.round(edge-span*.21),Math.round(y-hh/2),Math.round(edge),Math.round(y+hh/2),tilt,true);
    const v=result.value;
    if(v)rows.push(v);
    const counts=new Map;for(const v of rows){const a=counts.get(v.value)||[];a.push(v);counts.set(v.value,a);}
    const rank=[...counts.values()].sort((a,b)=>b.length-a.length);
    return {best:rank[0]?.[0]??null,counts:[...counts].map(([v,a])=>[v,a.length ]),edge,ym,runs,crops:result.crops};
  }

  function readMeasuredTimingGlyphs(crop,debug,lane){
    const native=[];native.scored=Boolean(debug);
    const base=measuredDigits(crop,3,0,[88,100,113,128,142],-1,"white",native);
    if(base||!crop?.canvas)return base;
    const proof=debug?{}:null;
    const row=readCommonTimingRow(crop,[88,100,113,128,142],native,3,proof);
    if(row){
      if(debug)(debug.sharedTimingGlyphs||={})[lane]={source:"same measured crop, common row height/baseline",
        ...proof,scaled:[]};
      return row;
    }
    const src=crop.canvas,w=src.width,h=src.height;
    if(w<5||h<5)return null;
    const patch=document.createElement("canvas");patch.width=w*3;patch.height=h*3;
    patch.getContext("2d").drawImage(src,0,0,patch.width,patch.height);
    const reads=[];reads.scored=Boolean(debug);
    const refined=measuredDigits({canvas:patch,points:crop.points},3,0,TIMING_BITMAP_THRESHOLDS,-1,"white",reads);
    let accepted=null;
    if(refined&&refined.glyphs?.length>=1&&refined.glyphs.length<=4&&refined.value<=4000&&
       native.filter(x=>x.value===refined.value).length>=2){
      const gs=refined.glyphs,hs=gs.map(g=>g.ch),mh=median(hs),cy=gs.map(g=>g.y+g.ch/2);
      const complete=gs.every(g=>g.x>0&&g.y>0&&g.x+g.cw<=patch.width&&g.y+g.ch<patch.height);
      if(complete&&Math.min(...hs)>=.78*mh&&Math.max(...hs)<=1.25*mh&&
         Math.max(...cy)-Math.min(...cy)<=mh*.25&&
         patch.width-(gs.at(-1).x+gs.at(-1).cw)<=patch.width*.12){
        accepted=refined;
      }
    }
    if(debug)(debug.sharedTimingGlyphs||={})[lane]={source:"same measured crop, shared digit matcher",
      native,scaled:reads,accepted:accepted?.value??null,crops:1,points:crop.points};
    patch.width=patch.height=0;
    return accepted;
  }
  function topologyTiming(crops){
    const found=[];
    for(const crop of crops){
      if(!crop?.canvas)continue;
      const c=crop.canvas, full={x1:0,y1:0,x2:1,y2:1},h=c.height;
      const votes=new Map;
      for(const lim of [77,88,100,113,128,142]){
        const mono=document.createElement("canvas");mono.width=c.width;mono.height=c.height;
        const ctx=mono.getContext("2d");ctx.drawImage(c,0,0);
        const image=ctx.getImageData(0,0,c.width,c.height), z=image.data;
        for(let k=0;k<z.length;k+=4){
          const lo=Math.min(z[k],z[k+1],z[k+2]), hi=Math.max(z[k],z[k+1],z[k+2]);
          z[k]=z[k+1]=z[k+2]=Math.max(0,Math.min(255,(lo-95-Math.max(0,hi-lo-35)*.85)*2.8));
        }
        ctx.putImageData(image,0,0);
        const m=whitenessMask(mono,full,"white",.55,lim);
        const rows=groupCompsIntoRows(extractRowDigitComps(m,Math.floor(h*.31),Math.ceil(h*.93)),h*.33)
          .map(r=>refineRowBoxes(r.comps,m,4)).filter(r=>r.length);
        if(rows.length!==1||rows[0].length!==3)continue;
        const boxes=rows[0],rank=boxes.map(b=>scoreDigit(resizeGlyphToGrid(m,b),b.cw/b.ch));
        if(!rank[2].slice(0,3).some(x=>x[0]===8)||!hasTwoCounters(c,boxes[2]))continue;
        const prefix=rank[0][0][0]*10+rank[1][0][0], value=prefix*10+8;
        votes.set(value,(votes.get(value)||0)+1);
      }
      for(const [value,n] of votes)if(n>=2)found.push({value,points:crop.points,votes:n});
    }
    const ranked=[...new Set(found.map(x=>x.value))];
    return ranked.length===1&&found.length>=2?found[0]:null;
  }

  function readOptionStripeCB(geometry) {
    if(!geometry)return null;
    const {num,stripe,raise}=geometry;
    const m=whitenessMask(num.canvas,{x1:0,y1:0,x2:1,y2:1},"pure_white",.45,92);
    const groups=groupCompsIntoRows(extractRowDigitComps(m,Math.max(4,Math.floor(m.h*.31)),m.h),m.h*.37)
      .map(o=>refineRowBoxes(o.comps,m,4)).filter(o=>o.length);
    if(groups.length!==1)return {name:"COMBO BREAK",value:null,corners:num.points,digitQuads:[],stripe,raise};
    const boxes=groups[0];
    const val=topNumberCandidates(boxes.map(b=>({grid:resizeGlyphToGrid(m,b),ratio:b.cw/b.ch})))[0]?.[0]??null;
    return {name:"COMBO BREAK",value:val,corners:num.points,digitQuads:boxes.map(b=>num.quad(b.x,b.y,b.cw,b.ch)),
      stripe,raise};
  }

  async function read({canvas,gauge,optionAnchor,recovered,aspect,gx1,gx2,gy2,bw,vUnit,stepPx,clamp,checkpoint,cropDebug,debugRect,workerFor,tight,rightPanel,offAngle1P,measuredPoorY,measuredNumbers,missCount}){
    // 1b. Instant Bitmap Extraction for FAST / SLOW & COMBO BREAK (<2ms)
    const poorBottomY = measuredPoorY == null
      ? gy2 + 1.62 * vUnit : measuredPoorY + stepPx * .55 / canvas.height;

    const stripeGeometry=new Map(),stripeRead=new Map();
    const locateStripe=g=>{
      if(!stripeGeometry.has(g))stripeGeometry.set(g,window.IIDXResultGeometry.locateOptionStripeCB(canvas,g,poorBottomY));
      return stripeGeometry.get(g);
    };
    const readStripe=g=>{
      if(!stripeRead.has(g))stripeRead.set(g,readOptionStripeCB(locateStripe(g)));
      return stripeRead.get(g);
    };
    await checkpoint("读取 FAST／SLOW 和 CB");
    let fast = null;
    let slow = null;
    const calibratedTiming = [];
    try {
      const fsRect = {
        x1: clamp(gx1 + 0.10 * bw), x2: clamp(gx1 + 0.38 * bw),
        y1: clamp(poorBottomY + 0.005 * vUnit), y2: clamp(poorBottomY + 0.25 * vUnit)
      };
      debugRect("FAST / SLOW（原区域）", fsRect, "violet");
      const fsm = whitenessMask(canvas, fsRect, "pure_white");
      const fsStepPx = 0.055 * vUnit * canvas.height;
      const fsComps = extractRowDigitComps(fsm, Math.max(4, Math.floor(fsStepPx * 0.42)), Math.floor(fsStepPx * 1.35));
      const fsRows = groupCompsIntoRows(fsComps, fsStepPx * 0.48)
        .map((r) => ({ ...r, boxes: refineRowBoxes(r.comps, fsm, 4) }))
        .filter((r) => r.boxes.length > 0);
      if (fsRows.length >= 2) {
        // Pick the 2 rows with highest total ink (FAST above SLOW)
        const top2 = fsRows
          .slice()
          .sort((a, b) => b.comps.reduce((s, c) => s + c.count, 0) - a.comps.reduce((s, c) => s + c.count, 0))
          .slice(0, 2)
          .sort((a, b) => a.cy - b.cy);
        const buildRowCands = (boxes) => {
          const allGlyphs = boxes.map((b) => ({ grid: resizeGlyphToGrid(fsm, b), ratio: b.cw / b.ch }));
          const merged = new Map();
          const addSet = (glyphs, penalty) => {
            if (!glyphs.length) return;
            for (const [val, sc] of topNumberCandidates(glyphs)) {
              const adj = sc - penalty;
              if (!merged.has(val) || adj > merged.get(val)) merged.set(val, adj);
            }
          };
          addSet(allGlyphs, 0);
          if (allGlyphs.length >= 2) {
            // Also try dropping 1 stray leading/trailing glyph (e.g. colored bar or label edge)
            addSet(allGlyphs.slice(1), 0.18);
            addSet(allGlyphs.slice(0, -1), 0.18);
          }
          return Array.from(merged.entries()).sort((a, b) => b[1] - a[1]);
        };
        const faCands = buildRowCands(top2[0].boxes);
        const slCands = buildRowCands(top2[1].boxes);
        // Keep each row's best OCR value independent of GREAT/GOOD. A failed
        // read stays null instead of inventing a count or replacing a better candidate.
        if (faCands.length && faCands[0][0] <= 4000) fast = faCands[0][0];
        if (slCands.length && slCands[0][0] <= 4000) slow = slCands[0][0];
        if(tight?.one){
          // A difficult glyph may need the original resolver's contrast context.
          // Keep that threshold calibration, but restrict digit readout itself to
          // a compact OBS timing-row mask and require an independent re-decode.
          const originX=Math.floor(fsRect.x1*canvas.width), originY=Math.floor(fsRect.y1*canvas.height);
          const W=canvas.width,H=canvas.height;
          [fast,slow].forEach((value,i)=>{
            const boxes=top2[i].boxes;
            if(value==null||boxes.length!==String(value).length)return;
            const l=Math.max(0,Math.min(...boxes.map(b=>b.x))-2);
            const t=Math.max(0,Math.min(...boxes.map(b=>b.y))-2);
            const r=Math.min(fsm.w,Math.max(...boxes.map(b=>b.x+b.cw))+2);
            const bot=Math.min(fsm.h,Math.max(...boxes.map(b=>b.y+b.ch))+2);
            const y0=i===0?970:987,y1=i===0?995:1014;
            if((originX+l)/W<94/1920||(originX+r)/W>184/1920||
               (originY+t)/H<y0/1080||(originY+bot)/H>y1/1080)return;
            const w=r-l,h=bot-t,mask=new Uint8Array(w*h);
            for(let yy=0;yy<h;yy++)mask.set(fsm.mask.subarray((t+yy)*fsm.w+l,(t+yy)*fsm.w+r),yy*w);
            const compact={mask,w,h};
            const components=extractRowDigitComps(compact,Math.max(4,Math.floor(fsStepPx*.42)),Math.floor(fsStepPx*1.35));
            const rows=groupCompsIntoRows(components,fsStepPx*.48)
              .map(row=>refineRowBoxes(row.comps,compact,4)).filter(row=>row.length);
            if(rows.length!==1||rows[0].length!==boxes.length)return;
            const glyphs=rows[0].map(b=>({grid:resizeGlyphToGrid(compact,b),ratio:b.cw/b.ch}));
            if(topNumberCandidates(glyphs)[0]?.[0]!==value)return;
            const xy=(x,y)=>[originX+l+x,originY+t+y];
            const quad=(x,y,w,h)=>[xy(x,y),xy(x+w,y),xy(x+w,y+h),xy(x,y+h)];
            calibratedTiming[i]={name:i===0?"FAST":"SLOW",value,corners:quad(0,0,w,h),
              digitQuads:rows[0].map(b=>quad(b.x,b.y,b.cw,b.ch)),calibrated:true};
          });
        }
      }
    } catch (_) {}

    // A camera photo can skew the timing numbers away from the Gauge-relative
    // window. Prefer trustworthy matching-bar reads per row, retaining the bitmap
    // path for broadcast captures and whenever the colored geometry is ambiguous.
    if (aspect < 1.60) {
      const anchored = anchoredTimingRows(canvas, gx1, clamp(gx1 + .46 * bw),
        clamp(poorBottomY - .03 * vUnit), clamp(poorBottomY + .35 * vUnit), bw);
      if (anchored) [fast, slow] = [anchored[0] ?? fast, anchored[1] ?? slow];
    }

    let comboBreak = null;
    try {
      // COMBO BREAK digits sit to the right of the "COMBO BREAK" text (over red diagonal stripes)
      // and extend slightly past gx2 (especially on 1P), so give generous right margin to 1.12*bw.
      // "pure_white" mode completely suppresses the red diagonal stripes behind the digits.
      const cbRect = {
        x1: clamp(gx1 + 0.62 * bw), x2: clamp(gx1 + 1.12 * bw),
        y1: clamp(poorBottomY + 0.005 * vUnit), y2: clamp(poorBottomY + 0.25 * vUnit)
      };
      debugRect("COMBO BREAK", cbRect, "violet");
      const cbm = whitenessMask(canvas, cbRect, "pure_white");
      const cbExpH = 0.075 * vUnit * canvas.height;
      const cbComps = extractRowDigitComps(cbm, Math.max(5, Math.floor(cbExpH * 0.38)), Math.floor(cbExpH * 1.45));
      const cbRows = groupCompsIntoRows(cbComps, cbExpH * 0.55)
        .map((r) => ({ ...r, boxes: refineRowBoxes(r.comps, cbm, 4) }))
        .filter((r) => r.boxes.length > 0);
      if (cbRows.length) {
        const bestCbRow = cbRows.reduce((a, b) =>
          b.comps.reduce((s, c) => s + c.count, 0) > a.comps.reduce((s, c) => s + c.count, 0) ? b : a
        );
        const cbCands = topNumberCandidates(bestCbRow.boxes.map((b) => ({ grid: resizeGlyphToGrid(cbm, b), ratio: b.cw / b.ch })));
        for (const [cv] of (rightPanel?cbCands.slice(0,1):cbCands)) {
          if (cv >= 0 && (missCount == null || cv <= missCount)) {
            comboBreak = cv;
            break;
          }
        }
        if (comboBreak == null && cbCands.length && cbCands[0][0] <= 2000) {
          comboBreak = cbCands[0][0];
        }
      }
    } catch (_) {}

    // Retain the independent legacy evidence as a safety check for digits where
    // gauge extrapolation alone cannot guarantee that an edge glyph was retained.
    const showProjected=(r,color)=>{
      if(!cropDebug)return;
      cropDebug.regions.push({name:r.name+" · "+r.value,color,points:r.corners});
      r.digitQuads.forEach((points,i)=>cropDebug.regions.push({name:r.name+" · digit "+(i+1),color,points,inner:true}));
    };
    if(tight&&(!rightPanel||aspect>=1.60)) {
      const previous=[fast,slow,comboBreak];
      const readouts=tight.secondary(previous);
      [fast,slow,comboBreak]=previous.map((old,i)=>{
        const r=readouts[i]??(tight.one?calibratedTiming[i]:null);
        if(!r || (old!==null&&old!==r.value)) return old;
        if(cropDebug && i===2) cropDebug.regions=cropDebug.regions.filter(b=>b.name!=="COMBO BREAK");
        showProjected(r,"violet");
        return r.value;
      });
      if(cropDebug && cropDebug.regions.some(r=>r.name.startsWith("FAST · ")) &&
         cropDebug.regions.some(r=>r.name.startsWith("SLOW · "))) {
        cropDebug.regions=cropDebug.regions.filter(r=>r.name!=="FAST / SLOW（原区域）");
      }
    }

    if(!tight&&offAngle1P&&gauge.gaugeFrame1P){
      const fields=read1PPhotoTiming(canvas,gauge,poorBottomY,vUnit) || [null,null,null];
      if(recovered&&fields){
        const cb=readStripe(gauge);
        if(cb){fields[2]=cb;if(cropDebug)cropDebug.regions.push({name:"CB stripes",color:"orange",points:cb.stripe});}
      }
      const val=(n)=>fields?.[n]?.value??null;
      fast=val(0);slow=val(1);comboBreak=(val(2)!==null&&(missCount===null||val(2)<=missCount))?val(2):null;
      if(cropDebug){
        cropDebug.regions=cropDebug.regions.filter(x=>x.name!=="FAST / SLOW（原区域）"&&x.name!=="COMBO BREAK");
        for(const r of fields??[])if(r)showProjected(r,"violet");
      }
    }

    if(measuredNumbers&&!rightPanel){
      const cb=measuredDigits(measuredNumbers.cb,4);
      if(cb){comboBreak=cb.value;drawMeasured(cropDebug,"COMBO BREAK",cb,"violet");}
      const line=gauge.optionGaugeBottomLine;
      const span=line[1][0]-line[0][0];
      const stripe=readStripe(gauge)?.stripe;
      const timing=window.IIDXTimingGeometry?.locate(canvas,span,stripe||measuredNumbers.cb?.points)||measuredNumbers.timing;
      if(timing){
        const specialized=timing!==measuredNumbers.timing;
        if(cropDebug)cropDebug.timingGeometry={frame:timing.frame,fast:timing.fast?.points,slow:timing.slow?.points,stripe,span};
        const innerSpan=Math.round(line[1][0]-span*.007)-Math.round(line[0][0]+span*.014);
        let f=readMeasuredTimingGlyphs(timing.fast,cropDebug,"FAST"),s=readMeasuredTimingGlyphs(timing.slow,cropDebug,"SLOW");
        if(specialized&&(!f||!s)){
          const second=window.IIDXTimingGeometry?.locate(canvas,innerSpan,stripe||measuredNumbers.cb?.points);
          f=f||measuredDigits(second?.fast,3);s=s||measuredDigits(second?.slow,3);
        }
        if(specialized&&(!f||!s||String(f.value).length<3||String(s.value).length<3)){
          const trials=[.96,.98,1.02,1.04].map(k=>window.IIDXTimingGeometry?.locate(canvas,span*k,stripe||measuredNumbers.cb?.points));
          const tryPhase=(v,field)=>{
            if(v&&String(v.value).length>=3)return v;
            const hits=trials.map(t=>measuredDigits(t?.[field],3)).filter(Boolean);
            return hits.find(x=>String(x.value).length>(v?String(v.value).length:0)&&hits.filter(z=>z.value===x.value).length>=2)||v;
          };
          f=tryPhase(f,'fast')||topologyTiming([timing.fast,...(timing.bands?.fast||[]),...trials.map(t=>t?.fast)]);
          s=tryPhase(s,'slow')||topologyTiming([timing.slow,...(timing.bands?.slow||[]),...trials.map(t=>t?.slow)]);
        }
        if(specialized&&(!f||!s)){
          const rescue=async (lane)=>{
            const worker=await workerFor('eng'), reads=[];
            try {
              await worker.setParameters({tessedit_pageseg_mode:"7",tessedit_char_whitelist:"0123456789"});
              for(const band of timing.bands?.[lane]||[]){
                if(!band?.canvas)continue;
                for(const threshold of [96,124]){
                  const cv=document.createElement("canvas");cv.width=band.canvas.width*4+28;cv.height=band.canvas.height*4+28;
                  const ctx=cv.getContext("2d");ctx.fillStyle="#111";ctx.fillRect(0,0,cv.width,cv.height);
                  ctx.imageSmoothingQuality="high";ctx.drawImage(band.canvas,14,14,cv.width-28,cv.height-28);
                  const pix=ctx.getImageData(0,0,cv.width,cv.height), z=pix.data;
                  for(let k=0;k<z.length;k+=4){const rgb=[z[k],z[k+1],z[k+2]],min=Math.min(...rgb),max=Math.max(...rgb);
                    z[k]=z[k+1]=z[k+2]=min>=threshold&&max-min<74?0:255;}
                  ctx.putImageData(pix,0,0);
                  const word=cleanText((await worker.recognize(cv)).data.text||"");
                  reads.push({word,points:band.points});
                }
              }
            }finally{await worker.setParameters({tessedit_pageseg_mode:"6",tessedit_char_whitelist:""});}
            if(cropDebug)(cropDebug.timingRetry||={})[lane]=reads.map(x=>x.word);
            const matches=reads.filter(x=>/^\d{2,4}$/.test(x.word)&&reads.filter(a=>a.word===x.word).length>=4);
            return matches.length?{value:Number(matches[0].word),points:matches[0].points,votes:matches.length}:null;
          };
          f=f||await rescue("fast");s=s||await rescue("slow");
        }
        if(f && (timing!==measuredNumbers.timing||fast===null)){fast=f.value;drawMeasured(cropDebug,"FAST",f,"violet");}
        if(s && (timing!==measuredNumbers.timing||slow===null)){slow=s.value;drawMeasured(cropDebug,"SLOW",s,"violet");}
      }
    }

    // The 2P photo path reads each timing value from the actual colored
    // bar/stripe landmarks, at the measured slope, rather than voting across
    // dozens of translated crops or the same frame at repeated template scales.
    const rightPhotoGeom=optionAnchor?.gauge||(rightPanel&&tight&&aspect<1.60?{...gauge,optionGaugeBottomLine:[[gx1*canvas.width,gy2*canvas.height],[gx2*canvas.width,gy2*canvas.height]]}:null);
    const smallRightPhoto=Boolean(rightPanel&&rightPhotoGeom);
    let smallRightVerified=false;
    if(smallRightPhoto){
      const actual=readRightSmallTiming(canvas,rightPhotoGeom,measuredPoorY);
      const cb=readRightSmallCB(canvas,rightPhotoGeom,actual);
      const f=actual?.vals[0].best,s=actual?.vals[1].best,c=cb?.best;
      fast=f?.value??null;slow=s?.value??null;comboBreak=c?.value??null;
      smallRightVerified=Boolean(f&&s&&c);
      if(cropDebug){
        cropDebug.regions=cropDebug.regions.filter(r=>!r.name.startsWith("FAST")&&!r.name.startsWith("SLOW")&&!r.name.startsWith("COMBO BREAK"));
        if(f)drawMeasured(cropDebug,"FAST",f,"violet");
        if(s)drawMeasured(cropDebug,"SLOW",s,"violet");
        if(c)drawMeasured(cropDebug,"COMBO BREAK",c,"violet");
        const line=rightPhotoGeom.optionGaugeBottomLine;
        cropDebug.timingGeometry=actual?{source:"measured colored bars",fast:f?.points,slow:s?.points,
          stripe:c?.points,span:line[1][0]-line[0][0],line}:null;
        cropDebug.smallRightGeometry={timing:actual?.vals.map(v=>v.counts),cb:cb?.counts,verified:smallRightVerified,
          bars:actual?.vals.map(v=>[v.xs,v.ys]),crops:[...(actual?.vals.map(v=>v.crops)||[]),cb?.crops??0]};
      }
    }

    const chartStripe=optionAnchor?locateStripe(optionAnchor.gauge)?.stripe:null;
    return {fast,slow,comboBreak,poorBottomY,smallRightPhoto,smallRightVerified,chartStripe};
  }
  global.IIDXResultTiming={read};
})(window);

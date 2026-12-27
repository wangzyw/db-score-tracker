/* EX score and five judgment fields, including legacy and measured geometry. */
(function(global){
  "use strict";
  const {median}=global.IIDXResultGeometry;
  const {whitenessMask,extractRowDigitComps,groupCompsIntoRows,refineRowBoxes,resizeGlyphToGrid,scoreDigit,topNumberCandidates,compactRightDigits,measuredDigits,readCommonTimingRow,drawMeasured,hasTwoCounters,TIMING_BITMAP_THRESHOLDS}=global.IIDXResultDigits;
  function readGaugeProjectedObsFields(canvas, gauge) {
    const one = gauge.player_side === "1P";
    if (!one && gauge.player_side !== "2P") return null;
    const shift=one?1340:0; // 1P RESULT panel translation in native OBS tracker.
    const W=canvas.width,H=canvas.height, q=gauge.gauge_box;
    const gx=q.x1*W, gy=q.y1*H, gr=q.x2*W, gb=q.y2*H, width=gr-gx,height=gb-gy;
    if (width<190||height<100) return null;
    const pix=canvas.getContext("2d",{willReadFrequently:true}).getImageData(0,0,W,H).data;
    const direct2P=!one&&Math.abs(W/H-16/9)<.012&&Math.abs(gx/W-1374/1920)<.045&&Math.abs(gr/W-1873/1920)<.040&&Math.abs(gy/H-72/1080)<.065&&Math.abs(gb/H-330/1080)<.060;
    const project = direct2P?(x,y)=>[x*W/1920,y*H/1080]:one ? (() => {
      // Direct, aligned cabinet frames only. A normal 16:9 canvas has a
      // 1920×1080 coordinate system; a detected 1P gauge must corroborate it.
      if (Math.abs(W/H-16/9)>.012 || Math.abs(gx/W-28/1920)>.023 ||
          Math.abs(gr/W-532/1920)>.040 || Math.abs(gy/H-70/1080)>.065 ||
          Math.abs(gb/H-329/1080)>.060) return null;
      return (x,y)=>[x*W/1920,y*H/1080];
    })() : (() => {
    const color=(x,y,mode)=>{
      const i=(y*W+x)*4,r=pix[i],g=pix[i+1],b=pix[i+2];
      const red=r>g+50&&r>b+30&&r>=80&&g<100;
      const green=g>r+14&&g>b+14&&g>=22&&g<180;
      return mode===1?red:mode===2?green:red||green;
    };
    const fit=(points,base,center)=>{
      if(points.length<45)return null;
      let best=null;
      for(let slope=-26;slope<26;slope++){
        const a=slope*.01,hist=new Uint16Array(60);
        for(const [x,y] of points){
          const k=Math.floor((y-base-a*(x-center)+90)/3);
          if(k>=0&&k<hist.length)hist[k]++;
        }
        for(let k=0;k<hist.length;k++)if(!best||hist[k]>best.n)best={a,b:k*3-88.5,n:hist[k]};
      }
      const eligible=points.filter(([x,y])=>Math.abs(y-base-best.a*(x-center)-best.b)<3.5);
      if(eligible.length<28)return null;
      const n=eligible.length, mx=eligible.reduce((s,p)=>s+p[0],0)/n,my=eligible.reduce((s,p)=>s+p[1],0)/n;
      const xx=eligible.reduce((s,p)=>s+(p[0]-mx)**2,0);
      if(xx<100)return null;
      const a=eligible.reduce((s,p)=>s+(p[0]-mx)*(p[1]-my),0)/xx;
      return {a,b:my-a*mx};
    };
    const edge=(axis,inside,from,to,base,dist,mode)=>{
      const major=axis?W:H, limit=axis?H:W, points=[];
      for(let t=Math.max(0,Math.floor(from));t<Math.min(major,Math.floor(to));t+=3){
        const start=Math.max(0,Math.floor(base-dist)-16),end=Math.min(limit,Math.ceil(base+dist)+16);
        const sums=[0];
        for(let x=start;x<end;x++)sums.push(sums.at(-1)+(axis?color(t,x,mode):color(x,t,mode)));
        const rank=x=>sums[x+5-start]-sums[x-5-start];
        for(let x=start+16;x<end-16;x++)if(rank(x+inside*7)>=8&&rank(x-inside*7)<=2&&rank(x+inside*10)>=8)points.push([t,x]);
      }
      return fit(points,base,(from+to)/2);
    };
    const left=edge(0,1,gy+.07*height,gb-.07*height,gx,width*.15,0);
    const right=edge(0,-1,gy+.07*height,gb-.07*height,gr,width*.15,0);
    const top=edge(1,1,gx+.12*width,gr-.12*width,gy,height*.17,1);
    const bottom=edge(1,-1,gx+.12*width,gr-.12*width,gb,height*.17,2);
    if(!left||!right||!top||!bottom)return null;
    const intersect=(a,b)=>{const y=(b.a*a.b+b.b)/(1-b.a*a.a);return [a.a*y+a.b,y];};
    // Corresponding color boundaries calibrated in canonical OBS coordinates.
    const base=[[1374,72],[1873,68],[1867,324],[1367,330]];
    const live=[intersect(left,top),intersect(right,top),intersect(right,bottom),intersect(left,bottom)];
    if(Math.abs(live[1][0]-live[0][0]-width)>width*.25 || Math.abs(live[3][1]-live[0][1]-height)>height*.23)return null;
    const eq=[];for(let i=0;i<4;i++){
      const [x,y]=base[i],[u,v]=live[i];eq.push([x,y,1,0,0,0,-u*x,-u*y,u]);eq.push([0,0,0,x,y,1,-v*x,-v*y,v]);
    }
    for(let i=0;i<8;i++){
      let m=i;for(let k=i+1;k<8;k++)if(Math.abs(eq[k][i])>Math.abs(eq[m][i]))m=k;
      [eq[i],eq[m]]=[eq[m],eq[i]];
      const z=eq[i][i];if(Math.abs(z)<1e-9)return null;
      for(let k=i;k<=8;k++)eq[i][k]/=z;
      for(let r=0;r<8;r++)if(r!==i){const z=eq[r][i];for(let k=i;k<=8;k++)eq[r][k]-=z*eq[i][k];}
    }
    const [a,b,c,d,e,f,g,h]=eq.map(r=>r[8]);
    return (x,y)=>{const z=g*x+h*y+1;return [(a*x+b*y+c)/z,(d*x+e*y+f)/z];};
    })();
    if(!project)return null;
    const rectify=(x,y,w,h)=>{
      const corners=[project(x,y),project(x+w,y),project(x+w,y+h),project(x,y+h)];
      if(corners.some(([x,y])=>!Number.isFinite(x)||!Number.isFinite(y)||x<1||x>=W-2||y<1||y>=H-2))return null;
      const out=document.createElement("canvas");out.width=w;out.height=h;
      const ctx=out.getContext("2d");const patch=ctx.createImageData(w,h);
      for(let yy=0;yy<h;yy++)for(let xx=0;xx<w;xx++){
        const [sx,sy]=project(x+xx+.5,y+yy+.5),ix=Math.floor(sx),iy=Math.floor(sy),fx=sx-ix,fy=sy-iy;
        const p=(yy*w+xx)*4, i=(iy*W+ix)*4;
        for(let k=0;k<3;k++){
          patch.data[p+k]=pix[i+k]*(1-fx)*(1-fy)+pix[i+4+k]*fx*(1-fy)+pix[i+W*4+k]*(1-fx)*fy+pix[i+W*4+4+k]*fx*fy;
        }
        patch.data[p+3]=255;
      }
      ctx.putImageData(patch,0,0);
      return {out,corners};
    };
    const read=(name,x,y,w,h,mode,maxRunRatio,nativePixels=false,minWhite=105)=>{
      let map=(xx,yy)=>project(x+xx,y+yy);
      let patch;
      if(nativePixels){
        const p=project(x,y),q=project(x+w,y+h);
        const left=Math.ceil(p[0]),top=Math.ceil(p[1]),right=Math.floor(q[0]),bottom=Math.floor(q[1]);
        if(left<0||top<0||right>W||bottom>H||right<=left||bottom<=top)return null;
        const out=document.createElement("canvas");out.width=right-left;out.height=bottom-top;
        out.getContext("2d").drawImage(canvas,left,top,out.width,out.height,0,0,out.width,out.height);
        w=out.width;h=out.height;
        patch={out,corners:[[left,top],[right,top],[right,bottom],[left,bottom]]};
        map=(xx,yy)=>[left+xx,top+yy];
      }else patch=rectify(x,y,w,h);
      if(!patch)return null;
      const {out,corners}=patch;
      const mask=whitenessMask(out,{x1:0,y1:0,x2:1,y2:1},mode,maxRunRatio,minWhite);
      const cs=extractRowDigitComps(mask,Math.ceil(h*.27),Math.ceil(h*.95));
      const rows=groupCompsIntoRows(cs,h*.23).map(row=>({...row,boxes:refineRowBoxes(row.comps,mask,4)})).filter(row=>row.boxes.length);
      let row=rows.sort((a,b)=>b.comps.reduce((n,c)=>n+c.count,0)-a.comps.reduce((n,c)=>n+c.count,0))[0];
      const candidates=row?topNumberCandidates(row.boxes.map(b=>({grid:resizeGlyphToGrid(mask,b),ratio:b.cw/b.ch}))):[];
      const digitQuads=(row?.boxes??[]).map(b=>[
        map(b.x,b.y),map(b.x+b.cw,b.y),
        map(b.x+b.cw,b.y+b.ch),map(b.x,b.y+b.ch)]);
      let value=candidates[0]?.[0]??null;
      // At 720–1200px a closed lower stroke can make the projected 8
      // template resemble 9. The actual two enclosed counters identify 8,
      // independently of EX and every other row.
      if(!one&&name==="GOOD"&&value!=null&&String(value).endsWith("9")&&
         hasTwoCounters(out,row.boxes.at(-1)))value-=1;
      if(!one){out.width=out.height=0;}
      return {name,corners,digitQuads,boxes:row?.boxes??[],value};
    };
    const score=read("SCORE",1705-shift,545,164,37,"cyan");
    if (score?.value == null || score.value<300 || score.boxes.length<3) return null;
    const labels=["PGREAT","GREAT","GOOD","BAD","POOR"], yRows=[785,813,841,869,896];
    const solutions=new Map();
    // The reference row is 21 px tall. Allow at most 12 px shared registration
    // error from gauge color edges: less than half any 27–28 px judge row pitch.
    for(const offset of [-12,-9,-6,-3,0,3,6,9,12]){
      const fields=yRows.map((y,i)=>read(labels[i],1721-shift,y+offset,134,21,"white"));
      if(fields.some(r=>r?.value==null || r.boxes.length===0 || r.boxes.length>4))continue;
      const numbers=fields.map(r=>r.value);
      if(one&&numbers[0]*2+numbers[1]!==score.value)continue;
      const k=numbers.join("/");
      const set=solutions.get(k)||[];
      set.push({offset,fields,numbers}); solutions.set(k,set);
    }
    const stable=[...solutions.values()].filter(set=>set.length>=2);
    if(stable.length!==1)return null;
    const choice=stable[0][Math.floor(stable[0].length/2)];
    // 2P only validates the independently chosen row phase; no alternate phase can be chosen by its checksum.
    if(!one&&2*choice.numbers[0]+choice.numbers[1]!==score.value)return null;
    const poor=choice.fields[4];
    const poorY=median(poor.digitQuads.map(quad=>quad.reduce((s,p)=>s+p[1],0)/4));
    // One continuous black numeral column, from first GREAT/PGREAT to POOR.
    // Each fixed OBS row is entirely inside this gauge-projected quadrilateral.
    const topY = 785 + choice.offset, bottomY = 896 + 21 + choice.offset;
    const judgeColumn = [project(1721-shift,topY),project(1855-shift,topY),
      project(1855-shift,bottomY),project(1721-shift,bottomY)];
    const secondary=(previous)=>(one?[
      ["FAST",96,975,82,20,4000],["SLOW",96,991,82,22,4000],
      ["COMBO BREAK",442,974,103,29,2000]
    ]:[
      ["FAST",1445,980,77,23,4000],["SLOW",1440,998,78,22,4000],
      ["COMBO BREAK",1803,977,82,28,2000]
    ]).map(([label,x,y,w,h,limit],i)=>{
      // These small regions may be shifted down/up in the gauge-only projection
      // when a phone JPEG is rescaled. Only promote a compact read corroborated by
      // the independent legacy reader, never borrow digits from an adjacent row.
      const old=previous[i];
      if(old==null)return null;
      const offsets=one?[-6,-3,0,3,6]:[-24,-21,-18,-15,-12,-9,-6,-3,0,3,6,9];
      const votes=[];
      for(const minWhite of one?[105,130,155]:[105])
        for(const nativePixels of one?[false,true]:[false]) for(const dx of [0,4,-4,8,-8,12]){
        for(const offset of offsets){
          const r=read(label,x+dx,y+offset,w,h,"pure_white",.39,nativePixels,minWhite);
          if(r?.value!==old||r.value>limit||r.boxes.length>4)continue;
          const cropW=nativePixels?r.corners[1][0]-r.corners[0][0]:w;
          const cropH=nativePixels?r.corners[3][1]-r.corners[0][1]:h;
          const edge=r.boxes.some(b=>b.x===0||b.x+b.cw>=cropW-1||b.y===0||b.y+b.ch>=cropH-1);
          if(!edge)votes.push({minWhite,nativePixels,dx,offset,r});
        }
      }
      const stable=votes.find(v=>votes.some(w=>w.minWhite===v.minWhite&&w.nativePixels===v.nativePixels&&w.dx===v.dx&&Math.abs(w.offset-v.offset)===3));
      return stable?.r??null;
    });
    // First find the title's colored lettering in its own band. Treat the
    // subtitle/artist and chart metadata separately; the legacy banner can
    // supply chart metadata without replacing a corroborated compact title.
    const titleX=one?665:680,titleY=one?961:936,titleW=one?675:640,titleH=one?31:79;
    let title=rectify(titleX,titleY,titleW,titleH);
    let titleTight=one && Boolean(title);
    if(title&&!one){
      const w=title.out.width,h=title.out.height;
      const px=title.out.getContext("2d").getImageData(0,0,w,h).data;
      const rows=new Uint16Array(h),cols=new Uint16Array(w);
      const hit=one?(i)=>Math.min(px[i],px[i+1],px[i+2])>=135
        :(i)=>px[i]>=135&&px[i+2]>=145&&px[i]-px[i+1]>=23&&px[i+2]-px[i+1]>=27;
      for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(hit((y*w+x)*4))rows[y]++;
      let best=null;
      for(let y=0;y<h;){
        if(rows[y]<12){y++;continue;}
        let z=y+1,weight=rows[y];while(z<h&&rows[z]>=12)weight+=rows[z++];
        if(z-y>=4&&(!best||weight>best.weight))best={y,z,weight};
        y=z;
      }
      if(best){
        const top=Math.max(0,best.y-10),end=Math.min(h,best.z+10);
        for(let y=top;y<end;y++)for(let x=0;x<w;x++)if(hit((y*w+x)*4))cols[x]++;
        const found=[...cols.keys()].filter(x=>cols[x]>=3);
        const left=found[0]-14,right=found.at(-1)+15;
        if(found.length>=20&&right-left>=55&&left>=0&&right<=w&&end-top>=20){
          title=rectify(titleX+left,titleY+top,right-left,end-top);titleTight=Boolean(title);
        }
      }
    }
    const artist=one?rectify(760,995,480,31):rectify(680,980,640,55);
    const metadata=one?rectify(685,1025,560,51):rectify(675,1015,560,60);
    return {one,score,...choice,poorY,judgeColumn,secondary,title,titleTight,artist,metadata};
  }


  // Pixel template from the genuine USE OPTION tab; only its left 12 corner columns were removed.
  function readRightColoredJudgeRows(canvas,gauge){
    const L=gauge.optionGaugeBottomLine;
    if(!L)return null;
    const [[l,ly],[r,ry]]=L,span=r-l,base=(ly+ry)/2,m=(ry-ly)/span;
    const W=canvas.width,H=canvas.height,p=canvas.getContext("2d").getImageData(0,0,W,H).data;
    const center=l+.54*span;
    const prof=[];
    for(let k=Math.floor(.64*span);k<Math.min(H-base-3,span*1.22);k++){
      const cnt=[0,0,0];
      for(let x=Math.round(l+.42*span);x<Math.round(l+.63*span);x++){
        const y=Math.round(base+k+m*(x-center)),i=(y*W+x)*4,R=p[i],G=p[i+1],B=p[i+2];
        if(R>=110&&G>=72&&R-B>37&&G-B>25&&R-G<80)cnt[0]++;
        if(R>=100&&G>=40&&R-G>30&&R-B>40&&G-B>8)cnt[1]++;
        if(R>=100&&R-G>42&&R-B>25&&G<125)cnt[2]++;
      }
      prof[k]=cnt;
    }
    const peak=(y,c)=>{
      let s=0;for(let k=-2;k<=2;k++)s+=prof[Math.round(y)+k]?.[c]||0;return s;
    };
    const choices=[];
    for(let pitch=span*.043;pitch<=span*.065;pitch+=.35){
      for(let first=span*.73;first<=span*.99;first+=.6){
        const cols=[0,0,1,2];
        const vals=cols.map((c,i)=>peak(first+(i+1)*pitch,c));
        const score=vals.reduce((s,v)=>s+v,0)-Math.abs(pitch/span-.052)*span*2;
        if(Math.min(...vals)<span*.028*3)continue;
        choices.push({pitch,first,vals,score});
      }
    }
    if(!choices.length)return null;
    choices.sort((a,b)=>b.score-a.score);
    const g=choices[0], out=[];
    const slope=(ry-ly)/span;
    for(let i=0;i<5;i++){
      const run=(tilt,dy,wider=false)=>{
        const y=base+g.first+i*g.pitch+tilt*((l+.774*span)-center)+dy,h=g.pitch*.97;
        return compactRightDigits(canvas,Math.round(l+(wider?.595:.62)*span),Math.round(y-h/2),
          Math.round(l+.92*span),Math.round(y+h/2),tilt,[52,79,108,140,160],false,false,true);
      };
      const complete=v=>v&&!v.verticalClipped&&!v.leadingClipped;
      const direct=run(slope,0),reads=[direct];
      let win=complete(direct)?direct:null;
      // Four-digit PGREAT can begin at the predicted column boundary.
      // Expand that edge only when the actual leading component touches it;
      // the newly intact glyph must independently agree with the first read.
      if(!win&&direct?.leadingClipped){
        const wider=run(slope,0,true);reads.push(wider);
        if(complete(wider)&&wider.value===direct.value)win=wider;
      }
      // The five-row label profile can be locally flatter than the option
      // rail on a tilted small photo. Retry only the clipped row, on the
      // measured horizontal row center, and require agreeing intact glyphs.
      if(!win){
        const a=run(0,-2),b=run(0,0);reads.push(a,b);
        if(complete(a)&&complete(b)&&a.value===b.value)win=a;
        else if(a&&b&&direct&&a.value===b.value&&a.value===direct.value&&(complete(a)||complete(b)))win=complete(a)?a:b;
        // If the two horizontal registrations and the measured row agree
        // but both still touch the top/bottom boundary, use the observed
        // clipping direction for ONE additional correction. The corrected
        // complete glyphs must corroborate those independent pixel reads.
        if(!win&&reads.length<4&&a&&b&&a.value===b.value&&(!direct||direct.value===a.value)){
          const top=a.glyphs.some(g=>g.y===0)&&b.glyphs.some(g=>g.y===0);
          const bottom=a.verticalClipped&&b.verticalClipped&&!top;
          if(top||bottom){
            const z=run(0,top?-Math.max(4,Math.round(g.pitch*.27)):Math.max(3,Math.round(g.pitch*.20)));
            reads.push(z);
            if(complete(z)&&z.value===a.value)win=z;
          }
        }
      }
      out.push({win,reads:reads.filter(Boolean).map(v=>v.value),crops:reads.length});
    }
    return {g,out};
  }

  // A single affine draw into a compact digit patch; never draw the full photo once per column.
  // Independently read the cyan printed SCORE glyphs on a measured 2P
  // rail crop. The high-cyan row is measured before digit segmentation:
  // bright rail/background pixels outside that row cannot join the glyphs.
  function readRightCyanScoreFace(c){
    const w=c.width,h=c.height,p=c.getContext("2d").getImageData(0,0,w,h).data;
    if(w<45||h<9)return null;
    const ink=new Float32Array(w*h),sample=[],xEnd=Math.floor(w*.91);
    for(let y=0;y<h;y++)for(let x=0;x<xEnd;x++){
      const i=y*w+x,j=i*4, R=p[j],G=p[j+1],B=p[j+2];
      const v=ink[i]=Math.max(0,Math.min(G,B)-.8*R);
      sample.push(v);
    }
    sample.sort((a,b)=>a-b);
    const high=sample[Math.floor(sample.length*.92)],mid=sample[Math.floor(sample.length*.45)];
    if(high<85||high-mid<20)return null;
    const row=new Float32Array(h), cut=Math.max(high*.63,mid+(high-mid)*.30);
    for(let y=0;y<h;y++)for(let x=0;x<xEnd;x++)if(ink[y*w+x]>=cut)row[y]++;
    const active=Math.max(...row)*.27, peak=row.indexOf(Math.max(...row));
    let t=peak,b=peak+1;
    while(t>0&&row[t-1]>=active)t--;
    while(b<h&&row[b]>=active)b++;
    if(b-t<w*.066||b-t>w*.205||Math.max(...row)<w*.12)return null;
    const height=b-t, trials=[];
    for(const f of [.62,.70,.78,.85]){
      const threshold=Math.max(high*f,mid+(high-mid)*.26),mask=new Uint8Array(w*h);
      for(let y=t;y<b;y++)for(let x=0;x<xEnd;x++)mask[y*w+x]=ink[y*w+x]>=threshold?1:0;
      const m={mask,w,h};
      const boxes=refineRowBoxes(extractRowDigitComps(m,Math.max(4,Math.floor(height*.55)),Math.ceil(height*1.05)),m,4);
      if(boxes.length<3||boxes.length>4)continue;
      const hs=boxes.map(g=>g.ch),mh=median(hs),cy=boxes.map(g=>g.y+g.ch/2),pitch=boxes.slice(1).map((g,i)=>g.x+g.cw/2-(boxes[i].x+boxes[i].cw/2)),mp=median(pitch);
      if(Math.min(...hs)<mh*.78||Math.max(...hs)>mh*1.24||Math.max(...cy)-Math.min(...cy)>mh*.25||pitch.some(v=>Math.abs(v-mp)>mp*.28))continue;
      if(boxes.at(-1).x+boxes.at(-1).cw<w*.62)continue;
      const ds=boxes.map(g=>scoreDigit(resizeGlyphToGrid(m,g),g.cw/g.ch));
      const confidence=ds.reduce((z,d)=>z+Math.min(.95,d[0][1]),0)/ds.length;
      if(ds.some(d=>d[0][1]<.31||d[0][1]-d[1][1]<.04)||confidence<.52)continue;
      const num=Number(ds.map(d=>d[0][0]).join(""));
      if(num<300)continue;
      trials.push({num,m,boxes,ds,confidence,threshold,row:[t,b]});
    }
    const grouped=new Map;for(const q of trials){const a=grouped.get(q.num)||[];a.push(q);grouped.set(q.num,a);}
    const rank=[...grouped.values()].sort((a,b)=>b.length-a.length);
    const best=rank[0];
    if(!best||best.length<2||best.length<=(rank[1]?.length||0))return {best:null,reads:trials.map(q=>[q.num,q.confidence,q.threshold,q.row])};
    return {best:best.slice().sort((a,b)=>b.confidence-a.confidence)[0],reads:trials.map(q=>[q.num,q.confidence,q.threshold,q.row])};
  }

  function measuredScore(canvas,gauge){
    const L=gauge.optionGaugeBottomLine;if(!L)return null;
    const [[gx,yl],[gr,yr]]=L,span=gr-gx,base=(yl+yr)/2;
    const crop=window.IIDXResultGeometry.optionParallelCrop(canvas,gauge,Math.max(0,Math.round(gx+.47*span)),
      Math.round(base+.29*span),Math.min(canvas.width-1,Math.round(gr+.082*span)),Math.round(base+.67*span));
    if(!crop)return null;
    const c=crop.canvas,w=c.width,h=c.height,cx=c.getContext("2d");
    const image=cx.getImageData(0,0,w,h),p=image.data;
    const ink=new Float32Array(w*h), prof=new Float32Array(h);
    const clip=v=>Math.max(0,Math.min(1,v));
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const i=(y*w+x)*4,v=Math.min(p[i+1],p[i+2]), z=clip((v-p[i]-16)/84)*clip((v-103)/97);
      ink[y*w+x]=z;prof[y]+=z;
    }
    const Lp=Array.from(prof,(v,y)=>.50*v+.20*((prof[y-1]||0)+(prof[y+1]||0))+.05*((prof[y-2]||0)+(prof[y+2]||0)));
    const opts=[];
    for(let y=2;y<h-2;y++){
      if(Lp[y]<Math.max(5,w*.044)||Lp[y]<Math.max(...Lp.slice(y-2,y+3)))continue;
      let lo=y,hi=y;while(lo>0&&Lp[lo-1]>=Lp[y]*.39)lo--;while(hi<h-1&&Lp[hi+1]>=Lp[y]*.39)hi++;
      if((hi-lo+1)/span<.018||(hi-lo+1)/span>.085)continue;
      const merit=Lp[y]/w-Math.abs(.29+y/span-.462)*.69;
      opts.push({lo:Math.max(0,lo-3),hi:Math.min(h,hi+4),merit});
    }
    opts.sort((a,b)=>b.merit-a.merit);
    const r=opts[0];if(!r)return null;
    const z=document.createElement("canvas");z.width=w;z.height=r.hi-r.lo;
    const zx=z.getContext("2d"),m=zx.createImageData(w,z.height);
    for(let y=r.lo;y<r.hi;y++)for(let x=0;x<w;x++){const i=((y-r.lo)*w+x)*4,v=255*ink[y*w+x];m.data[i]=m.data[i+1]=m.data[i+2]=v;m.data[i+3]=255;}
    zx.putImageData(m,0,0);
    return measuredDigits({canvas:z,points:crop.quad(0,r.lo,w,z.height)},4,300);
  }
  function scoreFixedLayout(canvas,gauge){
    const qr=window.IIDXResultGeometry.fitOptionAnchoredScore(canvas,gauge);if(!qr)return null;
    const c=qr.canvas,w=c.width,h=c.height, p=c.getContext("2d").getImageData(0,0,w,h).data;
    const k=w*h,V=new Float32Array(k),S=new Float32Array(k),low=new Float32Array(k);
    const sat=x=>Math.max(0,Math.min(1,x));
    for(let i=0;i<k;i++){const u=Math.min(p[4*i+1],p[4*i+2]);V[i]=u;S[i]=sat((u-p[4*i]-8)/100);}
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      let z=255;for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)
        z=Math.min(z,V[Math.max(0,Math.min(h-1,y+dy))*w+Math.max(0,Math.min(w-1,x+dx))]);
      low[y*w+x]=z;
    }
    const answers=[];
    for(const tone of [0,1]){
      const signal=new Float32Array(k),prof=new Float32Array(h);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const i=y*w+x; let lowBg=0;
        if(tone)for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)lowBg=Math.max(lowBg,low[Math.max(0,Math.min(h-1,y+dy))*w+Math.max(0,Math.min(w-1,x+dx))]);
        const v=S[i]*(tone?sat((V[i]-lowBg-1)/35):sat((V[i]-100)/100));
        signal[i]=v;if(x>=w*.06&&x<w*.90)prof[y]+=v;
      }
      const peak=prof.indexOf(Math.max(...prof));let y0=h,y1=0;
      for(let y=0;y<h;y++)if(prof[y]>.3*prof[peak]&&Math.abs(y-peak)<=h*.30){y0=Math.min(y0,y);y1=Math.max(y1,y);}
      y0=Math.max(0,y0-1);y1=Math.min(h,y1+2);
      if(y1-y0<8)continue;
      for(const threshold of [.23,.31,.40]){
        const mask=new Uint8Array(w*(y1-y0)),cx=new Float32Array(w);
        for(let y=y0;y<y1;y++)for(let x=0;x<w;x++){
          const z=signal[y*w+x]>threshold?1:0;mask[(y-y0)*w+x]=z;cx[x]+=z;
        }
        const sum=(l,r)=>{let s=0;for(let x=Math.max(0,l);x<Math.min(w,r);x++)s+=cx[x];return s;};
        const inkFull=sum(0,w);let best=null;
        for(let pitch=w*.154;pitch<w*.235;pitch+=.8)for(let end=w*.80;end<w*.95;end++){
          const a=[4,3,2,1,0].map(n=>Math.round(end-n*pitch));
          if(a[0]<0||a[4]>=w||[1,2,3].some(i=>sum(a[i]+2,a[i+1]-2)<13))continue;
          const n=sum(a[0],a[4]);if(!n)continue;
          const cuts=a.slice(1).reduce((s,q)=>s+sum(q-1,q+2),0);
          const s=n/(inkFull+1e-8)-cuts/(n+1)*.79-Math.abs(pitch/w-.19)*.55;
          if(!best||s>best.s)best={s,a};
        }
        if(!best)continue;
        const a=best.a, glyphs=[];
        for(let q=0;q<4;q++){
          const start=a[q],end=a[q+1],n=sum(start,end);
          if(n<12||(q===0&&n<.23*sum(a[1],a[2])))continue;
          let l=end,r=start;
          for(let x=start;x<end;x++)if(cx[x]>=Math.max(2,(y1-y0)*.11)){l=Math.min(l,x);r=Math.max(r,x);}
          let t=y1-y0,b=0;
          for(let y=0;y<y1-y0;y++){let n=0;for(let x=l;x<=r;x++)n+=mask[y*w+x];if(n>=Math.max(2,.12*(r-l+1))){t=Math.min(t,y);b=Math.max(b,y);}}
          if(b<=t||r<=l)continue;
          const box={x:l,y:t,cw:r-l+1,ch:b-t+1};
          glyphs.push({grid:resizeGlyphToGrid({mask,w,h:y1-y0},box),ratio:box.cw/box.ch});
        }
        if(glyphs.length>=3){const v=topNumberCandidates(glyphs)[0]?.[0];if(v>=300)answers.push(v);}
      }
    }
    if(!answers.length)return null;
    const votes=new Map;
    for(const v of answers)votes.set(v,(votes.get(v)||0)+1);
    const sorted=[...votes].sort((a,b)=>b[1]-a[1]);
    return sorted[0][1]>=4&&sorted[0][1]>(sorted[1]?.[1]||0)?{value:sorted[0][0],points:qr.points,votes:sorted[0][1]}:null;
  }

  // Timing crops have already been rectified against the measured frame
  // or blue/red bar slope. All digits on a row share the same physical
  // height and baseline; use robust medians to suppress stray edge ink.
  async function read({canvas,gauge,optionAnchor,recovered,aspect,gx1,gx2,gy2,bw,vUnit,stepPx,clamp,checkpoint,cropDebug,debugRect}){
    await checkpoint("读取 EX 与五判");
    const tight = !recovered && (aspect < 1.60 || ["1P","2P"].includes(gauge.player_side))
      ? readGaugeProjectedObsFields(canvas, gauge) : null;
    let exScore=null, pgreat=null, great=null, good=null, bad=null, poor=null;
    const rightPanel=gauge.player_side==="2P";
    const offAngle1P=gauge.player_side==="1P"&&aspect<1.60;
    let measuredPoorY=null, visualScore=false, independentEx=null;
    if (tight) {
      exScore=tight.score.value;
      [pgreat,great,good,bad,poor]=tight.numbers;
      measuredPoorY=tight.poorY/canvas.height;
      visualScore=true;
      independentEx=tight.score.value;
      if (cropDebug) {
        cropDebug.regions.push({name:"判定数字黑框 · PGREAT–POOR",color:"yellow",points:tight.judgeColumn});
        for (const r of [tight.score,...tight.fields]) {
          const name=r.name+" "+r.value;
          const color=r.name==="SCORE"?"cyan":"yellow";
          if (r.name==="SCORE") cropDebug.regions.push({name:name+" · OBS 比例框",color,points:r.corners});
          r.digitQuads.forEach((points,i)=>cropDebug.regions.push({
            name:name+" digit "+(i+1),color,inner:true,points
          }));
        }
        cropDebug.numeric={exScore,pgreat,great,good,bad,poor,visualEx:exScore,exSource:"血条定位 · OBS 比例框"};
      }
    } else {
      // 1. Instant Bitmap Digit Extraction + Constraint Solver (<2ms)
      const scoreRegion = {
        x1: clamp(gx1 + 0.52 * bw), x2: clamp(gx1 + 0.94 * bw),
        y1: clamp(gy2 + 0.50 * vUnit), y2: clamp(gy2 + 0.74 * vUnit)
      };
      // If the 2P gauge-only projection fails, the independently confirmed
      // orange tab and actual SCORE row rails provide the same rectification
      // already used for 1P. Keep the other fields on their original path.
      const rightScoreAnchor=optionAnchor?.candidate.side==="2P"?optionAnchor.gauge:null;
      const fittedScore = window.IIDXResultGeometry.fitOptionAnchoredScore(canvas,rightScoreAnchor||gauge);
      const sm = fittedScore ? whitenessMask(fittedScore.canvas,{x1:0,x2:1,y1:0,y2:1},"score_local",.26,17) :
        whitenessMask(canvas, scoreRegion, "cyan");
      const expScoreH = 0.095 * vUnit * canvas.height;
      const sComps = extractRowDigitComps(sm, Math.max(6, Math.floor(expScoreH * 0.50)), Math.floor(expScoreH * 1.55));
      const sRows = groupCompsIntoRows(sComps, expScoreH * 0.55);
      let sBoxes = [];
      let scoreMask=sm;
      let bestScoreRow = null;
      if (sRows.length) {
        bestScoreRow = sRows.reduce((a, b) =>
          b.comps.reduce((s, c) => s + c.count, 0) > a.comps.reduce((s, c) => s + c.count, 0) ? b : a
        );
        sBoxes = refineRowBoxes(bestScoreRow.comps, sm, 4);
      }
      if(fittedScore && sBoxes.length>=2 && sBoxes.some(b=>b.cw/b.ch<.88)){
        const full={x1:0,x2:1,y1:0,y2:1};
        const candidate=(maxRun,minWhite)=>{
          const m=whitenessMask(fittedScore.canvas,full,"cyan",maxRun,minWhite);
          const rows=groupCompsIntoRows(extractRowDigitComps(m,Math.max(6,Math.floor(expScoreH*.50)),Math.floor(expScoreH*1.55)),expScoreH*.55);
          const row=rows.sort((a,b)=>b.comps.reduce((q,z)=>q+z.count,0)-a.comps.reduce((q,z)=>q+z.count,0))[0];
          const boxes=refineRowBoxes(row?.comps,m,4);
          if(boxes.length!==sBoxes.length)return null;
          const top=boxes.map(b=>scoreDigit(resizeGlyphToGrid(m,b),b.cw/b.ch)[0]);
          return {m,boxes,top};
        };
        const a=candidate(.22,93), b=candidate(.33,105);
        const orig=sBoxes.map(x=>scoreDigit(resizeGlyphToGrid(sm,x),x.cw/x.ch)[0]);
        if(a&&b&&a.top.every((k,i)=>k[0]===b.top[i][0])){
          const differences=a.top.map((k,i)=>k[0]===orig[i][0]?-1:i).filter(i=>i>=0);
          if(differences.length===1){
            const i=differences[0],old=sBoxes[i],one=a.boxes[i],two=b.boxes[i];
            if(orig[i][0]===1&&one.cw/one.ch>=1.15&&two.cw/two.ch>=1.15&&
              Math.abs(one.x+one.cw-(old.x+old.cw))<=old.ch*.35&&Math.abs(one.ch-old.ch)<=old.ch*.25){
              sBoxes=a.boxes;scoreMask=a.m;
              if(cropDebug)cropDebug.scoreMaskMode="cyan corroborated full glyph";
            }
          }
        }
      }
      if(fittedScore){
        const c=fittedScore.canvas, full={x1:0,x2:1,y1:0,y2:1};
        const probes=[];
        const decode=(mode,floor)=>{
          const m=whitenessMask(c,full,mode,.44,floor),h=m.h;
          const rows=groupCompsIntoRows(extractRowDigitComps(m,Math.max(5,Math.round(h*.24)),Math.round(h*.88)),h*.27)
            .map(r=>refineRowBoxes(r.comps,m,4)).filter(b=>b.length>=3&&b.length<=4);
          const options=rows.filter(bs=>{
            const hs=bs.map(x=>x.ch), mids=bs.map(x=>x.y+x.ch/2);
            if(Math.max(...mids)-Math.min(...mids)>h*.23)return false;
            if(Math.min(...hs)<Math.max(...hs)*.58)return false;
            const k=bs.at(-1);return m.w-k.x-k.cw<=m.w*.25;
          }).map(boxes=>{
            const ds=boxes.map(b=>scoreDigit(resizeGlyphToGrid(m,b),b.cw/b.ch));
            const num=Number(ds.map(d=>d[0][0]).join(""));
            const evidence=ds.reduce((s,d)=>s+Math.min(.95,d[0][1]),0)/ds.length;
            return {num,m,boxes,evidence,ds,mode,floor};
          }).sort((a,b)=>b.evidence-a.evidence);
          if(options[0])probes.push(options[0]);
        };
        for(const t of [33,46,60,74,86,100])decode("cyan_chroma",t);
        for(const t of [94,112,130,148])decode("cyan",t);
        const vote=new Map();
        for(const x of probes){const a=vote.get(x.num)||[];a.push(x);vote.set(x.num,a);}
        const ordered=[...vote.entries()].sort((a,b)=> b[1].length-a[1].length);
        const top=ordered[0]?.[1]||[];
        const base=Number(sBoxes.map(b=>scoreDigit(resizeGlyphToGrid(scoreMask,b),b.cw/b.ch)[0][0]).join(""));
        if(cropDebug)cropDebug.scoreProbes=probes.map(x=>[x.num,x.mode,x.floor,x.evidence,x.boxes.map(b=>[b.x,b.y,b.cw,b.ch])]);
        // 2P SCORE face: local contrast can extend a glyph into background
        // texture below the digit baseline. Prefer a complete, aligned
        // cyan face when all four absolute-brightness masks corroborate it,
        // the changed glyph is physically intact, and the local mask's own
        // digit evidence is weak. The judgment counts never enter this choice.
        const baseDs=sBoxes.map(b=>scoreDigit(resizeGlyphToGrid(scoreMask,b),b.cw/b.ch));
        const bright=top.filter(x=>x.mode==="cyan");
        const stableBright=bright.length===4?bright.slice().sort((a,b)=>b.evidence-a.evidence)[0]:null;
        const weakLocalFace=rightScoreAnchor&&stableBright&&(()=>{
          const b=stableBright.boxes, hs=b.map(g=>g.ch), mh=median(hs);
          const cy=b.map(g=>g.y+g.ch/2), span=Math.max(...cy)-Math.min(...cy);
          const pitch=b.slice(1).map((g,i)=>(g.x+g.cw/2)-(b[i].x+b[i].cw/2)), mp=median(pitch);
          const complete=b.length===4&&Math.min(...hs)>=.82*mh&&Math.max(...hs)<=1.19*mh&&
            span<=mh*.23&&pitch.every(p=>Math.abs(p-mp)<=mp*.22)&&
            stableBright.ds.every(d=>d[0][1]>=.40&&d[0][1]-d[1][1]>.065);
          if(!complete||stableBright.evidence<.59)return false;
          if(baseDs.length<4)return true;
          const diff=stableBright.ds.map((d,i)=>d[0][0]!==baseDs[i][0][0]?i:-1).filter(i=>i>=0);
          return diff.length>0&&diff.every(i=>baseDs[i][0][1]<.22&&
            stableBright.ds[i][0][1]>baseDs[i][0][1]+.30);
        })();
        if(top.length>=3&&top.length>(ordered[1]?.[1].length||0)&&
           ((sBoxes.length<3&&(top.length>=4||top.some(k=>k.mode==="cyan_chroma"))) ||
            (sBoxes.length>=3&&top.length>=5&&top.some(k=>k.mode==="cyan_chroma")&&top.some(k=>k.mode==="cyan")) ||
            // Low-contrast cyan chroma may vanish after JPEG compression;
            // four agreeing brightness masks on the measured 2P score rails
            // corroborate the complete glyphs without using the judgments.
            (rightScoreAnchor&&top.length>=4&&top.every(k=>k.boxes.length===4)&&
              top[0].evidence>=.80&&top.some(k=>k.mode==="cyan"))||weakLocalFace)){
          const win=top.slice().sort((a,b)=>b.evidence-a.evidence)[0];
          if(win.num!==base&&win.num>=300&&(base<300||String(win.num).length>=String(base).length)){sBoxes=win.boxes;scoreMask=win.m;
            if(cropDebug)cropDebug.scoreMaskMode=weakLocalFace?"corroborated complete cyan SCORE face":"independent SCORE color consensus";}
        }
      }
      if(fittedScore&&rightScoreAnchor){
        const baseDs=sBoxes.map(b=>scoreDigit(resizeGlyphToGrid(scoreMask,b),b.cw/b.ch));
        // A weak or truncated local glyph invokes one more segmentation on
        // the SAME measured crop, no additional canvas or checksum inference.
        const weak=baseDs.length<3||baseDs.some(d=>d[0][1]<.30||d[0][1]-d[1][1]<.08);
        if(weak){
          const result=readRightCyanScoreFace(fittedScore.canvas),v=result?.best;
          if(cropDebug)cropDebug.scoreCyanRow=result?.reads||[];
          if(v){
            const before=Number(baseDs.map(d=>d[0][0]).join(""));
            const next=String(v.num),old=String(before);
            const diff=v.ds.map((d,i)=>d[0][0]!==baseDs[i]?.[0]?.[0]?i:-1).filter(i=>i>=0);
            const credible=next.length>old.length||(next.length===old.length&&diff.length&&diff.every(i=>
              baseDs[i][0][1]<.30||baseDs[i][0][1]-baseDs[i][1][1]<.08));
            if(credible){sBoxes=v.boxes;scoreMask=v.m;if(cropDebug)cropDebug.scoreMaskMode="measured cyan SCORE glyph row";}
          }
        }
      }
      if(fittedScore&&cropDebug){
        cropDebug.regions.push({name:"SCORE · 实测行分隔线",color:"cyan",points:fittedScore.points});
        const [a,b,c,d]=fittedScore.points;
        const point=(u,v)=>[a[0]+(b[0]-a[0])*u,a[1]+(b[1]-a[1])*u+((d[1]-a[1])*(1-u)+(c[1]-b[1])*u)*v];
        for(const [i,{x,y,cw,ch}] of sBoxes.entries()){
          cropDebug.regions.push({name:"SCORE digit "+(i+1),color:"cyan",inner:true,
            points:[[x,y],[x+cw,y],[x+cw,y+ch],[x,y+ch]].map(([x,y])=>point(x/sm.w,y/sm.h))});
        }
        cropDebug.scoreRails=fittedScore.rails;
      } else debugRect("SCORE", scoreRegion, "cyan", sBoxes);
      const sGlyphs = sBoxes.map((b) => ({ grid: resizeGlyphToGrid(scoreMask, b), ratio: b.cw / b.ch }));
      const exCands = topNumberCandidates(sGlyphs);
      independentEx=exCands[0]?.[0]??null;

      const judgeRect = {
        x1: clamp(gx1 + 0.585 * bw), x2: clamp(gx1 + 0.93 * bw),
        y1: clamp(gy2 + 1.12 * vUnit), y2: clamp(gy2 + 1.66 * vUnit)
      };
      const jm = whitenessMask(canvas, judgeRect, "white");
      const jComps = extractRowDigitComps(jm, Math.max(4, Math.floor(stepPx * 0.36)), Math.floor(stepPx * 0.85));
      let jRows = groupCompsIntoRows(jComps, stepPx * 0.42).map((r) => ({
        ...r,
        boxes: refineRowBoxes(r.comps, jm, 4)
      })).filter((r) => r.boxes.length > 0 && Math.max(...r.boxes.map((b) => b.x + b.cw)) >= jm.w * 0.25);

      const exMap = new Map(exCands);
      const allJCands = jRows.map((r) => {
        const glyphs = r.boxes.map((b) => ({ grid: resizeGlyphToGrid(jm, b), ratio: b.cw / b.ch }));
        return topNumberCandidates(glyphs);
      });

      if (jRows.length > 5) {
        let bestS = 0, bestCost = Infinity;
        for (let s = 0; s + 5 <= jRows.length; s++) {
          let cost = 0;
          for (let i = 1; i < 5; i++) cost += Math.abs(jRows[s + i].cy - jRows[s + i - 1].cy - stepPx);
          let pgTry = allJCands[s];
          if (!rightPanel && jRows[s].boxes.length === 3) pgTry = pgTry.concat(pgTry.map(([v, sc]) => [1000 + v, sc + 0.25]));
          const grTry = allJCands[s + 1];
          let hasExMatch = false;
          for (const [pgV] of pgTry) {
            for (const [grV] of grTry) {
              if (exMap.has(pgV * 2 + grV)) { hasExMatch = true; break; }
            }
            if (hasExMatch) break;
          }
          if (!rightPanel && !recovered && hasExMatch) cost -= 1000;
          if(recovered||rightPanel){
            const window=jRows.slice(s,s+5);
            const ends=window.map(row=>Math.max(...row.boxes.map(b=>b.x+b.cw)));
            const right=median(ends);
            cost+=ends.reduce((z,x)=>z+Math.min(stepPx*2,Math.abs(x-right)),0)*1.7;
          }
          if (cost < bestCost) { bestCost = cost; bestS = s; }
        }
        jRows = jRows.slice(bestS, bestS + 5);
      }

      let detailRead=null;
      if(recovered&&jRows.length===5){
        const boxes=jRows.flatMap(row=>row.boxes), margin=Math.max(2,Math.round(bw*canvas.width*.012));
        const l=Math.floor(judgeRect.x1*canvas.width), t=Math.floor(judgeRect.y1*canvas.height);
        const d=window.IIDXResultGeometry.optionParallelCrop(canvas,gauge,l+Math.min(...boxes.map(b=>b.x))-margin,
          t+Math.min(...jRows[0].boxes.map(b=>b.y))-margin,l+Math.max(...boxes.map(b=>b.x+b.cw))+margin,
          t+Math.max(...jRows.at(-1).boxes.map(b=>b.y+b.ch))+margin);
        if(d){
          const m=whitenessMask(d.canvas,{x1:0,y1:0,x2:1,y2:1},"white");
          const rows=groupCompsIntoRows(extractRowDigitComps(m,Math.max(4,Math.floor(stepPx*.36)),Math.floor(stepPx*.85)),stepPx*.42)
            .map(row=>({...row,boxes:refineRowBoxes(row.comps,m,4)})).filter(row=>row.boxes.length);
          if(rows.length===5&&rows.every((r,i)=>r.boxes.length===jRows[i].boxes.length)){
            const cands=(rs,mask)=>rs.map(row=>topNumberCandidates(row.boxes.map(b=>({grid:resizeGlyphToGrid(mask,b),ratio:b.cw/b.ch}))));
            const before=cands(jRows,jm),after=cands(rows,m);
            if(after.every((row,i)=>row.length&&row[0][0]===before[i][0]?.[0]))detailRead={d,rows,after};
          }
        }
      }
      const jCands = [0, 1, 2, 3, 4].map((idx) => {
        if (detailRead) return detailRead.after[idx];
        if (jRows.length !== 5) return [];
        const glyphs = jRows[idx].boxes.map((b) => ({ grid: resizeGlyphToGrid(jm, b), ratio: b.cw / b.ch }));
        return topNumberCandidates(glyphs);
      });

      let pgCands = jCands[0];
      const grCands = jCands[1];
      if (!rightPanel && jRows.length === 5 && jRows[0].boxes.length === 3) {
        pgCands = pgCands.concat(pgCands.map(([v, sc]) => [1000 + v, sc + 0.25]));
      }

      exScore = exCands.length ? exCands[0][0] : null;
      pgreat = pgCands.length ? pgCands[0][0] : null;
      great = grCands.length ? grCands[0][0] : null;
      good = jCands[2].length ? jCands[2][0][0] : null;
      bad = jCands[3].length ? jCands[3][0][0] : null;
      poor = jCands[4].length ? jCands[4][0][0] : null;

      let bestCombo = null, bestComboSc = -1e9;
      let judgeShiftForDebug = 0;
      if(!rightPanel)for (const [pgV, pgSc] of pgCands) {
        for (const [grV, grSc] of grCands) {
          const targetEx = pgV * 2 + grV;
          if (exMap.has(targetEx)) {
            const tot = exMap.get(targetEx) + pgSc + grSc;
            if (tot > bestComboSc) {
              bestComboSc = tot;
              bestCombo = [targetEx, pgV, grV];
            }
          }
        }
      }
      if (!rightPanel && !bestCombo && jCands[1].length && jCands[2].length) {
        let pgTry1 = jCands[1];
        if (jRows.length === 5 && jRows[1].boxes.length === 3) {
          pgTry1 = pgTry1.concat(pgTry1.map(([v, sc]) => [1000 + v, sc + 0.25]));
        }
        for (const [pgV, pgSc] of pgTry1) {
          for (const [grV, grSc] of jCands[2]) {
            const targetEx = pgV * 2 + grV;
            if (exMap.has(targetEx)) {
              const tot = exMap.get(targetEx) + pgSc + grSc;
              if (tot > bestComboSc) {
                bestComboSc = tot;
                bestCombo = [targetEx, pgV, grV];
                judgeShiftForDebug = 1;
              }
            }
          }
        }
      }
      if (bestCombo && !recovered && !rightPanel) {
        [exScore, pgreat, great] = bestCombo;
      }

      if (cropDebug) {
        if(detailRead){
          cropDebug.regions.push({name:"DETAIL · PGREAT–POOR",color:"yellow",points:detailRead.d.points});
          [pgreat,great,good,bad,poor].forEach((v,i)=>detailRead.rows[i].boxes.forEach((b,n)=>
            cropDebug.regions.push({name:["PGREAT","GREAT","GOOD","BAD","POOR"][i]+" "+v+" digit "+(n+1),
              color:"yellow",inner:true,points:detailRead.d.quad(b.x,b.y,b.cw,b.ch)})));
        } else debugRect("JUDGES", judgeRect, "yellow");
        const labels = ["PGREAT", "GREAT", "GOOD", "BAD", "POOR"];
        const values = [pgreat, great, good, bad, poor];
        const x = Math.floor(judgeRect.x1 * canvas.width), y = Math.floor(judgeRect.y1 * canvas.height);
        if(!detailRead)jRows.forEach((row,i) => {
          let indices = (i >= 2 ? [i] : []);
          if (i === judgeShiftForDebug) indices.push(0);
          if (i === 1 + judgeShiftForDebug) indices.push(1);
          const title = indices.length ? indices.map(n=>labels[n]+" "+(values[n]??"—")).join(" / ") : "未用于 PGREAT / GREAT";
          row.boxes.forEach((b,n) => cropDebug.regions.push({name:title+" · digit "+(n+1),
            color:i%2?"orange":"yellow",inner:true,x:x+b.x,y:y+b.y,w:b.cw,h:b.ch}));
          if (row.boxes.length) {
            const x1=Math.min(...row.boxes.map(b=>b.x)), x2=Math.max(...row.boxes.map(b=>b.x+b.cw));
            const y1=Math.min(...row.boxes.map(b=>b.y)), y2=Math.max(...row.boxes.map(b=>b.y+b.ch));
            cropDebug.regions.push({name:title,color:i%2?"orange":"yellow",x:x+x1,y:y+y1,w:x2-x1,h:y2-y1});
          }
        });
        cropDebug.numeric={exScore, pgreat, great, good, bad, poor,
          exSource: exScore == null ? "未读到" : exMap.has(exScore) ? "SCORE 裁框" : "旧逻辑由判定推算",
          visualEx:exCands[0]?.[0]??null};
      }
        visualScore = exScore != null && exMap.has(exScore);
        if (jRows.length === 5) measuredPoorY = judgeRect.y1 + jRows[4].cy / canvas.height;
    }

    const gaugeProjected=recovered?readGaugeProjectedObsFields(canvas,gauge):null;
    const needsRightRows=rightPanel&&!tight&&optionAnchor?.candidate.side==="2P";
    const measuredNumbers=recovered||needsRightRows?window.IIDXNumberGeometry?.read(canvas,optionAnchor.gauge,optionAnchor.candidate):null;
    if(cropDebug&&(recovered||needsRightRows))cropDebug.judgeGeometry=measuredNumbers?{score:measuredNumbers.score, geometry:measuredNumbers.judges.map(x=>x.points)}:null;
    let rightMeasuredRows=false;
    if(needsRightRows&&measuredNumbers?.judges){
      // Independently compare digit shapes across small translations of the
      // measured five-row label template. Never use EX to select a number.
      const consensus=variants=>{
        const reads=variants.map(z=>measuredDigits(z,4)).filter(Boolean);
        return reads.find(a=>reads.filter(b=>b.value===a.value).length>=2)||null;
      };
      const allPhases=measuredNumbers.judges.map(x=>x.variants.map(consensus));
      const narrow=allPhases.map(p=>p.slice(2,5));
      const phases=narrow.every(p=>p.some(Boolean))?narrow:allPhases;
      const rank=phases[0].map((_,i)=>i).map(i=>({i,n:phases.filter(p=>p[i]).length,
        votes:phases.reduce((s,p)=>s+(p[i]?.votes||0),0)}))
        .sort((a,b)=>b.n-a.n||b.votes-a.votes);
      const bestPhase=rank[0].n>rank[1].n||rank[0].votes>rank[1].votes?rank[0].i:null;
      const vals=phases.map(p=>{
        const readings=p.filter(Boolean);
        if(!readings.length)return null;
        const votes=new Map;
        for(const v of readings){const r=votes.get(v.value)||{n:0,best:v};r.n++;if(v.votes>r.best.votes)r.best=v;votes.set(v.value,r);}
        const top=[...votes.values()].sort((a,b)=>b.n-a.n||b.best.votes-a.best.votes);
        if(top.length===1||top[0].n>top[1].n||top[0].best.votes>top[1].best.votes)return top[0].best;
        return bestPhase==null?null:p[bestPhase];
      });
      if(cropDebug)cropDebug.judgeGeometry.phaseReads=phases.map(p=>p.map(r=>r?[r.value,r.votes]:null));
      if(vals.every(Boolean)&&(measuredNumbers.score>=.60||vals.every((v,i)=>v.value===[pgreat,great,good,bad,poor][i]))){
        rightMeasuredRows=true;
        [pgreat,great,good,bad,poor]=vals.map(v=>v.value);
        measuredPoorY=vals[4].points.reduce((t,q)=>t+q[1],0)/4/canvas.height;
        if(cropDebug){
          cropDebug.regions=cropDebug.regions.filter(r=>!["PGREAT","GREAT","GOOD","BAD","POOR","JUDGES","未用于"].some(k=>r.name.startsWith(k)));
          vals.forEach((r,i)=>drawMeasured(cropDebug,["PGREAT","GREAT","GOOD","BAD","POOR"][i],r,"yellow"));
          Object.assign(cropDebug.numeric,{pgreat,great,good,bad,poor});
        }
      }
    }else if(measuredNumbers?.judges){
      const vals=measuredNumbers.judges.map((x,i)=>{
        const broad=measuredDigits(x,4);
        const narrow=measuredDigits(x?.narrow,4);
        if(cropDebug)(cropDebug.judgeGeometry.votes||=[]).push([broad?.value,narrow?.value]);
        if(broad&&narrow&&broad.value!==narrow.value){
          const final=broad.glyphs.at(-1), rightStart=129; // narrow right edge in the full normalized crop
          const clipped=final && final.x+final.cw>rightStart && String(broad.value).slice(0,-1)===String(narrow.value);
          return clipped&&broad.votes>=4?broad:null;
        }
        return broad||narrow;
      });
      if(vals.every(Boolean)){
        [pgreat,great,good,bad,poor]=vals.map(v=>v.value);
        measuredPoorY=Math.max(...vals[4].points.map(p=>p[1]))/canvas.height;
        vals.forEach((r,i)=>drawMeasured(cropDebug,["PGREAT","GREAT","GOOD","BAD","POOR"][i],r,"yellow"));
      }
    }
    if(needsRightRows&&!rightMeasuredRows){
      // Very small photos may evade the canonical label template. Locate
      // yellow GREAT/GOOD, orange BAD, red POOR as an ordered physical row
      // sequence instead. Upsample actual digits and vote across bounded
      // tilt/height registrations; this path never evaluates any checksum.
      const colorRows=readRightColoredJudgeRows(canvas,optionAnchor.gauge);
      if(cropDebug)cropDebug.coloredJudgeGeometry=colorRows?{first:colorRows.g.first,pitch:colorRows.g.pitch,
        votes:colorRows.out.map(r=>r.reads), verified:colorRows.out.every(r=>r.win),
        values:colorRows.out.map(r=>r.win?.value??null),points:colorRows.out.map(r=>r.win?.points??null),crops:colorRows.out.map(r=>r.crops)}:null;
      const vals=colorRows?.out.map(r=>r.win);
      if(vals?.every(Boolean)){
        rightMeasuredRows=true;
        [pgreat,great,good,bad,poor]=vals.map(v=>v.value);
        measuredPoorY=vals[4].points.reduce((t,q)=>t+q[1],0)/4/canvas.height;
        if(cropDebug){
          cropDebug.regions=cropDebug.regions.filter(r=>!["PGREAT","GREAT","GOOD","BAD","POOR","JUDGES","未用于"].some(k=>r.name.startsWith(k)));
          vals.forEach((r,i)=>drawMeasured(cropDebug,["PGREAT","GREAT","GOOD","BAD","POOR"][i],r,"yellow"));
          Object.assign(cropDebug.numeric,{pgreat,great,good,bad,poor});
        }
      }
    }
    if(rightPanel&&measuredNumbers){
      const release=q=>{if(q?.canvas)q.canvas.width=q.canvas.height=0;};
      for(const row of measuredNumbers.judges||[]){
        release(row);release(row.narrow);
        for(const phase of row.variants||[])for(const q of phase)release(q);
      }
      release(measuredNumbers.cb);
      for(const phase of measuredNumbers.cbVariants||[])for(const q of phase)release(q);
      release(measuredNumbers.timing?.fast);release(measuredNumbers.timing?.slow);
    }
    if(recovered){
      const alt=measuredScore(canvas,gauge);
      const label=window.IIDXScoreGeometry?.read(canvas,gauge,recovered.candidate);
      const shape=label?.mask?measuredDigits({canvas:label.mask,points:label.points},4,300):null;
      const shapeHigh=label?.mask?measuredDigits({canvas:label.mask,points:label.points},3,300,[142,150,155,160,168,180,192],.28):null;
      const layout=scoreFixedLayout(canvas,gauge);
      const proposed=[alt,shape,shapeHigh,layout].filter(Boolean);
      const same=(a,b)=>a&&b&&a.value===b.value;
      const support=proposed.find(x=>[same(x,alt),same(x,shape)||same(x,shapeHigh),same(x,layout)].filter(Boolean).length>=2);
      if(cropDebug)cropDebug.scoreAlt={row:alt?.value,shape:shape?.value,shapeHigh:shapeHigh?.value,layout:layout?.value,base:exScore,shapeHighVotes:shapeHigh?.votes};
      const fixed=layout?.votes>=6?layout:null;
      const stableShape=shape&&shapeHigh&&shape.value===shapeHigh.value&&(shape.votes>=4&&shapeHigh.votes>=4)?shape:null;
      // If two actual SCORE crops already read the longer number and the
      // tighter crop is only a prefix, do not let that one clipped variant
      // truncate the independently measured last digit.
      const truncated=stableShape&&alt&&visualScore&&alt.value===independentEx&&
        String(alt.value).length===String(stableShape.value).length+1&&
        String(alt.value).startsWith(String(stableShape.value));
      // A clean high-threshold face can survive while the pale texture in
      // the standard face erases the last stroke. Only prefer it without
      // another candidate when most high masks independently agree.
      const highFace=shapeHigh?.votes>=4&&!alt&&!shape&&!layout&&
        shapeHigh.glyphs?.length===String(shapeHigh.value).length?shapeHigh:null;
      const pick=support||fixed||(truncated?alt:stableShape)||highFace||
        (exScore==null||exScore<300?alt||shape||shapeHigh||layout:null);
      if(pick){exScore=pick.value;independentEx=exScore;visualScore=true;drawMeasured(cropDebug,"SCORE",pick,"cyan");}
      if(pgreat!=null && great!=null && 2*pgreat+great!==independentEx && gaugeProjected?.numbers?.length===5 &&
        2*gaugeProjected.numbers[0]+gaugeProjected.numbers[1]===independentEx){
        [pgreat,great,good,bad,poor]=gaugeProjected.numbers;
        measuredPoorY=gaugeProjected.poorY/canvas.height;
        if(cropDebug)cropDebug.regions.push({name:"Gauge-aligned judgment column",color:"yellow",points:gaugeProjected.judgeColumn});
      }
    }
    const missCount = (bad != null && poor != null) ? (bad + poor) : null;

    return {tight,exScore,pgreat,great,good,bad,poor,rightPanel,offAngle1P,measuredPoorY,visualScore,independentEx,needsRightRows,measuredNumbers,rightMeasuredRows,missCount};
  }
  global.IIDXResultScore={read};
})(window);

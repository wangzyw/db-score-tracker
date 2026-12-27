/* Result layout: visible side, USE OPTION anchor, gauge geometry. */
(function(global){
"use strict";
  const optionTabTemplate = [[179,181,178,180,179,183,184,181,183,181,182,184,179,180,178,176,185,183,185,183,181,184,184,184,181,180,181,185,185,183,182,181,184,184,181,183,187,181,181,183,184,184,185],[193,194,191,193,194,191,190,191,188,191,190,195,194,191,191,189,190,191,192,191,190,193,195,193,187,190,193,194,196,194,191,191,193,192,193,191,190,195,188,193,193,192,195],[190,189,191,191,191,192,189,190,191,189,191,186,191,191,192,194,191,191,189,190,194,190,187,189,189,190,189,190,189,190,193,192,189,186,191,193,192,193,193,190,195,191,189],[186,138,180,180,133,174,145,127,159,165,133,133,134,166,191,187,185,147,124,154,184,147,129,141,174,149,132,134,135,150,138,182,153,125,141,178,149,140,188,153,156,193,192],[188,114,180,188,120,171,119,177,154,159,128,170,174,190,187,193,131,139,179,129,141,123,159,157,117,175,168,123,173,173,120,151,123,182,150,131,137,110,149,136,139,193,191],[186,115,184,186,113,187,150,119,147,167,110,115,123,189,193,187,120,180,197,153,127,123,124,118,147,189,175,114,187,176,121,129,158,188,181,116,140,139,114,128,142,193,191],[195,121,166,171,112,159,146,186,114,152,126,176,170,188,193,193,130,149,191,131,138,123,157,193,193,192,180,114,190,177,115,148,122,193,157,126,139,148,152,115,141,193,192],[189,169,123,121,175,181,139,117,142,171,133,129,133,173,190,191,190,136,118,137,190,133,177,197,194,190,184,133,188,182,136,186,151,110,128,185,152,161,191,133,145,190,191],[189,192,189,188,192,191,189,188,190,190,188,187,188,190,191,189,189,188,188,189,188,188,190,191,191,191,190,190,193,191,190,191,190,187,186,190,189,191,191,187,187,193,189],[189,192,190,190,192,193,193,193,194,193,192,192,193,194,194,192,193,192,191,192,191,192,193,193,193,193,193,193,191,194,194,192,192,192,193,193,194,190,189,191,192,192,189],[144,156,156,156,158,158,159,159,158,158,159,159,155,157,158,160,158,158,158,158,158,158,158,158,158,157,158,158,158,159,159,158,158,158,158,158,161,159,157,159,158,162,158]];
  function matchOptionTab(pix,W,H,candidates,refineOnly=false) {
    const T=optionTabTemplate.flat(), n=T.length;
    const mu=T.reduce((a,b)=>a+b,0)/n;
    const ref=T.map(p=>p-mu);
    const norm=ref.reduce((a,b)=>a+b*b,0);
    const f=(x,y)=>{
      const i=(y*W+x)*4,r=pix[i],g=pix[i+1],b=pix[i+2];
      return .62*(.299*r+.587*g+.114*b)+.38*Math.max(0,r-b);
    };
    const tw=86, th=21, found=[];
    for(const q of candidates.slice().sort((a,b)=>b.rank-a.rank).slice(0,8)){
      const observed=q.cx-q.start+1;
      const sh=(q.last-q.first+1);
      const expectedScale=sh/21;
      if(expectedScale<.45||expectedScale>1.65)continue;
      let best=null;
      const step=Math.max(1,Math.round(W/1200));
      const end=q.cx;
      for(let width=Math.max(47,Math.floor(Math.min(observed*.82,expectedScale*tw*.84)));width<=Math.min(W*.155,Math.ceil(Math.max(observed*1.06,expectedScale*tw*1.13)));width+=step*2){
        const sx=width/tw;
        if(sx<.55||sx>1.62)continue;
        const height=th*sx;
        if(Math.abs(height-sh)>Math.max(5,sh*.35))continue;
        for(let dx=-4;dx<=4;dx+=step*2){
          const x0=end-width+1+dx;
          if(x0<0||x0+width>=W)continue;
          for(let dy=-5;dy<=5;dy+=step*2){
            const y0=q.first+(sh-height)/2+dy;
            for(const slope of [-.072,-.037,0,.037,.072]){
              let sum=0,sq=0,dot=0,k=0;
              for(let yy=0;yy<11;yy++)for(let xx=0;xx<43;xx++){
                const u=xx*2*sx, x=Math.round(x0+u),y=Math.round(y0+yy*2*sx+slope*(u-width*.5));
                const v=f(x,y);sum+=v;sq+=v*v;dot+=v*ref[k++];
              }
              const value=dot/Math.sqrt(Math.max(1,sq-sum*sum/n)*norm);
              if(!best||value>best.ncc)best={x0,y0,slope,width,ncc:value};
            }
          }
        }
      }
      // The fallback crop already has a measured orange run. An oblique
      // photo may scale the printed tab differently on the two axes.
      // Refine a plausible match at the SAME NCC acceptance threshold.
      if(refineOnly&&best?.ncc>=.54&&best.ncc<.77){
        const seed=best;
        for(let width=seed.width-3;width<=seed.width+3;width++){
          const sx=width/tw;
          if(sx<.54||sx>1.62)continue;
          for(const sy of [sx*.82,sx*.89,sx*.95,sx,sx*1.06,sx*1.13,sx*1.20]){
            const h=th*sy;
            if(Math.abs(h-sh)>Math.max(5,sh*.38))continue;
            for(let dx=-2;dx<=2;dx++)for(let dy=-4;dy<=4;dy++)
              for(const slope of [seed.slope-.023,seed.slope,seed.slope+.023]){
                const x0=seed.x0+dx,y0=seed.y0+dy;
                if(x0<0||x0+width>=W)continue;
                let sum=0,sq=0,dot=0,k=0;
                for(let yy=0;yy<11;yy++)for(let xx=0;xx<43;xx++){
                  const u=xx*2*sx,x=Math.round(x0+u),y=Math.round(y0+yy*2*sy+slope*(u-width*.5));
                  const v=f(x,y);sum+=v;sq+=v*v;dot+=v*ref[k++];
                }
                const ncc=dot/Math.sqrt(Math.max(1,sq-sum*sum/n)*norm);
                if(ncc>best.ncc)best={x0,y0,slope,width,ncc,sy};
              }
          }
        }
      }
      if(best?.ncc>=.77&&(!refineOnly||best.sy!=null)){
        const fullWidth=Math.round(best.width*98/86);
        const x=Math.max(0,Math.round(best.x0-best.width*12/86));
        const right=Math.round(best.x0+best.width-1);
        const ht=Math.round((best.sy??best.width/86)*21);
        const first=Math.round(best.y0);
        found.push({side:q.side,start:x,cx:right,width:fullWidth,first,last:first+ht-1,rank:best.ncc,template:true,clippedTemplate:x<=W*.013,ncc:best.ncc});
      }
    }
    return found.sort((a,b)=>b.rank-a.rank).filter((q,i,a)=>!a.slice(0,i).some(z=>Math.abs(q.cx-z.cx)<q.width*.26&&Math.abs(q.first-z.first)<16));
  }
  function scanOptionTab(pix,W,H,range){
    const pts=[];let total=0;
    for(let y=0;y<21;y+=4)for(let x=0;x<86;x+=4){const v=optionTabTemplate[y/2][x/2];pts.push([x,y,v]);total+=v;}
    const n=pts.length,m=total/n,V=pts.reduce((a,v)=>a+(v[2]-m)**2,0);
    const pixAt=(x,y)=>(Math.round(y)*W+Math.round(x))*4;
    const orange=(x,y)=>{const j=pixAt(x,y);return pix[j]>=121&&pix[j+1]>=73&&pix[j]-pix[j+1]>=17&&pix[j+1]-pix[j+2]>=18;};
    function s(x,y,scale,k){
      let sum=0,sq=0,dot=0;
      for(const [u,v,t] of pts){
        const j=pixAt(x+u*scale,y+(v+k*(u-43))*scale),[r,g,b]=[pix[j],pix[j+1],pix[j+2]];
        const f=.62*(.299*r+.587*g+.114*b)+.38*Math.max(0,r-b);
        sum+=f;sq+=f*f;dot+=f*(t-m);
      }
      return dot/Math.sqrt(Math.max(1,sq-sum*sum/n)*V);
    }
    const top=[];
    for(let a=.65;a<=1.551;a+=.10)for(let y=Math.floor(H*.23);y<H*.44;y+=4)for(let x=Math.floor(W*range[0]);x<W*range[1];x+=4){
      if(!orange(x+10*a,y+3*a)||!orange(x+68*a,y+17*a))continue;
      for(const k of [-.073,-.037,0,.037,.073]){
        const z=s(x,y,a,k);
        if(z>.55){top.push({x,y,a,k,z});}
      }
    }
    top.sort((a,b)=>b.z-a.z);
    const coarse=[];
    for(const x of top){if(coarse.some(q=>Math.abs(q.x-x.x)<12&&Math.abs(q.y-x.y)<9))continue;coarse.push(x);if(coarse.length>=4)break;}
    const out=[];
    for(const b of coarse){
      let best=b;
      for(let dx=-4;dx<=4;dx++)for(let dy=-4;dy<=4;dy++)for(let a=b.a-.065;a<=b.a+.065;a+=.021)for(const k of [b.k-.025,b.k,b.k+.025]){
        const x=b.x+dx,y=b.y+dy;if(x<0||a<.60||a>1.6)continue;
        const z=s(x,y,a,k);if(z>best.z)best={x,y,a,k,z};
      }
      if(best.z>=.77){
        const left=Math.max(0,Math.round(best.x-12*best.a)), right=Math.round(best.x+86*best.a)-1,
          first=Math.round(best.y), last=Math.round(best.y+21*best.a)-1, width=Math.round(98*best.a);
        out.push({side:range[2],start:left,cx:right,width,first,last,rank:best.z,ncc:best.z,template:true,clippedTemplate:left<W*.013});
      }
    }
    return out;
  }
  function scanOrangeCandidates(canvas,prior,rightPanel,pixels=null){
    const W=canvas.width,H=canvas.height,pix=pixels||canvas.getContext("2d").getImageData(0,0,W,H).data;
    const anchoredRight=rightPanel&&prior?.has_gauge&&prior.player_side==="2P"&&prior.gauge_box;
    const independentRight=Boolean(rightPanel&&!anchoredRight);
    const channel=(x,y,d)=>pix[(Math.floor(y)*W+Math.floor(x))*4+d];
    const orange=(x,y)=>{
      const r=channel(x,y,0),g=channel(x,y,1),b=channel(x,y,2);
      if(independentRight)return r>=140&&g>=80&&r-g>=7&&g-b>=8&&r-b>=20;
      return r>=149&&g>=87&&r>g+14&&g>b+(rightPanel?42:23)&&r>b+(rightPanel?92:50);
    };
    const gray=(x,y)=>Math.min(channel(x,y,0),channel(x,y,1),channel(x,y,2));
    const clamp=(x,l,u)=>Math.max(l,Math.min(u,x));
    // The label is not mirrored on 2P: both the printed tab and the options
    // remain left-to-right. Only translate the search window to the right panel.
    const ranges=rightPanel?(anchoredRight?[[Math.max(.40,prior.gauge_box.x1-.09),Math.min(.98,prior.gauge_box.x1+.19),"2P"]]:[[.48,.90,"2P"]]):[[0,.22,"1P"]], candidates=[];
    // A narrow orange title tab is separate from the red/green gauge scan.
    // Link nearly horizontal rows; permit black glyph gaps inside the tab.
    for(const [a,b,side] of ranges){
      const lo=Math.floor(W*a),hi=Math.floor(W*b), groups=[];
      const ylo=anchoredRight?Math.max(.10,prior.gauge_box.y2-.065):.18;
      const yhi=anchoredRight?Math.min(.60,prior.gauge_box.y2+.07):(rightPanel ? .50 : .43);
      for(let y=Math.floor(H*ylo);y<=Math.floor(H*yhi);y+=2){
        let runs=[],left=-1,right=-1,hit=0;
        const flush=()=>{const ww=right-left+1;if(ww>W*.044&&ww<W*.12&&hit/ww>.56)runs.push({x:left,z:right,y});};
        for(let x=lo;x<hi;x++){if(!orange(x,y))continue;if(x-right>W*.013&&hit){flush();left=-1;hit=0;}
          if(left<0)left=x;right=x;hit++;}
        if(hit)flush();
        for(const run of runs){let g=groups.find(q=>y-q.at(-1).y<=4&&Math.abs(run.x-q.at(-1).x)<W*.013&&Math.abs(run.z-q.at(-1).z)<W*.023);
          if(!g)groups.push(g=[]);g.push(run);}
      }
      for(const g of groups){if(g.length<5)continue;
        let ww=g.map(q=>q.z-q.x+1).sort((a,b)=>a-b);let width=ww[Math.floor(ww.length*.5)];
        let first=g[0].y,last=g.at(-1).y;
        if(last-first<H*.008||last-first>H*.034||width/(last-first)<2.4)continue;
        let start=g.map(q=>q.x).sort((a,b)=>a-b)[Math.floor(g.length*.5)], cx=g.map(q=>q.z).sort((a,b)=>a-b)[Math.floor(g.length*.5)];
        candidates.push({side,start,cx,width,first,last,rank:g.length*width});
      }
    }
    return {W,H,pix,anchoredRight,independentRight,channel,orange,gray,clamp,ranges,candidates};
  }
  // Parse the image's printed orange USE OPTION marker before considering
  // any red/green gauge pixels. Ambiguous or absent markers never force a side.
  function probeOrangeSide(canvas){
    const W=canvas.width,H=canvas.height,pixels=canvas.getContext("2d").getImageData(0,0,W,H).data;
    const searches={},matched={};
    for(const side of ["1P","2P"]){
      const search=scanOrangeCandidates(canvas,null,side==="2P",pixels);
      searches[side]=search;
      const quick=matchOptionTab(pixels,W,H,search.candidates);
      const refined=quick.length||!search.candidates.length?null:matchOptionTab(pixels,W,H,search.candidates,true);
      search.quickMatches=quick;search.refinedMatches=refined;
      matched[side]=quick.length?quick:(refined||[]);
    }
    const sides=Object.keys(matched).filter(side=>matched[side].length===1);
    return {side:sides.length===1?sides[0]:null,searches,matched,pixels};
  }

  async function recoverOptionAnchor(canvas,prior,diag,workerFor,refineOnly=false,rightPanel=false,probe=null){
    const side=rightPanel?"2P":"1P";
    const usePreflight=probe&&(!rightPanel||!(prior?.has_gauge&&prior.player_side==="2P"&&prior.gauge_box));
    const search=usePreflight?probe.searches[side]:scanOrangeCandidates(canvas,prior,rightPanel,probe?.pixels);
    const {W,H,pix,anchoredRight,independentRight,channel,orange,gray,clamp,ranges}=search;
    const candidates=search.candidates.slice();
    const cached=usePreflight?(refineOnly?search.refinedMatches:search.quickMatches):null;
    const quick=cached??matchOptionTab(pix,W,H,candidates,refineOnly);
    const broad=refineOnly||independentRight?[]:scanOptionTab(pix,W,H,rightPanel?ranges[0]:[0,.15,"1P"]);
    const verified=[...quick,...broad].sort((a,b)=>b.ncc-a.ncc).filter((q,i,a)=>!a.slice(0,i).some(z=>Math.abs(q.cx-z.cx)<10&&Math.abs(q.first-z.first)<10));
    if(diag)diag.tabTrace={initial:candidates.map(q=>[q.start,q.cx,q.first,q.last]),verified:verified.map(x=>[x.start,x.cx,x.first,x.last,x.ncc]),rejects:[]};
    const textFallback=refineOnly?[]:candidates.map(q=>({...q,rank:q.rank/1e6,template:false,textConfirmedOnly:true,clippedTemplate:q.start<W*.013}));
    if(!verified.length&&!textFallback.length)return null;
    candidates.splice(0,candidates.length,...(verified.length?verified:textFallback));
    const worker=await workerFor("eng"), results=[];
    for(const q of candidates.sort((a,b)=>b.rank-a.rank).slice(0,5)){
      const gx=clamp(q.start-3,3,W-5);
      const topFit=global.IIDXResultGeometry.fitOrangeTopEdge({q,orange,W,H});
      if(!topFit||topFit.rejection){if(diag&&topFit?.rejection)diag.tabTrace.rejects.push(topFit.rejection);continue;}
      const {slope,edgeY,center}=topFit;
      const frameFit=global.IIDXResultGeometry.projectGaugeFromOptionTab({
        q,gx,edgeY,slope,gray,W,H,independentRight,clamp
      });
      if(!frameFit)continue;
      const {gy,gr,gy2,line,count,ym,yRight,bottomLine}=frameFit;
      // The end of the orange title is the beginning of the actual
      // options text. Rectify each column relative to the measured top line
      // before OCR, never feed the orange label to the options OCR.
      const textLeft=q.cx+1,textRight=independentRight?Math.min(W-3,Math.floor(gr-4)):Math.floor(gr-4);
      if(textRight<=textLeft||textRight>=W)continue;
      const textHeight=q.last-q.first+3;
      const {points:optionLine,rect}=global.IIDXResultGeometry.optionTextBounds(
        textLeft,textRight,edgeY,textHeight,W,H);
      const battle=await global.IIDXBattleOption.readAnchored({
        worker,canvas,q,textLeft,textRight,textHeight,edgeY,rightPanel,independentRight,prior,W,H,slope,channel,clamp
      });
      if(!battle.accepted){if(diag)diag.tabTrace.rejects.push({words:battle.words,option:battle.text,candidate:q.start});continue;}
      let text=battle.text;
      // A short USE OPTION tab is too short a slope baseline for the
      // whole 2P options row. Measure its long orange/green upper border
      // independently; constrain to plausible lines through the tab.
      const {textEdgeY,longRail}=rightPanel
        ?global.IIDXResultGeometry.fitLongOptionRail({q,channel,W,H,gr,gx,center,edgeY})
        :{textEdgeY:edgeY,longRail:null};

      let finalRect=rect,finalLine=optionLine,longText=null;
      if(longRail){
        // Measure the bottom orange rule as well, not just the old tab
        // height. Rectify the complete printed text, including A-SCR.
        const {h,top,bottomSupport}=global.IIDXResultGeometry.measureOptionTextHeight({
          gr,gx,textLeft,textRight,textEdgeY,textHeight,channel
        });
        const longRead=await global.IIDXBattleOption.readLongRail({worker,canvas,textLeft,textRight,h,top,text});
        const {shortText}=longRead;longText=longRead.longText;text=longRead.text;
        longRail.bottomHeight=h;longRail.bottomSupport=bottomSupport;longRail.text=longText;
        longRail.usedLongText=text===longText;longRail.shortText=shortText;
        const bounds=global.IIDXResultGeometry.optionTextBounds(textLeft,textRight,top,h,W,H);
        finalLine=bounds.points;finalRect=bounds.rect;
      }
      const frame={rightCenter:line.x,rightLine:[[line.x+line.a*(gy-ym),gy],[gr,yRight]],support:count/Math.max(1,(q.first-gy)/2),slope:line.a,usedRight:gr};
      results.push({candidate:q,independentRight,optRect:finalRect,optionLine:finalLine,optionText:text,longRail,
        gauge:{...(independentRight?{}:prior),has_gauge:true,player_side:q.side,gauge_box:{x1:gx/W,y1:gy/H,x2:gr/W,y2:gy2/H},
          gauge_pct:null,is_hard:null,is_failed:null,
          gaugeFrame1P:q.side==="1P"?frame:null,gaugeFrameUncertain:false,option_anchor:true,independentOptionAnchor:independentRight,optionAnchorFrame:frame,optionGaugeBottomLine:bottomLine}});
    }
    // At small 2P photo sizes, perspective and JPEG resampling can compress
    // the height of a genuine orange run relative to its width. Retry the
    // anisotropic template only when every original candidate was rejected;
    // never replace a successful gauge-corroborated text fallback. Keep .77
    // NCC and the same independent BATTLE word and gauge checks on the retry.
    if(!results.length&&rightPanel&&!refineOnly&&!verified.length&&(anchoredRight||candidates.length))
      return recoverOptionAnchor(canvas,prior,diag,workerFor,true,true,probe);
    if(results.length!==1){if(diag)diag.tabTrace.accepted=results.length;return null;}
    return results[0];
  }
  // Apply the fitted frame's horizontal vanishing direction to a local
  // crop, retaining the inverse map for concrete debug glyph polygons.
  async function locate(canvas,{analyzeGauge=global.IIDXResultGauge.analyze,workerFor,checkpoint,cropDebug,recoveryEnabled=true}){
    const photo=recoveryEnabled&&canvas.width/canvas.height<1.60;
    let probe=null;
    if(photo){
      await checkpoint("匹配橙色 USE OPTION 标记");
      probe=probeOrangeSide(canvas);
      if(cropDebug)cropDebug.orientationProbe={side:probe.side,matched:Object.fromEntries(Object.entries(probe.matched).map(([side,list])=>[side,list.map(q=>({x:q.start,y:q.first,ncc:q.ncc}))]))};
    }
    await checkpoint("测量血条边框");
    let gauge=typeof analyzeGauge==="function"?analyzeGauge(canvas,probe?.side):{has_gauge:false};
    let optionAnchor=null,recovered=null;
    if(photo){
      const attempted=new Set();
      const attempt=(side,refine=false)=>{
        const key=JSON.stringify([side,refine,side==="2P"&&gauge?.player_side==="2P"?gauge?.gauge_box:null]);
        if(attempted.has(key))return Promise.resolve(null);
        attempted.add(key);
        return recoverOptionAnchor(canvas,gauge,cropDebug,workerFor,refine,side==="2P",probe);
      };
      // First honor the unique printed tab. No gauge-side precondition.
      if(probe?.side){
        optionAnchor=await attempt(probe.side);
        if(cropDebug&&optionAnchor?.independentRight)cropDebug.independentRightTrace=cropDebug.tabTrace;
        if(!optionAnchor){
          // A genuine orange tab may still have unreadable options. Do not
          // lock the wrong side when the marker cannot be corroborated.
          gauge=analyzeGauge(canvas);
        }
      }
      if(!optionAnchor&&gauge?.has_gauge&&gauge.player_side==="2P")optionAnchor=await attempt("2P");
      if(!optionAnchor)optionAnchor=await attempt("1P");
      if(!optionAnchor&&!gauge?.has_gauge)optionAnchor=await attempt("1P",true);
      if(!optionAnchor&&(!gauge?.has_gauge||gauge.player_side!=="2P"&&!gauge.gaugeFrame1P)){
        optionAnchor=await attempt("2P");
        if(cropDebug)cropDebug.independentRightTrace=cropDebug.tabTrace;
      }
      if(optionAnchor){
        // 1P binds the rest of its photo geometry to the measured tab. On 2P
        // keep the independent right-side gauge, score and metadata projection.
        recovered=optionAnchor.candidate.side==="1P"?optionAnchor:null;
        gauge=recovered||optionAnchor.independentRight?optionAnchor.gauge:{...gauge,option_anchor:true};
        if(cropDebug){
          const q=optionAnchor.candidate;
          cropDebug.regions.push({name:"独立橙色 USE OPTION 标签",color:"orange",x:q.start,y:q.first,w:q.cx-q.start+1,h:q.last-q.first+1});
          cropDebug.regions.push({name:"USE OPTION · 标签右侧文字",color:"green",points:optionAnchor.optionLine});
        }
        if(cropDebug&&optionAnchor.longRail){cropDebug.longOptionRail=optionAnchor.longRail;cropDebug.regions.push({name:"2P USE OPTION 整条橙色上缘",color:"orange",points:optionAnchor.longRail.points});}
        if(cropDebug)cropDebug.regions.push({name:"橙条上缘 · 血条底边",color:"cyan",points:optionAnchor.gauge.optionGaugeBottomLine});
      }
    }
    return {gauge,optionAnchor,recovered};
  }
  global.IIDXResultLayout={locate,probeOrangeSide};
})(window);

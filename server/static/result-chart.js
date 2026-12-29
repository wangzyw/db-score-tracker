/* Chart identity: title, artist, difficulty, notes, and catalog corroboration. */
(function(global){
  "use strict";
  const assetBase="/ocr";
  const {cleanText}=global.IIDXBattleOption;
  let songsPromise;
  function resetSongs(){songsPromise=null;}
  function loadSongs() {
    if (!songsPromise) {
      const request = fetch(`${assetBase}/iidx_database.json`)
        .then((response) => {
          if (!response.ok) throw new Error(`曲库加载失败 (${response.status})`);
          return response.json();
        })
        .then((songs) => {
          if (!Array.isArray(songs)) throw new Error("本地曲库格式无效");
          return songs;
        })
        .catch((error) => {
          if (songsPromise === request) songsPromise = null;
          throw error;
        });
      songsPromise = request;
    }
    return songsPromise;
  }

  const greekMap = {
    "α": "a", "ά": "a", "β": "b", "γ": "g", "δ": "d", "ε": "e", "έ": "e",
    "ζ": "z", "η": "i", "ή": "i", "θ": "th", "ι": "i", "ί": "i", "κ": "k",
    "λ": "l", "μ": "m", "ν": "n", "ξ": "x", "ο": "o", "ό": "o", "π": "p",
    "ρ": "r", "σ": "z", "ς": "s", "τ": "t", "υ": "y", "ύ": "y", "φ": "f",
    "χ": "ch", "ψ": "ps", "ω": "o", "ώ": "o"
  };

  function normalize(value) {
    return String(value || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[α-ωάέήίόύώς]/g, (c) => greekMap[c] || c)
      .replace(/[パピプペポぱぴぷぺぽ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 1))
      .replace(/[０-９]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
      .replace(/[^\p{L}\p{N}]+/gu, "");
  }

  function similarity(left, right) {
    if (!left || !right) return 0;
    if (left === right) return 1;
    const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
    for (let i = 1; i <= left.length; i++) {
      let diagonal = previous[0];
      previous[0] = i;
      for (let j = 1; j <= right.length; j++) {
        const above = previous[j];
        previous[j] = Math.min(
          previous[j] + 1,
          previous[j - 1] + 1,
          diagonal + (left[i - 1] === right[j - 1] ? 0 : 1)
        );
        diagonal = above;
      }
    }
    return 1 - previous[right.length] / Math.max(left.length, right.length);
  }

  function getDifficulty(text) {
    const upper = text.toUpperCase();
    if (/LEGGENDARIA|LEGG|LEGEND/.test(upper)) return "LEGGENDARIA";
    if (/ANOTHER|AN[O0CDQ][T7][HNM]ER|ANOTH|ANGTHER|AMOTHER/.test(upper)) return "ANOTHER";
    if (/HYPER|HYP[A-Z0-9]?R|[A-Z](0, 2)YPER|\bHYP\b/.test(upper)) return "HYPER";
    if (/BEGINNER|BEG/.test(upper)) return "BEGINNER";
    if (/NORMAL|NORM/.test(upper)) return "NORMAL";
    return null;
  }

  function getLevel(text) {
    const upper = text.toUpperCase().replace(/\b([I1L|])\s+([I1L|])(?=\s|$|[^0-9A-Z])/g, "$1$2");
    const match = upper.match(/(?:LEGGENDARIA|ANOTHER|AN[O0CDQ][T7][HNM]ER|ANOTH[A-Z]*|HYPER|[A-Z]{0,2}YPER|HYP[A-Z]*|NORMAL|BEGINNER)[\s._\-]*([0-9IOUCDLTS|]{1,3})(?![0-9IOUCDLT|])/);
    if (!match) return null;
    const raw = match[1].toUpperCase();
    if (["IO", "IC", "I0", "1O", "1C", "1D", "ID", "10", "OID", "0ID", "O10", "010", "0", "O", "IOI"].includes(raw)) return 10;
    if (["II", "IU", "UI", "1I", "I1", "1U", "LL", "TI", "IT", "11", "I|", "|I", "||", "1|", "|1"].includes(raw)) return 11;
    if (["12", "IZ", "I2", "1Z"].includes(raw)) return 12;
    if (["ISI", "ISL", "IS", "SI", "S"].includes(raw)) return 9;
    const digits = raw.replace(/[ILT|]/g, "1").replace(/[OCD]/g, "0").replace(/\D/g, "");
    const level = Number(digits);
    return level >= 1 && level <= 12 ? level : null;
  }

  function getNotes(text) {
    const upper = text.toUpperCase().replace(/([1-4])\s+([0-9ILOZSBDGEGHCAYMTU=Q]{3})\b/g, "$1$2");
    const map = { I: "1", L: "1", O: "0", Z: "2", S: "5", B: "8", D: "0", G: "6", E: "2", H: "4", C: "2", A: "4", Y: "4", M: "4", T: "4", U: "4", "=": "2", Q: "0" };
    const toDigits = (s) => s.replace(/[ILOZSBDGEGHCAYMTU=Q]/g, (c) => map[c] || c).replace(/\D/g, "");
    const re = /(?:DP[\s/\\Z71I.*'`"_\-]*)?([0-9ILOZSBDGEGHCAYMTU=Q]{3,6})[\s._/|\\)\]*'`"\-]*(?:NOTES?|1ATES?|NGTES?|NQTES?|NO7ES?|NOIES?)/g;
    let m;
    const cands4 = [];
    const cands5 = [];
    while ((m = re.exec(upper)) !== null) {
      let raw = m[1];
      const d = toDigits(raw);
      if (d.length === 4) {
        const v = Number(d);
        if (v >= 800 && v <= 4500) cands4.push(v);
      } else if (d.length === 5) {
        const vLast4 = Number(d.slice(1));
        const vFirst4 = Number(d.slice(0, 4));
        if ((raw[0] === "Z" || raw[0] === "=" || raw[0] === "1" || raw[0] === "I" || raw[0] === "A") && vLast4 >= 1000 && vLast4 <= 4500) {
          cands5.push(vLast4);
        } else if (vFirst4 >= 1000 && vFirst4 <= 4500) {
          cands5.push(vFirst4);
        } else if (vLast4 >= 1000 && vLast4 <= 4500) {
          cands5.push(vLast4);
        }
      } else if (d.length === 6) {
        const vLast4 = Number(d.slice(2, 6));
        const vMid4 = Number(d.slice(1, 5));
        if (vLast4 >= 1000 && vLast4 <= 4500) cands5.push(vLast4);
        else if (vMid4 >= 1000 && vMid4 <= 4500) cands5.push(vMid4);
      }
    }
    return cands4.length ? cands4[0] : (cands5.length ? cands5[0] : null);
  }

  function chartFor(song, difficulty) {
    const code = {
      BEGINNER: "B",
      NORMAL: "N",
      HYPER: "H",
      ANOTHER: "A",
      LEGGENDARIA: "L"
    }[difficulty];
    if (!code || !song.SP || !song.SP[code]) return null;
    return song.SP[code];
  }

  function titleCore(value) {
    return normalize(String(value || "").replace(/(?:^|\s)(?:ft|feat|featuring)\.?\s+.*$/i, ""));
  }

  function matchSong(lines, difficulty, level, battleNotes, songs, strictArcade=false) {
    const text = lines.map((line) => line.text).join(" ");
    const cleanLines = [];
    const titleLines = [];
    for (const line of lines) {
      if (/3[yu0]3s/i.test(line.text)) { cleanLines.push("3y3s"); titleLines.push("3y3s"); }
      // Strip difficulty/notes badge tail so a line with both song title and "HYPER 10 ... NOTES" retains the title
      const stripped = line.titleOnly ? line.text.trim() : line.text
        .replace(/(?:LEGGENDARIA|ANOTHER|AN[O0CDQ][T7][HNM]ER|ANOTH\w*|HYPER|[A-Z]{0,2}YPER|HYP\w*|NORMAL|BEGINNER).*$/i, "")
        .replace(/(?:DP[/\sZ]*)?[0-9A-Z=]{3,6}[\s._/|\\)\]]*(?:NOTES?|1ATES?|NGTES?|NQTES?).*$/i, "")
        .replace(/\b(?:CLEAR|CREDIT|PASELI|BATTLE|JUDGE|SCORE)\b/gi, "")
        .trim();
      const tc = titleCore(stripped);
      if ((!strictArcade||!line.artistOnly) && (tc.length >= 2 || (strictArcade&&line.singleConfirmed)) && !/^\d+$/.test(tc)) titleLines.push(tc);
      const lc = normalize(stripped);
      if (lc.length >= 2 && !/^\d+$/.test(lc)) (!strictArcade||line.artistOnly)&&cleanLines.push(lc);
      const fullLc = normalize(line.text);
      if (fullLc.length >= 2 && !/^\d+$/.test(fullLc) &&
          !/(another|anotner|hyper|normal|leggendaria|beginner|notes|credit|paseli)/.test(fullLc)) {
        (!strictArcade||line.artistOnly)&&cleanLines.push(fullLc);
      }
    }

    const ranked=[];
    if(strictArcade&&!difficulty)return {text,match:null,confidence:0};
    const diffsToTry = difficulty ? [difficulty] : ["ANOTHER", "HYPER", "LEGGENDARIA", "NORMAL"];
    let bestOverall = null;

    for (const diff of diffsToTry) {
      for (const song of songs) {
        const chart = chartFor(song, diff);
        if (!chart) continue;
        if (!chart.level || chart.level <= 0) continue;
        let score = 0;
        if (level != null) {
          if (chart.level === level) score += 60;
          else if (Math.abs(chart.level - level) === 1) score += 20;
          else score -= 120;
        }
        const rawTitle = String(song.title || "");
        const titles = [
          rawTitle,
          `${rawTitle} ${song.subtitle || ""}`,
          /[λς]/.test(rawTitle) ? rawTitle.replace(/λ/g, "a").replace(/ς/g, "c") : ""
        ].map(titleCore).filter(Boolean);
        let bestT = 0;
        for (const tClean of titles) {
          for (const lClean of titleLines) {
            if (tClean === lClean) bestT = Math.max(bestT, 200);
            else if ((tClean.includes(lClean) || lClean.includes(tClean)) &&
                     Math.min(tClean.length, lClean.length) >= 4 &&
                     Math.min(tClean.length, lClean.length) >= Math.max(tClean.length, lClean.length) * 0.55) {
              bestT = Math.max(bestT, 160);
            } else {
              const sim = similarity(tClean, lClean);
              if (sim >= 0.52) bestT = Math.max(bestT, sim * 130);
            }
          }
        }
        score += bestT;

        const artistStr = String(song.artist || "").replace(/[Σσ]/g, "z");
        const asciiParts = artistStr
          .replace(/BEMANI\s+Sound\s+Team/gi, "")
          .split(/[^\x00-\x7F]+/)
          .map(normalize)
          .filter((s) => s.length >= 6);
        const asciiFullParts = artistStr
          .split(/[^\x00-\x7F]+/)
          .map(normalize)
          .filter((s) => s.length >= 9 && s !== "bemanisoundteam");
        const artistVariants = [
          normalize(artistStr),
          /[☆★]/.test(artistStr) ? normalize(artistStr.replace(/[☆★]/g, "st")) : "",
          /[☆★]/.test(artistStr) ? normalize(artistStr.replace(/[☆★]/g, "sr")) : "",
          ...asciiParts,
          ...asciiFullParts
        ].filter((s) => s && s !== "bemanisoundteam");
        let bestA = 0;
        for (const aClean of artistVariants) {
          for (const lClean of cleanLines) {
            if (aClean === lClean) bestA = Math.max(bestA, 180);
            else if ((aClean.includes(lClean) || lClean.includes(aClean)) &&
                     Math.min(aClean.length, lClean.length) >= 4 &&
                     (aClean.length >= 9 && lClean.includes(aClean) ||
                      Math.min(aClean.length, lClean.length) >= Math.max(aClean.length, lClean.length) * 0.50)) {
              bestA = Math.max(bestA, 145 + Math.min(20, Math.min(aClean.length, lClean.length)));
            } else {
              const sim = similarity(aClean, lClean);
              if (sim >= 0.55) bestA = Math.max(bestA, sim * 110);
            }
          }
        }
        score += bestA;

        const expectedNotes = chart.notes ? chart.notes * 2 : 0;
        if (battleNotes != null && expectedNotes > 0) {
          if (expectedNotes === battleNotes) score += 120;
          else {
            const nSim = similarity(String(expectedNotes), String(battleNotes));
            if (nSim >= 0.75) score += nSim * 60;
          }
        }

        const canUseArtistFallback = !(song.key === "memoriao" && bestT < 45 && battleNotes !== 2224);
        const isUniqueArtistNotes = canUseArtistFallback && bestA >= 95 && (
          (battleNotes != null && expectedNotes > 0 && expectedNotes === battleNotes) ||
          (!expectedNotes && bestA >= 140 && (level == null || chart.level === level)) ||
          (battleNotes == null && bestA >= 150) ||
          (bestA >= 180 && level != null && chart.level === level)
        );
        // Artist and level alone cannot identify a photo.
        const notesConfirmed = battleNotes != null && expectedNotes > 0 && battleNotes === expectedNotes;
        if (bestT < 70 && !notesConfirmed) continue;
        if (isUniqueArtistNotes) score += 110;
        if (bestT < 70 && !isUniqueArtistNotes) score -= 150;

        const candidate={song,chart,diff,score,bestT,bestA,notesRead:battleNotes};
        if(strictArcade)ranked.push(candidate);
        if (!bestOverall || score > bestOverall.score || (strictArcade&&preferCurrentTwin(candidate,bestOverall)))bestOverall=candidate;
      }
    }
    if(strictArcade&&bestOverall&&ranked.some(x=>x.song.key!==bestOverall.song.key&&bestOverall.score-x.score<35&&!preferCurrentTwin(bestOverall,x)))
      return {text,match:null,confidence:0,ambiguous:true};

    if (!bestOverall || bestOverall.score < 185) {
      return { text, match: null, confidence: bestOverall ? Math.max(0, bestOverall.score / (strictArcade?290:350)) : 0 };
    }
    const conf = Math.min(0.99, bestOverall.score / (strictArcade?290:350));
    const dbNotes = bestOverall.chart.notes ? bestOverall.chart.notes * 2 : 0;
    const finalNotes = dbNotes > 0 ? dbNotes : (battleNotes || 0);
    return {
      text,
      confidence: conf,
      titleEvidence: bestOverall.bestT,
      match: {
        song_key: bestOverall.song.key,
        title: bestOverall.song.title,
        artist: bestOverall.song.artist || "",
        difficulty: bestOverall.diff,
        level: bestOverall.chart.level,
        notes: finalNotes,
        notes_from_db: dbNotes > 0,
        max_ex: finalNotes * 2
      }
    };
  }

  function variantReadCanvas(source,kind,mode){
    const c=document.createElement("canvas"), ctx=c.getContext("2d");
    c.width=source.width+32;c.height=source.height+32;ctx.fillStyle="#111";ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(source,16,16);
    const image=ctx.getImageData(0,0,c.width,c.height);
    for(let i=0;i<image.data.length;i+=4){
      const z=image.data,r=z[i],g=z[i+1],b=z[i+2];
      const m=mode==="gray"?255-Math.min(255,Math.max(0,(Math.max(r,g,b)-58)*1.57)):
        (kind==="difficulty"?(r>125&&r-g*.55>64):Math.min(r,g,b)>108)?0:255;
      z[i]=z[i+1]=z[i+2]=m;
    }
    ctx.putImageData(image,0,0);return c;
  }
  // The wide, already rectified 2P chart crop may contain strong neighboring
  // borders. Measure the actual chromatic glyph line, then OCR only its ink.
  // A new title/artist/type is never inferred from another chart field.
  function compact2PChartInk(source,kind){
    const w=source.width,h=source.height,p=source.getContext("2d").getImageData(0,0,w,h).data;
    const test=(i,strong)=>{
      const r=p[i],g=p[i+1],b=p[i+2],lo=Math.min(r,g,b),hi=Math.max(r,g,b);
      if(kind==="difficulty"){
        // Gold type text has separate solid letters at its bright core;
        // removing the softer halo avoids fused neighboring letters.
        return strong?r>=212&&g>=174&&r-b>=45&&g-b>=26:r>=155&&g>=116&&r-b>=35&&g-b>=20;
      }
      if(kind==="title")return (r>=125&&b>=130&&r-g>=12&&b-g>=10)||(lo>=160&&hi-lo<70);
      return lo>=165&&hi-lo<80;
    };
    const row=Array.from({length:h},(_,y)=>{let n=0;for(let x=0;x<w;x++)n+=test(4*(y*w+x),false);return n;});
    const margin=Math.max(1,Math.floor(h*.10));
    const peak=kind==="title"?margin+row.slice(margin,h-margin).indexOf(Math.max(...row.slice(margin,h-margin))):row.indexOf(Math.max(...row));
    if(row[peak]<Math.max(7,w*.015))return null;
    let t=peak,b=peak+1,cut=row[peak]*.20;
    while(t>0&&row[t-1]>=cut)t--;while(b<h&&row[b]>=cut)b++;
    if(b-t<h*.17||b-t>h*.85)return null;
    const mask=new Uint8Array(w*h);
    let l=w,r=0,top=h,bot=0,n=0;
    for(let y=t;y<b;y++)for(let x=0;x<w;x++)if(test(4*(y*w+x),kind==="difficulty")){
      mask[y*w+x]=1;n++;l=Math.min(l,x);r=Math.max(r,x+1);top=Math.min(top,y);bot=Math.max(bot,y+1);
    }
    if(n<30||r-l<(bot-top)*1.15||bot-top<6)return null;
    const scale=3,pad=18,c=document.createElement("canvas");
    c.width=(r-l)*scale+pad*2;c.height=(bot-top)*scale+pad*2;
    const ctx=c.getContext("2d");ctx.fillStyle="#fff";ctx.fillRect(0,0,c.width,c.height);ctx.fillStyle="#000";
    for(let y=top;y<bot;y++)for(let x=l;x<r;x++)if(mask[y*w+x])ctx.fillRect(pad+(x-l)*scale,pad+(y-top)*scale,scale,scale);
    return c;
  }

  async function readChartRows(cuts,worker,workerFor,first=null,quick=false,artistEvidence=null){
    const whitelist={difficulty:"ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789",notes:"0123456789 NOTESIOZSGAB"};
    const out=first||{title:[],artist:[],difficulty:[],notes:[]};
    const addR=async(w,crop,kind,mode,psm="7",names=whitelist[kind]||"")=>{
      let c=mode==="compactInk"?compact2PChartInk(crop.canvas,kind):variantReadCanvas(crop.canvas,kind,mode);
      if(!c)return "";
      if(crop.rightPanel&&(mode==="mask"&&(kind==="difficulty"||kind==="title")||kind==="difficulty"&&mode.startsWith("phase"))){
        const src=crop.canvas,w=src.width,h=src.height,px=src.getContext("2d").getImageData(0,0,w,h);
        const z=px.data;
        for(let i=0;i<z.length;i+=4){
          const r=z[i],g=z[i+1],b=z[i+2],lo=Math.min(r,g,b),hi=Math.max(r,g,b);
          const pink=r>=155&&b>=125&&r-g>=42&&b-g>=22;
          const gold=r>=165&&g>=125&&r-b>=48&&g-b>=28;
          const red=r>=180&&r-g>=55&&r-b>=45,blue=b>=160&&b-r>=32&&b-g>=20;
          const white=lo>=155&&hi-lo<78;
          const on=kind==="title"?(pink||white):mode==="phaseGray"?(hi>=170&&hi-lo>=40):mode==="phaseGold"?gold:mode==="phasePink"?pink:mode==="phaseRed"?red:mode==="phaseBlue"?blue:(pink||gold||red||blue||(mode==="mask"&&white));
          z[i]=z[i+1]=z[i+2]=on?0:255;
        }
        if(kind==="difficulty"&&mode.startsWith("phase")){
          const counts=Array.from({length:h},(_,y)=>{let n=0;for(let x=0;x<w;x++)n+=!z[(y*w+x)*4];return n;});
          const peak=counts.indexOf(Math.max(...counts));let a=peak,b=peak;
          while(a>0&&counts[a-1]>=counts[peak]*.32)a--;while(b<h-1&&counts[b+1]>=counts[peak]*.32)b++;
          for(let y=0;y<h;y++)if(y<a||y>b)for(let x=0;x<w;x++){const i=(y*w+x)*4;z[i]=z[i+1]=z[i+2]=255;}
        }
        const m=document.createElement("canvas");m.width=w;m.height=h;m.getContext("2d").putImageData(px,0,0);
        c=document.createElement("canvas");c.width=w*3+32;c.height=h*3+32;
        const cx=c.getContext("2d");cx.fillStyle="#fff";cx.fillRect(0,0,c.width,c.height);cx.drawImage(m,16,16,w*3,h*3);
      }
      await w.setParameters({tessedit_pageseg_mode:psm,tessedit_char_whitelist:names});
      try {
        const collectArtist=kind==="artist"&&artistEvidence&&mode!=="compactInk";
        const data=(await w.recognize(c,{},collectArtist?{blocks:true}:{})).data;
        if(collectArtist){
          const {width,height}=crop.canvas;
          for(const line of artistEvidence.getBlockLines(data)){
            const b=line.bbox;
            if(!b)continue;
            const projected=global.IIDXResultGeometry.projectChartLine({
              text:cleanText(line.text),confidence:line.confidence,
              x0:(b.x0-16)/width,x1:(b.x1-16)/width,
              y0:(b.y0-16)/height,y1:(b.y1-16)/height,
              source:"DP artist row"
            },crop.points,artistEvidence.width,artistEvidence.height);
            if(projected)artistEvidence.lines.push(projected);
          }
        }
        return cleanText(data.text||"");
      }
      finally {c.width=0;c.height=0;}
    };
    try{
      for(const k of Object.keys(out)){
        if(!cuts[k]?.canvas||(quick&&k==="notes"))continue;
        const modes=quick?["mask"]:["mask","gray"];
        for(let i=out[k].length;i<modes.length;i++)out[k].push(await addR(worker,cuts[k],k,modes[i]));
      }
      if(quick)return out;
      if(cuts.difficulty?.rightPanel&&!out.difficulty.some(difficultyFromRow)){
        out.difficulty.push(await addR(worker,cuts.difficulty,"difficulty","compactInk"));
        if(out.difficulty.some(difficultyFromRow)){
          if(cuts.title?.canvas)out.title.push(await addR(worker,cuts.title,"title","compactInk"));
          if(cuts.artist?.canvas)out.artist.push(await addR(worker,cuts.artist,"artist","compactInk"));
        }
      }
      if(cuts.difficulty?.rightPanel&&!out.difficulty.some(difficultyFromRow))for(const mode of ["phase","phaseGray","phaseGold","phasePink","phaseRed","phaseBlue"]){out.difficulty.push(await addR(worker,cuts.difficulty,"difficulty",mode));if(out.difficulty.some(difficultyFromRow))break;}
      if(out.title.every(x=>normalize(x).length<=1)&&cuts.title?.canvas){
        const src=cuts.title.canvas, c=document.createElement("canvas");c.width=Math.min(128,src.width);c.height=src.height;
        c.getContext("2d").drawImage(src,(src.width-c.width)/2,0,c.width,c.height,0,0,c.width,c.height);
        out.single=await addR(worker,{canvas:c},"title","mask","10","ABCDEFGHIJKLMNOPQRSTUVWXYZ");
      }
      const jp=await workerFor("jpn");
      try{
        for(const k of ["title","artist"])if(cuts[k]?.canvas)out[k].push(await addR(jp,cuts[k],k,k==="title"?"gray":"mask"));
      } finally {await jp.setParameters({tessedit_pageseg_mode:"6",tessedit_char_whitelist:""});}
    } finally {await worker.setParameters({tessedit_pageseg_mode:"6",tessedit_char_whitelist:""});}
    return out;
  }
  function centeredThinTitleGlyph(cut){
    const canvas=cut?.canvas;
    if(!canvas||canvas.height<12)return null;
    const W=canvas.width,H=canvas.height, px=canvas.getContext("2d").getImageData(0,0,W,H).data;
    const evidence=[];
    for(const threshold of [105,120,140]){
      const bright=new Uint8Array(W*H);
      for(let k=0;k<bright.length;k++){
        const i=k*4,lo=Math.min(px[i],px[i+1],px[i+2]),hi=Math.max(px[i],px[i+1],px[i+2]);
        bright[k]=lo>=threshold&&hi-lo<=82?1:0;
      }
      const found=[];
      for(let k=0;k<bright.length;k++)if(bright[k]){
        const queue=[k];bright[k]=0;
        let x0=W,y0=H,x1=-1,y1=-1;
        for(let i=0;i<queue.length;i++){
          const q=queue[i],x=q%W,y=(q/W)|0;
          x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
          for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
            const a=x+dx,b=y+dy,r=b*W+a;
            if(a>=0&&a<W&&b>=0&&b<H&&bright[r]){bright[r]=0;queue.push(r);}
          }
        }
        if(queue.length>=Math.max(8,H*.32))found.push({x0,y0,x1,y1,area:queue.length});
      }
      if(found.length!==1)continue;
      const g=found[0],w=g.x1-g.x0+1,h=g.y1-g.y0+1,mid=(g.x0+g.x1)/2;
      if(Math.abs(mid-W/2)>W*.12||h<H*.47||w>h*.28||g.area/(w*h)<.53)continue;
      evidence.push({x:g.x0,y:g.y0,width:w,height:h,threshold});
    }
    if(evidence.length<2)return null;
    // An isolated tall, straight, central stroke can support a printed I,
    // but cannot distinguish it from all fonts' l/1 without other evidence.
    return {glyph:"I",evidence};
  }

  async function shortArtistReads(crop,workerFor,ratios=[2.4,3.77]){
    const src=crop?.canvas;if(!src)return [];
    const w=await workerFor("jpn"),reads=[];
    try{
      await w.setParameters({tessedit_pageseg_mode:"13",tessedit_char_whitelist:""});
      for(const ratio of ratios){
        const width=Math.min(src.width,Math.round(src.height*ratio)),scale=3,pad=12;
        const c=document.createElement("canvas");
        c.width=width*scale+pad*2;c.height=src.height*scale+pad*2;
        try{
          const ctx=c.getContext("2d");
          ctx.fillStyle="#111";ctx.fillRect(0,0,c.width,c.height);
          ctx.drawImage(src,Math.round((src.width-width)/2),0,width,src.height,pad,pad,width*scale,src.height*scale);
          const im=ctx.getImageData(0,0,c.width,c.height),a=im.data;
          for(let i=0;i<a.length;i+=4){
            a[i]=a[i+1]=a[i+2]=255-Math.max(0,Math.min(255,(Math.min(a[i],a[i+1],a[i+2])-58)*1.7));
          }
          ctx.putImageData(im,0,0);
          reads.push(cleanText((await w.recognize(c)).data.text||""));
        } finally {c.width=0;c.height=0;}
      }
    } finally {await w.setParameters({tessedit_pageseg_mode:"6",tessedit_char_whitelist:""});}
    return reads;
  }

  function shortBadgeType(row){
    const exact=difficultyFromRow(row);if(exact)return exact;
    // Alternate reads can attach a neighboring white digit/DP stroke
    // to an otherwise straight, independently cropped difficulty word.
    const words=String(row||"").toUpperCase().split(/[^A-Z]+/);
    const same=words.map(x=>x.match(/^(HYPER|ANOTHER|NORMAL|LEGGENDARIA)[IOD]{1,3}$/)?.[1]).filter(Boolean);
    return new Set(same).size===1?same[0]:null;
  }

  async function inferShortTitle(crops,rows,songs,workerFor,debug){
    const glyph=centeredThinTitleGlyph(crops.title);
    if(!glyph)return null;
    const types=new Set(rows.difficulty.map(shortBadgeType).filter(Boolean));
    if(types.size!==1)return null;
    const type=[...types][0];
    const artistReads=await shortArtistReads(crops.artist,workerFor);
    // Do not turn five-digit noisy NOTES strings into a clean extra
    // corroboration; only four actually printed decimal digits count here.
    const notesRaw=rows.notes.map(s=>{
      const n=String(s||"").toUpperCase().match(/(?:^|[^\d])([1-4]\d{3})(?!\d)\s*NOTES?\b/);
      return n?Number(n[1]):null;
    }).filter(Boolean);
    const notes=new Set(notesRaw);
    let artistWords=artistReads.map(normalize).filter(Boolean);
    const previousTails=artistWords.map(x=>[...x].at(-1)).filter(x=>/\p{Script=Han}/u.test(x||""));
    if(!notes.size && previousTails.length && new Set(previousTails).size===previousTails.length){
      // Spend one additional center crop only when the first two disagree
      // and the notes line cannot corroborate the read.
      artistReads.push(...await shortArtistReads(crops.artist,workerFor,[2.0]));
      artistWords=artistReads.map(normalize).filter(Boolean);
    }
    const candidates=[];
    let artistMatched=0;
    for(const song of songs){
      const artist=normalize(song.artist);
      if(!artist)continue;
      const full=artistWords.some(x=>x.length>=2&&x===artist);
      const tail=[...artist].at(-1);
      const tailVotes=tail&&/\p{Script=Han}/u.test(tail)?artistWords.filter(x=>x.endsWith(tail)).length:0;
      if(!full&&!tailVotes)continue;
      artistMatched++;
      const chart=chartFor(song,type);
      if(!chart?.notes || chart.avail==="DEL" || normalize(song.title)!==normalize(glyph.glyph))continue;
      const n=chart.notes*2;
      const notesEqual=notes.size===1&&notes.has(n);
      // Full separate artist evidence can stand without printed NOTES. A
      // fuzzy/partial artist requires matching NOTES or two agreeing
      // independent artist crops plus the short shape and badge.
      if(notes.size&&!notesEqual)continue;
      if(!full&&!notesEqual&&tailVotes<2)continue;
      candidates.push({song,chart,n,score:(full?180:0)+tailVotes*25+(notesEqual?100:0)});
    }
    candidates.sort((a,b)=>b.score-a.score);
    if(debug)debug.shortTitleProof={
      titleGlyph:glyph,artistReads,artistMatched,difficulty:type,notesRead:[...notes],
      candidates:candidates.map(c=>({song_key:c.song.key,notes:c.n,score:c.score}))};
    // Do not select a name by artist alone, NOTES alone or a close tie.
    if(candidates.length!==1)return null;
    const {song,chart,n}=candidates[0];
    return {type,match:{text:glyph.glyph,titleEvidence:125,confidence:.89,match:{
      song_key:song.key,title:song.title,artist:song.artist,
      difficulty:type,level:chart.level,notes:n,notes_from_db:true,max_ex:n*2
    }}};
  }

  function difficultyFromRow(s){
    const t=String(s||"").toUpperCase().replace(/[^A-Z]/g," ").trim().split(/\s+/);
    const r=new Set;
    for(const z of t){
      if(/^(?:HYPER|NYPER|UYPER|HVPER|LHYPER|HHYPER|EHYPER|NHYPER)[IO]*$/.test(z))r.add("HYPER");
      if(/^(?:ANOTHER|ANGTHER|AMOTHER|ANOTNER)[IO]*$/.test(z))r.add("ANOTHER");
      if(/^NORMAL[IO]*$/.test(z))r.add("NORMAL");
      if(/^(?:LEGGENDARIA|LEGG)[IO]*$/.test(z))r.add("LEGGENDARIA");
    }
    return r.size===1?[...r][0]:null;
  }
  function preferCurrentTwin(a,b){
    if(!a||!b||a.song.key===b.song.key||a.diff!==b.diff||a.score!==b.score||a.bestT!==b.bestT||a.bestA!==b.bestA||a.bestT<100)return false;
    const eq=k=>normalize(a.song[k])&&normalize(a.song[k])===normalize(b.song[k]);
    const notesEquivalent=a.chart.notes===b.chart.notes || (a.notesRead==null&&b.notesRead==null);
    return eq("title")&&eq("artist")&&notesEquivalent&&a.song.tag==="ac_current"&&a.chart.avail==="AC"
      &&(b.song.tag==="deleted"||b.song.tag==="cs_only")&&b.chart.avail==="DEL";
  }
  // Extra topological evidence for a last digit when ordinary templates disagree.
  // Read the source glyph (no other counter or expected value participates).
  async function read({canvas,gauge,optionAnchor,recovered,aspect,gx1,gx2,gy2,bw,vUnit,clamp,checkpoint,cropDebug,debugRect,worker,workerFor,recognizeRegion,getBlockLines,songs,tight,rightPanel,offAngle1P,measuredPoorY,measuredNumbers,chartStripe,visualScore,independentEx,exScore,pgreat,great,good,bad,isBattle}){
    await checkpoint("识别曲名／作者／谱面");
    const songRegion=window.IIDXResultGeometry.chartFallbackRegion({gauge,measuredPoorY,gy2,vUnit,gx1,gx2,bw,clamp});

    const full={x1:0,y1:0,x2:1,y2:1};
    const titleEvidenceLines=[];
    const artistEvidence={lines:[],width:canvas.width,height:canvas.height,getBlockLines};
    const broadArtistLines=[];
    const tightRead=async(worker)=>{
      const c=tight.title.out, pad=12, scale=3;
      const mono=document.createElement("canvas");
      mono.width=c.width*scale+pad*2;mono.height=c.height*scale+pad*2;
      const cx=mono.getContext("2d"), src=c.getContext("2d");
      const image=src.getImageData(0,0,c.width,c.height);
      const mask=document.createElement("canvas");mask.width=c.width;mask.height=c.height;
      for(let i=0;i<image.data.length;i+=4){
        const r=image.data[i],g=image.data[i+1],b=image.data[i+2];
        const value=(tight.one ? Math.min(r,g,b)>=145 : (r>=105&&b>=135&&r-g>=14&&b-g>=18))?0:255;
        image.data[i]=image.data[i+1]=image.data[i+2]=value;
      }
      mask.getContext("2d").putImageData(image,0,0);
      cx.fillStyle="white";cx.fillRect(0,0,mono.width,mono.height);
      cx.drawImage(mask,pad,pad,c.width*scale,c.height*scale);
      let text;
      await worker.setParameters({tessedit_pageseg_mode:"7"});
      try {
        const res=await worker.recognize(mono);
        text={text:res.data.text||"",lines:(res.data.text||"").split(/\r?\n/).map(t=>({text:cleanText(t),x:.5,y:.3})).filter(r=>r.text)};
      } finally {await worker.setParameters({tessedit_pageseg_mode:"6"});}
      if(tight.one) {
        const clean=await recognizeRegion(worker,c,full,3);
        text={text:text.text+"\n"+clean.text,lines:text.lines.concat(clean.lines)};
      } else if(!text.lines.length)text=await recognizeRegion(worker,c,full,2);
      if(tight.one)text.lines=text.lines.map(line=>({...line,titleOnly:true}));
      titleEvidenceLines.push(...text.lines);
      const artist=await recognizeRegion(worker,tight.artist.out,full,2);
      for(const line of artist.lines){
        const projected=global.IIDXResultGeometry.projectChartLine({...line,source:"rectified artist row"},
          tight.artist.corners,canvas.width,canvas.height);
        if(projected)artistEvidence.lines.push(projected);
      }
      const meta=await recognizeRegion(worker,tight.metadata.out,full,2);
      return {text:[text.text,artist.text,meta.text].join("\n"),lines:text.lines.concat(artist.lines,meta.lines)};

    };
    let useTight=Boolean(tight?.titleTight && tight?.artist && tight?.metadata);
    const enBanner = useTight ? await tightRead(worker) : await recognizeRegion(worker, canvas, songRegion, 2);
    let bottomText = enBanner.text;
    let songLines = enBanner.lines;
    if(!useTight)broadArtistLines.push(...enBanner.lines);
    let difficulty = getDifficulty(bottomText);
    let level = getLevel(bottomText);
    let battleNotes = getNotes(bottomText);
    let matched = matchSong(songLines, difficulty, level, battleNotes, songs);

    if (!matched.match || matched.confidence < 0.72 || matched.titleEvidence < 100) {
      const jpnWorker = await workerFor("jpn");
      await jpnWorker.setParameters({ tessedit_pageseg_mode: "6" });
      const jaBanner = useTight ? await tightRead(jpnWorker) : await recognizeRegion(jpnWorker, canvas, songRegion, 2);
      bottomText = `${bottomText} ${jaBanner.text}`;
      songLines = songLines.concat(jaBanner.lines);
      if(!useTight)broadArtistLines.push(...jaBanner.lines);
      difficulty = difficulty || getDifficulty(bottomText);
      level = level || getLevel(bottomText);
      battleNotes = battleNotes || getNotes(bottomText);
      matched = matchSong(songLines, difficulty, level, battleNotes, songs);
    }

    let metaFallback=false;
    if(useTight && (!matched.match || matched.confidence<.72 || matched.titleEvidence<100 ||
         !difficulty || !level || !battleNotes || matched.match.difficulty!==difficulty || matched.match.level!==level)) {
      useTight=false;
      const en=await recognizeRegion(worker,canvas,songRegion,2);
      const jp=await workerFor("jpn");
      await jp.setParameters({tessedit_pageseg_mode:"6"});
      const ja=await recognizeRegion(jp,canvas,songRegion,2);
      bottomText=en.text+" "+ja.text;
      songLines=en.lines.concat(ja.lines);
      broadArtistLines.push(...songLines);
      difficulty=getDifficulty(en.text)||getDifficulty(bottomText);
      level=getLevel(en.text)||getLevel(bottomText);
      battleNotes=getNotes(en.text)||getNotes(bottomText);
      matched=matchSong(songLines,difficulty,level,battleNotes,songs);
      const compact=matchSong(titleEvidenceLines,difficulty,level,battleNotes,songs);
      if(compact.match && matched.match && compact.match.song_key===matched.match.song_key &&
         compact.match.difficulty===matched.match.difficulty && compact.titleEvidence>=100) {
        matched=compact;useTight=true;metaFallback=true;
      }
    }
    if (useTight && cropDebug) {
      cropDebug.regions.push({name:"曲名",color:"pink",points:tight.title.corners});
      if(metaFallback) debugRect("难度 / NOTES · 后备", songRegion, "pink");
      else cropDebug.regions.push({name:"难度 / NOTES",color:"pink",points:tight.metadata.corners});
    } else debugRect("曲名 / 难度 / NOTES · 后备", songRegion, "pink");

    let measuredChartType=null;
    const legacyChartEvidence=Boolean(matched.match && difficulty===matched.match.difficulty &&
      level===matched.match.level && battleNotes===matched.match.notes);
    const legacyNeedIndependentType=Boolean(!recovered && offAngle1P && gauge.gaugeFrame1P &&
      independentEx===exScore && !legacyChartEvidence);
    if(recovered||legacyNeedIndependentType||rightPanel&&(optionAnchor||tight&&aspect<1.60)){
      // Existing 1P silver-rim route can use the same independent DP badge,
      // title and difficulty-type evidence as the orange-strip route.
      const line=optionAnchor?.gauge.optionGaugeBottomLine||[[gx1*canvas.width,gy2*canvas.height],[gx2*canvas.width,gy2*canvas.height]];
      const chartSpan=line[1][0]-line[0][0];
      const stripe=chartStripe;
      const chartGeo=window.IIDXChartGeometry?.locate(canvas,chartSpan,measuredNumbers?.cb?.points,rightPanel)
        || (stripe&&window.IIDXChartGeometry?.locate(canvas,chartSpan,stripe,rightPanel))
        || window.IIDXChartGeometry?.locate(canvas,chartSpan*.98,measuredNumbers?.cb?.points,rightPanel)
        || (()=>{const y=measuredPoorY?measuredPoorY*canvas.height+chartSpan*.13:(line[0][1]+line[1][1])/2+chartSpan*1.19;
          const x=line[1][0]+chartSpan*.06;
          // This is only a search seed: the helper must still match actual DP emblem pixels.
          const searchSeed=[[x-chartSpan*.22,y-8],[x,y-8],[x,y+8],[x-chartSpan*.22,y+8]];
          return window.IIDXChartGeometry?.locate(canvas,chartSpan,searchSeed,rightPanel)
              || window.IIDXChartGeometry?.locate(canvas,chartSpan*.96,searchSeed,rightPanel);
        })();
      if(chartGeo?.crops){
        if(rightPanel&&cropDebug)for(const [k,c] of Object.entries(chartGeo.crops))cropDebug.regions.push({name:"2P "+k,color:"pink",points:c.points});
        let rows=await readChartRows(chartGeo.crops,worker,workerFor,null,true,artistEvidence);
        const quickTitle=rows.title[0]||"", quickArtist=rows.artist[0]||"";
        const quickType=difficultyFromRow(rows.difficulty[0]);
        const normalizedQuick=normalize(quickTitle);
        const goodQuickCandidate=quickType && quickType===matched.match?.difficulty &&
          normalizedQuick.length>=3 && normalizedQuick===normalize(matched.match.title) &&
          normalize(quickArtist).length>=2;
        // Don't scan the catalog twice for an already implausible quick read;
        // preserve the exact same strict check and reuse its proven result.
        const q=goodQuickCandidate?matchSong([{text:quickTitle,titleOnly:true},{text:quickArtist,artistOnly:true}],quickType,null,null,songs,true):null;
        const strongQuick=q?.match && q.confidence>=.72 && q.titleEvidence>=125 &&
          q.match.song_key===matched.match.song_key && q.match.difficulty===matched.match.difficulty;
        if(!strongQuick)rows=await readChartRows(chartGeo.crops,worker,workerFor,rows,false,artistEvidence);
        if(cropDebug)cropDebug.chartFastPath=Boolean(strongQuick);
        const types=new Set(rows.difficulty.map(difficultyFromRow).filter(Boolean));
        const type=types.size===1?[...types][0]:null;
        if(type){
          const t=rows.title.filter(Boolean).map(text=>({text,titleOnly:true,singleConfirmed:rows.single===text&&/^[A-Z]$/.test(text)}));
          if(rows.single&&/^[A-Z]$/.test(rows.single)&&rows.title.filter(x=>/^[A-Z0-9]{2,}$/i.test(normalize(x))).length===0)
            t.push({text:rows.single,titleOnly:true,singleConfirmed:true});
          const arts=rows.artist.filter(Boolean).map(text=>({text,artistOnly:true}));
          const nd=new Set(rows.notes.map(x=>getNotes(x)).filter(Boolean));
          const n=nd.size===1?[...nd][0]:null;
          let a=strongQuick?q:matchSong(t.concat(arts),type,null,n,songs,true);
          if(!a.match || a.confidence<.72 || (a.titleEvidence<70 && a.match.song_key!==matched.match?.song_key)){
            const corroborated=matchSong(t.concat(arts,songLines.map(line=>({...line,titleOnly:false}))),type,null,n,songs,true);
            if(corroborated.match&&corroborated.confidence>=.72)a=corroborated;
          }
          // If separately recognized chart agrees with the older broad read, use that as corroboration—not OCR stars.
          if(a.match && a.confidence>=.72 && (a.titleEvidence>=70 || a.match.song_key===matched.match?.song_key)){
            matched=a;measuredChartType=type;
            if(cropDebug)for(const [k,c] of Object.entries(chartGeo.crops))cropDebug.regions.push({name:k,color:"pink",points:c.points});
          }
        }
        // The separately cropped title can be worse than the intact
        // banner on a resampled photo. Accept the intact title only when
        // the separate badge and printed notes independently agree with
        // its unambiguous, strong catalog match.
        if(!measuredChartType&&type===matched.match?.difficulty&&matched.match?.notes_from_db&&
           matched.confidence>=.94&&matched.titleEvidence>=100&&isBattle&&visualScore&&
           independentEx===exScore&&exScore!=null&&pgreat!=null&&great!=null&&exScore===2*pgreat+great){
          const notes=new Set(rows.notes.map(t=>String(t).trim().match(/^([0-9]{4})\s*NOTES?$/i)?.[1]).filter(Boolean).map(Number));
          if(notes.size===1&&notes.has(matched.match.notes)){
            // A clean, independently read printed value restricts the
            // candidates here only. Do not globally require NOTES.
            const exactNotes=songs.filter(song=>2*(chartFor(song,type)?.notes||0)===matched.match.notes);
            const corroborated=matchSong(songLines,type,null,matched.match.notes,exactNotes,true);
            if(corroborated.match?.song_key===matched.match.song_key&&
               corroborated.confidence>=.72&&corroborated.titleEvidence>=100){
              measuredChartType=type;
              if(cropDebug)for(const [k,c] of Object.entries(chartGeo.crops))
                cropDebug.regions.push({name:k,color:"pink",points:c.points});
            }
          }
        }
        if(!measuredChartType && isBattle && visualScore && independentEx===exScore &&
           exScore!=null && pgreat!=null && great!=null && exScore===2*pgreat+great){
          const short=await inferShortTitle(chartGeo.crops,rows,songs,workerFor,cropDebug);
          if(short){
            matched=short.match;measuredChartType=short.type;
            if(cropDebug)for(const [k,c] of Object.entries(chartGeo.crops))
              cropDebug.regions.push({name:k,color:"pink",points:c.points});
          }
        }
        if(cropDebug){cropDebug.chartRows=rows;if(rightPanel)cropDebug.chartMeasuredType=type;}
      }
      if(recovered && !measuredChartType && matched.match && matched.confidence>=.90){
        const broadTypes=new Set(songLines.map(x=>difficultyFromRow(x.text)).filter(Boolean));
        const broadConfirm=matchSong(songLines.map(x=>({...x,titleOnly:true})),matched.match.difficulty,null,null,songs,true);
        if(broadTypes.size===1 && broadTypes.has(matched.match.difficulty)
          && broadConfirm.match?.song_key===matched.match.song_key && broadConfirm.titleEvidence>=120)
          measuredChartType=matched.match.difficulty;
      }
    }
    // Reconcile notes if song has notes == 0 in DB
    const judgedCount = [pgreat, great, good, bad].reduce((s, v) => s + (v == null ? 0 : v), 0);
    if (matched.match && !matched.match.notes_from_db) {
      const minNotes = Math.max(judgedCount, exScore ? Math.ceil(exScore / 2) : 0);
      let fixedNotes = matched.match.notes;
      if (!fixedNotes || fixedNotes < minNotes) {
        fixedNotes = battleNotes && battleNotes >= minNotes ? battleNotes : minNotes;
      }
      matched.match.notes = fixedNotes;
      matched.match.max_ex = fixedNotes * 2;
    }

    // Reuse the artist reader's source-space bounding boxes. Never combine
    // independently rectified crop-relative coordinates or select the title
    // simply because it was the nearest OCR line to the difficulty banner.
    const expectedArtist=normalize(matched.match?.artist);
    const proof=[...artistEvidence.lines,...broadArtistLines.map(l=>({...l,source:"broad artist row"}))]
      .filter(l=>expectedArtist&&normalize(l.text)&&l.y1>l.y0&&l.x1>l.x0)
      .map(l=>({l,match:similarity(normalize(l.text),expectedArtist)}))
      .filter(v=>v.match>=(expectedArtist.length<=4?1:.70)||
        (v.l.source==="DP artist row"&&expectedArtist.length>=3&&expectedArtist.length<=4&&
          normalize(v.l.text).startsWith(expectedArtist)&&normalize(v.l.text).length<=expectedArtist.length+2))
      .sort((a,b)=>Number(b.l.source==="DP artist row")-Number(a.l.source==="DP artist row")||
        Number(b.l.source==="rectified artist row")-Number(a.l.source==="rectified artist row")||
        b.match-a.match||(b.l.confidence||0)-(a.l.confidence||0))[0]?.l;
    const overlayAnchor=global.IIDXResultGeometry.chartOverlayAnchor(proof);
    if(cropDebug&&overlayAnchor)cropDebug.overlayArtist=overlayAnchor;
    return {matched,difficulty,level,bottomText,measuredChartType,legacyChartEvidence,overlayAnchor};
  }
  global.IIDXResultChart={loadSongs,resetSongs,read};
})(window);

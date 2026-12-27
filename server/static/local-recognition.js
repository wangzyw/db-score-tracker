(function () {
  const assetBase = "/ocr";
  const {cleanText}=window.IIDXBattleOption;
  const workerPromises = new Map();
  let progressCallback;
  const refreshLanguages = new Set();

  // createWorker may reject with a bare string (Worker.onerror) or report
  // an error before its initialization promise settles.
  function modelError(error) {
    if (error instanceof Error) return error;
    const message=typeof error==="string"?error:
      (typeof error?.message==="string"?error.message:String(error ?? "未知错误"));
    return new Error(message);
  }

  function disposeModel(entry,reason) {
    if(entry.disposed)return;
    entry.disposed=true;
    if(workerPromises.get(entry.language)===entry)workerPromises.delete(entry.language);
    entry.fault.abort(reason);
    if(entry.worker)Promise.resolve(entry.worker.terminate()).catch(()=>{});
    else if(entry.rawWorker)entry.rawWorker.terminate();
    else entry.pending?.then(w=>w.terminate()).catch(()=>{});
  }

  function resetPhotoModels() {
    for(const entry of workerPromises.values())disposeModel(entry,new Error("用户重新加载模型"));
    window.IIDXResultChart.resetSongs();
    refreshLanguages.add("eng");
    refreshLanguages.add("jpn");
  }

  function getWorker(language) {
    if (!workerPromises.has(language)) {
      const entry = {language, ready:false, delayed:false, listeners:new Set(), label:"启动文字识别引擎"};
      const report = label => {
        entry.label=label;
        for(const callback of entry.listeners)callback(label);
      };
      entry.fault=new AbortController();
      // The vendored engine can call errorHandler without rejecting its pending
      // initialize/recognize job. Route that error to all existing consumers.
      const pending=Tesseract.createWorker(language, 1, {
        // The bundled Tesseract adapter exposes the native Worker from the
        // moment it is spawned, so a failed or timed-out startup can be stopped.
        onWorkerCreated: worker=>{
          entry.rawWorker=worker;
          if(entry.disposed)worker.terminate();
        },
        ...(refreshLanguages.has(language)?{cacheMethod:"refresh"}:{}),
        workerPath: "/vendor/tesseract/worker.min.js",
        corePath: "/vendor/tesseract/core",
        langPath: `${assetBase}/lang`,
        gzip: true,
        errorHandler: error=>entry.fault.abort(modelError(error)),
        logger: message => {
          const labels={"loading tesseract core":"读取识别引擎","initializing tesseract":"初始化识别引擎",
            "loading language traineddata":"读取语言模型（缓存或下载）","initializing api":"初始化语言模型"};
          if(!entry.ready&&labels[message.status])report(labels[message.status]);
          if(progressCallback&&message.status==="recognizing text")progressCallback(Math.round(message.progress*100));
        }
      });
      entry.pending=Promise.resolve(pending);
      entry.promise=withRecognitionSignal(entry.pending,entry.fault.signal).then(w=>{
        entry.ready=true;entry.worker=w;refreshLanguages.delete(language);return w;
      },error=>{
        const fault=modelError(error);
        disposeModel(entry,fault);
        throw fault;
      });
      workerPromises.set(language,entry);
    }
    return workerPromises.get(language);
  }

  function withRecognitionSignal(work, signal) {
    if (!signal) return Promise.resolve(work);
    if (signal.aborted) return Promise.reject(signal.reason || new DOMException("OCR aborted", "AbortError"));
    return new Promise((resolve, reject) => {
      const aborted = () => reject(signal.reason || new DOMException("OCR aborted", "AbortError"));
      signal.addEventListener("abort", aborted, {once:true});
      Promise.resolve(work).then(resolve,reject).finally(()=>signal.removeEventListener("abort",aborted));
    });
  }

  async function scopedWorker(language, context) {
    const {signal,onProgress}=context;
    if(signal?.aborted)throw signal.reason;
    const entry=getWorker(language);
    const locale=language==="jpn"?"日文":"英文";
    if(!entry.ready&&entry.delayed)throw new Error(`${locale}模型仍在加载，未重新启动；本张未提交`);
    const notify=label=>onProgress?.(null,`${label} · ${locale}`,"model");
    if(!entry.ready){
      context.initializing=entry;
      entry.listeners.add(notify);
      notify(entry.label);
    }
    let w;
    try{
      w=await withRecognitionSignal(entry.promise,signal);
    }finally{
      if(entry.listeners.delete(notify)&&w&&!signal?.aborted)onProgress?.(null,context.label,"scan");
      if(context.initializing===entry)context.initializing=null;
    }
    const call=async(name,args)=>{
      if(signal?.aborted)throw signal.reason;
      context.active=entry;
      try{return await withRecognitionSignal(withRecognitionSignal(w[name](...args),entry.fault.signal),signal);}
      catch(error){
        // A broken worker can hold mutable recognition settings or a stuck
        // job. Discard it, but preserve the unrelated language and song cache.
        if(workerPromises.get(language)===entry){
          workerPromises.delete(language);
          entry.fault.abort(error);
          Promise.resolve(w.terminate()).catch(()=>{});
        }
        throw error;
      }finally{if(context.active===entry)context.active=null;}
    };
    return {recognize:(...args)=>call("recognize",args),setParameters:(...args)=>call("setParameters",args)};
  }

  async function imageToCanvas(source, signal) {
    const check=()=>{if(signal?.aborted)throw signal.reason;};
    const draw=(image,width,height)=>{
      check();
      if (!(width>0 && height>0)) throw new Error("图片尺寸无效");
      const scale=Math.min(1,1600/Math.max(width,height));
      if (scale===1 && image instanceof HTMLCanvasElement) return image;
      const canvas=document.createElement("canvas");
      canvas.width=Math.max(1,Math.round(width*scale));
      canvas.height=Math.max(1,Math.round(height*scale));
      const ctx=canvas.getContext("2d",{willReadFrequently:true});
      if(!ctx)throw new Error("浏览器无法读取图片画布");
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      return canvas;
    };
    if(source instanceof HTMLCanvasElement) return draw(source,source.width,source.height);
    const loadImage=url=>new Promise((resolve,reject)=>{
      const image=new Image();
      image.onload=()=>resolve(image);
      image.onerror=()=>reject(new Error("无法解码所选图片"));
      image.src=url;
    });
    const drawLoaded=async url=>{
      const image=await withRecognitionSignal(loadImage(url),signal);
      return draw(image,image.naturalWidth,image.naturalHeight);
    };
    let blobError;
    if(source instanceof Blob){
      let url;
      try {
        check();
        url=URL.createObjectURL(source);
        // Draw after the load promise settles (not in the event callback).
        // Safari/WebKit drawImage can throw InvalidStateError asynchronously.
        return await drawLoaded(url);
      } catch(e){blobError=e;}
      finally{if(url)URL.revokeObjectURL(url);}
      check();
      if(typeof createImageBitmap==="function"){
        let bitmap;
        try{
          const pending=createImageBitmap(source,{imageOrientation:"from-image"});
          if(signal)pending.then(v=>{if(signal.aborted)v.close?.();},()=>{});
          bitmap=await withRecognitionSignal(pending,signal);
          return draw(bitmap,bitmap.width,bitmap.height);
        } catch(e){blobError=e;}
        finally{bitmap?.close?.();}
      }
      check();
      // A stable, bounded data URL can outlive a browser-managed Blob URL.
      // Use it only when the normal decode failed and avoid doubling very large inputs.
      if(typeof FileReader!=="undefined" && source.size<=16*1024*1024){
        try{
          const pending=new Promise((resolve,reject)=>{
            const reader=new FileReader();
            reader.onload=()=>resolve(reader.result);
            reader.onerror=()=>reject(reader.error||blobError);
            reader.onabort=()=>reject(signal?.reason||blobError);
            signal?.addEventListener("abort",()=>reader.abort(),{once:true});
            reader.readAsDataURL(source);
          });
          return await drawLoaded(await withRecognitionSignal(pending,signal));
        } catch(e){blobError=e;}
      }
      check();
      const result=new Error("浏览器无法解码这张照片；请在相簿打开完整原图后，只重新选择此图。");
      result.cause=blobError;
      throw result;
    }
    return drawLoaded(source);
  }

  function getBlockLines(data) {
    const lines = [];
    for (const block of data.blocks || []) {
      for (const paragraph of block.paragraphs || []) {
        for (const line of paragraph.lines || []) {
          lines.push(line);
        }
      }
    }
    return lines;
  }

  async function recognizeRegion(worker, canvas, region, scale = 2) {
    const x1 = Math.max(0, Math.floor(region.x1 * canvas.width));
    const y1 = Math.max(0, Math.floor(region.y1 * canvas.height));
    const x2 = Math.min(canvas.width, Math.ceil(region.x2 * canvas.width));
    const y2 = Math.min(canvas.height, Math.ceil(region.y2 * canvas.height));
    if (x2 <= x1 || y2 <= y1) return { text: "", lines: [] };

    const cw = Math.max(1, Math.round((x2 - x1) * scale));
    const ch = Math.max(1, Math.round((y2 - y1) * scale));
    const tmp = document.createElement("canvas");
    tmp.width = cw;
    tmp.height = ch;
    const tctx = tmp.getContext("2d", { willReadFrequently: true });
    tctx.imageSmoothingEnabled = true;
    tctx.imageSmoothingQuality = "medium";
    tctx.drawImage(canvas, x1, y1, x2 - x1, y2 - y1, 0, 0, cw, ch);

    const id = tctx.getImageData(0, 0, cw, ch);
    const invId = tctx.createImageData(cw, ch);
    for (let i = 0; i < id.data.length; i += 4) {
      const mx = Math.max(id.data[i], id.data[i + 1], id.data[i + 2]);
      const inv = 255 - mx;
      invId.data[i] = invId.data[i + 1] = invId.data[i + 2] = inv;
      invId.data[i + 3] = 255;
    }
    const invCanvas = document.createElement("canvas");
    invCanvas.width = cw;
    invCanvas.height = ch;
    invCanvas.getContext("2d").putImageData(invId, 0, 0);

    const out = document.createElement("canvas");
    out.width = cw + 24;
    out.height = ch * 2 + 36;
    const octx = out.getContext("2d");
    octx.fillStyle = "#fff";
    octx.fillRect(0, 0, out.width, out.height);
    octx.drawImage(tmp, 12, 12);
    octx.drawImage(invCanvas, 12, ch + 24);

    let result;
    try { result = await worker.recognize(out, {}, { blocks: true }); }
    finally {for(const c of [tmp,invCanvas,out]){c.width=0;c.height=0;}}
    const width = x2 - x1;
    const height = y2 - y1;
    return {
      text: result.data.text || "",
      lines: getBlockLines(result.data).map((line) => {
        const yOff = line.bbox.y0 >= ch + 18 ? (ch + 24) : 12;
        const nx0 = (x1 + (line.bbox.x0 - 12) / scale) / canvas.width;
        const nx1 = (x1 + (line.bbox.x1 - 12) / scale) / canvas.width;
        const ny0 = (y1 + (line.bbox.y0 - yOff) / scale) / canvas.height;
        const ny1 = (y1 + (line.bbox.y1 - yOff) / scale) / canvas.height;
        return {
          text: cleanText(line.text),
          x: (nx0 + nx1) / 2,
          y: (ny0 + ny1) / 2,
          x0: nx0,
          y0: ny0,
          x1: nx1,
          y1: ny1,
          confidence: line.confidence
        };
      }).filter((line) => line.text && width > 0 && height > 0)
    };
  }

  async function recognizeCore(source, onProgress, onCrops, recoveryEnabled=true, signal, ownedCanvases, context) {
    const workerFor=language=>scopedWorker(language,context);
    const checkpoint=async label=>{
      context.label=label;
      onProgress?.(null,label,"scan");
      if (!signal) return;
      if (signal.aborted) throw signal.reason;
      await new Promise(resolve=>setTimeout(resolve,0));
      if (signal.aborted) throw signal.reason;
    };
    progressCallback = onProgress;
    await checkpoint("解码照片");
    const canvas = await withRecognitionSignal(imageToCanvas(source,signal),signal);
    if(canvas!==source)ownedCanvases?.add(canvas);
    const cropDebug = typeof onCrops === "function" ? {
      width: canvas.width, height: canvas.height, regions: []
    } : null;
    const debugRect = (name, r, color, boxes) => {
      if (!cropDebug || !r) return;
      const x = Math.max(0, Math.floor(r.x1 * canvas.width)), y = Math.max(0, Math.floor(r.y1 * canvas.height));
      const right = Math.min(canvas.width, Math.ceil(r.x2 * canvas.width));
      const bottom = Math.min(canvas.height, Math.ceil(r.y2 * canvas.height));
      if (right <= x || bottom <= y) return;
      cropDebug.regions.push({name, color, x, y, w:right-x, h:bottom-y});
      for (let i=0; i<(boxes||[]).length; i++) {
        const b=boxes[i];
        cropDebug.regions.push({name:name+" digit "+(i+1), color, inner:true, x:x+b.x, y:y+b.y, w:b.cw, h:b.ch});
      }
    };
    const publishCrops = () => {
      if (cropDebug) { try { onCrops(cropDebug); } catch (_) {} }
    };
    const {gauge,optionAnchor,recovered}=await window.IIDXResultLayout.locate(canvas,{
      analyzeGauge:window.analyzeGaugeAndMaskCanvas,workerFor,checkpoint,cropDebug,recoveryEnabled
    });
    if (!gauge || !gauge.has_gauge) {
      publishCrops();
      return { success: false, is_iidx_result: false, is_battle: false, debug_messages: ["未检测到成绩画面 Gauge"] };
    }

    if(cropDebug&&gauge.gaugeFrame1P){
      const [a,b]=gauge.gaugeFrame1P.rightLine;
      cropDebug.regions.push({name:"1P 血条银框右边",color:"cyan",points:[a,b]});
    }
    if(gauge.player_side==="1P"&&gauge.gaugeFrameUncertain){
      publishCrops();
      return {success:false,is_iidx_result:true,debug_messages:["1P 血条银框位置不明，未自动存分。"],client_gauge:gauge};
    }

    if (onProgress) onProgress(5);
    await checkpoint("准备文字识别与曲库");
    const [worker, songs] = await Promise.all([workerFor("eng"), withRecognitionSignal(window.IIDXResultChart.loadSongs(),signal)]);
    const gaugeBox = gauge.gauge_box;
    const gx1 = gaugeBox.x1;
    const gx2 = gaugeBox.x2;
    const gy2 = gaugeBox.y2;
    const bw = Math.max(0.14, gx2 - gx1);
    const aspect = (canvas.width && canvas.height) ? (canvas.width / canvas.height) : (4 / 3);
    // Normalize vUnit by aspect ratio so both 4:3 phone photos (1.333 * 0.725 = 0.966)
    // and 16:9 direct-capture screenshots (1.778 * 0.725 = 1.289) align to the exact vertical spacing!
    const vUnit = Math.min(bw * aspect * 0.725, (0.985 - gy2) / 1.92);
    const clamp = (value) => Math.max(0, Math.min(1, value));

    const stepPx = .075 * vUnit * canvas.height;
    const {tight,exScore,pgreat,great,good,bad,poor,rightPanel,offAngle1P,measuredPoorY,visualScore,independentEx,needsRightRows,measuredNumbers,rightMeasuredRows,missCount}=await window.IIDXResultScore.read({canvas,gauge,optionAnchor,recovered,aspect,gx1,gx2,gy2,bw,vUnit,stepPx,clamp,checkpoint,cropDebug,debugRect});

    const {fast,slow,comboBreak,poorBottomY,smallRightPhoto,smallRightVerified,chartStripe}=await window.IIDXResultTiming.read({canvas,gauge,optionAnchor,recovered,aspect,gx1,gx2,gy2,bw,vUnit,stepPx,clamp,checkpoint,cropDebug,debugRect,workerFor,tight,rightPanel,offAngle1P,measuredPoorY,measuredNumbers,missCount});

    // 2. Fast Option Bar & Clear Lamp Recognition (~50ms)
    const optRect = optionAnchor?.optRect || {
      x1: clamp(gx1 + 0.21 * bw), y1: clamp(gy2 - 0.05 * vUnit),
      x2: clamp(gx1 + 0.93 * bw), y2: clamp(gy2 + 0.14 * vUnit)
    };
    if(!optionAnchor)debugRect("USE OPTION", optRect, "green");
    const lampCrop=window.IIDXResultLamp.prepare({canvas,gauge,recovered,cropDebug,debugRect,gx1,gy2,bw,vUnit,clamp});
    await checkpoint("读取按键选项和结算灯");
    const {optionText,isBattle,battleType,mirrorType,mirrorDesc,hasAscr}=await window.IIDXBattleOption.read({
      canvas,worker,optRect,optionAnchor,recognizeRegion
    });

    const lamp=await window.IIDXResultLamp.read({canvas,gauge,optionAnchor,recovered,hasAscr,worker,recognizeRegion,checkpoint,cropDebug,...lampCrop});
    
    // 3. Tight Song Banner OCR (~200ms)
    const {matched,difficulty,level,bottomText,measuredChartType,legacyChartEvidence,overlayAnchor}=await window.IIDXResultChart.read({canvas,gauge,optionAnchor,recovered,aspect,gx1,gx2,gy2,bw,vUnit,clamp,checkpoint,cropDebug,debugRect,worker,workerFor,recognizeRegion,songs,tight,rightPanel,offAngle1P,measuredPoorY,measuredNumbers,chartStripe,visualScore,independentEx,exScore,pgreat,great,good,bad,isBattle});

    const maxEx = matched.match && matched.match.max_ex > 0 ? matched.match.max_ex : null;
    const checksumPassed = Boolean(
      visualScore && exScore != null && pgreat != null && great != null &&
      exScore === pgreat * 2 + great &&
      (!rightPanel||independentEx===exScore) &&
      matched.match != null &&
      (!maxEx || exScore <= maxEx)
    );
    // Skewed 1P photos require primary SCORE and chart metadata to
    // agree independently; a checksum match on alternate digits alone is not
    // enough if crops cannot be confirmed.
    const photoEvidenceOk=recovered?Boolean(measuredChartType&&matched.match?.difficulty===measuredChartType&&independentEx===exScore):!offAngle1P||Boolean(gauge.gaugeFrame1P&&independentEx===exScore&&
      matched.match&&(legacyChartEvidence||measuredChartType===matched.match.difficulty));
    const scoreRate = exScore != null && maxEx ? Number((exScore / maxEx * 100).toFixed(2)) : null;
    const djLevel = scoreRate == null ? null
      : (scoreRate >= 88.89 ? "AAA" : scoreRate >= 77.78 ? "AA" : scoreRate >= 66.67 ? "A"
        : scoreRate >= 55.56 ? "B" : scoreRate >= 44.44 ? "C" : scoreRate >= 33.33 ? "D"
          : scoreRate >= 22.22 ? "E" : "F");

    publishCrops();
    const rec = {
      success: Boolean(isBattle && matched.match && exScore != null && exScore >= 300 && checksumPassed && photoEvidenceOk &&
        (!recovered || (fast==null)===(slow==null)) &&
        (!needsRightRows||(rightMeasuredRows&&fast!=null&&slow!=null&&comboBreak!=null))&&(!rightPanel||comboBreak==null||missCount==null||comboBreak<=missCount)&&(!smallRightPhoto||smallRightVerified)&&lamp.safeToSubmit),
      is_iidx_result: true,
      is_battle: isBattle,
      battle_type: battleType,
      mirror_type: mirrorType,
      mirror_desc: mirrorDesc,
      has_ascr: hasAscr,
      song_key: matched.match && matched.match.song_key,
      title: matched.match && matched.match.title,
      artist: matched.match && matched.match.artist,
      style: "DP",
      difficulty: matched.match ? matched.match.difficulty : (difficulty || "ANOTHER"),
      level: matched.match ? matched.match.level : level,
      notes: matched.match && matched.match.notes,
      displayed_lamp: lamp.displayed,
      true_lamp: lamp.trueLamp,
      lamp_reason: "由设备本地识别；图片未上传",
      dj_level: djLevel,
      ex_score: exScore,
      max_ex: maxEx,
      score_rate: scoreRate,
      miss_count: missCount,
      pgreat,
      great,
      good,
      bad,
      poor,
      fast,
      slow,
      combo_break: comboBreak,
      options: ["BATTLE", mirrorType, ...(hasAscr ? ["A-SCR"] : [])],
      checksum_passed: checksumPassed,
      confidence: matched.confidence,
      uploaded_file: "local://device",
      auto_saved: false,
      client_gauge: gauge,
      overlay_anchor: overlayAnchor,
      debug_messages: [
        ...(!photoEvidenceOk?["1P 斜拍：银框、独立 EX 或谱面信息不一致，未自动存分。"]:[]),
        ...(recovered&&(fast==null)!==(slow==null)?["FAST/SLOW 两行只读到一行，未自动存分。"]:[]),
        `Option OCR：${optionText} → ${isBattle ? battleType : "未检测到 BATTLE"}`,
        lamp.debugMessage,
        `曲目匹配：${matched.match ? matched.match.title : "未匹配"} [${matched.match ? matched.match.difficulty : (difficulty || "-")} ☆${matched.match ? matched.match.level : (level || "-")}] (${matched.confidence.toFixed(2)})`,
        `点阵数字求解：EX ${exScore ?? "-"} = PG(${pgreat ?? "-"})×2 + GR(${great ?? "-"}) [${checksumPassed ? "校验通过" : "未通过"}]`,
        `底部 OCR：${cleanText(bottomText)}`
      ]
    };
    if(recovered&&!rec.success){const old=await recognizeCore(canvas,onProgress,onCrops,false,signal,ownedCanvases,context);if(old.success)return old;else publishCrops();}
    return rec;
  }

  // Batch calls this before the first file. Japanese remains lazy so the
  // initial request never downloads or initializes two languages at once.
  window.prepareIIDXPhotoRecognition = async (signal, notify, reload=false) => {
    if(reload)resetPhotoModels();
    if(reload&&typeof window.Tesseract?.createWorker!=="function"){
      notify?.("重新下载识别引擎脚本","model");
      const script=document.createElement("script");
      const original=document.querySelector('script[src*="/vendor/tesseract/tesseract.min.js"]');
      const url=new URL(original?.src||"/vendor/tesseract/tesseract.min.js",location.href);
      url.searchParams.set("retry",Date.now().toString());
      script.src=url.href;
      try{
        await withRecognitionSignal(new Promise((resolve,reject)=>{
          script.onload=()=>typeof window.Tesseract?.createWorker==="function"?resolve():reject(new Error("识别引擎脚本未初始化"));
          script.onerror=()=>reject(new Error("识别引擎脚本下载失败"));
          document.head.appendChild(script);
        }),signal);
      }finally{script.remove();}
    }
    const context={signal,onProgress:(_,label,kind)=>notify?.(label,kind),
      label:"加载成绩识别引擎",initializing:null,active:null};
    const cancelled=()=>{
      if(context.initializing&&signal.reason?.code==="PHOTO_OCR_MODEL_TIMEOUT")context.initializing.delayed=true;
    };
    signal?.addEventListener("abort",cancelled,{once:true});
    try {
      // An explicit new batch may rejoin a still-running English startup,
      // but does not spawn a duplicate download or worker.
      const loading=workerPromises.get("eng");
      if(loading)loading.delayed=false;
      await scopedWorker("eng",context);
      notify?.("读取曲库");
      await withRecognitionSignal(window.IIDXResultChart.loadSongs(),signal);
    } finally {
      signal?.removeEventListener("abort",cancelled);
    }
  };

  window.recognizeIIDXLocally = async (source,onProgress,onCrops,recoveryEnabled=true,signal) => {
    if (signal?.aborted) throw signal.reason;
    const context={signal,onProgress,label:"识别结算画面",initializing:null,active:null};
    const cancelled=()=>{
      // Reuse the in-flight model (including after a user presses Skip).
      // A startup timeout prevents subsequent photos waiting another full cycle.
      if(context.initializing&&signal.reason?.code==="PHOTO_OCR_MODEL_TIMEOUT")context.initializing.delayed=true;
    };
    signal?.addEventListener("abort",cancelled,{once:true});
    const ownedCanvases=new Set();
    try {
      return await recognizeCore(source,onProgress,onCrops,recoveryEnabled,signal,ownedCanvases,context);
    } finally {
      for(const canvas of ownedCanvases){canvas.width=0;canvas.height=0;}
      signal?.removeEventListener("abort",cancelled);
      if(progressCallback===onProgress)progressCallback=null;
    }
  };
})();

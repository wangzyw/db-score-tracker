"use strict";
const guide=document.getElementById("dbm-guide");
function node(tag,cl,txt){
  const el=document.createElement(tag);
  if(cl)el.className=cl;
  if(txt!==undefined)el.textContent=txt;
  return el;
}
// Same release-version formatting as renderDbmChartCard in app.js.
function formatSongVersion(version, versionName) {
  const v = Number(version);
  const name = versionName || "";
  if (v === 1) return "1st Style / Substream";
  if (v >= 2 && v <= 10) return name || `${v}th Style`;
  if (v === 33) return "33 Sparkle Shower";
  if (v === 34) return "34 ZINRAI";
  if (v >= 11) return `${v} ${name}`;
  if (v === 0) return "CS";
  return name || "-";
}
// The existing site's public-profile selection is used, including explicit guest spectating.
const lampStyles={
  "FC":["fc","FC"],"EXH":["exh","EXH"],"H-CLEAR":["hard","HARD"],
  "CLEAR":["clear","CLEAR"],"E-CLEAR":["easy","E-CLR"],
  "A-CLEAR":["assist","A-CLR"],"FAILED":["failed","FAIL"]
};
async function loadGuideLamps(){
  const status=document.getElementById("dbm-lamp-status");
  try{
    const selected=Number(localStorage.getItem("iidx_user_id"));
    const spectating=localStorage.getItem("iidx_guest_spectating")==="1";
    const authRes=await fetch("/api/auth/me",{cache:"no-cache"});
    if(!authRes.ok)throw Error("auth");
    const session=await authRes.json();
    const hasSelection=Number.isSafeInteger(selected)&&selected>0;
    const user=session.authenticated?(hasSelection?selected:session.user?.id):(spectating&&hasSelection?selected:0);
    if(!Number.isSafeInteger(user)||user<1){
      status.textContent="切换到玩家主页或登录后可查看无免盘成绩灯。";
      return new Map();
    }
    const res=await fetch("/api/yurizara-dbm/lamps?user_id="+encodeURIComponent(user),{cache:"no-store"});
    if(!res.ok)throw Error("lamp");
    const {lamps}=await res.json();
    status.textContent=lamps.length?"显示已确认无 A-SCR 的 DBM 灯，不限制 MIRROR 侧。":"此玩家暂无可核实的无 A-SCR 记录。";
    return new Map(lamps.map(x=>[x.music_id+":"+x.chart,x.lamp]));
  }catch(_){
    status.textContent="暂时无法读取无免盘灯。";
    return new Map();
  }
}
function card(row,lamps){
  const el=node("article","dbr-chart-card"),top=node("div","card-top-row"),stage=node("div","card-badges-left");
  if(row.chart)stage.append(node("span","card-diff-badge card-diff-"+row.chart,row.chart));
  stage.append(node("span","card-lvl-badge","☆"+row.level));
  top.append(stage);
  const lamp=lampStyles[lamps.get(row.music_id+":"+row.chart)];
  if(lamp){
    const [cl,short]=lamp;
    el.classList.add("lamp-"+cl);
    const badge=node("span","card-lamp-badge "+cl,short);
    badge.title="已确认无 A-SCR 的 DBM 灯";
    top.append(badge);
  }
  const title=node("div","card-title-text",row.title);
  const bottom=node("div","card-bottom-row");
  if(Number.isInteger(row.version))
    bottom.append(node("span","",formatSongVersion(row.version,row.version_name)));
  else bottom.append(node("span","",""));
  if(row.mirror_sides.length===1){
    const right=node("div","card-bottom-right");
    right.append(node("span","card-main-tier-label",row.mirror_sides[0]+" MIRROR"));
    bottom.append(right);
  }
  el.append(top,title,bottom);
  return el;
}
const guideData=fetch("/yurizara-dbm.json",{cache:"no-cache"}).then(r=>{
  if(!r.ok)throw Error(r.status);return r.json();
});
Promise.all([guideData,loadGuideLamps()]).then(([{charts},lamps])=>{
  if(!Array.isArray(charts))throw Error("bad charts");
  const groups=[11,10,9,8,7].map(lvl=>{
    const data=charts.filter(c=>c.level===lvl),n=node("section","dbr-tier-section");
    n.id="dbm"+lvl;n.setAttribute("aria-labelledby",n.id+"-title");
    const header=node("div","dbr-tier-header"),h=node("h2","","☆"+lvl+" DBM");
    h.id=n.id+"-title";
    header.append(h,node("small","subtle",data.length+" 谱"));
    const grid=node("div","dbr-charts-grid");grid.append(...data.map(row=>card(row,lamps)));
    n.append(header,grid);return n;
  });
  guide.replaceChildren(...groups);
}).catch(()=>{
  guide.replaceChildren(node("p","","谱面数据暂时无法加载，请刷新重试。"));
});

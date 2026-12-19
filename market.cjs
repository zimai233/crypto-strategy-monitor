const fs=require("node:fs"),vm=require("node:vm");
const read=f=>fs.readFileSync(__dirname+"/"+f+".js","utf8");
const ui=read("app");
const rules=ui.slice(ui.indexOf("function entryDeadline"),ui.indexOf("function entryNote"));
if(!rules.includes("function refreshEntry")) throw Error("入场引擎加载失败");
const engine=vm.runInNewContext(read("engine")+"\n"+read("risk")+"\n"+rules+
  "\n({intervals,scanFrames,parseK,indicators,scan,contextFor,backtest,refreshEntry,inWindow,entryDeadline})");
const root="https://fapi.binance.com";
async function publicGet(path){
  const r=await fetch(root+path,{redirect:"error",signal:AbortSignal.timeout(8000)});
  if(!r.ok) throw Error("币安行情 HTTP "+r.status);
  return r.json();
}
function current(m,now=Date.now()){
  return !!m && now-m.at<20000 && now>=m.at-2000 && Object.entries(engine.intervals)
    .every(([tf,ms])=>m.data[tf].bars.at(-1).t===Math.floor(now/ms)*ms);
}
function eligible(q,price){
  return q && q.signal && !q.experimental && !q.expired && engine.inWindow(q,price)
    && q.dir*(price-q.sl)>0 && q.dir*(q.tp-price)>Math.abs(price-q.sl);
}
function quality(s){
  // Conservative estimate for ranking small samples, not a probability forecast.
  if(!s || s.n<5 || s.net<=0) return -Infinity;
  const p=s.w/s.n,z=1.64,n=s.n;
  const lower=(p+z*z/(2*n)-z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n)))/(1+z*z/n);
  return lower*100 + Math.min(8,s.net/n*5)-s.dd*2;
}
const windows=[1,3,7];
function summarize(s){
  const n=s?.n||0;
  return {n,w:s?.w||0,win:n?+(100*s.w/n).toFixed(1):null,net:+(s?.net||0).toFixed(3),dd:+(s?.dd||0).toFixed(3)};
}
function regime(data,context){
  // Closed candles only. Efficiency compares net movement with distance travelled.
  const closes=data["1h"].bars.slice(-26,-1).map(b=>b.c);
  const classify=a=>{
    let travel=0;
    for(let i=1;i<a.length;i++)travel+=Math.abs(a[i]-a[i-1]);
    const move=a.at(-1)-a[0],eff=travel?Math.abs(move)/travel:0;
    const key=eff>=.55&&Math.abs(move)>=1.5*context.atr?(move>0?"up":"down"):eff<=.3?"range":"mixed";
    return {key,eff:+eff.toFixed(2)};
  };
  const recent=classify(closes.slice(-13)),prior=classify(closes.slice(0,13));
  return {...recent,previous:prior.key,changed:prior.key!==recent.key};
}
function family(q){
  const id=q.baseId||q.id;
  if(["fake_2b","boll_rev","night_owl","lab_range","lab_wick"].includes(id))return "reversal";
  if(["volume","breakout","inside","turtle_donchian","swing_channel","lab_drive","lab_squeeze","lab_retest"].includes(id))return "breakout";
  return "trend";
}
function fit(q,r){
  if(!r||r.key==="mixed")return "neutral";
  if(r.key==="range")return family(q)==="reversal"?"match":"neutral";
  return (r.key==="up"?1:-1)===q.dir?"match":"against";
}
function enrich(q,history,r){
  const periods={},exits={};
  for(const days of windows){
    const s=history[days][q.id];
    periods[days]=summarize(s);
    for(const [mode,v] of Object.entries(s?.variants||{})){
      (exits[mode]??={})[days]=summarize(v);
    }
  }
  return {...q,periods,exits,family:family(q),fit:fit(q,r)};
}
function adaptiveScore(q){
  const s=q.periods?.[3];
  const recent=s?.n?Math.max(-1,Math.min(1,s.net/s.n))*Math.min(1,s.n/4):0;
  return q.score+(q.fit==="match"?12:q.fit==="against"?-18:0)+8*recent;
}
function ranked(rows,stats){
  return rows.filter(q=>!q.experimental).map(q=>{
    const s=stats[q.id];
    return {...q,n:s?.n||0,w:s?.w||0,net:s?.net||0,dd:s?.dd||0,score:quality(s)};
  }).sort((a,b)=>b.score-a.score||b.net-a.net);
}
const caches=new Map();
const loading=new Map();
async function snapshot(symbol,force=false){
  const task=loading.get(symbol);
  if(task && !force)return task;
  if(task)await task.catch(()=>{});
  const active=readMarket(symbol,force);
  loading.set(symbol,active);
  try{return await active}finally{if(loading.get(symbol)===active)loading.delete(symbol)}
}
async function readMarket(symbol,force=false){
  const at=Date.now(),prev=caches.get(symbol);
  if(!force && current(prev) && at-prev.at<6500) return prev;
  const data={};
  await Promise.all(Object.entries(engine.intervals).map(async ([tf,ms])=>{
    const count={"15m":900,"1h":450,"4h":300}[tf],old=prev?.data[tf].bars;
    const recent=old && at-old.at(-1).t<ms*4;
    const next=engine.parseK(await publicGet("/fapi/v1/klines?symbol="+symbol+"&interval="+tf+"&limit="+(recent?6:count)));
    if(!next.length||next.at(-1).t!==Math.floor(Date.now()/ms)*ms)throw Error("行情更新不完整");
    const bars=recent?old.filter(b=>b.t<next[0].t).concat(next).slice(-count):next;
    if(bars.length!==count||bars.some((b,i)=>!(b.l>0&&b.h>=Math.max(b.o,b.c)&&b.l<=Math.min(b.o,b.c))||i&&b.t-bars[i-1].t!==ms))throw Error("K 线不完整");
    data[tf]=engine.indicators(bars);
  }));
  const price=data["15m"].bars.at(-1).c;
  const m={symbol,at,price,data,context:engine.contextFor(data)};
  if(!current(m))throw Error("行情跨周期或过期");
  const rows=engine.scanFrames.flatMap(tf=>engine.scan(data,tf,data[tf].bars.length-2));
  // Compare only the same fixed SL/TP exit policy the executor uses.
  const modes=Object.fromEntries(rows.map(q=>[q.id,"fixed"]));
  const same=prev?.data["15m"].bars.at(-1).t===data["15m"].bars.at(-1).t;
  const history=same?prev.history:Object.fromEntries(windows.map(days=>[days,engine.backtest(data,days,{modes})]));
  const stats=history[7];
  m.history=history;
  m.regime=regime(data,m.context);
  for(const q of rows){
    q.mode="fixed";
    engine.refreshEntry(q,m);
    const prior=prev?.rows.find(p=>p.id===q.id&&p.end===q.end);
    if(prior?.expired) q.expired=true;
  }
  const enriched=rows.map(q=>enrich(q,history,m.regime));
  m.rows=ranked(enriched,stats);m.stats=stats;
  m.board=m.rows.concat(enriched.filter(q=>q.experimental));
  caches.set(symbol,m);
  return m;
}
function candidates(m,config){
  const pool=m.rows.filter(q=>Number.isFinite(q.score));
  const rows=config.mode==="fixed"?m.rows.filter(q=>q.id===config.strategy):
    config.mode==="best"?pool.slice(0,1):pool;
  const active=rows.filter(q=>eligible(q,m.price));
  if(config.mode==="pick")active.sort((a,b)=>adaptiveScore(b)-adaptiveScore(a));
  return active;
}
module.exports={root,publicGet,snapshot,eligible,current,candidates,quality,ranked,engine,regime,enrich,adaptiveScore};

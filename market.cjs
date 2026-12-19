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
  const stats=prev?.data["15m"].bars.at(-1).t===data["15m"].bars.at(-1).t?prev.stats:engine.backtest(data,7,{modes});
  for(const q of rows){
    q.mode="fixed";
    engine.refreshEntry(q,m);
    const prior=prev?.rows.find(p=>p.id===q.id&&p.end===q.end);
    if(prior?.expired) q.expired=true;
  }
  m.rows=ranked(rows,stats);m.stats=stats;
  caches.set(symbol,m);
  return m;
}
function candidates(m,config){
  const pool=m.rows.filter(q=>Number.isFinite(q.score));
  const rows=config.mode==="fixed"?m.rows.filter(q=>q.id===config.strategy):
    config.mode==="best"?pool.slice(0,1):pool;
  return rows.filter(q=>eligible(q,m.price)).slice(0,4);
}
module.exports={root,publicGet,snapshot,eligible,current,candidates,quality,ranked,engine};

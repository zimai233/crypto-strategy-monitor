const fs=require("node:fs"),vm=require("node:vm");
const read=f=>fs.readFileSync(__dirname+"/"+f+".js","utf8");
const ui=read("app");
const rules=ui.slice(ui.indexOf("function entryDeadline"),ui.indexOf("function entryNote"));
if(!rules.includes("function refreshEntry")) throw Error("入场引擎加载失败");
const engine=vm.runInNewContext(read("engine")+"\n"+read("risk")+"\n"+rules+
  "\n({intervals,scanFrames,parseK,indicators,scan,settle,contextFor,backtest,refreshEntry,inWindow,entryDeadline})");
const root="https://fapi.binance.com";
async function publicGet(path,signal){
  const r=await fetch(root+path,{redirect:"error",signal:signal?AbortSignal.any([signal,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000)});
  if(!r.ok) throw Error("币安行情 HTTP "+r.status);
  return r.json();
}
// Retry only a failed, read-only live K-line request, never a trade or a rate limit.
async function liveBars(symbol,tf,count,get=publicGet){
  const path="/fapi/v1/klines?symbol="+symbol+"&interval="+tf+"&limit="+count;
  try{return await get(path,AbortSignal.timeout(5000))}
  catch(e){
    if(e.name!=="TimeoutError"&&!(e instanceof TypeError&&e.message==="fetch failed"))throw e;
    return get(path,AbortSignal.timeout(6000));
  }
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
    return {key,eff:+eff.toFixed(2),moveATR:context.atr>0?+(move/context.atr).toFixed(2):null};
  };
  const recent=classify(closes.slice(-13)),prior=classify(closes.slice(0,13));
  // Faster confirmation against a frozen three-hour range. Ignore the live bar.
  const fast=data["15m"]?.bars.slice(-22,-1)||[];
  let key=recent.key,early=false,breakout;
  for(let i=fast.length-2;i>=12&&context.atr>0;i--){
    const box=fast.slice(i-12,i),a=fast[i],b=fast[i+1];
    const high=Math.max(...box.map(x=>x.h)),low=Math.min(...box.map(x=>x.l));
    const dir=a.c>high&&b.c>high?1:a.c<low&&b.c<low?-1:0;
    if(dir&&(b.c-box.at(-1).c)*dir>=.75*context.atr&&fast.slice(i+2).every(x=>dir>0?x.c>high:x.c<low)){
      const next=dir===1?"up":"down";
      if(next!==key){
        early=true;
        breakout={dir,level:dir>0?high:low,closes:[a.c,b.c],held:fast.length-i};
        key=context.h1===-dir?"transition":next;
      }
      break;
    }
  }
  const previous=early?recent.key:prior.key;
  return {key,eff:recent.eff,moveATR:recent.moveATR,previous,changed:key!==previous,early,...(breakout?{breakout}:{})};
}
function family(q){
  const id=q.baseId||q.id;
  if(["struct_amd","struct_vwap","struct_liq_sweep"].includes(id))return "structure";
  if(["fake_2b","boll_rev","night_owl","lab_range","lab_wick"].includes(id))return "reversal";
  if(["volume","breakout","inside","turtle_donchian","swing_channel","lab_drive","lab_squeeze","lab_retest"].includes(id))return "breakout";
  return "trend";
}
function fit(q,r){
  if(!r||r.key==="mixed"||r.key==="transition")return "neutral";
  if(r.key==="range")return ["reversal","structure"].includes(family(q))?"match":"neutral";
  return family(q)!=="reversal"&&(r.key==="up"?1:-1)===q.dir?"match":"against";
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
  const wins=history[7][q.id]?.trades?.map(t=>t.result)||[];
  const withoutBest=wins.length>1?+(periods[7].net-Math.max(0,...wins)).toFixed(2):null;
  return {...q,withoutBest,periods,exits,family:family(q),fit:fit(q,r)};
}
// Cost stress: 0.05% taker fee + 0.02% slippage on each side.
function netRR(q,price){
  const cost=.0007;
  const reward=(q.tp-price)*q.dir-cost*(price+q.tp);
  const loss=(price-q.sl)*q.dir+cost*(price+q.sl);
  return loss>0&&reward>0?reward/loss:0;
}
// Versioned entry labels travel with the position. Never infer past regimes from today's prices.
function entryContext(m,q){
  return m.regime?.key&&q.id!=="AI"&&q.id!=="手动演练"?{version:2,key:m.regime.key,tf:q.tf||"",name:q.zh||q.id,early:!!m.regime.early}:null;
}
function learn(history,symbol,regime,q,now=Date.now()){
  let n=0,w=0,mass=0,sum=0;
  for(const t of history||[]){
    const age=now-t.time;
    if(t.context?.version!==2||t.context.key!==regime?.key||t.context.tf!==(q.tf||"")||
       t.symbol!==symbol||t.dir!==q.dir||t.strategy!==q.id||!Number.isFinite(t.netR)||!(age>=0&&age<=180*86400000))continue;
    const weight=2**(-age/(30*86400000));
    sum+=weight*Math.max(-2,Math.min(2,t.netR));mass+=weight;n++;w+=Number(t.netR>0);
  }
  if(!n)return null;
  const edge=sum/(mass+6);
  return {n,w,edge:+edge.toFixed(3),bonus:n<5?0:+Math.max(-8,Math.min(8,edge*12)).toFixed(2)};
}
function compatible(q,r){
  if(q.id==="adaptive_fast")return true;
  if(r?.key==="transition")return false;
  return !["up","down"].includes(r?.key)||fit(q,r)==="match";
}
function adaptiveScore(q){
  const s=q.periods?.[3];
  const recent=s?.n?Math.max(-1,Math.min(1,s.net/s.n))*Math.min(1,s.n/4):0;
  return q.score+(q.fit==="match"?12:q.fit==="against"?-18:0)+8*recent+Math.max(-8,Math.min(8,(q.learned?.bonus||0)+(q.training||0)));
}
function ranked(rows,stats){
  return rows.filter(q=>!q.experimental).map(q=>{
    const s=stats[q.id];
    return {...q,n:s?.n||0,w:s?.w||0,net:s?.net||0,dd:s?.dd||0,score:quality(s)};
  }).sort((a,b)=>b.score-a.score||b.net-a.net);
}
const caches=new Map();
const loading=new Map();
const microCache=new Map();
async function fetchMicrostructure(symbol,get=publicGet){
  const now=Date.now(),cached=microCache.get(symbol);
  if(cached&&now-cached.at<60000)return cached.value;
  try{
    const [prem,oi]=await Promise.all([
      get("/fapi/v1/premiumIndex?symbol="+symbol,AbortSignal.timeout(3000)),
      get("/fapi/v1/openInterest?symbol="+symbol,AbortSignal.timeout(3000)).catch(()=>null)
    ]);
    const markPrice=Number(prem?.markPrice),indexPrice=Number(prem?.indexPrice),fundingRate=Number(prem?.lastFundingRate);
    const openInterest=Number(oi?.openInterest);
    const basisPct=Number.isFinite(markPrice)&&Number.isFinite(indexPrice)&&indexPrice>0?+((markPrice-indexPrice)/indexPrice*100).toFixed(4):null;
    const value={
      markPrice:Number.isFinite(markPrice)?markPrice:null,
      fundingRate:Number.isFinite(fundingRate)?fundingRate:null,
      basisPct,
      openInterest:Number.isFinite(openInterest)?openInterest:null,
      at:now
    };
    microCache.set(symbol,{at:now,value});
    return value;
  }catch{
    microCache.set(symbol,{at:now,value:null});
    return null;
  }
}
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
    const next=engine.parseK(await liveBars(symbol,tf,recent?6:count));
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
  m.micro=await fetchMicrostructure(symbol).catch(()=>null);
  caches.set(symbol,m);
  return m;
}
function exclusion(q,m){
  if(m.context?.hot)return "波动过高";
  if(q.id!=="adaptive_fast"&&m.regime?.key==="transition")return "突破与小时方向冲突";
  if(!compatible(q,m.regime))return "单边趋势中排除反转或逆势信号";
  if(netRR(q,m.price)<1)return "扣费后盈亏比不足";
  if(family(q)==="reversal"){
    if(m.context?.h1===-q.dir)return "小时趋势仍然逆向";
    if(q.withoutBest!=null&&q.withoutBest<=0)return "去掉最佳单后近七天无盈利";
    const recent=q.periods?.[3];
    if(recent?.n>=3&&recent.net<=0)return "近三天反转策略表现偏弱";
  }
  return null;
}
// Use the same closed-candle explanation and eligibility in historical replay and live routing.
function routeState(m){
  const c=m.context,r=m.regime||{},key=r.key||"mixed";
  const bias=d=>d===1?"向上":d===-1?"向下":"中性";
  const labels={up:"上涨",down:"下跌",range:"震荡",mixed:"方向不明",transition:"周期冲突"};
  const dir=key==="up"?1:key==="down"?-1:0;
  const pause=c.hot?"波动过高":key==="transition"?"15 分钟突破与小时方向冲突":
    dir&&c.h1===-dir?"小时方向与趋势相反":c.h1*c.h4<0?"1 小时和 4 小时方向冲突":"";
  const x=r.breakout;
  const detail=r.early&&x?"15 分钟收盘 "+x.closes.join("、")+" 均"+(x.dir>0?"高于前 3 小时高点 ":"低于前 3 小时低点 ")+x.level+"，已维持 "+x.held+" 根":
    "近 12 小时价格方向效率 "+Math.round((r.eff||0)*100)+"%"+(Number.isFinite(r.moveATR)?" · 净变动 "+r.moveATR+" ATR":"");
  return {key,label:labels[key],pause,detail:detail+" · 1h "+bias(c.h1)+" · 4h "+bias(c.h4)};
}
function candidates(m,config,history=[],weights,report=null){
  const state=routeState(m);
  if(config.verified&&!report)return [];
  if(report&&(report.symbol!==m.symbol||!Array.isArray(report.rows)||state.pause))return [];
  const scoped=m.rows.filter(q=>!config.horizon||config.horizon===(q.tf==="15m"?"fast":"swing"));
  const screened=report?scoped.flatMap(q=>{
    const audit=report.rows.find(r=>r.id===q.id&&r.tf===q.tf&&r.phase===state.key&&(r.pass||!config.verified)&&Number.isFinite(r.score));
    if(!audit||q.adaptive||q.experimental)return [];
    if(q.n>=5&&q.net<=0)return [];
    return [{...q,score:audit.score,audit}];
  }).sort((a,b)=>b.score-a.score):scoped;
  const pool=screened.filter(q=>!q.adaptive&&Number.isFinite(q.score));
  const rows=config.mode==="fixed"?screened.filter(q=>q.id===config.strategy):
    config.mode==="best"?pool.slice(0,1):pool;
  const active=rows.filter(q=>eligible(q,m.price)&&(config.mode==="fixed"&&!report?!m.context?.hot:!exclusion(q,m)));
  if(["pick","radar"].includes(config.mode))return active
    .map(q=>({...q,learned:learn(history,m.symbol,m.regime,q),training:weights?.get([q.id,q.tf,q.dir,m.regime?.key].join("|"))||0}))
    .sort((a,b)=>adaptiveScore(b)-adaptiveScore(a));
  return active;
}
module.exports={fetchMicrostructure,family,liveBars,routeState,exclusion,learn,compatible,entryContext,netRR,root,publicGet,snapshot,eligible,current,candidates,quality,ranked,engine,regime,enrich,adaptiveScore};

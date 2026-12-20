
"use strict";
const {Worker,isMainThread,parentPort,workerData}=require("node:worker_threads");
const {engine,exclusion,quality,routeState}=require("./market.cjs");
const {download,aggregate}=require("./trainer.cjs");
const DAY=86400000,STEP=900000,SYMBOL="BTCUSDT",DAYS=180;
const midnight=(now=Date.now())=>Math.floor(now/DAY)*DAY;
const bucket=tf=>tf==="15m"?"fast":"swing";
const hours={fast:8,swing:72};
function evaluate(row){
  const min=row.horizon==="fast"?12:5;
  const periods=row.periods;
  const n=periods.reduce((a,p)=>a+p.n,0),net=periods.reduce((a,p)=>a+p.net,0),w=periods.reduce((a,p)=>a+p.w,0);
  const reason=periods.some(p=>p.n<min)?"分段样本不足":
    periods.some(p=>p.net<=0)?"有亏损或持平阶段":
    net<=row.best?"收益依赖单笔交易":row.dd>8?"回撤超过 8R":"";
  const score=quality({n,w,net,dd:row.dd});
  return {id:row.id,name:row.name,phase:row.phase,horizon:row.horizon,tf:row.tf,n,w,net:+net.toFixed(3),win:n?+(100*w/n).toFixed(1):null,
    dd:+row.dd.toFixed(2),score:Number.isFinite(score)?score:null,periods:periods.map(p=>({n:p.n,net:+p.net.toFixed(3)})),reason,pass:!reason};
}
// Use only completed child and parent bars. Orders enter at the next 15m open.
// Build the selection only with completed trades from the first 120 days.
// Hold the winners fixed during the last 60 days. Compare against one unconditional winner.
function holdout(trades,cut,horizon){
  const list=trades.filter(t=>t.horizon===horizon).sort((a,b)=>a.at-b.at||a.id.localeCompare(b.id));
  const byGroup=new Map();
  for(const t of list){
    if(t.end>cut)continue;
    for(const key of [t.phase,"all"]){
      if(!byGroup.has(key))byGroup.set(key,new Map());
      const group=byGroup.get(key);
      const s=group.get(t.id)||{id:t.id,n:0,w:0,net:0,dd:0,peak:0};
      s.n++;s.w+=Number(t.r>0);s.net+=t.r;s.peak=Math.max(s.peak,s.net);s.dd=Math.max(s.dd,s.peak-s.net);
      group.set(t.id,s);
    }
  }
  const choices=new Map();
  for(const [key,group] of byGroup){
    const winner=[...group.values()].filter(s=>Number.isFinite(quality(s))).sort((a,b)=>quality(b)-quality(a))[0];
    if(winner)choices.set(key,winner.id);
  }
  function test(rotate){
    let last=cut,n=0,net=0,w=0;
    for(const t of list){
      if(t.at<last||choices.get(rotate?t.phase:"all")!==t.id)continue;
      n++;net+=t.r;w+=Number(t.r>0);last=t.end;
    }
    return {n,w,net:+net.toFixed(2)};
  }
  return {rotate:test(true),fixed:test(false),choices:Object.fromEntries(choices)};
}
function evaluateHistory(bars,end){
  const start=end-DAYS*DAY,first=start-45*DAY;
  if(bars.length!==(end-first)/STEP||bars.some((b,i)=>b.t!==first+i*STEP||!(b.h>=Math.max(b.o,b.c)&&b.l<=Math.min(b.o,b.c)&&b.l>0)))throw Error("BTC K 线不连续");
  const data={"15m":engine.indicators(bars),"1h":engine.indicators(aggregate(bars,4)),"4h":engine.indicators(aggregate(bars,16))};
  const stats=new Map(),open=new Map(),trades=[];
  function environment(t,price){
    const cut={};
    for(const tf of engine.scanFrames){
      const series=data[tf],stop=Math.floor((t-first)/engine.intervals[tf]);
      const begin=Math.max(0,stop-(tf==="15m"?21:300));
      cut[tf]={bars:series.bars.slice(begin,stop).concat({}),ema:{20:series.ema[20].slice(begin,stop),50:series.ema[50].slice(begin,stop)},r:series.r.slice(begin,stop)};
    }
    const context=engine.contextFor(cut);
    return {price,context,regime:require("./market.cjs").regime(cut,context)};
  }
  for(let i=(start-first)/STEP;i<bars.length;i++){
    const bar=bars[i],t=bar.t;
    let m;
    for(const tf of engine.scanFrames){
      const ms=engine.intervals[tf];
      if(t%ms)continue;
      for(const q of engine.scan(data,tf,(t-first)/ms-1)){
        if(q.experimental||q.adaptive)continue;
        if(!q.signal||open.has(q.id)||Math.abs(bar.o-q.entry)>=Math.min(q.risk*.35,q.entry*.005))continue;
        m??=environment(t,bar.o);
        const regime=routeState(m);
        if(regime.pause||exclusion(q,m))continue;
        const key=q.id+"|"+regime.key;
        if(!stats.has(key))stats.set(key,{id:q.id,tf,name:q.zh,phase:regime.key,horizon:bucket(tf),periods:Array.from({length:3},()=>({n:0,w:0,net:0})),equity:0,peak:0,dd:0,best:0});
        open.set(q.id,{...q,key,price:bar.o,at:t,until:t+hours[bucket(tf)]*3600000});
      }
    }
    for(const [id,p] of open){
      const d=p.dir;
      let exit;
      if(d*((d>0?bar.l:bar.h)-p.sl)<=0)exit=d*Math.min(d*bar.o,d*p.sl);
      else if(d*((d>0?bar.h:bar.l)-p.tp)>=0)exit=p.tp;
      else if(t+STEP>=p.until||t+STEP===end)exit=bar.c;
      else continue;
      // Assumed fee + slippage 7 bp per side; adverse 3 bp per started 8h for carry.
      const costs=.0007*(p.price+exit)+.0003*p.price*Math.ceil((t+STEP-p.at)/28800000);
      const r=(d*(exit-p.price)-costs)/Math.abs(p.price-p.sl);
      if(!Number.isFinite(r))throw Error("回测数据异常");
      const row=stats.get(p.key),part=row.periods[Math.floor((t-start)/(60*DAY))];
      trades.push({id,horizon:row.horizon,phase:row.phase,at:p.at,end:t+STEP,r});
      part.n++;part.net+=r;part.w+=Number(r>0);
      row.equity+=r;row.peak=Math.max(row.peak,row.equity);row.best=Math.max(row.best,r);
      row.dd=Math.max(row.dd,row.peak-row.equity);open.delete(id);
    }
  }
  const walk=Object.fromEntries(["fast","swing"].map(k=>[k,holdout(trades,end-60*DAY,k)]));
  return {symbol:SYMBOL,start,end,walk,rows:[...stats.values()].map(evaluate).sort((a,b)=>Number(b.pass)-Number(a.pass)||b.net-a.net)};
}
function compute(bars,end){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(__filename,{workerData:{history:bars,end}});
    const timer=setTimeout(()=>{worker.terminate();reject(Error("校验超时"))},90000);
    worker.once("message",resolve);worker.once("error",reject);
    worker.once("exit",()=>{clearTimeout(timer);reject(Error("校验线程异常"))});
  });
}
if(!isMainThread&&workerData?.history)parentPort.postMessage(evaluateHistory(workerData.history,workerData.end));
function screening(fetchBars=download,run=compute){
  let result,pending,retry=0,progress=0,error="";
  function status(){
    if(result?.end===midnight())return result;
    return {symbol:SYMBOL,running:!!pending,progress,error};
  }
  function start(){
    const end=midnight();
    if(pending||result?.end===end||Date.now()<retry)return status();
    progress=0;error="";
    pending=Promise.resolve().then(()=>fetchBars(SYMBOL,end-DAYS*DAY,end,AbortSignal.timeout(180000),v=>progress=Math.floor(v*90)))
      .then(bars=>run(bars,end)).then(report=>{result=report})
      .catch(()=>{error="币安历史数据校验失败，60 秒后可重试";retry=Date.now()+60000})
      .finally(()=>pending=null);
    return status();
  }
  return {start,status};
}
module.exports={holdout,evaluate,evaluateHistory,screening,midnight,bucket,hours};

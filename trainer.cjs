
"use strict";
const {Worker,isMainThread,parentPort,workerData}=require("node:worker_threads");
const fs=require("node:fs"),path=require("node:path"),{createHash}=require("node:crypto");
const market=require("./market.cjs"),{engine}=market;
const DAY=86400000,STEP=900000,WARM=45;
const iso=t=>new Date(t).toISOString().slice(0,10);
const key=(q,regime)=>[q.id,q.tf,q.dir,regime.key].join("|");
function range(from,to,now=Date.now()){
  const parse=s=>{
    const t=Date.parse(s+"T00:00:00Z");
    if(!Number.isFinite(t)||iso(t)!==s)throw Error("请选择有效起止日期");
    return t;
  };
  const start=parse(from),end=parse(to)+DAY;
  if(start>=end||end>now||end-start>365*DAY||start<Date.UTC(2019,8,1))throw Error("请选择已结束的 1 至 365 个 UTC 日");
  return {start,end};
}
function aggregate(rows,n){
  const out=[];
  for(let i=0;i<rows.length;i+=n){
    const part=rows.slice(i,i+n);
    out.push({t:rows[i].t,o:rows[i].o,h:Math.max(...part.map(b=>b.h)),l:Math.min(...part.map(b=>b.l)),
      c:part.at(-1).c,v:part.reduce((s,b)=>s+b.v,0),tbv:part.reduce((s,b)=>s+b.tbv,0)});
  }
  return out;
}
async function download(symbol,start,end,signal,progress,get=market.publicGet){
  const bars=[],first=start-WARM*DAY;
  for(let t=first;t<end;){
    signal.throwIfAborted();
    const n=Math.min(1000,(end-t)/STEP);
    let raw;
    for(let attempt=0;attempt<3;attempt++){
      try{
        raw=await get("/fapi/v1/klines?symbol="+symbol+"&interval=15m&startTime="+t+"&endTime="+(t+n*STEP-1)+"&limit="+n,signal);
        break;
      }catch(e){
        if(signal.aborted||attempt===2||/429|418|451/.test(e.message))throw Error("币安历史行情连接失败，请检查网络或稍后重试");
        await new Promise(resolve=>setTimeout(resolve,600*(attempt+1)));
      }
    }
    const batch=engine.parseK(raw);
    if(batch.length!==n||batch.some((x,i)=>x.t!==t+i*STEP||!(x.l>0&&x.l<=Math.min(x.c,x.o)&&x.h>=Math.max(x.c,x.o)&&x.v>=0&&Number.isFinite(x.h))))throw Error("历史 K 线缺失或异常，请检查上市日期和训练范围");
    bars.push(...batch);t+=n*STEP;progress((t-first)/(end-first));
  }
  return bars;
}
function replay({bars,start,end},progress=()=>{}){
  const data={"15m":engine.indicators(bars),"1h":engine.indicators(aggregate(bars,4)),"4h":engine.indicators(aggregate(bars,16))};
  const days={},cache=new Map();
  for(let t=start;t<end;t+=DAY)days[iso(t)]={};
  function at(t){
    if(cache.has(t))return cache.get(t);
    // contextFor and regime ignore their last bar. Use a blank sentinel at the decision time.
    const cut={};
    for(const tf of engine.scanFrames){
      const series=data[tf],stop=Math.floor((t-bars[0].t)/engine.intervals[tf]);
      const begin=Math.max(0,stop-(tf==="15m"?21:300));
      cut[tf]={bars:series.bars.slice(begin,stop).concat({}),ema:{20:series.ema[20].slice(begin,stop),50:series.ema[50].slice(begin,stop)},r:series.r.slice(begin,stop)};
    }
    const c=engine.contextFor(cut),r=market.regime(cut,c);
    const value=c.hot?null:r;cache.set(t,value);return value;
  }
  for(const [index,tf] of engine.scanFrames.entries()){
    const series=data[tf].bars,positions=new Map(),first=(start-bars[0].t)/engine.intervals[tf];
    for(let i=first;i<series.length;i++){
      if((i-first)%250===0)progress((index+(i-first)/(series.length-first))/3);
      const bar=series[i];
      for(const q of engine.scan(data,tf,i)){
        if(q.experimental)continue;
        const p=positions.get(q.id);
        if(p){
          const out=engine.settle(p,bar,q);
          if(!out)continue;
          positions.delete(q.id);
          const exit=out.reason==="sl"&&p.dir*(bar.o-p.sl)<0?bar.o:out.exit;
          const net=(p.dir*(exit-p.entry)-.0007*(p.entry+exit))/p.risk;
          const row=days[iso(bar.t)][p.key]??=[0,0,0];
          row[0]++;row[1]+=Number(net>0);row[2]+=Math.round(Math.max(-2,Math.min(2,net))*1000);
          continue;
        }
        if(!q.signal||market.netRR(q,q.entry)<1)continue;
        const regime=at(q.end);
        if(regime&&market.compatible(q,regime))positions.set(q.id,{...q,key:key(q,regime),mode:"fixed"});
      }
    }
  }
  return days;
}
function compile(days){
  const dates=Object.keys(days).sort(),split=Math.floor(dates.length*.7),groups={};
  dates.forEach((date,i)=>{
    for(const [id,[n,w,sum]] of Object.entries(days[date])){
      const g=groups[id]??={n:0,w:0,a:0,b:0,x:0,y:0};
      g.n+=n;g.w+=w;
      if(i<split){g.a+=n;g.x+=sum}else{g.b+=n;g.y+=sum}
    }
  });
  const rows=Object.entries(groups).map(([id,g])=>{
    const train=+(g.x/1000/(g.a||1)).toFixed(3),test=+(g.y/1000/(g.b||1)).toFixed(3);
    const ok=g.a>=8&&g.b>=3&&train*test>0;
    const bonus=ok?+(Math.sign(train)*Math.min(4,Math.min(Math.abs(train),Math.abs(test))*8)*g.n/(g.n+12)).toFixed(2):0;
    return {id,n:g.n,w:g.w,train,test,bonus};
  }).sort((a,b)=>Math.abs(b.bonus)-Math.abs(a.bonus)||b.n-a.n||a.id.localeCompare(b.id));
  return {count:dates.length,from:dates[0],to:dates.at(-1),samples:rows.reduce((s,r)=>s+r.n,0),rows};
}
function merge(old,days){
  const merged={...old,...days};
  return Object.fromEntries(Object.keys(merged).sort().slice(-365).map(d=>[d,merged[d]]));
}
function work(payload,signal,progress){
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const worker=new Worker(__filename,{workerData:payload});
    const stop=()=>{worker.terminate();reject(Error("已取消"))};
    signal.addEventListener("abort",stop,{once:true});
    worker.on("message",v=>typeof v==="number"?progress(v):resolve(v));
    worker.once("error",reject);
    worker.once("exit",()=>{signal.removeEventListener("abort",stop);reject(Error("训练线程已结束"))});
  });
}
if(!isMainThread&&workerData?.bars)parentPort.postMessage(replay(workerData,p=>parentPort.postMessage(p)));
function createTrainer({dir,symbols,review,run=work,fetchBars=download}){
  const library=new Map();
  let job={running:false},controller;
  const file=s=>path.join(dir,"lessons-v2-"+s+".json");
  function load(symbol,book){
    const summary=compile(book.days);
    const weights=new Map(summary.rows.map(r=>[r.id,book.review?.caution?.includes(r.id)?Math.min(0,r.bonus):r.bonus]));
    library.set(symbol,{book,summary,weights});
  }
  for(const symbol of symbols){
    try{if(fs.existsSync(file(symbol)))load(symbol,JSON.parse(fs.readFileSync(file(symbol),"utf8")))}catch{
      job={running:false,message:symbol+" 训练数据无法读取，未启用"};
    }
  }
  function save(symbol,book){
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(file(symbol)+".tmp",JSON.stringify(book),{flush:true});
    fs.renameSync(file(symbol)+".tmp",file(symbol));load(symbol,book);
  }
  function status(){
    return {job,archived:symbols.filter(s=>!library.has(s)&&fs.existsSync(path.join(dir,"lessons-v1-"+s+".json"))),coins:[...library].map(([symbol,{book,summary}])=>({
      symbol,...summary,rows:summary.rows.slice(0,3).map(r=>({...r,veto:r.bonus>0&&book.review?.caution?.includes(r.id)})),active:book.active,live:book.live,review:book.review?.text,model:book.review?.model
    }))};
  }
  async function train(list,start,end,ai,signal,replace){
    const reports=[];
    for(const [i,symbol] of list.entries()){
      if(signal.aborted)break;
      const update=(phase,p)=>Object.assign(job,{symbol,phase,percent:Math.floor((i+p)*100/list.length)});
      try{
        const prev=library.get(symbol)?.book||{days:{}};
        let days=replace?Object.fromEntries(Object.entries(prev.days).filter(([date])=>Date.parse(date)>=start&&Date.parse(date)<end)):prev.days;
        let missing=false;
        const trimmed=Object.keys(days).length!==Object.keys(prev.days).length;
        for(let t=start;t<end;t+=DAY)if(!days[iso(t)])missing=true;
        if(missing){
          if(Object.keys(days).filter(d=>Date.parse(d)>=end).length+(end-start)/DAY>365)
            throw Error("超出 365 日存储范围，请勾选仅保留所选区间或选择较新日期");
          update("下载币安历史行情",0);
          const bars=await fetchBars(symbol,start,end,signal,p=>update("下载币安历史行情",p*.55));
          update("本地回测",.55);
          const fresh=await run({bars,start,end},signal,p=>update("本地回测",.55+.38*p));
          days=merge(days,fresh);
        }
        const stats=compile(days);
        const rows=stats.rows.slice(0,10).map(r=>[r.id,r.n,r.w,r.train,r.test,r.bonus]);
        const hash=createHash("sha256").update(JSON.stringify(rows)).digest("hex");
        let note=prev.review?.hash===hash?prev.review:null;
        let message=missing?"本地训练完成":"已复用历史结果";
        if(ai&&rows.length&&(!note||note.model!==ai.model||note.provider!==ai.provider)){
          update("AI 复盘",.94);
          try{
            note={...await review(symbol,rows,ai,signal),hash,model:ai.model,provider:ai.provider};
            message+="，AI 已复盘";
          }catch{message+="，AI 复盘失败，可重试"}
        }else if(ai)message+=rows.length?"，复用 AI 摘要":"，暂无平仓样本";
        signal.throwIfAborted();
        save(symbol,{days,active:prev.active!==false,live:missing||trimmed||note!==prev.review?false:!!prev.live,review:note});
        reports.push(symbol+" "+message);
      }catch(e){
        if(signal.aborted)break;
        reports.push(symbol+" "+(/^(币安|历史|超出)/.test(e.message)?e.message:"训练失败，保留原结果"));
      }
    }
    job={running:false,message:[...reports,signal.aborted?"训练已取消":""].filter(Boolean).join(" · ")};
  }
  function command(o,keys,liveBusy){
    if(o.cmd==="trainStop"){controller?.abort();return}
    if(job.running)throw Error("训练任务进行中");
    if(o.cmd==="trainStart"){

      const {start,end}=range(o.from,o.to);
      if(!Array.isArray(o.symbols)||!o.symbols.length||!o.symbols.every(s=>symbols.includes(s)))throw Error("请选择训练币种");
      if(liveBusy&&o.symbols.some(s=>library.get(s)?.book.live))throw Error("请先停止实盘再更新经验");
      if(o.ai&&!keys.ai)throw Error("请先连接 AI 或取消 AI 复盘");
      const ai=o.ai?{ai:keys.ai,provider:keys.provider,model:keys.model}:null;
      controller=new AbortController();job={running:true,percent:0};
      train([...new Set(o.symbols)],start,end,ai,controller.signal,o.replace===true).catch(()=>{job={running:false,message:"训练未完成"}});
      return;
    }
    const s=o.symbol,entry=library.get(s);
    if(!entry)throw Error("没有对应币种的训练记录");
    if(liveBusy)throw Error("请先停止实盘并处理持仓再调整经验");
    if(o.cmd==="trainClear"){fs.unlinkSync(file(s));library.delete(s);return}
    if(o.cmd!=="trainUse")throw Error("未知操作");
    save(s,{...entry.book,active:o.active===true,live:o.active===true&&o.live===true});
  }
  function weights(symbol,live=false){
    const e=library.get(symbol);
    return e?.book.active&&(!live||e.book.live)?e.weights:null;
  }
  return {status,command,weights};
}
module.exports={aggregate,range,compile,merge,download,replay,work,createTrainer,key};


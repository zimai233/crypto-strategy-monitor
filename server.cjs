"use strict";
const fs=require("node:fs"), http=require("node:http"),path=require("node:path");
const {createHash}=require("node:crypto");
const market=require("./market.cjs"),pilot=require("./pilot.cjs"),ai=require("./advisor.cjs"),exchange=require("./broker.cjs"),{createNotifier}=require("./notify.cjs");
const host="127.0.0.1:8787",origin="http://"+host;
const dir=path.join(__dirname,".local"),file=path.join(dir,"pilot.json");
const keys={provider:"deepseek",model:"deepseek-flash"};
const notifier=createNotifier();
const state=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):
  {paper:pilot.box(),live:pilot.box()};
delete state.limit; // Discard the legacy daily quota.
pilot.ensurePositions(state.paper);
pilot.ensurePositions(state.live);
function save(){
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  fs.writeFileSync(file+".tmp",JSON.stringify(state),{mode:0o600,flush:true});
  fs.renameSync(file+".tmp",file);
}
if(state.live.enabled||state.live.positions.length){
  pilot.disable(state.live,"后端重启，实盘授权已清除");
  if(state.live.positions.length)state.live.fault="重启后请核对交易所仓位及保护单";
}
if(state.paper.enabled&&(state.paper.config.filter||state.paper.config.manage||["pick","smart"].includes(state.paper.config.mode)))
  pilot.disable(state.paper,"重启后请重新接入 AI");
let advisor=ai.createAdvisor(state,save);
const ask=(...args)=>advisor(keys,...args);
const api=()=>exchange.broker(exchange.client(keys));
const symbols=pilot.ALL_SYMBOLS;
const btcScreen=require("./validation.cjs").screening();
const trainer=require("./trainer.cjs").createTrainer({dir,symbols,review:(...args)=>ai.reviewTraining(state,save,...args)});
const busy=new Set();
const requireThat=(v,msg)=>{if(!v) throw Error(msg)};
function safeError(e){
  if(e.name==="TimeoutError")return "请求超时，等待下次检查";
  if(e.message?.startsWith("币安 ")||e.message?.startsWith("模型 HTTP ")||/^[\u4e00-\u9fff]/.test(e.message))return e.message.slice(0,100);
  return "数据或连接异常，未确认执行。请核对账户、时间及网络";
}
async function range(p,m){
  let low=Infinity,high=-Infinity;
  const now=Date.now(),start=Math.floor(p.checked/60000)*60000;
  if(now-start>=60000){
    requireThat(now-start<86400000,"模拟中断超过一天，请手动结算");
    const bars=market.engine.parseK(await market.publicGet("/fapi/v1/klines?symbol="+p.symbol+"&interval=1m&startTime="+start+"&limit=1441"));
    requireThat(bars[0]?.t===start && bars.every((b,i)=>b.t===start+i*60000)&&now-bars.at(-1).t<120000,"模拟回补数据不全");
    // Ignore wicks before the opening minute. First touched exit wins, stop first on ambiguity.
    for(const b of bars){
      const l=b.t<p.opened?b.c:b.l,h=b.t<p.opened?b.c:b.h;
      low=Math.min(low,l); high=Math.max(high,h);
      if(p.dir===1?l<=p.stop||h>=p.tp:h>=p.stop||l<=p.tp)return {low,high};
    }
  }
  return {low:Math.min(low,m.price),high:Math.max(high,m.price)};
}
async function trackedSnapshot(symbol,force){
  const m=await market.snapshot(symbol,force);
  const paper=pilot.settleComparisons(state.paper,m);
  const live=pilot.settleComparisons(state.live,m);
  if(paper||live)save();
  return m;
}
const run=pilot.buildRunner({save,screen:btcScreen.start,weights:trainer.weights,snapshot:trackedSnapshot,ask,api,range,notify:notifier.emit});
async function cycle(which){
  const b=state[which];
  const hasPos=pilot.ensurePositions(b).length>0;
  if(busy.has(which)||b.fault||(b.locked&&(which==="live"||!hasPos))||(!b.enabled&&!hasPos))return;
  busy.add(which);
  try{
    await run(b,which==="live");
    b.lastCheck=Date.now();b.error=null;
  }catch(e){
    b.error=safeError(e);
    if(which==="live"){pilot.failSafe(b,b.error);notifier.emit("fault","实盘异常锁定",b.error);}
    save();
  }finally{busy.delete(which)}
}
function view(){
  const redact=b=>{
    const positions=pilot.ensurePositions(b);
    const {account,used,...box}=b;
    const cfg={...pilot.defaults,...b.config,symbols:Array.isArray(b.config?.symbols)&&b.config.symbols.length?b.config.symbols:[b.config?.symbol||"BTCUSDT"]};
    return {...box,config:cfg,budget:pilot.budgetUsage(b),positions,position:positions[0]||null,history:b.history.slice(0,30),events:b.events.slice(0,20)};
  };
  return {version:14,notify:notifier.status(),screen:btcScreen.status(),training:trainer.status(),ai:!!keys.ai,binance:!!keys.key,provider:keys.provider,model:keys.model,
    usage:ai.meter(state),paper:redact(state.paper),live:redact(state.live),busy:[...busy]};
}
function reviewCandidates(m,which){
  const b=state[which],c=b.config||{},live=which==="live";
  const running=b.enabled&&c.symbol===m.symbol&&c.symbols?.length===1&&c.horizon&&c.mode!=="smart";
  const screened=running&&(live||c.verified||c.mode!=="fixed");
  const config=running?{...c,verified:live||c.verified}:{mode:"pick"};
  const rows=m.context.hot?[]:market.candidates(m,config,b.history,trainer.weights(m.symbol,live),screened?btcScreen.status():null);
  return {rows,screened:!!screened};
}
function overview(m,which,review){
  const history=state[which].history;
  const shortlist=review.rows;
  const examples=[];
  const seen=new Set();
  for(const t of history){
    if(t.symbol!==m.symbol||t.context?.key!==m.regime.key||!Number.isFinite(t.netR))continue;
    const id=[t.strategy,t.context.tf,t.dir].join("/");
    if(seen.has(id))continue;
    seen.add(id);
    const stats=market.learn(history,m.symbol,m.regime,{id:t.strategy,tf:t.context.tf,dir:t.dir});
    if(stats)examples.push({name:t.context.name,dir:t.dir,...stats});
  }
  const learning={which,examples,screened:review.screened,top:shortlist.slice(0,3).map(q=>q.zh||q.id),count:shortlist.length};
  const rows=m.board.map(q=>({id:q.id,name:q.zh,periods:q.periods,exits:q.exits,fit:q.fit,family:q.family,experimental:q.experimental,dir:q.dir,tf:q.tf,n:q.n,w:q.w,net:q.net,dd:q.dd,
    blocked:market.eligible(q,m.price)?market.exclusion(q,m):null,compatible:market.compatible(q,m.regime),active:market.eligible(q,m.price)&&!market.exclusion(q,m),qualified:Number.isFinite(q.score),end:q.end}));
  const eligible=rows.filter(r=>r.active);
  const c=m.context;
  const local=(c.hot?"波动偏高，自动规则暂停开仓。":eligible.length?eligible.length+" 条信号仍在入场区。":"暂无有效入场信号。")+
    (c.h1*c.h4<0?"1h 与 4h 方向冲突。":"")+
    "近 20 小时范围 "+c.low+" – "+c.high+"，1h EMA20 "+c.ema.toFixed(2)+"。";
  return {symbol:m.symbol,price:m.price,at:m.at,rows,local,learning,micro:m.micro||null,scene:market.routeState(m),regime:m.regime,context:c};
}
const checkSymbol=s=>requireThat(symbols.includes(s),"当前仅支持 BTC、ETH、SOL、BNB");
const secureString=(s,min,max)=>typeof s==="string"&&s.length>=min&&s.length<=max&&!/\s/.test(s);

async function command(o){
  if(o.cmd==="state")return view();
  if(o.cmd==="notifySet"){notifier.configure(o);return view()}
  if(o.cmd==="notifyClear"){notifier.clear();return view()}
  if(o.cmd==="notifyTest"){
    const r=await notifier.send("test","告警通道测试","本地 AI 策略台推送连接正常 · "+new Date().toLocaleString("zh-CN",{hour12:false}));
    if(!r.sent)throw Error(r.error||"尚未配置告警通道");
    return view();
  }
  if(o.cmd==="assessBTC"){btcScreen.start();return view()}
  if(["trainStart","trainStop","trainUse","trainClear"].includes(o.cmd)){
    trainer.command(o,keys,state.live.enabled||state.live.positions.length||busy.has("live"));
    return view();
  }
  if(o.cmd==="keys"){
    requireThat(!state.live.enabled&&!busy.has("live")&&!busy.has("paper"),"请先停止任务或等待本轮结束");
    if(o.kind==="ai"){
      requireThat(!state.paper.enabled,"请先暂停模拟");
      requireThat(Object.hasOwn(ai.providers,o.provider)&&/^[a-zA-Z0-9._-]{1,64}$/.test(o.model),"模型设置不正确");
      requireThat(secureString(o.ai,8,512),"请填写模型密钥");

      Object.assign(keys,{provider:o.provider,model:o.model,ai:o.ai});
      advisor=ai.createAdvisor(state,save);
    }else{
      requireThat(o.kind==="binance"&&secureString(o.key,12,256)&&secureString(o.secret,12,256),"请填写币安 HMAC 密钥对");
      const account=createHash("sha256").update(o.key).digest("hex");
      requireThat(!state.live.positions.length || state.live.account===account,"未完成订单须使用原密钥对账");
      Object.assign(keys,{key:o.key,secret:o.secret,account});
    }
    save();return view();
  }
  if(o.cmd==="clear"){
    if(trainer.status().job.running)trainer.command({cmd:"trainStop"});
    requireThat(!state.live.positions.length&&!state.live.enabled&&!state.paper.enabled&&!busy.size,"请先停止任务并核对未平仓位");
    delete keys.ai;delete keys.key;delete keys.secret;delete keys.account;
    notifier.clear();
    advisor=ai.createAdvisor(state,save);return view();
  }
  if(["market","observe","replay"].includes(o.cmd)){
    checkSymbol(o.symbol);
    const account=o.which==="live"?"live":"paper";
    const m=await trackedSnapshot(o.symbol),review=reviewCandidates(m,account),result=overview(m,account,review);
    if(o.cmd==="observe"){
      const rows=review.rows;
      let p=[...pilot.ensurePositions(state.live),...pilot.ensurePositions(state.paper)].find(p=>p?.symbol===m.symbol&&!p.pending);
      if(o.manual){
        const {dir,entry,stop,tp,risk,half}=o.manual;
        requireThat([1,-1].includes(dir)&&[entry,stop,tp,risk].every(x=>Number.isFinite(x)&&x>0),"持仓摘要无效");
        p={dir,entry,stop,tp,risk,half:!!half,opened:"manual-"+[dir,entry,stop,tp].join("-")};
      }else if(o.entryOnly)p=null;
      try{result.advice=await ask(m,p?[]:rows,p||null,false,"watch:"+m.symbol+":"+account+":"+(p?.opened||0));}
      catch(e){result.fallback=safeError(e)+"，保留本地提示";}
      result.scope=p?"持仓复核":"入场复核";
      if(result.advice?.action==="allow"){
        const row=rows.find(q=>q.id===result.advice.id);
        if(!row||!market.current(m)||!market.eligible(row,m.price)){
          delete result.advice;result.fallback="信号已过期，不沿用模型结论";
        }
      }
    }
    if(o.cmd==="replay"){
      const r=m.board.find(q=>q.id===o.strategy),days=o.days??7,exit=o.exit??"fixed";
      requireThat(r&&[1,3,7].includes(days)&&["fixed","split","supertrend"].includes(exit),"回放参数无效");
      const stats=m.history[days][r.id]?.variants?.[exit];
      requireThat(stats,"回放数据不足");
      result.replay={name:r.zh,stats:stats.trades.slice(-20),count:stats.n};
    }
    return result;
  }
  requireThat(o.which==="paper"||o.which==="live","请选择账户");
  const b=state[o.which],live=o.which==="live";
  const positions=pilot.ensurePositions(b);
  if(o.cmd==="stop"){
    pilot.disable(b,"手动暂停，现有保护保留");save();return view();
  }
  requireThat(!busy.has(o.which),"正在处理上一轮，请稍后再试");
  busy.add(o.which);
  const rev=b.revision;
  try{
  if(o.cmd==="lockPos"){
    pilot.setPositionLock(b,o.locked,o.posId);save();return view();
  }
  if(o.cmd==="trailPos"){
    pilot.setPositionTrailing(b,o.trailing,o.posId);save();return view();
  }
  if(o.cmd==="posOptions"){
    const previousTp=pilot.findPos(b,o.posId)?.tp;
    const p=pilot.setPositionOptions(b,o.patch||{},o.posId);
    if(live && o.patch?.scratchMode!==undefined && p){
      const nextTp=p.tp;
      p.tp=previousTp;
      if(nextTp!==previousTp){
        try{await api().updateLevels(p,p.stop,nextTp,save)}
        catch(e){const msg=safeError(e);pilot.failSafe(b,msg);notifier.emit("fault","实盘保护单更新失败",msg);save();throw e}
      }
    }
    save();return view();
  }
  if(o.cmd==="setSymbols"){
    pilot.setAllowedSymbols(b,o.symbols,live);save();return view();
  }
  if(o.cmd==="setConfig"){
    pilot.updateRuntimeConfig(b,o.config||{},live);save();return view();
  }
    if(o.cmd==="unlock"){
      requireThat(b.locked&&!positions.length&&o.confirm==="解除熔断","请确认解除熔断");
      b.losses=[];b.locked=false;b.cooldownUntil=0;pilot.disable(b,"已手动解除熔断，仍需重新启动");
    }else if(o.cmd==="editPos"){
      const p=pilot.findPos(b,o.posId);
      requireThat(p,"没有持仓");
      let livePrice=null;
      try{const m=await market.snapshot(p.symbol);if(market.current(m))livePrice=m.price;}catch{}
      if(!live){
        pilot.updatePaperLevels(b,o.stop,o.tp,livePrice,p.id);
      }else{
        const prevS=p.stop,prevT=p.tp;
        pilot.updatePaperLevels(b,o.stop,o.tp,livePrice,p.id);
        const nextS=p.stop,nextT=p.tp;p.stop=prevS;p.tp=prevT;
        await api().updateLevels(p,nextS,nextT,save);
      }
    }else if(o.cmd==="addPos"&&!live){
      const p=pilot.findPos(b,o.posId);
      requireThat(p,"没有模拟持仓");
      const m=await market.snapshot(p.symbol,true);
      pilot.paperAdd(b,p.id,m,o.fraction??0.5,"手动顺势滚仓");
    }else if(o.cmd==="settle"){
      const p=pilot.findPos(b,o.posId);
      requireThat(p,"没有持仓");
      if(!live){
        const m=await market.snapshot(p.symbol,true);
        pilot.paperExit(b,m.price,"手动模拟平仓",p.id);
      }else{
        const receipt=await api().closeAll(p,save);
        if(receipt)pilot.finish(b,{...receipt,reason:"手动实盘平仓"},p.id);
      }
    }else if(o.cmd==="reconcile"&&live){
      requireThat(b.fault&&keys.key&&o.confirm==="已核对币安","请核对币安持仓、挂单和成交");
      if(positions.length){
        const p=positions[0];
        if(!p.pending){
          const receipt=await api().reconcile(p);
          if(receipt)pilot.finish(b,receipt,p.id);
          else pilot.event(b,"交易所持仓和保护单已核对，继续只读跟踪");
        }else{
          await api().check(p.symbol);
          positions.splice(0,1);b.position=positions[0]||null;b.locked=true;
          pilot.event(b,"异常单已确认空仓，收益未计入，需人工解除熔断");
        }
      }
      b.fault=null;b.error=null;pilot.disable(b,"核对结束，未授权新交易");
    }else if(o.cmd==="start"||o.cmd==="sample"){
      const c=pilot.settings(o.config,live,!!keys.ai);
      for(const s of c.symbols)checkSymbol(s);
      if(live)requireThat(c.simpleBudget&&!!c.horizon,"实盘需要明确选择短线或长线，并设置保证金额度");
      if(c.verified){
        requireThat(c.symbols.length===1&&c.symbol==="BTCUSDT"&&c.mode!=="smart","分段验证仅支持 BTCUSDT 规则策略");
        const report=btcScreen.start();
        requireThat(report.rows,report.error||"正在检验 BTC 历史表现，完成后请重新确认");
        requireThat(report.rows.some(r=>r.pass&&(!c.horizon||r.horizon===c.horizon)&&(c.mode!=="fixed"||c.strategy===r.id)),"当前没有通过分段校验的策略，不启动托管");
      }
      if(o.cmd==="start"){
        requireThat(!positions.length&&!b.locked&&!b.fault&&!b.enabled,"请先停止或处理当前任务");
      }else{
        requireThat(!b.enabled,"请先停止自动任务再手动演练");
        requireThat(!live&&!b.locked&&!b.fault&&positions.length<(c.maxPositions||3),"已达到最大同时持仓上限或账户锁定");
      }
      const m=await market.snapshot(c.symbol,true);
      requireThat(c.mode!=="fixed"||m.rows.some(q=>q.id===c.strategy),"请选择当前可用策略");
      if(live){
        requireThat(o.cmd==="start" && keys.key && o.confirm==="开启实盘 "+c.symbols.join("/"),"请输入正确实盘确认文字");
        for(const s of c.symbols)await api().check(s,c.maxLeverage);
        b.account=keys.account;
      }
      requireThat(b.revision===rev,"操作已取消");
      if(o.cmd==="sample"){
        requireThat(!live && [1,-1].includes(o.dir),"样例仅限模拟");
        const q=pilot.synthetic(m,o.dir);q.id="手动演练";
        b.config={...c,duration:"once"};b.remaining=null;b.revision++;
        pilot.paperOpen(b,m,q);
      }else pilot.arm(b,c);
    }else throw Error("无此操作");
    save();return view();
  }finally{busy.delete(o.which)}
}
const types={html:"text/html",js:"text/javascript",css:"text/css"};
const files=new Set(["index.html","style.css","app.js","news.js","engine.js","watch.js","risk.js","trade.js","desk.js","rank.js","okx.js","history-worker.js","vendor/bootstrap-progress.css","studio.html","studio.css","limits.js","studio.js"]);
async function serve(req,res){
  res.setHeader("Cache-Control","no-store");
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("X-Frame-Options","DENY");
  res.setHeader("Referrer-Policy","no-referrer");
  const send=(code,obj)=>{res.writeHead(code,{"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify(obj))};
  if(req.headers.host!==host)return send(403,{error:"仅限本机"});
  const name=req.url.split("?")[0].slice(1)||"studio.html";
  if(req.method==="GET"&&files.has(name)){
    if(name.startsWith("studio"))res.setHeader("Content-Security-Policy","default-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
    res.writeHead(200,{"Content-Type":types[name.split(".").pop()]+"; charset=utf-8"});
    return res.end(fs.readFileSync(path.join(__dirname,name)));
  }
  if(req.method!=="POST"||req.url!=="/pilot"||req.headers.origin!==origin||
     req.headers["content-type"]!=="application/json"||req.headers["x-radar"]!=="1")return send(403,{error:"仅允许本机同源控制台"});
  try{
    let body="";
    req.setEncoding("utf8");
    for await(const part of req){body+=part;requireThat(body.length<8192,"请求过长");}
    send(200,await command(JSON.parse(body)));
  }catch(e){send(400,{error:safeError(e)})}
}
if(require.main===module){
  const server=http.createServer(serve);
  server.listen(8787,"127.0.0.1",()=>{
    save();
    console.log("本地控制台 "+origin);
    setInterval(()=>{for(const w of ["paper","live"])cycle(w)},12000);
  });
}
module.exports={serve,command,overview,range};
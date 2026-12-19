"use strict";
const fs=require("node:fs"), http=require("node:http"),path=require("node:path");
const {createHash}=require("node:crypto");
const market=require("./market.cjs"),pilot=require("./pilot.cjs"),ai=require("./advisor.cjs"),exchange=require("./broker.cjs");
const host="127.0.0.1:8787",origin="http://"+host;
const dir=path.join(__dirname,".local"),file=path.join(dir,"pilot.json");
const keys={provider:"deepseek",model:"deepseek-flash"};
const state=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):
  {limit:40,paper:pilot.box(),live:pilot.box()};
function save(){
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  fs.writeFileSync(file+".tmp",JSON.stringify(state),{mode:0o600,flush:true});
  fs.renameSync(file+".tmp",file);
}
if(state.live.enabled||state.live.position){
  pilot.disable(state.live,"后端重启，实盘授权已清除");
  if(state.live.position)state.live.fault="重启后请核对交易所仓位及保护单";
}
if(state.paper.enabled&&(state.paper.config.filter||state.paper.config.manage||["pick","smart"].includes(state.paper.config.mode)))
  pilot.disable(state.paper,"重启后请重新接入 AI");
let advisor=ai.createAdvisor(state,save);
const ask=(...args)=>advisor(keys,...args);
const api=()=>exchange.broker(exchange.client(keys));
const symbols=["BTCUSDT","ETHUSDT","SOLUSDT","BNBUSDT"];
const busy=new Set();
const requireThat=(v,msg)=>{if(!v) throw Error(msg)};
function safeError(e){
  if(e.name==="TimeoutError")return "请求超时，等待下次检查";
  if(e.message?.startsWith("币安 ")||e.message?.startsWith("模型 HTTP ")||/^[\u4e00-\u9fff]/.test(e.message))return e.message.slice(0,100);
  return "数据或连接异常，未确认执行。请核对账户、时间及网络";
}
async function range(p,m){
  let low=m.price,high=m.price;
  const now=Date.now(),start=Math.floor(p.checked/60000)*60000;
  if(now-start>=60000){
    requireThat(now-start<86400000,"模拟中断超过一天，请手动结算");
    const bars=market.engine.parseK(await market.publicGet("/fapi/v1/klines?symbol="+p.symbol+"&interval=1m&startTime="+start+"&limit=1441"));
    requireThat(bars[0]?.t===start && bars.every((b,i)=>b.t===start+i*60000)&&now-bars.at(-1).t<120000,"模拟回补数据不全");
    // Ignore wicks before the opening minute. First touched exit wins, stop first on ambiguity.
    for(const b of bars){
      const l=b.t<p.opened?b.c:b.l,h=b.t<p.opened?b.c:b.h;
      low=Math.min(low,l); high=Math.max(high,h);
      if(p.dir===1?l<=p.stop||h>=p.tp:h>=p.stop||l<=p.tp)break;
    }
  }
  return {low,high};
}
const run=pilot.buildRunner({save,snapshot:market.snapshot,ask,api,range});
async function cycle(which){
  const b=state[which];
  if(busy.has(which)||b.fault||b.locked||(!b.enabled&&!b.position))return;
  busy.add(which);
  try{
    await run(b,which==="live");
    b.lastCheck=Date.now();b.error=null;
  }catch(e){
    b.error=safeError(e);
    if(which==="live")pilot.failSafe(b,b.error);
    save();
  }finally{busy.delete(which)}
}
function view(){
  const redact=b=>{
    const {account,used,...box}=b;
    return {...box,history:b.history.slice(0,30),events:b.events.slice(0,15)};
  };
  return {version:3,ai:!!keys.ai,binance:!!keys.key,provider:keys.provider,model:keys.model,
    limit:state.limit,usage:ai.meter(state),paper:redact(state.paper),live:redact(state.live),busy:[...busy]};
}
function overview(m){
  const rows=m.rows.map(q=>({id:q.id,name:q.zh,dir:q.dir,tf:q.tf,n:q.n,w:q.w,net:q.net,dd:q.dd,
    active:market.eligible(q,m.price),qualified:Number.isFinite(q.score),end:q.end}));
  const eligible=rows.filter(r=>r.active);
  const c=m.context;
  const local=(c.hot?"波动偏高，自动规则暂停开仓。":eligible.length?eligible.length+" 条信号仍在入场区。":"暂无有效入场信号。")+
    (c.h1*c.h4<0?"1h 与 4h 方向冲突。":"")+
    "近 20 小时范围 "+c.low+" – "+c.high+"，1h EMA20 "+c.ema.toFixed(2)+"。";
  return {symbol:m.symbol,price:m.price,at:m.at,rows,local,context:c};
}
const checkSymbol=s=>requireThat(symbols.includes(s),"当前仅支持 BTC、ETH、SOL、BNB");
const secureString=(s,min,max)=>typeof s==="string"&&s.length>=min&&s.length<=max&&!/\s/.test(s);

async function command(o){
  if(o.cmd==="state")return view();
  if(o.cmd==="keys"){
    requireThat(!state.live.enabled&&!busy.has("live")&&!busy.has("paper"),"请先停止任务或等待本轮结束");
    if(o.kind==="ai"){
      requireThat(!state.paper.enabled,"请先暂停模拟");
      requireThat(Object.hasOwn(ai.providers,o.provider)&&/^[a-zA-Z0-9._-]{1,64}$/.test(o.model)&&
        Number.isInteger(o.limit)&&o.limit>=1&&o.limit<=300,"模型或每日预算不正确");
      requireThat(secureString(o.ai,8,512),"请填写模型密钥");

      Object.assign(keys,{provider:o.provider,model:o.model,ai:o.ai});state.limit=o.limit;
      advisor=ai.createAdvisor(state,save);
    }else{
      requireThat(o.kind==="binance"&&secureString(o.key,12,256)&&secureString(o.secret,12,256),"请填写币安 HMAC 密钥对");
      const account=createHash("sha256").update(o.key).digest("hex");
      requireThat(!state.live.position || state.live.account===account,"未完成订单须使用原密钥对账");
      Object.assign(keys,{key:o.key,secret:o.secret,account});
    }
    save();return view();
  }
  if(o.cmd==="clear"){
    requireThat(!state.live.position&&!state.live.enabled&&!state.paper.enabled&&!busy.size,"请先停止任务并核对未平仓位");
    delete keys.ai;delete keys.key;delete keys.secret;delete keys.account;
    advisor=ai.createAdvisor(state,save);return view();
  }
  if(["market","observe","replay"].includes(o.cmd)){
    checkSymbol(o.symbol);
    const m=await market.snapshot(o.symbol),result=overview(m);
    if(o.cmd==="observe"){
      const rows=m.rows.filter(q=>market.eligible(q,m.price)).slice(0,4);
      let p=[state.live.position,state.paper.position].find(p=>p?.symbol===m.symbol&&!p.pending);
      if(o.manual){
        const {dir,entry,stop,tp,risk,half}=o.manual;
        requireThat([1,-1].includes(dir)&&[entry,stop,tp,risk].every(x=>Number.isFinite(x)&&x>0),"持仓摘要无效");
        p={dir,entry,stop,tp,risk,half:!!half,opened:"manual-"+[dir,entry,stop,tp].join("-")};
      }else if(o.entryOnly)p=null;
      try{result.advice=await ask(m,p?[]:rows,p||null,false,"watch:"+m.symbol+":"+(p?.opened||0));}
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
      const r=m.rows.find(q=>q.id===o.strategy)||m.rows[0];
      result.replay={name:r.zh,stats:m.stats[r.id].trades.slice(-20),count:m.stats[r.id].n};
    }
    return result;
  }
  requireThat(o.which==="paper"||o.which==="live","请选择账户");
  const b=state[o.which],live=o.which==="live";
  if(o.cmd==="stop"){
    pilot.disable(b,"手动暂停，现有保护保留");save();return view();
  }
  requireThat(!busy.has(o.which),"正在处理上一轮，请稍后再试");
  busy.add(o.which);
  const rev=b.revision;
  try{
    if(o.cmd==="unlock"){
      requireThat(b.locked&&!b.position&&o.confirm==="解除熔断","请确认解除熔断");
      b.losses=[];b.locked=false;pilot.disable(b,"已手动解除熔断，仍需重新启动");
    }else if(o.cmd==="settle"&&!live){
      requireThat(b.position,"没有模拟持仓");
      const m=await market.snapshot(b.position.symbol,true);
      pilot.paperExit(b,m.price,"手动模拟平仓");
    }else if(o.cmd==="reconcile"&&live){
      requireThat(b.fault&&keys.key&&o.confirm==="已核对币安","请核对币安持仓、挂单和成交");
      if(b.position){
        const p=b.position;
        if(!p.pending){
          const receipt=await api().reconcile(p);
          if(receipt)pilot.finish(b,receipt);
          else pilot.event(b,"交易所持仓和保护单已核对，继续只读跟踪");
        }else{
          await api().check(p.symbol);
          // An ambiguous write cannot silently clear the loss counter.
          b.position=null;b.locked=true;
          pilot.event(b,"异常单已确认空仓，收益未计入，需人工解除熔断");
        }
      }
      b.fault=null;b.error=null;pilot.disable(b,"核对结束，未授权新交易");
    }else if(o.cmd==="start"||o.cmd==="sample"){
      const c=pilot.settings(o.config,live,!!keys.ai);
      checkSymbol(c.symbol);
      requireThat(!b.position&&!b.locked&&!b.fault&&!b.enabled,"请先停止或处理当前任务");
      const m=await market.snapshot(c.symbol,true);
      requireThat(c.mode!=="fixed"||m.rows.some(q=>q.id===c.strategy),"请选择当前可用策略");
      if(live){
        requireThat(o.cmd==="start" && keys.key && o.confirm==="开启实盘 "+c.symbol,"请输入正确实盘确认文字");
        await api().check(c.symbol);
        b.account=keys.account;
      }
      requireThat(b.revision===rev,"操作已取消");
      if(o.cmd==="sample"){
        requireThat(!live && [1,-1].includes(o.dir),"样例仅限模拟");
        const q=pilot.synthetic(m,o.dir);q.id="手动演练";
        b.config={...c,duration:"once"};b.revision++;
        pilot.paperOpen(b,m,q);
      }else pilot.arm(b,c);
    }else throw Error("无此操作");
    save();return view();
  }finally{busy.delete(o.which)}
}
const types={html:"text/html",js:"text/javascript",css:"text/css"};
const files=new Set(["index.html","style.css","app.js","news.js","engine.js","watch.js","risk.js","trade.js","desk.js","rank.js","okx.js","history-worker.js","vendor/bootstrap-progress.css","studio.html","studio.css","studio.js"]);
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

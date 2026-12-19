const {test}=require("node:test"),assert=require("node:assert/strict");
const {createAdvisor,validate}=require("./advisor.cjs");
const core=require("./pilot.cjs"),mk=require("./market.cjs"),{broker}=require("./broker.cjs");
function fixture(){
 const now=Date.now(), end=now-5000;
 const data=Object.fromEntries(Object.entries(mk.engine.intervals).map(([tf,ms])=>[tf,{bars:Array.from({length:7},()=>({t:Math.floor(now/ms)*ms,o:100,c:100}))}]));
 const q={tf:"1h",id:"mid_rsi",score:60,n:10,w:7,net:8,dd:2,entry:100,sl:98,tp:104,risk:2,signal:true,dir:1,end};
 const m={price:100,at:now,data,symbol:"BTCUSDT",rows:[q],context:{atr:1,hot:false}};
 return {q,m};
}
function setup(mode="fixed"){
 const b=core.box();core.arm(b,{...core.defaults,mode});
 return b;
}
const runner=(m,extra={})=>core.buildRunner({save(){},snapshot:async()=>m,range:async()=>({low:m.price,high:m.price}),...extra});
test("rejects unsafe real modes, missing AI and excessive size",()=>{
 for(const patch of [{mode:"smart"},{mode:"pick"},{amount:501},{risk:11},{symbol:"SOLUSDT"},{duration:"bad"}])
   assert.throws(()=>core.settings({...core.defaults,...patch},true,false));
 assert.throws(()=>core.settings({...core.defaults,mode:"smart"},true,true));
});
test("strategy pool excludes under-sampled, expired, experimental and net losing setups",()=>{
 const {q,m}=fixture();
 assert.ok(Number.isFinite(mk.quality(q)));
 assert.equal(mk.quality({...q,n:4}),-Infinity);
 assert.equal(mk.quality({...q,net:-1}),-Infinity);
 for(const patch of [{expired:true},{experimental:true},{end:0},{signal:false}])assert.equal(mk.eligible({...q,...patch},100),false);
 assert.equal(mk.candidates(m,core.defaults).length,1);
});
test("paper only, one-shot closes net of friction, reused signal cannot reenter",async()=>{
 const {m}=fixture(),b=setup(),run=runner(m);
 await run(b,false);assert.ok(b.position);
 m.price=105;await run(b,false);
 assert.ok(!b.position&&!b.enabled&&b.total>0&&b.total<6);
 core.arm(b,core.defaults);m.price=100;
 await run(b,false);assert.ok(!b.position);
});
test("two losses latch across JSON reload and cannot be bypassed by time",()=>{
 const b=setup();
 for(let i=0;i<2;i++){
   b.positions.push({});core.finish(b,{pnl:-.05,reason:"loss"});
   if(!i)core.arm(b,core.defaults);
 }
 const copy=JSON.parse(JSON.stringify(b));
 assert.equal(copy.locked,true);copy.losses=[0,0];
 assert.throws(()=>core.arm(copy,core.defaults));
});
test("AI smart only paper; explicit filter timeout and veto never fall through",async()=>{
 for(const ask of [async()=>{throw Error("timeout")},async()=>({action:"veto",at:Date.now()})]){
   const {m}=fixture(),b=setup("pick");
   await runner(m,{ask})(b,false);assert.ok(!b.position);
 }
 const {m}=fixture(),b=setup("smart");
 m.rows=[];
 const run=runner(m,{ask:async()=>({action:"short",at:Date.now()})});
 await assert.rejects(run(b,true));await run(b,false);assert.equal(b.position.dir,-1);
});
test("re-checks late decisions and changes to authorization",async()=>{
 for(const stop of [true,false]){
   const {m,q}=fixture(),b=setup("pick");
   const run=runner(m,{ask:async()=>{if(stop)core.disable(b,"stop");else q.expired=true;return {action:"allow",id:q.id,at:Date.now()}}});
   await run(b,false);assert.ok(!b.position);
 }
});
test("expired timer stops entries, maintains existing virtual stop",async()=>{
 const {m}=fixture(),b=setup(),run=runner(m);await run(b,false);
 b.until=Date.now()-1;m.price=97;await run(b,false);
 assert.equal(b.enabled,false);assert.equal(b.count,1);assert.ok(b.total<0);
});
test("AI permissions require profit and two distinct votes; can't reverse",()=>{
 const {m,q}=fixture(),b=setup();
 b.config.manage=true;core.paperOpen(b,m,q);b.position.opened-=360000;
 assert.equal(core.permission(b,m,{action:"half",at:Date.now()}),null);
 m.price=103;const a={action:"half",at:Date.now()};
 assert.equal(core.permission(b,m,a),null);assert.equal(core.permission(b,m,a),null);
 b.position.vote.at-=300000;assert.equal(core.permission(b,m,a),"half");
 b.position.half=true;assert.equal(core.permission(b,m,a),null);
 assert.throws(()=>validate({action:"exit",reason:"sell",watch:""},[],b.position,false));
 assert.throws(()=>validate({action:"allow",id:"other",reason:"x",watch:""},[q],null,false));
});
test("compact model protocol omits account secrets, coalesces requests and ignores legacy daily quotas",async()=>{
 const {q,m}=fixture(),state={limit:1};
 let calls=0;
 const ask=createAdvisor(state,()=>{},async(url,opts)=>{
   calls++;assert.equal(url,"https://api.deepseek.com/chat/completions");
   assert.ok(!opts.body.includes("PRIVATE_KEY"));
   assert.equal(JSON.parse(opts.body).thinking.type,"disabled");
   return {ok:true,json:async()=>({usage:{total_tokens:110},choices:[{message:{content:JSON.stringify({action:"allow",id:q.id,reason:"confirmed",watch:"hold",qty:9999})}}]})};
 });
 const args=[{ai:"PRIVATE_KEY",secret:"PRIVATE_KEY",provider:"deepseek",model:"deepseek-flash"},m,[q],null,false,"paper"];
 const [a]=await Promise.all([ask(...args),ask(...args)]);
 assert.equal(a.qty,undefined);assert.equal(calls,1);assert.equal(state.usage.tokens,110);
 args[5]="watch";await ask(...args);
 assert.equal(state.usage.calls,2);
 state.usage.calls=500;
 args[5]="watch:BTCUSDT:0";await ask(...args);
 assert.equal(state.usage.calls,501);
 args[5]="watch:BTCUSDT:1";await assert.rejects(ask(...args),/刚刚/);
 assert.equal(calls,3);
});
function mockExchange(failure){
 const calls=[];let pos=null;
 const publicGet=async path=>path.endsWith("exchangeInfo")?{symbols:[{symbol:"BTCUSDT",status:"TRADING",contractType:"PERPETUAL",
 filters:[{filterType:"LOT_SIZE",stepSize:".001"},{filterType:"PRICE_FILTER",tickSize:".01"},{filterType:"MIN_NOTIONAL",notional:"5"}]}]}:{price:100,time:Date.now(),serverTime:Date.now()};
 const api=async(method,path,args)=>{
   calls.push({method,path,args});
   if(path.endsWith("dual"))return {dualSidePosition:false};
   if(path.endsWith("symbolConfig"))return [{symbol:"BTCUSDT",marginType:"ISOLATED",leverage:1}];
   if(path.endsWith("positionRisk"))return pos?[pos]:[];
   if(method==="GET")return [];
   if(path==="v1/order"){
     if(failure==="unknown")throw Error("timeout");
     pos={symbol:"BTCUSDT",positionSide:"BOTH",entryPrice:100,positionAmt:args.quantity};
     return {avgPrice:100,status:"FILLED",executedQty:args.quantity};
   }
   if(failure==="guard")throw Error("guard");
   return {clientAlgoId:args.clientAlgoId,algoStatus:"NEW"};
 };
 return {calls,ex:broker(api,publicGet)};
}
test("mock exchange bounded IOC plus two reduce-only protections, no real network",async()=>{
 const {q}=fixture(),{calls,ex}=mockExchange(),p={symbol:"BTCUSDT",dir:1,stop:98,tp:104};
 await ex.enter(p,q,core.defaults,()=>true,()=>{});
 const writes=calls.filter(x=>x.method==="POST").map(x=>x.args);
 assert.equal(writes[0].timeInForce,"IOC");assert.ok(+writes[0].quantity*writes[0].price<=150);
 assert.deepEqual(writes.slice(1).map(x=>x.type),["STOP_MARKET","TAKE_PROFIT_MARKET"]);
 assert.ok(writes.slice(1).every(x=>x.reduceOnly==="true"&&x.side==="SELL"));
});
test("protection failure attempts only risk reduction; timeout never resubmits",async()=>{
 for(const failure of ["unknown","guard"]){
  const {q}=fixture(),{calls,ex}=mockExchange(failure);
  await assert.rejects(ex.enter({symbol:"BTCUSDT",dir:1,stop:98,tp:104},q,core.defaults,()=>true,()=>{}));
  const writes=calls.filter(x=>x.path==="v1/order");
  assert.equal(writes.filter(x=>!x.args.reduceOnly).length,1);
  if(failure==="guard")assert.equal(writes[1].args.reduceOnly,"true");
 }
});

test("radar follows eligible runner-up, never a weak hint",async()=>{
 const {m,q}=fixture();
 m.rows=[{...q,id:"leader",score:100,signal:false},q];
 assert.equal(mk.candidates(m,core.defaults).length,0);
 const b=setup("radar");await runner(m)(b,false);
 assert.equal(b.position.strategy,q.id);
});
test("three trade cap and user-defined loss latches",()=>{
 for(const lossLimit of [0,1.5,11,"2"])assert.throws(()=>core.settings({...core.defaults,lossLimit},false,false));
 for(const lossLimit of [1,3,4]){
  const b=core.box();
  core.arm(b,core.settings({...core.defaults,duration:"three",lossLimit},false,false));
  for(let i=0;i<Math.min(3,lossLimit);i++){
   assert.ok(b.enabled);
   b.positions.push({symbol:"BTCUSDT"});core.finish(b,{pnl:-1,reason:"test"});
  }
  assert.equal(b.enabled,false);
  assert.equal(b.locked,lossLimit<=3);
 }
});

test("review only: local rules enter first and an AI failure or exit suggestion cannot trade",async()=>{
 for(const fail of [true,false]){
  const {m}=fixture(),b=core.box(),config=core.settings({...core.defaults,mode:"radar",review:true},false,true);
  core.arm(b,config);let calls=0,entry;
  const run=runner(m,{ask:async(_m,_rows,p)=>{
    calls++;entry=b.position?.entry;
    if(fail)throw Error("offline");
    return {action:"exit",reason:"test",at:Date.now()};
  }});
  await run(b,false);await run(b,false);
  assert.equal(calls,1);assert.ok(entry);assert.equal(b.position.entry,entry);
  assert.equal(b.position.stop,98);assert.equal(b.position.tp,104);
  assert.throws(()=>core.settings(config,true,true),/杠杆/);
  assert.equal(core.settings({...config,minLeverage:1,maxLeverage:3,leverage:2},true,true).review,false);
  assert.equal(core.settings(config,false,false).review,false);
  assert.equal(core.settings({...config,filter:true},false,true).review,false);
 }
});
test("provider errors back off across channels and recover without resetting counters",async t=>{
 t.mock.timers.enable({apis:["Date"],now:Date.now()});
 const {m,q}=fixture();let calls=0;
 const ask=createAdvisor({},()=>{},async()=>{
  if(++calls<3)return {ok:false,status:429};
  return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({action:"wait",reason:"pause",watch:"close"})}}]})};
 });
 const request=scope=>ask({ai:"mock",provider:"deepseek",model:"test"},m,[q],null,false,scope);
 await assert.rejects(request("paper"),/429/);
 await assert.rejects(request("watch"),/暂时/);
 t.mock.timers.tick(61000);
 await assert.rejects(request("paper"),/429/);
 t.mock.timers.tick(61000);
 await assert.rejects(request("watch"),/暂时/);
 t.mock.timers.tick(60000);
 assert.equal((await request("watch")).action,"wait");assert.equal(calls,3);
});
test("explicit AI filter still blocks entry when provider is offline",async()=>{
 const {m}=fixture(),b=setup("radar");b.config.filter=true;
 await runner(m,{ask:async()=>{throw Error("timeout")}})(b,false);
 assert.ok(!b.position);assert.match(b.note,/AI/);
});
test("human-AI collaboration: edit SL/TP and AI lock prevent unwanted changes",async()=>{
 const {m,q}=fixture(),b=setup("fixed");b.config.manage=true;
 core.paperOpen(b,m,q);
 core.updatePaperLevels(b,97,106,100);
 assert.equal(b.position.stop,97);assert.equal(b.position.tp,106);
 assert.equal(b.position.origStop,98);assert.equal(b.position.origTp,104);
 assert.throws(()=>core.updatePaperLevels(b,101,106,100));
 core.setPositionLock(b,true);
 assert.equal(b.position.aiLocked,true);
 m.price=103;
 let called=false;
 await runner(m,{ask:async()=>{called=true;return {action:"half",at:Date.now()}}})(b,false);
 assert.equal(called,false);
 assert.equal(core.permission(b,m,{action:"half",at:Date.now()}),null);
 core.setPositionLock(b,false);
 assert.equal(b.position.aiLocked,false);
});
test("multi-symbol config validates live restrictions and scans all selected symbols",async()=>{
 const c=core.settings({...core.defaults,symbols:["BTCUSDT","ETHUSDT","SOLUSDT"]},false,false);
 assert.deepEqual(c.symbols,["BTCUSDT","ETHUSDT","SOLUSDT"]);
 assert.equal(c.symbol,"BTCUSDT");
 assert.throws(()=>core.settings({...core.defaults,symbols:["BTCUSDT","SOLUSDT"]},true,false));
 const {m,q}=fixture();
 const ethM={...m,symbol:"ETHUSDT",rows:[{...q,id:"eth_sig",score:90}]};
 const btcM={...m,symbol:"BTCUSDT",rows:[]};
 const b=core.box();core.arm(b,{...core.defaults,mode:"radar",symbols:["BTCUSDT","ETHUSDT"]});
 await core.buildRunner({save(){},snapshot:async s=>s==="ETHUSDT"?ethM:btcM,range:async()=>({low:100,high:100})})(b,false);
 assert.equal(b.position.symbol,"ETHUSDT");
});
test("anti-wick trailing stop protects profit without being too aggressive",()=>{
 const {m,q}=fixture(),b=setup("fixed");
 core.paperOpen(b,m,q);
 const p=b.positions[0];
 // Below 1R: never moves
 m.price=101.5;
 assert.equal(core.applyTrailingStop(b,p,m),false);
 assert.equal(p.stop,98);
 // At >=1R with buffer clearance (buffer = max(1.1*1, 102.2*0.006)=1.1, clearance 0.75*1.1=0.825): moves to BE
 m.price=102.3;
 assert.equal(core.applyTrailingStop(b,p,m),true);
 assert.ok(p.stop>p.entry && p.stop<101);
 // At >=1.5R: progressive trail keeps >= 1.1*ATR buffer below price
 m.price=103.6;
 assert.equal(core.applyTrailingStop(b,p,m),true);
 assert.ok(m.price-p.stop>=1.09);
 // Locked position never trails
 const prev=p.stop;
 core.setPositionLock(b,true,p.id);
 m.price=103.9;
 assert.equal(core.applyTrailingStop(b,p,m),false);
 assert.equal(p.stop,prev);
});
test("multi-position, hedge, scale-in and runtime config update",async()=>{
 const {m,q}=fixture();
 const shortQ={...q,id:"short_sig",dir:-1,entry:100,sl:102,tp:96,score:80};
 m.rows=[q,shortQ];
 const b=core.box();
 core.arm(b,core.settings({...core.defaults,mode:"radar",duration:"always",maxPositions:3,leverage:10,allowHedge:true,allowAdd:true},false,false));
 const run=runner(m);
 await run(b,false);
 assert.equal(b.positions.length,1);
 assert.equal(b.positions[0].leverage,10);
 assert.ok(b.positions[0].margin>0);
 // Second tick opens opposing direction because allowHedge=true
 await run(b,false);
 assert.equal(b.positions.length,2);
 assert.notEqual(b.positions[0].dir,b.positions[1].dir);
 // Manual scale-in recalculates entry, margin and adds
 const longPos=b.positions.find(x=>x.dir===1);
 const prevQty=longPos.qty,prevMargin=longPos.margin;
 m.price=101.5;
 core.paperAdd(b,longPos.id,m,0.5,"测试加仓");
 assert.equal(longPos.adds,1);
 assert.ok(longPos.qty>prevQty && longPos.margin>prevMargin);
 // Runtime config update does not interrupt existing positions
 core.updateRuntimeConfig(b,{symbols:["BTCUSDT","ETHUSDT"],maxPositions:4,trailing:false},false);
 assert.equal(b.positions.length,2);
 assert.equal(b.config.maxPositions,4);
 assert.equal(b.config.trailing,false);
});
test("leverage bounds, total margin/notional hard caps and risk styles",()=>{
 const {m,q}=fixture();
 // Style & leverage resolution
 const cfg={minLeverage:3,maxLeverage:12,leverage:6,riskStyle:"auto"};
 assert.equal(core.resolveLeverage({...cfg,riskStyle:"conservative"},"conservative",undefined,false),3);
 assert.equal(core.resolveLeverage({...cfg,riskStyle:"aggressive"},"aggressive",undefined,false),12);
 assert.equal(core.resolveLeverage(cfg,"normal",50,false),12); // AI leverage clamped to maxLeverage
 assert.equal(core.resolveLeverage(cfg,"normal",1,false),3);   // AI leverage clamped to minLeverage
 assert.equal(core.resolveStyle(cfg,m,1,"aggressive"),"aggressive");
 assert.equal(core.resolveStyle(cfg,{context:{hot:true,h4:1,h1:1}},1,null),"conservative");
 // Hard budget caps on open & scale-in
 const b=core.box();
 core.arm(b,core.settings({...core.defaults,mode:"radar",amount:200,risk:10,minLeverage:2,maxLeverage:10,leverage:5,maxTotalMargin:25,maxTotalNotional:100,riskStyle:"conservative",allowAdd:true},false,false));
 const p=core.paperOpen(b,m,q,{aiLev:20});
 assert.ok(p);
 assert.equal(p.leverage,10); // clamped to maxLeverage=10
 assert.equal(p.style,"conservative");
 const u=core.budgetUsage(b);
 assert.ok(u.usedNotional<=100.01);
 assert.ok(u.usedMargin<=25.01);
 // Tighten total notional cap below current usage: scale-in must throw
 core.updateRuntimeConfig(b,{maxTotalNotional:Math.max(5,Math.floor(u.usedNotional)),riskStyle:"aggressive",minLeverage:4,maxLeverage:15},false);
 assert.equal(b.positions.length,1);
 assert.equal(b.config.riskStyle,"aggressive");
 assert.equal(b.config.minLeverage,4);
 assert.equal(b.config.maxLeverage,15);
 assert.throws(()=>core.paperAdd(b,p.id,m,0.5,"超额加仓"),/上限/);
});
test("local enhancements: time-stop auto-close, auto partial TP, loss cooldown and per-position overrides",async()=>{
 const {m,q}=fixture();
 const b=core.box();
 core.arm(b,core.settings({...core.defaults,mode:"radar",maxHoldMin:60,autoPartialTp:true,cooldownMin:30,duration:"always"},false,false));
 const run=runner(m);
 await run(b,false);
 assert.equal(b.positions.length,1);
 const p=b.positions[0];
 assert.ok(p.holdUntil>Date.now());
 assert.equal(p.autoPartialTp,true);
 // 1R move triggers auto partial TP (50%) + breakeven stop
 const prevQty=p.qty;
 m.price=102.2;
 await run(b,false);
 assert.equal(p.half,true);
 assert.ok(p.qty<prevQty*0.55);
 assert.ok(p.stop>=p.entry);
 // Per-position targeted override changes timer, style and AI lock independently
 core.setPositionOptions(b,{maxHoldMin:120,style:"aggressive",autoPartialTp:false,aiLocked:true},p.id);
 assert.equal(p.maxHoldMin,120);
 assert.equal(p.style,"aggressive");
 assert.equal(p.autoPartialTp,false);
 assert.equal(p.aiLocked,true);
 // Time-stop expiry auto-closes position
 p.holdUntil=Date.now()-1000;
 await run(b,false);
 assert.equal(b.positions.length,0);
 assert.equal(b.history[0].reason,"定时到期 · 浮盈平仓");
 // Loss triggers cooldown and blocks immediate new entry
 const b2=core.box();
 core.arm(b2,core.settings({...core.defaults,mode:"radar",cooldownMin:20,duration:"always"},false,false));
 m.price=100;
 core.paperOpen(b2,m,q);
 core.paperExit(b2,97,"测试止损");
 assert.ok(b2.cooldownUntil>Date.now());
 m.price=100;
 const q2={...q,id:"new_sig",end:Date.now()-1000};
 m.rows=[q2];
 await runner(m)(b2,false);
 assert.equal(b2.positions.length,0);
 assert.match(b2.note,/冷静期/);
});
test("calm exit-on-profit (scratch mode): does not panic-cut in drawdown, exits cleanly on breakeven rebound",async()=>{
 const {m,q}=fixture();
 const b=core.box();
 core.arm(b,core.settings({...core.defaults,mode:"radar",maxHoldMin:60,exitOnProfit:true,duration:"always"},false,false));
 const run=runner(m);
 await run(b,false);
 const p=b.positions[0];
 const origStop=p.stop;
 // Time-stop expires while in drawdown (price=99.2 < entry=100.02): should NOT panic-close!
 m.price=99.2;
 p.holdUntil=Date.now()-1000;
 await run(b,false);
 assert.equal(b.positions.length,1);
 assert.equal(p.scratchMode,true);
 assert.equal(p.stop,origStop);
 assert.ok(p.tp<=core.breakevenExitPrice(p)+1e-6);
 assert.throws(()=>core.paperAdd(b,p.id,m,0.5,"测试"),/回本退出/);
 // Price rebounds to breakeven+fee (100.25): exits cleanly with non-negative PnL
 m.price=100.25;
 await run(b,false);
 assert.equal(b.positions.length,0);
 assert.match(b.history[0].reason,/回本微盈平仓/);
 assert.ok(b.history[0].pnl>=0);
});

test("open positions reserve the remaining one/three trade authorization",async()=>{
 for(const [duration,n] of [["once",1],["three",3]]){
  const {m,q}=fixture(),b=core.box();
  core.arm(b,core.settings({...core.defaults,mode:"radar",duration,allowHedge:true,maxPositions:6,maxTotalNotional:2000,maxTotalMargin:1500},false,false));
  for(let i=0;i<5;i++){m.rows=[{...q,id:"signal_"+i}];await runner(m)(b,false)}
  assert.equal(b.positions.length,n);
  assert.throws(()=>core.finish(b,{pnl:1},"stale"));
  assert.equal(b.positions.length,n);
 }
});
test("circuit breaker keeps existing paper stops active and forbids entries",async()=>{
 const {m,q}=fixture(),b=setup("radar");
 const p=core.paperOpen(b,m,q);b.locked=true;b.enabled=false;
 p.holdUntil=1;
 await runner(m,{range:async()=>({low:97,high:102})})(b,false);
 assert.equal(b.positions.length,0);
 assert.equal(b.history[0].reason,"模拟止损");
 assert.ok(b.locked);
});
test("one offline market cannot block another position's stop",async()=>{
 const {m,q}=fixture(),b=setup("radar");
 const first=core.paperOpen(b,m,q);
 core.paperOpen(b,{...m,symbol:"ETHUSDT"},q);
 await assert.rejects(runner(m,{range:async(_,v)=>({low:v.price,high:v.price}),snapshot:async sym=>{
   if(sym==="BTCUSDT")throw Error("offline");
   return {...m,symbol:sym,price:97};
 }})(b,false),/BTCUSDT/);
 assert.equal(b.positions.length,1);assert.equal(b.positions[0],first);
 assert.equal(b.history[0].symbol,"ETHUSDT");
});
test("mock live order respects total margin and revoked authorization",async()=>{
 const {q}=fixture(),{calls,ex}=mockExchange(),p={symbol:"BTCUSDT",dir:1,stop:98,tp:104};
 await assert.rejects(ex.enter({...p,leverage:2},q,core.defaults,()=>false,()=>{}));
 assert.ok(!calls.some(c=>c.method==="POST"));
 await ex.enter(p,q,{...core.defaults,maxTotalMargin:20},()=>true,()=>{});
 assert.ok(p.margin>0&&p.margin<=20);
});

test("regime detects a trend after a range and ignores the live candle",()=>{
 const bars=Array.from({length:26},(_,i)=>({c:i<=12?100+i%2:100+i-12}));
 const market={"1h":{bars}};
 const r=mk.regime(market,{atr:2});
 assert.equal(r.key,"up");assert.equal(r.previous,"range");assert.ok(r.changed);
 bars.at(-1).c=1;assert.deepEqual(mk.regime(market,{atr:2}),r);
});
test("candidate digest has rule, independent rolling results and no invented win rate",()=>{
 const {m,q}=fixture();
 const make=(n,w,net)=>({n,w,net,dd:2,variants:{split:{n,w,net:net+2,dd:1},supertrend:{n,w,net:net-1,dd:3}}});
 const history={1:{mid_rsi:make(0,0,0)},3:{mid_rsi:make(4,3,2)},7:{mid_rsi:make(9,5,3)}};
 m.regime={key:"up",previous:"range"};
 const row=mk.enrich({...q,rule:["回踩","retest"]},history,m.regime);
 const payload=require("./advisor.cjs").compact(m,[row],null,null,false);
 assert.equal(payload.regime.previous,"range");
 assert.equal(row.fit,"match");assert.equal(row.periods[1].win,null);
 assert.equal(row.periods[3].win,75);assert.equal(row.exits.split[7].net,5);
 assert.equal(payload.candidates[0][5],"回踩");assert.equal(payload.candidates[0][8],null);
 assert.deepEqual(payload.candidates[0][9],[4,75,2,2]);
});
test("AI can pass over the 7d leader and select the fifth active setup; fixed stays pinned",async()=>{
 const {m,q}=fixture();
 m.rows=Array.from({length:5},(_,i)=>({...q,id:i?"r"+i:q.id,score:70-i,fit:i===4?"match":"against"}));
 const b=setup("pick");let seen;
 await runner(m,{ask:async(_,rows)=>{seen=rows.map(x=>x.id);return {action:"allow",id:"r4",reason:"trend",at:Date.now()}}})(b,false);
 assert.equal(seen.length,5);assert.equal(seen[0],"r4");assert.equal(b.position.strategy,"r4");
 const fixed=setup("fixed");
 await runner(m)(fixed,false);assert.equal(fixed.position.strategy,q.id);
 const filtered=setup("fixed");filtered.config.filter=true;
 await runner(m,{ask:async(_,rows)=>{seen=rows.map(x=>x.id);return {action:"allow",id:"r4",at:Date.now()}}})(filtered,false);
 assert.deepEqual(seen,[q.id]);assert.ok(!filtered.position);
});
test("reject stale AI decision after regime change and re-evaluate declined signals only in new regime",async()=>{
 const {m,q}=fixture(),b=setup("pick");
 m.regime={key:"range"};
 const next={...m,regime:{key:"up"}};
 await runner(m,{snapshot:async(_,force)=>force?next:m,ask:async()=>({action:"allow",id:q.id,at:Date.now()})})(b,false);
 assert.ok(!b.position);assert.equal(b.advice,null);
 let calls=0;
 const run=runner(m,{ask:async()=>({action:++calls===1?"veto":"allow",reason:"changed",id:q.id,at:Date.now()})});
 b.lastRequest=0;await run(b,false);b.lastRequest=0;await run(b,false);
 assert.equal(calls,1);assert.ok(!b.position);
 m.regime=next.regime;await run(b,false);assert.equal(calls,2);assert.ok(b.position);
});

test("dynamic TP is directional, bounded, protected and never repeated",()=>{
 for(const dir of [-1,1]){
  const p={entry:100,risk:2,dir,half:true,stop:100+dir*.15,tp:100+dir*4};
  const m={price:100+dir*3.1,context:{h1:dir,h4:dir,atr:1}};
  const v=core.targetAdjustment(p,m);
  assert.equal(v.key,"tpExtended");assert.equal(v.price,100+dir*4.75);
  for(const patch of [{half:false},{aiLocked:true},{scratchMode:true},{tpExtended:true},{stop:100}]){
    assert.equal(core.targetAdjustment({...p,...patch},m),null);
  }
  m.price=100+dir*1.4;m.context.h1=m.context.h4=-dir;
  const reduced=core.targetAdjustment(p,m);
  assert.equal(reduced.key,"tpReduced");assert.ok(dir*(reduced.price-m.price)>0&&dir*(p.tp-reduced.price)>0);
  assert.equal(core.targetAdjustment({...p,tpReduced:true},m),null);
 }
});
test("AI votes are position specific",()=>{
 const {m,q}=fixture(),b=setup();b.config.manage=true;
 const one=core.paperOpen(b,m,q),two=core.paperOpen(b,{...m,symbol:"ETHUSDT"},q);
 m.price=103;const a={action:"half",at:Date.now()};
 assert.equal(core.permission(b,m,a,one),null);one.vote.at-=300000;
 assert.equal(core.permission(b,m,a,two),null);assert.equal(core.permission(b,m,a,one),"half");
});
test("managed simulation actually trims, trails and moves target; no duplicate extension",async()=>{
 const {m,q}=fixture(),b=setup();Object.assign(b.config,{dynamicTp:true,autoPartialTp:true,trailing:true,allowAdd:false});
 const p=core.paperOpen(b,m,q),run=runner(m);
 m.context.h1=m.context.h4=1;m.price=103.3;
 await run(b,false);
 assert.ok(p.half&&p.tpExtended&&p.tp>q.tp&&p.stop>p.entry);
 const tp=p.tp;await run(b,false);assert.equal(p.tp,tp);
 m.price=tp+.1;await run(b,false);assert.equal(b.position,null);assert.ok(b.total>0);
});

test("stopping a managed task leaves hard exits but no further automated adjustments",async()=>{
 const {m,q}=fixture(),b=setup();
 Object.assign(b.config,{manage:true,dynamicTp:true,autoPartialTp:true});
 const p=core.paperOpen(b,m,q);p.holdUntil=1;
 core.disable(b,"stop");m.price=103.5;
 await runner(m)(b,false);assert.equal(b.position,p);assert.equal(p.stop,q.sl);assert.equal(p.tp,q.tp);assert.ok(!p.half);
 m.price=97;await runner(m)(b,false);assert.equal(b.position,null);
});
test("live adapter keeps stronger locked stop when replacing protection after trim",async()=>{
 const {q}=fixture(),{ex,calls}=mockExchange(),p={symbol:"BTCUSDT",dir:1,stop:98,tp:104};
 await ex.enter(p,q,core.defaults,()=>true,()=>{});
 p.stop=101;
 await ex.intervene(p,"half",()=>{});
 assert.equal(p.stop,101);
 assert.equal(+calls.filter(c=>c.args?.type==="STOP_MARKET"&&c.method==="POST").at(-1).args.triggerPrice,101);
});

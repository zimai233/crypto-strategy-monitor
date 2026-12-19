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
   b.position={};core.finish(b,{pnl:-.05,reason:"loss"});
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
 b.vote.at-=300000;assert.equal(core.permission(b,m,a),"half");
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
   b.position={symbol:"BTCUSDT"};core.finish(b,{pnl:-1,reason:"test"});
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
  assert.equal(core.settings(config,true,true).review,false);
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

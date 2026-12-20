
const {test}=require("node:test"),assert=require("node:assert/strict");
const pilot=require("./pilot.cjs"),market=require("./market.cjs"),validation=require("./validation.cjs");
const {tradingBudget}=require("./limits.js");
const {compact,protocol}=require("./advisor.cjs");
const symbol="BTCUSDT";
function setup(horizon="fast",live=true){
  const b=pilot.box(),now=Date.now();
  const c=pilot.settings({...pilot.defaults,symbols:[symbol],mode:"pick",strategy:"mid_rsi",duration:"always",horizon,
    minLeverage:1,maxLeverage:3,leverage:2,simpleBudget:true,maxTotalMargin:70,lossBudget:3},live,true);
  pilot.arm(b,c);
  const q={id:"short_aligned",zh:"短线回踩",dir:1,tf:"15m",signal:true,entry:100,end:now-1000,risk:2,sl:98,tp:104,score:10,n:6,net:2};
  const long={...q,id:"mid_aligned",tf:"1h",score:99};
  const m={at:now,symbol,context:{h1:1,h4:1,atr:1,hot:false},price:100,rows:[q,long],regime:{key:"up",eff:.72},
    data:Object.fromEntries(Object.entries(market.engine.intervals).map(([tf,ms])=>[tf,{bars:[{t:Math.floor(now/ms)*ms}]}]))};
  const report={end:validation.midnight(now),symbol,rows:m.rows.map(x=>({id:x.id,tf:x.tf,horizon:validation.bucket(x.tf),phase:"up",
    score:55,pass:true,dd:4,win:60,n:50,net:15,periods:[{n:16,net:4},{n:16,net:5},{n:18,net:6}]}))};
  const calls={ask:0,enter:0};
  const run=(override={})=>pilot.buildRunner({
    save(){},screen:()=>report,snapshot:async()=>m,range:async()=>({low:100,high:100}),
    ask:async(_,rows)=>{calls.ask++;return {action:"allow",id:rows[0].id,reason:"test",at:Date.now()}},
    api:()=>({enter:async(p,r,c,valid,persist)=>{
      assert.ok(valid());calls.enter++;persist();persist();
      Object.assign(p,{qty:1,entry:100,margin:50,opened:Date.now(),step:1});
      persist();persist();return true;
    }}),...override})(b,live);
  return {b,m,q,long,report,run,calls};
}
test("BTC short and swing routes only admit selected phase and period before model and after approval",async()=>{
 for(const h of ["fast","swing"]){
  const {b,m,report,run,calls}=setup(h);
  await run();
  assert.equal(b.position.strategy,h==="fast"?"short_aligned":"mid_aligned");
  assert.equal(b.position.maxHoldMin,h==="fast"?480:4320);
  assert.equal(b.positions.length,1);
  assert.equal(calls.enter,1);assert.equal(calls.ask,1);
  assert.equal(pilot.budgetUsage(b).usedMargin,50);
  assert.match(b.routeLog[0].text,/上涨历史/);
  const {b:next,m:current,run:again,calls:attempt}=setup(h);
  await again({snapshot:async(_,force)=>force?{...current,regime:{key:"range"}}:current});
  assert.ok(!next.position);assert.equal(attempt.enter,0);
 }
});
test("expired, empty, unprofitable, wrong-symbol, wrong-regime and incomplete evidence block paid calls and orders",async()=>{
 for(const patch of [r=>r.end--,r=>r.rows=[],r=>r.symbol="ETHUSDT",r=>r.rows[0].pass=false,r=>r.rows[0].phase="down",r=>delete r.rows]){
  const {run,calls,report}=setup();patch(report);await run();assert.deepEqual(calls,{ask:0,enter:0});
 }
});
test("BTC switching never uses the prior regime score and records a pause on direction conflict",async()=>{
 const {m,report,run,b,calls}=setup();
 m.context.h4=-1;await run();assert.equal(calls.ask,0);assert.match(b.note,/冲突/);
 m.context.h4=1;m.regime.key="range";await run();assert.equal(calls.ask,0);
 report.rows[0].phase="range";await run();assert.equal(calls.enter,1);
 assert.ok(b.routeLog.some(x=>x.text.includes("上涨 → 震荡")));
});
test("repeated saves during an unconfirmed fill never duplicate the order or its budget",async()=>{
 const {b,run}=setup();
 await assert.rejects(run({api:()=>({enter:async(p,q,c,valid,save)=>{p.client="test";save();save();throw Error("timeout")}})}),/timeout/);
 assert.equal(b.positions.length,1);
 b.positions.push(b.position);await assert.rejects(run(),/重复持仓/);
});
test("new real authorizations require BTC perpetual, reject invalid amounts and live increases",()=>{
 for(const v of [0,"",NaN,501,-1,Infinity])assert.throws(()=>tradingBudget(v,3,true));
 assert.throws(()=>tradingBudget(100,4,true));assert.throws(()=>tradingBudget(50,2,true,51));
 assert.throws(()=>pilot.settings({...pilot.defaults,symbols:["ETHUSDT"],maxLeverage:3},true,true),/BTCUSDT/);
 const {b}=setup();assert.throws(()=>pilot.updateRuntimeConfig(b,{maxTotalMargin:90},true),/提高/);
 assert.equal(b.config.maxTotalMargin,70);
});
test("session losses cannot be replenished by profitable trades; next authorization is separate",()=>{
 const {b}=setup();const c=b.config;
 for(const pnl of [-1.5,4,-1.5]){b.positions.push({id:"test",symbol});pilot.finish(b,{pnl,reason:"test"},"test")}
 assert.equal(b.enabled,false);assert.equal(b.sessionLoss,3);
 pilot.arm(b,c);assert.equal(b.sessionLoss,0);
});
test("risk sent to broker cannot use more than remaining loss allowance",async()=>{
 const {b,run}=setup();b.sessionLoss=2.5;
 await run({api:()=>({enter:async(p,q,c)=>{assert.equal(c.risk,.5);return false}})});
 assert.equal(b.positions.length,0);
});
test("indivisible live quantity does not attempt a partial reduction",async()=>{
 const {b,m,run}=setup();await run();
 Object.assign(b.position,{autoPartialTp:true,trailing:false,step:1,minQty:1,qty:1});
 m.price=103;
 await run({api:()=>({reconcile:async()=>null,intervene:async()=>assert.fail("half")})});
 assert.equal(b.position.qty,1);
});
test("phase screen needs all three windows, tolerates no loss stage or dependence on one winner",()=>{
 const row={id:"x",horizon:"fast",periods:[1,2,3].map(net=>({net,w:7,n:12})),best:1,dd:2};
 assert.ok(validation.evaluate(row).pass);
 assert.ok(!validation.evaluate({...row,best:7}).pass);
 assert.ok(!validation.evaluate({...row,dd:9}).pass);
 row.periods[1].net=-.1;assert.ok(!validation.evaluate(row).pass);
 row.periods[1].net=4;row.periods[1].n=11;assert.ok(!validation.evaluate(row).pass);
});
test("holdout never learns from the test window or from an unsettled pre-cutoff signal",()=>{
 const t=Array.from({length:6},(_,i)=>({horizon:"fast",phase:"up",id:"a",at:i,end:i+1,r:1}));
 for(let i=0;i<10;i++)t.push({horizon:"fast",phase:"up",id:"b",at:8,end:12,r:25});
 t.push({horizon:"fast",phase:"up",id:"a",at:11,end:14,r:-1});
 const held=validation.holdout(t,10,"fast");assert.equal(held.choices.up,"a");assert.equal(held.rotate.net,-1);
});
test("AI receives phase-specific results and no balances or secrets",()=>{
 const {m,b,report}=setup();
 const rows=market.candidates(m,b.config,[],null,report);
 const [,data]=protocol(compact(m,rows,null,null,false,{horizon:"fast",remainingMargin:7777}));
 assert.equal(data.limits.horizon,"fast");assert.deepEqual(data.stress60d,[["short_aligned",50,60,4,[16,4],[16,5],[18,6]]]);
 assert.equal(data.limits.remainingMargin,undefined);
});

test("breakout evidence shows the actual closed prices and original boundary; a return invalidates it",()=>{
  for(const dir of [1,-1]){
    const bars=Array.from({length:15},()=>({c:100,h:101,l:99}));
    const data={"1h":{bars:Array.from({length:26},(_,i)=>({c:100+i%2}))},"15m":{bars}};
    const context={atr:2,h1:dir,h4:dir};
    bars.at(-3).c=100+1.2*dir;bars.at(-2).c=100+2*dir;
    const r=market.regime(data,context);
    assert.deepEqual(r.breakout,{dir,level:100+dir,closes:[100+1.2*dir,100+2*dir],held:2});
    assert.ok(market.routeState({context,regime:r}).detail.includes(String(100+dir)));
    bars.at(-1).c=100;bars.push({c:100});
    assert.equal(market.regime(data,context).key,"range");
    assert.equal(market.regime(data,context).breakout,undefined);
  }
});
test("verified routing never falls back to unscreened rules during report refresh",()=>{
  const {m,b}=setup();
  for(const report of [null,{symbol,running:true},{symbol,error:"unavailable"}])
    assert.deepEqual(market.candidates(m,b.config,[],null,report),[]);
});

test("live BTC kline read retries one network timeout only and never retries HTTP rejection",async()=>{
  const calls=[];
  const retried=await market.liveBars(symbol,"1h",450,async(path)=>{
    calls.push(path);
    if(calls.length===1)throw new DOMException("slow","TimeoutError");
    return [1];
  });
  assert.deepEqual(retried,[1]);
  assert.deepEqual(calls,Array(2).fill("/fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=450"));
  for(const err of [new TypeError("fetch failed"),Error("币安行情 HTTP 429"),Error("币安行情 HTTP 451")]){
    let count=0;
    await assert.rejects(market.liveBars(symbol,"4h",300,async()=>{count++;throw err}),err);
    assert.equal(count,err instanceof TypeError?2:1);
  }
});

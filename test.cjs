// Run with node --test test.cjs. No exchange or network required.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ctx = {};
vm.runInNewContext(
  ["engine.js", "risk.js"]
    .map((x) => fs.readFileSync(__dirname + "/" + x, "utf8"))
    .join("\n"),
  ctx,
);
const {
  adjustOrder,
  exposure,
  trimToBudget,
  sizePlan,
  indicators,
  scan,
  backtest,
  planFor,
} = ctx;
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-7, x + " != " + y);
for (const d of [1, -1]) {
  const o = {
    dir: d === 1 ? "LONG" : "SHORT",
    entry: 100,
    qty: 2,
    sl: 100 - d * 10,
    origSl: 100 - d * 10,
    tp2: 100 + d * 30,
    lev: 2,
  };
  test(o.dir + " weighted fills and fixed initial risk", () => {
    const a = adjustOrder(o, "roll", 100 + 6 * d, 0.5);
    near(a.entry, 100 + 2 * d);
    near(a.qty, 3);
    near(a.budget, 20);
    near(exposure(a, 100 + d * 6).total, 12);
    const b = adjustOrder(a, "cut", 100 + 12 * d, 0.5);
    near(b.qty, 1.5);
    near(b.realized, 15);
    near(exposure(b, 100 + 18 * d).total, 39);
    near(exposure(b, 100 + 12 * d).total, exposure(a, 100 + 12 * d).total);
    assert.throws(() => adjustOrder(o, "cut", 100, 1));
  });
  test(
    o.dir +
      " trim after widening stop preserves loss limit even on losing fills",
    () => {
      const sl = 100 - d * 20,
        fill = 100 - 5 * d;
      const fraction = trimToBudget(o, fill, sl);
      near(fraction, 2 / 3);
      const b = adjustOrder(o, "cut", fill, fraction, sl);
      near(exposure(b, sl).stop, -20);
      assert.equal(trimToBudget(o, 100 - 12 * d, sl), null);
    },
  );
  test(o.dir + " leverage bounds and fees", () => {
    const params = {
      equity: 1000,
      riskPct: 1,
      margin: 100,
      cap: 3,
      cost: 0.1,
      entry: 100,
      sl: 100 - d,
      tp: 100 + 2 * d,
      dir: d,
    };
    const v = sizePlan(params);
    assert.equal(v.lev, 3);
    near(v.margin, 100);
    near(v.loss, 3.3);
    assert.equal(sizePlan({ ...params, sl: 100 + d }), null);
    assert.equal(sizePlan({ ...params, margin: 1100 }), null);
    const capped = sizePlan({ ...params, riskPct: 10, margin: 10, cap: 100 });
    assert.ok(capped.loss <= capped.margin * 0.25);
  });
  test(
    o.dir + " stop and target take precedence over trend and volatility",
    () => {
      const m = { context: { atr: 3, h1: -d, h4: -d, hot: true }, price: o.sl };
      assert.equal(planFor(o, m, { dir: -d }).state, "stop");
      assert.equal(
        planFor(o, { ...m, price: o.tp2 }, { dir: -d }).state,
        "target",
      );
    },
  );
}
test("all strategies use closed child and parent candles only", () => {
  const data = {},
    end = 3600000 * 2000;
  for (const [k, ms, n] of [
    ["1h", 3600000, 450],
    ["4h", 14400000, 300],
    ["15m", 900000, 900],
  ]) {
    data[k] = indicators(
      Array.from({ length: n }, (_, i) => {
        const c = 100 + Math.sin(i * 0.38) * 2;
        return {
          t: end - (n - 1 - i) * ms,
          c,
          o: c - 0.3,
          h: c + 0.4,
          l: c - 0.5,
          v: 5 + (i % 13),
        };
      }),
    );
  }
  const run = () =>
    ["1h", "15m"].flatMap((tf) => scan(data, tf, data[tf].bars.length - 2));
  const rows = run(),
    before = backtest(data);
  assert.equal(new Set(rows.map((q) => q.id)).size, 26);
  assert.equal(Object.keys(before).length, 26);
  assert.equal(rows.filter(q=>q.experimental).length,6);
  for (const [k, a] of Object.entries(data)) {
    a.bars.at(-1).c = 9999;
    data[k] = indicators(a.bars);
  }
  assert.deepEqual(run(), rows);
  assert.deepEqual(backtest(data), before);
});

for (const d of [1, -1]) {
  test("Prior alerts before final touch " + d, () => {
    const o = {
      dir: d === 1 ? "LONG" : "SHORT",
      entry: 100,
      sl: 100 - d * 6,
      tp2: 100 + d * 10,
    };
    for (const [distance, stage] of [
      [0, 0],
      [5.99, 0],
      [6, 1],
      [8.5, 2],
      [10, 0],
      [11, 0],
    ]) {
      const v = ctx.profitProgress(o, 100 + d * distance);
      assert.equal(v.stage, stage);
      near(v.remaining, 10 - distance);
    }
    assert.equal(ctx.profitProgress(o, 100 + d * 5, 40, 50).stage, 2);
  });
}

for (const d of [1, -1]) {
  const pos = () => ({
    dir: d,
    entry: 100,
    risk: 2,
    sl: 100 - 2 * d,
    tp: 100 + 4 * d,
    mode: "split",
  });
  const candle = (favorable, adverse) => ({
    h: 100 + (d > 0 ? favorable : adverse),
    l: 100 - (d > 0 ? adverse : favorable),
    c: 100 + d,
  });
  const bar = { end: 100, stDir: d, stLine: 100 + d * 0.5 };
  test("Scale-out and buffered stop " + d, () => {
    const p = pos(),
      options = { closePct: 40, beBufferPct: 0.1 };
    assert.equal(ctx.settle(p, candle(2.2, 0.5), bar, options), null);
    near(p.stop, 100 + d * 0.1);
    const outcome = ctx.settle(p, candle(1, 0), bar, options);
    assert.equal(outcome.reason, "be");
    near(outcome.result, 0.4 + 0.6 * 0.05 - 0.05);
    near(ctx.settle(pos(), candle(4.5, 0.3), bar, options).result, 1.55);
    assert.equal(ctx.settle(pos(), candle(5, 3), bar, options).reason, "sl");
  });
  test("Supertrend tracks without fixed target " + d, () => {
    const p = { ...pos(), mode: "supertrend" };
    assert.equal(ctx.settle(p, candle(5, 1), bar), null);
    near(p.stop, bar.stLine);
    assert.equal(ctx.settle(p, candle(1, 1), bar).reason, "trail");
    const other = { ...pos(), mode: "supertrend" };
    assert.equal(
      ctx.settle(other, candle(1, 0.5), { ...bar, stDir: -d }).reason,
      "flip",
    );
  });
}
test("15 original strategy identities and exit methods", () => {
  const originals = vm.runInNewContext("originalStrategies", ctx);
  assert.equal(Object.keys(originals).length, 15);
  assert.equal(originals.gold_pit.mode, "split");
  assert.equal(originals.ema9_21_cross.mode, "supertrend");
  assert.equal(originals.turtle_donchian.mode, "fixed");
});

test("exit variants keep independent positions and explain zero closes", () => {
  const q = { signal:true, dir:1, entry:100, sl:99, risk:1, tp:102,
    mult:2, stDir:1, stLine:99, end:1 };
  const variants = {};
  for (const mode of ctx.exitModes(q)) {
    const s = variants[mode] = { n:0, net:0, w:0, peak:0, dd:0 };
    ctx.advanceTrade(s,q,{}, {},mode);
    ctx.advanceTrade(s,q,{l:99.5,h:102}, {},mode);
  }
  assert.equal(variants.fixed.net,1.9);
  assert.equal(variants.split.net,1.4);
  assert.equal(variants.supertrend.n,0);
  assert.ok(variants.supertrend.pos);
  const ui = {document:{addEventListener(){}},t:zh=>zh,num:x=>x};
  vm.runInNewContext(fs.readFileSync(__dirname+"/rank.js","utf8"),ui);
  const summary = ui.exitSummary(q,{...variants.supertrend, variants});
  assert.match(summary,/持仓中/);
  assert.match(summary,/固定 2R/);
  assert.match(ui.exitSummary(q,{filtered:2,variants:{}}),/风险过滤 2/);
  assert.match(ui.exitSummary(q,{variants:{}}),/未触发/);
});

test("entry distance and action priorities in both directions",()=>{
  const ui = {t:z=>z,num:String,detail:(a,b)=>a+b,gap:(q,m)=>Math.abs(q.level-m.price)/m.price,
    prefs:()=>({closePct:50,rollPct:20}), mainHit:o=>o.hit, isLead:()=>false,
    boundaries:o=>o.first?[["first",o.first]]:[]};
  const readFile = file=>fs.readFileSync(__dirname+"/"+file,"utf8");
  const app = readFile("app.js");
  vm.runInNewContext([readFile("risk.js"),readFile("trade.js"),app.slice(app.indexOf("function entryDistance"))].join("\n"),ui);
  const scale=ui.progressWidget("TP",65.56,"totalTarget",[60,85]);
  assert.match(scale,/role="progressbar".*aria-valuenow="65.5".*width:65.5%.*left:60%.*left:85%/);
  assert.doesNotMatch(ui.progressWidget("TP",null,"totalTarget"),/role="progressbar"/);
  assert.match(ui.entryDistance({level:99.5},{price:100}),/下方 0.5.*aria-valuenow="50"/);
  for(const d of [1,-1]){
    const o={dir:d===1?"LONG":"SHORT",entry:100,sl:100-d,first:100+d,tp2:100+4*d};
    const m={price:100,context:{ema:100+1.5*d,atr:1}};
    const view=(state="watch",roll=false)=>ui.actionGuide(o,m,0,true,state,{aligned:true,roll},"");
    assert.doesNotMatch(view(),/data-do=/);
    assert.match(view("stop"),/data-do="end"/);
    assert.match(view("trail"),/data-do="trail"/);
    assert.match(view("volatile"),/data-do="protect"/);
    assert.match(view(),/分批止盈.*还差 .*1 USDT.*50%/);
    m.price=100-d*.5;
    assert.match(view(),/aria-valuenow="0"/);
    m.price=100+d*.75;
    assert.match(view(),/aria-valuenow="75"/);
    m.price=100+d*.99999;
    assert.match(view(),/aria-valuenow="99.9"/);
    m.price=o.first;
    assert.match(view(),/已触价.*aria-valuenow="100"/);
    assert.match(view("trail",true),/分批止盈价已触及/);
    assert.doesNotMatch(view("trail",true),/data-do="roll"/);
    m.price=100;
    o.hit={kind:"first"};
    assert.match(view(),/避免重复减仓/);
    assert.match(view(),/已触价.*aria-valuenow="100"/);
    delete o.hit;
    delete o.first;
    m.price=100+d;
    assert.match(view(),/核对目标成交.*aria-valuenow="25"/);
    assert.match(view("target"),/aria-valuenow="100"/);
    assert.match(view("trail",true),/预览滚仓 20%/);
    assert.doesNotMatch(view("stop"),/预览滚仓|下一步/);
  }
});

test("order swipe follows UID across symbols and ignores vertical scroll",()=>{
  const handlers = {};
  const ui = {page:"home",sym:"BTC",activeId:"a",
    orders:[{uid:"a",sym:"BTC"},{uid:"b",sym:"BTC"},{uid:"c",sym:"ETH"}],
    document:{addEventListener:(k,f)=>handlers[k]=f},
    window:{scrollBy(){}},matchMedia:()=>({matches:true}),render(){},
    $:sel=>sel==="#focus"?{getBoundingClientRect:()=>({top:100})}:null};
  const src=fs.readFileSync(__dirname+"/watch.js","utf8");
  vm.runInNewContext(src.slice(src.indexOf("function currentOrder"),src.indexOf("function chooseOrder"))+src.slice(src.indexOf("function orderPager")),ui);
  const swipe=(x,y)=>{
    handlers.touchstart({touches:[{clientX:150,clientY:100}],target:{closest:s=>s.includes("#focus")}});
    handlers.touchend({touches:[],changedTouches:[{clientX:x,clientY:y}]});
  };
  swipe(80,260);
  assert.equal(ui.activeId,"a");
  swipe(60,105);
  assert.equal(ui.activeId,"b");
  swipe(60,105);
  assert.equal(ui.sym,"ETH");
  ui.stepOrder(1);
  assert.equal(ui.activeId,"a");
  ui.stepOrder(-1);
  assert.equal(ui.activeId,"c");
});

test("trial and losing signals never replace the automatic default",()=>{
  const ui={document:{addEventListener(){}}};
  vm.runInNewContext(fs.readFileSync(__dirname+"/rank.js","utf8"),ui);
  const m={data:{},rows:[{id:"trial",experimental:true},{id:"base"}],
    stats:{trial:{net:100,n:10,w:10,dd:0},base:{net:-1,n:10,w:4,dd:2}}};
  assert.equal(ui.bestCompositeStrat(m,"ETHUSDT"),null);
  m.stats.base.net=2;
  assert.equal(ui.bestCompositeStrat(m,"ETHUSDT"),"base");
});

test("margin scales profit, risk and existing partial exits in both directions",()=>{
  for(const d of [1,-1]){
    const o={entry:2000,sl:2000-d*20,lev:5,dir:d===1?"LONG":"SHORT"};
    const a=ctx.withMargin(o,100);
    near(a.qty,.25);
    near(exposure(a,2000+d*40).total,10);
    near(exposure(a,o.sl).total,-5);
    const old={...o,qty:.5,margin:400,realized:20,budget:20,steps:[{qty:1,stop:-20}]};
    const b=ctx.withMargin(old,100);
    near(exposure(b,2000+d*40).total,10);
    near(b.steps[0].stop,-5);
    near(old.steps[0].stop,-20);
  }
});

test("radar uses magnitude for radius and sign for direction",()=>{
  const ui={t:z=>z,skipFactors:new Set()};
  const src=fs.readFileSync(__dirname+"/desk.js","utf8");
  vm.runInNewContext(src.slice(src.indexOf("function factorRadar")),ui);
  const plot=v=>ui.factorRadar(Array.from({length:8},()=>["","",v,1]));
  const points=v=>plot(v).match(/<circle [^>]*? r="4"/g);
  assert.deepEqual(points(-.8),points(.8));
  assert.match(plot(-.8),/空 80%/);
  assert.match(plot(.8),/多 80%/);
  assert.match(plot(-1),/cy="32"/);
  assert.doesNotMatch(plot(0),/<circle/);
  assert.doesNotMatch(plot(NaN),/中性|NaN/);
});

for(const d of [1,-1]) {
  test("manual adjustments refresh levels and prevent repeat actions "+d,()=>{
    const w={hits:[{kind:"first"},{kind:"early"},{kind:"stop"}],stage:1,armed:{}};
    const o={uid:"x",dir:d>0?"LONG":"SHORT",sym:"ETH",entry:100,qty:1,lev:5,
      sl:100-2*d,tp2:100+10*d,budget:2,first:100+2*d};
    const ui={direction:vm.runInNewContext('direction',ctx),watches:new Map([["x",w]]),save(){},watchKey:()=>"",isLead:h=>h.kind==="early"};
    const src=fs.readFileSync(__dirname+"/watch.js","utf8");
    vm.runInNewContext(src.slice(src.indexOf("const watch ="),src.indexOf("async function recover"))+
      "\nthis.levels=boundaries;this.pendingHits=pending;",ui);
    const cut=adjustOrder(o,"cut",100+d,0.5);
    ui.renewWatch(o,cut,"cut");
    assert.ok(cut.trimmed);
    assert.equal(ui.levels(cut).some(([k])=>k==="first"),false);
    assert.equal(ui.pendingHits(cut).length,1);
    assert.equal(ui.pendingHits(cut)[0].kind,"stop");
    near(exposure(cut,100+d).realized,.5);
    const rolled=adjustOrder(o,"roll",100+6*d,1);
    ui.renewWatch(o,rolled,"roll");
    near(rolled.entry,100+3*d);
    near(ui.levels(rolled).find(([k])=>k==="first")[1],100+4*d);
    assert.equal(w.stage,0);
    assert.equal(w.pauseRoll,true);
    const m={price:100+2*d,context:{atr:2,ema:100+2*d,h1:d,h4:d,hot:false}};
    assert.equal(planFor(o,m,{dir:d}).roll,true);
    assert.equal(planFor(o,m,{dir:d},w.pauseRoll).roll,false);
    const secured=adjustOrder(o,"protect",m.price,0,100,100+d*9);
    const plan=planFor(secured,m,{dir:d},true);
    assert.equal(plan.protectedStop,true);
    assert.equal(plan.state,"watch");
    assert.equal(planFor(secured,{...m,price:100},{dir:d}).state,"stop");
    assert.equal(planFor(secured,{...m,price:secured.tp2},{dir:d}).state,"target");
  });
}

test("all open orders have distinct detail and management controls",()=>{
const orders=["BTC","ETH","BTC","ETH"].map((sym,i)=>({sym,uid:"ABCD"+i,lev:10,entry:2000,sl:1980,tp2:2100,absolute:true}));
const ui={orders,market:{BTC:{price:2010},ETH:{price:2020}},page:"home",t:z=>z,fresh:()=>true,position:o=>({roi:10,plan:{},state:"watch",x:{total:10}}),mainHit:o=>o===orders[1]?{level:2020}:null,hitText:()=>"分批止盈价已触及",num:String,pct:v=>"+"+v+"%",tone:()=>"up",signedProfit:()=>"+10 USDT",identity:o=>o.sym+" 多单 #"+o.uid,tierLabel:()=>"轻仓",statusNames:()=>({watch:"持有观察"}),metric:(a,b)=>"<div><small>"+a+"</small><b>"+b+"</b></div>",button:(k,i,label)=>'<button class="outline" data-do="'+k+'" data-id="'+i+'">'+label+'</button>'};
const src=fs.readFileSync(__dirname+"/watch.js","utf8");
vm.runInNewContext(src.slice(src.indexOf("function orderGrid")),ui);
const cards=ui.orderGrid(orders[0]);
  assert.equal(cards.match(/<article /g).length,orders.length);
  for(const [i,o] of orders.entries()){
    const card=cards.split("<article ")[i+1];
    assert.ok(card.includes(o.uid));
    for(const action of ["orderManage","orderDetail"])
      assert.ok(card.includes('data-do="'+action+'" data-id="'+i+'"'));
  }
  ui.fresh=()=>false;
  const paused=ui.orderGrid(orders[0]);
  assert.ok(paused.includes("行情暂停"));
  assert.ok(!paused.includes("+10 USDT"));
});

test("live touches, counter breaks, refresh and expired signals stay distinct",()=>{
  const src=fs.readFileSync(__dirname+"/app.js","utf8");
  const ui={t:z=>z,num:String,fresh:m=>m.fresh,current:m=>m.current};
  vm.runInNewContext(src.slice(src.indexOf("const valid ="),src.indexOf("const signalText"))+
    "this.isValid=valid;"+src.slice(src.indexOf("function refreshEntry")),ui);
  for (const d of [1,-1]) {
    const live={t:20,h:100,l:100};
    const bars=Array.from({length:20},(_,t)=>({t,h:102,l:98})).concat(live);
    const m={ready:true,current:true,fresh:true,price:100,data:{"1h":{bars}}};
    const q={id:"mid_rsi",tf:"1h",dir:d,entry:100,risk:8,end:20,level:100-d};
    ui.refreshEntry(q,m);
    assert.equal(ui.entryNote(q,m),null);
    live[d>0?"l":"h"]=100-d;
    ui.refreshEntry(q,m);
    assert.equal(q.touched,true);
    assert.match(ui.entryNote(q,m).title,/回撤/);
    live[d>0?"l":"h"]=100-3*d;
    const confirmed={...q,signal:true};
    ui.refreshEntry(confirmed,m);
    assert.equal(confirmed.counterLevel,100-2*d);
    assert.equal(ui.isValid(confirmed,m),false);
    const freshRow={...q,signal:true};
    ui.refreshEntry(freshRow,m);
    assert.equal(ui.isValid(freshRow,m),false);
    const channel={...q,id:"breakout",touched:false};
    m.price=100+3*d;
    ui.refreshEntry(channel,m);
    assert.equal(channel.level,100+2*d);
    assert.match(ui.entryNote(channel,m).title,/未收盘/);
    m.price=100;
    ui.refreshEntry(channel,m);
    assert.match(ui.entryNote(channel,m).title,/回撤/);
    const old={...channel,signal:true};
    assert.equal(ui.isValid(old,m),true);
    m.current=false;
    assert.equal(ui.isValid(old,m),false);
    m.current=true;
    m.price=100+4*d;
    ui.refreshEntry(old,m);
    m.price=100;
    ui.refreshEntry(old,m);
    assert.equal(ui.isValid(old,m),false);
  }
});

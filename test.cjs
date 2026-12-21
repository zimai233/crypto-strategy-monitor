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
    ["4h","1h", "15m"].flatMap((tf) => scan(data, tf, data[tf].bars.length - 2));
  const rows = run(),
    before = backtest(data);
  assert.equal(new Set(rows.map((q) => q.id)).size, 37);
  assert.equal(Object.keys(before).length, 37);
  const slow = rows.filter(q=>q.tf==="4h");
  assert.equal(slow.length,4);
  assert.ok(slow.every(q=>q.end===end && q.id==="h4_"+q.baseId));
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
    watch:()=>({}),prefs:()=>({closePct:50,rollPct:20}), mainHit:o=>o.hit, isLead:()=>false,
    boundaries:o=>o.first?[["first",o.first]]:[]};
  const readFile = file=>fs.readFileSync(__dirname+"/"+file,"utf8");
  const app = readFile("app.js");
  vm.runInNewContext([readFile("risk.js"),readFile("trade.js"),app.slice(app.indexOf("function entryDistance"))].join("\n"),ui);
  const scale=ui.progressWidget("TP",65.56,"totalTarget",[60,85]);
  assert.match(scale,/role="progressbar".*aria-valuenow="65.5".*width:65.5%.*left:60%.*left:85%/);
  assert.doesNotMatch(ui.progressWidget("TP",null,"totalTarget"),/role="progressbar"/);
  assert.match(ui.entryDistance({level:99.5},{price:100}),/下方 0.5.*aria-valuenow="50"/);
  assert.match(ui.entryDistance({level:100,dir:1},{price:100}),/aria-valuenow="90"/);
  assert.match(ui.entryDistance({level:100,dir:1},{price:100},true),/aria-valuenow="100"/);
  for(const d of [1,-1]){
    const o={dir:d===1?"LONG":"SHORT",entry:100,sl:100-d,first:100+d,tp2:100+4*d};
    const m={price:100,context:{ema:100+1.5*d,atr:1}};
    const view=(state="watch",roll=false)=>ui.actionGuide(o,m,0,true,state,{aligned:true,roll},"");
    assert.doesNotMatch(view(),/data-do=/);
    assert.match(view("stop"),/立即核对.*我已操作/);
    assert.match(ui.actionGuide(o,m,0,true,"trail",{trail:100-d*.5}),/把止损从.*我已操作/);
    assert.match(view("volatile"),/暂停加仓.*我不操作/);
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
    const ui={market:{},fresh:()=>false,direction:vm.runInNewContext('direction',ctx),watches:new Map([["x",w]]),save(){},watchKey:()=>"",isLead:h=>h.kind==="early"};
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
Object.assign(ui,{token:()=>"",short:s=>s,tradeSide:()=>"多单",ticket:o=>o.uid});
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
  assert.ok(!paused.includes('class="liveDot" style='));
  for (const d of [1,-1]) {
    const o={entry:100,sl:100-2*d,tp2:100+6*d};
    assert.match(ui.priceMap(o,100+2*d),/priceMap earning.*avgTick" style="left:25%.*liveDot" style="left:50%/);
    assert.match(ui.priceMap(o,100-d),/priceMap losing/);
    assert.match(ui.priceMap(o,100+7*d),/left:100%.*已到止盈区/);
    const locked=ui.priceMap({...o,sl:100+d},100+2*d);
    assert.match(locked,/止损已越过均价/);
    assert.doesNotMatch(locked,/class="avgTick"/);
  }
});

test("live touches, counter breaks, refresh and expired signals stay distinct",()=>{
  const src=fs.readFileSync(__dirname+"/app.js","utf8");
  const ui={Date:{now:()=>20},t:z=>z,num:String,fresh:m=>m.fresh,current:m=>m.current};
  vm.runInNewContext(src.slice(src.indexOf("const valid ="),src.indexOf("const signalText"))+
    "this.isValid=valid;"+src.slice(src.indexOf("function entryDeadline")),ui);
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

test("ordinary guidance requires sustained quotes and never keeps a stale action",()=>{
  const order={};
  const at=(ms,state,o=order)=>ctx.steadyPlan(o,{state,roll:state==="roll",trail:105},ms,"A");
  assert.equal(at(0,"roll").state,"watch");
  assert.equal(at(3000,"watch").state,"watch");
  assert.equal(at(3500,"roll").state,"watch");
  assert.equal(at(7499,"roll").roll,false);
  assert.equal(at(7500,"roll").roll,true);
  assert.equal(at(7500,"roll",{}).state,"watch");
  const paused=at(8000,"trail");
  assert.equal(paused.previous,"roll");
  assert.equal(paused.roll,false);
  assert.equal(at(8500,"roll").state,"checking");
  assert.equal(at(9000,"trail").state,"checking");
  assert.equal(at(16999,"trail").state,"checking");
  assert.equal(at(17000,"trail").state,"trail");
  assert.equal(at(17001,"watch").previousTrail,105);
  assert.equal(at(17002,"stop").state,"stop");
  assert.equal(at(17003,"target").state,"target");
  assert.equal(at(55000,"roll").state,"watch");
});
test("stop proximity does not flicker at the threshold and never masks a breach",()=>{
  const o={};
  const at=(ms,state,stopAtr)=>ctx.steadyPlan(o,{state,stopAtr},ms,"B");
  assert.equal(at(0,"near",.64).state,"near");
  assert.equal(at(100,"watch",.66).state,"near");
  assert.equal(at(200,"near",.63).state,"near");
  assert.equal(at(300,"watch",.9).state,"checking");
  assert.equal(at(400,"stop",0).state,"stop");
});

test("news language, cache, topic notes and failure fallback",async()=>{
  let calls=0;
  const ui={zh:false,page:"lab",TextEncoder,URL,esc:s=>String(s).replaceAll("<","&lt;"),
    t:(cn,en)=>ui.zh?cn:en, Translator:{availability:async()=>"available",create:async()=>({translate:async title=>{
      calls++;
      if(title!=="Bitcoin ETF outflows") throw Error("offline");
      return "比特币 ETF 资金流出";
    }})}};
  vm.runInNewContext(fs.readFileSync(__dirname+"/news.js","utf8"),ui);
  const a={title:"Bitcoin ETF outflows",url:"https://example.org/",source:"CoinDesk"};
  assert.match(ui.newsCard(a),/Bitcoin ETF outflows.*Redemptions/);
  assert.equal(calls,0);
  ui.zh=true;
  assert.match(ui.newsCard(a),/翻译中/);
  ui.newsCard(a);
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(ui.newsCard(a),/比特币 ETF 资金流出.*赎回/);
  assert.equal(calls,1);
  assert.match(ui.newsReading("Bank of Japan lifts rates").topic,/宏观/);
  assert.equal(ui.translationControl(),"");
  const b={...a,title:"Ether upgrade proposed",url:"javascript:alert(1)"};
  ui.newsCard(b);
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(ui.newsCard(b),/暂无译文.*提案/);
  assert.doesNotMatch(ui.newsCard(b),/Ether upgrade|javascript:/);
  ui.zh=false;
  assert.match(ui.newsCard(b),/Ether upgrade proposed/);
  assert.doesNotMatch(ui.newsCard({...b,title:"<img src=x>"}),/<img/);
});

test("other live signals respect validity, original order and manual selection",()=>{
  const ui={document:{addEventListener(){}},sym:"BTCUSDT",selected:{BTCUSDT:"active"},page:"home",
    valid:(q,m)=>m.live&&q.signal&&!q.expired,t:z=>z,name:q=>q.id,num:String,
    entrySide:q=>q.dir>0?"做多信号":"做空信号",time:()=>"15:00",icon:()=>"",tone:d=>d>0?"up":"down",side:d=>d>0?"看多":"看空"};
  vm.runInNewContext(fs.readFileSync(__dirname+"/rank.js","utf8"),ui);
  const m={live:true,rows:["active","expired","weak","strong","waiting"].map(id=>({
    id,tf:"1h",signal:id!=="waiting",expired:id==="expired",dir:id==="weak"?-1:1,experimental:id==="weak"}))};
  const stats={weak:{n:1,w:1,net:1,dd:0},strong:{n:10,w:7,net:9,dd:2}};
  const snapshot=JSON.stringify(m);
  const strip=()=>ui.alternativeSignals(m,stats,7);
  assert.match(strip(),/其他已确认信号 · 2.*展开全部.*strong/);
  assert.doesNotMatch(strip(),/data-id="(active|expired|weak|waiting)"/);
  vm.runInNewContext('openSignalGroup="home/BTCUSDT"',ui);
  assert.match(strip(),/做多信号.*strong.*做空信号.*weak.*试验.*样本少/);
  assert.equal(JSON.stringify(m),snapshot);
  assert.equal(ui.selected.BTCUSDT,"active");
  m.live=false;
  assert.equal(strip(),"");
});

test("intrabar short retest distinguishes wick, body, RSI and provisional close",()=>{
  const src=fs.readFileSync(__dirname+"/app.js","utf8");
  const row={id:"mid_rsi",dir:-1,tf:"1h",end:100};
  const bars=[{h:98},{t:100,h:100,l:97,c:99,o:98}];
  const data={"1h":{bars},"4h":{bars:[{t:0}]}};
  let rsi=70;
  const ui={intervals:{"1h":10,"4h":40},num:String,t:x=>x,
    indicators:()=>({ema:{20:[100,100]},r:[50,rsi]}),
    scan:()=>[{...row,safe:true,signal:rsi===52,level:100}]};
  vm.runInNewContext(src.slice(src.indexOf("function previewRetest")),ui);
  const read=()=>ui.previewRetest(data,row);
  assert.match(read().text,/收阴.*RSI 70/);
  bars[1].o=100;
  rsi=52;
  assert.equal(read().ready,true);
  assert.equal(row.signal,undefined);
  row.counterLevel=101;
  assert.equal(read(),null);
});
test("new headlines prefer an installed local translator",async()=>{
  const ui={Translator:{availability:async()=>"available",create:async()=>({translate:async title=>"译文"+title})}};
  vm.runInNewContext(fs.readFileSync(__dirname+"/news.js","utf8"),ui);
  assert.equal(await ui.translateHeadline("New headline"),"译文New headline");
});

test("first-use language pack is only downloaded after activation",async()=>{
  let calls=0;
  const ui={zh:true,renderModules(){},Translator:{availability:async()=>"downloadable",
    create:async()=>{calls++;return {translate:async()=>"新标题"}}}};
  vm.runInNewContext(fs.readFileSync(__dirname+"/news.js","utf8"),ui);
  await assert.rejects(ui.translateHeadline("New title"));
  assert.equal(calls,0);
  assert.match(ui.translationControl(),/启用免费/);
  await ui.enableTranslation();
  assert.equal(await ui.translateHeadline("New title"),"新标题");
  assert.equal(calls,1);
});

test("perpetual data fallback, fresh cache recovery and verified rollover",async()=>{
  const src=fs.readFileSync(__dirname+"/app.js","utf8"), ms=900000;
  const now=Math.floor(Date.now()/ms)*ms, paths=[];
  const raw=Array.from({length:900},(_,i)=>[now+(i-899)*ms,10,13,9,12,2]);
  const ui={tradFi:{},useOKX:false,intervals:{"15m":ms},parseK:rows=>rows.map(([t,o,h,l,c,v])=>({t,o,h,l,c,v})),
    get:async path=>{paths.push(path);if(path.startsWith("klines?"))throw Error("offline");return raw}};
  vm.runInNewContext(src.slice(src.indexOf("function completeBars"),src.indexOf("function pendingQuote")),ui);
  const m={frames:{},frameAt:{}}, load=()=>ui.loadFrame("BTCUSDT","15m",m);
  const bars=await load();
  assert.equal(paths.length,2);
  assert.match(paths[1],/continuousKlines.*PERPETUAL.*BTCUSDT/);
  m.data={"15m":{bars}};
  m.liveBars={"15m":{...bars.at(-1),at:Date.now(),c:11}};
  ui.get=async()=>{throw Error("offline")};
  assert.equal((await load()).at(-1).c,11);
  bars.forEach(b=>b.t-=ms);
  await assert.rejects(load());
  m.closedBars={"15m":{...bars.at(-1),c:10}};
  const next=await load();
  assert.equal(next.length,900);
  assert.equal(next.at(-2).c,10);
  assert.equal(next.at(-1).t,now);
  m.liveBars["15m"].at-=60000;
  await assert.rejects(load());
  bars[10].t+=ms;
  m.liveBars["15m"].at=Date.now();
  await assert.rejects(load());
});

test("entry deadlines, wick invalidation, and an open plan cannot outlive the signal",()=>{
  const src=fs.readFileSync(__dirname+"/app.js","utf8");
  const badge={dataset:{id:"x",end:"100"},closest:()=>null};
  let now=100;
  const ui={Date:{now:()=>now},sym:"BTC",selected:{BTC:"x"},market:{},t:s=>s,fresh:()=>true,current:()=>true,
    $:id=>id==="#planLive"?badge:null};
  vm.runInNewContext(src.slice(src.indexOf("const valid ="),src.indexOf("const signalText"))+
    src.slice(src.indexOf("function tick()"),src.indexOf("function check()"))+
    src.slice(src.indexOf("function entryDeadline"))+";this.live=valid",ui);
  for(const [tf,minutes] of [["15m",3],["1h",10],["4h",15]]) for(const d of [1,-1]){
    now=100;
    const row={id:"x",signal:true,dir:d,tf,end:100,entry:100,risk:2,tp:100+d*4};
    const bars=Array.from({length:20},()=>({h:100.2,l:99.8})).concat({t:100,h:100,l:100});
    const m=ui.market.BTC={price:100,ready:true,rows:[row],data:{[tf]:{bars}}};
    assert.ok(ui.live(row,m));
    assert.equal(ui.live(row,{...m,price:100+d*.5}),false);
    now+=minutes*60000;
    assert.equal(ui.live(row,m),false);
    badge.textContent="";
    ui.tick();
    assert.match(badge.textContent,/失效/);
    now=100;
    bars.at(-1)[d>0?"h":"l"]=100+d*.2;
    ui.refreshEntry(row,m);
    assert.equal(ui.live(row,m),false);
  }
});
test("late fills keep stops and use nearby swing boundaries in either direction",()=>{
  const bars=Array.from({length:20},()=>({h:103,l:97,c:100}));
  for(const d of [1,-1]){
    const anchor={entry:100,sl:100-2*d,tp:100+4*d};
    const levels=ctx.referenceLevels(bars,100,100+d,d,anchor);
    assert.equal(levels.sl,anchor.sl);
    assert.equal(levels.tp,100+3*d);
    assert.equal(ctx.referenceLevels(bars,100,100+3*d,d,anchor),null);
  }
});
test("mixed bias blocks adds without overriding protection or assuming an exit",()=>{
  for(const d of [1,-1]){
    const o={dir:d>0?"LONG":"SHORT",entry:100,sl:100-2*d,tp2:100+6*d,lev:1};
    const m={price:100,context:{atr:1,ema:100,h4:-d,h1:d}};
    const q={dir:-d};
    assert.equal(ctx.planFor(o,m,q).state,"watch");
    m.context.h1=-d;
    assert.equal(ctx.planFor(o,m,q).state,"reverse");
    m.price=100+3*d;
    assert.equal(ctx.planFor(o,m,q).state,"trail");
    m.price=o.sl;
    assert.equal(ctx.planFor(o,m,q).state,"stop");
  }
});
test("TP1 stays visible during confirmed opposing bias",()=>{
  const src=fs.readFileSync(__dirname+"/trade.js","utf8");
  const ui={t:s=>s,watch:()=>({}),mainHit:()=>null,boundaries:()=>[["first",102]],direction:()=>1,
    statusNames:()=>({reverse:"反向"}),managementText:()=>"复核风险",prefs:()=>({closePct:50}),
    button:k=>k,num:String,stepMeter:()=>""};
  vm.runInNewContext(src.slice(src.indexOf("const guideActions"),src.indexOf("function tiers")),ui);
  const html=ui.actionGuide({tp2:105},{price:102},0,true,"reverse",{});
  assert.match(html,/分批止盈价已触及/);
  assert.match(html,/复核风险/);
});

test("history diagnostics distinguish restricted, opaque and throttled responses",()=>{
  const src=fs.readFileSync(__dirname+"/app.js","utf8");
  const ui={Date:{now:()=>1000},t:s=>s,time:String};
  vm.runInNewContext(src.slice(src.indexOf("function historyIssue"),src.indexOf("const empty =")),ui);
  const m={missing:"15m / 1h / 4h"};
  ui.retryHistory(m,["TypeError"]);
  assert.match(ui.historyIssue(m),/浏览器无法读取/);
  assert.equal(m.retryAt,16000);
  ui.retryHistory(m,["TypeError"]);
  assert.equal(m.retryAt,31000);
  ui.retryHistory(m,["429"]);
  assert.equal(m.retryAt,121000);
  ui.retryHistory(m,["TypeError","451"]);
  assert.equal(m.retryAt,Infinity);
  assert.match(ui.historyIssue(m),/地区受限.*已停止重试/);
});

test("OKX swap candles page backwards, normalize base volume and stay separate",async()=>{
  const calls=[];
  const ui={URLSearchParams,AbortSignal,setTimeout,fetch:async url=>{
    const p=new URL(url).searchParams;
    assert.equal(p.get("instId"),"ETH-USDT-SWAP");
    assert.equal(p.get("bar"),"4H");
    calls.push(p.get("after"));
    const t=+(p.get("after")||302);
    return {ok:true,json:async()=>({code:"0",data:Array.from({length:+p.get("limit")},(_,i)=>[t-i-1,10,11,9,10,100,2])})};
  }};
  vm.runInNewContext(fs.readFileSync(__dirname+"/okx.js","utf8"),ui);
  const bars=await ui.swapCandles("ETHUSDT","4h",301);
  assert.deepEqual(calls,[null,"2"]);
  assert.equal(bars[0][0],1);
  assert.equal(bars.at(-1)[0],301);
  assert.equal(bars[0][5],2);
});
test("reference chart only appears while primary history is unavailable",()=>{
  const src=fs.readFileSync(__dirname+"/app.js","utf8");
  const ui={fresh:x=>x.live,current:x=>x.current,t:s=>s,useOKX:false};
  vm.runInNewContext(src.slice(src.indexOf("function referenceChart"),src.indexOf("async function refreshReference")),ui);
  const m={live:true,current:true,ready:false,reference:{live:true,current:true,spot:false}};
  assert.equal(ui.chartSource(m),"OKX 备用图");
  m.reference.spot=true;
  assert.equal(ui.chartSource(m),"币安现货参考");
  m.ready=true;
  assert.equal(ui.referenceChart(m),null);
  assert.equal(ui.chartSource(m),"币安永续");
  m.ready=false;
  m.reference.live=false;
  assert.equal(ui.referenceChart(m),null);
});

test("asset badges count only actionable entries and clear on stale data",()=>{
  const src=fs.readFileSync(__dirname+"/rank.js","utf8");
  const app=fs.readFileSync(__dirname+"/app.js","utf8");
  const s="NVDAUSDT",row={dir:1,tf:"1h",entry:100,risk:2,end:100,signal:true};
  const m={ready:true,fresh:true,price:100,rows:[row,{...row,dir:-1},{...row,expired:true},
    {...row,end:-999999},{...row,signal:false,preview:{ready:true}}]};
  const ui={Date:{now:()=>500},coins:[s],sym:s,market:{[s]:m},short:s=>s.slice(0,-4),
    t:z=>z,fresh:m=>m.fresh,current:()=>true};
  vm.runInNewContext(app.slice(app.indexOf("const valid ="),app.indexOf("const signalText"))+
    app.slice(app.indexOf("function entryDeadline"),app.indexOf("function entrySide"))+
    src.slice(src.indexOf("function signalBadge"),src.indexOf("function ranking")),ui);
  assert.match(ui.liveAssets(),/NVDAUSDT.*多 1 · 空 1/);
  m.fresh=false;
  assert.equal(ui.liveAssets(),"");
  m.fresh=true;
  m.price=101;
  assert.equal(ui.liveAssets(),"");
});

test("OKX rate limit backs off twice, stops on denial and recovers on success",async()=>{
  const waits=[];
  let calls=0,status=429;
  const ui={URLSearchParams,AbortSignal,setTimeout:(fn,ms)=>{waits.push(ms);fn()},
    fetch:async()=>{calls++;return status===200?{ok:true,json:async()=>({code:"0",data:[1]})}:{ok:false,status}}};
  vm.runInNewContext(fs.readFileSync(__dirname+"/okx.js","utf8"),ui);
  await assert.rejects(ui.okxMarket("ticker",{}),/429/);
  assert.equal(calls,3);
  assert.deepEqual(waits,[2500,5000]);
  status=451;
  await assert.rejects(ui.okxMarket("ticker",{}),/451/);
  assert.equal(calls,4);
  status=200;
  assert.equal((await ui.okxMarket("ticker",{}))[0],1);
});

test("instruction uses exact long and short levels, protects stop and defers TP extensions",()=>{
  const ui={t:s=>s,num:String,prefs:()=>({closePct:50,rollPct:20,beBufferPct:.1}),progressFor:()=>({stage:1}),isLead:h=>h.kind==="early"};
  vm.runInNewContext(["risk.js","trade.js"].map(f=>fs.readFileSync(__dirname+"/"+f,"utf8")).join("\n"),ui);
  for(const d of [1,-1]){
    const o={dir:d===1?"LONG":"SHORT",entry:100,sl:100+d,tp2:100+5*d};
    const m={price:100+4*d,context:{atr:2}};
    const plan={aligned:true,protectedStop:true};
    const hit={kind:"early"};
    const a=ui.guideChoice(o,m,"watch",plan,hit);
    assert.equal(a.goal,100+6*d);
    assert.ok(a.text.includes(String(a.goal)));
    assert.equal(ui.guideChoice(o,m,"watch",{...plan,opposed:true},hit).kind,"check");
    assert.equal(ui.guideChoice(o,m,"trail",{...plan,trail:100+2*d},hit).stop,100+2*d);
    assert.equal(ui.guideChoice(o,m,"watch",plan,hit,100+d,true).kind,"cut");
    assert.equal(ui.guideChoice(o,m,"stop",plan,hit,100+d,true).kind,"end");
  }
});

test("exit rows carry separate metrics, trades and active mode",()=>{
 const s=fs.readFileSync(__dirname+"/rank.js","utf8");
 vm.runInNewContext(s.slice(s.indexOf("function exitRows"),s.indexOf("function setExit")),ctx);
 const q={id:"q",mode:"split",mult:1.5};
 const rows=ctx.exitRows([q],{q:{variants:{fixed:{net:4,trades:[1]},split:{net:-1,trades:[2]}}}});
 assert.equal(rows.length,3);assert.equal(rows[0].variant.net,4);assert.equal(rows[1].variant.net,-1);
 assert.equal(rows[1].activeMode,q.mode);assert.equal(rows[2].variant.n,0);
});
test("flex rejection is closed-candle only and expires on recross",()=>{
 const src=fs.readFileSync(__dirname+"/app.js","utf8");
 vm.runInNewContext(src.slice(src.indexOf("function pulseHint"),src.indexOf("function levelsPanel")),ctx);
 const bars=Array.from({length:25},()=>({o:100,l:98,h:102,c:100}));
 const m={context:{},price:100,data:{"15m":{bars}}};
 bars.at(-1).h=110;
 assert.ok(!ctx.pulseHint(m));
 bars.push({o:100,h:101,l:99,c:100});
 assert.equal(ctx.pulseHint(m).dir,-1);
 m.price=103;assert.ok(!ctx.pulseHint(m));
 m.price=100;Object.assign(bars.at(-2),{h:101,l:90});
 assert.equal(ctx.pulseHint(m).dir,1);
});

test("manual styles: symmetric entries, quick exits and protection, never widen",()=>{
 for(const d of [1,-1]){
  const o={style:"careful",dir:d>0?"LONG":"SHORT",entry:100,sl:100-4*d,tp2:100+8*d,origSl:100-4*d};
  const m={price:100+2.5*d,context:{atr:1}};
  const v=ctx.styleChange(o,m);
  assert.equal(v.goal,100+4*d);
  assert.ok(d*(v.stop-o.entry)>0&&d*(m.price-v.stop)>0);
  assert.equal(ctx.styleChange({...o,sl:v.stop,tp2:v.goal},m),null);
  assert.equal(ctx.styleChange({...o,style:"base"},m),null);
  assert.equal(ctx.styleChange({...o,style:"bold"},m),null);
  assert.equal(ctx.styleChange({...o,style:"mix",first:100+5*d},m).goal,o.tp2);
  m.price=100+5*d;
  assert.equal(ctx.styleChange(o,m).goal,o.tp2);
  assert.equal(ctx.styleChange({...o,sl:100+3.5*d},m),null);
  m.price=o.tp2;assert.equal(ctx.styleChange(o,m),null);
  m.price=o.sl;assert.equal(ctx.styleChange(o,m),null);
  const levels={sl:o.sl,tp:o.tp2};
  assert.equal(ctx.styleLevels("mix",levels,100,d).tp,100+4*d);
  assert.equal(ctx.styleLevels("bold",levels,100,d).tp,o.tp2);
  assert.equal(ctx.styleLevels("careful",{sl:o.sl,tp:100+d},100,d).tp,100+d);
  assert.equal(levels.tp,o.tp2);
 }
});
test("early watch requires alignment, no invalidation, no chase or formal signal",()=>{
 for(const dir of [1,-1]){
  const bars=Array.from({length:5},()=>({o:100,h:101,l:99}));
  const m={price:100+dir*1.1,context:{atr:1,h1:dir,h4:dir},data:{"15m":{bars}}};
  const q={dir,safe:true};
  assert.equal(ctx.styleEntry("base",m,q),null);
  assert.equal(ctx.styleEntry("careful",m,q),null);
  assert.equal(ctx.styleEntry("mix",m,q).dir,dir);
  assert.equal(ctx.styleEntry("bold",m,q).line,100+dir);
  for(const patch of [{safe:false},{counterLevel:102},{expired:true},{signal:true},{noPattern:true}])
    assert.equal(ctx.styleEntry("bold",m,{...q,...patch}),null);
  m.context.h1=-dir;assert.equal(ctx.styleEntry("mix",m,q),null);
  m.context.h1=dir;m.context.hot=true;assert.equal(ctx.styleEntry("mix",m,q),null);
  m.context.hot=false;bars.at(-1)[dir>0?"h":"l"]=100+dir*1.6;
  assert.equal(ctx.styleEntry("mix",m,q),null);
 }
});
test("every base strategy has a plain-language explanation in both languages",()=>{
 const rank=fs.readFileSync(__dirname+"/rank.js","utf8");
 const engine=fs.readFileSync(__dirname+"/engine.js","utf8");
 const ids=[...engine.matchAll(/\badd\(\s*"([a-z0-9_]+)"/g)].map(m=>m[1]);
 assert.ok(ids.length>=26);
 for(const zh of [true,false]){
  const ui={zh};
  vm.runInNewContext(rank.slice(rank.indexOf("function strategyIntro"),rank.indexOf("function modeEditor")),ui);
  for(const id of ids)assert.ok(ui.strategyIntro({id}).length>10,id);
 }
});

test("entry instructions show exact exits, suppress duplicate and experimental orders",()=>{
 const src=fs.readFileSync(__dirname+"/app.js","utf8");
 const ui={t:x=>x,num:String,prefs:()=>({closePct:50}),metric:(k,v)=>k+v};
 vm.runInNewContext(src.slice(src.indexOf("function entryAction"),src.indexOf("function decision(")),ui);
 for(const dir of [1,-1]){
  const q={dir,mode:"split"},m={price:100},levels={sl:100-dir*2,tp:100+dir*3};
  const html=ui.entryAction(q,m,levels,null);
  assert.match(html,dir>0?/立即做多/:/立即做空/);assert.ok(html.includes(String(levels.tp))&&html.includes(String(levels.sl)));
  assert.ok(html.includes("先到 "+(100+dir*2)));
  assert.doesNotMatch(ui.entryAction(q,m,levels,{}),/立即/);
  assert.doesNotMatch(ui.entryAction({...q,experimental:true},m,levels,null),/立即/);
  assert.doesNotMatch(ui.entryAction(q,{price:levels.tp},levels,null),/立即/);
 }
});

test("2B needs an established edge, directional reclaim and a separate follow-through close",()=>{
 const box=Array.from({length:24},()=>({l:98,h:102,c:100,o:100}));
 const check=(sweep,bar,base=box)=>ctx.rejectionSetup([...base,sweep,bar],base.length+1).held;
 const low={o:98.1,c:99,l:97,h:99.4},up={o:99,c:100,l:98.4,h:100.4};
 assert.equal(check(low,up),true);
 assert.equal(check(low,{...up,c:98.8}),false);
 assert.equal(check(low,{...up,l:97.5}),false);
 assert.equal(check(low,up,[...box.slice(0,-1),{l:97.9,h:101,c:99}]),false);
 const high={o:101.9,c:101,h:103,l:100.8},down={o:101,c:100,l:99,h:101.2};
 assert.equal(check(high,down),true);
 assert.equal(check(high,{...down,c:101.8}),false);
});
test("a sustained break, plateau and second push cannot trigger a 2B fade",()=>{
 const b=Array.from({length:24},()=>({l:98,h:102,c:100}));
 b.push(...Array.from({length:5},()=>({l:103,h:106,c:104})));
 b.push({o:105.8,c:105,h:107,l:104.5},{o:105,c:104,l:103,h:105.5});
 const r=ctx.rejectionSetup(b,b.length-1);
 assert.equal(r.reclaimed,true);assert.equal(r.held,false);
});

test("fast model ignores parent direction and future candles; swing requires alignment",()=>{
 const bars=Array.from({length:251},(_,i)=>{const c=100+Math.sin(i/6);return {t:i*900000,c,o:c-.2,h:c+.3,l:c-.4,v:i%5+1}});
 const a=ctx.indicators(bars);
 for(let i=200;i<240;i++){
   const fast=ctx.adaptiveSetup(a,i,true,1);
   assert.deepEqual(fast,ctx.adaptiveSetup(a,i,true,-1));
   assert.equal(ctx.adaptiveSetup(a,i,false,0).ok,false);
   const old=bars[i+1].c;bars[i+1].c=9999;
   assert.deepEqual(fast,ctx.adaptiveSetup(a,i,true,1));bars[i+1].c=old;
 }
});
test("comparison includes both adaptive rows, rejects sparse winner and measures flat time",()=>{
 const ui={document:{addEventListener(){}},t:x=>x,num:(n,d)=>n.toFixed(d),tone:()=>"",name:q=>q.id,page:"home"};
 vm.runInNewContext(fs.readFileSync(__dirname+"/rank.js","utf8"),ui);
 const rows=["adaptive_fast","adaptive_swing","sparse","regular"].map(id=>({id,adaptive:id.startsWith("adaptive")}));
 const stats=Object.fromEntries(rows.map(q=>[q.id,{variants:{fixed:{n:q.id==="sparse"?1:12,w:q.id==="sparse"?1:6,net:2,trades:[],pos:{end:3600000}}}}]));
 const html=ui.modelComparison({rows,data:{"15m":{bars:[{t:30*86400000}]}}},stats,30);
 assert.match(html,/adaptive_fast/);assert.match(html,/adaptive_swing/);
 assert.match(html,/regular/);assert.doesNotMatch(html,/sparse/);assert.match(html,/1.0h/);
});

test("breakout short and confirmed signals are not crushed below 1R by 20-bar edge",()=>{
 // Reproduces BTC short at 45368, SL 46158, 20-bar low 45233, real TP 44183 (1.5R)
 const bars=Array.from({length:20},()=>({h:46000,l:45233,c:45368}));
 const anchorBreakout={id:"turtle_donchian",entry:45368,sl:46158,tp:44183};
 const bLevels=ctx.referenceLevels(bars,45368,45368,-1,anchorBreakout);
 assert.equal(bLevels.capped,false);
 assert.equal(bLevels.tp,44183);
 assert.equal(bLevels.sl,46158);
 assert.equal(bLevels.rr,1.5);
 const anchorFixed={id:"mid_fixed15",entry:45368,sl:46158,tp:44183};
 const fLevels=ctx.referenceLevels(bars,45368,45368,-1,anchorFixed);
 assert.equal(fLevels.capped,false);
 assert.equal(fLevels.tp,44183);
 assert.ok(fLevels.rr>=1);
});

test("approach progress bar prepares before trigger and missed signals fade out",()=>{
 let now=1000000;
 const app=fs.readFileSync(__dirname+"/app.js","utf8");
 const helpers=app.slice(app.indexOf("const MISSED_LINGER_MS"),app.indexOf("const signalText ="));
 const ui={Date:{now:()=>now},t:x=>x,fresh:()=>true,current:()=>true,inWindow:()=>true,
   entryDeadline:q=>q.end+600000,referenceLevels:ctx.referenceLevels,
   styleFor:()=>"balanced",styleLevels:(_,v)=>v};
 vm.runInNewContext(helpers+"\nthis.valid=valid;",ui);
 // Approaching short: level 100, price 99.8 (0.2% away => 80% stage)
 const prep=ui.entryApproach({id:"short_aligned",dir:-1,level:100,tf:"1h"},{price:99.8});
 assert.ok(prep && prep.stage===80);
 assert.match(prep.status,/提前准备做空/);
 // Too far: level 100, price 99.5 (0.5% away => 50% stage => no alert)
 assert.equal(ui.entryApproach({id:"short_aligned",dir:-1,level:100,tf:"1h"},{price:99.5}),null);
 // Live signal with R:R < 1 must be rejected by valid()
 const bars=Array.from({length:21},()=>({h:103,l:97,c:100}));
 const lowRR={id:"mid_fixed15",tf:"1h",signal:true,dir:-1,entry:100,sl:102,tp:99.5,end:now-1000};
 const m={price:100,ready:true,data:{"1h":{bars}}};
 assert.equal(ui.valid(lowRR,m),false);
 // Missed signal lingers with decaying opacity, then disappears after 3 minutes
 const missed1=ui.missedInfo(lowRR,m);
 assert.ok(missed1 && missed1.reason==="rr" && missed1.opacity>0.7);
 now+=90000;
 const missed2=ui.missedInfo(lowRR,m);
 assert.ok(missed2 && missed2.opacity<missed1.opacity);
 now+=100000;
 assert.equal(ui.missedInfo(lowRR,m),null);
});

test("preparing cards show win rate & profit and 95%+ or live triggers cross-page popup and system notification",()=>{
 const app=fs.readFileSync(__dirname+"/app.js","utf8");
 const helpers=app.slice(app.indexOf("const MISSED_LINGER_MS"),app.indexOf("const signalText ="));
 const popupSrc=app.slice(app.indexOf("const popupSeen = new Map();"),app.indexOf("function monitor(s)"));
 let popupHtml="", notifs=[], docTitle="合约小雷达", timers=[];
 const ui={
   Date, Math, Map, Set, Array, Number, Object,
   t:x=>x, num:(n,d=2)=>Number(n).toFixed(d), short:s=>s.replace("USDT",""), name:q=>q.zh||q.id,
   tone:d=>d>0?"up":"down", fresh:()=>true, current:()=>true, inWindow:()=>true,
   entryDeadline:q=>q.end+600000, referenceLevels:ctx.referenceLevels,
   styleFor:()=>"balanced", styleLevels:(_,v)=>v,
   periodStats:m=>m._stats, compositeScore:s=>(s?.net||0),
   read:()=>true, beep:()=>{},
   setTimeout:(fn)=>{const id=timers.length+1;timers.push(fn);return id}, clearTimeout:()=>{},
   document:{hidden:true, get title(){return docTitle}, set title(v){docTitle=v},
     getElementById:id=>id==="signalPopups"?{get innerHTML(){return popupHtml}, set innerHTML(v){popupHtml=v}}:null},
   Notification:Object.assign(function(title,opts){notifs.push({title,opts});return {close(){}}}, {permission:"granted"}),
   coins:["BTCUSDT","ETHUSDT"],
   market:{},
 };
 vm.runInNewContext(helpers+"\n"+popupSrc+"\nthis.valid=valid;",ui);
 // 1) Approaching 95%+ within 0.05% of trigger
 const prepRow={id:"turtle_donchian",zh:"海龟唐奇安",tf:"1h",dir:-1,level:45000,end:1000};
 const bars=Array.from({length:21},()=>({h:46000,l:44000,c:45000}));
 const liveRow={id:"mid_fixed15",zh:"懒人固定 1.5R",tf:"1h",signal:true,dir:-1,entry:2500,sl:2550,tp:2400,end:1000};
 const ethBars=Array.from({length:21},()=>({h:2600,l:2350,c:2500}));
 ui.market.BTCUSDT={price:45015,ready:true,rows:[prepRow],data:{"1h":{bars}},
   _stats:{turtle_donchian:{n:8,w:6,net:4.5,dd:1.2,trades:[{result:1.5,risk:500,entry:45000}]}}};
 ui.market.ETHUSDT={price:2500,ready:true,rows:[liveRow],data:{"1h":{bars:ethBars}},
   _stats:{mid_fixed15:{n:10,w:7,net:6.2,dd:1.1,trades:[]}}};
 const ap=ui.entryApproach(prepRow,ui.market.BTCUSDT);
 assert.ok(ap && ap.stage>=95 && ap.imminent);
 // 2) Cross-page popup includes win rate, profit, AND summary of currently actionable strategies
 const pushed=ui.pushSignalPopup({kind:"approach95",sym:"BTCUSDT",q:prepRow,dir:-1,price:45015,level:45000,stage:ap.stage,stats:ui.market.BTCUSDT._stats.turtle_donchian});
 assert.equal(pushed,true);
 assert.match(popupHtml,/接近 9\d% 马上可做空.*BTC/);
 assert.match(popupHtml,/胜率 75\.0%.*8笔.*盈利 \+4\.50R.*回撤 1\.20R/);
 assert.match(popupHtml,/当前可直接做单（1）.*ETH.*懒人固定 1\.5R/);
 // 3) Duplicate popup for same signal is suppressed
 assert.equal(ui.pushSignalPopup({kind:"approach95",sym:"BTCUSDT",q:prepRow,dir:-1,price:45015,level:45000,stage:ap.stage,stats:ui.market.BTCUSDT._stats.turtle_donchian}),false);
 // 4) System Notification fired while document.hidden === true & tab title reflects live + 95%
 assert.equal(notifs.length,1);
 assert.match(notifs[0].title,/BTC.*海龟唐奇安/);
 assert.match(notifs[0].opts.body,/胜率 75\.0%.*当前共 1 个策略可直接入场/s);
 ui.updateTabTitle();
 assert.match(docTitle,/可做单 1.*95%准备 1/);
 // 5) rank.js alternativeSignals prep section renders win rate & net profit
 const rui={document:{addEventListener(){}},sym:"BTCUSDT",selected:{BTCUSDT:"other"},page:"home",
   valid:()=>false, entryApproach:ui.entryApproach, formatStratStats:ui.formatStratStats,
   t:x=>x, name:q=>q.zh||q.id, num:(n,d=2)=>Number(n).toFixed(d), tone:d=>d>0?"up":"down",
   entrySide:()=>"现在可做空", time:()=>"17:00", icon:()=>"", side:()=>"看空"};
 vm.runInNewContext(fs.readFileSync(__dirname+"/rank.js","utf8"),rui);
 const html=rui.alternativeSignals(ui.market.BTCUSDT,ui.market.BTCUSDT._stats,7);
 assert.match(html,/准备做空 9\d%.*海龟唐奇安.*胜率 75\.0%.*8笔.*盈利 \+4\.50R/);
});

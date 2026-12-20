"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {broker,decimal}=require("./broker.cjs");

function scenario({dir=1,fillPrice=100,fillQty,margin=20,auto=false,minimum=5,marketMin=.001,marketMax=50,status="FILLED"}={}){
  const calls=[],orders=[],symbol="BTCUSDT",position={symbol,dir,stop:100-dir*2,tp:100+dir*4,leverage:2};
  const config={amount:150,risk:3,minLeverage:1,maxLeverage:3,maxTotalNotional:100,maxTotalMargin:margin};
  const q={tf:"1h",id:"mid_rsi",signal:true,end:Date.now()-1000,entry:100,sl:position.stop,tp:position.tp,risk:2,dir};
  const prices=async path=>path.endsWith("exchangeInfo")?{symbols:[{symbol,status:"TRADING",contractType:"PERPETUAL",filters:[
    {filterType:"LOT_SIZE",stepSize:"0.001",minQty:"0.001",maxQty:"1000"},
    {filterType:"MARKET_LOT_SIZE",stepSize:"0.001",minQty:String(marketMin),maxQty:String(marketMax)},
    {filterType:"PRICE_FILTER",tickSize:"0.01"},
    {filterType:"MIN_NOTIONAL",notional:String(minimum)}
  ]}]}:{price:100,time:Date.now(),serverTime:Date.now()};
  let pos;
  async function api(method,path,args={}){
    calls.push({method,path,args});
    if(path==="v1/positionSide/dual")return {dualSidePosition:false};
    if(path==="v1/symbolConfig")return [{symbol,marginType:"ISOLATED",leverage:2,isAutoAddMargin:auto}];
    if(path==="v3/positionRisk")return pos?[pos]:[];
    if(path==="v1/openOrders")return [];
    if(path==="v1/openAlgoOrders")return orders;
    if(path==="v1/order"){
      if(args.reduceOnly){
        const remaining=+(+pos.positionAmt-dir*Number(args.quantity)).toFixed(8);
        pos=remaining?{...pos,positionAmt:remaining}:null;
        return {executedQty:args.quantity,status:"FILLED"};
      }
      const qty=fillQty??+args.quantity;
      pos={symbol,positionSide:"BOTH",positionAmt:dir*qty,entryPrice:fillPrice};
      return {symbol,clientOrderId:args.newClientOrderId,executedQty:qty,avgPrice:fillPrice,status};
    }
    if(path==="v1/algoOrder"&&method==="POST"){
      const order={...args,positionSide:"BOTH",orderType:args.type,algoStatus:"NEW"};
      orders.push(order);
      return order;
    }
    if(path==="v1/algoOrder"&&method==="DELETE"){
      const i=orders.findIndex(a=>a.clientAlgoId===args.clientAlgoId);
      assert.ok(i>=0);orders.splice(i,1);return {};
    }
    throw Error("Unexpected mock route "+path);
  }
  const ex=broker(api,prices);
  const enter=()=>ex.enter(position,q,config,()=>true,()=>{});
  return {calls,orders,ex,position,config,enter};
}

test("isolated margin and both quantity filters constrain the IOC; guard terms reconcile",async()=>{
  const s=scenario({marketMax:.21});
  await s.enter();
  assert.equal(s.position.qty,.21);
  assert.equal(s.position.margin,10.5);
  assert.ok(s.position.margin<=s.config.maxTotalMargin);
  assert.equal(s.orders[0].priceProtect,"false");
  assert.equal(s.orders[1].priceProtect,"true");
  assert.equal(await s.ex.reconcile(s.position),null);
  s.orders[0].triggerPrice="94";
  await assert.rejects(s.ex.reconcile(s.position),/保护单/);
  assert.equal(decimal(.00000039,1e-7),"0.0000003");
});
test("a small budget, market minimum or auto-add margin cannot trigger an entry",async()=>{
  for(const options of [{minimum:100},{marketMin:.5},{auto:true},{auto:"true"}]){
    const s=scenario(options);
    await assert.rejects(s.enter(),/最小名义金额|自动追加/);
    assert.ok(!s.calls.some(x=>x.method==="POST"));
  }
});
test("over-budget short fill makes exactly one reduce-only attempt and never reopens",async()=>{
  const s=scenario({dir:-1,fillPrice:100.4});
  await assert.rejects(s.enter(),/只减仓/);
  const writes=s.calls.filter(c=>c.path==="v1/order");
  assert.equal(writes.length,2);
  assert.equal(writes[0].args.side,"SELL");
  assert.equal(writes[1].args.side,"BUY");
  assert.equal(writes[1].args.reduceOnly,"true");
});
test("expired IOC with a partial fill protects only executed quantity; trim refreshes margin",async()=>{
  const s=scenario({status:"EXPIRED",fillQty:.2});
  await s.enter();
  assert.equal(s.orders.length,2);
  assert.ok(s.orders.every(o=>+o.quantity===.2));
  await s.ex.intervene(s.position,"half",()=>{});
  assert.equal(s.position.margin,5);
  assert.equal(s.orders.length,2);
  assert.ok(s.orders.every(o=>+o.quantity===.1));
  assert.equal(await s.ex.reconcile(s.position),null);
});
test("reconcile divides long holds into disjoint seven-day windows and verifies totals",async()=>{
  const windows=[],week=604800000;
  const ex=broker(async(method,path,args)=>{
    assert.equal(method,"GET");
    if(path!=="v1/userTrades")return [];
    windows.push(args);
    return [{symbol:"BTCUSDT",commissionAsset:"USDT",qty:.1,side:windows.length===1?"BUY":"SELL",
             realizedPnl:windows.length===1?0:2,commission:.02}];
  });
  const receipt=await ex.reconcile({symbol:"BTCUSDT",opened:Date.now()-week-1000,initial:.1,step:.001});
  assert.equal(windows.length,2);
  assert.equal(windows[0].endTime+1,windows[1].startTime);
  assert.ok(windows.every(w=>w.endTime-w.startTime<week));
  assert.ok(Math.abs(receipt.pnl-1.96)<1e-9);
});
test("persistence failure just after an acknowledged fill does not suppress emergency reduction",async()=>{
  const s=scenario(),p=s.position;
  const q={tf:"1h",id:"mid_rsi",signal:true,end:Date.now()-1000,entry:100,sl:p.stop,tp:p.tp,risk:2,dir:1};
  await assert.rejects(s.ex.enter(p,q,s.config,()=>true,()=>{if(p.qty)throw Error("disk unavailable")}),/只减仓/);
  const writes=s.calls.filter(c=>c.path==="v1/order");
  assert.equal(writes.length,2);
  assert.equal(writes[1].args.reduceOnly,"true");
});

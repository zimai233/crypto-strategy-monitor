const {createHmac,randomUUID}=require("node:crypto");
const {root,publicGet,eligible}=require("./market.cjs");
const LIVE_PAIRS=["BTCUSDT","ETHUSDT","SOLUSDT","BNBUSDT"];
const fail=msg=>{throw Error(msg)};
function decimal(v,step,up=false){
  const n=up?Math.ceil(v/step-1e-8):Math.floor(v/step+1e-8);
  return (n*step).toFixed((String(step).split(".")[1]||"").length);
}
const tag=()=>"radar"+randomUUID().replaceAll("-","").slice(0,24);
function client(keys,transport=fetch){
  return async(method,path,args={})=>{
    if(!keys.key||!keys.secret)fail("未连接币安");
    const query=new URLSearchParams({...args,recvWindow:"5000",timestamp:Date.now()}).toString();
    const sig=createHmac("sha256",keys.secret).update(query).digest("hex");
    const r=await transport(root+"/fapi/"+path+"?"+query+"&signature="+sig,{
      method,headers:{"X-MBX-APIKEY":keys.key},redirect:"error",signal:AbortSignal.timeout(6500)});
    const j=await r.json();
    if(!r.ok || j.code<0)fail("币安 "+path+" 返回 "+(Number(j.code)||r.status));
    return j;
  };
}
function broker(api,publicData=publicGet){
  const get=(path,symbol)=>api("GET",path,{symbol});
  async function position(symbol){
    const rows=await get("v3/positionRisk",symbol);
    if(!Array.isArray(rows)||rows.some(r=>r.symbol!==symbol||r.positionSide!=="BOTH"||!Number.isFinite(+r.positionAmt)))fail("持仓回报异常");
    return rows.find(r=>+r.positionAmt!==0);
  }
  async function setLeverage(symbol,leverage){
    const lev=Math.max(1,Math.min(10,Math.round(Number(leverage)||2)));
    const res=await api("POST","v1/leverage",{symbol,leverage:String(lev)});
    if(Number(res?.leverage)!==lev)fail("未确认杠杆调整，暂停开仓");
    return lev;
  }
  async function check(symbol,maxLev=10){
    if(!LIVE_PAIRS.includes(symbol))fail("仅支持 BTC / ETH / SOL / BNB");
    const [side,settings,pos,orders,algos,info,clock]=await Promise.all([
      api("GET","v1/positionSide/dual"),get("v1/symbolConfig",symbol),position(symbol),
      get("v1/openOrders",symbol),get("v1/openAlgoOrders",symbol),
      publicData("/fapi/v1/exchangeInfo"),publicData("/fapi/v1/time")]);
    if(!(Math.abs(clock.serverTime-Date.now())<2500))fail("系统时间偏差");
    const cfg=settings.find(r=>r.symbol===symbol);
    const cap=Math.max(1,Math.min(10,Math.round(Number(maxLev)||10)));
    if(side.dualSidePosition!==false || cfg?.marginType!=="ISOLATED" || !(+cfg.leverage>=1 && +cfg.leverage<=cap))
      fail("请在独立账户使用单向、逐仓、1–"+cap+" 倍杠杆");
    if(pos||orders.length!==0||algos.length!==0)fail("已有持仓或委托，不接管");
    const pair=info.symbols.find(r=>r.symbol===symbol && r.status==="TRADING" && r.contractType==="PERPETUAL");
    if(!pair)fail("合约不可交易");
    const filter=k=>pair.filters.find(f=>f.filterType===k);
    const step=+filter("LOT_SIZE").stepSize,tick=+filter("PRICE_FILTER").tickSize,min=+filter("MIN_NOTIONAL").notional;
    if(!(step>0&&tick>0&&min>0))fail("合约规则不可用");
    return {step,tick,min,leverage:+cfg.leverage};
  }
  const opposite=p=>p.dir===1?"SELL":"BUY";
  async function guard(p,stop,price){
    const id=tag();
    const res=await api("POST","v1/algoOrder",{symbol:p.symbol,side:opposite(p),algoType:"CONDITIONAL",
      type:stop?"STOP_MARKET":"TAKE_PROFIT_MARKET",triggerPrice:decimal(price,p.tick,stop?p.dir>0:p.dir<0),
      quantity:decimal(p.qty,p.step),reduceOnly:"true",workingType:"CONTRACT_PRICE",priceProtect:"true",clientAlgoId:id});
    if(res.clientAlgoId!==id || res.algoStatus!=="NEW")fail("保护单未确认");
    return id;
  }
  async function cancel(id){
    if(id) await api("DELETE","v1/algoOrder",{clientAlgoId:id});
  }
  async function reduce(p,qty){
    const pos=await position(p.symbol);
    if(!same(pos,p))fail("交易所仓位有变");
    const order=await api("POST","v1/order",{symbol:p.symbol,side:opposite(p),type:"MARKET",quantity:decimal(qty,p.step),
      newClientOrderId:tag(),reduceOnly:"true",newOrderRespType:"RESULT"});
    if(order.status!=="FILLED" || Math.abs(+order.executedQty-qty)>p.step/2)fail("减仓回报待核对");
    return order;
  }
  function same(pos,p){
    return pos && Math.abs(+pos.positionAmt-p.dir*p.qty)<p.step/2 && Math.abs(+pos.entryPrice-p.entry)<p.tick*2;
  }
  async function enter(p,q,config,enabled,save){
    const limits=await check(p.symbol,config.maxLeverage||10);
    if(!enabled())fail("授权已过期");
    if(p.leverage && p.leverage!==limits.leverage){
      limits.leverage=await setLeverage(p.symbol,p.leverage);
    }
    const tick=await publicData("/fapi/v2/ticker/price?symbol="+p.symbol);
    const last=+tick.price,d=p.dir;
    const limit=decimal(last*(1+d*.0004),limits.tick,d<0);
    const notional=Math.min(config.amount,config.maxTotalNotional??Infinity,(config.maxTotalMargin??Infinity)*limits.leverage);
    const qty=decimal(Math.min(notional/Math.max(last,+limit),config.risk/(Math.abs(limit-q.sl)+last*.0015)),limits.step);
    if(!(qty*last>=limits.min && +qty>0))fail("下单规模低于交易所最小名义金额，未下单");
    if(!enabled()||!eligible(q,+limit)||!eligible(q,last)||!(Math.abs(Date.now()-tick.time)<8000))fail("行情或授权已过期");
    Object.assign(p,limits,{client:tag(),opened:Date.now(),pending:"入场"});
    save();
    const order=await api("POST","v1/order",{symbol:p.symbol,side:d>0?"BUY":"SELL",type:"LIMIT",
      timeInForce:"IOC",price:limit,quantity:qty,newClientOrderId:p.client,newOrderRespType:"RESULT"});
    if(order.status==="EXPIRED" && +order.executedQty===0)return false;
    if(!(+order.executedQty>0 && +order.avgPrice>0)) fail("委托结果未知，禁止重发");
    Object.assign(p,{qty:+order.executedQty,initial:+order.executedQty,entry:+order.avgPrice,margin:(+order.executedQty*+order.avgPrice)/limits.leverage,pending:"保护委托"});
    save();
    try{
      p.stopId=await guard(p,true,p.stop);save();
      p.tpId=await guard(p,false,p.tp);save();
      if(!eligible(q,p.entry))fail("成交越界");
    }catch(e){
      // An acknowledged entry must not intentionally remain naked.
      p.pending="保护失败，尝试只减仓退出";save();
      await reduce(p,p.qty);
      fail("保护失败，已发只减仓退出，请立即核对仓位与剩余委托");
    }
    p.pending=null;save();return true;
  }
  async function updateLevels(p,newStop,newTp,save){
    p.pending="改保护单";save();
    if(Number.isFinite(newStop)&&newStop>0&&Math.abs(newStop-p.stop)>p.tick/2){
      const oldStop=p.stopId;
      const nextStop=await guard(p,true,newStop);
      p.stopId=nextStop;p.stop=newStop;save();
      await cancel(oldStop);
    }
    if(Number.isFinite(newTp)&&newTp>0&&Math.abs(newTp-p.tp)>p.tick/2){
      const oldTp=p.tpId;
      const nextTp=await guard(p,false,newTp);
      p.tpId=nextTp;p.tp=newTp;save();
      await cancel(oldTp);
    }
    p.pending=null;save();
  }
  async function closeAll(p,save){
    p.pending="平仓";save();
    await reduce(p,p.qty);
    for(const id of [p.stopId,p.tpId]){try{await cancel(id);}catch{}}
    p.pending=null;save();
    return reconcile(p);
  }
  async function intervene(p,act,save){
    p.pending=act;save();
    if(act==="half"){
      const size=+decimal(p.qty/2,p.step);
      if(!(size>0 && size<p.qty))fail("数量不可分割");
      await reduce(p,size);
      p.qty=+(p.qty-size).toFixed(10);p.half=true;save();
    }
    const price=p.dir*Math.max(p.dir*p.stop,p.dir*p.entry*(1+p.dir*.001));
    const old=p.stopId;
    const next=await guard(p,true,price);
    p.stopId=next;p.stop=price;save();
    await cancel(old);
    if(act==="half"){
      const oldTarget=p.tpId;
      p.tpId=await guard(p,false,p.tp);save();await cancel(oldTarget);
    }
    p.pending=null;save();
  }
  async function reconcile(p){
    const pos=await position(p.symbol);
    const algos=await get("v1/openAlgoOrders",p.symbol);
    const open=id=>algos.some(a=>a.clientAlgoId===id);
    if(pos){
      if(!same(pos,p)||!open(p.stopId)||!open(p.tpId)||algos.length!==2)fail("持仓或保护单已变动，暂停并人工核对");
      return null;
    }
    for(const id of [p.stopId,p.tpId])if(open(id))await cancel(id);
    const rows=await api("GET","v1/userTrades",{symbol:p.symbol,startTime:p.opened-3000,limit:1000});
    if(!Array.isArray(rows)||!rows.length||rows.length>=1000||rows.some(t=>t.commissionAsset!=="USDT"))fail("成交费用无法核准");
    const amount=side=>rows.filter(t=>t.side===side).reduce((n,t)=>n+Number(t.qty),0);
    if(!["BUY","SELL"].every(side=>Math.abs(amount(side)-p.initial)<p.step/2))fail("成交数量无法核准");
    const pnl=rows.reduce((n,t)=>n+Number(t.realizedPnl)-Number(t.commission),0);
    if(!Number.isFinite(pnl))fail("损益异常");
    return {pnl,reason:"交易所平仓（含 USDT 手续费，不含资金费）"};
  }
  return {check,setLeverage,enter,updateLevels,closeAll,reconcile,intervene};
}
module.exports={broker,decimal,client,LIVE_PAIRS};

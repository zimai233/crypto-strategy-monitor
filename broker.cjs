const {createHmac,randomUUID}=require("node:crypto");
const {root,publicGet,eligible}=require("./market.cjs");
const LIVE_PAIRS=["BTCUSDT","ETHUSDT","SOLUSDT","BNBUSDT","BTWUSDT","ZECUSDT"];
const fail=msg=>{throw Error(msg)};
function decimal(v,step,up=false){
  const n=up?Math.ceil(v/step-1e-8):Math.floor(v/step+1e-8);
  const [base,exponent="0"]=String(step).split("e");
  return (n*step).toFixed(Math.max(0,(base.split(".")[1]||"").length-Number(exponent)));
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
    const lev=Number(leverage);
    if(!Number.isInteger(lev)||lev<1||lev>3)fail("实盘杠杆只允许 1–3 倍");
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
    if(String(cfg.isAutoAddMargin).toLowerCase()==="true")fail("请先关闭币安自动追加保证金");
    if(pos||!Array.isArray(orders)||!Array.isArray(algos)||orders.length!==0||algos.length!==0)fail("已有持仓或委托，不接管");
    const pair=info.symbols.find(r=>r.symbol===symbol && r.status==="TRADING" && r.contractType==="PERPETUAL");
    if(!pair)fail("合约不可交易");
    const filter=k=>pair.filters.find(f=>f.filterType===k);
    const lot=filter("LOT_SIZE"),market=filter("MARKET_LOT_SIZE")||lot;
    const tick=+filter("PRICE_FILTER")?.tickSize,min=+filter("MIN_NOTIONAL")?.notional;
    // Pick a quantity that is also valid for an emergency reduce-only market order.
    const limitStep=+lot?.stepSize,marketStep=+market?.stepSize||limitStep;
    const step=Math.max(limitStep,marketStep),ratio=step/Math.min(limitStep,marketStep);
    const minQty=Math.max(step,Number(lot?.minQty??0),Number(market?.minQty??0));
    const maxQty=Math.min(Number(lot?.maxQty??Number.MAX_SAFE_INTEGER),Number(market?.maxQty??Number.MAX_SAFE_INTEGER));
    if(![step,tick,min,minQty,maxQty,ratio].every(v=>Number.isFinite(v)&&v>0)||minQty>maxQty||
       Math.abs(ratio-Math.round(ratio))>1e-8)fail("合约规则不可用");
    return {step,tick,min,minQty,maxQty,leverage:+cfg.leverage};
  }
  const opposite=p=>p.dir===1?"SELL":"BUY";
  const stopTrigger=p=>p?.stopWorkingType==="MARK_PRICE"?"MARK_PRICE":"CONTRACT_PRICE";
  async function guard(p,stop,price){
    const id=tag(),triggerPrice=decimal(price,p.tick,stop?p.dir>0:p.dir<0);
    if(!(Number.isFinite(+triggerPrice)&&+triggerPrice>0))fail("保护触发价异常");
    const workingType=stop?stopTrigger(p):"CONTRACT_PRICE";
    const priceProtect=stop?(workingType==="MARK_PRICE"?"true":"false"):"true";
    const res=await api("POST","v1/algoOrder",{symbol:p.symbol,side:opposite(p),algoType:"CONDITIONAL",
      type:stop?"STOP_MARKET":"TAKE_PROFIT_MARKET",triggerPrice,
      // CONTRACT_PRICE stops avoid mark/contract lag; MARK_PRICE stops reduce wick-hunting when opted in.
      quantity:decimal(p.qty,p.step),reduceOnly:"true",workingType,priceProtect,clientAlgoId:id});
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
    if(order.status!=="FILLED" || !Number.isFinite(+order.executedQty) || Math.abs(+order.executedQty-qty)>=p.step/2)fail("减仓回报待核对");
    return order;
  }
  async function emergencyClose(p){
    let pos=null;
    for(let attempt=0;attempt<2;attempt++){
      pos=await position(p.symbol).catch(()=>null);
      if(pos)break;
      if(attempt===0)await new Promise(r=>setTimeout(r,150));
    }
    if(!pos)return null;
    const amt=+pos.positionAmt;
    if(Math.sign(amt)!==p.dir)fail("应急退出发现反向仓位，请立即人工核对");
    const closeQty=+decimal(Math.min(Math.abs(amt),p.qty),p.step);
    if(!(closeQty>0))return null;
    return api("POST","v1/order",{symbol:p.symbol,side:opposite(p),type:"MARKET",quantity:decimal(closeQty,p.step),
      newClientOrderId:tag(),reduceOnly:"true",newOrderRespType:"RESULT"});
  }
  function same(pos,p){
    return pos && Math.abs(+pos.positionAmt-p.dir*p.qty)<p.step/2 && Math.abs(+pos.entryPrice-p.entry)<p.tick*2;
  }
  async function enter(p,q,config,enabled,save){
    if(![1,-1].includes(p.dir)||p.dir!==q.dir||p.stop!==q.sl||p.tp!==q.tp)fail("订单与策略不一致");
    const cap=Math.min(3,Number(config.maxLeverage??3));
    const limits=await check(p.symbol,cap);
    const leverage=p.leverage??limits.leverage;
    if(!Number.isInteger(leverage)||leverage<Math.max(1,config.minLeverage??1)||leverage>cap||
       !Number.isInteger(cap)||!(cap>=1))fail("实盘杠杆超出授权范围");
    if(!enabled())fail("授权已过期");
    const tick=await publicData("/fapi/v2/ticker/price?symbol="+p.symbol);
    const last=+tick.price,d=p.dir;
    const limit=decimal(last*(1+d*.0004),limits.tick,d<0);
    const notional=Math.min(500,config.amount,config.maxTotalNotional??Infinity,config.maxTotalMargin*leverage);
    const risk=Math.min(10,config.risk);
    if(![last,+limit,notional,risk].every(v=>Number.isFinite(v)&&v>0))fail("金额或报价无效");
    // A SELL limit is a price floor. Allow headroom, then verify actual filled exposure.
    const priceBound=Math.max(last*1.0004,+limit);
    const qty=decimal(Math.min(limits.maxQty,notional/priceBound,risk/(Math.abs(limit-q.sl)+priceBound*.0015)),limits.step);
    if(!(qty*Math.min(last,+limit)>=limits.min && +qty>=limits.minQty))fail("下单规模低于交易所最小名义金额，未下单");
    const valid=()=>enabled()&&eligible(q,+limit)&&eligible(q,last)&&Math.abs(Date.now()-tick.time)<8000;
    if(!valid())fail("行情或授权已过期");
    if(leverage!==limits.leverage){
      limits.leverage=await setLeverage(p.symbol,leverage);
      if(!valid())fail("行情或授权已过期");
    }
    Object.assign(p,limits,{client:tag(),opened:Date.now(),pending:"入场"});
    save();
    const order=await api("POST","v1/order",{symbol:p.symbol,side:d>0?"BUY":"SELL",type:"LIMIT",
      timeInForce:"IOC",price:limit,quantity:qty,newClientOrderId:p.client,newOrderRespType:"RESULT"});
    if((order.clientOrderId&&order.clientOrderId!==p.client)||(order.symbol&&order.symbol!==p.symbol)||
       (order.side&&order.side!==(d>0?"BUY":"SELL")))fail("委托标识不符，禁止重发");
    if(order.status==="EXPIRED" && order.executedQty!=null && order.executedQty!=="" && +order.executedQty===0)return false;
    if(![+order.executedQty,+order.avgPrice].every(v=>Number.isFinite(v)&&v>0)) fail("委托结果未知，禁止重发");
    Object.assign(p,{qty:+order.executedQty,initial:+order.executedQty,entry:+order.avgPrice,margin:(+order.executedQty*+order.avgPrice)/limits.leverage,pending:"保护委托"});
    try{
      save();
      if(!["FILLED","EXPIRED"].includes(order.status)||p.qty>+qty+limits.step*1e-8||
         p.qty*p.entry>notional+1e-8||p.qty*(Math.abs(p.entry-p.stop)+p.entry*.0015)>risk+1e-8)
        fail("成交金额超出授权或回报状态异常");
      p.stopId=await guard(p,true,p.stop);save();
      p.tpId=await guard(p,false,p.tp);save();
      if(!eligible(q,p.entry))fail("成交越界");
    }catch(e){
      // An acknowledged entry must not intentionally remain naked.
      p.pending="保护失败，尝试只减仓退出";
      // A disk write failure must never prevent the emergency reduce-only request.
      try{save()}catch{}
      await emergencyClose(p);
      fail("成交或保护异常，已发只减仓退出，请立即核对仓位与剩余委托");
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
      if(size<(p.minQty||p.step)||p.qty-size<(p.minQty||p.step)-p.step*1e-8)fail("数量不可分割");
      await reduce(p,size);
      p.qty=+(p.qty-size).toFixed(10);p.margin=p.entry*p.qty/p.leverage;p.half=true;save();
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
    if(!Array.isArray(algos))fail("保护单回报异常");
    const open=id=>id&&algos.find(a=>a.clientAlgoId===id);
    if(pos){
      const matches=(id,stop)=>{
        const a=open(id),price=stop?p.stop:p.tp;
        const expected=+decimal(price,p.tick,stop?p.dir>0:p.dir<0);
        const expectedWT=stop?stopTrigger(p):"CONTRACT_PRICE";
        return a&&a.symbol===p.symbol&&a.side===opposite(p)&&a.positionSide==="BOTH"&&
          a.algoStatus==="NEW"&&a.orderType===(stop?"STOP_MARKET":"TAKE_PROFIT_MARKET")&&
          String(a.reduceOnly)==="true"&&a.workingType===expectedWT&&
          Math.abs(+a.quantity-p.qty)<p.step/2&&Math.abs(+a.triggerPrice-expected)<p.tick/2;
      };
      if(!same(pos,p)||!matches(p.stopId,true)||!matches(p.tpId,false)||algos.length!==2)
        fail("持仓或保护单已变动，暂停并人工核对");
      return null;
    }
    for(const id of [p.stopId,p.tpId])if(open(id))await cancel(id);
    // Binance limits each userTrades interval to seven days. Do not count missing or truncated pages.
    const rows=[],now=Date.now(),week=7*86400000;
    if(!Number.isFinite(p.opened)||p.opened>now||now-p.opened>90*86400000)fail("成交时间超出核准范围");
    for(let startTime=p.opened-3000;startTime<=now;startTime+=week){
      const endTime=Math.min(startTime+week-1,now);
      const page=await api("GET","v1/userTrades",{symbol:p.symbol,startTime,endTime,limit:1000});
      if(!Array.isArray(page)||page.length>=1000||page.some(t=>t.commissionAsset!=="USDT"||
         !["BUY","SELL"].includes(t.side)||!(+t.qty>0)||!Number.isFinite(+t.qty)||
         t.realizedPnl==null||t.commission==null||(t.symbol&&t.symbol!==p.symbol)))fail("成交费用无法核准");
      rows.push(...page);
    }
    if(!rows.length||!(p.initial>0&&p.step>0))fail("成交费用无法核准");
    const amount=side=>rows.filter(t=>t.side===side).reduce((n,t)=>n+Number(t.qty),0);
    if(!["BUY","SELL"].every(side=>Math.abs(amount(side)-p.initial)<p.step/2))fail("成交数量无法核准");
    const fee=rows.reduce((n,t)=>n+Number(t.commission),0);
    const tradePnl=rows.reduce((n,t)=>n+Number(t.realizedPnl)-Number(t.commission),0);
    let funding=0;
    for(let startTime=p.opened-3000;startTime<=now;startTime+=week){
      const endTime=Math.min(startTime+week-1,now);
      const fundPage=await api("GET","v1/income",{symbol:p.symbol,incomeType:"FUNDING_FEE",startTime,endTime,limit:1000});
      if(!Array.isArray(fundPage)||fundPage.length>=1000||fundPage.some(f=>f.income==null||!Number.isFinite(+f.income)||(f.asset&&f.asset!=="USDT")))fail("资金费无法核准");
      funding+=fundPage.reduce((n,f)=>n+Number(f.income),0);
    }
    const pnl=tradePnl+funding;
    if(!Number.isFinite(pnl))fail("损益异常");
    return {pnl,tradePnl,fee,funding,reason:"交易所平仓（含 USDT 手续费与资金费）"};
  }
  return {check,setLeverage,enter,updateLevels,closeAll,reconcile,intervene};
}
module.exports={broker,decimal,client,LIVE_PAIRS};

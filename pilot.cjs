const {routeState,exclusion,entryContext,current,netRR,eligible,candidates,engine,adaptiveScore}=require("./market.cjs");
const {tradingBudget}=require("./limits.js");
const ALL_SYMBOLS=["BTCUSDT","ETHUSDT","SOLUSDT","BNBUSDT","BTWUSDT","ZECUSDT"];
const LIVE_SYMBOLS=["BTCUSDT"];
const RISK_STYLES=["conservative","normal","aggressive","auto"];
const STYLE_PROFILES={
  conservative:{label:"保守",riskMul:0.7,beR:0.8,trailR:1.2,atrBuf:1.0,pctBuf:0.0055,addR:1.2,maxAdds:1},
  normal:{label:"正常",riskMul:1.0,beR:1.0,trailR:1.5,atrBuf:1.1,pctBuf:0.006,addR:1.0,maxAdds:2},
  aggressive:{label:"激进",riskMul:1.15,beR:1.2,trailR:1.8,atrBuf:1.3,pctBuf:0.0075,addR:0.8,maxAdds:2}
};
const STOP_WORKING_TYPES=["CONTRACT_PRICE","MARK_PRICE"];
const defaults={
  symbol:"BTCUSDT",symbols:["BTCUSDT"],mode:"best",strategy:"mid_rsi",
  amount:150,risk:3,leverage:5,minLeverage:1,maxLeverage:10,
  maxTotalMargin:100,maxTotalNotional:500,maxPositions:3,
  riskStyle:"normal",trailing:true,allowAdd:true,allowHedge:false,
  maxHoldMin:0,autoPartialTp:false,cooldownMin:0,exitOnProfit:false,
  stopWorkingType:"CONTRACT_PRICE",
  duration:"once",lossLimit:2,filter:false,manage:false
};
const box=()=>({enabled:false,config:{...defaults,symbols:[...defaults.symbols]},positions:[],position:null,history:[],events:[],losses:[],cooldownUntil:0,locked:false,used:{},revision:0});

function normalizeSymbols(o,live){
  const raw=Array.isArray(o.symbols)&&o.symbols.length?o.symbols:[o.symbol];
  const list=[...new Set(raw.filter(s=>typeof s==="string"))];
  if(!list.length||list.some(s=>!ALL_SYMBOLS.includes(s)))throw Error("请选择有效交易币种");
  if(live&&list.some(s=>!LIVE_SYMBOLS.includes(s)))throw Error("实盘仅限 BTCUSDT 永续");
  return list;
}
function ensurePositions(b){
  if(!Array.isArray(b.positions)){
    b.positions=b.position?[b.position]:[];
  }
  const defLev=Math.max(1,Math.round(Number(b.config?.leverage)||5));
  for(let i=0;i<b.positions.length;i++){
    const p=b.positions[i];
    if(!p)continue;
    p.id??="pos_"+(p.opened||Date.now())+"_"+(p.symbol||"BTCUSDT")+"_"+i;
    p.leverage=Math.max(1,Math.round(Number(p.leverage)||defLev));
    p.adds=Number.isInteger(p.adds)?p.adds:0;
    p.origStop??=p.stop;
    p.origTp??=p.tp;
    if(!(p.margin>0)&&p.entry>0&&p.qty>0)p.margin=(p.entry*p.qty)/p.leverage;
    if(typeof p.trailing!=="boolean")p.trailing=b.config?.trailing!==false;
    if(typeof p.autoPartialTp!=="boolean")p.autoPartialTp=!!b.config?.autoPartialTp;
    if(typeof p.exitOnProfit!=="boolean")p.exitOnProfit=b.config?.exitOnProfit!==false;
    if(typeof p.scratchMode!=="boolean")p.scratchMode=false;
    if(typeof p.aiLocked!=="boolean")p.aiLocked=false;
    if(!Number.isFinite(p.maxHoldMin))p.maxHoldMin=0;
    if(!Number.isFinite(p.holdUntil))p.holdUntil=p.maxHoldMin>0?(p.opened||Date.now())+p.maxHoldMin*60000:0;
    p.style=STYLE_PROFILES[p.style]?p.style:"normal";
    p.adherence??="follow";
  }
  b.position=b.positions[0]||null;
  return b.positions;
}
function findPos(b,posId){
  const list=ensurePositions(b);
  if(!list.length)return null;
  if(!posId)return list.length===1?list[0]:null;
  return list.find(p=>p.id===posId)||null;
}
function remainingLoss(b){
  if(!(b.config?.lossBudget>0))return Infinity;
  const reserved=ensurePositions(b).reduce((r,p)=>r+Math.max(0,((p.entry-p.stop)*p.dir+p.entry*.0015)*p.qty),0);
  return Math.max(0,b.config.lossBudget-(b.sessionLoss||0)-reserved);
}
function budgetUsage(b){
  const list=ensurePositions(b);
  const c={...defaults,...b.config};
  const usedMargin=list.reduce((s,p)=>s+(Number(p.margin)||0),0);
  const usedNotional=list.reduce((s,p)=>s+(Number(p.entry)*Number(p.qty)||0),0);
  const maxTotalMargin=Math.max(1,Number(c.maxTotalMargin)||100);
  const maxTotalNotional=Math.max(5,Number(c.maxTotalNotional)||500);
  return {
    usedMargin,usedNotional,maxTotalMargin,maxTotalNotional,
    remainingMargin:Math.max(0,maxTotalMargin-usedMargin),
    remainingNotional:Math.max(0,maxTotalNotional-usedNotional)
  };
}
function resolveStyle(c,m,dir,aiStyle){
  const cfgStyle=RISK_STYLES.includes(c?.riskStyle)?c.riskStyle:"normal";
  if(cfgStyle!=="auto")return cfgStyle;
  if(STYLE_PROFILES[aiStyle])return aiStyle;
  const ctx=m?.context;
  if(!ctx||ctx.hot||(ctx.h4&&dir&&ctx.h4!==dir))return "conservative";
  if(ctx.h4===dir&&ctx.h1===dir&&!ctx.hot)return "aggressive";
  return "normal";
}
function resolveLeverage(c,style,aiLev,live){
  const cap=live?3:50;
  const minL=Math.max(1,Math.min(cap,Math.round(Number(c?.minLeverage)||1)));
  const maxL=Math.max(minL,Math.min(cap,Math.round(Number(c?.maxLeverage)||Number(c?.leverage)||(live?2:10))));
  if(Number.isInteger(aiLev))return Math.max(minL,Math.min(maxL,aiLev));
  if(style==="conservative")return minL;
  if(style==="aggressive")return maxL;
  const mid=Math.round((minL+maxL)/2);
  const def=Math.round(Number(c?.leverage)||mid);
  return Math.max(minL,Math.min(maxL,def));
}
function parseHoldMin(v){
  const n=v===undefined||v===null||v===""?0:Number(v);
  if(!Number.isInteger(n)||(n!==0&&(n<15||n>10080)))throw Error("定时平仓时长请选不限时或 15–10080 分钟");
  return n;
}
function parseCooldownMin(v){
  const n=v===undefined||v===null||v===""?0:Number(v);
  if(!Number.isInteger(n)||n<0||n>240)throw Error("亏损冷静期请填 0–240 分钟整数");
  return n;
}
function breakevenExitPrice(p){
  // Covers dual-side fee (0.05% * 2) + slippage (0.02% * 2) + slight positive margin
  return p.entry*(1+p.dir*0.0015);
}
function isNetProfitable(p,price){
  return p&&Number.isFinite(price)&&p.dir*(price-breakevenExitPrice(p))>=0;
}
function enterScratchMode(b,p,reason="策略不奏效"){
  if(!p)return false;
  const be=breakevenExitPrice(p);
  const changed=!p.scratchMode;
  p.scratchMode=true;
  p.scratchReason=reason;
  p.origTp??=p.tp;
  if(p.dir*(p.tp-be)>0){
    p.tp=be;
  }
  if(changed){
    event(b,p.symbol+" 转入「等回本平仓」模式（不恐慌割肉） · "+reason+" · 目标收口至 "+p.tp.toFixed(2)+"，硬止损 "+p.stop.toFixed(2)+" 兜底");
  }
  return changed;
}
function exitScratchMode(b,p){
  if(!p||!p.scratchMode)return false;
  p.scratchMode=false;
  p.scratchReason="";
  if(p.origTp>0 && p.dir*(p.origTp-p.entry)>0){
    p.tp=p.origTp;
  }
  event(b,p.symbol+" 已取消回本退出模式 · 恢复原止盈目标 "+p.tp.toFixed(2));
  return true;
}
function settings(o,live,connected){
  if(o.simpleBudget===true)o={...o,...tradingBudget(o.maxTotalMargin,o.maxLeverage??o.leverage,live,o.lossBudget)};
  const horizon=o.horizon??"";
  if(!["","fast","swing"].includes(horizon))throw Error("请选择短线或长线");
  const {mode,strategy,duration}=o;
  const symbols=normalizeSymbols(o,live);
  const symbol=symbols[0];
  if(!["radar","best","fixed","pick","smart"].includes(mode)||!["once","three","1h","4h","24h","always"].includes(duration)||
     typeof strategy!=="string"||!/^\w{1,45}$/.test(strategy))throw Error("配置无效");
  if(live&&mode==="fixed"&&strategy.startsWith("adaptive_"))throw Error("自适应模型仅供模拟验证");
  if(live && mode==="smart")throw Error("实盘禁止纯 AI 或未支持的标的");
  if((mode==="smart"||mode==="pick"||o.manage||o.filter)&&!connected)throw Error("请先配置 AI");
  const amount=Number(o.amount),risk=Number(o.risk);
  if(!(amount>=5&&amount<=(live?500:100000)&&risk>=.1&&risk<=Math.min(live?10:5000,amount*.1)))throw Error("名义金额或风险上限超出范围");
  const lossLimit=o.lossLimit??2;
  if(!Number.isInteger(lossLimit)||lossLimit<1||lossLimit>10)throw Error("连亏熔断请填 1–10 的整数");
  const maxCap=live?3:50;
  const minLeverage=o.minLeverage===undefined?1:Number(o.minLeverage);
  const maxLeverage=o.maxLeverage===undefined?(o.leverage!==undefined?Number(o.leverage):(live?3:10)):Number(o.maxLeverage);
  if(!Number.isInteger(minLeverage)||!Number.isInteger(maxLeverage)||minLeverage<1||maxLeverage>maxCap||minLeverage>maxLeverage)
    throw Error(live?"实盘杠杆范围请填 1–3 倍整数且下限不高于上限":"模拟杠杆范围请填 1–50 倍整数且下限不高于上限");
  const rawLev=o.leverage===undefined?Math.round((minLeverage+maxLeverage)/2):Number(o.leverage);
  const leverage=Math.max(minLeverage,Math.min(maxLeverage,Math.round(rawLev)));
  const maxTotalMargin=o.maxTotalMargin===undefined?(live?250:Math.max(100,amount)):Number(o.maxTotalMargin);
  const maxTotalNotional=o.maxTotalNotional===undefined?(live?500:Math.max(500,amount*3)):Number(o.maxTotalNotional);
  if(!(Number.isFinite(maxTotalMargin)&&maxTotalMargin>=1&&maxTotalMargin<=(live?500:500000)))throw Error("总保证金上限超出范围");
  if(!(Number.isFinite(maxTotalNotional)&&maxTotalNotional>=5&&maxTotalNotional<=(live?500:1000000)))throw Error("总名义金额上限超出范围");
  const maxPositions=live?1:(o.maxPositions===undefined?3:Number(o.maxPositions));
  if(!Number.isInteger(maxPositions)||maxPositions<1||maxPositions>6)throw Error("最大同时持仓数请填 1–6 的整数");
  const riskStyle=o.riskStyle===undefined?"normal":o.riskStyle;
  if(!RISK_STYLES.includes(riskStyle))throw Error("风险风格设置无效");
  const timer=parseHoldMin(o.maxHoldMin);
  const maxHoldMin=horizon?Math.min(timer||Infinity,horizon==="fast"?480:4320):timer;
  const cooldownMin=parseCooldownMin(o.cooldownMin);
  const autoPartialTp=!!o.autoPartialTp;
  const exitOnProfit=horizon?false:o.exitOnProfit!==undefined?!!o.exitOnProfit:false;
  const stopWorkingType=o.stopWorkingType===undefined?"CONTRACT_PRICE":o.stopWorkingType;
  if(!STOP_WORKING_TYPES.includes(stopWorkingType))throw Error("止损触发价类型无效");
  const trailing=o.trailing!==undefined?!!o.trailing:true;
  const allowAdd=live?false:(o.allowAdd!==undefined?!!o.allowAdd:true);
  const allowHedge=live?false:!!o.allowHedge;
  const review=!!o.review&&!live&&connected&&mode==="radar"&&!o.manage&&!o.filter;
  return {symbol,symbols,mode,strategy,duration,lossLimit,amount,risk,leverage,minLeverage,maxLeverage,
    horizon,verified:live||o.verified===true,simpleBudget:o.simpleBudget===true,lossBudget:o.simpleBudget===true?o.lossBudget:null,
    maxTotalMargin,maxTotalNotional,maxPositions,riskStyle,maxHoldMin,cooldownMin,autoPartialTp,exitOnProfit,stopWorkingType,
    dynamicTp:o.dynamicTp===true,trailing,allowAdd,allowHedge,review,filter:!!o.filter,manage:!!o.manage};
}
function event(b,text){
  b.events.unshift({time:Date.now(),text}); b.events.length=Math.min(b.events.length,80);
}
function disable(b,msg){
  b.enabled=false;b.revision++;b.until=0;event(b,msg);
}
function active(b){
  return b.enabled&&!b.locked&&!b.fault&&(!b.until||Date.now()<b.until);
}
function arm(b,config){
  const listPos=ensurePositions(b);
  if(listPos.length||b.locked||b.fault||b.enabled)throw Error("请先处理未完仓位、熔断或运行中的任务");
  b.losses=b.losses.filter(t=>Date.now()-t<86400000);
  if(b.losses.length>=(config.lossLimit??2))throw Error("当前连亏已达到所选阈值，请等待窗口结束");
  b.remaining=config.duration==="three"?3:config.duration==="once"?1:null;
  const list=Array.isArray(config.symbols)&&config.symbols.length?config.symbols:[config.symbol];
  b.config={...defaults,...config,symbol:list[0],symbols:[...list]};
  b.lastSelection=null;b.routing=null;b.sessionLoss=0;b.smartWait=null;b.declined={};b.note="";b.error=null;b.enabled=true;b.revision++;b.vote=null;b.advice=null;b.lastRequest=0;b.cooldownUntil=b.cooldownUntil||0;
  b.until=parseInt(config.duration)?Date.now()+parseInt(config.duration)*3600000:0;
  event(b,"已启动 "+list.join("/")+" · 杠杆 "+b.config.minLeverage+"–"+b.config.maxLeverage+"× · 总保证金≤"+b.config.maxTotalMargin+" · 风格:"+b.config.riskStyle+(b.config.maxHoldMin?" · 定时"+b.config.maxHoldMin+"分":"")+(b.config.exitOnProfit?" · 失效等回本平":""));
}
function finish(b,receipt,posId){
  if(!Number.isFinite(receipt.pnl))throw Error("损益异常");
  const list=ensurePositions(b);
  const idx=posId?list.findIndex(x=>x.id===posId):list.length===1?0:-1;
  const p=list[idx];
  if(!p)throw Error("未找到对应持仓");
  const now=Date.now();
  const initialRisk=p.initial*Math.abs(p.entry-p.origStop);
  const clean=p.entryContext&&!p.adds&&!p.manualEdit&&!/手动|人工/.test(receipt.reason||"")&&Number.isFinite(initialRisk)&&initialRisk>0;
  const netR=clean?receipt.pnl/initialRisk:null;
  b.history.unshift({context:p.entryContext||null,netR:Number.isFinite(netR)?+netR.toFixed(4):null,symbol:p.symbol,strategy:p.strategy,dir:p.dir,leverage:p.leverage||1,style:p.style||"normal",adds:p.adds||0,entry:p.entry,opened:p.opened,time:now,...receipt});
  b.history.length=Math.min(500,b.history.length);
  b.sessionLoss=(b.sessionLoss||0)+Math.max(0,-receipt.pnl);
  b.total=(b.total||0)+receipt.pnl;b.count=(b.count||0)+1;b.wins=(b.wins||0)+(receipt.pnl>0?1:0);
  list.splice(idx,1);
  b.position=list[0]||null;
  b.vote=null;b.lastRequest=0;b.revision++;
  b.losses=receipt.pnl<0?[...b.losses.filter(t=>now-t<86400000),now]:[];
  if(receipt.pnl<0&&(b.config?.cooldownMin||0)>0){
    b.cooldownUntil=now+b.config.cooldownMin*60000;
    event(b,"亏损触发冷静期 · 暂停开新仓 "+b.config.cooldownMin+" 分钟");
  }
  event(b,(p.symbol?p.symbol+" ":"")+receipt.reason+" · "+receipt.pnl.toFixed(3)+" USDT");
  if(b.remaining>0)b.remaining--;
  if(b.losses.length>=(b.config.lossLimit??2)){b.locked=true;disable(b,"24 小时内连续 "+b.losses.length+" 单亏损，熔断等待手动解锁");}
  else if(b.config.lossBudget>0&&b.sessionLoss>=b.config.lossBudget)disable(b,"已达本次累计亏损暂停额度，停止新开仓");
  else if(b.config.duration==="three" && b.remaining===0)disable(b,"三单已结束");
  else if(b.config.duration==="once" && !list.length)disable(b,"单笔已结束");
}
function paperFill(p,raw,qty){
  const exit=raw*(1-p.dir*.0002);
  p.realized+=(exit-p.entry)*p.dir*qty-(p.entry+exit)*qty*.0005;
  p.qty=Math.max(0,p.qty-qty);
  if(p.leverage>0)p.margin=(p.entry*p.qty)/p.leverage;
}
function paperExit(b,price,reason,posId){
  const p=findPos(b,posId);
  if(!p)throw Error("没有模拟持仓");
  paperFill(p,price,p.qty);
  finish(b,{pnl:p.realized,reason},p.id);
}
function paperManage(b,m,range,p){
  const d=p.dir;
  const stop=d>0?range.low<=p.stop:range.high>=p.stop;
  const tp=d>0?range.high>=p.tp:range.low<=p.tp;
  if(stop){paperExit(b,d*(m.price-p.stop)<0?m.price:p.stop,"模拟止损",p.id);return true;}
  if(tp){paperExit(b,p.tp,p.scratchMode?"策略失效 · 回本微盈平仓":"模拟止盈",p.id);return true;}
  return false;
}
function isExpiredHold(p,now=Date.now()){
  return !!(p&&p.holdUntil>0&&now>=p.holdUntil);
}
function applyAutoPartialTp(b,p,m){
  if(!p||p.half||p.scratchMode||!p.autoPartialTp||!(p.risk>0)||!(p.qty>0))return false;
  const prof=STYLE_PROFILES[p.style]||STYLE_PROFILES.normal;
  const r=(m.price-p.entry)*p.dir/p.risk;
  if(r<prof.beR)return false;
  paperFill(p,m.price,p.qty/2);
  p.half=true;
  const be=p.entry*(1+p.dir*0.0012);
  if(p.dir*(m.price-be)>0&&p.dir*(be-p.stop)>0){
    p.origStop??=p.stop;
    p.stop=be;
  }
  event(b,p.symbol+" 到达 "+r.toFixed(2)+"R · 自动分批止盈 50% 并推保本至 "+p.stop.toFixed(2));
  return true;
}
// One extension after a partial fill. One contraction on a confirmed reversal.
// Targets never cross the current quote or change the stop.
function targetAdjustment(p,m){
  const d=p.dir,c=m.context,atr=c?.atr,r=p.risk;
  if(!atr||!(r>0)||p.aiLocked||p.scratchMode||p.pending||p.tpReduced||
    d*(m.price-p.stop)<=0||d*(p.tp-m.price)<=0)return null;
  const gain=d*(m.price-p.entry),room=d*(p.tp-m.price);
  const gap=Math.max(atr*.35,m.price*.0015,(p.tick||0)*3);
  if(gain>=.55*r&&c.h1===-d&&c.h4===-d&&room>2*gap)
    return {price:m.price+d*gap,key:"tpReduced",reason:"双周期反向，收近止盈"};
  if(!p.tpExtended&&p.half&&!c.hot&&c.h1===d&&c.h4===d&&gain>=r&&
    d*(p.stop-p.entry)>0&&room>=gap&&room<=r*.6){
    const step=Math.min(atr*.75,r*.5);
    if(step>=(p.tick||0)*2&&step>0)return {price:p.tp+d*step,key:"tpExtended",reason:"已减仓且锁盈，顺势延伸目标"};
  }
  return null;
}
function applyTrailingStop(b,p,m){
  if(!p||p.aiLocked||p.scratchMode||p.trailing===false||!(p.risk>0)||!(m?.context?.atr>0))return false;
  const prof=STYLE_PROFILES[p.style]||STYLE_PROFILES.normal;
  const d=p.dir,price=m.price,atr=m.context.atr;
  const r=(price-p.entry)*d/p.risk;
  if(r<prof.beR)return false;
  const buffer=Math.max(atr*prof.atrBuf,price*prof.pctBuf);
  let candidate=null,stage="";
  if(r>=prof.trailR){
    const rawTrail=price-d*buffer;
    const cap=p.tp-d*atr*0.5;
    candidate=d>0?Math.min(rawTrail,cap):Math.max(rawTrail,cap);
    stage=prof.label+"锁盈追踪 ("+r.toFixed(2)+"R)";
  }else{
    const be=p.entry*(1+d*0.0015);
    if(d*(price-be)>=buffer*0.75){
      candidate=be;
      stage=prof.label+"保本锁盈 ("+r.toFixed(2)+"R)";
    }
  }
  if(candidate===null)return false;
  if(d*(candidate-p.stop)>price*0.0005 && d*(price-candidate)>0){
    const prev=p.stop;
    p.origStop??=prev;
    p.stop=candidate;
    p.trailNote="防插针移动止损 · "+stage+" · 保留缓冲 "+buffer.toFixed(2)+"，SL "+prev.toFixed(2)+" → "+candidate.toFixed(2);
    event(b,p.symbol+" "+p.trailNote);
    return true;
  }
  return false;
}
function canScaleIn(b,p,m){
  const prof=STYLE_PROFILES[p?.style]||STYLE_PROFILES.normal;
  if(!p||p.aiLocked||p.scratchMode||!b.config?.allowAdd||(p.adds||0)>=prof.maxAdds)return false;
  const c=m?.context;
  if(!c||c.hot||c.h4!==p.dir||c.h1!==p.dir||!(c.atr>0)||!(p.risk>0))return false;
  const r=(m.price-p.entry)*p.dir/p.risk;
  if(r<prof.addR)return false;
  if(Math.abs(m.price-c.ema)>c.atr*0.8)return false;
  if(p.dir*(p.tp-m.price)<c.atr*1.2)return false;
  if(Date.now()-(p.lastAddAt||p.opened)<1800000)return false;
  const bud=budgetUsage(b);
  if(bud.remainingMargin<1||bud.remainingNotional<5)return false;
  return true;
}
function paperAdd(b,posId,m,fraction=0.5,reason="顺势滚仓加仓"){
  const p=findPos(b,posId);
  if(!p)throw Error("没有模拟持仓");
  if(p.scratchMode)throw Error("本单已处于回本退出模式，不再加仓");
  if((p.adds||0)>=3)throw Error("单笔最多加仓 3 次，控制总仓位风险");
  const d=p.dir,fill=m.price*(1+d*.0002);
  if(d*(p.tp-fill)<=0)throw Error("当前价格已越过止盈位，不适合加仓");
  if(d*(fill-p.stop)<=0)throw Error("当前价格已越过止损位，不能加仓");
  const lev=p.leverage||5;
  const bud=budgetUsage(b);
  const desiredQty=p.qty*Math.max(0.1,Math.min(1,Number(fraction)||0.5));
  const capNotional=Math.min(bud.remainingNotional,bud.remainingMargin*lev,(b.config?.amount||150)*2.5-p.entry*p.qty);
  if(capNotional<5)throw Error("已达本次总保证金或总名义金额上限，已阻止加仓");
  const addQty=Math.min(desiredQty,capNotional/fill,remainingLoss(b)/(d*(fill-p.stop)+fill*.0015));
  const addNotional=addQty*fill;
  const addMargin=addNotional/lev;
  if(!(addQty>0&&addMargin<=bud.remainingMargin+1e-6&&addNotional<=bud.remainingNotional+1e-6))
    throw Error("超出本次总保证金或总名义金额上限，已阻止加仓");
  const newQty=p.qty+addQty;
  const newEntry=(p.entry*p.qty+fill*addQty)/newQty;
  p.entry=newEntry;
  p.qty=newQty;
  p.initial=(p.initial||0)+addQty;
  p.margin=(p.margin||0)+addMargin;
  p.adds=(p.adds||0)+1;
  p.lastAddAt=Date.now();
  const be=newEntry*(1+d*0.0012);
  if(d*(fill-be)>0&&d*(be-p.stop)>0){
    p.origStop??=p.stop;
    p.stop=be;
  }
  event(b,p.symbol+" "+reason+" #"+p.adds+" · 成交 "+fill.toFixed(2)+" · 追加保证金 "+addMargin.toFixed(2)+" · 新均价 "+newEntry.toFixed(2));
  return p;
}
function updatePaperLevels(b,stop,tp,livePrice,posId){
  const p=findPos(b,posId);
  if(!p)throw Error("没有持仓");
  const s=Number(stop),t=Number(tp),d=p.dir;
  if(!(Number.isFinite(s)&&s>0&&Number.isFinite(t)&&t>0))throw Error("止损和止盈须为正数");
  if(d>0?!(s<t):!(s>t))throw Error(d>0?"做多时止损须低于止盈":"做空时止损须高于止盈");
  if(Number.isFinite(livePrice)&&livePrice>0){
    if(d>0&&s>=livePrice)throw Error("做多止损须低于当前价，若要立即平仓请点「提前手动平仓」");
    if(d>0&&t<=livePrice)throw Error("做多止盈须高于当前价，若要立即平仓请点「提前手动平仓」");
    if(d<0&&s<=livePrice)throw Error("做空止损须高于当前价，若要立即平仓请点「提前手动平仓」");
    if(d<0&&t>=livePrice)throw Error("做空止盈须低于当前价，若要立即平仓请点「提前手动平仓」");
  }
  const prevStop=p.stop,prevTp=p.tp;
  p.origStop??=prevStop;p.origTp??=prevTp;
  p.stop=s;p.tp=t;p.vote=null;p.manualEdit=true;
  event(b,"人工修改 "+p.symbol+" · SL "+prevStop.toFixed(2)+" → "+s.toFixed(2)+" · TP "+prevTp.toFixed(2)+" → "+t.toFixed(2));
  return p;
}
function setPositionLock(b,locked,posId){
  const p=findPos(b,posId);
  if(!p)throw Error("没有持仓");
  p.aiLocked=!!locked;p.vote=null;p.manualEdit=true;
  event(b,p.symbol+(p.aiLocked?" 已锁定 · AI 不准再改止盈止损或减仓/平仓":" 已解除锁定 · 允许 AI 随时按规则调整"));
}
function setPositionTrailing(b,trailing,posId){
  const p=findPos(b,posId);
  if(!p)throw Error("没有持仓");
  p.trailing=!!trailing;p.manualEdit=true;
  event(b,p.symbol+(p.trailing?" 已开启防插针移动止损":" 已关闭自动移动止损（保留固定止损）"));
}
function setPositionOptions(b,patch,posId){
  const p=findPos(b,posId);
  if(!p)throw Error("没有持仓");
  const notes=[];
  if(patch.maxHoldMin!==undefined){
    const hm=parseHoldMin(patch.maxHoldMin);
    p.maxHoldMin=hm;
    p.holdUntil=hm>0?Date.now()+hm*60000:0;
    notes.push(hm>0?"定时 "+hm+" 分钟后触发":"取消定时");
  }
  if(patch.autoPartialTp!==undefined){
    p.autoPartialTp=!!patch.autoPartialTp;
    notes.push(p.autoPartialTp?"开启 1R 自动分批止盈":"关闭自动分批止盈");
  }
  if(patch.exitOnProfit!==undefined){
    p.exitOnProfit=!!patch.exitOnProfit;
    notes.push(p.exitOnProfit?"开启失效等回本平仓":"关闭失效等回本平仓");
  }
  if(patch.scratchMode!==undefined){
    if(patch.scratchMode) enterScratchMode(b,p,"人工挂回本微盈即走");
    else exitScratchMode(b,p);
  }
  if(patch.trailing!==undefined){
    p.trailing=!!patch.trailing;
    notes.push(p.trailing?"开启防插针移损":"关闭自动移损");
  }
  if(patch.aiLocked!==undefined){
    p.aiLocked=!!patch.aiLocked;p.vote=null;
    notes.push(p.aiLocked?"锁定 AI 不准再改":"允许 AI 随时改");
  }
  if(patch.style!==undefined){
    if(!STYLE_PROFILES[patch.style])throw Error("单仓风格无效");
    p.style=patch.style;p.styleSource="单仓指定";
    notes.push("单仓风格 → "+STYLE_PROFILES[patch.style].label);
  }
  if(notes.length||patch.scratchMode!==undefined)p.manualEdit=true;
  if(notes.length)event(b,"单仓修改 "+p.symbol+" · "+notes.join(" · "));
  return p;
}
function setAllowedSymbols(b,rawSymbols,live){
  const list=normalizeSymbols({symbols:rawSymbols},live);
  b.config={...b.config,symbol:list[0],symbols:list};
  event(b,"更新允许开仓币种 · "+list.join("/"));
}
function updateRuntimeConfig(b,patch,live){
  const next={...defaults,...b.config};
  const maxCap=live?3:50;
  if(patch.symbols!==undefined){
    const list=normalizeSymbols({symbols:patch.symbols},live);
    next.symbol=list[0];next.symbols=list;
  }
  if(patch.minLeverage!==undefined||patch.maxLeverage!==undefined||patch.leverage!==undefined){
    const minL=patch.minLeverage!==undefined?Number(patch.minLeverage):next.minLeverage;
    const maxL=patch.maxLeverage!==undefined?Number(patch.maxLeverage):(patch.leverage!==undefined?Number(patch.leverage):next.maxLeverage);
    if(!Number.isInteger(minL)||!Number.isInteger(maxL)||minL<1||maxL>maxCap||minL>maxL)
      throw Error(live?"实盘杠杆范围请填 1–3 倍整数且下限不高于上限":"模拟杠杆范围请填 1–50 倍整数且下限不高于上限");
    next.minLeverage=minL;next.maxLeverage=maxL;
    const targetLev=patch.leverage!==undefined?Number(patch.leverage):Math.round((minL+maxL)/2);
    next.leverage=Math.max(minL,Math.min(maxL,Math.round(targetLev)));
  }
  if(patch.maxTotalMargin!==undefined){
    const m=Number(patch.maxTotalMargin);
    if(!(Number.isFinite(m)&&m>=1&&m<=(live?500:500000)))throw Error("总保证金上限超出范围");
    next.maxTotalMargin=m;
  }
  if(patch.maxTotalNotional!==undefined){
    const n=Number(patch.maxTotalNotional);
    if(!(Number.isFinite(n)&&n>=5&&n<=(live?500:1000000)))throw Error("总名义金额上限超出范围");
    next.maxTotalNotional=n;
  }
  if(patch.maxPositions!==undefined){
    const mp=live?1:Number(patch.maxPositions);
    if(!Number.isInteger(mp)||mp<1||mp>6)throw Error("最大同时持仓数请填 1–6 的整数");
    next.maxPositions=mp;
  }
  if(patch.riskStyle!==undefined){
    if(!RISK_STYLES.includes(patch.riskStyle))throw Error("风险风格设置无效");
    next.riskStyle=patch.riskStyle;
  }
  if(patch.maxHoldMin!==undefined)next.maxHoldMin=parseHoldMin(patch.maxHoldMin);
  if(patch.cooldownMin!==undefined)next.cooldownMin=parseCooldownMin(patch.cooldownMin);
  if(patch.autoPartialTp!==undefined)next.autoPartialTp=!!patch.autoPartialTp;
  if(patch.exitOnProfit!==undefined)next.exitOnProfit=!!patch.exitOnProfit;
  if(patch.stopWorkingType!==undefined){
    if(!STOP_WORKING_TYPES.includes(patch.stopWorkingType))throw Error("止损触发价类型无效");
    next.stopWorkingType=patch.stopWorkingType;
  }
  if(patch.dynamicTp!==undefined)next.dynamicTp=patch.dynamicTp===true;
  if(patch.trailing!==undefined)next.trailing=!!patch.trailing;
  if(patch.allowAdd!==undefined)next.allowAdd=live?false:!!patch.allowAdd;
  if(patch.allowHedge!==undefined)next.allowHedge=live?false:!!patch.allowHedge;
  if(next.horizon){
    const cap=next.horizon==="fast"?480:4320;
    next.maxHoldMin=Math.min(next.maxHoldMin||cap,cap);
    next.exitOnProfit=false;
  }
  if(patch.simpleBudget===true||next.simpleBudget){
    Object.assign(next,tradingBudget(next.maxTotalMargin,next.maxLeverage,live,next.lossBudget??undefined));
  }
  if(live&&(next.maxTotalMargin>b.config.maxTotalMargin||next.maxLeverage>b.config.maxLeverage||
      next.amount>b.config.amount||next.risk>b.config.risk||next.maxTotalNotional>b.config.maxTotalNotional))
    throw Error("提高实盘授权额度或杠杆需要停止托管后重新确认");
  if(next.maxTotalMargin<budgetUsage(b).usedMargin-1e-8)throw Error("可用金额不能低于现有持仓占用，请先减仓");
  b.revision++;
  b.config=next;
  event(b,"更新范围配置 · "+next.symbols.join("/")+" · 杠杆 "+next.minLeverage+"–"+next.maxLeverage+"× · 总保证金≤"+next.maxTotalMargin+" · 风格:"+next.riskStyle+(next.maxHoldMin?" · 定时"+next.maxHoldMin+"分":"")+(next.exitOnProfit?" · 失效等回本平":""));
}
function synthetic(m,dir){
  const risk=Math.max(m.price*.005,m.context.atr*1.5);
  if(risk>m.price*.04)throw Error("波动超出模拟安全范围");
  return {id:"AI",dir,sl:m.price-dir*risk,tp:m.price+dir*risk*2,risk,end:Math.floor(Date.now()/900000)*900000,
    rule:"AI 自主信号 · 波动止损 1.5×ATR（下限 0.5%）· 固定 2R 止盈"};
}
function paperOpen(b,m,q,opts={}){
  const list=ensurePositions(b);
  const c={...defaults,...b.config};
  const d=q.dir,entry=m.price*(1+d*.0002),risk=(entry-q.sl)*d;
  const style=resolveStyle(c,m,d,opts.aiStyle);
  const prof=STYLE_PROFILES[style]||STYLE_PROFILES.normal;
  const lev=resolveLeverage(c,style,opts.aiLev,false);
  const bud=budgetUsage(b);
  const effMaxNotional=Math.min(c.amount,bud.remainingNotional,bud.remainingMargin*lev);
  if(effMaxNotional<5||bud.remainingMargin<0.5)throw Error("已达本次总保证金或总名义金额上限，暂停新开仓");
  const riskBudget=Math.min(c.risk*prof.riskMul,remainingLoss(b));
  const qty=Math.min(effMaxNotional/entry,riskBudget/(risk+entry*.0015));
  if(!(qty>0&&risk>0&&(q.tp-entry)*d>risk))throw Error("模拟剩余空间或额度不足");
  const notional=entry*qty;
  const margin=notional/lev;
  if(margin>bud.remainingMargin+1e-6||notional>bud.remainingNotional+1e-6)throw Error("超出本次总保证金或总名义金额上限");
  const rule=q.rule||(q.tf?q.tf+" 策略信号入场 · 固定止损 / 止盈":"策略信号入场 · 固定止损 / 止盈");
  const now=Date.now();
  const holdMin=Number.isInteger(opts.aiHoldMin)&&(opts.aiHoldMin===0||(opts.aiHoldMin>=15&&opts.aiHoldMin<=10080))?opts.aiHoldMin:(c.maxHoldMin||0);
  const pos={
    id:"pos_"+now+"_"+m.symbol+"_"+list.length,
    symbol:m.symbol,entry,dir:d,stop:q.sl,tp:q.tp,origStop:q.sl,origTp:q.tp,
    qty,initial:qty,leverage:lev,margin,realized:0,risk,adds:0,
    entryContext:entryContext(m,q),strategy:q.id,tf:q.tf||"",rule,style,styleSource:c.riskStyle==="auto"?(opts.aiStyle?"AI 判断":"本地规则"):"人工指定",
    aiLocked:false,trailing:c.trailing!==false,autoPartialTp:!!c.autoPartialTp,
    exitOnProfit:c.exitOnProfit!==false,scratchMode:false,scratchReason:"",
    maxHoldMin:holdMin,holdUntil:holdMin>0?now+holdMin*60000:0,
    adherence:"follow",opened:now,checked:now
  };
  list.push(pos);
  b.position=list[0]||null;
  event(b,"模拟开仓 "+m.symbol+" "+(d>0?"做多":"做空")+" "+lev+"× ["+prof.label+"] "+q.id+" · 均价 "+entry.toFixed(2)+" · 保证金 "+margin.toFixed(2)+" USDT"+(holdMin?" · 定时"+holdMin+"分":""));
  return pos;
}
function reviewState(p,m){
  const r=(m.price-p.entry)*p.dir/p.risk;
  return {r,tag:[m.regime?.key,m.context.h1,m.context.h4,m.context.hot,p.entry,p.stop,p.tp,p.half,p.adds,p.style,p.holdUntil,r>=1,r>=1.2,r<=-.35].join("/")};
}
function reviewDue(p,m,now=Date.now()){
  const dt=now-(p.lastAsk||p.opened||0);
  if(dt<300000||p.aiLocked||p.scratchMode)return false;
  const prev=p.reviewState,next=reviewState(p,m);
  return !prev||!!p.vote||dt>=1800000||prev.tag!==next.tag||Math.abs(next.r-prev.r)>=.4;
}
function invalidated(p,m){
  // Two completed post-entry candles, not an intrabar wick or model override.
  const bars=m.data["15m"].bars.slice(-3,-1);
  return (m.context.h1===-p.dir||m.context.h4===-p.dir)&&
    (m.price-p.entry)*p.dir<=-.35*p.risk&&bars.length===2&&
    bars.every((x,i)=>x.t>=p.opened&&x.t===m.data["15m"].bars.at(-1).t-(2-i)*900000&&
      (x.c-p.entry)*p.dir<=-.25*p.risk);
}
function permission(b,m,answer,pos){
  const p=pos||findPos(b);
  if(!p)return null;
  const deny=()=>{p.vote=null;return null};
  if(p.aiLocked||p.scratchMode||!answer||!current(m)||!Number.isFinite(answer.at)||answer.at>Date.now()||
      Date.now()-answer.at>25000||answer.at<p.opened||!(p.risk>0)||!(m.price>0))return deny();
  const act=answer.action,r=(m.price-p.entry)*p.dir/p.risk;
  if(!b.config.manage&&b.config.mode!=="smart")return deny();
  if(act==="scratch"||act==="exit"){
    if(act==="exit"&&b.config.mode!=="smart")return deny();
    const takeProfit=act==="exit"&&r>=1&&m.context.h1===-p.dir;
    if(!takeProfit&&(!invalidated(p,m)||act==="exit"&&p.exitOnProfit))return deny();
  }else if(!["protect","half"].includes(act)||r<1||p.dir*(p.entry*(1+p.dir*.001)-p.stop)<=0 && act==="protect"||
     (act==="half"&&(p.half||r<1.2||p.step && p.qty<2*Math.max(p.step,p.minQty||0))))return deny();
  const tag=reviewState(p,m).tag;
  if(p.vote?.act===act&&p.vote.tag===tag&&answer.at-p.vote.at>=240000&&answer.at-p.vote.at<=720000){
    p.vote=null;return act;
  }
  p.vote={act,at:answer.at,tag};return null;
}
function failSafe(b,msg){
  b.fault=msg;disable(b,"执行锁定 · "+msg);
}
// Paired diagnostic, never submitted as orders. Both arms start at the next
// complete 15m open and use identical price bars, costs and stop-first rules.
function logComparison(b,m,rows,choice,answer){
  if(!rows.length)return;
  const snapshot=q=>q?{id:q.id,name:q.zh||q.id,dir:q.dir,sl:q.sl,tp:q.tp,rr:+netRR(q,m.price).toFixed(2)}:null;
  const base=rows.reduce((a,r)=>a.score>=r.score?a:r);
  const at=Date.now(),start=(Math.floor(at/900000)+1)*900000;
  const list=b.comparisons??=[];
  list.unshift({at,start,symbol:m.symbol,regime:m.regime?.key,base:snapshot(base),ai:snapshot(choice),reason:answer.reason,why_this_could_fail:answer.why_this_could_fail||""});
  list.length=Math.min(120,list.length);
}
function settleComparisons(b,m){
  let changed=false;
  for(const pair of b.comparisons||[]){
    if(pair.symbol!==m.symbol||pair.done||m.at<pair.start+3600000)continue;
    const bars=m.data["15m"].bars.slice(0,-1).filter(x=>x.t>=pair.start).slice(0,4);
    const score=q=>{
      if(!q)return 0;
      const e=bars[0].o,d=q.dir;
      if(!(d*(e-q.sl)>0&&d*(q.tp-e)>0))return null;
      let exit=bars.at(-1).c;
      for(const x of bars){
        if(d*((d>0?x.l:x.h)-q.sl)<=0){exit=d*Math.min(d*x.o,d*q.sl);break}
        if(d*((d>0?x.h:x.l)-q.tp)>=0){exit=q.tp;break}
      }
      return +((d*(exit-e)-.0007*(e+exit))/Math.abs(e-q.sl)).toFixed(3);
    };
    pair.done=true;changed=true;
    if(bars.length!==4||bars.some((x,i)=>x.t!==pair.start+i*900000)){pair.invalid=true;continue}
    pair.ruleR=score(pair.base);pair.aiR=score(pair.ai);
    pair.invalid=![pair.ruleR,pair.aiR].every(Number.isFinite);
  }
  return changed;
}
function buildRunner({save,snapshot,ask,api,range,weights,screen,notify}){
  const emit=(kind,title,detail)=>{try{notify?.(kind,title,detail)}catch{}};
  return async function run(b,live){
    if(b.fault||(live&&b.locked))return;
    const listPos=ensurePositions(b);
    if(b.enabled && b.until && Date.now()>=b.until){disable(b,"授权已到期，停止新开仓");save();}
    if((!b.enabled||b.locked)&&!listPos.length)return;
    const rev=b.revision,c={...defaults,...b.config};
    const allowed=()=>active(b)&&rev===b.revision;
    if(live && c.mode==="smart")throw Error("实盘禁止纯 AI");
    if(live&&new Set(listPos.map(p=>p.id)).size!==listPos.length)throw Error("发现重复持仓记录，请核对交易所，已暂停执行");

    const snaps=new Map();
    const getSnap=async(sym,force=false)=>{
      if(!force&&snaps.has(sym))return snaps.get(sym);
      const m=await snapshot(sym,force);
      snaps.set(sym,m);return m;
    };
    const limitsPayload=()=>{
      const bud=budgetUsage(b);
      return {horizon:c.horizon,minLeverage:c.minLeverage,maxLeverage:c.maxLeverage,riskStyle:c.riskStyle,
        maxHoldMin:c.maxHoldMin||0,autoPartialTp:!!c.autoPartialTp,exitOnProfit:c.exitOnProfit!==false,cooldownMin:c.cooldownMin||0,
        remainingMargin:+bud.remainingMargin.toFixed(2),remainingNotional:+bud.remainingNotional.toFixed(2)};
    };

    // 1. Manage open positions (calm scratch-on-breakeven, time-stop, auto partial TP, anti-wick trailing, scale-in, AI review)
    const unavailable=[];
    for(const p of [...listPos]){
      if(!listPos.includes(p))continue;
      if(live){
        const receipt=await api().reconcile(p);
        if(receipt){
          finish(b,receipt,p.id);
          emit(b.locked?"lock":"close",(live?"实盘":"模拟")+"平仓 · "+p.symbol,p.strategy+" "+receipt.reason+" · 净盈亏 "+receipt.pnl.toFixed(2)+" USDT"+(Number.isFinite(receipt.funding)?"（含资金费 "+receipt.funding.toFixed(3)+"）":""));
          save();continue;
        }
        if(!allowed())return;
      }
      let m,extremes;
      try{
        m=await getSnap(p.symbol);
        if(!current(m))throw Error("行情过期");
        if(!live)extremes=await range(p,m);
      }catch(e){
        if(live||listPos.length===1)throw e;
        unavailable.push(p.symbol);
        continue;
      }
      if(live&&!allowed())return;
      if(!live){
        if(!listPos.includes(p))continue;
        if(paperManage(b,m,extremes,p)){
          const last=b.history[0];
          if(last)emit(b.locked?"lock":"close","模拟平仓 · "+last.symbol,last.strategy+" "+last.reason+" · 净盈亏 "+last.pnl.toFixed(2)+" USDT");
          save();continue;
        }
        p.checked=m.at;
        if(!allowed()){save();continue;}
      }

      // Already in calm Scratch Mode (waiting for breakeven/small profit): exit immediately once net-profitable
      if(p.scratchMode && isNetProfitable(p,m.price)){
        if(!live){paperExit(b,m.price,"策略失效 · 回本微盈平仓",p.id);save();continue;}
        const receipt=await api().closeAll(p,save);
        if(receipt)finish(b,{...receipt,reason:"策略失效 · 回本微盈平仓"},p.id);
        save();continue;
      }

      // Local Time-Stop: if profitable (or exitOnProfit is OFF), close; if in drawdown and exitOnProfit is ON, enter calm Scratch Mode instead of panicking!
      if(isExpiredHold(p)){
        if(isNetProfitable(p,m.price) || !p.exitOnProfit){
          const reason=isNetProfitable(p,m.price)?"定时到期 · 浮盈平仓":"定时到期自动平仓";
          if(!live){paperExit(b,m.price,reason,p.id);save();continue;}
          const receipt=await api().closeAll(p,save);
          if(receipt)finish(b,{...receipt,reason},p.id);
          save();continue;
        }else if(!p.scratchMode){
          const prevTp=p.tp;
          enterScratchMode(b,p,"定时到期但当前浮亏，等反弹回本再走");
          if(live && Math.abs(p.tp-prevTp)>1e-8){
            const nextTp=p.tp;p.tp=prevTp;
            await api().updateLevels(p,p.stop,nextTp,save);
          }
          save();
        }
      }

      if(!live){
        applyAutoPartialTp(b,p,m);
        applyTrailingStop(b,p,m);
        if(allowed()&&canScaleIn(b,p,m)){
          try{paperAdd(b,p.id,m,0.5,"自动顺势滚仓");}catch{}
        }
        save();
      }else{
        if(!allowed())continue;
        if(p.autoPartialTp&&!p.half&&!p.scratchMode&&!p.aiLocked&&p.qty>=2*Math.max(p.step,p.minQty||0)&&(m.price-p.entry)*p.dir/p.risk>=(STYLE_PROFILES[p.style]||STYLE_PROFILES.normal).beR){
          await api().intervene(p,"half",save);
          event(b,p.symbol+" 实盘自动分批止盈 50% 并推保本");save();
        }
        if(!allowed())continue;
        const prevStop=p.stop;
        if(applyTrailingStop(b,p,m)){
          const nextStop=p.stop;p.stop=prevStop;
          await api().updateLevels(p,nextStop,p.tp,save);
          save();
        }
      }
      if(!allowed()||!listPos.includes(p))continue;
      if(c.dynamicTp&&current(m)){
        const change=targetAdjustment(p,m);
        if(change&&change.price>0){
          const old=p.tp;
          if(live)await api().updateLevels(p,p.stop,change.price,save);
          else p.tp=change.price;
          p[change.key]=true;
          event(b,p.symbol+" "+change.reason+" · "+old.toFixed(4)+" → "+p.tp.toFixed(4));save();
          if(!allowed())continue;
        }
      }
      if(p.aiLocked){b.note="已人工锁定，AI 不再改动；本地止盈止损继续守护";continue;}
      const smart=c.mode==="smart";
      if(!smart&&!c.manage)continue;
      if(!reviewDue(p,m))continue;
      const review=reviewState(p,m);
      p.reviewState=review;
      p.lastAsk=Date.now();
      let answer;
      try{
        answer=await ask(m,[],p,smart,(live?"live":"paper")+":"+p.symbol+":"+p.id,limitsPayload());
      }catch{
        p.vote=null;p.reviewState=null;
        b.note="AI 暂不可用，本地风控继续；跳过需要 AI 授权的动作";event(b,b.note);save();continue;
      }
      if(!allowed()||!listPos.includes(p)||p.aiLocked)continue;
      p.adherence="follow";
      p.lastAdvice=answer;
      b.advice=answer;
      b.note="AI 复核 · "+answer.reason;
      if(answer.action==="hold"){p.vote=null;save();continue;}
      save();
      if(Date.now()-answer.at>25000){p.vote=null;save();continue;}
      m=await getSnap(p.symbol,true);
      if(!allowed()||!current(m)||Date.now()-answer.at>25000||p.aiLocked)continue;
      if(!live){
        if(paperManage(b,m,{low:m.price,high:m.price},p)){save();continue;}
      }else{
        const closed=await api().reconcile(p);
        if(closed){finish(b,closed,p.id);save();continue;}
        if(!allowed()||p.aiLocked)continue;
      }
      if(!current(m)||Date.now()-answer.at>25000)continue;
      const after=reviewState(p,m);
      if(review.tag!==after.tag||Math.abs(review.r-after.r)>.25){
        p.vote=null;b.note="行情或仓位已变化，放弃旧建议";save();continue;
      }
      const act=permission(b,m,answer,p);
      if(!act){
        b.note=p.vote?"等待第二次确认，暂不调仓":"未满足本地风控条件，维持原有保护";
        save();continue;
      }
      if(act==="scratch"){
        const prevTp=p.tp;
        enterScratchMode(b,p,"持续逆向且两次复核确认："+answer.reason);
        if(live&&Math.abs(p.tp-prevTp)>1e-8){
          const nextTp=p.tp;p.tp=prevTp;
          await api().updateLevels(p,p.stop,nextTp,save);
        }
        save();continue;
      }
      if(act==="exit"&&!live)paperExit(b,m.price,"AI 模拟退出",p.id);
      else if(live)await api().intervene(p,act,save);
      else{
        if(act==="half"){paperFill(p,m.price,p.qty/2);p.half=true;}
        const be=p.entry*(1+p.dir*.001);
        if(p.dir*(be-p.stop)>0)p.stop=be;
      }
      event(b,p.symbol+" AI 干预 "+act);save();
    }

    // 2. Open new position if within maxPositions, not in loss cooldown, and within budget
    if(unavailable.length)throw Error("行情暂不可用，暂停新开仓："+unavailable.join("/"));
    // Open positions reserve one slot each until settlement decrements remaining.
    if(b.remaining!=null&&listPos.length>=b.remaining)return;
    const maxPos=live?1:Math.max(1,Math.min(6,Number(c.maxPositions)||1));
    if(!allowed()||listPos.length>=maxPos)return;
    if(b.cooldownUntil>Date.now()){
      const left=Math.ceil((b.cooldownUntil-Date.now())/60000);
      b.note="亏损冷静期剩余 "+left+" 分钟，暂停开新仓（现有持仓继续守护）";return;
    }
    const bud=budgetUsage(b);
    const remaining=remainingLoss(b);
    if(remaining<.1){
      b.note="剩余亏损额度不足，停止新开仓";
      if(!listPos.length){disable(b,b.note);save()}
      return;
    }
    if(!live&&(bud.remainingMargin<0.5||bud.remainingNotional<5)){
      b.note="总保证金或总名义金额额度已用尽，仅守护现有持仓";return;
    }
    const smart=c.mode==="smart";
    const pool=Array.isArray(c.symbols)&&c.symbols.length?c.symbols:[c.symbol];
    const strict=live||c.verified;
    const report=(strict||(c.horizon&&c.mode!=="fixed"&&c.symbols?.length===1&&c.symbol==="BTCUSDT"&&c.mode!=="smart"))?screen?.():null;
    if(report&&!report.rows&&!strict){
      b.note=report.error||"正在核验 BTC 分行情历史，暂不开新仓";return;
    }
    const proofCurrent=()=>!strict||!!(report?.symbol==="BTCUSDT"&&Array.isArray(report.rows)&&
      report.end===Math.floor(Date.now()/86400000)*86400000);
    if(strict){
      if(!proofCurrent()){b.note=report?.error||"正在检查 BTC 近 180 天表现，完成前不入场";return}
      if(pool.length!==1||pool[0]!=="BTCUSDT"||smart)throw Error("策略校验只支持 BTCUSDT 规则交易");
      if(!report.rows.some(row=>row.pass&&(!c.horizon||row.horizon===c.horizon)&&(c.mode!=="fixed"||row.id===c.strategy))){
        b.note="本周期暂无通过 180 天分段检验的策略，暂停新开仓";return;
      }
    }
    const allowHedge=!live&&!!c.allowHedge;
    const canOpenOn=(sym,dir,strat)=>{
      for(const ex of listPos){
        if(ex.symbol===sym){
          if(ex.dir===dir && (ex.strategy===strat || !allowHedge))return false;
          if(ex.dir!==dir && !allowHedge)return false;
        }
      }
      return true;
    };
    let target=null,picks=[],filtered="";
    for(const sym of pool){
      let m;
      try{m=await getSnap(sym);}catch(e){if(pool.length===1&&!listPos.length)throw e;continue;}
      if(!current(m)){if(pool.length===1&&!listPos.length)throw Error("行情过期");continue;}
      if(!smart&&m.context.hot){filtered=sym+" · 波动过高，暂不开仓";continue;}
      if(smart){
        if(!listPos.some(ex=>ex.symbol===sym&&!allowHedge)){target=m;break;}
        continue;
      }
      if(report){
        const scene=routeState(m),prior=b.routing;
        const group=report.rows.filter(r=>r.phase===scene.key&&(!c.horizon||r.horizon===c.horizon)&&(c.mode!=="fixed"||r.id===c.strategy));
        const pool=group.filter(r=>strict?r.pass:Number.isFinite(r.score));
        b.routing={...scene,at:m.at,count:pool.length};
        if(prior?.key!==scene.key||prior.pause!==scene.pause){
          b.routeLog??=[];
          const text=(prior?prior.label+" → ":"")+scene.label+" · "+scene.detail+" · "+(scene.pause||pool.length+" 条同类策略可供筛选");
          b.routeLog.unshift({at:m.at,text});b.routeLog.length=Math.min(12,b.routeLog.length);
          event(b,text);save();
        }
        if(scene.pause||!pool.length){
          filtered=scene.label+" · "+(scene.pause||"当前行情缺少合格策略，等待下一次确认");continue;
        }
      }
      const eligibleNow=candidates(m,{...c,verified:strict},b.history,weights?.(m.symbol,live),report);
      if(c.mode!=="fixed"&&!eligibleNow.length){
        const rejected=m.rows.find(q=>(!c.horizon||(q.tf==="15m"?"fast":"swing")===c.horizon)&&Number.isFinite(q.score)&&eligible(q,m.price)&&exclusion(q,m));
        if(rejected)filtered=sym+" · "+(rejected.zh||rejected.id)+" 暂停 · "+exclusion(rejected,m);
      }
      const list=eligibleNow.filter(q=>{
        const key=sym+":"+q.id,skip=b.declined?.[key];
        if(c.mode==="pick"&&skip?.end===q.end&&skip.regime===m.regime?.key&&!!skip.early===!!m.regime?.early)return false;
        return b.used[key]!==q.end&&canOpenOn(sym,q.dir,q.id);
      });
      if(list.length){
        const score=x=>["pick","radar"].includes(c.mode)?adaptiveScore(x):x.score;
        if(!target||score(list[0])>score(picks[0])){target=m;picks=list;}
      }
    }
    if(!target){
      if(!listPos.length)b.note=filtered?filtered:pool.length>1?"已扫描 "+pool.join("/")+"，暂无符合条件的新信号":"等待符合条件的新信号";
      return;
    }
    let m=target;
    const sym=m.symbol;
    const needs=smart||c.filter||c.mode==="pick";
    let answer;
    if(needs){
      const cooldown=smart?300000:60000;
      if(Date.now()-(b.lastRequest||0)<cooldown)return;
      const pause=b.smartWait;
      if(smart&&pause?.symbol===sym&&Date.now()-pause.at<900000&&pause.regime===m.regime?.key&&
         pause.h1===m.context.h1&&pause.h4===m.context.h4&&pause.hot===m.context.hot&&
         Math.abs(m.price-pause.price)<.5*m.context.atr)return;
      b.smartWait=null;
      b.lastRequest=Date.now();
      try{
        answer=await ask(m,picks,null,smart,(live?"live":"paper")+":"+sym,limitsPayload());
      }catch{
        b.note="AI 暂不可用，本地风控继续；跳过需要 AI 授权的动作";event(b,b.note);save();return;
      }
      if(!allowed()||listPos.length>=maxPos)return;
      b.advice=answer;b.note=answer.reason;save();
      if(Date.now()-answer.at>25000)return;
      if(smart&&answer.action==="wait"){
        b.smartWait={symbol:sym,at:Date.now(),price:m.price,regime:m.regime?.key,h1:m.context.h1,h4:m.context.h4,hot:m.context.hot};
        save();return;
      }
      m=await getSnap(sym,true);
      if(!allowed()||!current(m)||Date.now()-answer.at>25000)return;
      if((target.regime?.key!==m.regime?.key||target.regime?.early!==m.regime?.early||target.context.h1!==m.context.h1||target.context.h4!==m.context.h4||m.context.hot||Math.abs(target.price-m.price)>.5*m.context.atr)){
        b.note="行情已切换，放弃旧判断，等待重新复核";b.advice=null;save();return;
      }
    }
    const refreshed=smart?[]:candidates(m,{...c,verified:strict},b.history,weights?.(m.symbol,live),report).filter(r=>picks.some(p=>p.id===r.id&&p.end===r.end&&p.dir===r.dir));
    let q;
    if(smart){
      if(!["long","short"].includes(answer.action))return;
      const dir=answer.action==="long"?1:-1;
      if(!canOpenOn(sym,dir,"AI"))return;
      q=synthetic(m,dir);
    }else{
      if(needs&&answer.action!=="allow"){
        for(const r of picks){
          const k=sym+":"+r.id;
          if(c.mode==="pick")(b.declined??={})[k]={end:r.end,regime:m.regime?.key,early:!!m.regime?.early};
          else b.used[k]=r.end;
        }
        if(c.mode==="pick")logComparison(b,m,refreshed,null,answer);
        event(b,sym+" · AI 暂不入场 · "+answer.reason);save();return;
      }
      const choice=needs?picks.find(x=>x.id===answer.id):picks[0];
      q=refreshed.find(x=>x.id===choice?.id);
      if(!q||q.training!==choice.training||!eligible(q,m.price)||!canOpenOn(sym,q.dir,q.id)){
        b.advice=null;b.note="原候选已失效，本次不入场";save();return;
      }
    }
    const key=sym+":"+q.id;
    if(!allowed()||!proofCurrent()||b.used[key]===q.end||listPos.length>=maxPos)return;
    if(!smart&&m.context.hot){b.note="高波动，暂停开仓";return;}
    if(c.mode==="pick"){
      if(netRR(q,m.price)<1||netRR(q,m.price)<.8*netRR(picks.find(p=>p.id===q.id),target.price)){
        b.note="扣除成本后盈利空间缩小，本次不追价";b.advice=null;save();return;
      }
      logComparison(b,m,refreshed,q,answer);
    }
    if(!smart){
      const stats=[1,3,7].map(d=>{const s=q.periods?.[d];return d+"天 "+(s?.n?s.n+"笔 "+s.win+"% "+s.net+"R":"无样本")});
      b.note=(c.mode==="pick"?"AI 动态选择":c.mode==="fixed"?"手动指定":"规则择优")+" · "+(q.zh||q.id)+" · "+stats.join(" / ");
      if(q.audit){
        const scene=routeState(m),prev=b.lastSelection;
        const changed=prev?.id!==q.id||prev?.phase!==scene.key;
        const prior=prev&&picks.find(x=>x.id===prev.id);
        const why=!prev?"首次选择":prev.phase!==scene.key?"市场状态变化":!prior?"上一策略当前不满足入场条件":
          needs?"AI 复核后改选":"当前候选综合分更高";
        const basis=scene.label+"历史 "+q.audit.n+" 笔 / 胜率 "+q.audit.win+"% / "+q.audit.net+"R";
        b.note+=" · "+basis;
        if(changed){
          b.routeLog??=[];
          b.routeLog.unshift({at:m.at,text:(prev?prev.name+" → ":"")+(q.zh||q.id)+" · "+why+" · "+basis+" · "+scene.detail+(answer?.reason?" · "+answer.reason:"")});
          b.routeLog.length=Math.min(12,b.routeLog.length);
        }
        b.lastSelection={id:q.id,name:q.zh||q.id,phase:scene.key};
      }
      event(b,sym+" · "+b.note+(answer?.reason?" · "+answer.reason:""));
    }
    b.used[key]=q.end;b.vote=null;b.lastRequest=0;
    let openedPos=null;
    if(live){
      const style=resolveStyle(c,m,q.dir,answer?.style);
      const lev=resolveLeverage(c,style,answer?.leverage,true);
      const holdMin=c.maxHoldMin||0;
      const now=Date.now();
      const order={id:"live_"+now+"_"+m.symbol,symbol:m.symbol,entryContext:entryContext(m,q),strategy:q.id,dir:q.dir,stop:q.sl,tp:q.tp,origStop:q.sl,origTp:q.tp,
        risk:q.risk,leverage:lev,style,styleSource:c.riskStyle==="auto"?(answer?.style?"AI 判断":"本地规则"):"人工指定",
        stopWorkingType:c.stopWorkingType||"CONTRACT_PRICE",
        aiLocked:false,trailing:c.trailing!==false,autoPartialTp:!!c.autoPartialTp,
        exitOnProfit:c.exitOnProfit!==false,scratchMode:false,scratchReason:"",
        maxHoldMin:holdMin,holdUntil:holdMin>0?now+holdMin*60000:0,adherence:"follow"};
      let entered;
      const persistOrder=()=>{
        if(!listPos.some(row=>row.id===order.id))listPos.push(order);
        b.position=listPos[0];save();
      };
      try{
        entered=await api().enter(order,q,{...c,risk:Math.min(c.risk,remaining)},()=>allowed()&&current(m)&&proofCurrent(),persistOrder);
      }catch(e){
        if(!order.client&&e.message.includes("低于交易所最小")){
          b.note="预算不足以满足币安最低下单量，跳过本次信号";event(b,b.note);save();return;
        }
        throw e;
      }
      if(entered){order.risk=Math.abs(order.entry-order.stop);openedPos=order;event(b,"已核准交易所成交及双保护单");emit("open","实盘开仓 · "+order.symbol,(order.dir>0?"做多":"做空")+" "+order.leverage+"× · "+order.strategy+" @ "+order.entry.toFixed(2)+" · SL "+order.stop.toFixed(2)+" / TP "+order.tp.toFixed(2)+"（"+order.stopWorkingType+"）");}
      else{const idx=listPos.indexOf(order);if(idx>=0)listPos.splice(idx,1);b.position=listPos[0]||null;event(b,"限价未成交，不追价");}
    }else{
      openedPos=paperOpen(b,m,q,{aiLev:answer?.leverage,aiStyle:answer?.style});
      if(openedPos)emit("open","模拟开仓 · "+openedPos.symbol,(openedPos.dir>0?"做多":"做空")+" "+openedPos.leverage+"× · "+openedPos.strategy+" @ "+openedPos.entry.toFixed(2)+" · SL "+openedPos.stop.toFixed(2)+" / TP "+openedPos.tp.toFixed(2));
    }
    save();
    if(!live&&c.review&&openedPos&&allowed()){
      b.advice=null;
      b.note="策略已模拟成交，AI 正在复核";
      try{
        const advice=await ask(m,[],openedPos,false,"review:"+sym+":"+openedPos.id,limitsPayload());
        if(!allowed()||!listPos.includes(openedPos))return;
        openedPos.adherence=advice.adherence||"follow";
        openedPos.lastAdvice=advice;
        b.advice=advice;
        b.note="模拟成交后复核 · 仅供参考";
      }catch{
        if(!allowed()||!listPos.includes(openedPos))return;
        b.note="AI 暂不可用，按本地策略继续模拟";
      }
      save();
    }
  };
}
module.exports={STOP_WORKING_TYPES,reviewDue,logComparison,settleComparisons,targetAdjustment,ALL_SYMBOLS,LIVE_SYMBOLS,RISK_STYLES,STYLE_PROFILES,defaults,box,ensurePositions,findPos,budgetUsage,resolveStyle,resolveLeverage,breakevenExitPrice,isNetProfitable,enterScratchMode,exitScratchMode,settings,active,arm,disable,finish,event,failSafe,buildRunner,permission,paperOpen,paperExit,paperAdd,applyAutoPartialTp,applyTrailingStop,isExpiredHold,canScaleIn,updatePaperLevels,setPositionLock,setPositionTrailing,setPositionOptions,setAllowedSymbols,updateRuntimeConfig,synthetic};

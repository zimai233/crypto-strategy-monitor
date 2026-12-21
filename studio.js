"use strict";
if(location.origin!=="http://127.0.0.1:8787"){
  document.body.textContent="此页面仅允许在本机服务中使用，请打开 http://127.0.0.1:8787/";
  throw Error("Local service required");
}
const $=id=>document.getElementById(id);
let which="paper",state,market,polling=false,seenSignal="",runtimeDirty=false,selectedStyle="normal",customOpen=false,editScopeOpen=false;
const priceCache=new Map(),openEdits=new Set(),draftLevels=new Map();
const labels={adaptive_fast:"自适应 · 短线（15 分钟）",adaptive_swing:"自适应 · 中长线（1 小时 + 4 小时）",radar:"有效信号择优",best:"只等排名首位",fixed:"手动指定策略",pick:"AI 动态择策",smart:"AI 智能 · 高风险 · 仅模拟"};
const desc={adaptive_fast:"模拟研究 · 用 15 分钟价格与成交量切换偏离回归、快速修复和放量动量，不跟随大周期方向。信号不足会等待。",adaptive_swing:"模拟研究 · 4 小时定方向，1 小时择机，比较放量动量和均线收复。",radar:"本地判断趋势和近期表现，排除冲突信号。开启 AI 过滤后再由模型复核。",best:"BTC 分行情检验时只跟踪同类历史评分最高的合格策略，其他模拟任务按近 7 天排名。首位未触发就等待。",
 fixed:"所有授权币种只执行这一条入场规则。可选 AI 过滤，它只能放行或跳过。",
 pick:"先按行情排除不适用的策略，再结合近期表现和本地交易经验择优。AI 可全部跳过，超时不开单。只影响新单。",
 smart:"高风险实验。AI 可独立决定多空、入场和退出，无需规则信号。仍强制波动止损、2R 目标和熔断，禁止实盘。"};
const styleLabels={conservative:"🛡️ 保守",normal:"⚖️ 正常",aggressive:"🔥 激进",auto:"🤖 AI 判断"};
const styleDescs={
  conservative:"保守：取允许杠杆下限，单笔风险按 70% 缩放，0.8R 锁保本，1.2R 防插针移损（1.0×ATR 缓冲），1.2R 最多加仓 1 次。",
  normal:"正常：取允许杠杆中位/默认，100% 风险预算，1.0R 锁保本，1.5R 防插针移损（1.1×ATR 缓冲），1.0R 顺势滚仓最多 2 次。",
  aggressive:"激进：取允许杠杆上限，115% 风险预算（不破总上限），1.2R 锁保本，1.8R 宽缓冲移损（1.3×ATR），0.8R 即可滚仓。",
  auto:"让 AI 判断：根据当前 4h/1h 趋势共振与波动率，自动在保守/正常/激进间动态选择，并在允许杠杆范围内决策。"
};
const styleThresholds={
  conservative:{beR:0.8,trailR:1.2,atrBuf:"1.0×ATR 或 0.55%",addR:1.2,maxAdds:1},
  normal:{beR:1.0,trailR:1.5,atrBuf:"1.1×ATR 或 0.6%",addR:1.0,maxAdds:2},
  aggressive:{beR:1.2,trailR:1.8,atrBuf:"1.3×ATR 或 0.75%",addR:0.8,maxAdds:2}
};
const holdOptions=[[0,"不限时（靠止盈止损）"],[30,"30 分钟"],[60,"1 小时"],[120,"2 小时"],[240,"4 小时"],[720,"12 小时"],[1440,"24 小时"]];
const names={long:"模拟做多",short:"模拟做空",exit:"模拟退出",scratch:"转回本微盈平仓",wait:"等待",allow:"放行",veto:"过滤",protect:"复核保本",half:"减半建议",hold:"保持"};
const num=(n,d=2)=>Number(n).toFixed(d), signed=(n,d=2)=>(Number(n)>0?"+":"")+Number(n).toFixed(d),
  pct=(n,d=2)=>(Number(n)>0?"+":"")+Number(n).toFixed(d)+"%",
  time=n=>new Date(n).toLocaleString("zh-CN",{hour12:false});
const fmtRemain=ms=>{
  if(!(ms>0))return "即将到期";
  const m=Math.ceil(ms/60000);
  if(m<60)return m+" 分钟";
  const h=Math.floor(m/60),rm=m%60;
  return h+" 小时"+(rm?" "+rm+" 分":"");
};
const mk=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
const say=(id,v)=>$(id).textContent=v;
function notice(msg=""){say("alert",msg);$("alert").hidden=!msg;if(msg)$("alert").scrollIntoView({behavior:"smooth",block:"nearest"})}
async function call(cmd,data={}){
  const r=await fetch("/pilot",{method:"POST",headers:{"Content-Type":"application/json","X-Radar":"1"},body:JSON.stringify({cmd,...data})});
  const v=await r.json();if(!r.ok)throw Error(v.error);return v;
}
function needV7(){
  if(!(state?.version>=7)){
    notice("当前本机后端仍是旧版本 (v"+(state?.version||"?")+")，请等任务结束、全部空仓并清除暂存密钥后，再运行 .\\restart-local.ps1。");
    return true;
  }
  return false;
}
function action(id,fn){
  $(id).onclick=async()=>{
    $(id).disabled=true;notice();
    try{await fn();await refresh()}catch(e){notice(e.message)}finally{$(id).disabled=false}
  };
}
function getCheckedSymbols(){
  return [...document.querySelectorAll("#symbolChecks input:checked")].map(el=>el.value);
}
function positionsOf(b){
  if(Array.isArray(b?.positions))return b.positions;
  return b?.position?[b.position]:[];
}
function paintStyleButtons(style){
  selectedStyle=styleLabels[style]?style:"normal";
  for(const btn of document.querySelectorAll("#riskStyleSeg button")){
    const active=btn.dataset.style===selectedStyle;
    btn.className=active?("on"+(selectedStyle==="aggressive"?" agg":selectedStyle==="auto"?" auto":"")):"";
  }
  say("riskStyleDesc",styleDescs[selectedStyle]||styleDescs.normal);
}
function buildBudgetNodes(b,live){
  const list=positionsOf(b);
  const cfg=b.config||{};
  const usedMargin=b.budget?.usedMargin ?? list.reduce((s,p)=>s+(p.margin>0?p.margin:(p.entry*p.qty)/(p.leverage||cfg.leverage||5)),0);
  const usedNotional=b.budget?.usedNotional ?? list.reduce((s,p)=>s+(p.entry*p.qty||0),0);
  const maxM=Number($("maxTotalMargin").value)||b.budget?.maxTotalMargin||cfg.maxTotalMargin||(live?250:100);
  const maxN=Number($("maxTotalNotional").value)||b.budget?.maxTotalNotional||cfg.maxTotalNotional||500;
  const remM=Math.max(0,maxM-usedMargin),remN=Math.max(0,maxN-usedNotional);
  const makeBar=(title,used,max,rem)=>{
    const ratio=max>0?Math.min(100,(used/max)*100):0;
    const item=mk("div","budgetItem");
    const top=mk("div","row");
    top.append(mk("span","",title),mk("b","",num(used,2)+" / "+num(max,0)+" USDT（余 "+num(rem,2)+"）"));
    const track=mk("div","budgetTrack");
    const fill=mk("div","budgetFill"+(ratio>=95?" full":ratio>=75?" high":""));
    fill.style.width=ratio.toFixed(1)+"%";
    track.append(fill);
    item.append(top,track);
    return item;
  };
  return [makeBar("已用保证金",usedMargin,maxM,remM)];
}
function renderScopeBar(b,live){
  const cfg=b.config||{};
  const syms=(Array.isArray(cfg.symbols)&&cfg.symbols.length?cfg.symbols:[cfg.symbol||"BTCUSDT"]).join(" / ");
  const pills=[
    mk("span","scopePill accent",syms),
    mk("span","scopePill",cfg.dynamicTp?"动态止盈":"固定目标"),
    mk("span","scopePill",(labels[cfg.mode]||"规则")+(cfg.mode==="fixed"?" · "+(market?.rows.find(q=>q.id===cfg.strategy)?.name||cfg.strategy):"")),
    mk("span","scopePill",styleLabels[cfg.riskStyle||"normal"]||"⚖️ 正常"),
    mk("span","scopePill","杠杆 "+(cfg.minLeverage||1)+"–"+(cfg.maxLeverage||cfg.leverage||5)+"×"),
    mk("span","scopePill","最多 "+(live?1:(cfg.maxPositions||3))+" 单"),
    mk("span","scopePill",cfg.maxHoldMin>0?"默认定时 "+fmtRemain(cfg.maxHoldMin*60000):"默认不限时"),
    mk("span","scopePill"+(cfg.exitOnProfit?" warn":""),cfg.exitOnProfit?"⚠️ 失效等回本平:开":"失效/到期直接平"),
    mk("span","scopePill",cfg.stopWorkingType==="MARK_PRICE"?"标记价止损(防插针)":"合约价止损"),
    mk("span","scopePill"+(cfg.autoPartialTp?" good":""),cfg.autoPartialTp?"按风格分批止盈:开":"分批止盈:关"),
    mk("span","scopePill",cfg.cooldownMin>0?"亏后冷静 "+cfg.cooldownMin+"m":"无冷静期")
  ];
  $("scopePills").replaceChildren(...pills);
  $("scopeBudgetBars").replaceChildren(...buildBudgetNodes(b,live));
  const cd=$("cooldownNote");
  if(b.cooldownUntil&&b.cooldownUntil>Date.now()){
    cd.hidden=false;
    cd.textContent="❄️ 亏损冷静期生效中：剩余 "+fmtRemain(b.cooldownUntil-Date.now())+"（暂停开新仓，现有持仓继续守护）";
  }else{cd.hidden=true;}
  say("toggleEditScope",editScopeOpen?"收起范围修改":"✏️ 修改本次范围");
}
let horizon="swing";
const cycleName=k=>k==="fast"?"短线":"长线";
function cycleForForm(){
  if(!customOpen)return horizon;
  const mode=$("mode").value;
  if(mode==="adaptive_fast")return "fast";
  if(mode==="adaptive_swing")return "swing";
  if(mode==="fixed"){
    const q=market?.rows.find(x=>x.id===$("strategy").value);
    if(q)return q.tf==="15m"?"fast":"swing";
  }
  return horizon;
}
function allocation(){
  if(typeof tradingBudget!=="function")throw Error("请在本机服务更新至 V13 后刷新，再设置交易额度。");
  return tradingBudget($("maxTotalMargin").value,$("maxLeverage").value,which==="live",$("lossBudget").value||undefined);
}
function updateEstimate(){
  try{
    const b=allocation();
    say("allocationPreview","本次累计亏损 "+num(b.lossBudget)+" USDT 暂停新单 · 单笔风险预算 "+num(b.risk)+" USDT。实际用量由止损距离和交易所最低下单量决定。");
  }catch(e){say("allocationPreview",e.message)}
}
function renderBTC(b,live,active){
  const cycle=active?b.config.horizon:cycleForForm();
  const btc=active?b.config.symbol==="BTCUSDT":$("symbol").value==="BTCUSDT";
  $("allocation").hidden=active&&!(customOpen&&editScopeOpen);
  const mode=active?(b.config.mode||"pick"):customOpen?$("mode").value:"pick";
  const fixed=mode==="fixed"?(active?b.config.strategy:$("strategy").value):"";
  const scoped=active?b.config.symbols?.length===1:!customOpen||getCheckedSymbols().join()==="BTCUSDT";
  $("btcAudit").hidden=!btc||!scoped||mode==="smart"||mode.startsWith("adaptive_")||(!live&&mode==="fixed"&&!b.config.verified);
  $("budgetSummary").hidden=!active;
  $("maxTotalMargin").max=live?500:500000;
  $("lossBudget").disabled=active;
  if(active){
    if(!runtimeDirty)$("lossBudget").value=b.config.lossBudget||"";
    const info=b.budget;
    say("budgetSummary",(cycle?cycleName(cycle)+" · ":"")+"已用保证金 "+num(info.usedMargin)+" / "+num(info.maxTotalMargin)+" USDT"+(b.config.lossBudget?" · 累计亏损 "+num(b.sessionLoss||0)+" / "+num(b.config.lossBudget)+" USDT":""));
  }
  say("allocationTitle",btc?"BTCUSDT 永续":"资金设置");
  say("keyStatus",(state.ai?state.model+" 密钥已填":"AI 未连接")+(live?(state.binance?" · 币安已填":" · 币安未填"):" · 模拟"));
  $("horizons").hidden=!btc||active||(customOpen&&["smart","fixed","adaptive_fast","adaptive_swing"].includes($("mode").value));
  for(const btn of document.querySelectorAll("[data-horizon]"))btn.setAttribute("aria-pressed",String(btn.dataset.horizon===cycle));
  updateEstimate();
  if($("btcAudit").hidden)return;
  const report=state.screen||{},scene=market?.symbol==="BTCUSDT"&&Date.now()-market.at<30000?market.scene:null;
  const waiting=!scene||!!scene.pause;
  const rows=(report.rows||[]).filter(r=>r.horizon===cycle&&r.phase===scene?.key&&(!fixed||r.id===fixed));
  const qualified=rows.filter(r=>r.pass);
  const candidates=rows.filter(r=>live?r.pass:Number.isFinite(r.score)).sort((a,b)=>b.score-a.score);
  const title=cycleName(cycle||horizon)+" · "+(scene?.label||"等候行情");
  say("sceneTitle",title);
  say("sceneBasis",scene?.detail||"行情未更新，暂停判断");
  $("auditNow").hidden=!!report.rows;
  $("auditNow").disabled=!!report.running||state.version<13;
  say("auditNow",report.running?"检查中 "+report.progress+"%":"检查近 180 天");
  $("routeDecision").dataset.paused=String(waiting||!qualified.length);
  const reason=scene?.pause||(!scene?"等待 BTC 已收盘行情":report.error||(!report.rows?"检查分段表现后再判断。只读取公开行情，不使用 API 额度。":
    (qualified.length?qualified.length+" 条策略通过历史检验，仍需实时信号":"暂无策略通过实盘检验")+
    (!live&&candidates.length?"。同类历史评分首位（不代表入场） · "+candidates[0].name:"")));
  say("routeDecision",reason);
  const item=(head,detail)=>{
    const el=mk("div","pairItem");el.append(mk("b","",head),mk("small","",detail));return el;
  };
  $("auditResults").replaceChildren(...rows.slice().sort((a,b)=>Number(b.pass)-Number(a.pass)||(b.score??-999)-(a.score??-999)).map(r=>
    item(r.name+" · "+r.n+" 笔 · "+r.win+"% · "+signed(r.net,2)+"R",
      "分段净 R "+r.periods.map(p=>signed(p.net,2)+"（"+p.n+" 笔）").join(" / ")+" · "+(r.reason||"已通过"))));
  if(!rows.length&&report.rows)say("auditResults","本行情没有可评估的同类记录。");
  const walk=report.walk?.[cycle];
  const outcome=x=>x.n?x.n+" 笔 · "+num(x.w*100/x.n,1)+"% · "+signed(x.net,2)+"R":"无合格信号";
  $("walkResults").replaceChildren(...(walk?[item("前 120 天选策略，后 60 天检验","分行情选择 "+outcome(walk.rotate)+" ｜ 固定选择 "+outcome(walk.fixed)+"。这项回放不含 AI、动态调仓或实盘准入过滤。")]:[]));
  $("routeLog").replaceChildren(...(b.routeLog||[]).slice(0,5).map(row=>item(time(row.at),row.text)));
}
for(const btn of document.querySelectorAll("[data-horizon]")){
  btn.onclick=()=>{horizon=btn.dataset.horizon;paint(state)};
}
for(const id of ["maxTotalMargin","maxLeverage","lossBudget"])$(id).oninput=()=>{runtimeDirty=true;updateEstimate()};
action("auditNow",async()=>paint(await call("assessBTC")));

function syncRuntimePanel(b,live){
  const cfg=b.config||{};
  const hasActive=!!(b.enabled||positionsOf(b).length);
  const blocked=!!(b.locked||b.fault);
  const allowed=Array.isArray(cfg.symbols)&&cfg.symbols.length?cfg.symbols:[cfg.symbol||"BTCUSDT"];
  for(const el of document.querySelectorAll("#symbolChecks input")){
    el.disabled=live&&el.value!=="BTCUSDT";
    if(!runtimeDirty) el.checked=allowed.includes(el.value)&&!el.disabled;
  }
  const maxCap=live?3:50;
  $("minLeverage").max=$("maxLeverage").max=$("leverage").max=maxCap;
  if(!runtimeDirty && hasActive){
    $("minLeverage").value=Math.min(maxCap,cfg.minLeverage||1);
    $("maxLeverage").value=Math.min(maxCap,cfg.maxLeverage||cfg.leverage||(live?3:10));
    $("leverage").value=Math.min(maxCap,cfg.leverage||(live?2:5));
    $("maxTotalMargin").value=cfg.maxTotalMargin||(live?250:100);
    $("maxTotalNotional").value=cfg.maxTotalNotional||500;
    $("maxPositions").value=live?1:(cfg.maxPositions||3);
    $("maxHoldMin").value=String(cfg.maxHoldMin||0);
    $("cooldownMin").value=String(cfg.cooldownMin||0);
    $("exitOnProfit").checked=!!cfg.exitOnProfit;
    $("stopWorkingType").value=cfg.stopWorkingType||"CONTRACT_PRICE";
    $("autoPartialTp").checked=!!cfg.autoPartialTp;
    $("dynamicTp").checked=!!cfg.dynamicTp;
    $("trailing").checked=cfg.trailing!==false;
    $("allowAdd").checked=live?false:(cfg.allowAdd!==false);
    $("allowHedge").checked=live?false:!!cfg.allowHedge;
    paintStyleButtons(cfg.riskStyle||"normal");
  }
  $("maxPositions").disabled=live;
  $("allowAdd").disabled=live;
  $("allowHedge").disabled=live;
  $("budgetBars").replaceChildren(...buildBudgetNodes(b,live));

  // Core UX: Expanded BEFORE start -> Collapsed into Edit Mode AFTER start
  $("host").hidden=hasActive||blocked||customOpen;
  say("customize","调整参数");
  $("paperTrial").hidden=live||!!state.ai;
  say("hostName",state.ai?"AI 自动托管":"选择启动方式");
  const n=positionsOf(b).length;
  say("nextStep",b.fault?"先核对交易所仓位与保护单，暂停开仓。":b.locked?"连亏熔断已触发，请先检查剩余仓位和记录。":
    b.enabled?(n?"正在管理 "+n+" 笔持仓。停止托管会保留已有止盈止损。":"已启动，等待符合条件的信号。关闭页面不会停止任务。"):
    n?"已暂停开仓。现有持仓仍按记录的止盈止损监控，结算后可重新启动。":
    customOpen?"按需选择标的、仓位和决策模式，最后确认启动。":
    live?"实盘使用真实资金。连接模型与币安后，仍需单独授权。":
    state.ai?"模型密钥已保存。选择上方币种即可启动，等待合格信号。":"可直接用本地规则模拟，也可连接 AI 参与选策。");
  const pair=$("symbol").value;
  say("hostPair",pair+"   /   "+(live?"真实资金":"模拟资金"));
  const supported=pair==="BTCUSDT";
  say("hostStart",!supported?"请选择 BTC":!state.ai?"连接 AI":live?state.binance?"授权实盘托管":"连接币安":"一键模拟托管");
  $("hostStart").className=live?"warn":"accent";
  $("hostStart").disabled=$("paperTrial").disabled=!supported;
  say("hostRisk","单仓运行 · "+cycleName(horizon)+" · "+(live?"仅限分段检验通过的规则":"模拟观察可包含未通过实盘检验的规则"));
  say("hostHelp","连接 AI 后按行情复核，模型可以跳过。仅对新信号计费，持仓按需复核。");
  $("scopeBar").hidden=!hasActive||!customOpen;
  if(hasActive){
    renderScopeBar(b,live);
    $("runtimePanel").hidden=!customOpen||!editScopeOpen;
    $("editScopeActions").hidden=false;
    $("preStartBlock").hidden=true;
    say("panelHeading","修改本次开单范围（保存后立即生效，不中断当前持仓）");
  }else{
    editScopeOpen=false;
    $("runtimePanel").hidden=blocked||!customOpen;
    $("editScopeActions").hidden=true;
    $("preStartBlock").hidden=false;
    say("panelHeading","先选择交易范围和策略，再启动跟单");
  }
  say("symbolHint",live?"实盘只支持 BTCUSDT 永续，单仓、1–3 倍逐仓。新开仓需通过分段检验与实时风控。":
    "填完上方所有设置后点击启动；开单后上方设置会自动折叠为「修改」模式，且每一单都可在下方卡片独立修改止盈止损、定时平仓和 AI 权限。");
}
function explain(){
  const mode=$("mode").value,smart=mode==="smart";
  $("fixedLabel").hidden=mode!=="fixed";
  $("fixedTools").hidden=mode!=="fixed";
  $("filter").disabled=mode==="pick"||smart||!state.ai;
  $("manage").disabled=smart||!state.ai;
  say("explain",desc[mode]||"");
  $("explain").className=smart?"warn":"";
  $("sampleLong").hidden=$("sampleShort").hidden=which==="live"||smart;
}
function modes(){
  const old=$("mode").value;
  const options=Object.keys(labels).filter(k=>k.startsWith("adaptive_")?which==="paper":k!=="smart"&&k!=="pick"||state.ai&&(k!=="smart"||which==="paper"));
  $("mode").replaceChildren(...options.map(k=>new Option(labels[k],k)));
  if(options.includes(old))$("mode").value=old;else $("mode").value="radar";
  explain();
}
const status=b=>b.fault?"异常锁定":b.locked?"已熔断":b.enabled?"运行中":positionsOf(b).length?"只跟踪":"已关闭";
const advice=a=>time(a.at)+" · "+names[a.action]+(a.id?" "+a.id:"")+" @ "+num(a.price)+"\n"+a.reason+(a.why_this_could_fail?"\n⚠️ 潜在风险/反方 · "+a.why_this_could_fail:"")+"\n复核条件 · "+a.watch;

function livePriceFor(sym){
  if(market?.symbol===sym&&Date.now()-market.at<30000)return market.price;
  const cached=priceCache.get(sym);
  if(cached&&Date.now()-cached.at<30000)return cached.price;
  return null;
}
async function ensurePrice(sym){
  if(!sym||livePriceFor(sym)!==null)return;
  const existing=priceCache.get(sym);
  if(existing?.loading)return;
  priceCache.set(sym,{...(existing||{}),loading:true});
  try{
    const m=await call("market",{symbol:sym});
    priceCache.set(sym,{price:m.price,atr:m.context?.atr||0,at:Date.now(),loading:false});
    if(state)renderPosList(state[which],which==="live");
  }catch{
    priceCache.set(sym,{...(existing||{}),loading:false});
  }
}

function buildGauge(p,px){
  const wrap=mk("div","posGauge");
  const lo=Math.min(p.stop,p.tp,p.entry,px??p.entry);
  const hi=Math.max(p.stop,p.tp,p.entry,px??p.entry);
  const span=Math.max(hi-lo,1e-9);
  const posOf=v=>Math.max(0,Math.min(100,((p.dir>0?v-lo:hi-v)/span)*100));
  const track=mk("div","gaugeTrack");
  const ePos=posOf(p.entry);
  if(px!==null){
    const cPos=posOf(px);
    const earning=p.dir*(px-p.entry)>=0;
    const fill=mk("div","gaugeFill"+(earning?"":" down"));
    fill.style.left=Math.min(ePos,cPos)+"%";
    fill.style.width=Math.abs(cPos-ePos)+"%";
    const dot=mk("i","gaugeDot"+(earning?"":" down"));
    dot.style.left=cPos+"%";
    track.append(fill,dot);
  }
  const tick=mk("i","gaugeEntry");tick.style.left=ePos+"%";
  track.append(tick);

  const labelsRow=mk("div","gaugeLabels");
  const makeSide=(title,val,cls)=>{
    const d=mk("div");
    d.append(mk("small","",title),mk("b",cls||"",val));
    return d;
  };
  const stopGap=p.dir*(p.stop-p.entry)/p.entry*100;
  const tpGap=p.dir*(p.tp-p.entry)/p.entry*100;
  const leftIsStop=true;
  const stopEl=makeSide("止损价 ("+pct(stopGap,2)+")",num(p.stop),stopGap>=0?"up":"down");
  const entryEl=makeSide(px!==null?"开仓均价 · 现价 "+num(px):"开仓均价",num(p.entry));
  const tpEl=makeSide("止盈价 ("+pct(tpGap,2)+")",num(p.tp),"up");
  labelsRow.append(leftIsStop?stopEl:tpEl,entryEl,leftIsStop?tpEl:stopEl);
  wrap.append(track,labelsRow);
  return wrap;
}

function buildPlaybook(b,p,maxProfitNet,maxLossGross){
  const box=mk("div","playbookBox");
  const head=mk("div","playbookHead");
  const st=styleThresholds[p.style]||styleThresholds.normal;
  head.append(
    mk("strong","","AI 既定策略公示（提前透明 · 如果……就……）"),
    mk("small","",p.rule||(p.strategy==="手动演练"?"手动演练 · 1.5×ATR 止损 · 2R 止盈":"策略 "+p.strategy+" · 开仓 "+time(p.opened)))
  );
  const ul=mk("ul","playbookList");
  const addItem=(tag,cls,text)=>{
    const li=mk("li");
    li.append(mk("span","pbTag"+(cls?" "+cls:""),tag),mk("span","",text));
    ul.append(li);
  };
  const d=p.dir,beTrig=p.entry+d*p.risk*st.beR,trailTrig=p.entry+d*p.risk*st.trailR,bePrice=p.entry*(1+d*0.0015);
  addItem("触发止损","bad","如果价格触及 "+num(p.stop)+" → 就自动止损离场（预计亏 "+signed(maxLossGross,2)+" USDT"+(p.origStop&&Math.abs(p.origStop-p.stop)>1e-6?"，初始止损 "+num(p.origStop):"")+"）。");
  if(p.autoPartialTp){
    addItem("分批止盈","blue",p.half?"已完成 50% 分批止盈并收紧止损，剩余仓位继续冲刺目标位。":"如果浮盈达到 "+st.beR+"R（约 "+num(beTrig)+"）→ 就自动平半仓 50% 锁利，并把剩余仓位止损移至保本位。");
  }
  if(p.trailing!==false){
    addItem("防插针移损","","按「"+(styleLabels[p.style]||"正常")+"」风格：浮盈 ≥ "+st.beR+"R 且远离插针区 → 止损锁保本 "+num(bePrice)+"；浮盈 ≥ "+st.trailR+"R（约 "+num(trailTrig)+"）→ 动态追踪止盈，保留 "+st.atrBuf+" 缓冲。");
  }else{
    addItem("固定止损","warn","本单已关闭移动止损 → 未触及 "+num(p.stop)+" 或 "+num(p.tp)+" 前止损保持固定。");
  }
  if(p.scratchMode){
    addItem("等回本平仓","","本单已转入冷静回本退出模式（"+(p.scratchReason||"策略不奏效")+"）：不恐慌割肉、不再加仓，等反弹至保本微盈位 "+num(p.tp)+" 自动平仓，原硬止损 "+num(p.stop)+" 兜底。");
  }else if(p.exitOnProfit!==false){
    addItem("失效不割肉","blue","如果定时到期或 AI 判定策略不奏效且当前浮亏 → 不急着市价割肉，自动将止盈收口至保本微盈位 "+num(p.entry*(1+d*0.0015))+" 等反弹平仓，硬止损继续兜底。");
  }
  if(p.holdUntil>0){
    addItem("定时平仓","blue","如果到 "+time(p.holdUntil)+"（剩余 "+fmtRemain(p.holdUntil-Date.now())+"）仍未触及止盈/止损 → "+(p.exitOnProfit!==false?"若浮盈则落袋平仓；若浮亏则转入「等回本平仓」模式，不恐慌割肉。":"由本地定时守护自动平仓。"));
  }
  if(b.config?.allowAdd){
    addItem("顺势滚仓","blue","如果 1h/4h 同向、浮盈 ≥ "+st.addR+"R 且回踩 EMA20 附近（且总预算未满）→ 自动加仓 50%（已加 "+(p.adds||0)+" / "+st.maxAdds+" 次）。");
  }
  addItem("触发止盈","","如果价格触及 "+num(p.tp)+" → 就全部止盈离场（预计净赚 "+signed(maxProfitNet,2)+" USDT"+(p.origTp&&Math.abs(p.origTp-p.tp)>1e-6?"，初始止盈 "+num(p.origTp):"")+"）。");
  addItem("大行情异动","warn",p.aiLocked
    ?"本单已锁定为「AI 不准再改」→ AI 不会改动本单止盈止损、定时或仓位，完全由你掌控。"
    :"如果 AI 检测到极端波动或强反转 → 标注「⚡ 大行情异动」；普通模式下优先遵循既定策略，绝不放宽止损。");
  if(p.trailNote) addItem("最新移损","",p.trailNote);
  box.append(head,ul);
  return box;
}

function renderPosList(b,live){
  const host=$("posList");
  const list=positionsOf(b);
  if(!list.length){host.replaceChildren();return;}
  if(document.activeElement?.dataset?.posEdit)return;

  host.replaceChildren();
  const maxPos=live?1:(b.config?.maxPositions||3);
  list.forEach((p,idx)=>{
    const pid=p.id||("legacy_"+idx);
    const px=livePriceFor(p.symbol);
    if(px===null)ensurePrice(p.symbol);
    const d=p.dir,lev=p.leverage||b.config?.leverage||(live?2:5);
    const notional=p.entry*p.qty;
    const margin=p.margin>0?p.margin:(notional/lev);
    const openPnl=px!==null?(px-p.entry)*d*p.qty:null;
    const totalEst=openPnl!==null?openPnl+(p.realized||0):null;
    const roiPct=totalEst!==null&&margin>0?(totalEst/margin)*100:null;
    const rNow=px!==null&&p.risk>0?((px-p.entry)*d/p.risk):null;
    const maxProfitGross=(p.tp-p.entry)*d*p.qty+(p.realized||0);
    const maxProfitNet=maxProfitGross-(p.entry+p.tp)*p.qty*0.0007;
    const maxProfitRoi=margin>0?(maxProfitNet/margin)*100:0;
    const maxLossGross=(p.stop-p.entry)*d*p.qty+(p.realized||0);
    const maxLossRoi=margin>0?(maxLossGross/margin)*100:0;
    const slDist=Math.abs(p.entry-p.stop),tpDist=Math.abs(p.tp-p.entry);
    const rr=slDist>0?tpDist/slDist:0;
    const progress=px!==null&&tpDist>0?Math.max(0,Math.min(100,((px-p.entry)*d/tpDist)*100)):0;

    const card=mk("div","posCard"+(totalEst===null?"":totalEst>=0?" earning":" losing"));

    // 1. Header
    const head=mk("div","posHead");
    const title=mk("div","posTitle");
    const stLabel=styleLabels[p.style]||"⚖️ 正常";
    title.append(
      mk("span","posSym",p.symbol),
      mk("span","pill "+(d>0?"long":"short"),d>0?"做多":"做空"),
      mk("span","pill lev",lev+"× 杠杆"),
      mk("span","pill strat",stLabel+(p.styleSource?" · "+p.styleSource:"")),
      mk("span","pill strat",p.strategy||"策略"),
      mk("span","pill strat","第 "+(idx+1)+"/"+maxPos+" 单"+((p.adds||0)>0?" · 滚仓 ×"+p.adds:""))
    );
    if(p.holdUntil>0){
      const leftMs=p.holdUntil-Date.now();
      title.append(mk("span","pill timer"+(leftMs<1800000?" soon":""),"定时剩 "+fmtRemain(leftMs)));
    }
    if(p.scratchMode){
      title.append(mk("span","pill scratch","等待回本 ("+num(p.tp)+")"));
    }
    if(p.autoPartialTp){
      title.append(mk("span","pill follow",p.half?"已减半":"自动分批止盈"));
    }
    if(customOpen)title.append(
      mk("span","pill "+(p.adherence==="override"?"override":"follow"),p.adherence==="override"?"⚡ 大行情异动":"✅ 遵循既定策略"),
      mk("span","pill "+(p.aiLocked?"locked":"unlocked"),p.aiLocked?"🔒 AI 不准再改":b.enabled&&b.config.manage?"AI 管理中":"规则保护")
    );
    const pnlBox=mk("div","posPnl");
    if(p.pending){
      pnlBox.append(mk("strong","",p.pending),mk("small","","状态同步中"));
    }else if(totalEst!==null){
      pnlBox.append(
        mk("strong",totalEst>=0?"up":"down",signed(totalEst,3)+" USDT ("+pct(roiPct,2)+")"),
        mk("small","",rNow!==null?("当前 "+signed(rNow,2)+"R · 止盈进度 "+num(progress,0)+"%"):"")
      );
    }else{
      pnlBox.append(mk("strong","","读取现价…"),mk("small","","本地止盈止损守护中"));
    }
    head.append(title,pnlBox);
    card.append(head);

    // 2. Price gauge
    if(!p.pending) card.append(buildGauge(p,px));

    // 3. 6-Cell Metrics
    const grid=mk("div","posGrid");
    const stat=(label,val,sub,cls)=>{
      const s=mk("div","posStat");
      s.append(mk("small","",label),mk("b",cls||"",val));
      if(sub)s.append(mk("small","",sub));
      return s;
    };
    const stCfg=styleThresholds[p.style]||styleThresholds.normal;
    grid.append(
      stat("杠杆 / 本金保证金",lev+"× · "+num(margin,2)+" USDT","名义仓位 "+num(notional,2)+" USDT"),
      stat("开仓均价 / 持仓数量",num(p.entry),"数量 "+num(p.qty,4)+" · 加仓 "+(p.adds||0)+" 次"),
      stat("理论盈利（到止盈）",signed(maxProfitNet,2)+" USDT","净 ROI "+pct(maxProfitRoi,1)+" · 毛 "+signed(maxProfitGross,2),maxProfitNet>=0?"up":"down"),
      stat("理论亏损（到止损）",signed(maxLossGross,2)+" USDT","风险 ROI "+pct(maxLossRoi,1)+" · 1R="+num(p.risk),maxLossGross>=0?"up":"down"),
      stat("盈亏比 / 目标进度",num(rr,2)+" : 1",p.half?"已减半仓 · 风险已降":("已走 "+num(progress,0)+"% 止盈空间")),
      stat("定时平仓 / 防插针移损",p.holdUntil>0?"剩余 "+fmtRemain(p.holdUntil-Date.now()):"未设定时平仓",
        (p.trailing!==false?"移损开 ("+stCfg.beR+"R保本)":"固定止损")+(p.autoPartialTp?" · 分批止盈开":""))
    );
    if(customOpen)card.append(grid);
    else if(!p.pending){
      const brief=mk("div","briefLevels");
      for(const [label,val,cls] of [["均价",p.entry,""],["现价",px,""],["止损",p.stop,p.dir*(p.stop-p.entry)>=0?"up":"down"],["止盈",p.tp,"up"]]){
        const item=mk("div","");item.append(mk("small","",label),mk("b",cls,val==null?"—":num(val)));brief.append(item);
      }
      card.append(brief);
    }

    // 4. Pre-disclosed Playbook
    if(customOpen)card.append(buildPlaybook(b,p,maxProfitNet,maxLossGross));

    // Per-position AI advice
    const posAdv=p.lastAdvice;
    if(posAdv){
      const ab=mk("div","adviceBox"+(posAdv.adherence==="override"?" override":""));
      ab.append(
        mk("b","",(posAdv.adherence==="override"?"⚡ 大行情异动判断 · ":"✅ 既定策略复核 · ")+(names[posAdv.action]||posAdv.action)+" @ "+num(posAdv.price)),
        mk("div","",posAdv.reason),
        ...(posAdv.why_this_could_fail?[mk("small","riskWarn","⚠️ 潜在风险/反方："+posAdv.why_this_could_fail)]:[]),
        mk("small","","下一复核条件："+(posAdv.watch||"—")+" · "+time(posAdv.at))
      );
      card.append(ab);
    }

    // 5. Human-AI Collaboration Bar
    const bar=mk("div","collabBar");
    const left=mk("div","collabLeft");
    const toggle=mk("div","segToggle");
    const btnAllow=mk("button",!p.aiLocked?"on":"",b.enabled&&b.config.manage?"AI 管理中":"规则保护");
    const btnLock=mk("button",p.aiLocked?"on lock":"","🔒 AI 不准再改");
    btnAllow.type=btnLock.type="button";
    btnAllow.onclick=async()=>{
      if(needV7())return;
      try{await call("lockPos",{which,posId:pid,locked:false});await refresh();}catch(e){notice(e.message)}
    };
    btnLock.onclick=async()=>{
      if(needV7())return;
      try{await call("lockPos",{which,posId:pid,locked:true});await refresh();}catch(e){notice(e.message)}
    };
    toggle.append(btnAllow,btnLock);
    left.append(toggle);

    const trailBtn=mk("button","trailBtn"+(p.trailing!==false?" on":""),p.trailing!==false?"🛡️ 防插针移损：开":"🛡️ 防插针移损：关");
    trailBtn.type="button";
    trailBtn.onclick=async()=>{
      if(needV7())return;
      try{await call("trailPos",{which,posId:pid,trailing:p.trailing===false});await refresh();}catch(e){notice(e.message)}
    };
    const scratchBtn=mk("button","scratchBtn"+(p.scratchMode?" on":""),p.scratchMode?"等待回本中（取消）":"🧘 挂回本即走");
    scratchBtn.type="button";
    scratchBtn.onclick=async()=>{
      if(needV7())return;
      try{await call("posOptions",{which,posId:pid,patch:{scratchMode:!p.scratchMode}});await refresh();}catch(e){notice(e.message)}
    };
    left.append(trailBtn,scratchBtn);

    const btns=mk("div","collabBtns");
    if(!live){
      const addBtn=mk("button","","滚仓加仓 +50%");
      addBtn.type="button";
      addBtn.onclick=async()=>{
        if(needV7())return;
        if(!window.confirm("确认按当前市价为 "+p.symbol+" 顺势加仓 50%？\n（受总保证金与总金额上限保护，加仓后自动重算均价并在浮盈时上移止损）"))return;
        addBtn.disabled=true;notice();
        try{await call("addPos",{which:"paper",posId:pid,fraction:0.5});await refresh();}catch(e){notice(e.message)}finally{addBtn.disabled=false}
      };
      if(customOpen)btns.append(addBtn);
    }
    const closeBtn=mk("button","danger","提前手动平仓");
    closeBtn.type="button";
    closeBtn.onclick=async()=>{
      const tip="确认提前平仓 "+p.symbol+"（"+(d>0?"做多":"做空")+" "+lev+"×）？"+(totalEst!==null?"\n当前预估盈亏："+signed(totalEst,3)+" USDT ("+pct(roiPct,2)+")":"");
      if(!window.confirm(tip))return;
      closeBtn.disabled=true;notice();
      try{await call("settle",{which,posId:state?.version>=6?pid:undefined});await refresh();}catch(e){notice(e.message)}finally{closeBtn.disabled=false}
    };
    btns.append(closeBtn);
    if(customOpen)bar.append(left);
    bar.append(btns);
    card.append(bar);

    // 6. Per-Order Targeted Modification Panel (SL/TP + Timer + Partial TP + Per-order Style)
    const det=mk("details","editLevelsBox");
    det.open=openEdits.has(pid);
    det.ontoggle=()=>{if(det.open)openEdits.add(pid);else openEdits.delete(pid);};
    det.append(mk("summary","","修改本单止盈止损和管理方式"));
    const form=mk("div","editLevelsForm");
    const cols=mk("div","cols");
    const savedDraft=draftLevels.get(pid);
    const slLab=mk("label","","新止损价");
    const slIn=mk("input");slIn.type="number";slIn.step="any";slIn.dataset.posEdit=pid;
    slIn.value=savedDraft?.sl??num(p.stop,2);
    slIn.oninput=()=>draftLevels.set(pid,{sl:slIn.value,tp:tpIn.value});
    slLab.append(slIn);
    const tpLab=mk("label","","新止盈价");
    const tpIn=mk("input");tpIn.type="number";tpIn.step="any";tpIn.dataset.posEdit=pid;
    tpIn.value=savedDraft?.tp??num(p.tp,2);
    tpIn.oninput=()=>draftLevels.set(pid,{sl:slIn.value,tp:tpIn.value});
    tpLab.append(tpIn);
    cols.append(slLab,tpLab);

    const acts=mk("div","actions");
    const saveBtn=mk("button","accent","保存止盈止损");saveBtn.type="button";
    saveBtn.onclick=async()=>{
      if(needV7())return;
      saveBtn.disabled=true;notice();
      try{
        await call("editPos",{which,posId:pid,stop:+slIn.value,tp:+tpIn.value});
        draftLevels.delete(pid);await refresh();
      }catch(e){notice(e.message)}finally{saveBtn.disabled=false}
    };
    const beBtn=mk("button","","止损移至保本");beBtn.type="button";
    beBtn.onclick=()=>{
      slIn.value=num(p.entry*(1+p.dir*0.0015),2);
      draftLevels.set(pid,{sl:slIn.value,tp:tpIn.value});
    };
    acts.append(saveBtn,beBtn);

    // Per-order timer, style & autoPartialTp
    const optRow=mk("div","posOptRow");
    const holdLab=mk("label","","本单定时平仓（从保存起重新计时）");
    const holdSel=mk("select");holdSel.dataset.posEdit=pid;
    for(const [val,txt] of holdOptions) holdSel.append(new Option(txt,String(val)));
    holdSel.value=String(p.maxHoldMin||0);
    holdLab.append(holdSel);

    const styleLab=mk("label","","本单风险风格（仅影响本单移损与滚仓）");
    const styleSel=mk("select");styleSel.dataset.posEdit=pid;
    for(const k of ["conservative","normal","aggressive"]) styleSel.append(new Option(styleLabels[k],k));
    styleSel.value=p.style||"normal";
    styleLab.append(styleSel);
    optRow.append(holdLab,styleLab);

    const ptpLab=mk("label","check");
    const ptpIn=mk("input");ptpIn.type="checkbox";ptpIn.checked=!!p.autoPartialTp;ptpIn.dataset.posEdit=pid;
    ptpLab.append(ptpIn,mk("span","","本单开启 按风格自动分批止盈（平 50% 并推保本）"));

    const eopLab=mk("label","check");
    const eopIn=mk("input");eopIn.type="checkbox";eopIn.checked=p.exitOnProfit!==false;eopIn.dataset.posEdit=pid;
    eopLab.append(eopIn,mk("span","","本单策略失效/定时到期且浮亏时，不割肉、转为「等回本/微盈平仓」"));

    const optActs=mk("div","actions");
    const saveOptBtn=mk("button","accent","应用本单定时与策略设置");saveOptBtn.type="button";
    saveOptBtn.onclick=async()=>{
      if(needV7())return;
      saveOptBtn.disabled=true;notice();
      try{
        await call("posOptions",{which,posId:pid,patch:{maxHoldMin:+holdSel.value,style:styleSel.value,autoPartialTp:ptpIn.checked,exitOnProfit:eopIn.checked}});
        openEdits.delete(pid);await refresh();
      }catch(e){notice(e.message)}finally{saveOptBtn.disabled=false}
    };
    optActs.append(saveOptBtn);

    form.append(cols,acts,optRow,ptpLab,eopLab,optActs);
    det.append(form);
    if(customOpen)card.append(det);

    host.append(card);
  });
}

function renderPairs(pairs){
  const done=pairs.filter(x=>x.done&&!x.invalid), pending=pairs.filter(x=>!x.done).length;
  const avg=k=>done.reduce((n,x)=>n+x[k],0)/(done.length||1);
  say("pairCount",done.length+" 组完成 · "+pending+" 组观察中");
  $("pairMetrics").replaceChildren(...[["AI 平均",avg("aiR")],["规则平均",avg("ruleR")],["平均差额",avg("aiR")-avg("ruleR")]].map(([k,v])=>{
    const cell=mk("small","",k);cell.append(mk("b",v>0?"up":v<0?"down":"",done.length?signed(v,2)+"R":"—"));return cell;
  }));
  $("pairList").replaceChildren(...pairs.slice(0,8).map(x=>{
    const row=mk("div","pairItem");
    row.append(mk("b","",x.symbol+" · "+(x.ai?.name||"AI 跳过")+" / "+x.base.name),
      mk("small","",time(x.at)+" · "+(x.invalid?"数据不足":x.done?"AI "+signed(x.aiR,2)+"R  /  规则 "+signed(x.ruleR,2)+"R":"观察中")),
      mk("small","",x.reason||""),
      ...(x.why_this_could_fail?[mk("small","riskWarn","⚠️ 反方风险："+x.why_this_could_fail)]:[]));
    return row;
  }));
  if(!pairs.length)say("pairList","动态择策做出首次入场或跳过判断后，这里会自动记录。");
}
const EQ_COLORS=["#66e3b5","#7db0ff","#ffbe6b","#ff8fa3","#c09dff"];
function renderAnalytics(b){
  const list=(b.history||[]).slice().reverse().filter(h=>Number.isFinite(h.pnl));
  const totalPnl=list.reduce((s,h)=>s+h.pnl,0);
  const wins=list.filter(h=>h.pnl>0),losses=list.filter(h=>h.pnl<0);
  const grossWin=wins.reduce((s,h)=>s+h.pnl,0),grossLoss=Math.abs(losses.reduce((s,h)=>s+h.pnl,0));
  const pf=grossLoss>0?grossWin/grossLoss:(grossWin>0?Infinity:0);
  const fundingSum=list.reduce((s,h)=>s+(Number.isFinite(h.funding)?h.funding:0),0);
  let eq=0,peak=0,maxDD=0;
  const totalCurve=[0];
  const byStrat=new Map();
  for(const h of list){
    eq+=h.pnl;peak=Math.max(peak,eq);maxDD=Math.max(maxDD,peak-eq);
    totalCurve.push(eq);
    const id=h.strategy||"未知";
    const g=byStrat.get(id)||{id,n:0,w:0,pnl:0,gw:0,gl:0,rSum:0,rN:0,eq:0,peak:0,dd:0,curve:[0]};
    g.n++;if(h.pnl>0){g.w++;g.gw+=h.pnl;}else if(h.pnl<0){g.gl+=Math.abs(h.pnl);}
    g.pnl+=h.pnl;g.eq+=h.pnl;g.peak=Math.max(g.peak,g.eq);g.dd=Math.max(g.dd,g.peak-g.eq);
    if(Number.isFinite(h.netR)){g.rSum+=h.netR;g.rN++;}
    g.curve.push(g.eq);
    byStrat.set(id,g);
  }
  say("analyticsSub",list.length+" 笔已平仓（最近最多 30 笔可视化）");
  $("analyticsMetrics").replaceChildren(...[
    ["累计净盈亏 USDT",signed(totalPnl,2),totalPnl>=0?"up":"down"],
    ["胜率",list.length?num(100*wins.length/list.length,1)+"%":"—",""],
    ["盈亏比 PF",list.length?(pf===Infinity?"∞":num(pf,2)):"—",""],
    ["最大回撤 / 资金费",num(maxDD,2)+" / "+signed(fundingSum,2),""]
  ].map(([k,v,cls])=>{
    const el=mk("small","",k);el.append(mk("b",cls,v));return el;
  }));
  const strats=[...byStrat.values()].sort((a,b)=>b.pnl-a.pnl);
  const svg=$("equitySvg"),ns="http://www.w3.org/2000/svg";
  svg.replaceChildren();
  const topStrats=strats.slice(0,4);
  const series=[{name:"总权益曲线",vals:totalCurve,color:EQ_COLORS[0],width:2.5}];
  topStrats.forEach((g,idx)=>{
    // Align each strategy curve to the same x-axis steps for fair visual comparison
    const pts=[0];let cur=0;
    for(const h of list){if((h.strategy||"未知")===g.id)cur+=h.pnl;pts.push(cur);}
    series.push({name:g.id,vals:pts,color:EQ_COLORS[idx+1],width:1.6});
  });
  const allVals=series.flatMap(s=>s.vals);
  const minV=Math.min(0,...allVals),maxV=Math.max(0,...allVals);
  const span=Math.max(maxV-minV,1e-6);
  const W=640,H=180,PX=16,PY=14;
  const xOf=(i,n)=>PX+(n<=1?0:(i/(n-1))*(W-PX*2));
  const yOf=v=>H-PY-((v-minV)/span)*(H-PY*2);
  const zeroY=minV===maxV?H/2:yOf(0);
  if(list.length){
    const zLine=document.createElementNS(ns,"line");
    zLine.setAttribute("x1",PX);zLine.setAttribute("x2",W-PX);zLine.setAttribute("y1",zeroY);zLine.setAttribute("y2",zeroY);
    zLine.setAttribute("stroke","#384c5a");zLine.setAttribute("stroke-dasharray","4 4");
    svg.append(zLine);
    for(const s of series){
      const poly=document.createElementNS(ns,"polyline");
      poly.setAttribute("fill","none");
      poly.setAttribute("stroke",s.color);
      poly.setAttribute("stroke-width",String(s.width));
      poly.setAttribute("points",s.vals.map((v,i)=>xOf(i,s.vals.length).toFixed(1)+","+yOf(v).toFixed(1)).join(" "));
      svg.append(poly);
    }
  }else{
    const txt=document.createElementNS(ns,"text");
    txt.setAttribute("x",String(W/2));txt.setAttribute("y",String(H/2));
    txt.setAttribute("text-anchor","middle");txt.setAttribute("fill","#8da1a7");txt.setAttribute("font-size","13");
    txt.textContent="暂无已平仓记录，完成首笔结算后自动绘制净值曲线";
    svg.append(txt);
  }
  $("equityLegend").replaceChildren(...series.map(s=>{
    const item=mk("span","");const dot=mk("i","");dot.style.background=s.color;
    item.append(dot,document.createTextNode(s.name+" ("+signed(s.vals.at(-1),2)+")"));return item;
  }));
  $("attributionRows").replaceChildren(...strats.map(g=>{
    const tr=document.createElement("tr");
    const gpf=g.gl>0?num(g.gw/g.gl,2):(g.gw>0?"∞":"—");
    for(const [val,cls] of [
      [g.id,""],[g.n+" 笔",""],[num(100*g.w/g.n,1)+"%",""],
      [signed(g.pnl,2),g.pnl>=0?"up":"down"],[gpf,""],
      [g.rN?signed(g.rSum/g.rN,2)+"R":"—",""],[num(g.dd,2),""]
    ]){const td=tr.insertCell();td.textContent=val;if(cls)td.className=cls;}
    return tr;
  }));
}
function paint(s){
  const live=which==="live",b=s[which],list=positionsOf(b);
  $("runControls").hidden=false;
  $("exchangeKeys").hidden=!live;
  $("testAI").hidden=!s.ai;
  say("configure",s.ai?"AI 设置":"连接 AI");
  $("autoReview").disabled=!s.ai;
  if(!s.ai)$("autoReview").checked=false;
  const changed=state?.ai!==s.ai;
  state=s;
  if(changed)modes();
  say("health","● 本机在线 (v"+(s.version||"?")+")");
  const usage=s.usage,unclassified=usage.tokens-(usage.input||0)-(usage.output||0);
  const breakdown=usage.input||usage.output?"（输入 "+usage.input+" / 输出 "+usage.output+(unclassified>0?" / 未分项 "+unclassified:"")+"）":"";
  say("cost",(s.ai?s.model:"本地规则")+" · 今日 "+s.usage.calls+" 次 · 已报告 "+s.usage.tokens+" tokens"+breakdown+" · "+(live?(s.binance?"币安密钥已暂存":"未存币安密钥"):"观察模式可独立使用"));
  say("ps",status(s.paper)+(positionsOf(s.paper).length?" ("+positionsOf(s.paper).length+"单)":""));
  say("ls",status(s.live)+(positionsOf(s.live).length?" ("+positionsOf(s.live).length+"单)":""));
  say("title",live?"币安实盘":"模拟账户");say("status",status(b));
  $("banner").className="callout"+(live||b.locked||b.fault?" warn":"");
  say("banner",b.fault?"请立即登录交易所核对仓位及保护单。"+b.fault:b.locked?"已触发连亏熔断，暂停新单。跨日不会自动恢复。":
    live?"BTCUSDT 永续 · 真实资金 · 单向逐仓 1–3×。止损按合约价触发，成交可能滑点。":
    "虚拟资金 · 无需密钥。可按需调整下方的交易范围与策略；启动后将自动收起为「修改」模式，每张持仓卡片均可单独定制。");
  $("summary").replaceChildren(...[["持仓数",list.length+" / "+(live?1:(b.config?.maxPositions||3))],["已平仓 / 胜率",(b.count||0)+" 笔 · "+(b.count?num(100*b.wins/b.count)+"%":"—")],["净收益 USDT",signed(b.total||0,2)],["连亏熔断",b.losses.filter(t=>Date.now()-t<86400000).length+" / "+(b.config.lossLimit??2)]].map(([k,v])=>{
    const el=document.createElement("small"),val=document.createElement("b");el.textContent=k;val.textContent=v;el.append(val);return el;
  }));

  document.body.dataset.account=which;
  document.body.dataset.view=customOpen?"advanced":"simple";
  $("simpleView").setAttribute("aria-pressed",String(!customOpen));
  $("advancedView").setAttribute("aria-pressed",String(customOpen));
  $("summary").hidden=!list.length&&!b.count&&!b.enabled&&!customOpen;
  $("banner").hidden=!live&&!b.locked&&!b.fault&&!customOpen;
  renderTraining(s);
  renderAnalytics(b);
  renderPairs(b.comparisons||[]);
  syncRuntimePanel(b,live);
  renderBTC(b,live,!!(b.enabled||list.length));
  renderPosList(b,live);

  const ns=s.notify||{};
  say("notifyStatus",ns.configured?"已连接 "+ns.channel+" · 已发送 "+ns.sentCount+" 条"+(ns.lastError?" · 最近异常："+ns.lastError:""):"尚未配置告警通道（仅内存暂存）");

  say("last",[b.error||b.note,b.lastCheck?"上次检查 "+time(b.lastCheck):""].filter(Boolean).join(" · "));
  const adv=$("adviceCard");
  if(b.advice&&(customOpen||!list.length)){
    adv.hidden=false;
    adv.className="adviceBox"+(b.advice.adherence==="override"?" override":"");
    adv.replaceChildren(
      mk("b","",(b.advice.adherence==="override"?"⚡ AI 大行情异动预警 · ":"✅ AI 策略复核 · ")+(names[b.advice.action]||b.advice.action)+(b.advice.symbol?" · "+b.advice.symbol:"")+" @ "+num(b.advice.price)),
      ...(b.advice.id?[mk("div","","本次复核 · "+(market?.rows.find(q=>q.id===b.advice.id)?.name||b.advice.id))]:[]),
      mk("div","",b.advice.reason),
      ...(b.advice.why_this_could_fail?[mk("small","riskWarn","⚠️ 潜在风险/反方："+b.advice.why_this_could_fail)]:[]),
      mk("small","","复核条件："+(b.advice.watch||"—")+" · "+time(b.advice.at))
    );
  }else{adv.hidden=true;adv.replaceChildren();}

  $("stop").hidden=!b.enabled;
  $("settle").hidden=true;
  $("unlock").hidden=!b.locked||!!b.fault||list.length>0;
  if(b.locked&&list.length&&!live)say("banner","连亏熔断，已停止新开仓。已有模拟仓继续检查止盈止损，全部结算后可手动解锁。");
  if(b.enabled&&b.remaining!=null)say("last","还可新开 "+Math.max(0,b.remaining-list.length)+" 单 · 监控中 "+list.length+" 单 · "+$("last").textContent);
  $("sampleLong").disabled=$("sampleShort").disabled=!!(b.enabled||b.locked||b.fault);
  $("reconcile").hidden=!live||!b.fault;
  $("oldAI").hidden=s.version>=13;
  $("legacy").hidden=s.version>=3;
  const legacy=!(s.version>=3);
  $("lossLimit").disabled=legacy;
  if(legacy)$("lossLimit").value=2;
  $("duration").querySelector('[value="three"]').disabled=legacy;
  $("mode").querySelector('[value="radar"]').disabled=legacy;
  if(legacy&&$("mode").value==="radar"){$("mode").value="best";explain()}
  $("connectLive").hidden=!live||s.binance;
  say("start",live?"确认配置并授权实盘":"按当前设置启动模拟");
  $("start").className=live?"warn":"accent";
  say("log",b.events.map(e=>time(e.time)+" · "+e.text).join("\n")||"暂无执行记录");
  say("history",b.history.map(h=>time(h.time)+" "+h.symbol+" "+(h.leverage?h.leverage+"× ":"")+(h.style?"["+(styleLabels[h.style]||h.style)+"] ":"")+h.strategy+" "+(h.dir>0?"多":"空")+" "+signed(h.pnl,2)+" USDT"+(Number.isFinite(h.funding)?"（资金费 "+signed(h.funding,3)+"）":"")+" · "+h.reason).join("\n"));
}
async function refresh(){try{paint(await call("state"))}catch{say("health","本机离线");notice("无法连接本地服务，请检查进程和交易所保护单。")}}
const regimes={up:"上涨趋势",down:"下跌趋势",range:"震荡",mixed:"方向不明",transition:"突破与小时趋势冲突"};
const trainDay=86400000;
const trainDate=t=>new Date(t).toISOString().slice(0,10);
function trainingPeriod(){
  const days=Number($("trainPeriod").value),end=Date.now()-trainDay;
  for(const id of ["trainFrom","trainTo"]){
    $(id).max=trainDate(end);$(id).disabled=!!days;
  }
  if(days){
    $("trainTo").value=trainDate(end);
    $("trainFrom").value=trainDate(end-(days-1)*trainDay);
  }
}
trainingPeriod();
$("trainPeriod").onchange=trainingPeriod;
const trainingSymbols=()=>Array.from(document.querySelectorAll("#trainCoins input:checked"),e=>e.value);
function trainingCost(){
  const n=trainingSymbols().length;
  say("trainCost",$("trainAI").checked?"本次最多 "+n+" 次 "+state.model+" 请求，每币最多 10 组摘要。":"仅本机计算 · 不消耗模型 Token");
}
$("trainCoins").onchange=$("trainAI").onchange=trainingCost;
let trainStamp="",hadModel;
function renderTraining(s){
  const data=s.training;
  $("training").hidden=!data;
  if(!data)return;
  const {job,coins}=data;
  if(hadModel!==s.ai){$("trainAI").checked=!!s.ai;hadModel=s.ai}
  $("trainAI").disabled=!s.ai||job.running;
  $("trainFields").disabled=job.running;
  $("trainGo").hidden=job.running;$("trainStop").hidden=!job.running;
  $("trainProgress").hidden=!job.running;$("trainProgress").value=job.percent||0;
  say("trainStatus",job.running?job.symbol+" · "+job.phase+" "+job.percent+"%":job.message||(data.archived?.length?data.archived.join("、")+" 旧版经验已保留。策略条件已更新，请重新训练后使用。":s.ai?"后台运行，关闭页面后可回来查看进度。":"未连接模型，仍可本地训练。"));
  trainingCost();
  const stamp=JSON.stringify(data.coins)+job.running;
  if(trainStamp===stamp)return;
  trainStamp=stamp;
  $("trainResults").replaceChildren(...coins.map(c=>{
    const item=mk("div","pairItem");
    item.append(mk("b","",c.symbol+" · "+c.count+" 个训练日 · "+c.samples+" 笔回放"),
      mk("small","",c.from+" 至 "+c.to+" · "+(!c.active?"已停用":c.live?"模拟及实盘使用":"仅模拟使用")));
    if(c.review)item.append(mk("p","",c.model+" · "+c.review));
    const details=mk("details","");
    details.append(mk("summary","","查看经验与使用范围"));
    for(const r of c.rows){
      const [id,tf,dir,reg]=r.id.split("|");
      const adj=r.veto?"AI 已取消加分":r.bonus?signed(r.bonus,2)+" 分":"暂不调分";
      details.append(mk("small","",id+" · "+tf+" · "+(dir==="1"?"多":"空")+" · "+regimes[reg]+" · "+r.n+" 笔 · 前段 "+signed(r.train,2)+"R / 后段 "+signed(r.test,2)+"R · "+adj));
    }
    const buttons=mk("div","actions");
    function control(label,cmd,patch,warning){
      const btn=mk("button","",label);btn.disabled=job.running;
      btn.onclick=async()=>{
        if(warning&&!confirm(c.symbol+" · "+warning))return;
        btn.disabled=true;
        try{await call(cmd,{symbol:c.symbol,...patch});await refresh()}catch(e){notice(e.message)}finally{btn.disabled=false}
      };
      buttons.append(btn);
    }
    control(c.active?"停用":"启用模拟","trainUse",{active:!c.active});
    if(c.active&&c.symbol==="BTCUSDT")control(c.live?"仅用于模拟":"也用于实盘","trainUse",{active:true,live:!c.live},c.live?"":"实盘动态择策将使用这批历史评分。不会启动交易，确认启用？");
    control("清空训练","trainClear",{},"删除该币种历史训练摘要？已结算的交易记录不受影响。");
    details.append(buttons);item.append(details);return item;
  }));
}
action("trainGo",async()=>{
  const symbols=trainingSymbols();
  if(!symbols.length)throw Error("请选择至少一个币种");
  const replace=$("trainReplace").checked;
  if(replace&&!confirm(symbols.join("、")+" 将仅保留所选日期的历史训练摘要，删除区间外训练记录。确认替换？"))return;
  await call("trainStart",{symbols,replace,from:$("trainFrom").value,to:$("trainTo").value,ai:$("trainAI").checked});
  $("trainReplace").checked=false;
});
action("trainStop",()=>call("trainStop"));

function renderBoard(){
  const m=market;
  if(!m)return;
  const enhanced=!!m.regime;
  if(!enhanced){$("period").value="7";$("exitView").value="fixed"}
  $("period").disabled=$("exitView").disabled=!enhanced;
  const symbol=m.symbol,days=+$("period").value,exit=$("exitView").value;
  const stats=q=>q.exits?.[exit]?.[days]||(exit==="fixed"&&days===7?q:null);
  const board=m.rows.slice().sort((a,b)=>Number(b.active)-Number(a.active)||
    Number(!!stats(b)?.n)-Number(!!stats(a)?.n)||(stats(b)?.net||0)-(stats(a)?.net||0));
  const r=m.regime;
  say("bias",r?(r.changed?regimes[r.previous]+" → ":"")+regimes[r.key]+(r.early?" · 15 分钟突破确认":" · 近 12 小时收盘走势")+(m.context.hot?" · 波动过高，暂停自动入场":""):"新版后端启动后显示多周期表现");
  const info=m.learning;
  $("learnBox").hidden=!info||info.which!==which;
  if(info&&info.which===which){
    const route={up:"上涨趋势 · 只选顺势做多，排除震荡反转",down:"下跌趋势 · 只选顺势做空，排除震荡反转",range:"震荡行情 · 优先区间反转",transition:"周期冲突 · 暂停择策",mixed:"方向不明 · 结合近期表现筛选"};
    say("routing",(info.screened?"当前托管范围":"盯盘参考")+" ｜ "+(m.scene?.pause||route[r.key]));
    say("shortlist",info.count?(info.screened?"托管初筛 ":"观察信号 ")+info.count+" 条 · "+info.top.join(" / ")+"（不代表可下单）":"当前没有匹配的候选，继续等待");
    say("sampleCount",(which==="live"?"实盘":"模拟")+" · 同类行情经验 "+info.examples.reduce((n,x)=>n+x.n,0)+" 笔");
    $("sampleRows").replaceChildren(...info.examples.map(x=>{
      const item=mk("div","pairItem",x.name+(x.dir>0?" · 多":" · 空"));
      item.append(mk("small","",x.n+" 笔 / "+x.w+" 胜 · "+(x.n<5?"积累样本中":"保守估计 "+signed(x.edge,2)+"R · 排序 "+signed(x.bonus,2)+" 分")));
      return item;
    }));
  }
  const chosen=$("strategy").value;
  const row=board.find(q=>q.id===chosen);
  say("fixedStats",row?.periods?symbol+" · 固定目标 · "+[1,3,7].map(d=>{
    const s=row.periods[d];return d+"天 "+(s?.n?s.win+"% / "+num(s.net)+"R / "+s.n+"笔":"无平仓");
  }).join(" · "):"");
  $("rows").replaceChildren(...board.map(q=>{
    const tr=document.createElement("tr"),s=stats(q);
    const badge=q.experimental?"试验":q.blocked?"暂停":q.active?(q.dir>0?"多":"空"):"—";
    const match=q.blocked?q.blocked:q.compatible===false?"AI 排除":{match:"同向",against:"逆势",neutral:"待判断"}[q.fit]||"—";
    for(const v of [q.name+" · "+q.tf+(q.qualified?" ✓":""),badge,q.fit==="match"&&q.family==="reversal"?"适配":match,
      s?.n?num(s.w*100/s.n,1)+"% · "+s.n+"笔":"—",s?.n?signed(s.net,2):"—",s?.n?num(s.dd):"—"]){
      tr.insertCell().textContent=v;
    }
    const btn=document.createElement("button");btn.textContent="回放";btn.disabled=!s?.n;
    btn.onclick=async()=>{try{
      const {replay:r}=await call("replay",{symbol,strategy:q.id,days,exit});
      if(symbol!==$("symbol").value||days!==+$("period").value||exit!==$("exitView").value)return;
      say("replay",r.name+" · "+days+" 天 · "+$("exitView").selectedOptions[0].text+" · "+r.count+" 笔，最多展示最近 20 笔\n"+r.stats.map(t=>time(t.start)+" "+(t.dir>0?"多":"空")+" "+num(t.entry)+" → "+num(t.exit)+" · "+num(t.result)+"R").join("\n"));
    }catch(e){notice(e.message)}};
    tr.insertCell().append(btn);return tr;
  }));
}
$("period").onchange=$("exitView").onchange=()=>{say("replay","");renderBoard()};
$("strategy").onchange=()=>{renderBoard();if(state)paint(state)};
$("followWatch").onclick=()=>{
  if(!market||market.symbol!==$("symbol").value)return notice("请等待行情更新");
  const params=new URLSearchParams(location.search);
  let pinned;
  try{pinned=JSON.parse(localStorage.getItem("pulse_selected")||"{}")[market.symbol]}catch{}
  const id=params.get("pair")===market.symbol&&params.get("rule")||pinned;
  if(!id||!market.rows.some(q=>q.id===id&&!q.experimental))return notice("请先在盯盘页选择非试验策略，再从该币种打开策略台。");
  $("strategy").value=id;renderBoard();
  const authorized=getCheckedSymbols();
  notice("已沿用入场规则。"+(authorized.length?"交易范围为 "+authorized.join(" / ")+"。":"")+"止盈和仓位管理沿用策略台设置。");
};
async function prices(){
  const symbol=$("symbol").value;
  document.querySelector("header a").href="index.html?pair="+encodeURIComponent(symbol);
  try{
    const account=which,m=await call("market",{symbol,which:account});
    if(account!==which||symbol!==$("symbol").value)return;
    market=m;priceCache.set(symbol,{price:m.price,atr:m.context?.atr||0,at:Date.now(),loading:false});
    say("price",num(m.price));say("local",m.local);say("updated",time(m.at));
    const mc=m.micro;
    say("microInfo",mc?["微观结构：",mc.fundingRate!=null?"资金费 "+signed(mc.fundingRate*100,4)+"%":"",mc.basisPct!=null?"基差 "+signed(mc.basisPct,4)+"%":"",mc.openInterest!=null?"OI "+num(mc.openInterest,1):""].filter(Boolean).join(" · "):"");
    if(state)renderPosList(state[which],which==="live");
    const c=m.context;
    const key=m.rows.filter(q=>q.active&&q.compatible!==false).map(q=>symbol+q.id+q.end+m.regime?.key).sort().join("/")||
      (!c.hot&&c.h1&&c.h1===c.h4&&Math.abs(m.price-c.ema)<.5*c.atr?symbol+"/trend/"+c.h1+"/"+Math.floor(m.at/3600000):"");
    if($("autoReview").checked && !document.hidden && key && seenSignal!==key && !$("review").disabled){
      seenSignal=key;
      $("review").click();
    }
    const old=$("strategy").value;
    if($("strategy").dataset.symbol!==symbol){
      $("strategy").replaceChildren(new Option("请选择入场策略",""),...m.rows.filter(q=>!q.experimental&&!q.id.startsWith("adaptive_")).map(q=>new Option(q.name+" · "+q.tf,q.id)));
      $("strategy").dataset.symbol=symbol;
      if(m.rows.some(q=>!q.experimental&&q.id===old))$("strategy").value=old;
    }
    renderBoard();
    if(state)renderBTC(state[which],which==="live",!!(state[which].enabled||positionsOf(state[which]).length));
  }catch(e){if(symbol!==$("symbol").value)return;market=null;if(state)renderBTC(state[which],which==="live",!!(state[which].enabled||positionsOf(state[which]).length));$("learnBox").hidden=true;say("price","—");say("local",e.message);say("rows","");say("bias","");say("fixedStats","");say("updated","信号暂停")}
}
function runtimeValues(){
  const checked=getCheckedSymbols();
  const list=checked.length?checked:[$("symbol").value];
  const minLeverage=+$("minLeverage").value;
  const budget=allocation();
  const maxLeverage=budget.maxLeverage;
  return {
    symbol:list[0],symbols:list,
    ...budget,minLeverage,leverage:Math.round((minLeverage+maxLeverage)/2),
    maxPositions:+$("maxPositions").value||3,
    riskStyle:selectedStyle,
    maxHoldMin:+$("maxHoldMin").value||0,
    cooldownMin:+$("cooldownMin").value||0,
    exitOnProfit:$("exitOnProfit").checked,
    stopWorkingType:$("stopWorkingType").value,
    autoPartialTp:$("autoPartialTp").checked,
    dynamicTp:$("dynamicTp").checked,trailing:$("trailing").checked,
    allowAdd:$("allowAdd").checked,
    allowHedge:$("allowHedge").checked
  };
}
function config(){
  const selection=$("mode").value,model=selection.startsWith("adaptive_"),mode=model?"fixed":selection;
  if(!model&&mode==="fixed"&&(!$("strategy").value||market?.symbol!==$("symbol").value))throw Error("请确认标的，并选择或沿用一条入场策略");
  const settings=runtimeValues();
  const useBTC=settings.symbols.length===1&&settings.symbol==="BTCUSDT"&&mode!=="smart";
  return {...settings,mode,strategy:model?selection:$("strategy").value||"mid_rsi",horizon:useBTC?cycleForForm():"",
    duration:$("duration").value,lossLimit:+$("lossLimit").value,filter:!$("filter").disabled&&$("filter").checked,manage:!$("manage").disabled&&$("manage").checked};
}
function markRuntimeDirty(){
  runtimeDirty=true;
  if(state)syncRuntimePanel(state[which],which==="live");
}
document.querySelectorAll("#symbolChecks input").forEach(el=>{
  el.onchange=()=>{
    if(!getCheckedSymbols().length){el.checked=true;return notice("请至少保留一个交易币种");}
    markRuntimeDirty();if(state)paint(state);
  };
});
document.querySelectorAll("#riskStyleSeg button").forEach(btn=>{
  btn.onclick=()=>{
    paintStyleButtons(btn.dataset.style);
    markRuntimeDirty();
  };
});
for(const id of ["minLeverage","maxLeverage","leverage","maxTotalMargin","maxTotalNotional","maxPositions","maxHoldMin","cooldownMin","exitOnProfit","stopWorkingType","autoPartialTp","dynamicTp","trailing","allowAdd","allowHedge"]){
  $(id).onchange=markRuntimeDirty;
}
$("toggleEditScope").onclick=()=>{
  editScopeOpen=!editScopeOpen;
  if(!editScopeOpen)runtimeDirty=false;
  if(state)syncRuntimePanel(state[which],which==="live");
};
$("closeEditScope").onclick=()=>{
  editScopeOpen=false;runtimeDirty=false;
  if(state)syncRuntimePanel(state[which],which==="live");
};
action("saveRuntime",async()=>{
  if(needV7())return;
  if(state.version<13)throw Error("请先更新后端");
  const rv=runtimeValues();
  await call("setConfig",{which,config:rv});
  runtimeDirty=false;editScopeOpen=false;
  notice("已更新本次范围配置（不中断当前持仓）："+rv.symbols.join(" / ")+" · 杠杆 "+rv.minLeverage+"–"+rv.maxLeverage+"× · 总保证金≤"+rv.maxTotalMargin+" · "+(styleLabels[rv.riskStyle]||rv.riskStyle));
});
action("configure",()=>{$("keys").hidden=!$("keys").hidden;if(!$("keys").hidden)$("aiKey").focus()});
function nameProvider(){
  const name=$("provider").selectedOptions[0].text;
  say("providerTitle","连接 "+name);
  say("keyLabel",name+" 密钥（API Key）");
}
action("testAI",async()=>{
  if($("aiKey").value.trim())return notice("请先保存新密钥，再测试连接。");
  say("keyResult","正在复核当前行情…");
  try{
    const symbol=$("symbol").value;
    const result=await call("observe",{symbol,which,entryOnly:true});
    if(!result.advice)throw Error(result.fallback||"未收到有效结果");
    say("keyResult","连接成功，已收到 "+state.model+" 的复核结果。");
    if(symbol===$("symbol").value)say("advice",advice(result.advice));
  }catch(e){
    say("keyResult","未能验证连接 · "+(e.message.includes("401")?"密钥无效，请检查是否完整。":e.message.includes("402")?"请检查模型账户余额。":e.message));
  }
});
action("saveAI",async()=>{
  if(!(state?.version>=4))return notice("请先重启本地服务再接入模型。");
  if(!$("aiKey").value.trim())return notice("请先粘贴密钥。");
  try{await call("keys",{kind:"ai",provider:$("provider").value,model:$("model").value,ai:$("aiKey").value.trim()})}
  finally{$("aiKey").value=""}
  say("keyResult","密钥已保存，尚未启动。可测试连接，或返回托管选择运行方式。");
});
action("saveBinance",async()=>{
  try{await call("keys",{kind:"binance",key:$("bkey").value.trim(),secret:$("bsecret").value.trim()})}
  finally{$("bkey").value=$("bsecret").value=""}
  $("keys").hidden=true;
  notice("币安密钥已暂存。核对实盘参数并确认授权后才会启动跟单。");
});
action("clear",async()=>{await call("clear");say("keyResult","密钥已清除。")});
$("notifyChannel").onchange=()=>{
  const isTg=$("notifyChannel").value==="telegram";
  $("notifyTgFields").hidden=!isTg;$("notifyHookField").hidden=isTg;
};
action("saveNotify",async()=>{
  const channel=$("notifyChannel").value;
  try{
    if(channel==="telegram")await call("notifySet",{channel,token:$("notifyToken").value.trim(),chatId:$("notifyChatId").value.trim()});
    else await call("notifySet",{channel,url:$("notifyUrl").value.trim()});
  }finally{$("notifyToken").value=$("notifyUrl").value="";}
  say("notifyStatus","告警配置已暂存内存，点击「发送测试」验证推送。");
});
action("testNotify",async()=>{await call("notifyTest");notice("已发送测试告警，请检查手机通知。")});
action("clearNotify",async()=>{await call("notifyClear");say("notifyStatus","已清除告警通道。")});
action("review",async()=>{
  if(!state.ai){$("keys").hidden=false;notice("请先接入 AI。本地规则提示仍可使用。");return}
  const symbol=$("symbol").value;$("advice").closest("details").open=true;say("advice","复核中 · 本地提示继续有效");
  let res;
  try{res=await call("observe",{symbol,which})}catch(e){say("advice","复核失败，请参考本地提示");throw e}
  if(symbol===$("symbol").value)$("advice").closest("details").open=true;
  if(symbol===$("symbol").value)say("advice",res.advice?res.scope+" · 当时快照 · "+advice(res.advice):res.fallback);
});
function connectExchange(){
  $("keys").hidden=false;$("exchangeKeys").open=true;$("bkey").focus();
}
$("connectLive").onclick=connectExchange;
function selectView(advanced){
  if(!state)return;
  $("keys").hidden=true;
  customOpen=advanced;
  if(!advanced)editScopeOpen=false;
  paint(state);
}
$("backHome").onclick=()=>{$("keys").hidden=true;$("aiKey").value=$("bkey").value=$("bsecret").value=""};
$("simpleView").onclick=()=>selectView(false);
$("advancedView").onclick=()=>selectView(true);
$("customize").onclick=()=>{selectView(true);$("runtimePanel").scrollIntoView({block:"start",behavior:"smooth"})};
function authorize(c,account){
  if(account!=="live")return "";
  return prompt(["真实资金 · "+c.symbols.join("/")+" · "+labels[c.mode]+(c.mode==="fixed"?" "+$("strategy").selectedOptions[0].text:""),
    "授权 "+($("duration").querySelector('option[value="'+c.duration+'"]')?.text||c.duration)+" · 连亏 "+c.lossLimit+" 单暂停",
    cycleName(c.horizon)+" · 逐仓 "+c.minLeverage+"–"+c.maxLeverage+"× · 可用保证金 "+c.maxTotalMargin+" USDT",
    "累计亏损 "+num(c.lossBudget)+" USDT 暂停新单 · 单笔风险预算 "+num(c.risk)+" USDT",
    [c.manage&&"AI 双重确认调仓",c.autoPartialTp&&"自动减半",c.trailing&&"移动止损",c.dynamicTp&&"动态止盈"].filter(Boolean).join(" · "),
    "可能调整交易所杠杆。滑点可能导致超额损失。输入 开启实盘 "+c.symbols.join("/")].join("\n"));
}
async function checkLive(c){
  if(c.symbols.length!==1||c.symbol!=="BTCUSDT")throw Error("实盘仅支持 BTCUSDT 永续");
  const account=which;
  const fresh=await call("assessBTC");
  if(which!==account)throw Error("账户已切换，操作取消");
  paint(fresh);
  const report=fresh.screen;
  if(!report?.rows)throw Error(report?.error||"正在检查历史表现，完成后请重新确认授权");
  if(!report.rows.some(r=>r.pass&&r.horizon===c.horizon&&(c.mode!=="fixed"||r.id===c.strategy)))
    throw Error("该周期没有通过分段检验的策略，未开启实盘。可查看下方回测或使用模拟盘。");
}
async function launchPreset(local=false){
  if(local&&which!=="paper")throw Error("规则体验仅支持模拟盘");
  if(!local&&!state.ai){$("keys").hidden=false;$("aiKey").focus();return}
  if(!(state.version>=13))throw Error("请在全部任务结束、空仓并清除密钥后重启本机服务。");
  const account=which,symbol=$("symbol").value;
  if(account==="live"&&!state.binance)return connectExchange();
  if(symbol!=="BTCUSDT")throw Error("简易托管只支持 BTCUSDT 永续");
  const budget=allocation();
  const c={...budget,horizon,mode:local?"radar":"pick",strategy:"mid_rsi",symbol,symbols:[symbol],duration:"three",lossLimit:2,
    minLeverage:1,leverage:Math.min(2,budget.maxLeverage),maxPositions:1,
    riskStyle:"auto",cooldownMin:30,maxHoldMin:0,exitOnProfit:false,autoPartialTp:true,dynamicTp:true,
    trailing:true,manage:!local,allowAdd:false,allowHedge:false};
  if(account==="live")await checkLive(c);
  const confirm=authorize(c,account);
  if(confirm===null)return;
  await call("start",{which:account,config:c,confirm});
  runtimeDirty=editScopeOpen=customOpen=false;
}
action("hostStart",()=>launchPreset());
action("paperTrial",()=>launchPreset(true));
action("start",async()=>{
  if(needV7())return;
  if(!(state.version>=13))throw Error("请先加载新版托管服务");
  if(which==="live"&&!state.binance)return connectExchange();
  const c=config(),account=which;
  if(account==="live")await checkLive(c);
  if(c.mode==="smart"&&!window.confirm("纯 AI 模拟可能频繁亏损，会产生模型调用费用。确认启动？"))return;
  const confirm=authorize(c,account);
  if(confirm!==null){
    await call("start",{which:account,config:c,confirm});
    runtimeDirty=false;editScopeOpen=false;
  }
});
for(const [id,dir] of [["sampleLong",1],["sampleShort",-1]])action(id,async()=>{
  if(needV7())return;
  await call("sample",{which:"paper",config:config(),dir});
  runtimeDirty=false;editScopeOpen=false;
});
action("stop",()=>call("stop",{which}));
action("settle",()=>call("settle",{which:"paper"}));
action("unlock",()=>call("unlock",{which,confirm:prompt("复核亏损后输入 解除熔断")}));
action("reconcile",()=>call("reconcile",{which:"live",confirm:prompt("请核对仓位、成交与保护单。异常单请先在币安处理，再输入 已核对币安")}));
$("autoReview").onchange=()=>{seenSignal="";if($("autoReview").checked)prices()};
$("mode").onchange=()=>{explain();if(state)paint(state)};
$("provider").onchange=()=>{nameProvider();$("aiKey").value="";$("model").value=$("provider").value==="deepseek"?"deepseek-flash":"gpt-4o-mini"};
$("symbol").onchange=()=>{if(state)syncRuntimePanel(state[which],which==="live");market=null;$("learnBox").hidden=true;say("advice","标的已切换，请重新复核");say("replay","");say("rows","");say("price","—");prices()};
for(const b of document.querySelectorAll("[data-tab]"))b.onclick=()=>{
  if(!state)return;
  if(which===b.dataset.tab)return;
  which=b.dataset.tab;
  $("maxTotalMargin").value=which==="live"?"":"100";
  $("lossBudget").value="";$("maxLeverage").value="3";$("minLeverage").value="1";
  if(which==="live")$("symbol").value="BTCUSDT";
  customOpen=false;runtimeDirty=false;editScopeOpen=false;$("keys").hidden=true;notice();$("duration").value="three";$("manage").checked=$("filter").checked=false;
  document.querySelector(".tabs .active").classList.remove("active");b.classList.add("active");
  modes();$("mode").value=state.ai?"pick":"radar";explain();paint(state);$("learnBox").hidden=true;prices();
};
const pair=new URLSearchParams(location.search).get("pair");
if([...$("symbol").options].some(o=>o.value===pair))$("symbol").value=pair;
refresh().then(()=>{if(state){$("provider").value=state.provider;nameProvider();$("model").value=state.model}});
prices();
setInterval(()=>{if(!document.hidden)refresh()},4000);
setInterval(async()=>{if(!document.hidden&&!polling){polling=true;try{await prices()}finally{polling=false}}},15000);

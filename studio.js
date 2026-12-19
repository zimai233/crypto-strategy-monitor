"use strict";
if(location.origin!=="http://127.0.0.1:8787"){
  document.body.textContent="此页面仅允许在本机服务中使用，请打开 http://127.0.0.1:8787/";
  throw Error("Local service required");
}
const $=id=>document.getElementById(id);
let which="paper",state,market,polling=false,seenSignal="";
const labels={radar:"有效信号择优",best:"7 天稳健择优",fixed:"指定策略",pick:"AI 选择策略",smart:"AI 智能 · 高风险 · 仅模拟"};
const desc={radar:"在近 7 天至少 5 笔、净 R 为正的策略中，选择当前有效且评分最高的信号。",best:"只跟踪 7 天综合排名第一的合格策略，未触发就等待。按 15 分钟更新排名。",
 fixed:"只执行所选规则的有效信号，不要求回测排名靠前。",
 pick:"只从已触发且样本合格的前四个候选中选择，允许全部否决。超时不进场。",
 smart:"高风险实验。AI 可独立决定多空、入场和退出，无需规则信号。仍强制波动止损、2R 目标和熔断，禁止实盘。"};
const names={long:"模拟做多",short:"模拟做空",exit:"模拟退出",wait:"等待",allow:"放行",veto:"过滤",protect:"复核保本",half:"减半建议",hold:"保持"};
const num=n=>Number(n).toFixed(2), time=n=>new Date(n).toLocaleString("zh-CN",{hour12:false});
const say=(id,v)=>$(id).textContent=v;
function notice(msg=""){say("alert",msg);$("alert").hidden=!msg}
async function call(cmd,data={}){
  const r=await fetch("/pilot",{method:"POST",headers:{"Content-Type":"application/json","X-Radar":"1"},body:JSON.stringify({cmd,...data})});
  const v=await r.json();if(!r.ok)throw Error(v.error);return v;
}
function action(id,fn){
  $(id).onclick=async()=>{
    $(id).disabled=true;notice();
    try{await fn();await refresh()}catch(e){notice(e.message)}finally{$(id).disabled=false}
  };
}
function explain(){
  const mode=$("mode").value,smart=mode==="smart";
  $("fixedLabel").hidden=mode!=="fixed";
  $("filter").disabled=mode==="pick"||smart||!state.ai;
  $("manage").disabled=smart||!state.ai;
  say("explain",desc[mode]||"");
  $("explain").className=smart?"warn":"";
  $("sampleLong").hidden=$("sampleShort").hidden=which==="live"||smart;
}
function modes(){
  const old=$("mode").value;
  const options=Object.keys(labels).filter(k=>k!=="smart"&&k!=="pick"||state.ai&&(k!=="smart"||which==="paper"));
  $("mode").replaceChildren(...options.map(k=>new Option(labels[k],k)));
  if(options.includes(old))$("mode").value=old;
  explain();
}
const status=b=>b.fault?"异常锁定":b.locked?"已熔断":b.enabled?"运行中":b.position?"只跟踪":"已关闭";
const advice=a=>time(a.at)+" · "+names[a.action]+" "+a.id+" @ "+num(a.price)+"\n"+a.reason+"\n复核条件 · "+a.watch;
function paint(s){
  const live=which==="live",b=s[which],p=b.position;
  $("runControls").hidden=false;
  $("exchangeKeys").hidden=!live;
  $("testAI").hidden=!s.ai;
  say("configure",s.ai?"AI 设置":"连接 AI");
  $("autoReview").disabled=!s.ai;
  if(!s.ai)$("autoReview").checked=false;
  const changed=state?.ai!==s.ai;
  state=s;
  if(changed)modes();
  say("health","● 本机在线");
  say("cost",(s.ai?s.model:"本地规则")+" · 今日 "+s.usage.calls+"/"+s.limit+" 次 · 已报告 "+s.usage.tokens+" tokens · "+(live?(s.binance?"币安密钥已暂存":"未存币安密钥"):"观察模式可独立使用"));
  say("ps",status(s.paper));say("ls",status(s.live));say("title",live?"币安实盘":"模拟账户");say("status",status(b));
  $("banner").className="callout"+(live||b.locked||b.fault?" warn":"");
  say("banner",b.fault?"请立即登录交易所核对仓位及保护单。"+b.fault:b.locked?"已触发连亏熔断，暂停新单。跨日不会自动恢复。":
    live?"真实资金 · 仅 BTC / ETH，单向逐仓 1–3 倍。每单名义金额 ≤500 USDT，预估风险 ≤10 USDT。跳空和滑点可能使实际损失超过预估。":
    "虚拟资金 · 无需交易所密钥。每次成交计 0.05% 手续费及 0.02% 滑点，不含资金费与强平。演练单也计入本账户统计。");
  $("summary").replaceChildren(...[["已平仓",b.count||0],["胜率",b.count?num(100*b.wins/b.count)+"%":"—"],["净收益 USDT",num(b.total||0)],["连亏",b.losses.filter(t=>Date.now()-t<86400000).length+" / "+(b.config.lossLimit??2)]].map(([k,v])=>{
    const el=document.createElement("small"),val=document.createElement("b");el.textContent=k;val.textContent=v;el.append(val);return el;
  }));
  const c=b.config;
  say("activeCfg",b.enabled||p?c.symbol+" · "+(p?.strategy==="手动演练"?"手动演练":labels[c.mode])+" · "+(b.enabled?(b.until?"授权至 "+time(b.until):c.duration==="once"?"仅此单":c.duration==="three"?"剩余 "+b.remaining+" 单":"常开"):"停止新单")+
    (c.filter?" · AI 过滤":"")+(c.manage?" · 允许干预":""):"");
  const px=p&&market?.symbol===p.symbol&&Date.now()-market.at<30000?market.price:null;
  say("pos",p?p.symbol+" · "+p.strategy+" · "+(p.dir===1?"多":"空")+" · "+(p.pending||("均价 "+num(p.entry)+" · 数量 "+p.qty+" · 止损 "+num(p.stop)+" · 止盈 "+num(p.tp)+(px?" · 浮盈亏 "+num((px-p.entry)*p.dir*p.qty)+" USDT":""))):"");
  say("last",[b.error||b.note,b.advice?advice(b.advice):"",b.lastCheck?"上次检查 "+time(b.lastCheck):""].filter(Boolean).join(" · "));
  $("stop").hidden=!b.enabled;$("settle").hidden=live||!p;$("unlock").hidden=!b.locked||!!b.fault;
  $("reconcile").hidden=!live||!b.fault;
  $("legacy").hidden=s.version>=3;
  $("setup").hidden=!!(b.enabled||p||b.locked||b.fault);
  const legacy=!(s.version>=3);
  $("quick").hidden=live||legacy;
  $("lossLimit").disabled=legacy;
  if(legacy)$("lossLimit").value=2;
  $("duration").querySelector('[value="three"]').disabled=legacy;
  $("mode").querySelector('[value="radar"]').disabled=legacy;
  if(legacy&&$("mode").value==="radar"){$("mode").value="best";explain()}
  if(legacy&&!b.enabled&&!p)$("tuning").open=true;
  $("connectLive").hidden=!live||s.binance;
  say("quickStart",s.ai?"一键 AI 模拟跟单":"一键模拟跟单 · 本地规则");
  say("quickHint",(s.ai?"AI 从合格信号中选择，可跳过，消耗模型额度。":"无需密钥。按有效信号择优，接入 AI 后可由模型筛选。")+"当前标的 · 最多 3 单 · 每单名义 150 USDT · 预估风险上限 3 USDT · 连亏 2 单暂停。无信号时等待。自定义请用下方设置。");
  say("start",live?"确认授权实盘":"按设置启动模拟");
  $("start").className=live?"warn":"accent";
  say("log",b.events.map(e=>time(e.time)+" · "+e.text).join("\n")||"暂无执行记录");
  say("history",b.history.map(h=>time(h.time)+" "+h.symbol+" "+h.strategy+" "+(h.dir>0?"多":"空")+" "+num(h.pnl)+" USDT · "+h.reason).join("\n"));
}
async function refresh(){try{paint(await call("state"))}catch{say("health","本机离线");notice("无法连接本地服务，请检查进程和交易所保护单。")}}
async function prices(){
  const symbol=$("symbol").value;
  document.querySelector("header a").href="index.html?pair="+encodeURIComponent(symbol);
  try{
    const m=await call("market",{symbol});
    if(symbol!==$("symbol").value)return;
    market=m;say("price",num(m.price));say("local",m.local);say("updated",time(m.at));
    const c=m.context;
    const key=m.rows.filter(q=>q.active).map(q=>symbol+q.id+q.end).sort().join("/")||
      (!c.hot&&c.h1&&c.h1===c.h4&&Math.abs(m.price-c.ema)<.5*c.atr?symbol+"/trend/"+c.h1+"/"+Math.floor(m.at/3600000):"");
    if(state?.usage.calls>=state?.limit && $("autoReview").checked)say("advice","今日额度用完，保留本地分析。UTC 次日自动恢复复核。");
    else if($("autoReview").checked && !document.hidden && key && seenSignal!==key && !$("review").disabled){
      seenSignal=key;
      $("review").click();
    }
    const old=$("strategy").value;
    if($("strategy").dataset.symbol!==symbol){
      $("strategy").replaceChildren(...m.rows.map(q=>new Option(q.name+" · "+q.tf,q.id)));
      $("strategy").dataset.symbol=symbol;
      if(m.rows.some(q=>q.id===old))$("strategy").value=old;
    }
    $("rows").replaceChildren(...m.rows.map(q=>{
      const tr=document.createElement("tr");
      for(const v of [q.name+(q.qualified?" ✓":""),q.active?q.dir>0?"多":"空":"—",q.w+"/"+q.n,num(q.net),num(q.dd)]){
        const cell=tr.insertCell();cell.textContent=v;
      }
      const btn=document.createElement("button");btn.textContent="回放";
      btn.onclick=async()=>{try{
        const {replay:r}=await call("replay",{symbol,strategy:q.id});
        if($("symbol").value!==symbol)return;
        say("replay",r.name+" · "+r.count+" 笔，最多展示最近 20 笔\n"+r.stats.map(t=>time(t.start)+" "+(t.dir>0?"多":"空")+" "+num(t.entry)+" → "+num(t.exit)+" · "+num(t.result)+"R").join("\n"));
      }catch(e){notice(e.message)}};
      tr.insertCell().append(btn);return tr;
    }));
  }catch(e){if(symbol!==$("symbol").value)return;market=null;say("price","—");say("local",e.message);say("rows","");say("updated","信号暂停")}
}
function config(){
  const mode=$("mode").value;
  return {symbol:$("symbol").value,mode,strategy:$("strategy").value,amount:+$("amount").value,risk:+$("risk").value,
    duration:$("duration").value,lossLimit:+$("lossLimit").value,filter:!$("filter").disabled&&$("filter").checked,manage:!$("manage").disabled&&$("manage").checked};
}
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
    const result=await call("observe",{symbol,entryOnly:true});
    if(!result.advice)throw Error(result.fallback||"未收到有效结果");
    say("keyResult","连接成功，已收到 "+state.model+" 的复核结果。");
    if(symbol===$("symbol").value)say("advice",advice(result.advice));
  }catch(e){
    say("keyResult","未能验证连接 · "+(e.message.includes("401")?"密钥无效，请检查是否完整。":e.message.includes("402")?"请检查模型账户余额。":e.message));
  }
});
action("saveAI",async()=>{
  if(!$("aiKey").value.trim())return notice("请先粘贴密钥。");
  try{await call("keys",{kind:"ai",provider:$("provider").value,model:$("model").value,ai:$("aiKey").value.trim(),limit:+$("budget").value})}
  finally{$("aiKey").value=""}
  say("keyResult","密钥已暂存。点「测试连接」做一次行情复核，可能产生少量费用，不会下单。");
});
action("saveBinance",async()=>{
  try{await call("keys",{kind:"binance",key:$("bkey").value.trim(),secret:$("bsecret").value.trim()})}
  finally{$("bkey").value=$("bsecret").value=""}
  $("keys").hidden=true;$("tuning").open=true;$("tuning").scrollIntoView();
  notice("币安密钥已暂存。核对实盘参数并确认授权后才会启动跟单。");
});
action("clear",async()=>{await call("clear");say("keyResult","密钥已清除。")});
action("review",async()=>{
  if(!state.ai){$("keys").hidden=false;notice("请先接入 AI。本地规则提示仍可使用。");return}
  const symbol=$("symbol").value;say("advice","复核中 · 本地提示继续有效");
  let res;
  try{res=await call("observe",{symbol})}catch(e){say("advice","复核失败，请参考本地提示");throw e}
  if(symbol===$("symbol").value)say("advice",res.advice?res.scope+" · 当时快照 · "+advice(res.advice):res.fallback);
});
function connectExchange(){
  $("keys").hidden=false;$("exchangeKeys").open=true;$("bkey").focus();
}
$("connectLive").onclick=connectExchange;
action("quickStart",async()=>{
  if(which!=="paper")return;
  await call("start",{which:"paper",config:{symbol:$("symbol").value,mode:state.ai?"pick":"radar",
    strategy:"mid_rsi",duration:"three",amount:150,risk:3,lossLimit:2,filter:false,manage:false}});
});
action("start",async()=>{
  if(which==="live"&&!state.binance)return connectExchange();
  const c=config(),account=which;
  if(c.mode==="smart"&&!window.confirm("纯 AI 模拟可能频繁亏损，会消耗模型额度。确认启动？"))return;
  const confirm=account==="live"?prompt("授权真实资金 "+c.amount+" USDT 名义上限 · "+labels[c.mode]+" · "+$("duration").selectedOptions[0].text+" · 连亏 "+c.lossLimit+" 笔暂停 · 单笔风险预算 "+c.risk+" USDT。保护失败时尝试只减仓退出。输入 开启实盘 "+c.symbol):"";
  if(confirm!==null) await call("start",{which:account,config:c,confirm});
});
for(const [id,dir] of [["sampleLong",1],["sampleShort",-1]])action(id,()=>call("sample",{which:"paper",config:config(),dir}));
action("stop",()=>call("stop",{which}));
action("settle",()=>call("settle",{which:"paper"}));
action("unlock",()=>call("unlock",{which,confirm:prompt("复核亏损后输入 解除熔断")}));
action("reconcile",()=>call("reconcile",{which:"live",confirm:prompt("请核对仓位、成交与保护单。异常单请先在币安处理，再输入 已核对币安")}));
$("autoReview").onchange=()=>{seenSignal="";if($("autoReview").checked)prices()};
$("mode").onchange=explain;
$("provider").onchange=()=>{nameProvider();$("aiKey").value="";$("model").value=$("provider").value==="deepseek"?"deepseek-flash":"gpt-4o-mini"};
$("symbol").onchange=()=>{market=null;say("advice","标的已切换，请重新复核");say("replay","");say("rows","");say("price","—");prices()};
for(const b of document.querySelectorAll("[data-tab]"))b.onclick=()=>{
  if(!state)return;
  which=b.dataset.tab;$("tuning").open=which==="live";$("keys").hidden=true;notice();$("duration").value="once";$("manage").checked=$("filter").checked=false;
  document.querySelector(".tabs .active").classList.remove("active");b.classList.add("active");
  modes();$("mode").value=state.ai?"pick":"radar";explain();paint(state);
};
const pair=new URLSearchParams(location.search).get("pair");
if([...$("symbol").options].some(o=>o.value===pair))$("symbol").value=pair;
$("setup").hidden=true;
refresh().then(()=>{if(state){$("provider").value=state.provider;nameProvider();$("model").value=state.model;$("budget").value=state.limit}});
prices();
setInterval(()=>{if(!document.hidden)refresh()},4000);
setInterval(async()=>{if(document.hidden||polling)return;polling=true;try{await prices()}finally{polling=false}},15000);

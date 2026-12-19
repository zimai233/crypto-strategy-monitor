"use strict";
if(location.origin!=="http://127.0.0.1:8787"){
  document.body.textContent="此页面仅允许在本机服务中使用，请打开 http://127.0.0.1:8787/";
  throw Error("Local service required");
}
const $=id=>document.getElementById(id);
let which="paper",state,market,polling=false,seenSignal="";
const labels={best:"7 天稳健择优",fixed:"指定策略",pick:"AI 选择策略",smart:"AI 智能 · 高风险 · 仅模拟"};
const desc={best:"只跟踪 7 天综合排名第一的合格策略，未触发就等待。按 15 分钟更新排名。",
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
  $("autoReview").disabled=!s.ai;
  if(!s.ai)$("autoReview").checked=false;
  const changed=state?.ai!==s.ai;
  state=s;
  if(changed)modes();
  say("health","● 本机在线");
  say("cost",(s.ai?s.model:"本地规则")+" · 今日 "+s.usage.calls+"/"+s.limit+" 次 · 已报告 "+s.usage.tokens+" tokens · "+(s.binance?"币安密钥已暂存":"未存币安密钥"));
  say("ps",status(s.paper));say("ls",status(s.live));say("title",live?"币安实盘":"模拟账户");say("status",status(b));
  $("banner").className="callout"+(live||b.locked||b.fault?" warn":"");
  say("banner",b.fault?"请立即登录交易所核对仓位及保护单。"+b.fault:b.locked?"连续两笔净亏损，已暂停。跨日不会自动恢复。":
    live?"真实资金 · 仅 BTC / ETH，单向逐仓 1–3 倍。每单名义金额 ≤500 USDT，预估风险 ≤10 USDT。跳空和滑点可能使实际损失超过预估。":
    "虚拟资金 · 无需交易所密钥。每次成交计 0.05% 手续费及 0.02% 滑点，不含资金费与强平。演练单也计入本账户统计。");
  $("summary").replaceChildren(...[["已平仓",b.count||0],["胜率",b.count?num(100*b.wins/b.count)+"%":"—"],["净收益 USDT",num(b.total||0)],["连亏",b.losses.length+" / 2"]].map(([k,v])=>{
    const el=document.createElement("small"),val=document.createElement("b");el.textContent=k;val.textContent=v;el.append(val);return el;
  }));
  const c=b.config;
  say("activeCfg",b.enabled||p?c.symbol+" · "+(p?.strategy==="手动演练"?"手动演练":labels[c.mode])+" · "+(b.enabled?(b.until?"授权至 "+time(b.until):c.duration==="once"?"仅此单":"常开"):"停止新单")+
    (c.filter?" · AI 过滤":"")+(c.manage?" · 允许干预":""):"");
  const px=p&&market?.symbol===p.symbol&&Date.now()-market.at<30000?market.price:null;
  say("pos",p?p.symbol+" · "+p.strategy+" · "+(p.dir===1?"多":"空")+" · "+(p.pending||("均价 "+num(p.entry)+" · 数量 "+p.qty+" · 止损 "+num(p.stop)+" · 止盈 "+num(p.tp)+(px?" · 浮盈亏 "+num((px-p.entry)*p.dir*p.qty)+" USDT":""))):"");
  say("last",[b.error||b.note,b.advice?advice(b.advice):"",b.lastCheck?"上次检查 "+time(b.lastCheck):""].filter(Boolean).join(" · "));
  $("stop").hidden=!b.enabled;$("settle").hidden=live||!p;$("unlock").hidden=!b.locked||!!b.fault;
  $("reconcile").hidden=!live||!b.fault;
  $("setup").hidden=!!(b.enabled||p||b.locked||b.fault);
  say("start",live?"确认授权实盘":"启动模拟");
  $("start").className=live?"warn":"accent";
  say("log",b.events.map(e=>time(e.time)+" · "+e.text).join("\n")||"暂无执行记录");
  say("history",b.history.map(h=>time(h.time)+" "+h.symbol+" "+h.strategy+" "+(h.dir>0?"多":"空")+" "+num(h.pnl)+" USDT · "+h.reason).join("\n"));
}
async function refresh(){try{paint(await call("state"))}catch{say("health","本机离线");notice("无法连接本地服务，请检查进程和交易所保护单。")}}
async function prices(){
  const symbol=$("symbol").value;
  try{
    const m=await call("market",{symbol});
    if(symbol!==$("symbol").value)return;
    market=m;say("price",num(m.price));say("local",m.local);say("updated",time(m.at));
    const key=m.rows.filter(q=>q.active).map(q=>symbol+q.id+q.end).sort().join("/");
    if($("autoReview").checked && !document.hidden && key && seenSignal!==key && !$("review").disabled){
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
    duration:$("duration").value,filter:!$("filter").disabled&&$("filter").checked,manage:!$("manage").disabled&&$("manage").checked};
}
action("configure",()=>{$("keys").hidden=!$("keys").hidden});
action("saveAI",async()=>{
  try{await call("keys",{kind:"ai",provider:$("provider").value,model:$("model").value,ai:$("aiKey").value.trim(),limit:+$("budget").value})}
  finally{$("aiKey").value=""}
});
action("saveBinance",async()=>{
  try{await call("keys",{kind:"binance",key:$("bkey").value.trim(),secret:$("bsecret").value.trim()})}
  finally{$("bkey").value=$("bsecret").value=""}
});
action("clear",()=>call("clear"));
action("review",async()=>{
  if(!state.ai){$("keys").hidden=false;notice("请先接入 AI。本地规则提示仍可使用。");return}
  const symbol=$("symbol").value;say("advice","复核中 · 本地提示继续有效");
  let res;
  try{res=await call("observe",{symbol})}catch(e){say("advice","复核失败，请参考本地提示");throw e}
  if(symbol===$("symbol").value)say("advice",res.advice?res.scope+" · 当时快照 · "+advice(res.advice):res.fallback);
});
action("start",async()=>{
  const c=config(),account=which;
  if(c.mode==="smart"&&!window.confirm("纯 AI 模拟可能频繁亏损，会消耗模型额度。确认启动？"))return;
  const confirm=account==="live"?prompt("授权真实资金 "+c.amount+" USDT 名义上限 · "+labels[c.mode]+" · "+c.duration+"。保护失败时尝试只减仓退出。输入 开启实盘 "+c.symbol):"";
  if(confirm!==null) await call("start",{which:account,config:c,confirm});
});
for(const [id,dir] of [["sampleLong",1],["sampleShort",-1]])action(id,()=>call("sample",{which:"paper",config:config(),dir}));
action("stop",()=>call("stop",{which}));
action("settle",()=>call("settle",{which:"paper"}));
action("unlock",()=>call("unlock",{which,confirm:prompt("复核亏损后输入 解除熔断")}));
action("reconcile",()=>call("reconcile",{which:"live",confirm:prompt("请核对仓位、成交与保护单。异常单请先在币安处理，再输入 已核对币安")}));
$("autoReview").onchange=()=>{seenSignal="";if($("autoReview").checked)prices()};
$("mode").onchange=explain;
$("provider").onchange=()=>{$("model").value=$("provider").value==="deepseek"?"deepseek-flash":"gpt-4o-mini"};
$("symbol").onchange=()=>{market=null;say("advice","标的已切换，请重新复核");say("replay","");say("rows","");say("price","—");prices()};
for(const b of document.querySelectorAll("[data-tab]"))b.onclick=()=>{
  if(!state)return;
  which=b.dataset.tab;notice();$("duration").value="once";$("manage").checked=$("filter").checked=false;
  document.querySelector(".tabs .active").classList.remove("active");b.classList.add("active");
  modes();paint(state);
};
const pair=new URLSearchParams(location.search).get("pair");
if([...$("symbol").options].some(o=>o.value===pair))$("symbol").value=pair;
$("setup").hidden=true;
refresh().then(()=>{if(state){$("provider").value=state.provider;$("model").value=state.model;$("budget").value=state.limit}});
prices();
setInterval(()=>{if(!document.hidden)refresh()},4000);
setInterval(async()=>{if(document.hidden||polling)return;polling=true;try{await prices()}finally{polling=false}},15000);

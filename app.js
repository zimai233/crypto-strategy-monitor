const useOKX=new URLSearchParams(location.search).get("source")==="okx";
const tradFi={
  XAUUSDT:["黄金","Gold"], XAGUSDT:["白银","Silver"],
  NVDAUSDT:["英伟达","NVIDIA"], TSLAUSDT:["特斯拉","Tesla"]
};
const $ = (s) => document.querySelector(s),
  coins = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", ...(useOKX?[]:Object.keys(tradFi))],
  market = {},
  system = matchMedia("(prefers-color-scheme: dark)");
const venueName=useOKX?"OKX":"Binance";
const venueKey=k=>useOKX && /^(vp_pinned_orders|vp_trade_reviews|pulse_selected|pulse_modes_|perps_)/.test(k)?"okx_"+k:k;
const read = (key, fallback) => {
  try {
    return JSON.parse(localStorage[venueKey(key)]) ?? fallback;
  } catch {
    return fallback;
  }
};
const pref = (k) => {
  try {
    return localStorage["vp_" + k] || "auto";
  } catch {
    return "auto";
  }
};
function save(k, v) {
  try {
    localStorage[venueKey(k)] = typeof v === "string" ? v : JSON.stringify(v);
  } catch {
    toast(t("无法保存到此浏览器", "Storage unavailable"));
  }
}
let orders = read("vp_pinned_orders", []),
  reviews = read("vp_trade_reviews", []),
  alerts = read("perps_alerts", []),
  savedSelected = read("pulse_selected", null),
  selected = Object.fromEntries(coins.map(s=>[
    s, savedSelected?.[s] || orders.find(o=>o.sym===s)?.steps?.at(-1)?.strategy || pairDefaults[s]
  ]));
const urlParams = new URLSearchParams(location.search);
if (urlParams.has("view")) {
  const url = new URL(location.href);
  url.searchParams.delete("view");
  history.replaceState(null, "", url);
}
let sym = coins.includes(urlParams.get("pair"))
    ? urlParams.get("pair")
    : orders[0]?.sym || coins[0],
  page = "home",
  tf = "4h",
  chartKey = "",
  zh,
  unread = false,
  toastTimer,
  sound = read("pulse_sound", false),
  audio;
const t = (cn, en) => (zh ? cn : en),
  name = (q) => (zh ? q.zh : q.en),
  num = (n, k = 2) =>
    Number.isFinite(n)
      ? n.toLocaleString("en-US", {
          minimumFractionDigits: k,
          maximumFractionDigits: k,
        })
      : "—",
  pct = (n) => (n > 0 ? "+" : "") + num(n) + "%",
  tone = (n) => (n >= 0 ? "up" : "down"),
  side = (d) =>
    d > 0
      ? t("看多", "Long")
      : d < 0
        ? t("看空", "Short")
        : t("中性", "Neutral"),
  short = (s) => s.replace(/USDT$/,""),
  time = (n) =>
    new Date(n).toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
    }),
  fresh = (m) => m && Date.now() - m.at < 35000;
const paths = {
  home: "M3 4h7v7H3z M14 4h7v7h-7z M3 15h7v6H3z M14 15h7v6h-7z",
  lab: "M12 3 2 8l10 5 10-5z M2 12l10 5 10-5 M2 16l10 5 10-5",
  history: "M3 11a9 9 0 1 1 2 7 M3 5v6h6 M12 7v5l3 2",
  bell: "M5 10a7 7 0 1 1 14 0q0 5 2 7H3q2-2 2-7 M10 20q2 3 4 0",
  settings:
    "M3 7h4m4 0h10M3 17h10m4 0h4 M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0 M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0",
  plus: "M12 5v14M5 12h14",
  right: "m9 6 6 6-6 6",
  close: "M6 6l12 12M18 6 6 18",
  pulse: "M2 12h5l3-8 4 16 3-8h5",
  clock: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 6v6l4 2",
};
const icon = (k) =>
  `<svg class="icon" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[k]}"/></svg>`;
const token = (s) => tradFi[s] ? "" : s===coins[2] || s===coins[3] ? '<span class="token" style="background:'+(s===coins[2]?'#7653cf':'#986900')+'">'+s[0]+'</span>' :
  s === coins[0]
    ? '<span class="token">₿</span>'
    : '<span class="token eth"><svg width="70%" viewBox="0 0 20 26"><path fill="#fff" d="M10 0 2 13l8 5 8-5z M2 15l8 11 8-11-8 5z"/><path fill="#c7d5ff" d="M10 0v18l8-5z M10 20v6l8-11z"/></svg></span>';
window.addEventListener("storage", (ev) => {
  if (ev.key?.startsWith(venueKey("pulse_modes_")) || ev.key === "vp_trade_prefs") {
    resetStats();
    for (const [s, m] of Object.entries(market)) {
      const modes = simulationOptions(s).modes;
      for (const q of m.rows || [])
        q.mode = modes[q.id] ?? q.original?.mode ?? "fixed";
    }
    render();
  }
  if (
    ["vp_pinned_orders", "vp_trade_reviews", "pulse_selected"].map(venueKey).includes(ev.key)
  ) {
    orders = read("vp_pinned_orders", []);
    reviews = read("vp_trade_reviews", []);
    selected = read("pulse_selected", selected);
    if ($("dialog").open) $("dialog").close();
    render();
  }
});
function locale() {
  zh =
    pref("lang") === "auto"
      ? navigator.language.startsWith("zh")
      : pref("lang") === "zh";
  document.documentElement.lang = zh ? "zh-CN" : "en";
  document.documentElement.dataset.theme =
    pref("theme") === "auto"
      ? system.matches
        ? "dark"
        : "light"
      : pref("theme");
  document.title = t("合约小雷达 · 策略雷达", "Contract Radar · Strategy Desk");
  render();
}
function html(sel, str) {
  const el = $(sel);
  if (el && el._prev !== str) {
    const active = el.contains(document.activeElement)
      ? document.activeElement.dataset
      : null;
    el.innerHTML = str;
    el._prev = str;
    if (active?.do)
      Array.from(el.querySelectorAll("button"))
        .find((b) => b.dataset.do === active.do && b.dataset.id === active.id)
        ?.focus({ preventScroll: true });
  }
}
function render() {
  initPositions();
  renderModules();
  positionBoard();
  const m = market[sym],
    ok = fresh(m);
  const panel=$("dialog[open] #liveRule");
  if (panel) {
    const q=m?.rows?.find(row=>row.id===panel.dataset.key);
    html("#liveRule",q && q.end===Number(panel.dataset.end) && sym===panel.dataset.pair
      ? liveRuleStatus(q,m) : t("行情已换周期，请重新查看","Candle changed. Reopen details."));
  }
  html(
    "nav",
    ["home", "lab", "history"]
      .map(
        (p, i) =>
          `<button data-do="${p}" class="${p === page ? "active" : ""}">${icon(p)}${[t("盯盘", "Monitor"), t("策略排行", "Rankings"), t("复盘", "Journal")][i]}</button>`,
      )
      .join(""),
  );
  html(
    ".tools",
    `<span class="status ${referenceChart(m)||useOKX?"alternate":ok && m.ready ? "online" : ""}">${chartSource(m)}</span><button data-do="alerts" aria-label="${t("提醒", "Alerts")}" class="${unread ? "dot" : ""}">${icon("bell")}</button><button data-do="settings" aria-label="${t("设置", "Settings")}">${icon("settings")}</button>`,
  );
  html("#venue",'<div class="seg">'+["binance","okx"].map(id=>
    '<a href="?source='+id+'&amp;pair='+sym+'" '+((id==="okx")===useOKX?'aria-current="true"':'')+'>'+
    (id==="okx"?"OKX":t("自动 · 币安优先","Auto · Binance"))+'</a>').join("")+'</div><small>'+
    (useOKX?t("OKX 永续 · 独立持仓与提醒，不代表币安成交价","OKX swaps · Separate positions and alerts"):
    t("币安永续 · 备用图不参与信号和持仓","Binance perpetuals · Positions separate by venue"))+'</small>');
  const strip=$("#switcher");
  html("#switcher",coins.map(s=>{
    const z=market[s], active=s===sym, label=tradFi[s]?t(...tradFi[s]):short(s);
    const value=fresh(z)?num(z.price):"—";
    return '<button class="coin '+(active?"active":"")+'" data-do="'+s+'" aria-pressed="'+active+'" title="'+label+' · '+value+'">'+
      '<span>'+(tradFi[s] && zh?label:short(s))+(orders.some(o=>o.sym===s)?" •":"")+'</span>'+
      '<small>'+value+'</small>'+signalBadge(z)+'</button>';
  }).join(""));
  if(strip.dataset.pair!==sym){
    strip.dataset.pair=sym;
    const active=strip.querySelector(".active");
    if(active) strip.scrollLeft=active.offsetLeft-(strip.clientWidth-active.offsetWidth)/2;
  }
  html("#quickAdd",icon("plus")+t("录入持仓","Position"));
  html(
    "footer",
    `<span>${venueName} · ${t("USDT 永续最新成交价，非标记价 · 仅本地提醒，不执行交易", "USDT perpetual last trade, not mark · Local alerts only, no execution")}</span>`,
  );
  const container = $("#content");
  if (container.dataset.page !== page) {
    $("#modules").append($("#panels"));
    container.dataset.page = page;
    container.innerHTML =
      page === "home"
        ? '<div class="grid"><section class="card" id="market"></section><section class="card" id="focus"></section><section class="card" id="extra" hidden></section></div><section class="card list" id="list"></section>'
        : '<section class="card list" id="list"></section>';
  }
  if (page === "history") {
    const rows = reviews.filter((o) => o.sym === sym);
    html(
      "#list",
      `<div class="row"><h2>${short(sym)} · ${t("复盘记录", "Journal")} (${rows.length})</h2>${button("manualReview", 0, t("补录交易", "Add trade"), "text")}</div><p class="muted">${t("累计盈亏 / 累计投入保证金，未扣费", "Total P&L / cumulative margin before costs")}</p>` +
        rows
          .map(
            (o) =>
              `<button class="line" data-do="review" data-id="${reviews.indexOf(o)}"><strong>${side(o.dir === "LONG" ? 1 : -1)} · ${+o.lev}×<small>${esc(o.time)}</small></strong><span class="hide">${t("开仓", "Entry")}<br>${num(o.entry)}</span><span>${o.reason === "target" ? t("止盈", "TP") : o.reason === "stop" ? t("止损", "SL") : t("平仓", "Exit")}<br>${num(o.exitPrice)}</span><span class="${tone(o.roiPct)}">${pct(o.roiPct)}<small>${o.steps ? money(o, o.realized) : ""}</small></span>${icon("right")}</button>`,
          )
          .join("") +
        (rows.length
          ? ""
          : empty(
              t(
                "结束盯盘后，记录会保存在这里",
                "Closed positions will appear here",
              ),
            )),
    );
    return;
  }
  if (page === "home") {
    const active = currentOrder();
    const entry = ok && m.ready ? decision(m, active) : empty(message(m), true);
    $("#extra").hidden = !active;
    $(".grid").classList.toggle("holding", !!active);
    $(".grid").classList.toggle(
      "urgentPosition",
      !!active && !!mainHit(active),
    );
    if (!section) {
      if ($("#panels").parentElement !== $("#content"))
        $("#content").insertBefore($("#panels"), $("#list"));
    } else if ($("#panels").parentElement !== $("#modules"))
      $("#modules").append($("#panels"));
    html("#extra", active ? entry : "");
    html("#focus", active ? orderPager(active) + holding(active, m) : entry);
    drawMarket(m);
  }
  if (!m?.ready || !ok) {
    $("#list").hidden = page === "home";
    html("#list", empty(message(m), true));
    return;
  }
  $("#list").hidden = false;
  html("#list", ranking(m));
  tick();
}
const esc = (v) =>
  String(v)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const gap = (q, m) => Math.abs(m.price - q.level) / m.price;
const valid = (q, m) =>
  !!q?.signal && m.ready && fresh(m) && current(m) && inWindow(q,m.price) && !q.expired;
const signalText = (q, m) =>
  valid(q, m)
    ? entrySide(q)
    : entryNote(q,m)?.title ?? (q.signal
      ? t("已失效", "Expired")
      : t("等待确认", "Waiting"));
const message = (m) =>
  m?.loading
    ? t("正在同步行情…", "Syncing market…")
    : m?.missing ? historyIssue(m)
    : venueName+t(" 永续行情不可用或延迟，信号已暂停", "Data delayed · Signals paused");
function historyIssue(m){
  const reason={
    "451":t("服务地区受限 (HTTP 451)","Region restricted (HTTP 451)"),
    "403":t("访问被拒绝 (HTTP 403)","Access denied (HTTP 403)"),
    "429":t("请求受限 (HTTP 429)","Rate limited (HTTP 429)"),
    "418":t("请求受限 (HTTP 418)","Rate limited (HTTP 418)"),
    clock:t("周期与设备时间不符","Check device clock"),
    gap:t("数据不连续","Incomplete candles"),
    TimeoutError:t("请求超时","Timed out"),
    network:t("浏览器无法读取响应，可能是网络或地区限制","No readable response. Network or regional restrictions possible")
  }[m.reason];
  return m.missing+t(" 历史 K 线 · "," history · ")+reason+
    (m.retryAt===Infinity?t(" · 已停止重试"," · Retries stopped"):t(" · 下次重试 "," · Retry at ")+time(m.retryAt))+
    t(" · 信号暂停"," · Signals paused");
}
function retryHistory(m,codes){
  m.reason=["451","403","418","429","clock","gap","TimeoutError"].find(c=>codes.includes(c))||"network";
  m.failures=(m.failures||0)+1;
  m.retryAt=["451","403"].includes(m.reason)?Infinity:
    Date.now()+(["429","418"].includes(m.reason)?120000:Math.min(300000,15000*2**Math.min(m.failures-1,5)));
}
const empty = (msg, retry) =>
  `<div class="empty">${msg}${retry && !useOKX && market[sym]?.missing && !market[sym]?.loading ? '<a class="text" target="_blank" rel="noopener noreferrer" href="'+api+'klines?symbol='+sym+'&amp;interval=1h&amp;limit=1">'+t("检查币安接口响应","Inspect Binance response")+' ↗</a>':""}${retry && !market[sym]?.loading ? `<button class="outline" data-do="reload">${t("重新连接", "Reconnect")}</button>` : ""}</div>`;
const metric = (a, b) => `<div><small>${a}</small><b>${b}</b></div>`;
const detail = (a, b) =>
  `<div class="row"><small>${a}</small><b>${b}</b></div>`;
function aiReviewButton(position=false){
  if(useOKX || tradFi[sym] || location.origin!=="http://127.0.0.1:8787")return "";
  return button(position?"reviewPosition":"reviewEntry",0,
    position?t("AI 复核持仓","AI position review"):t("AI 复核入场","AI entry review"),"text");
}
async function reviewAI(held){
  const m=market[sym];
  if(!aiReviewButton()||!fresh(m)||!m.ready||!current(m))return toast(message(m));
  const order=held?currentOrder():null;
  if(held&&!order)return;
  const manual=order?{dir:direction(order),entry:order.entry,stop:order.sl,tp:order.tp2,
    risk:Math.abs(order.entry-(order.origSl||order.sl)),half:!!(order.halfClosed||order.trimmed)}:null;
  const local=order?managementText(position(order,m).state,position(order,m).plan):signalText(setup(m),m);
  modal(short(sym)+" · AI",'<p>'+esc(local)+'</p><div id="aiReply"></div><p><small>'+
    t("只复核本次快照，不执行委托。将向已配置的模型发送行情和必要价位，不含仓位金额。","Snapshot review only. Sends market and price levels, not account size.")+
    '</small></p>'+button("module","studio",t("打开 AI 策略台","Open studio")));
  const target=$("#aiReply");
  target.textContent=t("复核中…","Reviewing…");
  try{
    const response=await fetch("/pilot",{method:"POST",headers:{"Content-Type":"application/json","X-Radar":"1"},
      body:JSON.stringify({cmd:"observe",symbol:sym,manual,entryOnly:!held}),signal:AbortSignal.timeout(16000)});
    const result=await response.json(),a=result.advice;
    target.textContent=a?[time(a.at),a.id,a.reason,a.watch].filter(Boolean).join(" · "):result.error||result.fallback||result.local;
  }catch{target.textContent=t("AI 暂不可用，保留本地引导。","AI unavailable. Use local guidance.")}
}
function decision(m, active) {
  const q = m.rows.find((q) => q.id === selected[sym]) || m.rows[0],
    hit = valid(q, m), note = entryNote(q,m);
  return `<div class="eyebrow">${icon("pulse")}${t("入场监测", "Entry monitor")}${active ? " · " + short(sym) + "<small>" + (!q.dir ? t("方向未定", "Neutral") : q.dir === direction(active) ? t("与当前持仓同向", "With position") : t("与当前持仓反向", "Against position")) + "</small>" : ""}</div><div class="lead"><div class="hero">${hit ? `<span class="${tone(q.dir)}">${entrySide(q)}</span>` : note?.title ?? (q.signal ? t("信号已失效", "Signal expired") : !q.safe ? t("波动过滤", "Risk filter") : q.dir === 0 ? t("等待趋势", "Wait for trend") : q.id === "mid_rsi" ? t("等待回踩确认", "Awaiting retest") : t("等待确认", "Awaiting signal"))}</div><p>${q.id === "mid_rsi" && q.dir ? t("1h 回踩 EMA20 后收" + (q.dir > 0 ? "阳并站上" : "阴并跌回均线下方") + "，RSI " + (q.dir > 0 ? "35–58" : "42–65"), "1h EMA20 retest, " + (q.dir > 0 ? "bullish close above, RSI 35–58" : "bearish close below, RSI 42–65")) : q.rule[zh ? 0 : 1]}</p></div>
 <strong class="entryInstruction">${hit ? t("先核对"+(q.dir>0?"做多":"做空")+"计划，价格离开 "+num(q.entry-driftLimit(q))+" – "+num(q.entry+driftLimit(q))+" 就跳过。","Review the "+(q.dir>0?"long":"short")+" plan. Skip outside "+num(q.entry-driftLimit(q))+" – "+num(q.entry+driftLimit(q))+".") : t("先不按该策略开仓，等 "+time(q.end+intervals[q.tf])+" 收盘后再核对。","Wait for the "+time(q.end+intervals[q.tf])+" close before reconsidering this setup.")}</strong>
 <div class="row strip"><div><small>${hit ? t("信号收盘价", "Signal close") : t("观察价", "Watch level")}</small><b>${num(hit ? q.entry : q.preview?.level ?? q.level)}</b></div><div style="text-align:right"><small>${t("收盘方向", "Close bias")} · ${frameLabel(q)}</small><b class="${tone(q.dir)}">${side(q.dir)}</b></div></div>
 <div class="details">${detail(t("当前策略", "Strategy"), `<button class="text" data-do="rule" data-id="${q.id}">${name(q)}${icon("right")}</button>`)}
 ${detail(t("退出方式", "Exit method"), exitLabel(q))}
 ${hit ? detail(q.mode === "supertrend" ? t("止损 / 参考", "Stop / reference") : t("止损 / 试算目标", "Stop / preview TP"), num(q.sl) + " / " + num(referenceLevels(m.data[q.tf].bars.slice(0,-1),m.price,m.price,q.dir,q)?.tp ?? q.tp)) : entryDistance(q,m)}
 ${hit ? detail(t("入场区间","Entry zone"),num(q.entry-driftLimit(q))+" – "+num(q.entry+driftLimit(q)))+detail(t("最晚有效至","Expires by"),time(entryDeadline(q))) : detail(q.tf+t(" 入场确认", " entry check"), time(q.end + intervals[q.tf]) + ' · <span id="timer"></span>')}</div>
 ${aiReviewButton()}<div class="bottom two">${button("lab", 0, t("切换策略", "Rankings"))}${button("plan", q.id, hit ? t("开仓计划", "Entry plan") : t("仅模拟试算","Simulation only"), hit ? "primary" : "outline")}</div>`;
}
// Reference candles never enter market[], strategy scans or position watches.
function referenceChart(m){
  if(useOKX || !m || (m.ready && fresh(m) && current(m))) return null;
  const ref=m.reference;
  return ref && fresh(ref) && current(ref)?ref:null;
}
function chartSource(m){
  const ref=referenceChart(m);
  if(ref) return ref.spot?t("币安现货参考","Binance spot"):t("OKX 备用图","OKX chart");
  if(fresh(m) && m.ready && current(m)) return useOKX?t("OKX 永续","OKX swaps"):t("币安永续","Binance live");
  if(fresh(m)) return useOKX?t("OKX 仅报价","OKX quotes"):t("币安仅报价","BN quotes");
  return m?.loading?t("连接中","Connecting"):t("已断开","Offline");
}
async function refreshReference(s,m){
  if(useOKX || tradFi[s] || m.refLoading || (m.ready && fresh(m) && current(m)) || Date.now()-(m.lastRef||0)<20000) return;
  m.refLoading=true;
  m.lastRef=Date.now();
  try {
    for(const spot of [false,true]){
      try {
        const data={};
        await Promise.all(Object.entries(intervals).map(async ([k,ms])=>{
          const raw=spot?await get("https://data-api.binance.vision/api/v3/klines?symbol="+s+"&interval="+k+"&limit=120"):
            await swapCandles(s,k,120);
          const bars=parseK(raw);
          if(!completeBars(bars,ms,120)) throw Error("gap");
          data[k]={bars};
        }));
        if(!current({data})) continue;
        const bars=data["15m"].bars, price=bars.at(-1).c;
        if(!(m.ready && fresh(m) && current(m))) m.reference={
          spot,data,price,at:m.lastRef,change:(price/bars.at(-97).c-1)*100
        };
        break;
      } catch { /* Try the next independent chart source. */ }
    }
  } finally {
    m.refLoading=false;
    if(s===sym && page==="home") render();
  }
}
function drawMarket(m) {
  const ref=referenceChart(m);
  if(ref) m=ref;
  if (!ref && (!m?.data || (!m.ready && fresh(m)))) {
    html("#market", pendingQuote(sym,m));
    return;
  }
  const key = sym+"/"+selected[sym];
  if (chartKey!==key && m.rows?.length) {
    tf = setup(m)?.tf ?? "4h";
    chartKey = key;
  }
  const bars = m.data["15m"].bars.slice(-96);
  html(
    "#market",
    `${ref?'<small class="sourceWarning">'+chartSource(market[sym])+t(" · 仅供看图，每 20 秒刷新，不用于币安信号或持仓"," · Chart only, 20s refresh. Excluded from Binance signals and positions.")+"</small>":""}<div class="row"><div class="pair">${token(sym)}${short(sym)}<small>${tradFi[sym]?t(...tradFi[sym])+t(" · 永续"," · Perp"):"/ USDT"}</small></div><div class="seg">${Object.keys(
      intervals,
    )
      .map(
        (k) =>
          `<button data-do="${k}" class="${tf === k ? "active" : ""}">${k}</button>`,
      )
      .join(
        "",
      )}</div></div><div class="inline priceRow"><span class="price"></span><span id="delta"></span><small>24h</small></div><div id="plot"></div><div class="metrics">${metric(t("近 24h 高", "24h high"), num(m.day?.[0] ?? Math.max(...bars.map((k) => k.h))))}${metric(t("近 24h 低", "24h low"), num(m.day?.[1] ?? Math.min(...bars.map((k) => k.l))))}${metric(t("成交量", "Volume") + " · " + short(sym), num(m.day?.[2] ?? bars.reduce((s, k) => s + k.v, 0), 0))}</div>${m.ready && fresh(m) ? backdrop(m) : ""}`,
  );
  html(".price", num(m.price));
  html(
    "#delta",
    `<span class="badge ${tone(m.change)}">${m.change == null ? "—" : pct(m.change)}</span>`,
  );
  chart();
}
function chart() {
  const el = $("#plot"),
    ref = referenceChart(market[sym]), m = ref || market[sym];
  if (!el || !m?.data) return;
  if (
    el.querySelector("#tip:not([hidden])") &&
    fresh(m) &&
    el._tf === tf &&
    el._sym === sym
  )
    return;
  el._tf = tf;
  el._sym = sym;
  const W = el.clientWidth,
    H = el.clientHeight,
    w = W - 73,
    h = H - 66;
  const tracked = ref ? null : currentOrder();
  const stamp = [
    tf, sym, W,
    H,
    m.price,
    fresh(m),
    zh,
    tracked?.uid,
    tracked?.sl,
    tracked?.entry,
    tracked?.tp2,
  ].join("/");
  if (el._stamp === stamp && el._data === m.data) return;
  el._stamp = stamp;
  el._data = m.data;
  const bars = m.data[tf].bars.slice(W < 450 ? -64 : -105),
    values = bars.map((b) => b.c);
  values[values.length - 1] = m.price;
  const lo = Math.min(...values),
    hi = Math.max(...values),
    range = hi - lo || 1,
    maxV = Math.max(...bars.map((b) => b.v)) || 1;
  const x = (i) => (i * w) / (bars.length - 1),
    y = (v) => 10 + ((hi - v) * h) / range,
    pts = values
      .map((v, i) => x(i).toFixed(1) + "," + y(v).toFixed(1))
      .join(" "),
    col = "var(--ink)",
    py = y(m.price);
  const ticks = W < 420 ? 3 : 5;
  const marked = [];
  const guides = tracked
    ? [
        [tracked.entry, t("均价", "Avg"), "var(--blue)"],
        [tracked.tp2, t("止盈", "TP"), "var(--green)"],
        [tracked.sl, t("止损", "SL"), "var(--red)"],
      ]
        .map(([v, label, color]) => {
          const height = y(v);
          if (
            v < lo ||
            v > hi ||
            marked.some((px) => Math.abs(height - px) < 22)
          )
            return "";
          marked.push(height);
          return `<path d="M0 ${height}h${w}" stroke="${color}" stroke-dasharray="6 4"/><rect y="${height - 10}" width="102" height="20" rx="4" fill="var(--card)"/><text x="4" y="${height + 4}" fill="${color}">${label} ${num(v)}</text>`;
        })
        .join("")
    : "";
  el.innerHTML = `<svg width="${W}" height="${H}" fill="none" font-size="11"><defs><linearGradient id="fill" x2="0" y2="1"><stop stop-color="var(--dim)" stop-opacity=".22"/><stop offset="1" stop-color="var(--dim)" stop-opacity="0"/></linearGradient></defs>
 ${Array.from({ length: 5 }, (_, i) => `<path d="M0 ${10 + (i * h) / 4}h${w}" stroke="var(--grid)" stroke-dasharray="4 4"/><text x="${W - 2}" y="${14 + (i * h) / 4}" text-anchor="end" fill="var(--dim)">${Math.abs(10 + (i * h) / 4 - py) < 19 ? "" : num(hi - (range * i) / 4, 1)}</text>`).join("")}
 <polygon points="0,${H - 24} ${pts} ${w},${H - 24}" fill="url(#fill)"/><polyline points="${pts}" stroke="${col}" stroke-width="1.8" stroke-linejoin="round"/>
 ${bars.map((b, i) => `<path stroke="${b.c >= b.o ? "#18bb98" : "#ec6884"}" stroke-opacity=".27" stroke-width="${(w / bars.length) * 0.64}" d="M${x(i)} ${H - 25}v-${(b.v / maxV) * 33}"/>`).join("")}
 ${Array.from({ length: ticks }, (_, k) => {
   const i = Math.round(((bars.length - 1) * k) / (ticks - 1)),
     d = new Date(bars[i].t);
   return `<text x="${x(i)}" y="${H - 3}" text-anchor="${k ? "middle" : "start"}" fill="var(--dim)">${tf === "15m" ? time(d) : d.getMonth() + 1 + "/" + d.getDate() + (tf === "1h" ? " " + time(d) : "")}</text>`;
 }).join("")}
 <path d="M0 ${py}h${w}" stroke="${col}" stroke-dasharray="3 5" opacity=".55"/><circle cx="${w}" cy="${py}" r="8" fill="${col}" opacity=".16"/><circle cx="${w}" cy="${py}" r="4" fill="${col}"/>${guides}<path id="cross" stroke="var(--dim)" stroke-dasharray="3 3"/></svg><div id="tip" hidden></div>${fresh(m) && !m.preview ? "" : '<div class="stale">' + (m.preview ? t("缓存 · 等待更新", "Cached · Updating") : message(m)) + "</div>"}`;
  el.onpointermove = (e) => {
    const i = Math.min(
      values.length - 1,
      Math.max(
        0,
        Math.round(
          ((e.clientX - el.getBoundingClientRect().left) / w) *
            (values.length - 1),
        ),
      ),
    );
    $("#cross").setAttribute("d", "M" + x(i) + " 0V" + (H - 24));
    const tip = $("#tip");
    tip.hidden = false;
    tip.textContent =
      new Date(bars[i].t).toLocaleString(zh ? "zh-CN" : "en-GB", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }) +
      " · " +
      num(values[i]);
    tip.style.left =
      Math.max(0, Math.min(W - tip.offsetWidth, x(i) - 75)) + "px";
  };
  el.onpointerleave = () => {
    if ($("#tip")) {
      $("#tip").hidden = true;
      el._stamp = null;
      chart();
    }
  };
}
const labels = statusNames;
function modal(title, body) {
  $("#flash").textContent = "";
  $("#modal")._prev = null;
  html(
    "#modal",
    `<div class="row"><h2>${title}</h2><button data-do="close" aria-label="${t("关闭", "Close")}">${icon("close")}</button></div>` +
      body,
  );
  $("dialog").showModal();
  $("dialog").scrollTop = 0;
}
function toast(msg) {
  clearTimeout(toastTimer);
  $("#toast").textContent = msg;
  toastTimer = setTimeout(() => ($("#toast").textContent = ""), 5500);
}
function field(id, label, value) {
  return `<label>${label}<input required type="number" min="0.00000001" step="any" name="${id}" value="${value ?? ""}"></label>`;
}
const submit = (label) => `<button class="primary">${label}</button>`;
function edit(i = -1, q) {
  const m = market[sym],
    o = orders[i],
    entry = o?.entry ?? q?.entry ?? (fresh(m) ? m.price : ""),
    dir = o?.dir ?? (q?.dir < 0 ? "SHORT" : "LONG");
  modal(
    short(sym) +
      " · " +
      (o ? t("调整持仓", "Edit position") : t("录入持仓", "Track position")),
    `<form><div class="two"><label>${t("方向", "Direction")}<select name="dir"><option value="LONG">${side(1)}</option><option value="SHORT" ${dir === "SHORT" ? "selected" : ""}>${side(-1)}</option></select></label>${field("lev", t("杠杆倍数", "Leverage"), o?.lev || 1)}</div>
 ${field("entry", t("实际入场价", "Entry price"), entry)}
 ${q?.id?`<small id="planLive" data-id="${q.id}" data-end="${q.end}">${t("仅登记实际成交，原信号最晚至 ","Record fills only. Signal expiry ")}${time(q.deadline)}</small>`:""}
 <div class="two">${marginField(o)}${tierField(o)}</div><div class="two">${field("sl", t("止损", "Stop"), o?.sl ?? q?.sl.toFixed(2))}${field("tp", t("目标价", "Target"), o?.tp2 ?? q?.tp.toFixed(2))}</div>
 <label>${t("分批止盈参考价（选填，默认 1R 或目标中点）", "TP1 reference (optional, defaults to 1R or midpoint)")}<input type="number" name="first" step="any" min="0.00000001" value="${o?.first ?? ""}"></label>
 <button type="button" id="calc" class="outline">${t("用 "+(q?.tf||setup(m)?.tf||"1h")+" 结构和波动估算止损止盈", "Estimate levels from swings and ATR · "+(q?.tf||setup(m)?.tf||"1h")+" ATR")}</button>
 ${q?.id && q.id !== selected[sym] ? "<small>" + t("保存将同步切换该币种的监测策略，保留已有止损和目标。", "Saving also switches the pair strategy. Existing levels stay unchanged.") + "</small>" : ""}<div id="initial"></div><small>${t("仅在本页面运行且行情可用时提醒。请自行在交易所设置止损。", "Alerts require a running page and live data. Set stops on the exchange.")}</small><div id="err" class="down" role="alert"></div>${submit(t("保存并盯盘", "Save and monitor"))}</form>`,
  );
  const f = $("form").elements;
  if (o) {
    for (const k of ["dir", "entry", "sl", "tp"]) f[k].disabled = true;
    $("#calc").hidden = true;
    $("#initial").textContent = t(
      "可修改仓位标签、杠杆及分批参考价。补录金额请填开仓与历次加仓的保证金合计，不扣除减仓。",
      "For older orders enter cumulative opening and add-on margin before reductions.",
    );
  } else {
    $("form").oninput = entryPreview;
    entryPreview();
  }
  $("#calc").onclick = () => {
    if (!market[sym]?.ready || !fresh(market[sym]))
      return ($("#err").textContent = message(market[sym]));
    const e = +f.entry.value,
      d = f.dir.value === "LONG" ? 1 : -1,
      row=setup(m),
      anchor=q?.dir===d ? q : row?.dir===d && valid(row,m) ? row : null,
      bars=m.data[q?.tf||row?.tf||"1h"].bars.slice(0,-1),
      levels=current(m) && referenceLevels(bars,m.price,e,d,anchor);
    if (!levels) return $("#err").textContent=t("现价或成交价已越过参考边界，请核对实际止损和目标，不自动外推。","Outside reference levels. Check actual stop and target.");
    if (e > 0) {
      f.sl.value = levels.sl;
      f.tp.value = levels.tp;
      $("#err").textContent = "";
      entryPreview();
    }
  };
  $("form").onsubmit = (e) => {
    e.preventDefault();
    const entry = +f.entry.value,
      sl = +f.sl.value,
      tp2 = +f.tp.value,
      lev = +f.lev.value,
      dir = f.dir.value,
      d = dir === "LONG" ? 1 : -1;
    if (
      lev < 1 ||
      lev > 125 ||
      !Number.isInteger(lev) ||
      (tp2 - entry) * d <= 0 ||
      (tp2 - sl) * d <= 0 ||
      (!o && (entry - sl) * d <= 0)
    )
      return ($("#err").textContent = t(
        "请检查止损和目标方向，杠杆为 1–125 的整数",
        "Check stop and target direction. Leverage must be 1–125.",
      ));
    const origSl = o && o.entry === entry && o.dir === dir ? o.origSl : sl,
      r = Math.abs(entry - origSl);
    const first = +f.first.value;
    if (first && ((first - entry) * d <= 0 || (tp2 - first) * d <= 0))
      return ($("#err").textContent = t(
        "分批参考价需在均价和目标之间",
        "TP1 must be between entry and target",
      ));
    const item = {
      ...o,
      first: first || null,
      sym,
      dir,
      entry,
      sl,
      tp2,
      lev,
      origSl,
      tp1: entry + d * r,
      tp15: entry + d * 1.5 * r,
      tier: f.tier.value,
      history: o?.history || [],
    };
    if (o) item.margin = exposure(o, entry).margin * o.lev / lev;
    if (!o || (!o.absolute && f.stake.value)) {
      try {
        Object.assign(item, withMargin(item, +f.stake.value));
      } catch {
        return ($("#err").textContent = t("请输入有效保证金","Enter valid margin"));
      }
    }
    if (q?.id && q.dir===d && m.rows?.some(row=>row.id===q.id && row.end===q.end && valid(row,m) && inWindow(row,entry)) && selected[sym] !== q.id) {
      const old = selected[sym];
      selected[sym] = q.id;
      save("pulse_selected", selected);
      for (const held of orders.filter((a) => a.sym === sym))
        record(held, "strategy", null, old);
    }
    record(item, o ? "edit" : "open", o ? null : entry);
    if (o) {
      renewWatch(o, item, "edit");
      orders[i] = item;
    } else orders.unshift(item);
    initPositions();
    activeId = item.uid;
    compact = false;
    save("vp_pinned_orders", orders);
    page = "home";
    $("dialog").close();
    monitor(sym);
    render();
  };
}
function finish(i) {
  const o = orders[i],
    m = market[o.sym];
  modal(
    identity(o) + " · " + t("平仓复盘", "Close"),
    `<form>${mainHit(o) ? "<small>" + hitText(mainHit(o)) + " · " + num(mainHit(o).level) + "</small>" : ""}${field("exitPrice", t("实际平仓价", "Actual exit price"), !mainHit(o) && fresh(m) ? m.price : "")}<label>${t("平仓原因", "Reason")}<select name="reason">${["manual", "target", "stop"].map((k, i) => '<option value="' + k + '" ' + (mainHit(o)?.kind === k ? "selected" : "") + ">" + [t("手动平仓", "Manual"), t("止盈成交", "Take profit"), t("止损成交", "Stopped")][i] + "</option>").join("")}</select></label><small>${t("将移入复盘记录，不会在交易所平仓。", "Moves to journal without placing a trade.")}</small>${submit(t("确认已平仓", "Confirm full exit"))}</form>`,
  );
  const exitField = $("form").elements.exitPrice;
  const result = document.createElement("div");
  result.className = "strip details";
  exitField.parentElement.after(result);
  exitField.oninput = () => {
    const x = exposure(o, +exitField.value);
    result.innerHTML =
      +exitField.value > 0
        ? detail(t("已实现", "Realized"), money(o, x.realized)) +
          detail(t("本次平仓", "Final leg"), money(o, x.open)) +
          detail(
            t("合计 · 未扣费", "Total before costs"),
            money(o, x.total) + " · " + pct((x.total / x.margin) * 100),
          )
        : "—";
  };
  exitField.oninput();
  $("form").onsubmit = (e) => {
    e.preventDefault();
    const exitPrice = +$("form").elements.exitPrice.value;
    const x = exposure(o, exitPrice),
      closed = {
        ...o,
        reason: $("form").elements.reason.value,
        touches: watch(o).hits,
        qty: 0,
        realized: x.total,
        budget: x.budget,
        margin: x.margin,
      };
    record(closed, "end", exitPrice);
    reviews.unshift({
      ...closed,
      time: new Date().toLocaleString(),
      exitPrice,
      roiPct: (x.total / x.margin) * 100,
      tags: [],
      note: "",
      advice: "",
      userTag: "",
      maxPnlR: 0,
      id: Date.now(),
    });
    orders.splice(i, 1);
    watches.delete(o.uid);
    try {
      localStorage.removeItem(watchKey(o));
    } catch {}
    save("vp_trade_reviews", reviews);
    save("vp_pinned_orders", orders);
    $("dialog").close();
    render();
  };
}
const canNotify = () =>
  "Notification" in window && Notification.permission !== "denied";
let desktop =
  read("pulse_desktop", false) &&
  canNotify() &&
  Notification.permission === "granted";
function settings() {
  const select = (key, title, opts, value = pref(key)) =>
    `<label>${title}<select id="${key}">${Object.entries(opts)
      .map(
        ([k, v]) =>
          `<option value="${k}" ${value === k ? "selected" : ""}>${v}</option>`,
      )
      .join("")}</select></label>`;
  const auto = t("跟随系统", "System");
  modal(
    t("设置", "Settings"),
    select("theme", t("外观", "Theme"), {
      auto,
      dark: t("深色", "Dark"),
      light: t("浅色", "Light"),
    }) +
      select("lang", t("语言", "Language"), {
        auto,
        zh: "简体中文",
        en: "English",
      }) +
      select(
        "sound",
        t("提示音", "Sound"),
        { off: t("关闭", "Off"), on: t("开启", "On") },
        sound ? "on" : "off",
      ) +
      (canNotify()
        ? select(
            "desktop",
            t("浏览器通知", "Browser notifications"),
            { off: t("关闭", "Off"), on: t("开启", "On") },
            desktop ? "on" : "off",
          )
        : "") +
      `<small>${t("提醒依赖页面持续运行和网络连接，后台休眠可能导致漏报。数据仅保存在当前浏览器。", "Alerts require a running page and network connection. Sleeping tabs can miss events. Data stays in this browser.")}</small><button class="primary" data-do="close">${t("完成", "Done")}</button>`,
  );
  for (const k of ["theme", "lang"])
    $("#" + k).onchange = (e) => {
      if (k === "lang" && e.target.value === "auto") {
        try {
          localStorage.removeItem("vp_lang");
        } catch {}
      } else save("vp_" + k, e.target.value);
      locale();
      if (k === "lang") settings();
    };
  if ($("#desktop"))
    $("#desktop").onchange = async (e) => {
      const el = e.target;
      desktop = false;
      if (el.value === "on") {
        try {
          desktop = (await Notification.requestPermission()) === "granted";
        } catch {}
        if (!desktop) el.value = "off";
      }
      save("pulse_desktop", desktop);
    };
  $("#sound").onchange = (e) => {
    sound = e.target.value === "on";
    save("pulse_sound", sound);
    beep();
  };
}
document.addEventListener(
  "pointerdown",
  () => {
    if (sound && !audio) {
      try {
        audio = new AudioContext();
        audio.resume();
      } catch {}
    }
  },
  { once: true },
);
function beep() {
  if (!sound) return;
  try {
    audio ??= new AudioContext();
    audio.resume();
    const osc = audio.createOscillator(),
      g = audio.createGain();
    osc.frequency.value = 720;
    g.gain.value = 0.08;
    osc.connect(g).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.22);
  } catch {}
}
function liveRuleStatus(q,m) {
  if (!m?.ready || !fresh(m) || !current(m)) return message(m);
  return detail(q.tf+" · "+side(q.dir),signalText(q,m))+
    (valid(q,m) ? detail(t("信号收盘价 / 现价","Signal close / last"),num(q.entry)+" / "+num(m.price)) : "");
}
function rule(q) {
  if (!q) return toast(t("策略已更新，请重新查看","Strategy updated. Reopen details."));
  const m = market[sym],
    days = page === "lab" ? rankDays : 7,
    s = periodStats(m, days)?.[q.id];
  modal(
    q.original ? (zh ? q.original.zh : q.original.en) : name(q),
    `<div class="strip details"><div id="liveRule" data-key="${q.id}" data-end="${q.end}" data-pair="${sym}">${liveRuleStatus(q,m)}</div><p>${q.rule[zh ? 0 : 1]}</p>${detail(t("参考位", "Reference"), num(q.level))}</div>
 ${regimeNote(m, q)}${modeEditor(q)}
 <small>${riskRule(q)}${t("收盘确认，止损在最近 3 根极值外 0.2%。偏离达 0.35R 或 0.5% 即失效。15m、1h、4h 信号分别保留 3、10、15 分钟。", "Confirm on close. Stop 0.2% beyond three-bar extreme. Expires at 0.35R or 0.5% drift, or after 3/10/15 min for 15m/1h/4h.")}</small>
 <h3>${days}${t(" 天模拟", "-day simulation")}</h3><div class="metrics">${metric(t("已结束", "Closed"), s?.n || 0)}${metric(t("胜率", "Win rate"), s?.n ? pct((100 * s.w) / s.n).replace("+", "") : "—")}${metric(t("净 R", "Net R"), s?.n ? num(s.net) : "—")}</div>
 <small>${t("双边合计成本 0.1%，不含滑点。历史模拟不代表未来表现。", "0.1% round trip, no slippage. Past simulations do not predict returns.")}</small>
 ${tradeBreakdown(s)}
 ${button("plan", q.id, t("试算入场、杠杆与仓位", "Plan entry, leverage and size"))}
 <button class="primary" data-do="choose" data-id="${q.id}">${orders.some((o) => o.sym === sym) ? t("切换该币种策略，保留止损和目标", "Switch for pair, keep stops and targets") : t("用此策略盯盘", "Monitor this strategy")}</button>`,
  );
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-do]");
  if (!b) return;
  const { do: k, id } = b.dataset,
    m = market[sym];
  if(k==="liveAsset" && coins.includes(id)){
    sym=id;
    page="lab";
    openSignalGroup="lab/"+id;
    render();
    $("#list").scrollIntoView({block:"start"});
    return;
  }
  if(k==="reviewPosition"||k==="reviewEntry")return reviewAI(k==="reviewPosition");
  if (k === "module") return showModule(id);
  if (k === "month") {
    monthOffset = Math.max(-12, Math.min(0, monthOffset + Number(id)));
    renderModules();
    return;
  }
  if (k === "factor") {
    const n = Number(id);
    if (skipFactors.has(n)) skipFactors.delete(n);
    else skipFactors.add(n);
    renderModules();
    return;
  }
  if (k === "pairPlan") {
    sym = id;
    render();
    return openPlan(selected[sym]);
  }
  if (k === "exitMode") return setExit(id);
  if (k === "close") return $("dialog").close();
  if (k === "stepOrder") return stepOrder(+id);
  if (k === "selectOrder") return chooseOrder(orders[+id]);
  if (k === "toolbox") return toolbox();
  if (k === "pending") return pendingList();
  if (k === "allOrders") {
    compact = false;
    allOrdersOpen = !allOrdersOpen;
    positionBoard();
    if (!allOrdersOpen) $(".book .chosen")?.scrollIntoView({block:"nearest",inline:"center"});
    return;
  }
  if (k === "orderManage" || k === "orderDetail") {
    const order = orders[+id];
    if (!order) return;
    activeId = order.uid;
    sym = order.sym;
    page = "home";
    if (k === "orderDetail") allOrdersOpen = false;
    render();
    if (k === "orderManage") return manage(+id);
    $(".book .chosen")?.scrollIntoView({block:"nearest",inline:"center"});
    $("#focus")?.scrollIntoView({block:"start"});
    return;
  }
  if (k === "fold") {
    allOrdersOpen = false;
    compact = !compact;
    return render();
  }
  if (k === "guideDone" || k === "guideSkip") return answerGuide(+id,k==="guideSkip");
  if (k === "moveTP") return moveTP(+id);
  if (k === "ack" || k === "seen") {
    const o = orders[+id];
    if (k === "ack") resolveHits(o, "hold");
    else {
      for (const h of pending(o).filter(isLead)) h.ack = Date.now();
      remember(o);
    }
    render();
    return;
  }
  if (k === "halfBE") return changeTrade(+id, "cut", true);
  if (k === "dateRange") return rangeDialog();
  if (k === "catalog") return directory();
  if (k === "catalogRule") {
    const q = m.rows.find((a) => a.id === id);
    if (!periodStats(m, rankDays))
      return toast(t("等待模拟完成", "Simulation pending"));
    return rule(q);
  }
  if (k === "period") {
    chosenRange = null;
    rankDays = +id;
    return render();
  }
  if (k === "signalGroup") {
    const key=page+"/"+sym;
    openSignalGroup=openSignalGroup===key?"":key;
    return render();
  }
  if (k === "sort") {
    if (page !== "lab") {
      page = "lab";
      rankDays = 7;
      chosenRange = null;
      window.scrollTo(0, 0);
    }
    sortBy = id;
    return render();
  }
  if (k === "rankRetry") {
    running = null;
    return render();
  }
  if (k === "settings") return settings();
  if (k === "alerts") {
    unread = false;
    render();
    return modal(
      t("提醒记录", "Alerts"),
      "<small>" +
        t(
          "当前策略和所有本地持仓 · 最近 30 条",
          "Selected strategies and local positions · Last 30",
        ) +
        "</small>" +
        (alerts
          .map(
            (a) =>
              `<div class="strip">${esc(alertText(a))}<small>${new Date(a.at).toLocaleString()}</small></div>`,
          )
          .join("") || empty(t("暂无提醒", "No alerts yet"))),
    );
  }
  if (k === "outlook")
    return m.ready && fresh(m) ? outlook(m) : toast(message(m));
  if (k === "pick") {
    $("dialog").close();
    page = "lab";
    render();
    window.scrollTo(0, 0);
    return;
  }
  if (k === "log") return activity(orders[+id]);
  if (k === "review") return journalEntry(+id);
  if (k === "manualReview") return manualReview();
  if (k === "manage") return manage(+id);
  if (["roll", "cut", "be", "trail", "buffer", "protect"].includes(k))
    return changeTrade(+id, k);
  if (k === "plan") return openPlan(id);
  if (k === "add") return edit();
  if (k === "edit") return edit(+id);
  if (k === "end") return finish(+id);
  if (k === "reload") {
    market[sym].retryAt=0;
    quote(sym);
    return sync(sym);
  }
  if (k === "rule") return rule(m.rows.find((q) => q.id === id));
  if (k === "choose") {
    const previous = selected[sym];
    selected[sym] = id;
    chartKey = "";
    if (previous !== id && orders.some((o) => o.sym === sym)) {
      for (const o of orders.filter((o) => o.sym === sym))
        record(o, "strategy", null, previous);
      save("vp_pinned_orders", orders);
      toast(
        t(
          "已更新该币种的监测策略，止损和目标保持不变",
          "Strategy updated for this pair. Stops and targets unchanged.",
        ),
      );
    }
    save("pulse_selected", selected);
    $("dialog").close();
    page = "home";
    monitor(sym);
  }
  if (coins.includes(k)) sym = k;
  if (k in intervals) { tf = k; chartKey = sym+"/"+selected[sym]; }
  if (["home", "lab", "history"].includes(k)) page = k;
  render();
  if (["choose", "home", "lab", "history"].includes(k)) window.scrollTo(0, 0);
});
function alertText(a) {
  if(a.id && !a.uid){
    const m=market[a.sym], q=m?.rows?.find(r=>r.id===a.id && r.end===a.end);
    if(!q || !(a.preview ? m.ready && fresh(m) && current(m) && q.preview?.ready : valid(q,m)))
      return t("历史提醒 · ","Past alert · ")+formatAlert(a);
  }
  const held = a.uid && orders.find(o=>o.uid===a.uid);
  if (a.uid && (!held || (held.steps?.at(-1)?.at > a.at && !pending(held).some(h=>h.kind===a.state))))
    return t("历史提醒 · ","Past alert · ")+formatAlert(a);
  return formatAlert(a);
}
function formatAlert(a) {
  if (a.touch)
    return (
      short(a.sym) +
      " " +
      (a.dir === 1 ? t("多单", "Long") : t("空单", "Short")) +
      " #" +
      a.uid.slice(0, 5).toUpperCase() +
      " · " +
      hitText({ kind: a.state }) +
      " · " +
      num(a.level) +
      (a.range ? " · 1m" : "")
    );
  return (
    short(a.sym) +
    " · " +
    (a.state
      ? labels()[a.state] +
        (a.entry ? " · " + side(a.dir) + " @ " + num(a.entry) : "")
      : (a.preview?t("盘中满足，尚未收盘 · ","Provisional only · "):t("入场信号 · ", "Entry signal · ")) +
        a[zh ? "zh" : "en"] +
        " · " +
        side(a.dir)) +
    " · " +
    num(a.price)
  );
}
function notify(a) {
  if (
    !a.touch &&
    a.state &&
    alerts.some(
      (prev) =>
        prev.state === a.state &&
        prev.revision === a.revision &&
        prev.uid === a.uid &&
        prev.sym === a.sym &&
        prev.entry === a.entry &&
        prev.dir === a.dir &&
        Date.now() - prev.at < 60000,
    )
  )
    return;
  alerts.unshift({ ...a, at: Date.now() });
  alerts.length = Math.min(alerts.length, 30);
  save("perps_alerts", alerts);
  unread = true;
  if (!a.touch) {
    if (!orders.some((o) => mainHit(o))) toast(alertText(a));
  } else {
    $("#toast").textContent = "";
    if ($("dialog").open) $("#flash").textContent = alertText(a);
    if (sound) setTimeout(beep, 360);
  }
  if (desktop && document.hidden) {
    try {
      const n = new Notification(t("合约小雷达", "Contract Radar"), {
        body: alertText(a),
        requireInteraction: !!a.touch,
      });
      n.onclick = () => {
        window.focus();
        page = "home";
        sym = a.sym;
        activeId = a.uid;
        compact = false;
        render();
        n.close();
      };
    } catch {
      desktop = false;
    }
  }
  beep();
}
const lastState = new WeakMap();
function monitor(s) {
  const m = market[s];
  if (!fresh(m)) return;
  for (const o of orders.filter((o) => o.sym === s)) {
    checkTouches(o, m.price, m.price, Date.now());
    checkLead(o, m);
    const { state: base, plan } = position(o, m);
    const w = watch(o);
    if (w?.pauseRoll && plan && !plan.rollSetup) {
      w.pauseRoll = false;
      remember(o);
    }
    const first = boundaries(o).find(([k])=>k==="first")?.[1];
    const due = first && direction(o)*(m.price-first)>=0;
    const state = base;
    const blocked = mainHit(o) && !(state==="roll" && isLead(mainHit(o))) ||
      due && ["roll","trail","profit"].includes(state);
    if (
      !blocked &&
      !["watch", "checking", "target", "stop"].includes(state) &&
      lastState.get(o) !== state
    )
      notify({
        sym: s,
        state,
        revision: o.steps?.at(-1)?.at,
        uid: o.uid,
        price: m.price,
        entry: o.entry,
        dir: o.dir === "LONG" ? 1 : -1,
      });
    if (state!=="checking") lastState.set(o, blocked ? null : state);
  }
  if (!m.ready || !current(m)) return;
  for (const q of m.rows) {
    refreshEntry(q,m);
    q.preview=q.id===selected[s]?previewRetest(m.data,q):null;
    if(q.preview?.ready && !alerts.some(a=>a.preview && a.sym===s && a.id===q.id && a.end===q.end))
      notify({sym:s,id:q.id,price:m.price,end:q.end,preview:true,dir:q.dir,zh:q.zh,en:q.en});
  }
  const q = m.rows.find((q) => q.id === selected[s]);
  if (
    q &&
    valid(q, m) &&
    !alerts.some((a) => !a.preview && a.sym === s && a.id === q.id && a.end === q.end)
  )
    notify({
      sym: s,
      price: m.price,
      id: q.id,
      end: q.end,
      zh: q.zh,
      en: q.en,
      dir: q.dir,
    });
}
const api = "https://fapi.binance.com/fapi/v1/";
async function get(path) {
  if(useOKX && (path.startsWith(api)||!path.startsWith("https://"))) return swapRequest(path.replace(api,""));
  const response = await fetch(
    path.startsWith("https://") ? path : api + path,
    {
      signal: AbortSignal.timeout(8500),
      cache: "no-store",
    },
  );
  if (!response.ok) throw Error(response.status);
  return response.json();
}
function current(m) {
  return (
    m.data &&
    Object.entries(intervals).every(
      ([k, ms]) => m.data[k].bars.at(-1).t === Math.floor(Date.now() / ms) * ms,
    )
  );
}
function completeBars(bars,ms,count){
  return bars.length>=count && bars.every((b,i)=>
    b.t%ms===0 && b.l>0 && b.h>=Math.max(b.o,b.c) && b.l<=Math.min(b.o,b.c) &&
    Number.isFinite(b.h) && Number.isFinite(b.v) && b.v>=0 && (!i || b.t-bars[i-1].t===ms));
}
async function loadFrame(s,k,m){
  const ms=intervals[k], count={"15m":900,"1h":450,"4h":300}[k];
  const start=Math.floor(Date.now()/ms)*ms;
  const old=m.frames[k] || m.data?.[k]?.bars;
  const usable=old && completeBars(old,ms,count);
  const tail=m.liveBars?.[k];
  // Reuse closed history only if a fresh exchange candle covers the exact same open time.
  if(usable && old.at(-1).t===start && tail?.t===start &&
     Date.now()-tail.at<10000 && completeBars([tail],ms,1)){
    return [...old.slice(0,-1),tail];
  }
  const final=m.closedBars?.[k];
  if(usable && final?.t===start-ms && old.at(-1).t===final.t &&
     tail?.t===start && Date.now()-tail.at<10000 && completeBars([final,tail],ms,2)){
    return [...old.slice(1,-1),final,tail];
  }
  if(m.frames[k]?.at(-1).t===start && Date.now()-m.frameAt[k]<30000) return m.frames[k];
  const small=usable && start-old.at(-1).t>=0 && start-old.at(-1).t<4*ms;
  for(const backup of (tradFi[s] || useOKX ? [false] : [false,true])){
    const limit=small && !backup?6:count;
    const path=backup?"continuousKlines?contractType=PERPETUAL&pair=":"klines?symbol=";
    try {
      const raw=await get(path+s+"&interval="+k+"&limit="+limit);
      const next=parseK(raw);
      if(!completeBars(next,ms,limit)) throw Error("gap");
      const bars=limit===6?old.filter(b=>b.t<next[0].t).concat(next).slice(-count):next;
      if(!completeBars(bars,ms,count)) throw Error("gap");
      if(bars.at(-1).t!==Math.floor(Date.now()/ms)*ms) throw Error("clock");
      return bars;
    } catch(e){
      if(!backup && !["418","429","451","403"].includes(e.message)) continue;
      throw e;
    }
  }
}
function pendingQuote(s,m){
  if(!fresh(m)) return empty(short(s)+" · "+message(m));
  const rows=Object.entries(intervals).map(([k,ms])=>{
    const b=m.liveBars?.[k] || m.frames?.[k]?.at(-1);
    if(!b || b.t!==Math.floor(Date.now()/ms)*ms || (b.at && Date.now()-b.at>30000)) return "";
    return detail(k+" · "+t("低 / 高","Low / High"),num(b.l)+" / "+num(b.h));
  }).join("");
  return '<div class="pairDesk details">'+detail(short(s)+" · "+t("永续现价","Perpetual"),num(m.price))+rows+'<small>'+message(m)+'</small></div>';
}
async function sync(s) {
  const m = (market[s] ??= {});
  if (m.loading) return;
  m.loading = true;
  m.try = Date.now();
  render();
  try {
    const data = {};
    m.frames ??= {};
    m.frameAt ??= {};
    const failures=[], codes=[];
    await Promise.all(Object.keys(intervals).map(async k=>{
      try {
        const bars=await loadFrame(s,k,m);
        if(m.frames[k]!==bars) m.frameAt[k]=Date.now();
        m.frames[k]=bars;
        data[k]=indicators(bars);
      } catch(e){
        failures.push(k);
        console.warn(s,k,e.message);
        codes.push(e.message,e.name);
      }
    }));
    m.missing=Object.keys(intervals).filter(k=>failures.includes(k)).join(" / ");
    if(failures.length) retryHistory(m,codes);
    if(failures.length) throw Error("Incomplete candles");
    if(!current({data})) throw Error("Rollover");
    m.reason="";
    m.retryAt=0;
    m.failures=0;
    m.data = data;
    m.context = contextFor(data);
    m.preview = false;
    try {
      localStorage[venueKey("perps_cache_" + s)] = JSON.stringify(
        Object.fromEntries(
          Object.entries(data).map(([tf, a]) => [
            tf,
            a.bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v,null,null,null,b.tbv]),
          ]),
        ),
      );
    } catch {}
    m.rows = scanFrames.flatMap((k) =>
      scan(data, k, data[k].bars.length - 2, simulationOptions(s)),
    );
    m.ready = true;
    m.reference=null;
    m.stats = null;
    m.daily = null;
    if (!m.rows.some(row=>row.id===selected[s])) {
      selected[s] = pairDefaults[s];
    }
    if ((!m.at || m.at < m.try) && Date.now()-m.try<35000) {
      m.price = data["15m"].bars.at(-1).c;
      m.at = m.try;
    }
    update(s);
  } catch (e) {
    console.warn(s, e.message);
    m.ready = false;
  } finally {
    m.loading = false;
    if(!m.ready && s===sym) refreshReference(s,m);
    render();
  }
}
function update(s) {
  const m = market[s];
  m.stale = false;
  if (m.data && !m.preview && current(m)) {
    for (const a of Object.values(m.data)) {
      const b = a.bars.at(-1);
      b.c = m.price;
      b.h = Math.max(b.h, m.price);
      b.l = Math.min(b.l, m.price);
    }
    m.change = m.rollingOpen
      ? (m.price / m.rollingOpen - 1) * 100
      : (m.price / m.data["15m"].bars.at(-97).c - 1) * 100;
  }
  monitor(s);
  // Coalesce repaints only. Every price update still runs the risk checks.
  scheduleMarketPaint();
}
let paintTimer;
function scheduleMarketPaint(){
  if(paintTimer) return;
  paintTimer=setTimeout(()=>{paintTimer=null;render()},160);
}
async function quote(s) {
  const m = market[s];
  if (m.poll) return;
  m.poll = Date.now();
  try {
    const q = await get("ticker/24hr?symbol=" + s);
    if (
      +q.lastPrice > 0 &&
      Math.abs(Date.now() - q.closeTime) < 35000 &&
      (!m.at || m.poll > m.at)
    ) {
      m.price = +q.lastPrice;
      m.day = [+q.highPrice, +q.lowPrice, +q.volume];
      m.rollingOpen = +q.openPrice;
      m.at = m.poll;
      update(s);
    }
  } catch {
  } finally {
    m.poll = 0;
  }
}
function stream() {
  if(useOKX) return swapStream();
  const ws = new WebSocket(
    "wss://fstream.binance.com/market/stream?streams="+coins.flatMap(s=>[s.toLowerCase()+"@miniTicker",...["1m",...Object.keys(intervals)].map(k=>s.toLowerCase()+"@kline_"+k)]).join("/"),
  );
  ws.onmessage = (e) => {
    const q = JSON.parse(e.data).data,
      m = market[q?.s];
    if (!q || !m || (q.st && +q.st!==1)) return;
    if(q.k && intervals[q.k.i]){
      const k=q.k, ms=intervals[k.i];
      if(!(Math.abs(Date.now()-q.E)<20000)) return;
      m.liveBars ??= {};
      const bar={t:k.t,o:+k.o,h:+k.h,l:+k.l,c:+k.c,v:+k.v,tbv:+k.V,at:q.E};
      if(!completeBars([bar],ms,1)) return;
      if(k.x){
        m.closedBars ??= {};
        m.closedBars[k.i]=bar;
      } else if(k.t===Math.floor(Date.now()/ms)*ms && !(m.liveBars[k.i]?.at>q.E)){
        m.liveBars[k.i]=bar;
      }
      return;
    }
    if (q.k) {
      if (m && Math.abs(Date.now() - q.E) < 20000 && +q.k.l>0 && +q.k.h>=+q.k.l) {
        for (const o of orders.filter((o) => o.sym === q.s))
          checkTouches(o, +q.k.l, +q.k.h, q.k.t, true);
        if(m.ready && current(m)) for(const [frame,a] of Object.entries(m.data)){
          const b=a.bars.at(-1);
          if(q.k.t>=b.t && q.k.t<b.t+intervals[frame]){
            b.h=Math.max(b.h,+q.k.h);
            b.l=Math.min(b.l,+q.k.l);
          }
        }
        if(+q.k.c>0 && !(q.E<m.at) && q.E-(m.lastMinuteUpdate||0)>=1000){
          m.lastMinuteUpdate=m.at=q.E;
          m.price=+q.k.c;
          update(q.s);
        }
      }
      return;
    }
    if (!m || !(Math.abs(Date.now() - q.E) < 20000) || q.E < m.at || !(+q.c > 0))
      return;
    m.price = +q.c;
    m.at = q.E;
    m.rollingOpen = +q.o;
    m.day = [+q.h, +q.l, +q.v];
    update(q.s);
  };
  ws.onclose = () => setTimeout(stream, 15000);
}
function countdown(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  return (
    String(Math.floor(sec / 60)).padStart(2, "0") +
    ":" +
    String(sec % 60).padStart(2, "0")
  );
}
function tick() {
  const badge=$("#planLive");
  if(badge){
    const m=market[sym], q=m.rows?.find(r=>r.id===badge.dataset.id);
    if(!valid(q,m) || q.end!==+badge.dataset.end){
      badge.textContent=t("原信号已失效，仅供试算","Expired · Simulation only");
      badge.className="down";
      const submit=badge.closest("dialog")?.querySelector("form button.primary");
      if(submit) submit.textContent=t("仅登记实际成交","Record actual fill only");
    }
  }
  const q = market[sym]?.rows?.find((q) => q.id === selected[sym]);
  if (q && $("#timer"))
    $("#timer").textContent = countdown(q.end + intervals[q.tf] - Date.now());
}
if(typeof window!=="undefined") window.addEventListener("online",()=>{
  for(const s of coins) if(!market[s]?.ready) sync(s);
});
function check() {
  for (const s of coins) {
    const m = market[s];
    if (
      m.retryAt!==Infinity && orders.some((o) => o.sym === s) &&
      Date.now() - (m.recheck || 0) > 60000
    ) {
      m.recheck = Date.now();
      recover(s);
    }
    if(s===sym && page==="home" && (m.missing || Date.now()-m.try>5500)) refreshReference(s,m);
    if(m.ready && m.rows?.some(q=>q.signal && !q.timeoutShown && Date.now()>=entryDeadline(q))){
      for(const q of m.rows) if(q.signal && Date.now()>=entryDeadline(q)) q.timeoutShown=true;
      render();
    }
    if (!current(m) || !m.ready) {
      if (m.ready) {
        m.ready = false;
        render();
      }
      if (!m.loading && Date.now()>=(m.retryAt || m.try+12000)) sync(s);
    }
    if (!fresh(m) && !m.stale) {
      m.stale = true;
      render();
    }
    if (
      m.retryAt!==Infinity && Date.now() - (m.at || m.try) > (useOKX?4000:10000) &&
      Date.now() - (m.lastPoll || 0) > (useOKX?4000:9000)
    ) {
      m.lastPoll = Date.now();
      quote(s);
    }
  }
  tick();
}
// Cached bars are for painting only. A new network snapshot is required for signals.
for (const s of coins) {
  try {
    const cached = read("perps_cache_" + s, null);
    if (!cached || Date.now() - cached["15m"].at(-1)[0] > 86400000) continue;
    const data = Object.fromEntries(
      Object.keys(intervals).map((k) => [k, { bars: parseK(cached[k]) }]),
    );
    if (
      Object.values(data).some(
        (a) => a.bars.length < 110 || a.bars.some((b) => !(b.c > 0)),
      )
    )
      continue;
    market[s] = {
      data,
      preview: true,
      price: data["15m"].bars.at(-1).c,
      loading: false,
    };
  } catch {}
}
try {
  activeId = sessionStorage[useOKX?"okx_active":"pulseActive"];
} catch {}
window.addEventListener("pagehide", () => {
  try {
    sessionStorage[useOKX?"okx_active":"pulseActive"] = currentOrder()?.uid || "";
  } catch {}
});
window.addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});
locale();
coins.forEach(sync);
check();
stream();
setInterval(check, 1000);
setInterval(pollHeadlines,60000);
document.addEventListener("visibilitychange",pollHeadlines);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    for (const s of coins) market[s].recheck = 0;
    check();
  }
});
system.addEventListener("change", locale);
window.addEventListener("languagechange", locale);
window.addEventListener("resize", chart);

function entryDistance(q,m) {
  if (!(q.level > 0)) return "";
  const note = entryNote(q,m);
  if (note) return '<div class="route"><b>'+note.text+'</b></div>';
  const delta = q.level - m.price;
  const pctGap = gap(q,m)*100;
  const proximity = Math.max(0, 100*(1-pctGap));
  return '<div class="route">'+detail(t("距观察价","To watch level"),
    (delta > 0 ? t("上方 ","Rise ") : delta < 0 ? t("下方 ","Fall ") : "") +
    num(Math.abs(delta)) + " USDT · " + num(pctGap,2) + "%")+
    progressWidget(t("观察价接近度","Level proximity"),proximity,"entryLevel")+
    '<small>'+t("相差 ≥1% 为空，触价满格。仍需收盘确认，入场时间未定。","Empty at ≥1% away, full at level. Close confirmation required. Entry time unknown.")+'</small></div>';
}

// Only the live monitor reads the open candle. The engine confirms on completed bars.
function entryDeadline(q){
  return q.end + ({"15m":3,"1h":10,"4h":15}[q.tf]||3)*60000;
}
function driftLimit(q){return Math.min(q.risk*.35,q.entry*.005)}
function inWindow(q,price){
  const now=Date.now();
  return now>=q.end && now<entryDeadline(q) && Math.abs(price-q.entry)<driftLimit(q);
}
function entrySide(q){
  return q.dir>0?t("做多信号","Long signal"):t("做空信号","Short signal");
}
function refreshEntry(q,m) {
  const bars=m.data[q.tf].bars, live=bars.at(-1);
  if (!live || live.t!==q.end) return;
  const d=q.dir;
  const ruleId=q.baseId||q.id;
  const pullback=["mid_rsi","mid_fixed15","mid_aligned","short_aligned","swing50",
    "st_ema_pullback","vegas_tunnel","lab_retest"].includes(ruleId);
  const breakout=["volume","turtle_donchian","breakout","swing_channel","inside","lab_drive"].includes(ruleId);
  if(q.signal && bars.length>=21 && q.tp && q.mode!=="supertrend"){
    const edge=Math.max(...bars.slice(-21,-1).map(b=>d>0?b.h:-b.l));
    if(edge>d*q.entry && edge<d*q.tp && (d>0?live.h:-live.l)>=edge){
      q.expired=true;
      q.reachedEdge=d*edge;
    }
  }
  if (q.signal && Math.max(live.h-q.entry,q.entry-live.l,Math.abs(m.price-q.entry))>=driftLimit(q))
    q.expired=true;
  if (!d) return;
  if (!pullback && !breakout) {
    if (!q.signal && live.l<=q.level && live.h>=q.level) q.touched=true;
    return;
  }
  const closed=bars.slice(-21,-1);
  if (closed.length<20) return;
  const top=Math.max(...closed.map(b=>b.h)), bottom=Math.min(...closed.map(b=>b.l));
  const hi=Math.max(live.h,m.price), lo=Math.min(live.l,m.price);
  if (pullback && (d<0 ? hi>top : lo<bottom)) {
    q.counterLevel=d<0?top:bottom;
    if (q.signal) q.expired=true;
  }
  if (q.signal) return;
  if (breakout) {
    const n=ruleId==="inside"?1:q.id==="lab_drive"?4:20;
    if(ruleId==="inside" && !(closed.at(-1).h<closed.at(-2).h && closed.at(-1).l>closed.at(-2).l)) {
      q.noPattern=true;
      return;
    }
    q.level=d>0?Math.max(...closed.slice(-n).map(b=>b.h)):Math.min(...closed.slice(-n).map(b=>b.l));
  }
  q.crossDir=breakout?d:-d;
  if (q.crossDir>0 ? hi>=q.level : lo<=q.level) q.touched=true;
}
function entryNote(q,m) {
  const note=(title,text)=>({title,text});
  if (q.counterLevel!=null) return note(
    q.dir<0?t("已破前高 · 暂停看空","High breached · Short paused"):t("已破前低 · 暂停看多","Low breached · Long paused"),
    t("已越过前20根收盘K线的","Broke the prior 20 bars’ ")+
    (q.dir<0?t("最高价 ","high "):t("最低价 ","low "))+num(q.counterLevel)+
    t("。回到原位也不沿用旧信号，等本根收盘重新判断。"," · A return does not restore the old signal. Reassess at close."));
  if(q.reachedEdge) return note(t("参考目标已触及","Reference reached"),t("本轮信号已触及近期边界 ","Already reached ")+num(q.reachedEdge)+t("，等待新信号。"," · Wait for a new signal."));
  if(q.signal && !q.expired && Date.now()>=entryDeadline(q)) return note(t("已错过入场窗口","Entry window closed"),t("信号已于 ","Expired at ")+time(entryDeadline(q))+t(" 过期，等待新信号。"," · Wait for a new signal."));
  if(q.signal && q.expired) return note(t("信号已失效","Expired"),
    t("价格已离开入场区，回到原价也不恢复。等待新信号。","Price left the entry zone. Wait for a new signal even if price returns."));
  if(q.noPattern || q.dir===0) return note(q.noPattern?t("等待内包线","Awaiting inside bar"):t("方向未定","No bias"),
    t("当前没有有效入场方向，参考价仅供观察。","No actionable setup. Reference only."));
  if(q.preview) return q.preview;
  if(!q.touched) return null;
  const back=q.crossDir && (m.price-q.level)*q.crossDir<0;
  const title=back?t("触线后已回撤","Returned after touch"):t("已触线 · 未收盘","Touched · Await close");
  const gap=Math.abs(m.price-q.level);
  return note(title,(gap ? (m.price>q.level?t("现价高于观察价 ","Above level by "):t("现价低于观察价 ","Below level by "))+num(gap)+" USDT · " : "")+
    t("触价不代表成交。等 "+q.tf+" 收盘核对方向与入场条件。","Touch only. Recheck conditions at "+q.tf+" close."));
}

// Simulate the current close without changing the confirmed strategy row.
function previewRetest(data,q){
  const id=q.baseId||q.id, d=q.dir, frame=q.tf;
  if(!d || q.signal || q.counterLevel!=null ||
    !["mid_rsi","mid_aligned","mid_fixed15","short_aligned"].includes(id)) return null;
  const bars=data[frame].bars, b=bars.at(-1), prev=bars.at(-2);
  if(b.t!==q.end) return null;
  const parent=frame==="15m"?"1h":"4h", p=data[parent].bars;
  const live={...data,[frame]:indicators(bars)};
  if(parent!==frame && b.t+intervals[frame]===p.at(-1).t+intervals[parent])
    live[parent]=indicators(p);
  const c=scan(live,frame,bars.length-1).find(x=>x.id===q.id);
  if(!c) return null;
  const level=c.level;
  if(c.dir!==d) return {level,title:t("趋势待重判","Bias changing"),text:t("按现价收盘，原方向不成立。","Current close would invalidate the bias.")};
  const tol=id==="short_aligned" ? .002 : .003;
  const touch=(bar,l)=>d>0?bar.l<=l*(1+tol):bar.h>=l*(1-tol);
  const now=touch(b,level), prior=touch(prev,live[frame].ema[20].at(-2));
  if(!now && !prior) return null;
  const missing=[];
  if(d*(b.c-b.o)<=0) missing.push(d>0?t("收阳","bullish close"):t("收阴","bearish close"));
  if(d*(b.c-level)<=0) missing.push(d>0?t("收在均线上方","close above EMA"):t("收在均线下方","close below EMA"));
  if(id==="mid_rsi"){
    const r=live[frame].r.at(-1), [lo,hi]=d>0?[35,58]:[42,65];
    if(!(r>=lo && r<=hi)) missing.push("RSI "+Number(r).toFixed(1)+" → "+lo+"–"+hi);
  }
  if(!c.safe) missing.push(t("止损距离不合规 ","Stop distance filtered ")+(100*c.risk/c.entry).toFixed(2)+"%");
  return {level, ready:c.signal,
    title:c.signal?(d>0?t("做多条件暂满足","Provisional long"):t("做空条件暂满足","Provisional short")):
      now?t("本根已到回踩区","Retest reached"):t("上根已到回踩区","Previous retest"),
    text:t("现价 ","Last ")+num(b.c)+" · EMA20 "+num(level)+" · "+
      (c.signal?t("仍需等本根收盘，盘中可能撤销","Wait for close. Setup can change."):
      t("收盘还需满足 ","Still required at close: ")+missing.join(" / "))};
}

function pollHeadlines(){
  if(page==="home" && !document.hidden) renderModules();
}

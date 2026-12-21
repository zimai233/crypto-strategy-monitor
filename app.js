const useOKX=new URLSearchParams(location.search).get("source")==="okx";
const tradFi={
  XAUUSDT:["黄金","Gold"], XAGUSDT:["白银","Silver"],
  NVDAUSDT:["英伟达","NVIDIA"], TSLAUSDT:["特斯拉","Tesla"]
};
const $ = (s) => document.querySelector(s),
  coins = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "BTWUSDT", "ZECUSDT", ...(useOKX?[]:Object.keys(tradFi))],
  market = {},
  system = matchMedia("(prefers-color-scheme: dark)");
const venueName=useOKX?"OKX":"Binance";
const venueKey=k=>useOKX && /^(vp_pinned_orders|vp_trade_reviews|pulse_selected|pulse_modes_|pulse_flex_|pulse_style_|perps_)/.test(k)?"okx_"+k:k;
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
    const opened=new Set(Array.from(el.querySelectorAll("details[data-keep][open]"),d=>d.dataset.keep));
    el.innerHTML = str;
    for(const d of el.querySelectorAll("details[data-keep]"))if(opened.has(d.dataset.keep))d.open=true;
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
    html("#focus", (active ? orderPager(active) + holding(active, m) : entry) + levelsPanel(m,active,true));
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
const MISSED_LINGER_MS = 180000;
function signalLevels(q, m) {
  if (!q?.dir || !(m?.price > 0) || !m?.data?.[q.tf]?.bars?.length) return null;
  const bars = m.data[q.tf].bars.slice(0, -1);
  if (bars.length < 20) return null;
  if (typeof referenceLevels !== "function") return null;
  const raw = referenceLevels(bars, m.price, m.price, q.dir, q);
  if (!raw) return null;
  return typeof styleLevels === "function" && typeof styleFor === "function"
    ? styleLevels(styleFor(), raw, m.price, q.dir)
    : raw;
}
function signalRR(q, m) {
  const levels = signalLevels(q, m);
  if (!levels) return null;
  const d = q.dir, risk = d * (m.price - levels.sl), reward = d * (levels.tp - m.price);
  return risk > 0 && reward > 0 ? reward / risk : 0;
}
function formatStratStats(s) {
  if (!s) return { text: t("统计加载中", "Stats loading"), cls: "", verdict: "" };
  if (!s.n) return { text: t("暂无平仓样本", "No closed trades"), cls: "", verdict: "" };
  const win = (100 * s.w) / s.n;
  const roi = Array.isArray(s.trades)
    ? s.trades.reduce((acc, x) => acc + ((x.result * x.risk) / x.entry) * 100, 0)
    : null;
  const netStr = (s.net > 0 ? "+" : "") + num(s.net, 2) + "R";
  const roiStr = roi != null && Number.isFinite(roi) ? " (" + (roi > 0 ? "+" : "") + num(roi, 1) + "%)" : "";
  const ddStr = typeof s.dd === "number" ? " · " + t("回撤 ", "DD ") + num(s.dd, 2) + "R" : "";
  const sampleNote = s.n < 5 ? t(" · 样本少", " · Small sample") : "";
  const cls = s.net > 0 && win >= 50 ? "up" : s.net < 0 ? "down" : "";
  const verdict =
    s.n < 5 ? t("样本偏少，谨慎参考", "Small sample") :
    s.net > 0 && win >= 50 ? t("胜率与收益占优", "Strong win & profit") :
    s.net > 0 ? t("总体盈利", "Net positive") :
    t("近期亏损，谨慎跟单", "Recent loss — caution");
  const text =
    t("胜率 ", "Win ") + num(win, 1) + "% · " + s.n + t("笔", " trades") +
    " · " + t("盈利 ", "Net ") + netStr + roiStr + ddStr + sampleNote;
  return { text, cls, verdict, win, net: s.net, dd: s.dd, n: s.n };
}
function entryApproach(q, m) {
  if (!q || !m || !(m.price > 0) || q.signal || q.expired || q.counterLevel != null || q.noPattern || q.block || !q.dir)
    return null;
  const level = q.preview?.level ?? q.level;
  if (!(level > 0)) return null;
  const delta = level - m.price, dist = Math.abs(delta);
  const near = dist <= level * 0.001;
  const imminent = dist <= level * 0.0005;
  let stage;
  if (q.preview?.ready && near) {
    stage = imminent ? 98 : 95;
  } else if (imminent) {
    stage = Math.min(99, 95 + Math.round((1 - dist / (level * 0.0005)) * 4));
  } else if (near) {
    stage = Math.min(94, 90 + Math.round((1 - (dist - level * 0.0005) / (level * 0.0005)) * 4));
  } else {
    stage = Math.min(89, Math.max(0, Math.round(100 - (10000 * dist) / m.price)));
  }
  if (stage < 75) return null;
  const dirLabel = q.dir > 0 ? t("做多", "long") : t("做空", "short");
  const status = stage >= 95
    ? t("即将触发（" + stage + "%）· 马上准备" + dirLabel, "Imminent (" + stage + "%) · Ready to " + dirLabel)
    : stage >= 90
      ? t("已入准备区 · 关注收盘确认" + dirLabel, "Ready zone · Watch close for " + dirLabel)
      : t("接近触发价 · 提前准备" + dirLabel, "Approaching · Prepare " + dirLabel);
  return { dir: q.dir, level, delta, dist, distPct: (dist / m.price) * 100, stage, near, imminent: stage >= 95, status };
}
function missedInfo(q, m) {
  if (!q?.signal || !m?.ready) return null;
  const now = Date.now();
  let reason = q.expiredReason || "";
  if (!reason) {
    if (q.reachedEdge != null) reason = "edge";
    else if (q.expired) reason = "drift";
    else if (typeof entryDeadline === "function" && now >= entryDeadline(q)) reason = "time";
    else {
      const rr = signalRR(q, m);
      if (rr !== null && rr < 1) reason = "rr";
    }
  }
  if (!reason) return null;
  const expiredAt = q.expiredAt || (reason === "time" && typeof entryDeadline === "function" ? entryDeadline(q) : now);
  if (!q.expiredAt) q.expiredAt = expiredAt;
  if (!q.expiredReason) q.expiredReason = reason;
  const age = now - expiredAt;
  if (age < 0 || age >= MISSED_LINGER_MS) return null;
  const opacity = +Math.max(0.22, 0.82 - 0.6 * (age / MISSED_LINGER_MS)).toFixed(2);
  const remainingSec = Math.max(0, Math.ceil((MISSED_LINGER_MS - age) / 1000));
  const label =
    reason === "rr" ? t("盈亏比不足 · 错过时机", "Low R:R · Missed") :
    reason === "edge" ? t("已触及目标边界 · 错过时机", "Target edge hit · Missed") :
    reason === "drift" ? t("价格已走远 · 错过时机", "Drifted away · Missed") :
    t("已超时 · 错过时机", "Expired · Missed");
  return { reason, expiredAt, age, opacity, remainingSec, label };
}
const valid = (q, m) => {
  if (!(!!q?.signal && m.ready && fresh(m) && current(m) && inWindow(q, m.price) && !q.expired)) return false;
  const rr = typeof signalRR === "function" ? signalRR(q, m) : null;
  return rr === null || rr >= 1;
};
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
function entryAction(q,m,levels,active){
  const d=q.dir,p=m.price;
  if(!levels||d*(p-levels.sl)<=0||d*(levels.tp-p)<=0)
    return '<strong class="entryInstruction">'+t("已越过保护位或目标，跳过本次入场。","Outside protective levels. Skip this entry.")+'</strong>';
  const risk=d*(p-levels.sl),reward=d*(levels.tp-p),rr=risk>0?reward/risk:0;
  const lowRR=rr<1;
  const dir=d>0?t("做多","long"):t("做空","short");
  const action=active?t("已有持仓，先管理当前订单，不重复开仓。","Manage the existing order before another entry."):
    lowRR?t("当前盈亏比低于 1:1（"+num(rr,2)+":1），已错过好位置，建议跳过。","Reward:risk below 1:1 ("+num(rr,2)+":1). Missed ideal entry — consider skipping."):
    q.experimental?t("试验信号，仅供模拟观察。","Experimental signal. Paper only."):
    t("现在有"+dir+"机会，策略提示立即"+dir+"。","Confirmed "+dir+" opportunity. Enter only inside the zone.");
  const split=q.mode==="split";
  const first=risk<Math.abs(levels.tp-p)?p+d*risk:(p+levels.tp)/2;
  return '<div class="entryCall'+(lowRR?' entryLowRR':'')+'" data-entry-end="'+q.end+'"><strong>'+action+'</strong>'+
    '<div class="entryQuotes">'+metric(t("现价","Last"),num(p))+metric(t("止损离场","Stop"),'<span class="down">'+num(levels.sl)+'</span>')+
    metric(q.mode==="supertrend"?t("参考目标","Reference"):t("止盈离场","Target"),'<span class="up">'+num(levels.tp)+'</span>')+
    metric(t("盈亏比","R:R"),'<span class="'+(lowRR?'down':'up')+'">'+num(rr,2)+' : 1</span>')+'</div>'+
    (levels.capped?'<small class="cappedNote">'+t("目标已受近 20 根边界封顶，非策略原始止盈。","Target capped by recent 20-bar boundary.")+'</small>':"")+
    (split?'<small>'+t("先到 "+num(first)+" 减仓 "+prefs().closePct+"%，余仓再看目标。","Trim "+prefs().closePct+"% at "+num(first)+", then track the rest.")+'</small>':"")+
    (q.mode==="supertrend"?'<small>'+t("趋势翻转时退出，参考目标不代表固定止盈。","Exit on a trend flip. Target for reference only.")+'</small>':"")+
    '<small>'+t("离开下方区间或超过有效时间就跳过。","Skip outside the zone or after expiry.")+'</small></div>';
}
function minuteBias(bars,minutes=10){
  if(bars.length<minutes)return null;
  const last=bars.at(-1).c,change=100*(last/bars.at(-minutes).o-1);
  const recent=last-bars.at(-Math.ceil(minutes/4)).o;
  return {change,dir:Math.abs(change)>=.05&&change*recent>0?Math.sign(change):0};
}
function minuteFeed(m){
  if(useOKX||!m.ready||!current(m)||!fresh(m))return null;
  const now=Date.now(),slot=Math.floor(now/60000)*60000;
  if(m.minuteEnd===slot)return m.minuteBars;
  if(!m.minuteBusy&&now-(m.minuteTry||0)>12000){
    const s=sym,old=m.minuteBars||[];
    const incremental=old.length>=240&&slot>m.minuteEnd&&slot-m.minuteEnd<=600000;
    m.minuteBusy=true;m.minuteTry=now;
    get("klines?symbol="+s+"&interval=1m&limit="+(incremental?12:242)).then(raw=>{
      const update=parseK(raw).filter(b=>b.t<slot);
      if(!completeBars(update,60000,10)||update.at(-1).t!==slot-60000)return;
      const bars=incremental?old.filter(b=>b.t<update[0].t).concat(update):update;
      if(!completeBars(bars,60000,10))return;
      m.minuteBars=bars.slice(-240);m.minuteEnd=slot;
      if(s===sym)scheduleMarketPaint();
    }).catch(()=>{}).finally(()=>m.minuteBusy=false);
  }
  return null;
}
function minuteOutlook(m){
  const bars=minuteFeed(m)||[];
  const cells=[5,10,15,60,240].map(n=>{
    const label=n<60?n+t("分钟","m"):n/60+t("小时","h");
    const bias=minuteBias(bars,n),dir=bias?.dir||0;
    const text=!bias?t("待更新","—"):dir>0?t("看涨","Bullish"):dir<0?t("看跌","Bearish"):t("震荡","Mixed");
    return '<div><small>'+label+'</small><strong class="'+(dir?tone(dir):"")+'">'+text+'</strong><span>'+(bias?pct(bias.change):"—")+'</span></div>';
  }).join("");
  return '<div class="trendWindows">'+cells+'</div><small class="trendHint">'+t("各周期涨跌幅 · 按已收盘分钟线滚动更新","Trailing returns · Closed 1m candles")+'</small>';
}
function retestWindow(q,bars,price,level){
  const [a,b]=bars.slice(-2),d=q.dir;
  if(a.t<q.end||!(level>0)||d*(a.c-level)<=0||d*(b.c-a.c)<=0||d*(price-level)<=0)return false;
  const tol=(q.baseId||q.id)==="short_aligned" ? .002 : .003;
  const touched=bars.slice(-4,-1).some(k=>k.t>=q.end&&(d>0?k.l<=level*(1+tol):k.h>=level*(1-tol)));
  return touched&&Math.abs(price-level)<Math.min(q.risk*.35,level*.003);
}
function quickRetest(m,q){
  if(q.signal||q.experimental||q.counterLevel!=null||q.block||m.context?.hot||!q.dir||
    !["mid_rsi","mid_aligned","mid_fixed15","short_aligned"].includes(q.baseId||q.id))return null;
  const bars=minuteFeed(m);
  if(!bars||bars.at(-1).t<q.end+60000)return null;
  const preview=previewRetest(m.data,q);
  if(!preview?.ready||!retestWindow(q,bars,m.price,preview.level))return null;
  const c=preview.candidate;
  if(!c||Math.abs(m.price-c.entry)>=driftLimit(c)||q.dir*(m.price-c.sl)<=0||q.dir*(c.tp-m.price)<=Math.abs(m.price-c.sl))return null;
  return c;
}
function watchHeadline(q,hit,quick,levels,active){
  if(hit||quick){
    if(!levels)return t("已错过入场","Skip entry");
    if(q.experimental)return t("试验信号","Trial only");
    return entrySide(q)+(active?t(" · 已持仓"," · Holding"):"");
  }
  if(q.signal||q.counterLevel!=null)return t("机会已过，等待下一次","Missed · Wait for next setup");
  return q.dir>0?t("等待做多机会","Waiting for a long"):q.dir<0?t("等待做空机会","Waiting for a short"):t("等待方向明确","Waiting for direction");
}
function otherEntries(m){
  const others=m.rows.filter(q=>q.id!==selected[sym]&&!q.experimental&&(valid(q,m)||quickRetest(m,q)));
  const prep=m.rows.filter(q=>q.id!==selected[sym]&&!q.experimental&&!valid(q,m)&&!quickRetest(m,q)&&entryApproach(q,m));
  const missed=m.rows.filter(q=>q.id!==selected[sym]&&!q.experimental&&!valid(q,m)&&missedInfo(q,m));
  if(!others.length&&!prep.length&&!missed.length)return "";
  const stats=periodStats(m,7);
  const liveHtml=others.length?'<div class="otherLive"><b>'+t("其他可入场策略","Other entries")+' · '+others.length+'</b>'+others.map(q=>{
    const s=stats?.[q.id],confirmed=valid(q,m);
    const rr=confirmed?signalRR(q,m):null;
    const until=confirmed?time(entryDeadline(q))+t(" 前有效"," expiry"):t("盘中 · 每分钟复核","Intrabar · Check each minute");
    return '<button data-do="rule" data-id="'+q.id+'"><strong class="'+tone(q.dir)+'">'+entrySide(q)+'</strong><span>'+name(q)+' · '+exitLabel(q)+(rr!=null?' · R:R '+num(rr,2)+':1':'')+'<small>'+strategyIntro(q)+'</small><small>'+t("原策略近 7 天胜率 ","Rule 7d win ")+(s?.n?num(100*s.w/s.n,1)+"% · "+s.n+t(" 笔"," trades")+(s.n<5?t(" · 样本少"," · Few trades"):""):t("暂无样本","No sample"))+' · '+until+'</small></span></button>';
  }).join("")+'</div>':"";
  const prepHtml=prep.length?'<div class="otherLive otherPrep"><b>'+t("提前准备 · 接近触发","Preparing · Approaching")+' · '+prep.length+'</b>'+prep.sort((a,b)=>(entryApproach(b,m)?.stage||0)-(entryApproach(a,m)?.stage||0)).slice(0,4).map(q=>{
    const a=entryApproach(q,m);
    const st=formatStratStats(stats?.[q.id]);
    const dirLabel=q.dir>0?t("准备做多","Prep long"):t("准备做空","Prep short");
    return '<button class="prepItem'+(a.stage>=95?' signalImminent':'')+'" data-do="rule" data-id="'+q.id+'"><strong class="prepBadge '+(a.stage>=95?'prepHot ':'')+tone(q.dir)+'">'+dirLabel+' '+a.stage+'%</strong><span>'+name(q)+' · '+q.tf+'<small>'+t("到达 "+num(a.level)+" 附近触发（还差 "+num(a.dist)+"）","Trigger near "+num(a.level)+" ("+num(a.dist)+" away)")+'</small><small class="prepPerf '+st.cls+'">'+t("7天 ","7d ")+st.text+(st.verdict?' · '+st.verdict:'')+'</small><span class="miniProgress" aria-hidden="true"><i class="miniProgressFill'+(a.stage>=95?' hot':'')+'" style="width:'+a.stage+'%"></i></span></span></button>';
  }).join("")+'</div>':"";
  const missedHtml=missed.length?'<div class="otherLive otherMissed"><b>'+t("已错过时机 · 即将消失","Missed · Fading out")+' · '+missed.length+'</b>'+missed.slice(0,4).map(q=>{
    const info=missedInfo(q,m);
    return '<button class="missedItem" style="opacity:'+info.opacity+'" data-do="rule" data-id="'+q.id+'"><strong class="missedBadge">'+t("错过时机","Missed")+'</strong><span>'+name(q)+' · '+q.tf+'<small>'+info.label+' · '+info.remainingSec+'s</small></span></button>';
  }).join("")+'</div>':"";
  return liveHtml+prepHtml+missedHtml;
}
function decision(m, active) {
  const q = m.rows.find((q) => q.id === selected[sym]) || m.rows[0],
    hit=valid(q,m),quick=!hit&&quickRetest(m,q),early=!hit&&!quick&&earlyPlan(m,q),
    levels=(hit||quick)&&styleLevels(styleFor(),referenceLevels(m.data[q.tf].bars.slice(0,-1),m.price,m.price,q.dir,quick||q),m.price,q.dir);
  return `${stylePicker()}<div class="eyebrow">${icon("pulse")}${t("入场监测","Entry monitor")} · ${short(sym)}</div><div class="lead"><div class="hero ${hit||quick?tone(q.dir):""}">${watchHeadline(q,hit,quick,levels,active)}</div><p>${name(q)} · ${quick?t("盘中机会 · 两根分钟线确认，原策略尚未收盘","Intrabar · Two 1m closes, strategy bar still open"):hit?t("策略已确认","Confirmed"):entryNote(q,m)?.title||t("尚无有效信号","No active signal")}</p></div>
 ${hit?entryAction(q,m,levels,active):quick&&levels?'<strong class="entryInstruction">'+(active?t("已有持仓，不重复开仓","Manage existing position"):t("盘中参考，失守均线即取消","Intrabar only. Invalid on EMA loss"))+'</strong><div class="entryQuotes">'+metric(t("现价","Last"),num(m.price))+metric(t("止损","Stop"),num(levels.sl))+metric(t("止盈","Target"),num(levels.tp))+'</div>':""}
 <div class="row strip"><div><small>${hit ? t("信号收盘价", "Signal close") : t("观察价", "Watch level")}</small><b>${num(hit ? q.entry : q.preview?.level ?? q.level)}</b></div><div style="text-align:right"><small>${t("策略方向", "Strategy bias")}</small><b class="${tone(q.dir)}">${side(q.dir)}</b></div></div>
 <div class="details">${detail(t("当前策略", "Strategy"), `<button class="text" data-do="rule" data-id="${q.id}">${name(q)}${icon("right")}</button>`)}
 ${detail(t("退出方式", "Exit method"), exitLabel(q))}
 ${early ? detail(t("提前止损 / 止盈","Early SL / TP"),num(early.sl)+" / "+num(early.tp)) : ""}
 ${entryDistance(q,m,!!((hit||quick)&&levels&&!q.experimental))}
 ${hit ? detail(t("入场区间","Entry zone"),num(q.entry-driftLimit(q))+" – "+num(q.entry+driftLimit(q)))+detail(t("最晚有效至","Expires by"),time(entryDeadline(q))) : quick ? detail(t("失效参考线","Invalidation"),num(quick.level)) : detail(q.tf+t(" 策略收盘", " strategy close"), time(q.end + intervals[q.tf]) + ' · <span id="timer"></span>')}</div>
 ${early?button("earlyPlan",q.id,t("提前试算 · 未确认","Early preview only"),"outline"):""}${otherEntries(m)}${aiReviewButton()}<div class="bottom two">${button("lab", 0, t("切换策略", "Rankings"))}${button("plan", q.id, hit ? t("开仓计划", "Entry plan") : quick?t("盘中试算","Preview plan"):t("仅模拟试算","Simulation only"), hit ? "primary" : "outline")}</div>`;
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
      )}</div></div><div class="inline priceRow"><span class="price"></span><span id="delta"></span><small>24h</small></div>${ref?"":minuteOutlook(m)}<div id="plot"></div><div class="metrics">${metric(t("近 24h 高", "24h high"), num(m.day?.[0] ?? Math.max(...bars.map((k) => k.h))))}${metric(t("近 24h 低", "24h low"), num(m.day?.[1] ?? Math.min(...bars.map((k) => k.l))))}${metric(t("成交量", "Volume") + " · " + short(sym), num(m.day?.[2] ?? bars.reduce((s, k) => s + k.v, 0), 0))}</div>${m.ready && fresh(m) ? backdrop(m) : ""}`,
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
    `${levelsPanel(m,o)}<form><div class="two"><label>${t("方向", "Direction")}<select name="dir"><option value="LONG">${side(1)}</option><option value="SHORT" ${dir === "SHORT" ? "selected" : ""}>${side(-1)}</option></select></label>${field("lev", t("杠杆倍数", "Leverage"), o?.unlevered?0:o?.lev ?? 20)}</div>
 <div class="gear"><input type="range" min="0" max="150" step="1" id="gear" aria-label="Leverage">
 <div>${[0,5,10,20,50,100,150].map(n=>'<button type="button" data-gear="'+n+'">'+n+'×</button>').join("")}</div></div>
 <small>${t("0 表示不加杠杆，按 1× 记账。仅本地登记，不修改交易所杠杆。","0 means unleveraged (1×). Local tracking only.")}</small>
 ${field("entry", t("实际入场价", "Entry price"), entry)}
 ${!o?'<button type="button" id="quote">'+t("取最新市价","Use latest price")+'</button><label>'+t("自定义数量（选填，自动换算保证金）","Quantity (optional, converts to margin)")+' · '+short(sym)+'<input name="customQty" type="number" step="any" min="0.00000001"></label>':""}
 ${q?.id?`<small id="planLive" data-id="${q.id}" data-end="${q.end}">${t("仅登记实际成交，原信号最晚至 ","Record fills only. Signal expiry ")}${time(q.deadline)}</small>`:""}
 <div class="two">${marginField(o)}${tierField(o)}</div><div class="two">${field("sl", t("止损", "Stop"), o?.sl ?? q?.sl.toFixed(2))}${field("tp", t("目标价", "Target"), o?.tp2 ?? q?.tp.toFixed(2))}</div>
 ${!o?'<details><summary>'+t("补录已移动止损的持仓","Import a position with adjusted stop")+'</summary><label>'+t("开仓时的原始止损（用于计算初始风险）","Original stop for initial risk")+'<input type="number" name="initialStop" min="0.00000001" step="any"></label></details>':""}
 <label>${t("分批止盈参考价（选填，默认 1R 或目标中点）", "TP1 reference (optional, defaults to 1R or midpoint)")}<input type="number" name="first" step="any" min="0.00000001" value="${o?.first ?? ""}"></label>
 <button type="button" id="calc" class="outline">${t("用 "+(q?.tf||setup(m)?.tf||"1h")+" 结构和波动估算止损止盈", "Estimate levels from swings and ATR · "+(q?.tf||setup(m)?.tf||"1h")+" ATR")}</button>
 ${q?.id && q.id !== selected[sym] ? "<small>" + t("保存将同步切换该币种的监测策略，保留已有止损和目标。", "Saving also switches the pair strategy. Existing levels stay unchanged.") + "</small>" : ""}<div id="initial"></div><small>${t("仅在本页面运行且行情可用时提醒。请自行在交易所设置止损。", "Alerts require a running page and live data. Set stops on the exchange.")}</small><div id="err" class="down" role="alert"></div>${submit(t("保存并盯盘", "Save and monitor"))}</form>`,
  );
  const f = $("form").elements;
  Object.assign(f.lev,{min:"0",max:"150",step:"1"});
  const slider=$("#gear");
  slider.value=f.lev.value;
  const gear=n=>{f.lev.value=n;f.lev.dispatchEvent(new Event("input",{bubbles:true}))};
  slider.oninput=()=>gear(slider.value);
  document.querySelectorAll("[data-gear]").forEach(el=>el.onclick=()=>gear(el.dataset.gear));
  f.lev.oninput=()=>slider.value=f.lev.value;
  if (o) {
    for (const k of ["dir", "entry", "sl", "tp"]) f[k].disabled = true;
    $("#calc").hidden = true;
    $("#initial").textContent = t(
      "可修改仓位标签、杠杆及分批参考价。补录金额请填开仓与历次加仓的保证金合计，不扣除减仓。",
      "For older orders enter cumulative opening and add-on margin before reductions.",
    );
  } else {
    let custom=false;
    $("#quote").onclick=()=>{
      if(!fresh(m)||!current(m))return $("#err").textContent=message(m);
      f.entry.value=m.price;
      f.entry.dispatchEvent(new Event("input",{bubbles:true}));
    };
    $("form").oninput = ({target})=>{
      if(target===f.stake)f.customQty.value="";
      if(+f.customQty.value>0)f.stake.value=+f.customQty.value*+f.entry.value/(+f.lev.value||1);
      if(target===f.sl||target===f.tp)custom=true;
      if(!custom&&(target===f.entry||target===f.dir)){
        f.sl.value=f.tp.value="";
        if(+f.entry.value>0)$("#calc").click();
      }
      entryPreview();
    };
    entryPreview();
  }
  $("#calc").onclick = () => {
    if (!market[sym]?.ready || !fresh(market[sym]))
      return ($("#err").textContent = message(market[sym]));
    const e = +f.entry.value,
      d = f.dir.value === "LONG" ? 1 : -1,
      row=setup(m),
      anchor=q?.id && q.dir===d && valid(q,m) ? q : !flexOn(sym) && row?.dir===d && valid(row,m) ? row : null,
      bars=m.data[q?.tf||row?.tf||"1h"].bars.slice(0,-1),
      levels=current(m) && styleLevels(styleFor(),referenceLevels(bars,m.price,e,d,anchor),e,d);
    if (!levels) return $("#err").textContent=t("现价或成交价已越过参考边界，请核对实际止损和目标，不自动外推。","Outside reference levels. Check actual stop and target.");
    if (e > 0) {
      f.sl.value = levels.sl;
      f.tp.value = levels.tp;
      $("#err").textContent = "";
      entryPreview();
    }
  };
  if(!o&&!q&&entry&&m.ready&&current(m))$("#calc").click();
  $("form").onsubmit = (e) => {
    e.preventDefault();
    const entry = +f.entry.value,
      sl = +f.sl.value,
      tp2 = +f.tp.value,
      lev = +f.lev.value || 1,
      dir = f.dir.value,
      d = dir === "LONG" ? 1 : -1;
    if (
      +f.lev.value < 0 ||
      lev > 150 ||
      !Number.isInteger(lev) ||
      (tp2 - entry) * d <= 0 ||
      (tp2 - sl) * d <= 0 ||
      (!o && (entry - (+f.initialStop.value || sl)) * d <= 0)
    )
      return ($("#err").textContent = t(
        "请检查止损和目标方向。已移保本请补填原始止损，杠杆为 0–150 的整数",
        "Check stop and target direction. Leverage must be 0–150.",
      ));
    const origSl = o && o.entry === entry && o.dir === dir ? o.origSl : (+f.initialStop.value || sl),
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
      style:o?styleFor(o):styleFor(),
      lev, unlevered:+f.lev.value===0,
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
    if (q?.id && q.dir===d && m.rows?.some(row=>row.id===q.id && row.end===q.end && valid(row,m) && inWindow(row,entry)) && (selected[sym] !== q.id || q.mode)) {
      save("pulse_flex_"+sym,false);
      applyExit(q.id,q.mode);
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
    `${levelsPanel(m,o)}<form>${mainHit(o) ? "<small>" + hitText(mainHit(o)) + " · " + num(mainHit(o).level) + "</small>" : ""}${field("exitPrice", t("平仓价（预填仅供参考，请核对成交）", "Exit price (verify fill)"), fresh(m) ? m.price : mainHit(o)?.level ?? "")}<label>${t("平仓原因", "Reason")}<select name="reason">${["manual", "target", "stop"].map((k, i) => '<option value="' + k + '" ' + (mainHit(o)?.kind === k ? "selected" : "") + ">" + [t("手动平仓", "Manual"), t("止盈成交", "Take profit"), t("止损成交", "Stopped")][i] + "</option>").join("")}</select></label><small>${t("将移入复盘记录，不会在交易所平仓。", "Moves to journal without placing a trade.")}</small>${submit(t("确认已平仓", "Confirm full exit"))}</form>`,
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
    s = periodStats(m, days)?.[q.id]?.variants?.[q.mode];
  modal(
    q.original ? (zh ? q.original.zh : q.original.en) : name(q),
    `<div class="strip details"><div id="liveRule" data-key="${q.id}" data-end="${q.end}" data-pair="${sym}">${liveRuleStatus(q,m)}</div><p>${strategyIntro(q)}</p></div>
 ${modeEditor(q)}
 <details class="explain"><summary>${t("具体条件、失效时间和风险","Conditions, expiry and risk")}</summary>
 <p>${q.rule[zh ? 0 : 1]}</p>${detail(t("参考位", "Reference"), num(q.level))}${regimeNote(m,q)}
 <small>${riskRule(q)}${t("收盘确认，止损在最近 3 根极值外 0.2%。偏离达 0.35R 或 0.5% 即失效。15m、1h、4h 信号分别保留 3、10、15 分钟。", "Confirm on close. Stop 0.2% beyond three-bar extreme. Expires at 0.35R or 0.5% drift, or after 3/10/15 min for 15m/1h/4h.")}</small>
 </details><h3>${days}${t(" 天模拟", "-day simulation")}</h3><div class="metrics">${metric(t("已结束", "Closed"), s?.n || 0)}${metric(t("胜率", "Win rate"), s?.n ? pct((100 * s.w) / s.n).replace("+", "") : "—")}${metric(t("净 R", "Net R"), s?.n ? num(s.net) : "—")}</div>
 <small>${t("双边合计成本 0.1%，不含滑点。历史模拟不代表未来表现。", "0.1% round trip, no slippage. Past simulations do not predict returns.")}</small>
 ${tradeBreakdown(s)}
 ${button("plan", q.id+"|"+q.mode, t("试算入场、杠杆与仓位", "Plan entry, leverage and size"))}
 <button class="primary" data-do="choose" data-mode="${q.mode}" data-id="${q.id}">${orders.some((o) => o.sym === sym) ? t("切换该币种策略，保留止损和目标", "Switch for pair, keep stops and targets") : t("用此策略盯盘", "Monitor this strategy")}</button>`,
  );
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-do]");
  if (!b) return;
  const { do: k, id } = b.dataset,
    m = market[sym];
  if(k==="style"){
    const [scope,value]=id.split("|");
    if(!["base","bold","careful","mix"].includes(value))return;
    if(scope==="new")save("pulse_style_"+sym,JSON.stringify(value));
    else{
      const o=orders[+scope];
      if(!o||o!==currentOrder())return;
      o.style=value;
      save("vp_pinned_orders",orders);
    }
    render();return;
  }
  if(k==="earlyPlan"){
    const q=setup(m),v=q?.id===id&&earlyPlan(m,q);
    if(!v)return toast(t("提前条件已失效，请重新观察。","Early setup expired."));
    edit(-1,v);
    const label=document.createElement("p");
    label.className="earlySetup";
    label.textContent=t("未收盘的提前计划，仅登记实际成交。不会自动下单。","Unconfirmed early setup. Record actual fills only.");
    $("form").prepend(label);
    return;
  }
  if(k==="autoAssist"){assist.enabled=!assist.enabled;assist.key="";assist.msg="";render();return;}
  if(k==="flex"){save("pulse_flex_"+sym,!flexOn(sym));render();return;}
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
  if (k === "variant" || k === "exitMode") return setExit(id);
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
  if (k === "plan") return openPlan(...id.split("|"));
  if (k === "add") return edit();
  if (k === "edit") return edit(+id);
  if (k === "end") return finish(+id);
  if (k === "reload") {
    market[sym].retryAt=0;
    quote(sym);
    return sync(sym);
  }
  if (k === "jumpSignal") {
    const targetSym = b.dataset.sym, targetId = b.dataset.id, openMode = b.dataset.open;
    if (b.dataset.popup) dismissSignalPopup(b.dataset.popup);
    if (targetSym && coins.includes(targetSym)) sym = targetSym;
    if (targetId && market[sym]?.rows?.some((q) => q.id === targetId)) {
      selected[sym] = targetId;
      save("pulse_selected", selected);
      chartKey = "";
    }
    if ($("dialog")?.open) $("dialog").close();
    page = "home";
    render();
    window.scrollTo(0, 0);
    if (openMode === "plan" && targetId) openPlan(targetId);
    return;
  }
  if (k === "dismissPopup") return dismissSignalPopup(id);
  if (k === "enableDesktop") {
    if (typeof Notification !== "undefined") {
      Notification.requestPermission().then((perm) => {
        desktop = perm === "granted";
        save("pulse_desktop", desktop);
        toast(desktop ? t("已开启浏览器后台弹窗提醒", "Desktop notifications enabled") : t("浏览器未授权通知权限", "Notification permission not granted"));
        renderSignalPopups();
      }).catch(() => {});
    }
    return;
  }
  if (k === "rule") return rule(m.rows.find((q) => q.id === id));
  if (k === "choose") {
    save("pulse_flex_"+sym,false);
    applyExit(id,b.dataset.mode);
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
    if(!q || !(a.approach95 ? m.ready && fresh(m) && current(m) && (entryApproach(q,m)?.stage||0)>=95 : a.preview ? m.ready && fresh(m) && current(m) && q.preview?.ready : valid(q,m)))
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
      : (a.approach95
          ? t("即将触发（" + (a.stage || 95) + "%）· ", "Imminent (" + (a.stage || 95) + "%) · ")
          : a.preview
            ? t("盘中满足，尚未收盘 · ", "Provisional only · ")
            : t("入场信号 · ", "Entry signal · ")) +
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
const popupSeen = new Map();
let activePopups = [];
function collectActionableSummary() {
  const liveList = [], prep95List = [];
  if (typeof coins === "undefined" || typeof market === "undefined") return { liveList, prep95List };
  for (const s of coins) {
    const m = market[s];
    if (!m?.ready || !fresh(m) || !current(m)) continue;
    const stats = typeof periodStats === "function" ? periodStats(m, 7) : null;
    for (const q of m.rows || []) {
      if (q.experimental) continue;
      if (valid(q, m)) {
        liveList.push({ sym: s, q, m, rr: signalRR(q, m), stats: stats?.[q.id] });
      } else {
        const a = entryApproach(q, m);
        if (a && a.stage >= 95) prep95List.push({ sym: s, q, m, approach: a, stats: stats?.[q.id] });
      }
    }
  }
  const byScore = (a, b) =>
    (typeof compositeScore === "function" ? compositeScore(b.stats) - compositeScore(a.stats) : 0);
  liveList.sort(byScore);
  prep95List.sort((a, b) => b.approach.stage - a.approach.stage || byScore(a, b));
  return { liveList, prep95List };
}
function updateTabTitle() {
  if (typeof document === "undefined") return;
  const { liveList, prep95List } = collectActionableSummary();
  const base = t("合约小雷达", "Contract Radar");
  if (!liveList.length && !prep95List.length) {
    if (document.title !== base) document.title = base;
    return;
  }
  const parts = [];
  if (liveList.length) parts.push(t("可做单 " + liveList.length, liveList.length + " Live"));
  if (prep95List.length) parts.push(t("95%准备 " + prep95List.length, prep95List.length + " Ready"));
  document.title = "【" + parts.join(" · ") + "】" + base;
}
function dismissSignalPopup(uid) {
  const idx = activePopups.findIndex((p) => p.uid === uid);
  if (idx >= 0) {
    clearTimeout(activePopups[idx].timer);
    activePopups.splice(idx, 1);
    renderSignalPopups();
  }
}
function renderSignalPopups() {
  if (typeof document === "undefined") return;
  const box = document.getElementById("signalPopups");
  if (!box) return;
  const askDesktop = typeof Notification !== "undefined" && Notification.permission === "default";
  box.innerHTML = activePopups.map((p) => {
    const dirLabel = p.dir > 0 ? t("做多", "Long") : t("做空", "Short");
    const head = p.kind === "live"
      ? "⚡ " + t("现在可" + dirLabel + " · " + short(p.sym), "Actionable " + dirLabel + " · " + short(p.sym)) + (p.extraCount ? t(" 等 " + (p.extraCount + 1) + " 个策略", " +" + p.extraCount + " more") : "")
      : "🔥 " + t("接近 " + p.stage + "% 马上可" + dirLabel + " · " + short(p.sym), p.stage + "% Imminent " + dirLabel + " · " + short(p.sym));
    const st = formatStratStats(p.stats);
    const liveSummary = p.liveSummary?.length
      ? '<div class="signalPopupSummary"><strong>' + t("当前可直接做单（" + p.liveSummary.length + "）", "Actionable right now (" + p.liveSummary.length + ")") + '</strong>' +
        p.liveSummary.slice(0, 4).map((x) => {
          const xs = formatStratStats(x.stats);
          return '<span>' + short(x.sym) + ' · ' + name(x.q) + ' (<b class="' + tone(x.q.dir) + '">' + (x.q.dir > 0 ? t("多", "L") : t("空", "S")) + '</b>' + (x.rr != null ? ' · R:R ' + num(x.rr, 2) + ':1' : '') + ') · ' + xs.text + '</span>';
        }).join("") + '</div>'
      : "";
    const prepSummary = p.kind === "live" && p.prepSummary?.length
      ? '<div class="signalPopupSummary"><strong>' + t("95%+ 即将触发（" + p.prepSummary.length + "）", "95%+ Imminent (" + p.prepSummary.length + ")") + '</strong>' +
        p.prepSummary.slice(0, 2).map((x) => '<span>' + short(x.sym) + ' · ' + name(x.q) + ' (' + x.approach.stage + '% · ' + (x.q.dir > 0 ? t("准备多", "Prep L") : t("准备空", "Prep S")) + ')</span>').join("") + '</div>'
      : "";
    return '<div class="signalPopup' + (p.kind === "live" ? " isLive" : "") + (p.dir < 0 ? " isShort" : "") + '">' +
      '<div class="signalPopupHead"><span class="' + tone(p.dir) + '">' + head + '</span><button class="signalPopupClose" data-do="dismissPopup" data-id="' + p.uid + '" aria-label="' + t("关闭", "Close") + '">×</button></div>' +
      '<div class="signalPopupBody">' +
      '<div><strong>' + name(p.q) + '</strong> · ' + p.q.tf + (p.rr != null ? ' · <span class="rrChip">R:R ' + num(p.rr, 2) + ':1</span>' : '') + '</div>' +
      '<div class="signalPopupMeta">' +
        (p.kind === "approach95"
          ? '<span>' + t("现价 ", "Last ") + num(p.price) + '</span><span>' + t("触发价 ", "Trigger ") + num(p.level) + '</span>'
          : '<span>' + t("现价 ", "Last ") + num(p.price) + '</span>' + (p.sl ? '<span>' + t("止损 ", "SL ") + num(p.sl) + '</span>' : '') + (p.tp ? '<span>' + t("止盈 ", "TP ") + num(p.tp) + '</span>' : '')) +
      '</div>' +
      '<div class="prepPerf ' + st.cls + '">' + t("近7天 ", "7d ") + st.text + (st.verdict ? ' · ' + st.verdict : '') + '</div>' +
      liveSummary + prepSummary +
      '</div>' +
      '<div class="signalPopupActions">' +
        '<button class="primary" data-do="jumpSignal" data-sym="' + p.sym + '" data-id="' + p.q.id + '" data-open="' + (p.kind === "live" ? "plan" : "view") + '" data-popup="' + p.uid + '">' +
          (p.kind === "live" ? t("查看开仓计划", "Open entry plan") : t("切换过去准备", "Switch & prepare")) +
        '</button>' +
        (askDesktop ? '<button class="outline" data-do="enableDesktop">' + t("开启后台提醒", "Enable desktop alerts") + '</button>' : '') +
      '</div></div>';
  }).join("");
}
function pushSignalPopup(payload) {
  const uid = payload.kind + "_" + payload.sym + "_" + payload.q.id + "_" + payload.q.end;
  if (popupSeen.has(uid)) return false;
  popupSeen.set(uid, Date.now());
  if (popupSeen.size > 120) {
    const oldest = popupSeen.keys().next().value;
    popupSeen.delete(oldest);
  }
  const summary = collectActionableSummary();
  const entry = {
    ...payload,
    uid,
    liveSummary: summary.liveList,
    prepSummary: summary.prep95List,
    timer: setTimeout(() => dismissSignalPopup(uid), 25000),
  };
  activePopups.unshift(entry);
  while (activePopups.length > 3) {
    const removed = activePopups.pop();
    clearTimeout(removed.timer);
  }
  renderSignalPopups();
  if (typeof beep === "function") beep();
  const canSystemNotify =
    typeof Notification !== "undefined" &&
    Notification.permission === "granted" &&
    (typeof read !== "function" || read("pulse_desktop", true) !== false);
  if (canSystemNotify && typeof document !== "undefined" && document.hidden) {
    try {
      const dirLabel = payload.dir > 0 ? t("做多", "Long") : t("做空", "Short");
      const st = formatStratStats(payload.stats);
      const title = payload.kind === "live"
        ? t("【可" + dirLabel + "】" + short(payload.sym) + " · " + name(payload.q), "[" + dirLabel + " NOW] " + short(payload.sym) + " · " + name(payload.q))
        : t("【" + payload.stage + "% 即将" + dirLabel + "】" + short(payload.sym) + " · " + name(payload.q), "[" + payload.stage + "% Ready] " + short(payload.sym) + " · " + name(payload.q));
      const extraLive = summary.liveList.length
        ? "\n" + t("当前共 " + summary.liveList.length + " 个策略可直接入场：" + summary.liveList.slice(0, 3).map((x) => short(x.sym) + " " + name(x.q)).join("、"),
            summary.liveList.length + " actionable now: " + summary.liveList.slice(0, 3).map((x) => short(x.sym) + " " + name(x.q)).join(", "))
        : "";
      const body =
        (payload.kind === "approach95"
          ? t("现价 " + num(payload.price) + " → 触发价 " + num(payload.level), "Last " + num(payload.price) + " → Trigger " + num(payload.level))
          : t("现价 " + num(payload.price) + (payload.rr != null ? " · 盈亏比 " + num(payload.rr, 2) + ":1" : ""), "Last " + num(payload.price) + (payload.rr != null ? " · R:R " + num(payload.rr, 2) + ":1" : ""))) +
        "\n" + st.text + extraLive;
      const n = new Notification(title, { body, requireInteraction: payload.kind === "live" });
      n.onclick = () => {
        window.focus();
        sym = payload.sym;
        selected[sym] = payload.q.id;
        save("pulse_selected", selected);
        page = "home";
        if ($("dialog")?.open) $("dialog").close();
        render();
        n.close();
      };
    } catch {}
  }
  return true;
}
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
  const stats = typeof periodStats === "function" ? periodStats(m, 7) : null;
  const newLive = [], newPrep95 = [];
  for (const q of m.rows) {
    refreshEntry(q,m);
    q.preview=q.id===selected[s]?previewRetest(m.data,q):null;
    if(q.preview?.ready && !alerts.some(a=>a.preview && a.sym===s && a.id===q.id && a.end===q.end))
      notify({sym:s,id:q.id,price:m.price,end:q.end,preview:true,dir:q.dir,zh:q.zh,en:q.en});
    if (q.experimental) continue;
    if (valid(q, m)) {
      const key = "live_" + s + "_" + q.id + "_" + q.end;
      if (!popupSeen.has(key)) newLive.push(q);
    } else {
      const a = entryApproach(q, m);
      if (a && a.stage >= 95) {
        const key = "approach95_" + s + "_" + q.id + "_" + q.end;
        if (!popupSeen.has(key)) newPrep95.push({ q, approach: a });
      }
    }
  }
  if (newLive.length) {
    newLive.sort((a, b) => (typeof compositeScore === "function" ? compositeScore(stats?.[b.id]) - compositeScore(stats?.[a.id]) : 0));
    const lead = newLive[0];
    const lv = signalLevels(lead, m);
    for (const extra of newLive.slice(1)) popupSeen.set("live_" + s + "_" + extra.id + "_" + extra.end, Date.now());
    pushSignalPopup({
      kind: "live",
      sym: s,
      q: lead,
      dir: lead.dir,
      price: m.price,
      sl: lv?.sl,
      tp: lv?.tp,
      rr: signalRR(lead, m),
      stats: stats?.[lead.id],
      extraCount: newLive.length - 1,
    });
  }
  if (newPrep95.length) {
    newPrep95.sort((a, b) => b.approach.stage - a.approach.stage || (typeof compositeScore === "function" ? compositeScore(stats?.[b.q.id]) - compositeScore(stats?.[a.q.id]) : 0));
    const top = newPrep95[0];
    for (const extra of newPrep95.slice(1)) popupSeen.set("approach95_" + s + "_" + extra.q.id + "_" + extra.q.end, Date.now());
    pushSignalPopup({
      kind: "approach95",
      sym: s,
      q: top.q,
      dir: top.q.dir,
      price: m.price,
      level: top.approach.level,
      stage: top.approach.stage,
      stats: stats?.[top.q.id],
    });
    if (!alerts.some((a) => a.approach95 && a.sym === s && a.id === top.q.id && a.end === top.q.end)) {
      alerts.unshift({ sym: s, id: top.q.id, price: m.price, end: top.q.end, approach95: true, stage: top.approach.stage, dir: top.q.dir, zh: top.q.zh, en: top.q.en, at: Date.now() });
      alerts.length = Math.min(alerts.length, 30);
      save("perps_alerts", alerts);
      unread = true;
    }
  }
  const q = m.rows.find((q) => q.id === selected[s]);
  if (
    q &&
    valid(q, m) &&
    !alerts.some((a) => !a.preview && !a.approach95 && a.sym === s && a.id === q.id && a.end === q.end)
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
  updateTabTitle();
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
  const call=$("[data-entry-end]");
  if(call?.dataset?.entryEnd&&page==="home"&&q&&(!valid(q,market[sym])||q.end!==+call.dataset.entryEnd))render();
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

function entryDistance(q,m,ready=false){
  const level=q.preview?.level??q.level;
  if(ready)return '<div class="route">'+detail(t("入场条件已满足","Entry ready"),num(m.price)+" USDT")+progressWidget(t("入场进度","Entry progress"),100,"entryLevel",[90])+'</div>';
  const missed=typeof missedInfo==="function"&&missedInfo(q,m);
  if(missed){
    const pctLeft=Math.max(0,Math.round(100*(1-missed.age/180000)));
    return '<div class="route missedBanner" style="opacity:'+missed.opacity+'">'+
      detail(t("错过时机","Missed"),missed.label)+
      progressWidget(t("信号消退倒计时","Signal fade-out"),pctLeft,"entryLevel")+
      '<small>'+t("约 "+missed.remainingSec+" 秒后自动隐藏，等待下一次机会","Auto-hides in "+missed.remainingSec+"s · Wait for next setup")+'</small></div>';
  }
  if(!(level>0))return "";
  const note=entryNote(q,m);
  if(q.signal||q.counterLevel!=null||q.noPattern||q.block||q.dir===0)
    return note?'<div class="route"><b>'+note.text+'</b></div>':"";
  const delta=level-m.price,dist=Math.abs(delta);
  const near=dist<=level*.001;
  const pre=level-Math.sign(delta)*level*.001;
  const stage=q.preview?.ready&&near?95:near?90:Math.min(89,Math.max(0,Math.round(100-10000*dist/m.price)));
  const dirLabel=q.dir>0?t("做多","long"):q.dir<0?t("做空","short"):"";
  const status=near
    ?t("已进预警区"+(dirLabel?" · 准备"+dirLabel:""),"Near level"+(dirLabel?" · Prep "+dirLabel:""))
    :stage>=75
      ?t("接近触发价"+(dirLabel?" · 提前准备"+dirLabel:"")+"（到 "+num(level)+" 确认）","Approaching"+(dirLabel?" · Prepare "+dirLabel:"")+" (trigger "+num(level)+")")
      :t("预警价 ","Alert at ")+num(pre);
  const perfHtml=(()=>{
    if(stage<75||!q.id||!m?.data||typeof periodStats!=="function"||typeof formatStratStats!=="function")return "";
    const st=formatStratStats(periodStats(m,7)?.[q.id]);
    return '<small class="prepPerf '+st.cls+'">'+t("近7天表现：","7d stats: ")+st.text+(st.verdict?" · "+st.verdict:"")+'</small>';
  })();
  return '<div class="route">'+detail(t("距观察价","To watch level"),
    (delta>0?t("上方 ","Rise "):delta<0?t("下方 ","Fall "):"")+num(dist)+" USDT")+
    progressWidget(t("入场进度","Entry progress"),stage,"entryLevel",[75,90])+
    '<b>'+status+'</b>'+perfHtml+'<small>'+t("75% 提前准备 · 90% 预警 · 95% 全站弹窗 · 100% 确认"+(dirLabel||"入场"),"75% prepare · 90% alert · 95% popup · 100% confirm"+(dirLabel?" "+dirLabel:""))+'</small>'+
    (q.preview?.ready?t("盘中还需两根分钟线站稳、价格与盈亏比合格。","Check two 1m closes, price and reward/risk."):note?.text||"")+'</div>';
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
  return q.dir>0?t("现在可做多","Long now"):t("现在可做空","Short now");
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
      if(!q.expired){q.expired=true;q.expiredAt=Date.now();q.expiredReason="edge";}
      q.reachedEdge=d*edge;
    }
  }
  if (q.signal && Math.max(live.h-q.entry,q.entry-live.l,Math.abs(m.price-q.entry))>=driftLimit(q)) {
    if(!q.expired){q.expired=true;q.expiredAt=Date.now();q.expiredReason="drift";}
  }
  if (q.signal && !q.expired && typeof signalRR === "function") {
    const rr=signalRR(q,m);
    if(rr!==null && rr<1){q.expired=true;q.expiredAt=Date.now();q.expiredReason="rr";}
  }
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
  if(q.id==="fake_2b"&&!q.signal&&!q.block)return note(t("等待假突破确认","Waiting for a failed break"),t("先刺穿已形成的区间并收回，下一根15分钟线需守住边界并继续反转。","Wait for a sweep and reclaim, then a second 15m close holding inside."));
  if(q.block)return note(t("信号未通过确认","Signal not confirmed"),q.block==="weak"?t("突破收盘偏弱，等待新的有效突破","Weak breakout close. Wait for a stronger break."):t("上级周期趋势仍在反向延续，等待方向改变","Higher timeframe still moving against this entry."));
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
  return {level, candidate:c, ready:c.signal,
    title:c.signal?(d>0?t("做多条件暂满足","Provisional long"):t("做空条件暂满足","Provisional short")):
      now?t("本根已到回踩区","Retest reached"):t("上根已到回踩区","Previous retest"),
    text:t("现价 ","Last ")+num(b.c)+" · EMA20 "+num(level)+" · "+
      (c.signal?t("仍需等本根收盘，盘中可能撤销","Wait for close. Setup can change."):
      t("收盘还需满足 ","Still required at close: ")+missing.join(" / "))};
}

function pollHeadlines(){
  if(page==="home" && !document.hidden) renderModules();
}

function flexOn(s){return read("pulse_flex_"+s,false)===true}
function pulseHint(m){
  const closed=m.data["15m"].bars.slice(0,-1), bars=closed.slice(-13,-1), b=closed.at(-1);
  if(bars.length!==12)return null;
  const high=Math.max(...bars.map(x=>x.h)),low=Math.min(...bars.map(x=>x.l));
  const width=b.h-b.l,p=m.price,c=m.context;
  if(!(width>0)||b.h>high&&b.l<low)return null;
  if(width>=calcATR(closed) && p>low&&p<high){
    if(b.h>high&&b.c<high&&b.h-Math.max(b.o,b.c)>=width*.45&&p>b.l)
      return {dir:-1,level:high,edge:b.l,wick:true};
    if(b.l<low&&b.c>low&&Math.min(b.o,b.c)-b.l>=width*.45&&p<b.h)
      return {dir:1,level:low,edge:b.h,wick:true};
  }
  const d=c.h4;
  if(Math.abs(d)===1&&d===c.h1&&b.l<=c.ema&&b.h>=c.ema&&d*(b.c-c.ema)>0&&
     d*(p-c.ema)>0&&Math.abs(p-c.ema)<c.atr*.6&&d*(p-(d>0?b.h:b.l))<0)
    return {dir:d,level:c.ema,edge:d>0?b.h:b.l};
}
function levelsPanel(m,o,controls=false){
  const flex=flexOn(sym);
  const nav=controls?'<div class="row">'+button("flex","",flex?t("灵活提醒 · 开","Flexible · on"):t("仅策略 · 切换灵活","Strict · enable hints"),"outline")+button("module","studio",t("AI 策略台 ↗","AI studio ↗"),"text")+'</div>':"";
  if(!m?.ready||!fresh(m)||!current(m)||!m.context)return nav;
  const c=m.context,p=m.price,bars=m.data["1h"].bars.slice(0,-1);
  const gap=v=>num(v)+" · "+pct((v/p-1)*100);
  const tile=(label,value)=>'<div><small>'+label+'</small><strong>'+value+'</strong></div>';
  const sim=d=>{
    const v=styleLevels(styleFor(),referenceLevels(bars,p,p,d,null),p,d);
    return tile(side(d)+t("试算 · 止损 / 目标"," est. · SL / TP"),v?num(v.sl)+" / "+num(v.tp):"—");
  };
  const hint=flex&&pulseHint(m);
  let note="";
  if(flex&&controls){
    const strong=setup(m)&&valid(setup(m),m);
    note=strong?t("已触发正式信号，以策略卡为准。","Active signal takes priority."):
      !hint?t("弱提醒 · 等待 15m 长影线收回区间，或顺势回踩均线。","Watching 15m rejection or trend retest."):
      t("弱提醒 · ","Watch · ")+(hint.wick?t("15m 假突破","15m rejection"):t("顺势回踩","Trend retest"))+" · "+
      (o&&direction(o)!==hint.dir?t("与持仓相反，核对止损","Against position, check SL"):side(hint.dir))+
      t("，观察能否"," · watch for ")+(hint.dir>0?t("站上 ","break above "):t("跌破 ","break below "))+num(hint.edge)+
      t("，反穿 "," · invalid across ")+num(hint.level)+t(" 失效。仅观察。"," · watch only.");
  }
  const ai=controls&&aiReviewButton()?eventReview(m,o,hint):"";
  return '<section class="levels">'+nav+'<div class="levelGrid">'+tile(t("20h 支撑参考","20h low"),gap(c.low))+tile(t("20h 压力参考","20h high"),gap(c.high))+
    (o?tile(t("当前止损","Stop"),gap(o.sl))+tile(t("当前目标","Target"),gap(o.tp2)):sim(1)+sim(-1))+
    '</div>'+(note?'<small>'+note+'</small>':"")+ai+'</section>';
}

// Session-only opt-in. A review never modifies the order or the rule engine.
var assist;
function eventReview(m,o,hint){
  assist??={enabled:false,next:0,key:""};
  const toggle=button("autoAssist","",assist.enabled?t("自动复核 · 已开","Auto review · on"):t("开启 AI 事件复核 · 按量计费","Enable metered AI reviews"),"text");
  if(!assist.enabled)return toggle;
  const q=setup(m), d=o?direction(o):0;
  const manual=o?{dir:d,entry:o.entry,stop:o.sl,tp:o.tp2,risk:Math.abs(o.entry-(o.origSl||o.sl)),half:!!(o.halfClosed||o.trimmed)}:null;
  const phase=o?position(o,m,true).state:"";
  const event=o?[manual,phase,m.context.h1,m.context.h4,hint?.dir]:
    q&&valid(q,m)?[q.id,q.end]:hint?[hint.dir,m.data["15m"].bars.at(-2).t]:null;
  const key=JSON.stringify([sym,event]),now=Date.now();
  if(event&&!document.hidden&&assist.key!==key&&now>=assist.next){
    assist.key=key;assist.next=now+120000;assist.until=now+16000;
    assist.msg=t("AI 复核中，继续按本地提示观察。","Reviewing. Local guidance remains active.");
    fetch("/pilot",{method:"POST",headers:{"Content-Type":"application/json","X-Radar":"1"},
      body:JSON.stringify({cmd:"observe",symbol:sym,manual,entryOnly:!o}),signal:AbortSignal.timeout(16000)})
      .then(r=>r.json()).then(v=>{
        if(key!==assist.key)return;
        const a=v.advice;
        assist.msg=a?[time(a.at),a.id,a.reason,a.watch].filter(Boolean).join(" · "):v.error||v.fallback||v.local;
        assist.until=Date.now()+60000;
      }).catch(()=>{if(key===assist.key)assist.msg=t("复核超时，沿用本地提示。","Timeout. Local guidance continues.")});
  }
  return toggle+"<small>"+(key===assist.key&&now<assist.until?esc(assist.msg):
    t("仅本页可见时，信号或持仓状态变化才发送行情与相关点位，不含金额。","Visible tab only. Reviews signal or position changes, excluding size."))+"</small>";
}

function styleFor(o){
  return o?o.style||"base":read("pulse_style_"+sym,"base");
}
function stylePicker(o){
  const value=styleFor(o),scope=o?orders.indexOf(o):"new";
  const items=[
    ["base",t("原策略","Default"),t("沿用原来的入场和退出规则。","Use existing entry and exit rules.")],
    ["bold",t("激进","Bold"),o?t("给趋势更多空间，盈利达到初始风险的 1.5 倍后考虑锁利。","Consider locking profit at 1.5× risk."):t("大方向一致时提前看突破或回踩，可能遇到假突破。","Look for early breaks or retests. False breaks possible.")],
    ["careful",t("保守","Cautious"),o?t("目标收近，较早保护浮盈。","Closer target, earlier protection."):t("等收盘确认，目标更近，盈利后较早保护。","Wait for a close. Take profit sooner.")],
    ["mix",t("混合","Mixed"),t("提前看入场机会，止盈和保护按保守型。","Early setups with a closer target and earlier protection.")]
  ];
  return '<div class="stylePick"><small>'+ (o?t("本单风格","This position"):t("开仓风格","New entries"))+
    '</small><div class="choices">'+items.map(([id,label])=>'<button type="button" data-do="style" data-id="'+scope+'|'+id+'" aria-pressed="'+(id===value)+'">'+label+'</button>').join("")+
    '</div><small>'+(items.find(x=>x[0]===value)||items[0])[2]+(o?t(" 仅建议，不改挂单。"," Advice only."):"")+'</small>'+
    (value==="base"?"":'<details class="explain" data-keep="style-'+sym+'-'+scope+'"><summary>'+t("风格如何影响价格？","How does this work?")+'</summary>'+
      (value!=="careful"?t("1 小时和 4 小时同向、波动正常时，提前观察 15 分钟突破或回踩，越过试算区就放弃。","Watch early breaks or retests only in aligned, normal-volatility conditions. Skip outside the zone."):"")+
      (quickExit(value)?t("例如开仓 100、止损 96，做多时目标最多看 104，涨到 102.2 后开始检查能否保护利润。实际会给波动留空间。","Example long at 100, stop 96. Cap target at 104 and review protection from 102.2, leaving room for volatility."):
      t("保留原目标，浮盈达到初始风险的 1.5 倍时检查锁利。","Keep the target and check profit protection at 1.5 times the initial risk."))+
      t("不会自动放宽止损，也不计入策略回测。","No automatic widening of stops. Excluded from backtests.")+'</details>')+'</div>';
}
function earlyPlan(m,q){
  if(!m?.ready||!fresh(m)||!current(m))return null;
  const style=styleFor(),v=styleEntry(style,m,q);
  if(!v)return null;
  const entry=m.price,bars=m.data["15m"].bars.slice(0,-1);
  const plan=styleLevels(style,referenceLevels(bars,entry,entry,v.dir,null),entry,v.dir);
  if(!plan||Math.abs(plan.sl-entry)/entry<.002||Math.abs(plan.sl-entry)/entry>.035||
    Math.abs(plan.tp-entry)<Math.abs(plan.sl-entry)*.95)return null;
  return {...v,...plan,tf:"15m",entry};
}

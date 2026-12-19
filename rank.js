let rankDays = 7,
  sortBy = "score",
  running = null;
const rankCache = new Map();
function rankCutoff(m) {
  return (page === "lab" && chosenRange?.end) || m.data["15m"].bars.at(-1).t;
}
const rankKey = (m, days) => [sym, days, rankCutoff(m)].join("/");
function periodStats(m, days) {
  if (!(page === "lab" && chosenRange) && days === 7)
    return (m.stats ??= backtest(m.data, 7, simulationOptions()));
  if (!(page === "lab" && chosenRange) && days === 1)
    return (m.daily ??= backtest(m.data, 1, simulationOptions()));
  const key = rankKey(m, days);
  if (rankCache.has(key)) return rankCache.get(key);
  if (running?.key !== key) {
    running?.worker.terminate();
    const worker = new Worker("./history-worker.js?v=34");
    const job = (running = { key, worker, progress: 0 });
    function reply(data) {
      if (running !== job) return;
      if (data.stats) {
        rankCache.set(key, data.stats);
        worker.terminate();
        running = null;
        if (rankCache.size > 6) rankCache.delete(rankCache.keys().next().value);
      } else if (data.error) {
        job.failed = data.error;
        worker.terminate();
      } else job.progress = data.progress;
      if (page === "lab") render();
    }
    worker.onmessage = (e) => reply(e.data);
    worker.onerror = () => reply({ error: true });
    worker.postMessage({
      symbol: sym, useOKX,
      options: simulationOptions(),
      days,
      cutoff: rankCutoff(m),
    });
  }
  return null;
}
function compositeScore(s) {
  if (!s?.n) return -Infinity;
  const win = s.w / s.n;
  const sampleFactor = Math.min(1, s.n / 5);
  const profitScore =
    s.net >= 0
      ? s.net * (0.45 + 0.55 * win) * sampleFactor
      : s.net * (1.2 - 0.3 * win);
  return profitScore - s.dd * 0.35 + (win - 0.5) * 2.5 * sampleFactor;
}
function bestCompositeStrat(m, s = sym) {
  if (!m?.data || !m?.rows?.length) return null;
  const stats = (m.stats ??= backtest(m.data, 7, simulationOptions(s)));
  let bestId = null,
    bestScore = -Infinity;
  for (const q of m.rows) {
    if (q.experimental || !(stats[q.id]?.net > 0)) continue;
    const sc = compositeScore(stats[q.id]);
    if (sc > bestScore) {
      bestScore = sc;
      bestId = q.id;
    }
  }
  return bestId;
}
let openSignalGroup = "";
function alternativeSignals(m,stats,days) {
  const candidates=m.rows.filter(q=>q.id!==selected[sym] && valid(q,m));
  const key=page+"/"+sym;
  if (!candidates.length) {
    if (openSignalGroup===key) openSignalGroup="";
    return "";
  }
  const score=q=>compositeScore(stats?.[q.id]);
  candidates.sort((a,b)=>score(b)-score(a) || b.end-a.end || a.id.localeCompare(b.id));
  const expanded=openSignalGroup===key;
  const period=page==="lab" && chosenRange ? chosenRange.label : days===1?"24h":days+t("天","d");
  const toggle=candidates.length>1 ?
    '<button class="text" data-do="signalGroup" aria-expanded="'+expanded+'">'+
    (expanded?t("收起","Collapse"):t("展开全部","Show all"))+'</button>' : "";
  const list=candidates.slice(0,expanded?candidates.length:1).map(q=>{
    const s=stats?.[q.id];
    const info=!stats ? t("历史统计待加载","Stats pending") : !s?.n ?
      t("暂无平仓样本","No closed trades") :
      t("胜率 ","Win ")+num(100*s.w/s.n,1)+"% · "+s.n+t("笔"," trades")+
      " · "+(s.net>0?"+":"")+num(s.net,2)+"R"+(s.n<5?t(" · 样本少"," · Small sample"):"");
    return '<button class="signalOption" data-do="rule" data-id="'+q.id+'">'+
      '<span class="signalSide '+tone(q.dir)+'">'+entrySide(q)+'</span>'+
      '<span class="signalName">'+name(q)+(q.experimental?t(" · 试验"," · Trial"):"")+
      ' <small>'+q.tf+' · '+time(q.end)+t(" 确认"," close")+'</small></span>'+
      '<small class="signalStats">'+info+'</small>'+icon("right")+'</button>';
  }).join("");
  return '<section class="signalGroup"><div class="signalHeader"><span>'+
    t("其他已确认信号","Other live signals")+' · '+candidates.length+
    '</span><small>'+t("回测 ","Backtest ")+period+'</small>'+toggle+'</div>'+list+'</section>';
}
function signalBadge(m){
  if(!m?.ready || !fresh(m) || !current(m)) return "";
  let long=0,shortCount=0;
  for(const q of m.rows||[]){
    if(!valid(q,m)) continue;
    if(q.dir===1) long++;
    if(q.dir===-1) shortCount++;
  }
  if(!long && !shortCount) return "";
  const label=(long?t("多 ","L ")+long:"")+(long && shortCount?" · ":"")+(shortCount?t("空 ","S ")+shortCount:"");
  return '<span class="liveCount" title="'+t("有效入场信号","Live entries")+'">'+
    '<span class="'+(long && shortCount?"":long?"up":"down")+'">'+label+'</span></span>';
}
function liveAssets(){
  const links=coins.map(s=>{
    const badge=signalBadge(market[s]);
    return badge?'<button class="liveAsset" data-do="liveAsset" data-id="'+s+'"'+(sym===s?' aria-current="true"':'')+'>'+short(s)+badge+'</button>':"";
  }).join("");
  return links?'<div class="liveAssets"><small>'+t("可入场信号 · 策略数","Live entries · Strategies")+'</small>'+links+'</div>':"";
}
function ranking(m) {
  const full = page === "lab",
    days = full ? rankDays : 7,
    stats = periodStats(m, days);
  const controls = full
    ? `<div class="seg">${[1, 7, 30, 90, 365].map((n) => button("period", n, n === 1 ? "24h" : n + "D", !chosenRange && days === n ? "active" : "")).join("")}</div>`
    : button("lab", 0, t("全部策略", "All strategies") + " ›", "text");
  const studio=full?button("module","studio",t("AI 策略台 · 模拟盘","AI studio · Paper"),"text"):"";
  const head = studio+liveAssets()+`<div class="row rankTitle"><h2>${t("策略排行榜", "Strategy rankings")} <small>${short(sym)} · ${days}D</small></h2>${controls}</div>${full ? `<div class="row rankActions">${button("sort", "score", t("综合排序", "Composite") + (sortBy === "score" ? " ↓" : ""), sortBy === "score" ? "active" : "text")}${button("catalog", 0, t("策略目录 · 搜索原名", "Find strategy"), "text")}${button("dateRange", 0, chosenRange?.label || t("自定义日期", "Custom dates"), "text")}</div>` : ""}`;
  const liveStrip=alternativeSignals(m,stats,days);
  if (!stats)
    return (
      head + liveStrip +
      (running.failed
        ? `<div class="empty">${String(running.failed).includes("429")?t("请求频率受限，请稍后重试","Rate limited. Retry later."):t("历史数据不完整，未生成排名", "Incomplete history. Ranking unavailable.")}${button("rankRetry", 0, t("重试", "Retry"))}</div>`
        : `<div class="empty">${t("正在加载历史行情", "Loading history")} · ${Math.floor(100 * running.progress)}%</div>`)
    );
  const sort = full ? sortBy : "score";
  const score = (q) => {
    const s = stats[q.id];
    if (!s?.n) return -Infinity;
    return sort === "score"
      ? compositeScore(s)
      : sort === "win"
        ? s.w / s.n
        : sort === "draw"
          ? -s.dd
          : s[sort];
  };
  const rows = [...m.rows].sort(
    (a, b) => score(b) - score(a) || stats[b.id].n - stats[a.id].n,
  );
  const heading = (k, label, cls = "") =>
    `<button class="${cls}" data-do="sort" data-id="${k}">${label}${sort === k ? (k === "draw" ? " ↑" : " ↓") : ""}</button>`;
  return (
    head + liveStrip +
    (full && m.rows.some(q=>q.id===pairDefaults[sym]) ? button("rule",pairDefaults[sym],t("查看本币默认方案 · ","Pair default · ")+name(m.rows.find(q=>q.id===pairDefaults[sym])),"text") : "") +
    (full ? `<small class="method">${t("箭头表示方向周期 → 入场周期。试验策略仅供比较或手动选择。窗口内从空仓开始，仅统计已平仓。退出方式按综合分比较，各自独立持仓，不自动切换。", "Bias → entry timeframe. Trials are manual only. Starts flat. Closed trades only. Exits scored independently. No auto-switch.")}</small>` : "") +
    (full
      ? `<div class="mobileSort">${heading("n", t("笔数", "Trades"))}${heading("draw", t("最大回撤", "Drawdown"))}</div>`
      : "") +
    `<div class="ranking headings"><span>#</span><span>${t("策略 / 周期", "Strategy")}</span>${heading("n", t("笔数", "Trades"), "large")}${heading("win", t("胜率", "Win %"))}${heading("draw", t("回撤", "Max DD"), "large")}${heading("net", t("净 R", "Net R"))}<span></span></div>` +
    rows
      .slice(0, full ? rows.length : 3)
      .map((q, i) => {
        const s = stats[q.id],
          active = selected[sym] === q.id,
          isTop = i === 0 && !q.experimental && s.n >= 5 && s.net > 0 && sort === "score";
        return `<button class="ranking line ${active ? "active" : ""}" data-do="rule" data-id="${q.id}"><span class="muted">${s.n ? i + 1 : "–"}</span><strong>${name(q)}${q.experimental ? t(" · 试验"," · Trial") : ""}${active ? `<span class="badge active-strat">✓ ${t("当前使用", "Active")}</span>` : ""}${isTop ? `<span class="badge ok">★ ${t("综合推荐", "Top")}</span>` : ""}<small>${frameLabel(q)} · ${exitLabel(q)}${valid(q, m) ? `<span class="signalSide ${tone(q.dir)}"> · ${entrySide(q)}</span>` : ""}<span class="tiny"> · ${s.n}${t(" 笔", " trades")}${sort === "draw" ? " · " + num(s.dd, 1) + "R" : ""}</span></small>${full ? exitSummary(q,s) : ""}</strong><span class="large">${s.n}</span><span>${s.n ? num((s.w / s.n) * 100, 1) + "%" : "—"}</span><span class="large">${s.n ? num(s.dd, 1) + "R" : "—"}</span><b class="${s.n ? tone(s.net) : ""}">${s.n ? (s.net > 0 ? "+" : "") + num(s.net, 2) : "—"}</b>${icon("right")}</button>`;
      })
      .join("") +
    `<small class="method">${t("默认按「综合评分（净收益 × 胜率 − 回撤惩罚，兼顾开单样本数）」排序，也可点击表头按净R/胜率/回撤切换 · 收盘模拟，止损优先，往返成本 0.1%。", "Sorted by composite score (net R, win rate, drawdown & sample size); tap headers to sort by Net R, Win%, or Max DD. Close entry, stop first, 0.1% round trip.")}</small>`
  );
}
function tradeBreakdown(s) {
  if (!s?.n) return "";
  return `<details class="fills"><summary>${t("交易明细 · 最大回撤", "Trades · Max drawdown")} ${num(s.dd)}R</summary><label>${t("模拟杠杆（仅估算，未模拟强平）", "Leverage estimate, excludes liquidation")}<select id="simLeverage">${[1, 2, 3, 5, 10, 20, 50].map((n) => '<option value="' + n + '">' + n + "×</option>").join("")}</select></label>${s.trades
    .slice()
    .reverse()
    .map(
      (x) =>
        `<div class="fillRow"><small>${tradeReason(x)} · ${new Date(x.start).toLocaleDateString(zh ? "zh-CN" : "en-GB")} ${time(x.start)} → ${new Date(x.end).toLocaleDateString(zh ? "zh-CN" : "en-GB")} ${time(x.end)}</small>${x.partial ? "<small>" + t("分批", "Partial") + " " + num(x.partial.fraction * 100, 0) + "% @ " + num(x.partial.price) + "</small>" : ""}${detail(side(x.dir) + " · " + num(x.entry) + " → " + num(x.exit), num(x.result) + "R")}<small>${t("初始止损", "Stop")} ${num(x.sl)} · <span data-roi="${((x.result * x.risk) / x.entry) * 100}">${pct(((x.result * x.risk) / x.entry) * 100)}</span></small></div>`,
    )
    .join("")}</details>`;
}

function simulationOptions(s = sym) {
  const { closePct, beBufferPct } = prefs();
  return { closePct, beBufferPct, modes: read("pulse_modes_" + s, {}) };
}
function exitLabel(q) {
  return q.mode === "split"
    ? t("分批止盈", "Scale out")
    : q.mode === "supertrend"
      ? t("超级趋势跟踪", "ST trail")
      : t("固定 ", "Fixed ") + q.mult + "R";
}
function exitDetails(q) {
  if (q.mode === "split")
    return t(
      "1R 减仓 " +
        prefs().closePct +
        "%，余仓移保本（缓冲 " +
        prefs().beBufferPct +
        "%，上限 1R），2R 退出。",
      "Take " +
        prefs().closePct +
        "% at 1R, stop to entry + " +
        prefs().beBufferPct +
        "% buffer (max 1R), exit rest at 2R.",
    );
  if (q.mode === "supertrend")
    return t(
      "按已收盘的超级趋势线单向收紧止损，趋势翻转时退出。2R 仅作提醒和试算参考。",
      "Tighten the stop along closed Supertrend values. Exit on reversal. 2R is a planning reference only.",
    );
  return t("固定目标 ", "Fixed target ") + q.mult + "R";
}
function riskRule(q) {
  return q.original
    ? t("经典风险距离 0.5%–4%。", "Classic stop gap 0.5–4%. ")
    : t(
        "风险距离 0.2%–3.5%，单根振幅 < 3%。",
        "Stop gap 0.2–3.5%, range <3%. ",
      );
}
function resetStats() {
  for (const m of Object.values(market)) {
    m.daily = null;
    m.stats = null;
  }
  running?.worker.terminate();
  running = null;
  rankCache.clear();
}
function modeEditor(q) {
  const modes = exitModes(q);
  return `<div class="details"><small>${t("退出方式 · 修改后同步回测", "Exit method · applies to simulation")}</small><div class="seg exitChoices">${modes.map((k) => button("exitMode", q.id + "|" + k, exitLabel({ ...q, mode: k }), k === q.mode ? "active" : "")).join("")}</div><small>${exitDetails(q)}</small></div>`;
}
function setExit(value) {
  const [id, mode] = value.split("|");
  const m = market[sym],
    q = m.rows.find((a) => a.id === id);
  if (!q || !["fixed", "split", "supertrend"].includes(mode)) return;
  save("pulse_modes_" + sym, { ...simulationOptions().modes, [id]: mode });
  q.mode = mode;
  resetStats();
  $("dialog").close();
  render();
  if (page !== "lab" || (!chosenRange && rankDays <= 7)) rule(q);
  else toast(t("已同步，重算历史表现", "Updated. Recalculating history."));
}
function tradeReason(x) {
  return {
    sl: t("止损", "SL"),
    tp: t("止盈", "TP"),
    be: t("保本退出", "BE"),
    trail: t("移动止损", "Trail"),
    flip: t("趋势反转", "Flip"),
  }[x.reason];
}

let chosenRange = null;
const dayMs = 86400000;
function rangeDialog() {
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  const today = Math.floor(Date.now() / dayMs) * dayMs;
  const end = chosenRange?.end ?? today;
  const start = chosenRange?.start ?? end - 7 * dayMs;
  modal(
    t("模拟区间", "Simulation window"),
    `<form>
 <label>${t("开始日期 · UTC", "Start date · UTC")}<input type="date" name="from" required value="${iso(start)}" max="${iso(today - dayMs)}"></label>
 <label>${t("结束日期 · 含当天", "End date · Inclusive")}<input type="date" name="until" required value="${iso(end - dayMs)}" max="${iso(today - dayMs)}"></label>
 <small>${t("按完整 UTC 日回测，单次最多 365 天。", "Complete UTC days only, up to 365 per simulation.")}</small><small class="down" id="rangeError"></small>${submit(t("开始模拟", "Run simulation"))}</form>`,
  );
  $("form").onsubmit = (e) => {
    e.preventDefault();
    const start = e.target.elements.from.valueAsNumber,
      end = e.target.elements.until.valueAsNumber + dayMs;
    if (end <= start || end - start > 365 * dayMs)
      return ($("#rangeError").textContent = t(
        "请选择 1–365 天",
        "Choose 1–365 days",
      ));
    chosenRange = { start, end, label: iso(start) + " – " + iso(end - dayMs) };
    rankDays = (end - start) / dayMs;
    $("dialog").close();
    render();
  };
}
function directory() {
  const m = market[sym];
  modal(
    t("全部策略", "Strategy directory"),
    `<input type="search" placeholder="${t("搜索原名、简称或周期", "Name, alias or interval")}" id="query"><div id="catalog"></div>`,
  );
  const search = () => {
    const text = $("#query").value.trim().toLowerCase();
    const rows = m.rows.filter((q) =>
      [q.zh, q.alias, q.en, q.tf, q.original?.zh, q.original?.en]
        .join(" ")
        .toLowerCase()
        .includes(text),
    );
    $("#catalog").innerHTML =
      rows
        .map((q) =>
          button(
            "catalogRule",
            q.id,
            `<span>${q.original ? (zh ? q.original.zh : q.original.en) : name(q)}<small>${frameLabel(q)} · ${exitLabel(q)}${selected[sym] === q.id ? t(" · 使用中", " · Active") : ""}</small></span>${icon("right")}`,
            "row wide",
          ),
        )
        .join("") || empty(t("没有匹配策略", "No matches"));
  };
  $("#query").oninput = search;
  search();
}

function regimeNote(m, q) {
  if (!m?.ready || !fresh(m)) return "";
  const live = m.data["15m"].bars.at(-1);
  const days = (m.stats ??= backtest(m.data, 7, simulationOptions()));
  const recent = days[q.id];
  const meanReversion = [
    "boll_rev",
    "gold_pit",
    "night_owl",
    "fake_2b",
  ].includes(q.id);
  const c = m.context;
  const risk =
    (live.h - live.l) / m.price >= 0.014
      ? t("15m 振幅 ≥ 1.4%", "15m range ≥1.4%")
      : Math.abs(m.change) >= 5.5
        ? t("24h 涨跌幅超过 5.5%", "24h move ≥5.5%")
        : c.atr / m.price >= 0.015
          ? t("1h 波动率偏高", "Elevated 1h ATR")
          : null;
  if (risk)
    return (
      '<small class="down">' +
      risk +
      " · " +
      t("留意新仓风险", "Review entry risk") +
      "</small>"
    );
  if (recent?.n >= 2 && recent.net < -0.8)
    return (
      "<small>" +
      t("近 7 天走弱", "Weak last 7D") +
      " · " +
      num(recent.net, 1) +
      "R</small>"
    );
  if (meanReversion && c.h1 && c.h1 === c.h4)
    return (
      "<small>" +
      t("多周期同向，留意逆势风险", "Aligned trend · reversal risk") +
      "</small>"
    );
  if (!meanReversion && !q.dir)
    return (
      "<small>" +
      t("震荡区间，等待方向确认", "Range · wait for direction") +
      "</small>"
    );
  return "";
}

document.addEventListener("change", (e) => {
  if (e.target.id !== "simLeverage") return;
  for (const span of document.querySelectorAll("[data-roi]"))
    span.textContent = pct(+span.dataset.roi * +e.target.value);
});

function exitSummary(q, s) {
  const status = s.pos ? t("持仓中", "Open") : s.n ? "" :
    s.filtered ? t("风险过滤 ", "Risk filtered ") + s.filtered : t("未触发", "No entry");
  const list = Object.entries(s.variants).filter(([, v]) => v.n)
    .sort((a,b) => compositeScore(b[1]) - compositeScore(a[1]));
  const [, v] = list[0] || [];
  const parts = [status];
  if (s.n) parts.push(t("平均每笔净收益 ","Avg ")+num(s.net/s.n,2)+"R"+(s.n<5?t("（样本少）"," (small sample)"):""));
  if (v) {
    const tied = list.filter(([, x]) => compositeScore(x) === compositeScore(v));
    parts.push((list.length === 1 ? t("仅有平仓", "Only closed") :
      tied.length > 1 ? t("并列", "Tie") : t("领先", "Lead")) + " · " +
      tied.map(([k,x]) => exitLabel({...q, mode:k}) +
      " · " + num(v.net,2) + "R · " + v.n + t("笔", " trades") +
      (v.n < 5 ? t("（样本少）", " (small sample)") : "")).join(" / "));
  }
  return "<small>" + parts.filter(Boolean).join(" · ") + "</small>";
}

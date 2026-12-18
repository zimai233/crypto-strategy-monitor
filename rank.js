let rankDays = 7,
  sortBy = "net",
  running = null;
const rankCache = new Map();
const rankKey = (m, days) => [sym, days, m.data["15m"].bars.at(-1).t].join("/");
function periodStats(m, days) {
  if (days === 7) return (m.stats ??= backtest(m.data));
  if (days === 1) return (m.daily ??= backtest(m.data, 1));
  const key = rankKey(m, days);
  if (rankCache.has(key)) return rankCache.get(key);
  if (running?.key !== key) {
    running?.worker.terminate();
    const worker = new Worker("./history-worker.js");
    const job = (running = { key, worker, progress: 0 });
    function reply(data) {
      if (running !== job) return;
      if (data.stats) {
        rankCache.set(key, data.stats);
        worker.terminate();
        running = null;
        if (rankCache.size > 6) rankCache.delete(rankCache.keys().next().value);
      } else if (data.error) {
        job.failed = true;
        worker.terminate();
      } else job.progress = data.progress;
      if (page === "lab") render();
    }
    worker.onmessage = (e) => reply(e.data);
    worker.onerror = () => reply({ error: true });
    worker.postMessage({
      symbol: sym,
      days,
      cutoff: m.data["15m"].bars.at(-1).t,
    });
  }
  return null;
}
function ranking(m) {
  const full = page === "lab",
    days = full ? rankDays : 7,
    stats = periodStats(m, days);
  const controls = full
    ? `<div class="seg">${[1, 7, 30, 90, 365].map((n) => button("period", n, n === 1 ? "24h" : n + "D", days === n ? "active" : "")).join("")}</div>`
    : button("lab", 0, t("全部 18 个策略", "All 18 strategies") + " ›", "text");
  const head = `<div class="row rankTitle"><h2>${t("策略排行榜", "Strategy rankings")} <small>${short(sym)} · ${days}D</small></h2>${controls}</div>`;
  if (!stats)
    return (
      head +
      (running.failed
        ? `<div class="empty">${t("历史数据不完整，未生成排名", "Incomplete history. Ranking unavailable.")}${button("rankRetry", 0, t("重试", "Retry"))}</div>`
        : `<div class="empty">${t("正在加载历史行情", "Loading history")} · ${Math.floor(100 * running.progress)}%</div>`)
    );
  const sort = full ? sortBy : "net";
  const score = (q) => {
    const s = stats[q.id];
    if (!s?.n) return -Infinity;
    return sort === "win" ? s.w / s.n : sort === "draw" ? -s.dd : s[sort];
  };
  const rows = [...m.rows].sort(
    (a, b) => score(b) - score(a) || stats[b.id].n - stats[a.id].n,
  );
  const heading = (k, label, cls = "") =>
    `<button class="${cls}" data-do="sort" data-id="${k}">${label}${sort === k ? (k === "draw" ? " ↑" : " ↓") : ""}</button>`;
  return (
    head +
    (full
      ? `<div class="mobileSort">${heading("n", t("笔数", "Trades"))}${heading("draw", t("最大回撤", "Drawdown"))}</div>`
      : "") +
    `<div class="ranking headings"><span>#</span><span>${t("策略 / 周期", "Strategy")}</span>${heading("n", t("笔数", "Trades"), "large")}${heading("win", t("胜率", "Win %"))}${heading("draw", t("回撤", "Max DD"), "large")}${heading("net", t("净 R", "Net R"))}<span></span></div>` +
    rows
      .slice(0, full ? 18 : 3)
      .map((q, i) => {
        const s = stats[q.id],
          active = selected[sym] === q.id;
        return `<button class="ranking line" data-do="rule" data-id="${q.id}"><span class="muted">${s.n ? i + 1 : "–"}</span><strong>${name(q)}<small>${q.tf}${active ? t(" · 使用中", " · Active") : ""}${valid(q, m) ? t(" · 信号", " · Signal") : ""}<span class="tiny"> · ${s.n}${t(" 笔", " trades")}${sort === "draw" ? " · " + num(s.dd, 1) + "R" : ""}</span></small></strong><span class="large">${s.n}</span><span>${s.n ? num((s.w / s.n) * 100, 1) + "%" : "—"}</span><span class="large">${s.n ? num(s.dd, 1) + "R" : "—"}</span><b class="${s.n ? tone(s.net) : ""}">${s.n ? (s.net > 0 ? "+" : "") + num(s.net, 2) : "—"}</b>${icon("right")}</button>`;
      })
      .join("") +
    `<small class="method">${t("点击策略查看明细并切换 · 收盘模拟，止损优先，往返成本 0.1%，不含滑点及未平仓。小样本排名仅供参考。", "Tap to inspect or switch. Close entry, stop first, 0.1% round trip. Excludes slippage and open trades. Small samples can mislead.")}</small>`
  );
}
function tradeBreakdown(s) {
  if (!s?.n) return "";
  return `<details class="fills"><summary>${t("交易明细 · 最大回撤", "Trades · Max drawdown")} ${num(s.dd)}R</summary>${s.trades
    .slice()
    .reverse()
    .map(
      (x) =>
        `<div class="fillRow"><small>${new Date(x.start).toLocaleDateString(zh ? "zh-CN" : "en-GB")} ${time(x.start)} → ${new Date(x.end).toLocaleDateString(zh ? "zh-CN" : "en-GB")} ${time(x.end)}</small>${detail(side(x.dir) + " · " + num(x.entry) + " → " + num(x.exit), num(x.result) + "R")}</div>`,
    )
    .join("")}</details>`;
}

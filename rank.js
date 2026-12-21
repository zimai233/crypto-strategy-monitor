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
    const worker = new Worker("./history-worker.js?v=40");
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
    if (q.adaptive || q.experimental || !(stats[q.id]?.net > 0)) continue;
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
  const prep=typeof entryApproach==="function"
    ? m.rows.filter(q=>q.id!==selected[sym] && !q.experimental && !valid(q,m) && entryApproach(q,m))
    : [];
  const missed=typeof missedInfo==="function"
    ? m.rows.filter(q=>q.id!==selected[sym] && !q.experimental && !valid(q,m) && missedInfo(q,m))
    : [];
  const key=page+"/"+sym;
  if (!candidates.length && !prep.length && !missed.length) {
    if (openSignalGroup===key) openSignalGroup="";
    return "";
  }
  const score=q=>compositeScore(stats?.[q.id]);
  candidates.sort((a,b)=>score(b)-score(a) || b.end-a.end || a.id.localeCompare(b.id));
  prep.sort((a,b)=>(entryApproach(b,m)?.stage||0)-(entryApproach(a,m)?.stage||0) || score(b)-score(a) || a.id.localeCompare(b.id));
  missed.sort((a,b)=>(missedInfo(b,m)?.expiredAt||0)-(missedInfo(a,m)?.expiredAt||0));
  const expanded=openSignalGroup===key;
  const period=page==="lab" && chosenRange ? chosenRange.label : days===1?"24h":days+t("天","d");
  const statsLine=(s)=>{
    if(typeof formatStratStats==="function") return formatStratStats(s);
    if(!s) return {text:t("历史统计待加载","Stats pending"),cls:"",verdict:""};
    if(!s.n) return {text:t("暂无平仓样本","No closed trades"),cls:"",verdict:""};
    const win=100*s.w/s.n;
    const netStr=(s.net>0?"+":"")+num(s.net,2)+"R";
    const ddStr=typeof s.dd==="number"?" · "+t("回撤 ","DD ")+num(s.dd,2)+"R":"";
    return {
      text:t("胜率 ","Win ")+num(win,1)+"% · "+s.n+t("笔"," trades")+" · "+t("盈利 ","Net ")+netStr+ddStr+(s.n<5?t(" · 样本少"," · Small sample"):""),
      cls:s.net>0&&win>=50?"up":s.net<0?"down":"",
      verdict:s.n<5?t("样本偏少","Small sample"):s.net>0?t("正收益策略","Profitable"):t("近期亏损·谨慎","Recent loss"),
    };
  };
  const liveSection=(()=>{
    if (!candidates.length) return "";
    const toggle=candidates.length>1 ?
      '<button class="text" data-do="signalGroup" aria-expanded="'+expanded+'">'+
      (expanded?t("收起","Collapse"):t("展开全部","Show all"))+'</button>' : "";
    const list=candidates.slice(0,expanded?candidates.length:1).map(q=>{
      const s=stats?.[q.id];
      const rr=typeof signalRR==="function"?signalRR(q,m):null;
      const info=!stats ? t("历史统计待加载","Stats pending") : !s?.n ?
        t("暂无平仓样本","No closed trades") :
        t("胜率 ","Win ")+num(100*s.w/s.n,1)+"% · "+s.n+t("笔"," trades")+
        " · "+(s.net>0?"+":"")+num(s.net,2)+"R"+(s.n<5?t(" · 样本少"," · Small sample"):"");
      return '<button class="signalOption" data-do="rule" data-id="'+q.id+'">'+
        '<span class="signalSide '+tone(q.dir)+'">'+entrySide(q)+'</span>'+
        '<span class="signalName">'+name(q)+(q.experimental?t(" · 试验"," · Trial"):"")+
        (rr!=null?' <small class="rrChip">R:R '+num(rr,2)+':1</small>':'')+
        ' <small>'+q.tf+' · '+time(q.end)+t(" 确认"," close")+'</small></span>'+
        '<small class="signalStats">'+info+'</small>'+icon("right")+'</button>';
    }).join("");
    return '<section class="signalGroup"><div class="signalHeader"><span>'+
      t("其他已确认信号","Other live signals")+' · '+candidates.length+
      '</span><small>'+t("回测 ","Backtest ")+period+'</small>'+toggle+'</div>'+list+'</section>';
  })();
  const prepSection=(()=>{
    if (!prep.length) return "";
    const list=prep.slice(0,expanded?prep.length:3).map(q=>{
      const a=entryApproach(q,m);
      const st=statsLine(stats?.[q.id]);
      const dirLabel=q.dir>0?t("准备做多","Prep long"):t("准备做空","Prep short");
      return '<button class="signalOption signalPrep'+(a.stage>=95?' signalImminent':'')+'" data-do="rule" data-id="'+q.id+'">'+
        '<span class="signalSide prepBadge '+(a.stage>=95?'prepHot ':'')+tone(q.dir)+'">'+dirLabel+' '+a.stage+'%</span>'+
        '<span class="signalName">'+name(q)+
        ' <small>'+q.tf+' · '+t("目标触发 ","Trigger ")+num(a.level)+t(" · 还差 "," · ")+num(a.dist)+'</small>'+
        '<small class="prepPerf '+st.cls+'">'+st.text+(st.verdict?' · '+st.verdict:'')+'</small>'+
        '<span class="miniProgress" aria-hidden="true"><i class="miniProgressFill'+(a.stage>=95?' hot':'')+'" style="width:'+a.stage+'%"></i></span></span>'+
        '<small class="signalStats">'+a.status+'</small>'+icon("right")+'</button>';
    }).join("");
    return '<section class="signalGroup signalPrepGroup"><div class="signalHeader"><span>'+
      t("提前准备 · 接近信号","Preparing · Approaching")+' · '+prep.length+
      '</span><small>'+t("回测 ","Backtest ")+period+' · '+t("≥75% 预警 · ≥95% 弹窗提醒","≥75% alert · ≥95% popup")+'</small></div>'+list+'</section>';
  })();
  const missedSection=(()=>{
    if (!missed.length) return "";
    const list=missed.slice(0,3).map(q=>{
      const info=missedInfo(q,m);
      return '<button class="signalOption signalMissed" style="opacity:'+info.opacity+'" data-do="rule" data-id="'+q.id+'">'+
        '<span class="signalSide missedBadge">'+t("错过时机","Missed")+'</span>'+
        '<span class="signalName">'+name(q)+
        ' <small>'+q.tf+' · '+info.label+'</small></span>'+
        '<small class="signalStats">'+info.remainingSec+t("秒后消失","s left")+'</small>'+icon("right")+'</button>';
    }).join("");
    return '<section class="signalGroup signalMissedGroup"><div class="signalHeader"><span>'+
      t("已错过时机 · 逐步消退","Missed · Fading out")+' · '+missed.length+
      '</span><small>'+t("请勿追单，等待下一次确认","Do not chase · Wait for next setup")+'</small></div>'+list+'</section>';
  })();
  return liveSection+prepSection+missedSection;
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
function modelComparison(m,stats,days){
  const min=Math.max(5,Math.ceil(days/3)),end=rankCutoff(m),start=end-days*86400000;
  const fixed=m.rows.filter(q=>!q.experimental&&!q.adaptive).map(q=>({...q,s:stats[q.id]?.variants?.fixed}))
    .filter(q=>q.s?.n>=min).sort((a,b)=>b.s.w/b.s.n-a.s.w/a.s.n||b.s.net-a.s.net)[0];
  const models=["adaptive_fast","adaptive_swing"].map(id=>m.rows.find(q=>q.id===id)).filter(Boolean);
  if(!models.length)return "";
  const cards=[...models,...(fixed?[fixed]:[])].map(q=>{
    const s=stats[q.id]?.variants?.fixed||{n:0,w:0,net:0,trades:[]};
    let last=start,gap=0;
    for(const x of s.trades){gap=Math.max(gap,x.start-last);last=x.end}
    gap=Math.max(gap,(s.pos?.end??end)-last);
    const freq=s.n/days;
    const alert=s.n<min?t("样本不足","Small sample"):q.id==="adaptive_fast"&&freq<1?t("不足日均 1 笔","Below 1/day"):s.net<=0?t("净收益未转正","Not profitable"):"";
    return '<button class="modelCard" data-do="variant" data-id="'+q.id+'|fixed"><small>'+(q.adaptive?t("自适应 · 仅模拟","Adaptive · Paper"):t("固定规则 · 胜率最高","Fixed · Top win rate"))+'</small><strong>'+name(q)+'</strong><span>'+(s.n?num(s.w*100/s.n,1)+"%":"—")+' · <b class="'+tone(s.net)+'">'+signedModelR(s.net)+'</b></span><small>'+s.n+t(" 笔 · 日均 "," trades · ")+num(freq,2)+t(" 笔","/day")+'</small><small>'+t("最长空仓 ","Longest flat ")+num(gap/3600000,1)+'h</small>'+(alert?'<small class="down">'+alert+'</small>':'')+'</button>';
  });
  return '<section class="modelBoard"><strong>'+t("模型对照 · 固定止盈止损","Models · Fixed exits")+'</strong><div>'+cards.join("")+'</div><small>'+t("同一窗口，胜率与净 R 按已平仓统计。固定规则至少 ","Same window, closed trades only. Fixed rules need ")+min+t(" 笔才参加对照。最长空仓含首尾。"," trades. Flat time includes window edges.")+'</small></section>';
}
function signedModelR(v){return (v>0?"+":"")+num(v,2)+"R"}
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
    const s = q.variant;
    if (!s?.n) return -Infinity;
    return sort === "score"
      ? compositeScore(s)
      : sort === "win"
        ? s.w / s.n
        : sort === "draw"
          ? -s.dd
          : s[sort];
  };
  const rows = exitRows(m.rows,stats).sort(
    (a, b) => score(b) - score(a) || b.variant.n - a.variant.n,
  );
  const heading = (k, label, cls = "") =>
    `<button class="${cls}" data-do="sort" data-id="${k}">${label}${sort === k ? (k === "draw" ? " ↑" : " ↓") : ""}</button>`;
  return (
    head + liveStrip + (full?modelComparison(m,stats,days):"") +
    (full && m.rows.some(q=>q.id===pairDefaults[sym]) ? button("rule",pairDefaults[sym],t("查看本币默认方案 · ","Pair default · ")+name(m.rows.find(q=>q.id===pairDefaults[sym])),"text") : "") +
    (full ? `<small class="method">${t("箭头表示方向周期 → 入场周期。试验策略仅供比较或手动选择。窗口内从空仓开始，仅统计已平仓。退出方式按综合分比较，各自独立持仓，不自动切换。", "Bias → entry timeframe. Trials are manual only. Starts flat. Closed trades only. Exits scored independently. No auto-switch.")}</small>` : "") +
    (full
      ? `<div class="mobileSort">${heading("n", t("笔数", "Trades"))}${heading("draw", t("最大回撤", "Drawdown"))}</div>`
      : "") +
    `<div class="ranking headings"><span>#</span><span>${t("策略 / 周期", "Strategy")}</span>${heading("n", t("笔数", "Trades"), "large")}${heading("win", t("胜率", "Win %"))}${heading("draw", t("回撤", "Max DD"), "large")}${heading("net", t("净 R", "Net R"))}<span></span></div>` +
    rows
      .slice(0, full ? rows.length : 3)
      .map((q, i) => {
        const s = q.variant,
          active = selected[sym] === q.id && q.mode===q.activeMode,
          isTop = i === 0 && !q.adaptive && !q.experimental && s.n >= 5 && s.net > 0 && sort === "score";
        return `<button class="ranking line ${active ? "active" : ""}" data-do="variant" data-id="${q.id}|${q.mode}"><span class="muted">${s.n ? i + 1 : "–"}</span><strong>${name(q)}${q.experimental ? t(" · 试验"," · Trial") : ""}${active ? `<span class="badge active-strat">✓ ${t("当前使用", "Active")}</span>` : ""}${isTop ? `<span class="badge ok">★ ${t("综合推荐", "Top")}</span>` : ""}<small>${frameLabel(q)} · ${exitLabel(q)}${valid(q, m) ? `<span class="signalSide ${tone(q.dir)}"> · ${entrySide(q)}</span>` : ""}<span class="tiny"> · ${s.n}${t(" 笔", " trades")}${sort === "draw" ? " · " + num(s.dd, 1) + "R" : ""}</span></small></strong><span class="large">${s.n}</span><span>${s.n ? num((s.w / s.n) * 100, 1) + "%" : "—"}</span><span class="large">${s.n ? num(s.dd, 1) + "R" : "—"}</span><b class="${s.n ? tone(s.net) : ""}">${s.n ? (s.net > 0 ? "+" : "") + num(s.net, 2) : "—"}</b>${icon("right")}</button>`;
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
      : t("懒人止盈 · 固定 ", "Fixed ") + q.mult + "R";
}
function exitDetails(q) {
  if (q.mode === "split")
    return t(
      "1R 减仓 " +
        prefs().closePct +
        "%，余仓移保本（缓冲 " +
        prefs().beBufferPct +
        "%，上限 1R），"+q.mult+"R 退出。",
      "Take " +
        prefs().closePct +
        "% at 1R, stop to entry + " +
        prefs().beBufferPct +
        "% buffer (max 1R), exit rest at "+q.mult+"R.",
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
function strategyIntro(q){
  const items={
    mid_rsi:["先看大方向，等价格回到均线附近再转强或转弱。用涨跌力度过滤追高和追空。","Follow the trend after a pullback. Momentum filters out stretched entries."],
    short_aligned:["几条均线指向同一边时，等价格回踩再跟上，减少追价。","Wait for a dip or bounce in an aligned trend to avoid chasing."],
    gold_pit:["大趋势没变，短线却走过头时，等价格转回来再跟随。","Look for a short-term reversal back into the main trend."],
    fake_2b:["价格冲出近期高低点又收回来，说明突破没站稳。关注反方向的机会。","Watch for a reversal when price breaks out but closes back inside."],
    vwma:["成交多的价位权重更大。等放量穿过这条均线，确认买卖力量发生变化。","A high-volume cross of the volume-weighted average can signal a shift in control."],
    lab_wick:["放量冲到区间边缘又被拉回，长影线说明这个价位遭到明显反击。","A long wick on heavy volume shows rejection at a range edge."],
    lab_drive:["上一小时已有方向，短线又放量突破，寻找第二波延续。","Look for another leg when a high-volume break follows a strong hour."],
    supertrend_4h1h:["等短周期的趋势转到与大周期一致，减少逆势操作。","Wait for the faster trend to turn in line with the slower one."],
    volume:["价格冲出区间时还要有更多人成交，用成交量过滤缺少跟进的突破。","Require extra volume behind a breakout to filter weak moves."],
    vegas_tunnel:["等价格退回两条长期均线附近，确认守住边界再顺势跟进。","Wait for price to bounce off the band between two long averages."],
    turtle_donchian:["先看长期方向，再等价格走出近期区间。适合单边行情，横盘时容易来回止损。","Follow a range break in the long-term direction. Choppy markets can cause repeated losses."],
    st_ema_pullback:["两个趋势指标同向后再等回踩，少追一段已经跑远的行情。","Wait for a pullback after two trend signals agree."],
    macd_zero:["大方向明确时，等短线动力重新转向，尝试跟上趋势的下一段。","Watch for momentum to turn back toward the broader trend."],
    ema9_21_cross:["短期均价穿过较慢的均价，说明近期走势在变。只跟大方向一致的变化。","A fast average crosses a slower one in the direction of the main trend."],
    boll_rev:["价格冲出常见波动范围又收回，寻找回归区间的机会。强趋势时容易过早逆势。","Look for a return inside the band after an extreme move. Strong trends can keep running."],
    night_owl:["只在北京时间夜间观察，等涨跌过快后出现反向收盘，再看回调机会。","Look for a reversal candle after an extreme move during Beijing overnight hours."],
    mid_fixed15:["等价格回到均线后重新顺势走，避免在一波行情末尾追进去。","Wait for a trend to resume near its average instead of chasing."],
    mid_aligned:["多条均线方向一致时，等短暂回调结束再跟随，适合趋势清楚的行情。","Trade pullbacks when several averages point the same way."],
    breakout:["价格收在近期区间之外，才考虑顺势跟进，过滤只刺一下就回来的行情。","A close outside the range filters brief spikes."],
    inside:["波动先缩小，再向大趋势方向走出小区间，寻找行情重新启动的时机。","Watch for a trend to resume after a narrow pause."],
    lab_squeeze:["波动先收窄，随后放量扩张，寻找盘整结束后的方向。","Watch for volume and volatility to expand after a quiet stretch."],
    lab_range:["大方向不明确时，等价格从箱体边缘折返。真正突破时要小心。","Look for turns at range edges in a flat market. Beware of a real breakout."],
    lab_retest:["突破后先不追，等价格回来测试原来的边界，守住再考虑。","Wait for a broken boundary to hold on a retest."],
    lab_day:["看过去一天的方向，等价格重新穿过均线、动力恢复，再观察趋势延续。","Follow the daily direction after price reclaims its average and momentum returns."],
    swing50:["大趋势一致时等更深的回调，给价格留出波动空间，机会相对少。","Wait for a deeper pullback within a clear trend. Signals can be less frequent."],
    swing_channel:["大方向一致，再等放量走出近期通道，寻找持续性更强的波段。","Look for a volume-backed channel break in an established trend."],
    struct_amd:["窄幅吸筹区间被单边刺破扫损后，放量收回中轴，捕捉吸筹-操纵-派发反转。","Wait for a tight box to get swept on one side, then reclaim past midpoint on volume."],
    struct_vwap:["当日锚定 VWAP 是机构成交中枢。偏离超过 1.5 倍标准差后收回，博弈均值回归。","Intraday VWAP tracks average traded price. Fade excursions beyond 1.5σ that close back inside."],
    struct_liq_sweep:["前日高低点聚集大量止损单。刺穿扫损后迅速拉回并留下长影线，说明反向承接极强。","Prior day extremes attract stop liquidity. A strong wick reclaim signals reversal absorption."],
    donchian30_break:["仅在 4h 波动率扩张期(ATR14/50 ≥0.90)做 30 根高低点突破，过滤死水震荡期的假突破磨损。","Trade 30-bar breakouts only when 4h volatility expands (ATR14/50 >=0.90), avoiding dead chop."],
    ofi_mom_long:["反高潮吃单流纯多：要求放量 1.3×–3.0×、主动买盘 ≥56% 且均线多头，剔除爆仓喷发的耗竭阳线。","Anti-climax taker-flow long: 1.3x-3.0x volume, >=56% taker buy ratio, EMA20>EMA50."],
  };
  return (items[q.baseId||q.id.replace(/^h4_/,"")]||q.rule)[zh?0:1];
}
function modeEditor(q) {
  const modes = exitModes(q);
  return `<div class="details"><small>${t("退出方式 · 确认使用后生效", "Exit method · preview")}</small><div class="seg exitChoices">${modes.map((k) => button("exitMode", q.id + "|" + k, exitLabel({ ...q, mode: k }), k === q.mode ? "active" : "")).join("")}</div><small>${q.mode==="fixed"?t("到目标一次退出。","Exit at the target."):q.mode==="split"?t("先落袋一部分，剩余仓位继续跟随。","Take some profit and keep the rest open."):t("随趋势调整保护价，趋势反转时退出。","Trail the stop and exit on a reversal.")}</small><details class="explain"><summary>${t("止盈细则","Exit details")}</summary><small>${exitDetails(q)}</small></details></div>`;
}
function exitRows(rows,stats){
  return rows.flatMap(q=>exitModes(q).map(mode=>({...q,activeMode:q.mode,mode,
    variant:stats[q.id]?.variants?.[mode]||{n:0,w:0,net:0,dd:0,trades:[]}})));
}
function setExit(value){
  const [id,mode]=value.split("|"), q=market[sym].rows.find(a=>a.id===id);
  if(q && exitModes(q).includes(mode)) rule({...q,mode});
}
function applyExit(id,mode){
  const q=market[sym].rows.find(a=>a.id===id);
  if(!q||!exitModes(q).includes(mode)||q.mode===mode)return;
  save("pulse_modes_"+sym,{...simulationOptions().modes,[id]:mode});
  q.mode=mode;
  resetStats();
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

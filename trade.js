const setup = (m) => m.rows?.find((q) => q.id === selected[sym]);
const labelDir = (d) =>
  d === 1
    ? t("偏多", "Bullish")
    : d === -1
      ? t("偏空", "Bearish")
      : t("盘整", "Range");
const fmtSize = (o, n = o.qty ?? 1) =>
  o.absolute
    ? Number(n.toFixed(8)) + " " + short(o.sym)
    : num(n * 100, 2) + "%";
const money = (o, v) =>
  o.absolute
    ? num(v, Math.abs(v) < 1 ? 4 : 2) + " USDT"
    : o.budget
      ? num(v / o.budget) + "R"
      : "—";
const button = (k, i, s, cls = "outline") =>
  `<button class="${cls}" data-do="${k}" data-id="${i}">${s}</button>`;
const statusNames = () => ({
  checking: t("条件变化 · 重新确认中","Rechecking conditions"),
  stop: t("已触及止损", "Stop reached"),
  target: t("已触及目标", "Target reached"),
  near: t("接近止损", "Near stop"),
  profit: t("累计盈利达到 1R", "Total P&L ≥ 1R"),
  watch: t("继续观察", "Monitoring"),
  reverse: t("方向冲突", "Bias conflict"),
  volatile: t("波动放大", "Volatility rising"),
  over: t("超过初始风险", "Over budget"),
  trail: t("可模拟移动止损", "Review trailing stop"),
  roll: t("出现顺势加仓条件", "Scale-in setup"),
});
function guidance(state) {
  return {
    stop: t(
      "核对交易所成交，别用放宽止损掩盖已触发的风险。",
      "Check exchange fills before changing a breached stop.",
    ),
    target: t(
      "核对止盈成交，可记录部分或全部平仓。",
      "Check fills and record a partial or full exit.",
    ),
    near: t(
      "止损在 0.65 ATR 内。先看减仓方案，再评估是否放宽。",
      "Stop within 0.65 ATR. Compare a reduction before widening.",
    ),
    profit: t(
      "对比减仓和移至成本价后的剩余风险。",
      "Compare trimming with moving the stop to entry.",
    ),
    watch: t(
      "未触发调整条件，继续观察止损与目标。",
      "No adjustment triggered. Watch stop and target.",
    ),
    reverse: t(
      "策略、1h 和 4h 均与持仓相反，暂停加仓，核对保护价。",
      "Strategy, 1h and 4h oppose the position. Pause adds and review protection.",
    ),
    volatile: t(
      "波动放大，原止损可能偏紧。先核算风险，暂停加仓提示。",
      "Higher volatility. Review stop spacing and risk before scaling in.",
    ),
    over: t(
      "按止损计算的总亏损超过 1R，可预览减仓。",
      "Loss at stop exceeds 1R. Preview a reduction.",
    ),
    trail: t(
      "按现价回撤 1.5 ATR 试算，可锁定部分浮盈。",
      "Preview a stop 1.5 ATR behind price to protect part of the gain.",
    ),
    roll: t(
      "趋势同向且回踩均线，先检查加仓后的止损风险。",
      "Aligned trend on an EMA retest. Check risk after adding.",
    ),
  }[state];
}
function managementText(state, plan) {
  if (state==="near" && plan?.nearHold) return t("价格仍在止损附近，离开 0.85 ATR 警戒区后再确认。","Still close to the stop. Recheck beyond 0.85 ATR.");
  if (plan?.follow && state === "trail")
    return (
      t(
        "超级趋势线更新，可预览收紧止损至 ",
        "Supertrend update. Preview stop at ",
      ) + num(plan.trail)
    );
  if (plan?.follow && state === "reverse")
    return t(
      "超级趋势与多周期方向冲突，复核保护价。",
      "Supertrend or higher timeframe reversed. Check exit conditions.",
    );
  return guidance(state);
}
function position(o, m, manual = false) {
  const x = exposure(o, m.price),
    d = direction(o),
    q = m.rows?.find((q) => q.id === selected[o.sym]);
  const flex=flexOn(o.sym);
  const raw = m.ready && current(m) ? planFor(o, m, flex?null:q, watch(o)?.pauseRoll) : null;
  if(raw)raw.flex=flex;
  if(raw&&!flex&&!manual&&q?.mode==="fixed"){
    raw.canTrail=false;
    raw.roll=raw.rollSetup=false;
    if(["trail","roll","profit"].includes(raw.state))raw.state="watch";
    raw.fixed=true;
  }
  if(raw&&!manual&&o.style==="bold"&&raw.state==="profit"&&raw.r<1.5)raw.state="watch";
  if(raw&&flex&&raw.state==="watch"&&raw.r>=.6&&!raw.protectedStop){
    const hint=pulseHint(m);
    const stop=o.entry+d*o.entry*(prefs().beBufferPct??.1)/100;
    if(hint?.wick&&hint.dir===-d&&d*(m.price-stop)>.5*m.context.atr){
      raw.state="profit";
      raw.opposed=true;
    }
  }
  const plan = manual ? raw : steadyPlan(o,raw,m.at,(flex?"flex":q?.id+"|"+q?.mode)+"|"+o.style);
  const state =
    plan?.state ??
    (d * (m.price - o.sl) <= 0
      ? "stop"
      : d * (m.price - o.tp2) >= 0
        ? "target"
        : "watch");
  return { roi: (x.total / x.margin) * 100, state, plan, x, q };
}
function backdrop(m) {
  const c = m.context;
  return `<button class="row backdrop wide" data-do="outlook"><span>${icon("pulse")} 4h · ${labelDir(c.h4)}</span><span>1h · ${labelDir(c.h1)}</span><span>${c.hot ? t("高波动", "High vol") : t("行情分析", "Outlook")}${icon("right")}</span></button>`;
}
function outlook(m) {
  const c = m.context,
    q = setup(m),
    up = c.h4 === 1 && c.h1 === 1,
    down = c.h4 === -1 && c.h1 === -1;
  modal(
    short(sym) + " · " + t("做单前检查", "Pre-trade check"),
    `
 <div class="strip details"><h3>${c.hot ? t("波动扩大，留意止损距离", "Elevated volatility") : up ? t("多周期偏多", "Aligned bullish trend") : down ? t("多周期偏空", "Aligned bearish trend") : t("趋势未共振，留意区间边界", "Mixed trend, watch range edges")}</h3>
 ${detail("4h / 1h · EMA20/50", labelDir(c.h4) + " / " + labelDir(c.h1))}
 ${detail(t("20h 低点 / 高点", "20h low / high"), num(c.low) + " / " + num(c.high))}
 ${detail("1h ATR(14) · " + t("较 24h 前", "vs 24h ago"), num(c.atr) + " · " + pct((c.atrRatio - 1) * 100))}
 ${detail("1h EMA20 / RSI", num(c.ema) + " / " + num(c.rsi, 1))}</div>
 <div class="details">${detail(name(q), signalText(q, m))}<p>${q.rule[zh ? 0 : 1]}</p>
 ${valid(q, m) ? detail(t("原策略入场 / 止损 / 目标", "Original entry / stop / target"), [q.entry, q.sl, q.tp].map((n) => num(n)).join(" / ")) : `<small>${t("等待", "Wait for ")} ${q.tf} ${t("收盘确认。观察价不是挂单价。", "close. The watch level is not an order.")}</small>`}</div>
 <small>${riskRule(q)}${exitDetails(q)}</small>
 ${button("pick", 0, t("查看其他策略", "Compare strategies"))}`,
  );
}
function holding(o, m) {
  const i = orders.indexOf(o),
    ok = fresh(m),
    { roi, state, plan, x, q } = ok ? position(o, m) : {};
  return `<div class="row"><div class="eyebrow">${icon("pulse")}${identity(o)} · ${o.lev}×</div>${button("log", i, t("操作记录", "Activity"), "text")}</div>
 <div><div class="pnlLine ${ok ? tone(roi) : ""}"><div class="hero">${ok ? pct(roi) : "—"}</div><strong>${ok && o.absolute ? signedProfit(o,x.total) : ""}</strong></div><small>${t("累计估算 · 未扣费","Total est. before costs")}</small></div>
 <div class="pricePairs">${metric(t("仓位","Size"),tierLabel(o))}${metric(t("累计保证金","Margin"),o.absolute?money(o,exposure(o,o.entry).margin):button("edit",i,t("补录保证金","Add margin"),"text"))}</div>
 ${stylePicker(o)}
 ${hitPanel(o, i)}
 ${actionGuide(o,m,i,ok,state,plan)}
 <details class="explain" data-keep="risk-${o.sym}-${i}"><summary>${t("查看均价、止盈止损与风险","Price levels and risk")}</summary><div class="pricePairs">
 ${metric(t("持仓均价","Average"),num(o.entry))}${metric(t("当前价格","Last"),ok?num(m.price):"—")}
 ${metric(t("目标止盈","Target"),num(o.tp2))}${metric(t("止损价格","Stop"),num(o.sl))}
 ${metric(t("止损时总盈亏","Total at stop"),money(o,exposure(o,o.sl).stop))}
 ${metric(t("距止损","Stop gap"),ok?num(100*Math.abs(o.sl-m.price)/m.price)+"%":"—")}</div>
 <div class="details">
 ${detail(t("当前策略", "Strategy"), button("pick", i, (flexOn(o.sym)?t("灵活盯盘","Flexible"):q ? name(q) : t("切换", "Switch")) + " ›", "text"))}
 ${q && !flexOn(o.sym) ? detail(t("止盈方式","Exit method"),exitLabel(q)) : ""}</div>
 </details>
 ${latestAdjustment(o)}
 ${progressBar(o, m, i)}
 ${aiReviewButton(true)}${button("manage",i,t("手动操作","Manual actions"))}`;
}
function manage(i) {
  const o = orders[i],
    m = market[o.sym],
    x = exposure(o, o.entry),
    ok = fresh(m),
    plan = ok ? position(o, m, true).plan : null;
  modal(
    t("手动操作", "Manual actions"),
    `
 <h3>${identity(o)} · ${o.lev}×</h3>
 <small>${t("仅预览或更新本地记录，请在交易所核对成交。","Preview or update local records only. Verify fills on the exchange.")}</small>
 <div class="two">
 ${button("roll", i, t("滚仓","Add"))}${button("cut", i, t("减仓","Trim"))}
 ${button("protect", i, t("止盈止损","SL / TP"))}${button("moveTP", i, t("移动止盈","Move TP"))}
 ${button("halfBE", i, t("减仓","Trim ") + prefs().closePct + "% + " + t("移保本","BE"))}${button("be", i, t("移动保本","Breakeven"))}
 </div>
 ${button("end", i, t("我已平仓","Closed position"))}
 <div class="details">${detail(t("初始风险 1R", "Initial risk 1R"), money(o, x.budget))}${detail(t("已实现 / 浮动", "Realized / open"), money(o, x.realized) + " / " + (ok ? money(o, exposure(o, m.price).open) : "—"))}
 ${detail(t("止损时总盈亏", "Total at stop"), money(o, x.stop))}</div>
 ${
   plan
     ? `<div class="strip details"><h3>${statusNames()[plan.state]}</h3><p>${managementText(plan.state, plan)}</p>
 ${detail("1h ATR · " + t("止损距离", "Stop gap"), num(m.context.atr) + " · " + num(((m.price - o.sl) * direction(o)) / m.context.atr) + " ATR")}
 <small>${plan.roll ? t("加仓观察条件满足。", "Scale-in watch active.") : t("加仓观察需 1h、4h 和策略同向，累计盈利 ≥ 1R，回踩 EMA20 附近且目标还有空间。", "Scale-in watch needs aligned 1h, 4h and strategy, ≥1R gain, EMA20 retest and target room.")}</small></div>
 ${!plan.canTrail && !["stop", "target"].includes(plan.state) ? button("buffer", i, t("模拟波动止损", "Simulate ATR stop") + " · " + num(m.price - direction(o) * plan.buffer)) : ""}
 ${plan.canTrail && !["stop", "target"].includes(plan.state) ? button("trail", i, t("预览跟踪止损", "Preview trailing stop") + " · " + num(plan.trail), "primary") : ""}
`
     : empty(message(m))
 }
 <small>${t("1R 固定为初次记录的风险。收益率按累计投入保证金估算，不含费用、滑点及强平。", "1R is fixed at initial risk. ROI uses cumulative margin, excluding fees, slippage and liquidation.")}</small>
 ${button("edit", i, t("保证金、仓位及杠杆", "Margin, size and leverage"), "text")}`,
  );
}
const stepNames = () => ({
  open: t("录入", "Open"),
  roll: t("滚仓", "Add"),
  cut: t("减仓", "Trim"),
  protect: t("止损止盈", "Levels"),
  be: t("移至成本", "Stop at entry"),
  trail: t("锁盈", "Trail"),
  buffer: t("波动止损", "ATR stop"),
  edit: t("更正", "Correction"),
  end: t("平仓", "Exit"),
  strategy: t("切换策略", "Strategy"),
});
function record(o, kind, price, prev) {
  const log = (o.steps ??= []);
  log.push({
    at: Date.now(),
    kind,
    price,
    qty: o.qty ?? 1,
    entry: o.entry,
    sl: o.sl,
    tp: o.tp2,
    realized: o.realized ?? 0,
    stop: exposure(o, o.sl).stop,
    strategy: selected[o.sym],
    prev,
  });
}
function activity(o) {
  const steps = [...(o.steps || [])].reverse(),
    m = market[o.sym];
  modal(
    short(o.sym) + " · " + t("操作记录", "Activity"),
    (o.touches || watch(o)?.hits || [])
      .map(
        (h) =>
          "<small>" +
          new Date(h.at).toLocaleString() +
          " · " +
          hitText(h) +
          " · " +
          num(h.level) +
          "</small>",
      )
      .join("") +
      steps
        .map((s) => {
          const q = m?.rows?.find((q) => q.id === s.strategy),
            prev = m?.rows?.find((q) => q.id === s.prev);
          return `<div class="strip details">${detail(new Date(s.at).toLocaleString(), stepNames()[s.kind])}
 ${s.price ? detail(t("成交价", "Fill"), num(s.price)) : ""}
 ${detail(t("仓位 / 均价", "Size / average"), fmtSize(o, s.qty) + " / " + num(s.entry))}
 ${detail(t("止损 / 目标", "Stop / target"), num(s.sl) + " / " + num(s.tp))}
 ${detail(t("已实现 / 止损总盈亏", "Realized / at stop"), money(o, s.realized) + " / " + money(o, s.stop))}
 <small>${s.prev ? esc(prev ? name(prev) : s.prev) + " → " : ""}${esc(q ? name(q) : s.strategy || "")}</small></div>`;
        })
        .join("") +
      (o.history || [])
        .slice()
        .reverse()
        .map(
          (h) =>
            "<small>" + esc([h.t, h.action, h.detail].join(" · ")) + "</small>",
        )
        .join("") || empty(t("还没有操作记录", "No activity recorded")),
  );
}
function changeTrade(i, kind, halfBE = false, suggestion=null) {
  const o = orders[i],
    m = market[o.sym],
    live = fresh(m),
    p = live ? m.price : null,
    d = direction(o),
    x = exposure(o, o.entry),
    plan = live ? position(o, m, true).plan : null;
  const initialHits = pending(o).find((h) =>
    ["stop", "target"].includes(h.kind),
  );
  const size = ["roll", "cut"].includes(kind),
    auto = ["buffer", "trail"].includes(kind);
  if (auto && !plan) return toast(message(m));
  if (kind==="trail" && !plan.canTrail) return toast(t("跟踪止损条件已变化","Trailing conditions changed"));
  const stop = auto
    ? +(kind === "trail" ? plan.trail : p - d * plan.buffer).toFixed(2)
    : kind === "be" || halfBE
      ? +(
          o.entry +
          d *
            Math.max(
              d * (o.sl - o.entry),
              (o.entry * prefs().beBufferPct) / 100,
            )
        ).toFixed(2)
      : o.sl;
  modal(
    (suggestion?t("核对实际操作","Confirm actual action"):stepNames()[kind]) + " · " + identity(o),
    `<form>
 ${suggestion?`<p>${suggestion.text}</p><small>${t("下方已预填建议值，请改成你在交易所实际使用的数值。没有改动的项保留原价。","Edit the proposed values to match the exchange. Keep unchanged levels at their original prices.")}</small>`:""}
 ${size ? `<div class="two">${field("fill", t("实际成交价", "Actual fill"), p)}${field("fraction", t("占当前仓位 %", "% of current size"), suggestion?.pct ?? (kind === "roll" ? prefs().rollPct : prefs().closePct))}</div><div class="seg">${[10, 25, 33, 50, 75].map((v) => `<button type="button" data-pct="${v}">${v}%</button>`).join("")}</div>` : ""}
 <div class="two">${field("stop", t("实际止损", "Actual stop")+" · "+num(o.sl), suggestion?.stop ?? stop)}${field("goal", t("实际止盈", "Actual TP")+" · "+num(o.tp2), suggestion?.goal ?? o.tp2)}</div>
 <div id="compare" class="strip details"></div><div id="warning" role="alert"></div>
 <small>${t("按填写价格试算，未扣费用。请核实实际成交和止损后再记录，不会向交易所下单。", "Preview before costs. Verify fills and stops before saving. No orders are sent.")}</small>
 ${submit(t("确认实际操作", "Confirm actual changes"))}</form>`,
  );
  const f = $("form").elements;
  for (const b of document.querySelectorAll("[data-pct]"))
    b.onclick = () => {
      f.fraction.value = b.dataset.pct;
      preview();
    };
  function preview() {
    const price = size ? +f.fill.value : (p ?? o.entry),
      ratio = size ? +f.fraction.value / 100 : 0,
      sl = +f.stop.value;
    let next;
    try {
      next = adjustOrder(o, kind, price, ratio, sl, +f.goal.value);
    } catch {
      $("#compare").textContent = t(
        "检查成交价、比例和目标方向。全部退出请用平仓。",
        "Check price, size and target. Use Exit to close in full.",
      );
      $("#warning").innerHTML = "";
      return;
    }
    const a = exposure(next, price);
    const diff = (label, from, to) =>
      detail(label, from === to ? from : from + " → " + to);
    $("#compare").innerHTML =
      diff(t("仓位", "Size"), fmtSize(o), fmtSize(next)) +
      diff(t("均价", "Average"), num(o.entry), num(next.entry)) +
      diff(
        t("已实现", "Realized"),
        money(o, x.realized),
        money(next, a.realized),
      ) +
      diff(
        t("止损总盈亏", "Total at stop"),
        money(o, x.stop),
        money(next, a.stop),
      ) +
      detail(
        t("目标总盈亏", "Total at target"),
        money(next, exposure(next, next.tp2).total),
      );
    let warnings = [];
    if ((sl - o.sl) * d < 0)
      warnings.push(
        t(
          "止损放宽，按调整后仓位少保护 ",
          "Wider stop reduces protection by ",
        ) + money(next, Math.abs(sl - o.sl) * a.qty),
      );
    if (a.atRisk > x.budget + 1e-8) {
      warnings.push(
        t("超出初始风险 ", "Over initial budget by ") +
          money(o, a.atRisk - x.budget),
      );
      if (p) {
        const frac = trimToBudget(next, p, sl);
        warnings.push(
          frac === null || frac >= 1
            ? t(
                "按现价减仓已无法留仓并维持原风险。",
                "No remaining size can preserve initial risk at this price.",
              )
            : t("按参考价 ", "At ") +
                num(p) +
                t(" 需再减调整后仓位的 ", " trim another ") +
                num(Math.ceil(frac * 10000) / 100) +
                "%",
        );
      }
    }
    if (p && d * (p - sl) <= 0)
      warnings.push(
        t("现价已越过新止损。", "Price is already beyond the new stop."),
      );
    if (p && d * (p - next.tp2) >= 0)
      warnings.push(t("现价已触及目标。", "Target already reached."));
    if (!p)
      warnings.push(
        t("无新行情，仅核对手动记录。", "Offline. Verify manually."),
      );
    if (kind === "roll" && !plan?.roll)
      warnings.push(t("未满足顺势滚仓条件。", "Scale-in filters not met."));
    $("#warning").innerHTML = warnings.length
      ? `<label class="down"><input type="checkbox" required name="ack"> ${warnings.join(" · ")} ${t("已核对", "Reviewed")}</label>`
      : "";
    return next;
  }
  $("form").oninput = (e) => {
    if (e.target.name !== "ack") preview();
  };
  preview();
  $("form").onsubmit = (e) => {
    e.preventDefault();
    const confirmed = f.ack?.checked,
      next = preview();
    if (!next || (f.ack && !confirmed)) return;
    if (
      auto &&
      (!fresh(m) ||
        !m.ready ||
        !current(m) ||
        (kind==="trail" && !position(o,m,true).plan?.canTrail) ||
        Math.abs(m.price - p) > m.context.atr * 0.25)
    ) {
      $("#warning").textContent = t(
        "行情已变化，请关闭后重新试算。",
        "Market changed. Reopen to refresh.",
      );
      return;
    }
    if (
      kind === "protect" &&
      !initialHits &&
      pending(o).some((h) => ["stop", "target"].includes(h.kind))
    ) {
      $("#warning").textContent = t(
        "刚刚已触价，请关闭后核对实际成交。",
        "Level just touched. Close and verify fills first.",
      );
      return;
    }
    if(!size && next.sl===o.sl && next.tp2===o.tp2){$("#warning").textContent=t("价格没有变化，请填写实际调整值或选择我不操作。","Levels unchanged. Edit them or skip.");return;}
    record(next, kind, size ? +f.fill.value : null);
    renewWatch(o, next, kind);
    if(suggestion && (suggestion.key.startsWith("style-")||["trail","profit"].includes(suggestion.key))){
      watch(next).skipped={key:suggestion.key,at:Date.now(),confirmed:true};remember(next);
    }
    orders[i] = next;
    save("vp_pinned_orders", orders);
    $("dialog").close();
    monitor(o.sym);
    render();
    if (!mainHit(next) && (!fresh(m) || position(next,m).state==="watch")) toast(t("已按实际操作更新持仓", "Local position updated"));
  };
}
function entryPreview() {
  const f = $("form").elements;
  const e = +f.entry.value,
    s = +f.sl.value,
    tp = +f.tp.value,
    l = +f.lev.value || 1,
    q = +f.stake.value*l/e,
    d = f.dir.value === "LONG" ? 1 : -1;
  const r = (e - (+f.initialStop?.value||s)) * d,
    profit = (tp - e) * d;
  if (!(s > 0 && e > 0 && tp > 0 && r > 0 && profit > 0 && l > 0)) {
    $("#initial").innerHTML = "";
    return;
  }
  const m = market[sym],
    c = m?.ready && fresh(m) ? m.context : null;
  $("#initial").innerHTML =
    `<div class="strip details">${detail(t("风险 / 潜在收益", "Risk / reward"), "1 : " + num(profit / r))}
 ${profit<r ? '<small class="down">'+t("目标剩余空间小于止损距离，请核对实际成交。","Less upside than risk. Verify fill.")+"</small>" : ""}
 ${detail(t("当前止损处盈亏估算", "P&L at stop"), (q ? num(q * d*(s-e), 4) + " USDT · " : "") + pct(100*l*d*(s-e)/e))}
 ${c ? detail(t("止损宽度", "Stop gap"), num(r / c.atr) + " ATR") : ""}
 ${c && c.h4 === -d ? '<small class="down">' + t("与 4h 趋势相反", "Against 4h trend") + "</small>" : ""}
 ${l * (e-s)*d >= e ? '<small class="down">' + t("估算损失达到保证金，止损前可能强平。", "Estimated loss reaches margin. Liquidation may precede the stop.") + "</small>" : ""}
 </div>`;
}

function openPlan(id,mode) {
  const m = market[sym], row=m.rows?.find(a=>a.id===id),
    q = row && exitModes(row).includes(mode)?{...row,mode}:row;
  if (!q || !fresh(m) || !m.ready || !current(m)) return toast(message(m));
  const live = valid(q, m),
    dir = q.dir || 1;
  const entry = m.price;
  const s = read("pulse_budget", {}),
    custom = !!s.equity;
  const base = m.data[q.tf].bars.slice(0, -1);
  const width = 1.5 * calcATR(base);
  const levels=styleLevels(styleFor(),referenceLevels(base,entry,entry,dir,live?q:null),entry,dir);
  const stop=levels?.sl ?? (live?+q.sl.toFixed(2):+(entry-dir*width).toFixed(2));
  const tp=levels?.tp ?? (live?+q.tp.toFixed(2):+(entry+dir*q.mult*width).toFixed(2));
  modal(
    name(q) + " · " + t("开仓计划", "Entry plan"),
    `
 <div class="strip details">
 ${detail(q.tf + " · " + side(q.dir), live ? `<span id="planLive" data-id="${q.id}" data-end="${q.end}" class="${tone(dir)}">${entrySide(q)} · ${time(entryDeadline(q))}</span>` : t("仅试算，尚无有效信号", "Illustration only · No valid signal"))}
 <p>${strategyIntro(q)}</p><details class="explain"><summary>${t("查看交易规则","Trading rules")}</summary><small>${q.rule[zh ? 0 : 1]}</small><small>${exitDetails(q)}</small>${regimeNote(m, q)}</details>
 ${detail(t("打开计划时的市价","Market price at preview"), num(entry))}
 <small>${quickExit(styleFor())?t("当前风格会收近止盈，最远为入场价到止损的距离。","Current style caps the target at the stop distance."):""}</small>
 <small>${live ? t("保留信号止损，偏离 0.35R 或 0.5% 即失效。", "Original stop. Expires at 0.35R or 0.5% drift.") : t("等待收盘确认。试算参考近期高低点和 ATR，实际信号将重新定价。", "Await close. Example uses recent swings and ATR. A real trigger recalculates levels.")}</small></div>
 ${levels?.capped?detail(t("近 20 根边界 · 试算目标","20-bar boundary · Scenario TP"),num(tp))+"<small>"+t("仅调整试算，回测仍按原策略。","Preview only. Backtest uses original rules.")+"</small>":""}
 <form>
 <div class="two"><label>${t("模拟方向", "Scenario")}<select name="dir"><option value="1">${side(1)}</option><option value="-1" ${dir < 0 ? "selected" : ""}>${side(-1)}</option></select></label>${field("entry", t("入场价", "Entry"), entry)}
 ${field("sl", t("止损", "Stop"), stop)}${field("tp", t("目标", "Target"), tp)}</div>
 <h3>${custom ? t("上次预算 · 本机", "Saved budget · local") : t("示例预算 · 请改为自己的数据", "Sample budget · Replace with yours")}</h3>
 <div class="two">${field("equity", t("账户余额 USDT", "Balance USDT"), s.equity ?? 1000)}${field("riskPct", t("单笔风险 %", "Risk %"), s.riskPct ?? 0.5)}
 ${field("margin", t("保证金上限 USDT", "Margin limit USDT"), s.margin ?? 100)}${field("cap", t("杠杆上限 ×", "Leverage cap ×"), s.cap ?? 3)}</div>
 <div id="sizing" class="strip details"></div>
 <details><summary>${t("计算方式和成本", "Method and costs")}</summary>
 <label>${t("双边费用与滑点假设 %", "Round-trip costs & slippage %")}<input type="number" name="cost" min="0" step="any" required value="${s.cost ?? 0.1}"></label>
 <small>${t("先用可亏金额除以每币止损损失及成本，再选保证金够用的最低整数倍。试算限制止损亏损不超过本笔保证金的 25%，超过杠杆上限就缩小仓位。仅估算 USDT 线性合约，未计资金费、维持保证金和强平规则，请在交易所复核。", "Risk budget divided by per-coin loss plus costs. Uses the lowest whole leverage that fits margin, caps stop loss at 25% of margin and scales down if needed. Linear USDT estimate only. Verify funding, maintenance margin and liquidation on exchange.")}</small>
 </details>
 <label><input type="checkbox" name="remember" ${custom ? "checked" : ""}>${t("仅在此浏览器记住预算", "Remember budget in this browser")}</label>
 <div id="planStatus" class="muted"></div>
 ${submit(live ? t("带入持仓表单", "Prefill position") : t("仅登记实际成交","Record actual fill only"))}
 <small>${t("仅预填，不会执行订单。按实际成交修改后再保存。", "Prefill only. Confirm actual fills before saving.")}</small></form>`,
  );
  const f = $("form").elements;
  function params() {
    return Object.fromEntries(
      [
        "equity",
        "riskPct",
        "margin",
        "cap",
        "cost",
        "entry",
        "sl",
        "tp",
        "dir",
      ].map((k) => [k, +f[k].value]),
    );
  }
  function preview() {
    const a = params(),
      v = sizePlan(a);
    $("#planStatus").textContent =
      live && (!inWindow(q,a.entry) || a.dir!==q.dir) ? t("已偏离信号，仅登记实际成交。","Outside signal. Record actual fills only.") :
      a.dir !== q.dir || a.entry !== entry || a.sl !== stop || a.tp !== tp
        ? t(
            "自定义情景，已偏离原策略。",
            "Custom scenario. Differs from strategy levels.",
          )
        : "";
    if (!v) {
      $("#sizing").textContent = t(
        "检查价格方向、风险和预算。含成本的止损幅度不能超过 25%。",
        "Check levels, risk and budget. Stop plus costs must not exceed 25%.",
      );
      return;
    }
    const split =
      q.mode === "split" && Math.abs(a.tp - a.entry) > Math.abs(a.entry - a.sl);
    const gross = split
      ? (prefs().closePct / 100) * Math.abs(a.entry - a.sl) +
        (1 - prefs().closePct / 100) * Math.abs(a.tp - a.entry)
      : Math.abs(a.tp - a.entry);
    const reward = (gross - (a.entry * a.cost) / 100) * v.qty;
    $("#sizing").innerHTML =
      `<div class="row"><h2>${v.lev}× · ${+v.qty.toFixed(8)} ${short(sym)}</h2><small>${t("试算", "Estimate")}</small></div>
 ${detail(t("名义价值 / 保证金", "Notional / margin"), num(v.notional) + " / " + num(v.margin))}
 ${detail(q.mode === "supertrend" ? t("止损 / 参考盈亏", "Loss / reference P&L") : t("止损亏损 / 目标盈亏", "Stop loss / target P&L"), num(-v.loss) + " / " + num(reward) + " USDT")}
 ${reward<v.loss ? '<small class="down">'+t("剩余净收益低于止损风险，注意入场过晚。","Net reward below risk. Check for late entry.")+"</small>" : ""}
 ${detail(t("账户风险 / 盈亏比", "Account risk / reward:risk"), num((v.loss / a.equity) * 100) + "% · " + num(reward / v.loss) + " : 1")}
 <small>${v.limited ? t("已按上限缩小仓位。", "Size reduced to fit limits. ") : ""}${t("试算取满足预算的最低整数杠杆。", "Lowest integer leverage within budget.")}</small>`;
    return v;
  }
  f.dir.onchange = () => {
    const d = +f.dir.value, e = +f.entry.value;
    const changed=referenceLevels(base,m.price,e,d,live && d===q.dir?q:null);
    f.sl.value = changed?.sl ?? "";
    f.tp.value = changed?.tp ?? "";
    preview();
  };
  $("form").oninput = preview;
  $("form").onsubmit = (e) => {
    e.preventDefault();
    const v = preview();
    if (!v) return;
    const { dir, entry, sl, tp, ...budget } = params();
    if (f.remember.checked) save("pulse_budget", budget);
    else
      try {
        localStorage.removeItem("pulse_budget");
      } catch {}
    const latest=m.rows?.find(a=>a.id===id);
    const stale = live &&
      (!fresh(m) ||
        !m.ready ||
        latest?.end !== q.end || latest.dir !== q.dir || latest.entry !== q.entry ||
        !valid(latest, m) ||
        !current(m));
    const matched=live && !stale && dir===q.dir && inWindow(q,entry);
    edit(-1, { entry, sl, tp, dir, mode:q.mode, tf:q.tf, id:matched?id:null, end:q.end, deadline:entryDeadline(q) });
    const fields = $("form").elements;

    if (!matched) {
      const warning = document.createElement("strong");
      warning.textContent=t("模拟参数，未产生有效信号。仅按交易所实际成交登记。","Scenario only. No valid signal. Record exchange fills only.");
      $("form").prepend(warning);
    }
    fields.lev.value = v.lev;
    $("#gear").value=v.lev;
    fields.stake.value = v.margin;
    entryPreview();
  };
  preview();
}

function manualReview() {
  modal(
    short(sym) + " · " + t("补录已平仓交易", "Add closed trade"),
    `<form>
 <div class="two"><label>${t("方向", "Side")}<select name="dir"><option value="LONG">${side(1)}</option><option value="SHORT">${side(-1)}</option></select></label>${field("lev", t("杠杆", "Leverage"), 1)}
 ${field("entry", t("入场价", "Entry"), "")}${field("exitPrice", t("平仓价", "Exit"), "")}</div>
 ${field("sl", t("初始止损", "Initial stop"), "")}
 <label>${t("复盘笔记", "Notes")}<input name="note" maxlength="350"></label>
 <small id="manualError"></small>${submit(t("保存复盘", "Save trade"))}</form>`,
  );
  $("form").onsubmit = (e) => {
    e.preventDefault();
    const f = e.target.elements,
      entry = +f.entry.value,
      exitPrice = +f.exitPrice.value,
      sl = +f.sl.value,
      lev = +f.lev.value,
      dir = f.dir.value,
      d = dir === "LONG" ? 1 : -1;
    if (d * (entry - sl) <= 0 || !Number.isInteger(lev) || lev > 150)
      return ($("#manualError").textContent = t(
        "请检查止损方向和杠杆",
        "Check stop direction and leverage",
      ));
    reviews.unshift({
      sym,
      entry,
      exitPrice,
      sl,
      origSl: sl,
      lev,
      dir,
      time: new Date().toLocaleString(),
      roiPct: ((100 * d * (exitPrice - entry)) / entry) * lev,
      note: f.note.value,
      manual: true,
      tags: [],
      history: [],
      id: Date.now(),
    });
    save("vp_trade_reviews", reviews);
    $("dialog").close();
    render();
  };
}
function journalEntry(i) {
  const o = reviews[i];
  activity(o);
  const form = document.createElement("form");
  form.innerHTML = `<div class="strip details">${detail(t("均价 / 平仓", "Average / exit"), num(o.entry) + " / " + num(o.exitPrice))}${detail(t("累计收益率", "Total ROI"), pct(o.roiPct))}
 <small>${esc([o.userTag, ...(o.tags || []).map((tag) => tag.txt), o.advice].filter(Boolean).join(" · "))}</small></div>
 <label>${t("复盘笔记", "Notes")}<input name="note" maxlength="350"></label>${submit(t("保存笔记", "Save notes"))}`;
  form.elements.note.value = o.note || "";
  form.onsubmit = (e) => {
    e.preventDefault();
    o.note = form.elements.note.value;
    save("vp_trade_reviews", reviews);
    $("dialog").close();
  };
  $("#modal .empty")?.remove();
  $("#modal").firstElementChild.after(form);
}

function progressWidget(label, raw, kind, marks=[]) {
  const live = Number.isFinite(raw);
  const value = live ? Math.min(100,Math.max(0,Math.floor(raw*10)/10)) : 0;
  const pins = marks.filter(n=>Number.isFinite(n)&&n>0&&n<100).map(n=>
    '<i aria-hidden="true" style="left:'+n+'%"></i>').join("");
  return '<div class="signalProgress '+kind+(value===100?" complete":"")+'">'+
    '<div class="progressLabel"><small>'+label+'</small><b>'+(live?value+"%":"—")+'</b></div>'+
    (live ? '<div class="progress" role="progressbar" aria-label="'+label+'" aria-valuenow="'+value+
      '" aria-valuemin="0" aria-valuemax="100"><div class="progress-bar" style="width:'+value+
      '%"></div>'+pins+'</div>' : '')+'</div>';
}
function stepMeter(o, price, level, reached) {
  const span = direction(o)*(level-o.entry);
  if (!(span>0) || !Number.isFinite(price)) return "";
  const distance = direction(o)*(price-o.entry);
  // Do not round an untriggered level up to 100%.
  const percent = reached ? 100 : Math.min(99.9, Math.floor(1000*Math.max(0,distance)/span)/10);
  const label = reached ? t("已触价 · 待核对","Touched · Verify fills") : t("从均价到触发价","Entry to trigger");
  return progressWidget(label,percent,"nextTrigger");
}
const guideActions=new WeakMap();
function guideChoice(o,m,state,plan,hit,first,due){
  const d=direction(o), pc=prefs(), price=m.price;
  const level=v=>num(v)+" USDT";
  const safeStop=+(o.entry+d*Math.max(d*(o.sl-o.entry),o.entry*(pc.beBufferPct??.1)/100)).toFixed(2);
  const stopHit=state==="stop"||hit?.kind==="stop";
  if(stopHit||state==="target"||hit?.kind==="target"){
    const name=stopHit?t("止损","stop"):t("止盈","target");
    return {key:stopHit?"stop":"target",kind:"end",text:t("立即核对交易所的"+name+"单是否已在 "+level(stopHit?o.sl:o.tp2)+" 附近成交。","Check the "+name+" fill near "+level(stopHit?o.sl:o.tp2)+".")};
  }
  if(due){
    const protect=!plan?.protectedStop && d*(price-safeStop)>0;
    const back=d*(price-first)<0;
    return {key:"first",kind:"cut",pct:pc.closePct,stop:protect&&!back?safeStop:o.sl,
      text:back?t("价格已回撤，先核对 "+level(first)+" 的分批成交，不要重复减仓。","Price pulled back. Check the fill at "+level(first)+" before trimming again."):
        t("若尚未成交，减掉当前仓位的 "+pc.closePct+"%"+(protect?"，再把剩余仓位止损移到 "+level(safeStop):"")+"。",
          "If unfilled, trim "+pc.closePct+"%"+(protect?" and move the remaining stop to "+level(safeStop):"")+".")};
  }
  if(!plan || state==="checking")return null;
  if(state==="over"){
    const part=trimToBudget(o,price,o.sl);
    if(part>0&&part<.99){
      const pct=Math.ceil(part*1000)/10;
      return {key:state,kind:"cut",pct,text:t("按现价估算，减掉当前仓位的 "+pct+"% 可回到原风险预算。","At this price trim "+pct+"% to restore the risk budget.")};
    }
  }
  if(["near","reverse","over","volatile"].includes(state))
    return {key:state,kind:"check",text:t("暂停加仓，核对交易所止损是否仍挂在 "+level(o.sl)+"。","Pause adds and verify the stop at "+level(o.sl)+".")};
  if(plan.roll)return {key:"roll",kind:"roll",pct:pc.rollPct,text:t("先核算风险，预算允许时按当前仓位的 "+pc.rollPct+"% 加仓。","Check risk first. Add "+pc.rollPct+"% only within budget.")};
  if(state==="trail"||state==="profit"){
    const stop=state==="trail"?+Number(plan.trail).toFixed(2):safeStop;
    if(d*(stop-o.sl)>0 && d*(price-stop)>0)
      return {key:state,kind:"protect",stop,text:t("把止损从 "+num(o.sl)+" 移到 "+level(stop)+"，止盈不变。","Move stop from "+num(o.sl)+" to "+level(stop)+". Keep TP unchanged.")};
  }
  if(hit && isLead(hit)){
    const goal=+(o.tp2+d*m.context.atr*.5).toFixed(2);
    const stage=progressFor(o,price)?.stage;
    if(!plan.fixed&&plan.aligned&&!plan.opposed&&!m.context.hot&&plan.protectedStop&&stage>=1&&goal>0&&d*(goal-o.tp2)>0)
      return {key:hit.kind,kind:"protect",goal,text:t("若继续跟随趋势，把止盈从 "+num(o.tp2)+" 移到 "+level(goal)+"，止损不变。","To follow the trend, move TP from "+num(o.tp2)+" to "+level(goal)+". Keep stop unchanged.")};
    return {key:hit.kind,kind:"check",text:t("先不移动止盈，核对 "+level(o.tp2)+" 的止盈单是否仍有效。","Keep TP unchanged and verify the order at "+level(o.tp2)+".")};
  }
  return null;
}
function answerGuide(i,skip){
  const o=orders[i],a=o&&guideActions.get(o);
  if(!a)return toast(t("提示已更新，请重新核对。","Guidance changed. Review again."));
  if(skip||a.kind==="check"){
    const w=watch(o);
    w.skipped={key:a.key,at:Date.now(),confirmed:!skip};
    for(const h of pending(o))if(h.kind===a.key){h.ack=Date.now();h.action=skip?"skip":"checked";}
    remember(o);render();
    return toast(skip?t("已跳过本次提示，仓位不变。","Skipped. Position unchanged."):t("已核对，仓位不变。","Verified. Position unchanged."));
  }
  if(a.kind==="end")return finish(i);
  if(a.key.startsWith("style-")){
    const m=market[o.sym],v=fresh(m)&&current(m)&&styleChange(o,m);
    if(!v||v.stop!==a.stop||v.goal!==a.goal||mainHit(o))return toast(t("行情已变化，请重新核对。","Market changed. Recheck levels."));
  }
  changeTrade(i,a.kind,false,a);
}
function actionGuide(o,m,i,ok,state,plan) {
  const prior=guideActions.get(o);
  guideActions.delete(o);
  if (!ok) return '<div class="strip">'+message(m)+'</div>';
  const hit=mainHit(o),first=boundaries(o).find(([k])=>k==="first")?.[1];
  const due=first && (hit?.kind==="first" || direction(o)*(m.price-first)>=0);
  let choice=guideChoice(o,m,state,plan,hit,first,due);
  if(plan&&!hit&&!due&&(!choice||["roll","trail","profit"].includes(choice.key))&&state!=="checking"){
    const change=styleChange(o,m);
    if(change){
      const {stop,goal}=change;
      const parts=[];
      if(stop!==o.sl)parts.push(t("止损 ","SL ")+num(o.sl)+" → "+num(stop));
      if(goal!==o.tp2)parts.push(t("止盈 ","TP ")+num(o.tp2)+" → "+num(goal));
      choice={...change,key:"style-"+o.style+"-"+stop+"-"+goal,kind:"protect",
        text:t("建议调整","Proposed ")+parts.join(" · ")};
    }
  }
  if(choice?.key==="trail" && prior?.key==="trail" && Date.now()-prior.at<30000 &&
    direction(o)*(m.price-prior.stop)>0)choice=prior;
  if(choice)choice.at??=Date.now();
  const skipped=watch(o)?.skipped;
  const muted=choice && skipped?.key===choice.key && Date.now()-skipped.at<300000 &&
    !(hit && hit.at>skipped.at);
  const urgent=choice?.kind==="end";
  let title=choice?.text || (plan? t("先不调整，保持止损 "+num(o.sl)+"、止盈 "+num(o.tp2)+"。","Hold. Keep stop "+num(o.sl)+" and TP "+num(o.tp2)+"."):t("等待行情同步，先核对交易所挂单。","Verify exchange orders while syncing."));
  let body=plan?managementText(state,plan):"",next="",actions="";
  if(choice?.key?.startsWith("style-"))body=t("请在交易所调整后确认。下方进度仍按已记录的价格计算。","Confirm after updating the exchange. Progress uses recorded prices.");
  else if(urgent)body=t("全部成交才确认平仓；只成交一部分，请选择「我有别的操作」再减仓。","Confirm a full exit only after a complete fill. Use Other for partial fills.");
  else if(due)body=t("分批止盈价已触及 · ","TP1 touched · ")+num(first)+t("，先核实成交，避免重复减仓。"," Check fills before acting again.")+(plan?.opposed||state==="reverse"?managementText(state,plan):"");
  else if(choice?.key==="roll")body=t("预览滚仓 ","Review add ")+choice.pct+"% · "+t("超出风险预算就跳过。","Skip if over budget.");
  else if(choice?.key==="trail"||choice?.key==="profit")body=t("只修改止损。若实际只移动了一部分，确认时填写实际价格。","Change the stop only. Confirm the actual price used.");
  else if(choice && hit && isLead(hit))body=t("止盈预警 · 原目标 ","TP alert · Original target ")+num(o.tp2);
  else if(!choice && state==="checking")body=t("上一条建议已暂停，等条件稳定后再判断。","Previous suggestion paused while conditions settle.");
  if(choice){
    if(muted){
      title=urgent?title:skipped.confirmed?t("按当前止损 "+num(o.sl)+"、止盈 "+num(o.tp2)+" 继续监测。","Monitoring stop "+num(o.sl)+" and target "+num(o.tp2)+"."):t("本次保持原仓位，继续监测。","No change. Monitoring continues.");
      body=urgent?body:t("已暂缓该提示 5 分钟，新的触价提醒仍会显示。","Paused for 5 minutes. New level alerts remain active.");
      actions=button("manage",i,t("我有别的操作","Other action"),"text");
    }else{
      guideActions.set(o,choice);
      actions=button("guideDone",i,choice.kind==="check"?t("我已核对","Verified"):t("我已操作","Done"),"primary")+button("guideSkip",i,t("我不操作","Skip"))+button("manage",i,t("我有别的操作","Other action"),"text");
    }
  }
  const trim=t("达到后减仓 ","Trim at level ")+prefs().closePct+"%";
  if(!choice && plan && state==="watch" && !plan.fixed && !plan.flex && !quickExit(o.style)){
    const d = direction(o), x = exposure(o,m.price), c = m.context;
    const one = o.entry + d*(x.budget-x.realized)/x.qty;
    const lo = Math.max(d*c.ema-0.8*c.atr,d*one,d*o.sl+0.65*c.atr);
    const hi = Math.min(d*c.ema+0.8*c.atr,d*o.tp2-c.atr);
    next = plan.rollSetup && !plan.roll && !plan.confirming ? t("本轮滚仓提示已收起，等待条件重新触发","Waiting for a new scale-in setup") : t("滚仓 · ","Scale-in · ") + (!plan.aligned ?
      t("等待策略、1h、4h 同向","Wait for aligned strategy, 1h and 4h") :
      lo < hi ? t("观察区 ","Watch ")+num(d>0?lo:-hi)+" – "+num(d>0?hi:-lo)+
        "<small class=\"rollRule\">"+t("需盈利 ≥1R 且风险达标","≥1R and risk checks required")+"</small>" :
      t("当前回踩区与盈利、目标空间要求不重合","No qualifying retest zone"));
  }
  if(!choice && plan && state==="watch" && plan.flex && !quickExit(o.style)){
    const d=direction(o), x=exposure(o,m.price), c=m.context;
    const threshold=o.entry+d*(x.budget-x.realized)/x.qty;
    if(!plan.protectedStop && d*(threshold-m.price)>0 && d*(o.tp2-threshold)>0)
      next=t("到 "+num(threshold)+" 复核保本；若提前出现反向长影线，先核对止损。","Review protection at "+num(threshold)+". Check the stop on an opposing wick.");
  }
  if(!urgent && plan && !due && state==="watch" && !plan.opposed){
    const d=direction(o), c=m.context;
    const barrier=d>0?c.high:c.low;
    if((barrier-m.price)*d>0 && (o.tp2-barrier)*d>0){
      body+=t(" · 目标前先看近 20 小时"," · Before target, watch 20h ")+
        (d>0?t("高点 ","high "):t("低点 ","low "))+num(barrier);
    }
  }
  if(!urgent && plan && !due && (plan.opposed || state==="near" || state==="over")){
    const c=m.context, d=direction(o);
    if(state==="watch" && plan.opposed) title=t("方向分歧 · 暂停加仓","Mixed bias · Pause adds");
    const recover=d*(m.price-c.ema)<0;
    next=t("距止损 ","Stop gap ")+num(Math.abs(m.price-o.sl))+" USDT · "+
      (state==="near" ? t("脱离警戒参考 ","Warning clears near ")+num(o.sl+d*.85*c.atr) :
      recover ? t("观察是否收回 1h EMA20 ","Watch recovery to 1h EMA20 ")+num(c.ema) :
      t("观察 1h 收盘能否守住 EMA20 ","Watch 1h close vs EMA20 ")+num(c.ema));
  }
  if(!choice&&plan&&state==="watch"&&quickExit(o.style)&&!plan.opposed&&!plan.protectedStop){
    const protect=o.entry+direction(o)*.55*Math.abs(o.entry-(o.origSl??o.sl));
    if(direction(o)*(protect-m.price)>0&&direction(o)*(o.tp2-protect)>0)
      next=t("到 "+num(protect)+" 时复核是否收紧止损。","Recheck protection at "+num(protect)+".");
  }
  const targetHit = (state==="target" || hit?.kind==="target") && state!=="stop" && hit?.kind!=="stop";
  const level = first || o.tp2;
  const forecast = targetHit ? stepMeter(o,m.price,o.tp2,true) :
    urgent ? "" : due ? stepMeter(o,m.price,first,true) : !plan ? "" :
    '<div class="nextLevel"><b>'+t("下一步 · ","Next · ")+
    (first ? t("分批止盈","TP1") : t("核对目标成交","Check target"))+'</b>'+
    '<div class="pricePairs"><div><small>'+t("触发价","Level")+'</small><b>'+num(level)+'</b></div>'+
    '<div><small>'+t("还差 ","gap ")+'</small><b>'+num(Math.abs(m.price-level))+' USDT</b></div></div>'+
    stepMeter(o,m.price,level,false)+
    (first ? '<div>'+trim+'</div>' : "")+'</div>';
  return '<div class="strip route"><h3 class="instruction">'+title+'</h3>'+
    (body?'<div class="guideBody">'+body+'</div>':"")+
    (actions?'<div class="guideChoices">'+actions+'</div>':"")+forecast+
    (next?'<div>'+next+'</div>':"")+'</div>';
}

function tiers() {
  return {ant:t("蚂蚁仓","Tiny"),light:t("轻仓","Light"),medium:t("中仓","Medium"),
    heavy:t("重仓","Heavy"),full:t("全仓","Full")};
}
function tierLabel(o) {
  return Object.hasOwn(tiers(),o.tier) ? tiers()[o.tier] : t("未标注","Unlabeled");
}
function tierField(o) {
  return '<label>'+t("仓位标签（选填）","Size label (optional)")+
    '<select name="tier"><option value="">'+t("未标注","Unlabeled")+'</option>'+
    Object.entries(tiers()).map(([k,label])=>'<option value="'+k+'"'+
      (k===o?.tier?' selected':'')+'>'+label+'</option>').join("")+'</select></label>';
}
function marginField(o) {
  if(o?.absolute) return '<label>'+t("累计保证金","Cumulative margin")+
    '<b>'+money(o,exposure(o,o.entry).margin)+'</b></label>';
  return '<label>'+t("保证金 · USDT","Margin · USDT")+
    '<input name="stake" type="number" min="0.00000001" step="any"'+(o?'':' required')+'></label>';
}
function signedProfit(o,amount) {
  return (amount>0?"+":"")+money(o,amount);
}

function latestAdjustment(o) {
  const last = o.steps?.findLast(s=>["cut","roll","be","protect","trail","buffer"].includes(s.kind));
  if (!last) return "";
  const x=exposure(o,o.entry);
  return '<small>'+t("最近操作 · ","Last change · ")+stepNames()[last.kind]+" · "+time(last.at)+
    (o.trimmed ? t(" · 已实现 "," · Realized ")+money(o,x.realized) : "")+'</small>';
}

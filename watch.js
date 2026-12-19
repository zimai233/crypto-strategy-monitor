// A position has its own identity even if the pair, price and side match another trade.
const watchKey = (o) => "perps_watch_" + o.uid;
const watches = new Map();
let activeId,
  allOrdersOpen = false,
  compact = false;
const prefs = () => ({
  ...{ beBufferPct: 0.1, closePct: 50, rollPct: 20 },
  ...read("vp_trade_prefs", {}),
});
function initPositions() {
  let changed = false;
  for (const o of orders) {
    if (!o.uid) {
      o.uid =
        crypto.randomUUID?.() ||
        Math.random().toString(36).slice(2) + Date.now();
      o.since = Date.now();
      changed = true;
    }
    if (!o.budget && o.origSl && o.origSl !== o.entry)
      o.budget = Math.abs(o.entry - o.origSl) * (o.qty ?? 1);
    if (!watches.has(o.uid)) {
      const stored=read(watchKey(o),null);
      watches.set(
        o.uid,
        stored || {
          since: Date.now(),
          hits: [],
          armed: {},
        },
      );
      if(!stored) save(watchKey(o),watches.get(o.uid));
    }
  }
  if (changed) save("vp_pinned_orders", orders);
}
const watch = (o) => watches.get(o.uid);
const remember = (o) => save(watchKey(o), watch(o));
const ticket = (o) => "#" + o.uid.slice(0, 5).toUpperCase();
const tradeSide = (o) =>
  direction(o) > 0 ? t("多单", "Long") : t("空单", "Short");
const identity = (o) => short(o.sym) + " " + tradeSide(o) + " " + ticket(o);
const pending = (o) => watch(o)?.hits.filter((h) => !h.ack) || [];
const mainHit = (o) =>
  pending(o).find((h) => ["stop", "target"].includes(h.kind)) ||
  pending(o).find(h => h.kind === "first") ||
  pending(o).find(isLead) ||
  pending(o)[0];
const targetName = (k) =>
  k === "first"
    ? t("分批止盈价", "TP1")
    : k === "target"
      ? t("止盈", "Take profit")
      : t("止损", "Stop loss");
const hitText = (h) =>
  h.kind === "early"
    ? t("提前检查移动止盈", "Review take profit")
    : h.kind === "urgent"
      ? t("临近止盈，请核对挂单", "Near target · Check order")
      : targetName(h.kind) + t("已触及", " touched");
const firstLevel = (o) =>
  (o.first && (o.first-o.entry)*direction(o)>0 && (o.tp2-o.first)*direction(o)>0 ? o.first : null) ??
  (o.tp1 > 0 &&
  (o.tp1 - o.entry) * direction(o) > 0 &&
  (o.tp2 - o.tp1) * direction(o) > 0
    ? o.tp1
    : (o.entry + o.tp2) / 2);
function boundaries(o) {
  const d = direction(o),
    first = firstLevel(o);
  const levels = [
    ["stop", o.sl, -d],
    ["target", o.tp2, d],
  ];
  if (
    (o.first ||
      market[o.sym]?.rows?.find((q) => q.id === selected[o.sym])?.mode ===
        "split") &&
    !o.trimmed &&
    !o.halfClosed &&
    (first - o.entry) * d > 0 &&
    (o.tp2 - first) * d > 0
  )
    levels.push(["first", first, d]);
  return levels;
}
function checkTouches(o, lo, hi, at, range = false) {
  const w = watch(o);
  if (!w || at < w.since || !(lo > 0 && hi >= lo)) return;
  let changed = false;
  for (const [kind, level, d] of boundaries(o)) {
    const beyond = d > 0 ? hi >= level : lo <= level;
    if (!beyond) {
      if (
        !range &&
        w.armed[kind] === false &&
        !pending(o).some((h) => h.kind === kind)
      ) {
        w.armed[kind] = true;
        w.after ??= {};
        w.after[kind] = at;
        changed = true;
      }
      continue;
    }
    if (
      w.armed[kind] === false ||
      at < (w.after?.[kind] || 0) ||
      pending(o).some((h) => h.kind === kind)
    )
      continue;
    if (
      kind === "first" &&
      (pending(o).some((h) => h.kind === "target") || w.armed.target === false)
    )
      continue;
    if (kind !== "first")
      for (const lead of pending(o).filter(isLead)) lead.ack = Date.now();
    const h = { kind, level, at, range, price: range ? level : hi };
    w.hits.unshift(h);
    w.hits = w.hits.slice(0, 60);
    w.armed[kind] = false;
    changed = true;
    notify({
      sym: o.sym,
      uid: o.uid,
      state: kind,
      level,
      price: h.price,
      entry: o.entry,
      dir: direction(o),
      touch: true,
      range,
      eventAt: at,
    });
  }
  if (changed) remember(o);
}
function resolveHits(o, action) {
  const w = watch(o);
  for (const h of pending(o)) {
    h.ack = Date.now();
    h.action = action;
  }
  w.since = Date.now();
  remember(o);
}
function renewWatch(old, next, kind) {
  const w = watch(old);
  const resized = kind === "roll" || kind === "cut";
  const newTarget = next.tp2 !== old.tp2 || next.entry !== old.entry;
  if (resized) w.pauseRoll = true;
  if (newTarget || resized || next.sl !== old.sl) {
    if (newTarget) w.stage = 0;
    for (const lead of pending(old).filter(isLead)) lead.ack = Date.now();
  }
  if (kind === "cut") {
    // A partial fill does not confirm full closure at a stop or target.
    next.trimmed = true;
  }
  const levels = new Map(boundaries(next));
  for (const h of pending(old)) {
    if (h.kind === "first" && (!levels.has("first") || resized || next.first !== old.first)) {
      h.ack = Date.now();
      h.action = kind;
    }
  }
  for (const [k, v] of levels) {
    if ((k==="first" && resized) || boundaries(old).find((b) => b[0] === k)?.[1] !== v) {
      w.armed[k] = true;
      for (const h of pending(old).filter((x) => x.kind === k)) {
        h.ack = Date.now();
        h.action = "levels";
      }
    }
  }
  w.since = Date.now();
  remember(old);
}
// Recheck full one-minute candles only. Never attribute a pre-entry wick to a new position.
async function recover(s) {
  const m = market[s],
    list = orders.filter((o) => o.sym === s);
  if (!list.length || m.recovering) return;
  const now = Date.now(),
    start = Math.max(
      now - 12 * 3600000,
      Math.min(
        ...list.map((o) => Math.max(watch(o).since, watch(o).checked || 0)),
      ),
    );
  if (now - start < 60000) return;
  m.recovering = true;
  try {
    const bars = parseK(
      await get(
        "klines?symbol=" +
          s +
          "&interval=1m&startTime=" +
          Math.floor(start) +
          "&limit=725",
      ),
    );
    if (!bars.length || bars.at(-1).t < now - 120000) return;
    for (const o of list) {
      if (!orders.includes(o)) continue;
      const w = watch(o);
      for (const b of bars)
        if (b.t >= Math.max(w.since, w.checked || 0) && b.t + 60000 <= now)
          checkTouches(o, b.l, b.h, b.t, true);
      w.checked = Math.floor(now / 60000) * 60000;
      remember(o);
    }
    render();
  } catch {
  } finally {
    m.recovering = false;
  }
}
function currentOrder() {
  return (
    orders.find((o) => o.sym === sym && o.uid === activeId) ||
    orders.find((o) => o.sym === sym)
  );
}
function chooseOrder(o) {
  activeId = o.uid;
  sym = o.sym;
  page = "home";
  compact = false;
  allOrdersOpen = false;
  $("dialog").close();
  render();
  $(".chosen")?.scrollIntoView({ block: "nearest", inline: "center" });
  window.scrollTo(0, 0);
}
function positionBoard() {
  if (!orders.length) allOrdersOpen = false;
  const current = currentOrder(),
    waiting = orders.filter((o) => pending(o).length);
  waiting.sort((a, b) => priority(b) - priority(a));
  const n = waiting.length,
    hot = waiting[0] || current || orders[0];
  const offset = $(".book")?.scrollLeft || 0,
    top = $(".book")?.scrollTop || 0;
  const quick = button("toolbox", 0, t("工具", "Tools") + " ›", "text");
  html(
    "#portfolio",
    `<div class="row portfolioTitle"><h3>${t("我的持仓", "Positions")} <span class="count">${orders.length}</span></h3><div class="inline">${n ? button("pending", 0, n + t(" 笔提醒", " alerts"), "attention") : ""}${orders.length ? button("allOrders", 0, allOrdersOpen ? t("返回横滑","Carousel") : t("查看全部订单","All orders"),"text") : ""}${quick}${orders.length ? button("fold", 0, compact ? t("展开", "Show") : t("收起", "Hide"), "text") : ""}</div></div>` +
      (!orders.length
        ? `<small>${t("当前空仓 · 已在交易所开单？录入后开始盯盘。", "No positions · Add your exchange fills to start tracking.")}</small>`
        : compact
          ? ""
          : allOrdersOpen ? orderGrid(current)
          : `<div class="book">${orders
              .map((o,i)=>`<button class="ticket ${o===current && page==="home"?"chosen":""}" data-do="selectOrder" data-id="${i}">${positionSummary(o,current)}</button>`)
              .join("")}</div>`),
  );
  if ($(".book")) {
    $(".book").scrollLeft = offset;
    $(".book").scrollTop = top;
  }
  const floating = $("#floating");
  floating.hidden = !hot || (!n && page === "home" && scrollY < 440);
  if (hot) {
    const m = market[hot.sym],
      hit = mainHit(hot);
    html(
      "#floating",
      button(
        hit ? "pending" : "selectOrder",
        orders.indexOf(hot),
        identity(hot) +
          " · " +
          (hit
            ? hitText(hit) + " · " + t("核对", "Review")
            : fresh(m)
              ? pct(position(hot, m).roi)
              : t("行情暂停", "Paused")) +
          " ›",
        hit ? "attention" : "outline",
      ),
    );
  }
}
function pendingList() {
  modal(
    t("持仓提醒", "Position alerts"),
    "<small>" +
      t(
        "含提前提醒及永续触价记录。请核对交易所实际成交，系统不会自动平仓。",
        "Includes early warnings and perpetual touches. Check actual exchange fills. No automatic exits.",
      ) +
      "</small>" +
      orders
        .map((o, i) =>
          pending(o).length
            ? `<div class="strip details"><h3>${identity(o)}</h3>${pending(o)
                .map((h) =>
                  detail(
                    hitText(h),
                    num(h.level) +
                      " · " +
                      time(h.at) +
                      (h.range ? t(" 分钟线", " 1m") : ""),
                  ),
                )
                .join(
                  "",
                )}<div class="two">${button("selectOrder", i, t("查看持仓", "View"))}${button("end", i, t("记录平仓", "Record exit"))}</div></div>`
            : "",
        )
        .join(""),
  );
}
function hitPanel(o, i) {
  const hits = pending(o);
  if (!hits.length) return "";
  if (isLead(mainHit(o))) return leadPanel(o, i, mainHit(o));
  return `<div class="hitBox details">${hits.map((h) => `<div class="row"><strong>${hitText(h)} · ${num(h.level)}</strong><small>${time(h.at)}${h.range ? " · 1m" : ""}</small></div>`).join("")}<small>${t("永续触价，请核对交易所成交。", "Perpetual touched. Check exchange fills.")}</small>
 <div class="actions">${mainHit(o).kind==="first" ? "" : button("end", i, t("记录平仓", "Record exit")) + button("cut", i, t("部分成交", "Partial"))}${button("ack", i, t("仍持有", "Still open"))}</div></div>`;
}
function toolbox() {
  const v = prefs(),
    l = thresholds();
  modal(
    t("盯盘工具", "Monitor tools"),
    `<h3>${t("移动止盈预警", "TP alerts")}</h3><form><small>${t("按均价到止盈价的进度提醒。行情跳空可能越过预警线。", "Based on progress from entry to TP. Price gaps may skip alerts.")}</small><div class="two">${field("early", t("提前提醒 %", "Early %"), l.early)}${field("urgent", t("临近提醒 %", "Near %"), l.urgent)}</div><h3>${t("快捷操作偏好", "Quick action defaults")}</h3><div class="two">${field("closePct", t("减仓比例 %", "Trim %"), v.closePct)}${field("rollPct", t("滚仓比例 %", "Add %"), v.rollPct)}</div><label>${t("保本缓冲 %", "Breakeven buffer %")}<input name="beBufferPct" type="number" min="0" max="5" step="any" required value="${+v.beBufferPct}"></label>${submit(t("保存偏好", "Save preferences"))}</form>
 <div class="two">${moduleList()
   .map(([id, label]) => button("module", id, label))
   .join("")}</div>
 ${button("settings", 0, t("声音与通知设置", "Sound and notifications"))}`,
  );
  const f = $("form").elements;
  f.early.max = 98;
  f.urgent.max = 99;
  f.urgent.oninput = f.early.oninput = () =>
    f.urgent.setCustomValidity(
      +f.urgent.value > +f.early.value
        ? ""
        : t("临近提醒必须大于提前提醒", "Near must exceed early"),
    );
  f.closePct.max = 99;
  f.rollPct.max = 100;
  $("form").onsubmit = (e) => {
    e.preventDefault();
    save("pulse_lead", { early: +f.early.value, urgent: +f.urgent.value });
    save("vp_trade_prefs", {
      closePct: +f.closePct.value,
      rollPct: +f.rollPct.value,
      beBufferPct: +f.beBufferPct.value,
    });
    resetStats();
    $("dialog").close();
    render();
    toast(t("偏好已保存", "Preferences saved"));
  };
}
window.addEventListener(
  "scroll",
  () => {
    const el = $("#floating");
    if (el)
      el.hidden =
        !orders.length ||
        (!orders.some((o) => mainHit(o)) && page === "home" && scrollY < 440);
  },
  { passive: true },
);
window.addEventListener("storage", (e) => {
  if (e.key?.startsWith(venueKey("perps_watch_")) && e.newValue) {
    const uid = e.key.slice(venueKey("perps_watch_").length);
    watches.set(uid, JSON.parse(e.newValue));
    render();
  }
  if (e.key === venueKey("perps_alerts")) {
    alerts = read("perps_alerts", []);
    unread = true;
    render();
  }
});

const thresholds = () => read("pulse_lead", { early: 60, urgent: 85 });
function progressFor(o, p) {
  const { early, urgent } = thresholds();
  return profitProgress(o, p, early, urgent);
}
function checkLead(o, m) {
  const w = watch(o),
    p = progressFor(o, m.price);
  if (
    !p?.stage ||
    p.stage <= (w.stage || 0) ||
    pending(o).some((h) => ["stop", "target", "first"].includes(h.kind))
  )
    return;
  w.stage = p.stage;
  const kind = p.stage === 2 ? "urgent" : "early";
  w.hits = w.hits.filter((h) => !isLead(h) || h.ack);
  w.hits.unshift({ kind, at: Date.now(), level: o.tp2, price: m.price });
  w.hits = w.hits.slice(0, 60);
  remember(o);
  notify({
    sym: o.sym,
    uid: o.uid,
    state: kind,
    entry: o.entry,
    dir: direction(o),
    price: m.price,
    level: o.tp2,
    touch: true,
  });
}
function priority(o) {
  return (
    { stop: 5, target: 4, urgent: 2, early: 1, first: 3 }[mainHit(o)?.kind] || 0
  );
}
const isLead = (h) => ["early", "urgent"].includes(h.kind);
function leadPanel(o, i, h) {
  const m = market[o.sym],
    ok = fresh(m),
    p = ok ? progressFor(o, m.price) : null;
  return `<div class="hitBox details"><h3>${hitText(h)}</h3>
 ${detail(t("记录的止盈价", "TP level"), num(o.tp2))}
 ${detail(t("现价 / 剩余距离", "Price / gap"), p ? num(m.price) + " / " + num(p.remaining) + " USDT" : "—")}
 <small>${t("若要继续持有，请先在交易所核对止盈挂单。只改本地记录无法阻止成交。", "To stay open, check the exchange TP order first. Local edits cannot prevent a fill.")}</small>
 <div class="two">${button("moveTP", i, t("预览移动止盈", "Review TP"), "primary")}${button("seen", i, t("保留原目标", "Keep target"))}</div></div>`;
}
function moveTP(i) {
  const o = orders[i],
    m = market[o.sym],
    d = direction(o);
  if (!fresh(m) || !m.ready || !current(m)) return toast(message(m));
  if (pending(o).some((h) => ["target", "stop"].includes(h.kind)))
    return pendingList();
  if ((m.price - o.tp2) * d >= 0 || (m.price - o.sl) * d <= 0)
    return toast(
      t("已越过止盈或止损，请先核实成交", "Level crossed. Verify fills first."),
    );
  const plan = position(o, m).plan,
    trail = plan.canTrail ? plan.trail : o.sl;
  changeTrade(i, "protect");
  const f = $("form").elements;
  const block = document.createElement("div");
  block.className = "strip details";
  block.innerHTML = `<h3>${identity(o)} · ${t("移动止盈", "Review TP")}</h3>
 ${detail(t("现价 / 当前目标", "Last / current TP"), num(m.price) + " / " + num(o.tp2))}
 <small>${plan.reversed || m.context.hot ? t("方向冲突或波动较大，请谨慎延长目标。", "Mixed trend or high volatility. Recheck before extending.") : t("可试算目标延长半个小时级 ATR，或保留原目标。", "Preview extending by half a 1h ATR or keep the target.")}</small>
 <button type="button" id="extend" class="outline">${t("试算新目标", "Preview target")} · ${num(o.tp2 + d * m.context.atr * 0.5)}</button>
 ${plan.canTrail ? `<button type="button" id="tighten" class="outline">${t("同步锁盈止损", "Preview trailing stop")} · ${num(trail)}</button>` : ""}
 <strong>${t("先在交易所修改挂单，确认后再同步本地。", "Update the exchange order first, then sync locally.")}</strong>`;
  $("form").prepend(block);
  $("#extend").onclick = () => {
    f.goal.value = (o.tp2 + d * m.context.atr * 0.5).toFixed(2);
    f.goal.dispatchEvent(new Event("input", { bubbles: true }));
  };
  if ($("#tighten"))
    $("#tighten").onclick = () => {
      f.stop.value = trail.toFixed(2);
      f.stop.dispatchEvent(new Event("input", { bubbles: true }));
    };
}
function progressBar(o, m, i) {
  const p = progressFor(o, fresh(m) ? m.price : o.entry);
  if (!p) return "";
  const tp1 = boundaries(o).find((b) => b[0] === "first");
  const {early,urgent}=thresholds();
  const d=direction(o), start=Math.min(d*o.entry,d*o.sl), end=d*o.tp2;
  if(!(end>start)) return "";
  const x=v=>Math.min(100,Math.max(0,100*(d*v-start)/(end-start)));
  const mark=(v,k)=>'<i class="'+k+'" style="left:'+x(v)+'%"></i>';
  const zero=x(o.entry), last=fresh(m)?x(m.price):zero;
  return `<div class="profitTrack">
  ${detail(t("持仓均价","Average"),num(o.entry))}
  <div class="pnlAxis" style="--zero:${zero}%">
  <span style="left:${Math.min(last,zero)}%;width:${Math.abs(last-zero)}%;background:${last<zero?'#ef5965':'#24c697'}"></span>
  ${mark(o.sl,"stopTick")}${mark(o.entry,"avgTick")}${tp1?mark(tp1[1],"splitTick"):""}${fresh(m)?mark(m.price,"lastTick"):""}
  </div>
  ${detail(t("止损 ","SL ")+num(o.sl),t("最终止盈 ","TP ")+num(o.tp2))}
  ${detail(t("现价","Last"),fresh(m)?num(m.price):"—")}
 <div class="pricePairs">${metric(t("止盈预警","Early alert"),num(p.first))}${metric(t("临近止盈","Near target"),num(p.last))}</div>
 ${tp1 ? detail(t("黄线 · 分批止盈 ", "Gold · Trim ")+prefs().closePct+"%", num(tp1[1])) : ""}</div>`;
}

function orderPager(o) {
  if (orders.length < 2) return "";
  return '<div class="orderPager">'+button("stepOrder",-1,t("‹ 上一单","‹ Prev"),"text")+
    '<span aria-live="polite">'+t("持仓 ","Position ")+(orders.indexOf(o)+1)+" / "+orders.length+
    '</span>'+button("stepOrder",1,t("下一单 ›","Next ›"),"text")+'</div>';
}
function stepOrder(step) {
  const current = currentOrder();
  if (!current || orders.length < 2 || page !== "home") return;
  const next = orders[(orders.indexOf(current)+step+orders.length)%orders.length];
  const before = $("#focus").getBoundingClientRect().top;
  activeId = next.uid;
  sym = next.sym;
  render();
  const book = $(".book"), ticket = $(".book .chosen");
  if (book && ticket)
    book.scrollLeft += ticket.getBoundingClientRect().left-book.getBoundingClientRect().left
      -(book.clientWidth-ticket.offsetWidth)/2;
  const panel = $("#focus");
  window.scrollBy(0,panel.getBoundingClientRect().top-before);
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
    panel.animate([{transform:"translateX("+step*12+"px)",opacity:.75},{transform:"none",opacity:1}],{duration:160});
}
let orderSwipe, wheelUntil = 0, wheelDistance = 0, wheelLast = 0;
document.addEventListener("touchstart", e => {
  orderSwipe = e.touches.length===1 && e.target.closest(".holding #focus") &&
    !e.target.closest("button,input,a") ? e.touches[0] : null;
},{passive:true});
document.addEventListener("touchcancel",()=>{orderSwipe=null});
document.addEventListener("touchend", e => {
  const start = orderSwipe;
  orderSwipe = null;
  if (!start || e.touches.length || !e.changedTouches.length) return;
  const end = e.changedTouches[0], dx = end.clientX-start.clientX;
  if (Math.abs(dx)>48 && Math.abs(dx)>1.6*Math.abs(end.clientY-start.clientY))
    stepOrder(dx<0 ? 1 : -1);
},{passive:true});
document.addEventListener("wheel", e => {
  if (orders.length<2 || !e.target.closest(".holding #focus") ||
      Math.abs(e.deltaX)<=Math.abs(e.deltaY) || e.ctrlKey) return;
  e.preventDefault();
  const now = performance.now();
  if (now < wheelUntil) {
    wheelUntil = now+160;
    return;
  }
  if (now-wheelLast>180) wheelDistance=0;
  wheelLast=now;
  wheelDistance+=e.deltaX;
  if (Math.abs(wheelDistance)>=40) {
    stepOrder(Math.sign(wheelDistance));
    wheelDistance=0;
    wheelUntil=now+220;
  }
},{passive:false});

function orderGrid(current) {
  return '<div class="orderGrid">'+orders.map((o,i)=>
    '<article class="orderTile'+(current===o && page==="home"?' selectedOrder':'')+'">'+
      positionSummary(o,current,true)+
      '<div class="two">'+button("orderDetail",i,t("查看详情","Details"))+
        button("orderManage",i,t("手动操作","Manual actions"))+'</div></article>'
  ).join("")+'</div>';
}

// A short runs from its higher stop to its lower target, just as a long runs left to right.
function priceMap(o,price) {
  const span=o.tp2-o.sl;
  if(!Number.isFinite(span) || !span) return "";
  const place=n=>100*(n-o.sl)/span;
  const entry=place(o.entry), now=place(price);
  const limit=x=>Math.min(100,Math.max(0,x));
  const live=Number.isFinite(price);
  const inside=entry>=0 && entry<=100;
  const edge=live && (now<=0 || now>=100);
  const entryLabel=t("均价","Avg"), liveLabel=t("现价","Last");
  const move = !live || now===entry ? "flat" : now>entry ? "earning" : "losing";
  return '<span class="priceMap '+move+'">'+
    '<span class="quoteLine"><span><small><i class="liveDot"></i>'+liveLabel+'</small><b>'+(live?num(price):"—")+'</b></span>'+
    '<span><small>'+(inside?'<i class="avgTick"></i>':"")+entryLabel+'</small><b>'+num(o.entry)+'</b></span></span>'+
    '<span class="rangeTrack" aria-hidden="true">'+
    (live?'<i class="rangeMove" style="left:'+Math.min(limit(entry),limit(now))+'%;width:'+Math.abs(limit(entry)-limit(now))+'%"></i>':"")+
    (inside?'<i class="avgTick" style="left:'+entry+'%"></i>':"")+
    (live?'<i class="liveDot" style="left:'+limit(now)+'%"></i>':"")+'</span>'+
    '<span class="priceEnds"><span>'+t("止损","SL")+' <b>'+num(o.sl)+'</b></span>'+
    '<span>'+t("止盈","TP")+' <b>'+num(o.tp2)+'</b></span></span>'+
    (!inside && entry<0 ? '<small>'+t("止损已越过均价","Stop beyond entry")+'</small>' : "")+
    (edge?'<small class="urgent">'+(now<=0?t("已到止损区","At or beyond stop"):t("已到止盈区","At or beyond target"))+'</small>':"")+
    '</span>';
}
function positionSummary(o,current,expandedView=false) {
  const m=market[o.sym], p=fresh(m)?position(o,m):null, hit=mainHit(o);
  const isCurrent=current===o && page==="home";
  const status=hit?hitText(hit)+" · "+num(hit.level)
    : !p?t("行情暂停","Feed paused")
    : !p.plan && p.state==="watch"?t("等待行情同步","Syncing"):statusNames()[p.state];
  const risk=hit||["near","stop","target","over","reverse"].includes(p?.state);
  const net=p?.x.total;
  const sign=net>0?"earning":net<0?"losing":"flat";
  const label=!p?t("暂无报价","No quote"):net>0?t("盈利","Gain"):net<0?t("亏损","Loss"):t("持平","Flat");
  const amount=p&&o.absolute?signedProfit(o,net):"";
  const roi=p?pct(p.roi):"—";
  return '<span class="positionSummary '+sign+'">'+
    '<span class="positionMain"><span class="positionName">'+token(o.sym)+'<b>'+short(o.sym)+'</b>'+
    '<span class="directionTag">'+tradeSide(o)+' '+o.lev+'×</span><small>'+tierLabel(o)+'</small><small>'+ticket(o)+'</small></span>'+
    '<span class="returnLine"><small>'+(p && o.realized ? t("累计","Total ") : "")+label+'</small><strong>'+(amount||roi)+'</strong>'+(amount?'<b>'+roi+'</b>':"")+'</span></span>'+
    priceMap(o,p?m.price:null)+
    '<span class="positionFoot"><span class="'+(risk?'urgent':'')+'">'+status+'</span>'+
    '<small>'+(isCurrent?t("当前查看","Selected"):expandedView?"":t("查看持仓 ›","Details ›"))+'</small></span></span>';
}

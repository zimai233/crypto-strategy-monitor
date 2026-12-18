function getSR(bars, liveP) {
  const rec = bars.slice(-180);
  if (rec.length < 15) return { sup: liveP * 0.985, res: liveP * 1.015 };
  const atr = calcATR(rec.slice(-30), 14) || liveP * 0.005;
  const minGap = Math.max(atr * 1.2, liveP * 0.0055);
  const highs = [],
    lows = [];
  for (let i = 3; i < rec.length - 3; i++) {
    let isH = true,
      isL = true;
    for (let k = 1; k <= 3; k++) {
      if (rec[i].h < rec[i - k].h || rec[i].h < rec[i + k].h) isH = false;
      if (rec[i].l > rec[i - k].l || rec[i].l > rec[i + k].l) isL = false;
    }
    if (isH && rec[i].h > liveP + minGap) highs.push({ p: rec[i].h, idx: i });
    if (isL && rec[i].l < liveP - minGap) lows.push({ p: rec[i].l, idx: i });
  }
  const pick = (pts, fb) => {
    if (!pts.length) return fb;
    const cls = [];
    pts.forEach((pt) => {
      const f = cls.find((c) => Math.abs(c.avg - pt.p) / c.avg < 0.0045);
      if (f) {
        f.cnt++;
        f.avg = (f.avg * (f.cnt - 1) + pt.p) / f.cnt;
        f.lastIdx = Math.max(f.lastIdx, pt.idx);
      } else cls.push({ avg: pt.p, cnt: 1, lastIdx: pt.idx });
    });
    cls.sort(
      (a, b) =>
        b.cnt * 2 -
        (Math.abs(b.avg - liveP) / liveP) * 40 +
        b.lastIdx / rec.length -
        (a.cnt * 2 -
          (Math.abs(a.avg - liveP) / liveP) * 40 +
          a.lastIdx / rec.length),
    );
    return cls[0].avg;
  };
  const maxH = Math.max(...rec.map((b) => b.h)),
    minL = Math.min(...rec.map((b) => b.l));
  return {
    res: pick(highs, maxH > liveP + minGap ? maxH : liveP * 1.015),
    sup: pick(lows, minL < liveP - minGap ? minL : liveP * 0.985),
  };
}

function predict1hPath(s, liveP, sup, res) {
  const { k15, k1 } = s;
  if (!k15 || k15.length < 25)
    return [liveP, liveP, liveP, liveP, liveP, liveP];
  const c15 = k15.map((b) => b.c),
    e15 = calcEMA(c15, 20),
    r15 = calcRSI(c15, 14).slice(-1)[0] || 50;
  const atr15 = calcATR(k15.slice(-30), 14) || liveP * 0.002;
  const slope15 = e15[e15.length - 1] - e15[e15.length - 3];
  let slope1h = 0,
    ema1h = liveP,
    r1h = 50;
  if (k1 && k1.length >= 25) {
    const c1 = k1.map((b) => b.c),
      e1 = calcEMA(c1, 20);
    ema1h = e1[e1.length - 1];
    slope1h = e1[e1.length - 1] - e1[e1.length - 2];
    r1h = calcRSI(c1, 14).slice(-1)[0] || 50;
  }
  let bidShare = 0.5;
  if (s.depth && s.depth.bids && s.depth.asks) {
    let bv = 0,
      av = 0;
    s.depth.bids.slice(0, 30).forEach((x) => (bv += +x[1]));
    s.depth.asks.slice(0, 30).forEach((x) => (av += +x[1]));
    if (bv + av > 0) bidShare = bv / (bv + av);
  }
  const momBias =
    (slope15 > 0 ? 0.25 : -0.25) +
    (slope1h > 0 ? 0.3 : -0.3) +
    (bidShare - 0.5) * 0.5;
  const rsiPull = ((50 - r15) / 50) * 0.22 + ((50 - r1h) / 50) * 0.15;
  const emaPull = Math.max(
    -0.25,
    Math.min(0.25, (ema1h - liveP) / (atr15 * 4)),
  );
  const totalBias = Math.max(
    -1,
    Math.min(1, momBias + rsiPull * 0.5 + emaPull * 0.4),
  );
  const targetDelta = totalBias * atr15 * 1.45,
    waves = [-0.12, 0.08, 0.32, 0.24, 0.68, 1.0],
    pts = [];
  for (let k = 0; k < 6; k++) {
    let p =
      liveP +
      targetDelta * waves[k] +
      (k % 2 === 0 ? -1 : 1) * atr15 * 0.08 * (1 - k * 0.12);
    if (p > res) p = res - (p - res) * 0.35;
    if (p < sup) p = sup + (sup - p) * 0.35;
    pts.push(p);
  }
  return pts;
}

function predict2DaysWeather(bars, k4) {
  if (!bars || bars.length < 25)
    return [
      { chg: 0.2, amp: 1.5 },
      { chg: 0.1, amp: 1.5 },
    ];
  const closes = bars.map((b) => b.c),
    e7 = calcEMA(closes, 7),
    e20 = calcEMA(closes, 20),
    r1d = calcRSI(closes, 14).slice(-1)[0] || 50;
  const slope1d =
    (e7[e7.length - 1] - e7[e7.length - 3]) / closes[closes.length - 1];
  let mom4h = 0;
  if (k4 && k4.length >= 25) {
    const c4 = k4.map((b) => b.c),
      e4 = calcEMA(c4, 20);
    mom4h = (c4[c4.length - 1] - e4[e4.length - 1]) / e4[e4.length - 1];
  }
  const score =
    (e7[e7.length - 1] > e20[e20.length - 1] ? 0.8 : -0.8) +
    slope1d * 28 +
    mom4h * 22 +
    ((50 - r1d) / 50) * 0.9;
  const chg1 = Math.max(-3.5, Math.min(3.5, score * 1.15));
  const chg2 = Math.max(
    -3.5,
    Math.min(
      3.5,
      score * 0.75 + (chg1 > 1.8 ? -0.5 : chg1 < -1.8 ? 0.5 : 0.15),
    ),
  );
  return [
    { chg: chg1, amp: Math.abs(chg1) + 1.4 },
    { chg: chg2, amp: Math.abs(chg2) + 1.4 },
  ];
}
function classifySentiment(title) {
  const t = (title || "").toLowerCase();
  const bull = [
    "launch",
    "approv",
    "adopt",
    "inflow",
    "surge",
    "rally",
    "bull",
    "partner",
    "etf",
    "cut",
  ];
  const bear = [
    "fine",
    "hack",
    "outflow",
    "ban",
    "lawsuit",
    "sec ",
    "crash",
    "plunge",
    "drop",
    "warn",
    "hike",
  ];
  const hot = [
    "fed",
    "fomc",
    "cpi",
    "pce",
    "etf",
    "sec",
    "boj",
    "rate",
    "powell",
    "blackrock",
    "tariff",
    "hack",
    "liquidat",
    "trump",
  ];
  let b = 0,
    s = 0,
    isHot = false;
  bull.forEach((w) => {
    if (t.includes(w)) b++;
  });
  bear.forEach((w) => {
    if (t.includes(w)) s++;
  });
  hot.forEach((w) => {
    if (t.includes(w)) isHot = true;
  });
  if (b > s)
    return { cls: "tag-bull", zh: "偏利好", en: "Bullish", hot: isHot };
  if (s > b)
    return { cls: "tag-bear", zh: "偏利空", en: "Bearish", hot: isHot };
  return { cls: "tag-neu", zh: "中性", en: "Neutral", hot: isHot };
}

let section = "",
  monthOffset = 0;
const feeds = new Map(),
  skipFactors = new Set();
function marketFeed(key, url, ttl = 300000) {
  const old = feeds.get(key);
  if (old && Date.now() - old.at < ttl) return old.value;
  const record = { at: Date.now(), value: null };
  feeds.set(key, record);
  get(url)
    .then((v) => (record.value = v))
    .catch(() => (record.value = false))
    .finally(() => {
      if (page === "home") renderModules();
    });
  return null;
}
function headlines() {
  const source = marketFeed(
    "news",
    "https://api.rss2json.com/v1/api.json?rss_url=" +
      encodeURIComponent("https://www.coindesk.com/arc/outboundfeeds/rss/"),
  );
  if (source === null) return null;
  const items = source?.items?.length
    ? source.items
    : marketFeed(
        "backupNews",
        "https://min-api.cryptocompare.com/data/v2/news/?lang=EN",
      )?.Data;
  return (items || [])
    .slice(0, 6)
    .map((a) => ({
      title: String(a.title),
      url: a.link || a.url,
      tag: classifySentiment(a.title),
    }));
}
function newsBlock() {
  const items = headlines();
  const events = marketFeed(
    "events",
    "https://gamma-api.polymarket.com/events?active=true&closed=false&limit=20&order=volume24hr&ascending=false",
  );
  const macro = Array.isArray(events)
    ? events
        .filter((e) => /nasdaq|s&p|fed decision|equities/i.test(e.title))
        .slice(0, 2)
    : [];
  return `<div class="details">${macro.map((e) => "<small>Polymarket · " + esc(e.title) + "</small>").join("")}${
    items?.length
      ? items
          .map((a) => {
            const safe = /^https:\/\//i.test(a.url)
              ? encodeURI(a.url).replaceAll('"', "%22")
              : "";
            return `<a class="headline" target="_blank" rel="noopener noreferrer" href="${safe}"><small>${a.tag.hot ? "● " : ""}${zh ? a.tag.zh : a.tag.en}</small>${esc(a.title)} ↗</a>`;
          })
          .join("")
      : `<small>${items === null ? t("加载中…", "Loading…") : t("快讯源不可用", "News unavailable")}</small>`
  }
 <small>${t("标题关键词分类，仅供参考", "Headline keyword tags only")}</small></div>`;
}
function contextData(s) {
  const m = market[s],
    apiDepth = marketFeed(
      "depth" + s,
      api + "depth?symbol=" + s + "&limit=50",
      60000,
    );
  return {
    k1: m.data["1h"].bars,
    k4: m.data["4h"].bars,
    k15: m.data["15m"].bars,
    depth: apiDepth,
  };
}
function factors() {
  const m = market[sym];
  if (!fresh(m) || !m.ready) return empty(message(m));
  const a = contextData(sym),
    c = m.context,
    other = market[coins.find((s) => s !== sym)];
  const { sup, res } = getSR(a.k1, m.price),
    path = predict1hPath(a, m.price, sup, res);
  const vol = (side) =>
    a.depth?.[side]?.slice(0, 30).reduce((v, b) => v + Number(b[1]), 0);
  const bid = vol("bids") / (vol("bids") + vol("asks"));
  const recent = a.k1.slice(-7, -1),
    flow = recent.reduce((v, b) => v + (2 * b.tbv - b.v) * b.c, 0);
  const rsi = m.data["15m"].r.at(-2),
    items = headlines();
  const sentiment = items?.length
    ? items.reduce(
        (n, a) =>
          n +
          (a.tag.cls === "tag-bull" ? 1 : a.tag.cls === "tag-bear" ? -1 : 0),
        0,
      ) / items.length
    : NaN;
  const sync =
    fresh(other) && other.ready ? (other.context.h1 === c.h1 ? c.h1 : 0) : NaN;
  const rows = [
    [t("4h 趋势", "4h trend"), labelDir(c.h4), c.h4, 20],
    [t("15m 动量", "15m RSI"), num(rsi, 1), (rsi - 50) / 30, 16],
    [
      t("6h 主动净买", "6h net taker buy"),
      num(flow / 1e6) + "M",
      Math.sign(flow),
      14,
    ],
    [
      t("区间位置", "Range position"),
      num(((m.price - sup) / (res - sup)) * 100, 1) + "%",
      (2 * m.price - sup - res) / (res - sup),
      14,
    ],
    [t("盘口买量", "Bid share"), num(100 * bid, 1) + "%", (bid - 0.5) * 3, 10],
    [t("快讯情绪", "Headlines"), labelDir(Math.sign(sentiment)), sentiment, 10],
    [t("1h 趋势", "1h trend"), labelDir(c.h1), c.h1, 8],
    [
      t("双币共振", "BTC / ETH"),
      sync ? labelDir(sync) : t("未共振", "Mixed"),
      sync,
      8,
    ],
  ];
  let sum = 0,
    weight = 0;
  const body = rows
    .map(([label, value, score, w], i) => {
      const valid = Number.isFinite(score),
        muted = !valid || skipFactors.has(i);
      if (!muted) {
        weight += w;
        sum += Math.max(-1, Math.min(1, score)) * w;
      }
      return button(
        "factor",
        i,
        "<small>" + label + "</small><b>" + (valid ? value : "—") + "</b>",
        muted ? "factor off" : "factor",
      );
    })
    .join("");
  const bias = weight ? sum / weight : 0;
  return `<div class="details">${detail(t("综合风向", "Composite"), weight ? labelDir(Math.abs(bias) < 0.18 ? 0 : Math.sign(bias)) : "—")}<div class="factorGrid"><div class="factors">${body}</div>${factorRadar(rows)}</div>${detail(t("支撑 / 压力", "Support / resistance"), num(sup) + " / " + num(res))}${detail(t("1h 价格情景", "1h scenario"), num(path.at(-1)))}<small>${t("点选指标参与综合评分。虚拟情景不参与入场信号。", "Toggle factors for the composite. Scenarios do not drive entries.")}</small></div>`;
}
function calendar() {
  const raw = marketFeed(
    "days" + sym,
    api + "klines?symbol=" + sym + "&interval=1d&limit=400",
    600000,
  );
  if (!raw)
    return empty(
      raw === null
        ? t("加载日线…", "Loading daily bars…")
        : t("日线暂不可用", "Daily bars unavailable"),
    );
  const days = parseK(raw),
    now = new Date(),
    start = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + monthOffset, 1),
    );
  const daily = new Map(days.map((b) => [b.t, b]));
  const cells = [];
  for (let i = 0; i < (start.getUTCDay() + 6) % 7; i++)
    cells.push("<span></span>");
  for (let i = 0; i < 31; i++) {
    const date = start.getTime() + 86400000 * i;
    if (new Date(date).getUTCMonth() !== start.getUTCMonth()) break;
    const b = daily.get(date),
      delta = b ? 100 * (b.c / b.o - 1) : null;
    cells.push(
      `<div><small>${i + 1}</small><b class="${b ? tone(delta) : ""}">${b ? num(delta, 1) + "%" : ""}</b></div>`,
    );
  }
  const m = market[sym],
    fc =
      m.ready && fresh(m) && days.length >= 26
        ? predict2DaysWeather(days.slice(0, -1), m.data["4h"].bars.slice(0, -1))
        : [];
  return `<div class="row">${button("month", -1, "‹", "text")}<b>${short(sym)} · ${start.toISOString().slice(0, 7)} UTC</b>${button("month", 1, "›", "text")}</div><div class="calendar">${(zh ? "一二三四五六日".split("") : "M T W T F S S".split(" ")).map((x) => "<small>" + x + "</small>").join("")}${cells.join("")}</div><small>${t("今日未收盘 · 未来两日情景估算", "Today open · Next two days, model estimates")} ${fc.map((f) => pct(f.chg)).join(" / ")}</small>`;
}
function pairDesk() {
  return coins
    .map((s) => {
      const m = market[s];
      if (!m?.ready || !fresh(m)) return empty(short(s) + " · " + message(m));
      const q = m.rows.find((a) => a.id === selected[s]),
        rows = m.rows.filter((a) => valid(a, m));
      const c = m.data["1h"].bars.slice(-48).map((b) => b.c),
        lo = Math.min(...c),
        span = Math.max(...c) - lo || 1;
      return `<div class="pairDesk"><div class="row"><button class="pairGoto" data-do="${s}">${short(s)} · ${num(m.price)}</button><svg width="90" height="30" viewBox="0 0 96 30"><polyline fill="none" stroke="currentColor" stroke-width="1.5" points="${c.map((v, i) => 2 * i + "," + (28 - ((v - lo) / span) * 26)).join(" ")}"/></svg>${button("pairPlan", s, t("开仓计划", "Plan"), "text")}</div>
 ${detail(name(q), signalText(q, m) + " · " + side(q.dir))}<small>${t("观察位", "Reference")} ${num(q.level)} · ${t("已触发", "Signals")} · ${rows.map((a) => name(a)).join(" / ") || "—"}</small></div>`;
    })
    .join("");
}
const moduleList = () => [
  ["pair", t("双币监测", "Pairs")],
  ["factors", t("多维行情", "Factors")],
  ["calendar", t("行情月历", "Calendar")],
  ["news", t("市场快讯", "News")],
  ["simulation", t("模拟盘", "Simulator")],
  ["size", t("仓位计算", "Sizing")],
];
function renderModules() {
  const area = $("#modules");
  area.hidden = page !== "home";
  if (area.hidden) return;
  const list = moduleList();
  html(
    "#moduleNav",
    list
      .map(([id, label]) =>
        button("module", id, label, section === id ? "active" : ""),
      )
      .join(""),
  );
  const duo = $("#panel-pair");
  if (!section && duo.parentElement !== area)
    area.insertBefore(duo, $("#moduleNav").nextSibling);
  if (section && duo.parentElement === area)
    $("#panels").prepend(duo);
  const show = section
    ? [section]
    : ["pair", "factors", "calendar", "news"];
  for (const [id, fn] of Object.entries({
    pair: pairDesk,
    factors,
    calendar,
    news: newsBlock,
  })) {
    const el = $("#panel-" + id);
    el.hidden = !show.includes(id);
    if (!el.hidden)
      html(
        "#panel-" + id,
        "<h3>" + list.find((a) => a[0] === id)[1] + "</h3>" + fn(),
      );
  }
}
function showModule(id) {
  $("dialog").close();
  if (id === "size") {
    const m = market[sym];
    if (!m?.ready || !fresh(m)) return toast(message(m));
    return openPlan(selected[sym]);
  }
  if (id === "simulation") {
    page = "lab";
    render();
    return $("#list").scrollIntoView();
  }
  page = "home";
  section = section === id ? "" : id;
  render();
  if (section) $("#panel-" + id).scrollIntoView({ block: "nearest" });
}

function factorRadar(rows) {
  const groups = [
    [t("趋势","Trend"),0,6], [t("动量","RSI"),1],
    [t("买盘","Buying"),2,4], [t("区间","Range"),3],
    [t("情绪","News"),5], [t("共振","Sync"),7]
  ];
  const scores = groups.map(([, ...ids]) => {
    let sum = 0, weight = 0;
    for (const i of ids) {
      const [, , value, w] = rows[i];
      if (skipFactors.has(i) || !Number.isFinite(value)) continue;
      sum += Math.max(-1, Math.min(1,value))*w;
      weight += w;
    }
    return weight ? sum/weight : null;
  });
  const point = (i,r) => [160+Math.sin(i*Math.PI/3)*r,124-Math.cos(i*Math.PI/3)*r];
  const polygon = radii => radii.map((r,i)=>point(i,r).join(",")).join(" ");
  const ring = r => polygon(groups.map(()=>r));

  const radii = scores.map(v=>92*Math.abs(v ?? 0));
  const caption = t("绿多 · 红空 · 越外越强，虚线为 50%","Green bullish · Red bearish · Dashed ring 50%");
  const color = v => v>0 ? "var(--green)" : v<0 ? "var(--red)" : "var(--dim)";
  const labels = scores.map(v=> {
    if (v===null) return "—";
    if (!v) return t("中性","Neutral");
    const pct = Math.round(Math.abs(v)*100);
    return (v>0?t("多 ","Bull "):t("空 ","Bear "))+(pct || "&lt;1")+"%";
  });
  const description = groups.map(([name],i)=>name+" "+labels[i]).join(", ");
  let svg = '<svg viewBox="-8 -16 336 280" role="img" aria-label="'+caption+' · '+description+'">';
  for (const r of [23,46,69,92])
    svg += '<polygon points="'+ring(r)+'" fill="none" stroke="'+(r===46?'var(--dim)" stroke-dasharray="3 4':'var(--line)')+'"/>';
  for (let i=0;i<6;i++) {
    svg += '<path d="M160 124L'+point(i,92)+'" stroke="var(--line)"/>';
    const j = (i+1)%6;
    if (scores[i]===null || scores[j]===null) continue;
    const a=point(i,radii[i]), b=point(j,radii[j]);
    const mid=[(a[0]+b[0])/2,(a[1]+b[1])/2];
    for (const [p,k] of [[a,i],[b,j]]) {
      const shade=color(scores[k]);
      svg += '<path d="M160 124L'+p+'L'+mid+'Z" fill="'+shade+'" fill-opacity=".15"/>'+
        '<path d="M'+p+'L'+mid+'" stroke="'+shade+'" stroke-width="2"/>';
    }
  }
  groups.forEach(([label],i)=>{
    const [x,y]=point(i,radii[i]), [tx,ty]=point(i,i%3===0?118:130);
    const shade=color(scores[i]);
    if (radii[i]>0)
      svg += '<path d="M160 124L'+x+' '+y+'" stroke="'+shade+'" stroke-width="2"/><circle cx="'+x+'" cy="'+y+'" r="4" fill="'+shade+'"/>';
    svg += '<g text-anchor="middle" font-size="13"><text x="'+tx+'" y="'+(ty-3)+'" fill="var(--ink)">'+label+'</text>'+
      '<text x="'+tx+'" y="'+(ty+13)+'" font-weight="600" fill="'+shade+'">'+labels[i]+'</text></g>';
  });
  return '<figure class="factorPlot">'+svg+'</svg><figcaption>'+caption+'</figcaption></figure>';
}

const parseK = (raw) =>
  raw.map((x) => ({
    t: +x[0],
    o: +x[1],
    h: +x[2],
    l: +x[3],
    c: +x[4],
    v: +x[5] || 0,
    tbv: +x[9] || 0,
  }));

function calcEMA(closes, p) {
  const k = 2 / (p + 1),
    res = [closes[0]];
  for (let i = 1; i < closes.length; i++)
    res.push(closes[i] * k + res[i - 1] * (1 - k));
  return res;
}
function calcBoll(closes, p = 20) {
  const up = new Array(closes.length).fill(null),
    dn = new Array(closes.length).fill(null);
  for (let i = p - 1; i < closes.length; i++) {
    let sum = 0;
    for (let j = i - p + 1; j <= i; j++) sum += closes[j];
    const m = sum / p;
    let v = 0;
    for (let j = i - p + 1; j <= i; j++) v += (closes[j] - m) ** 2;
    const sd = Math.sqrt(v / p);
    up[i] = m + 2 * sd;
    dn[i] = m - 2 * sd;
  }
  return { up, dn };
}
function calcRSI(closes, p = 14) {
  let g = 0,
    l = 0;
  for (let i = 1; i <= p; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) g += d;
    else l -= d;
  }
  let ag = g / p,
    al = l / p;
  const out = new Array(closes.length).fill(null);
  out[p] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = p + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (p - 1) + Math.max(d, 0)) / p;
    al = (al * (p - 1) + Math.max(-d, 0)) / p;
    out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return out;
}
function calcMACD(closes) {
  const e12 = calcEMA(closes, 12),
    e26 = calcEMA(closes, 26);
  const dif = closes.map((_, i) => e12[i] - e26[i]);
  const dea = calcEMA(dif, 9);
  return { dif, dea };
}
function calcATR(bars, p = 14) {
  if (!bars || bars.length < p + 2) return 0;
  const trs = [bars[0].h - bars[0].l];
  for (let i = 1; i < bars.length; i++)
    trs.push(
      Math.max(
        bars[i].h - bars[i].l,
        Math.abs(bars[i].h - bars[i - 1].c),
        Math.abs(bars[i].l - bars[i - 1].c),
      ),
    );
  let a = trs.slice(1, p + 1).reduce((s, x) => s + x, 0) / p;
  for (let i = p + 1; i < trs.length; i++) a = (a * (p - 1) + trs[i]) / p;
  return a;
}
function calcSupertrend(bars, p = 10, mult = 3) {
  const dir = new Array(bars.length).fill(1),
    line = new Array(bars.length).fill(bars[0]?.c || 0);
  if (bars.length < p + 2) return { dir, line };
  const atr = new Array(bars.length).fill(0);
  let sum = 0;
  for (let i = 1; i < bars.length; i++) {
    const tr = Math.max(
      bars[i].h - bars[i].l,
      Math.abs(bars[i].h - bars[i - 1].c),
      Math.abs(bars[i].l - bars[i - 1].c),
    );
    if (i <= p) {
      sum += tr;
      if (i === p) atr[i] = sum / p;
    } else atr[i] = (atr[i - 1] * (p - 1) + tr) / p;
  }
  let fUp = 0,
    fDn = 0,
    d = 1;
  for (let i = p; i < bars.length; i++) {
    const hl2 = (bars[i].h + bars[i].l) / 2,
      bUp = hl2 + mult * atr[i],
      bDn = hl2 - mult * atr[i];
    fUp = i === p || bUp < fUp || bars[i - 1].c > fUp ? bUp : fUp;
    fDn = i === p || bDn > fDn || bars[i - 1].c < fDn ? bDn : fDn;
    if (d === 1 && bars[i].c < fDn) d = -1;
    else if (d === -1 && bars[i].c > fUp) d = 1;
    dir[i] = d;
    line[i] = d === 1 ? fDn : fUp;
  }
  return { dir, line };
}
const hour = 3600000,
  intervals = { "15m": hour / 4, "1h": hour, "4h": hour * 4 };
function indicators(bars) {
  const c = bars.map((b) => b.c),
    ema = {};
  for (const n of [9, 20, 21, 50, 144, 169, 200]) ema[n] = calcEMA(c, n);
  return {
    bars,
    ema,
    r: calcRSI(c),
    bb: calcBoll(c),
    mac: calcMACD(c),
    st: calcSupertrend(bars),
  };
}
// Evaluate both live and historical signals at the instant the child candle closes.
function scan(data, tf, i) {
  const a = data[tf],
    fast = tf === "15m",
    parent = fast ? "1h" : "4h",
    p = data[parent],
    b = a.bars[i],
    prev = a.bars[i - 1],
    end = b.t + intervals[tf];
  const j = Math.floor((end - p.bars[0].t) / intervals[parent]) - 1;
  if (j < 200 || i < 170 || !p.bars[j]) return [];
  const e = a.ema[20][i],
    r = a.r[i],
    pc = p.bars[j].c,
    pe = p.ema[20][j],
    pf = p.ema[50][j],
    slow = p.ema[200][j],
    st = p.st.dir[j];
  const sign = Math.sign,
    trend = sign(pc - pe),
    slope = sign(pe - p.ema[20][j - 1]),
    d = sign(pc - slow),
    body = sign(b.c - b.o);
  const aligned =
    trend === sign(pe - pf) && trend === sign(pf - slow) ? trend : 0;
  const recent = a.bars.slice(i - 20, i),
    high = (n = 20) => Math.max(...recent.slice(-n).map((x) => x.h)),
    low = (n = 20) => Math.min(...recent.slice(-n).map((x) => x.l));
  const hi = high(),
    lo = low(),
    vol = recent.reduce((s, x) => s + x.v, 0) / 20;
  const results = [];
  function add(id, zh, en, dir, level, rule, ok, mult = 2) {
    const entry = b.c,
      sl = dir > 0 ? lowStop() : highStop(),
      risk = Math.abs(entry - sl);
    function lowStop() {
      return Math.min(b.l, low(2)) * 0.998;
    }
    function highStop() {
      return Math.max(b.h, high(2)) * 1.002;
    }
    const safe =
      risk / entry <= 0.035 &&
      risk / entry >= 0.002 &&
      (b.h - b.l) / entry < 0.03;
    results.push({
      id,
      zh,
      en,
      dir,
      level,
      rule,
      ok: !!ok,
      safe,
      signal: !!(dir && ok && safe),
      tf,
      entry,
      sl,
      tp: entry + dir * risk * mult,
      risk,
      end,
      mult,
    });
  }
  const bounce = (x, l = e) =>
    x === body &&
    (b.c - l) * x > 0 &&
    (x > 0 ? b.l <= l * 1.003 : b.h >= l * 0.997);
  const pull = (x) =>
    bounce(x) ||
    (body === x &&
      (b.c - e) * x > 0 &&
      (x > 0
        ? prev.l <= a.ema[20][i - 1] * 1.003
        : prev.h >= a.ema[20][i - 1] * 0.997));
  const edge = (x) => (x > 0 ? hi : lo);
  const cross = (x, y, z) =>
    x * (y[i] - z[i]) > 0 && x * (y[i - 1] - z[i - 1]) <= 0;
  if (fast) {
    add(
      "short_aligned",
      "短线回踩",
      "Fast pullback",
      aligned,
      e,
      [
        "1h 均线排列，回踩 EMA20 后顺势收盘",
        "1h EMA stack, directional EMA20 retest",
      ],
      pull(aligned),
    );
    add(
      "gold_pit",
      "RSI 拐点",
      "RSI pivot",
      trend,
      prev.c,
      [
        "顺 1h 趋势，RSI 从 36 下或 64 上反转并同向收盘",
        "1h trend, RSI turns from below 36 or above 64 with candle",
      ],
      body === trend &&
        (trend > 0
          ? a.r[i - 1] < 36 && r > a.r[i - 1]
          : a.r[i - 1] > 64 && r < a.r[i - 1]),
    );
    const x =
      b.l < low(12)
        ? 1
        : b.h > high(12)
          ? -1
          : sign(high(12) + low(12) - 2 * b.c);
    add(
      "fake_2b",
      "假突破反转",
      "Failed breakout",
      x,
      x > 0 ? low(12) : high(12),
      [
        "刺穿 12 根区间后反向收回",
        "Reject a 12-bar extreme and close back inside",
      ],
      body === x &&
        b.c > low(12) &&
        b.c < high(12) &&
        (x > 0 ? b.l < low(12) : b.h > high(12)),
    );
    const v = recent.reduce((s, k) => s + k.c * k.v, 0) / (20 * vol || 1);
    add(
      "vwma",
      "量加权均线收复",
      "VWMA reclaim",
      trend,
      v,
      [
        "顺 1h 趋势，放量穿越前 20 根 VWMA",
        "1h trend, cross prior VWMA20 on above-average volume",
      ],
      vol > 0 &&
        b.v > vol &&
        (prev.c - v) * trend <= 0 &&
        (b.c - v) * trend > 0,
    );
    return results;
  }
  const swing = trend === slope ? trend : 0;
  add(
    "mid_rsi",
    "趋势回踩 · RSI",
    "RSI pullback",
    swing,
    e,
    [
      "顺 4h 趋势回踩 EMA20，同向收盘，RSI 多 35–58 / 空 42–65",
      "4h trend, EMA20 retest and directional close, RSI 35–58 long / 42–65 short",
    ],
    pull(swing) && (swing > 0 ? r >= 35 && r <= 58 : r >= 42 && r <= 65),
  );
  add(
    "supertrend_4h1h",
    "超级趋势",
    "Supertrend",
    st,
    a.st.line[i],
    ["1h 超级趋势翻转至 4h 方向", "1h Supertrend flips to match 4h"],
    a.st.dir[i] === st && a.st.dir[i - 1] !== st,
  );
  add(
    "volume",
    "放量突破",
    "Volume breakout",
    trend,
    edge(trend),
    [
      "顺 4h 趋势突破 20 根区间，成交量超过均量 1.5 倍",
      "4h trend, 20-bar break with volume above 1.5× average",
    ],
    (b.c - edge(trend)) * trend > 0 && b.v > vol * 1.5,
    2.5,
  );
  const top = Math.max(a.ema[144][i], a.ema[169][i]),
    bot = Math.min(a.ema[144][i], a.ema[169][i]),
    vx = e > top ? 1 : e < bot ? -1 : 0;
  add(
    "vegas_tunnel",
    "维加斯隧道",
    "Vegas tunnel",
    vx,
    vx > 0 ? top : bot,
    [
      "EMA20 在隧道外，回踩 144/169 边界后同向收盘",
      "EMA20 outside, directional bounce off EMA144/169",
    ],
    bounce(vx, vx > 0 ? top : bot),
    2.2,
  );
  add(
    "turtle_donchian",
    "海龟通道",
    "Donchian",
    d,
    edge(d),
    [
      "顺 4h EMA200 方向突破 20 根区间",
      "Break 20-bar range with 4h EMA200 bias",
    ],
    (b.c - edge(d)) * d > 0,
    2.5,
  );
  add(
    "st_ema_pullback",
    "超级趋势回踩",
    "ST pullback",
    d === st ? d : 0,
    e,
    [
      "4h 超级趋势与 EMA200 一致，回踩 EMA20 后同向收盘",
      "4h ST and EMA200 agree, directional EMA20 bounce",
    ],
    bounce(d),
    2.5,
  );
  add(
    "macd_zero",
    "MACD 交叉",
    "MACD cross",
    trend,
    e,
    [
      "顺 4h 趋势，MACD 快慢线交叉",
      "MACD crosses signal in 4h trend direction",
    ],
    cross(trend, a.mac.dif, a.mac.dea),
  );
  const f = sign(pc - pf);
  add(
    "ema9_21_cross",
    "双均线交叉",
    "EMA crossover",
    f,
    a.ema[21][i],
    [
      "顺 4h EMA50 方向，EMA9 穿过 EMA21",
      "EMA9 crosses EMA21 with 4h EMA50 bias",
    ],
    cross(f, a.ema[9], a.ema[21]),
  );
  const rev = sign(e - b.c),
    band = rev > 0 ? a.bb.dn[i] : a.bb.up[i];
  add(
    "boll_rev",
    "布林回归",
    "Bollinger reversal",
    rev,
    band,
    [
      "刺穿外轨后反向收回，RSI < 38 或 > 62",
      "Reject outer band, RSI < 38 or > 62",
    ],
    body === rev &&
      (rev > 0
        ? b.l < band && b.c > band && r < 38
        : b.h > band && b.c < band && r > 62),
  );
  const night = sign(50 - r);
  add(
    "night_owl",
    "夜间反转",
    "Night reversal",
    night,
    e,
    [
      "北京时间 00–08 时，RSI < 35 或 > 65 且反向收盘",
      "00–08 UTC+8, RSI < 35 or > 65, reversal candle",
    ],
    (end / hour + 8) % 24 <= 8 && body === night && (r < 35 || r > 65),
  );
  add(
    "mid_fixed15",
    "波段回踩",
    "Swing retest",
    swing,
    e,
    [
      "顺 4h 斜率，回踩 EMA20 后同向收盘",
      "Follow 4h slope, directional EMA20 retest",
    ],
    pull(swing),
    1.5,
  );
  add(
    "mid_aligned",
    "均线共振",
    "EMA alignment",
    aligned,
    e,
    [
      "4h 均线排列，回踩 EMA20 后同向收盘",
      "4h EMA stack, directional EMA20 retest",
    ],
    pull(aligned),
  );
  const br = sign(b.c - e);
  add(
    "breakout",
    "区间突破",
    "Range breakout",
    br,
    edge(br),
    [
      "顺 EMA20 方向收盘突破 20 根区间",
      "Close outside 20-bar range with EMA20 bias",
    ],
    (b.c - edge(br)) * br > 0,
    1.5,
  );
  add(
    "inside",
    "内包线突破",
    "Inside bar",
    trend,
    trend > 0 ? prev.h : prev.l,
    [
      "前一根为内包线，顺 4h 趋势收盘突破其边界",
      "Break previous inside bar with 4h trend",
    ],
    prev.h < a.bars[i - 2].h &&
      prev.l > a.bars[i - 2].l &&
      (trend > 0 ? b.c > prev.h : b.c < prev.l),
  );
  return results;
}
function backtest(data, days = 7) {
  const stats = {};
  for (const tf of ["1h", "15m"]) {
    const bars = data[tf].bars;
    for (
      let i = bars.length - 1 - (days * 24 * hour) / intervals[tf];
      i < bars.length - 1;
      i++
    ) {
      for (const q of scan(data, tf, i)) {
        const s = (stats[q.id] ??= {
          n: 0,
          w: 0,
          net: 0,
          peak: 0,
          dd: 0,
          trades: [],
        });
        const pos = s.pos,
          b = bars[i];
        if (pos) {
          const stop = pos.dir > 0 ? b.l <= pos.sl : b.h >= pos.sl,
            hit = pos.dir > 0 ? b.h >= pos.tp : b.l <= pos.tp;
          if (!stop && !hit) continue;
          const result =
            (stop ? -1 : pos.mult) - (0.001 * pos.entry) / pos.risk;
          s.n++;
          s.w += Number(result > 0);
          s.net += result;
          s.peak = Math.max(s.peak, s.net);
          s.dd = Math.max(s.dd, s.peak - s.net);
          s.trades.push({
            start: pos.end,
            end: q.end,
            dir: pos.dir,
            entry: pos.entry,
            exit: stop ? pos.sl : pos.tp,
            result,
          });
          s.pos = null;
        }
        if (q.signal) s.pos = q;
      }
    }
  }
  return stats;
}

const originalStrategies = {
  supertrend_4h1h: {
    zh: "超级趋势追踪 (4H+1H)",
    en: "4H+1H Supertrend",
    tf: "1h",
    mode: "supertrend",
  },
  vegas_tunnel: {
    zh: "维加斯隧道 (EMA144/169)",
    en: "Vegas Tunnel 2.2R",
    tf: "1h",
    mode: "fixed",
  },
  turtle_donchian: {
    zh: "海龟唐奇安 (20高突破)",
    en: "Turtle Donchian 2.5R",
    tf: "1h",
    mode: "fixed",
  },
  st_ema_pullback: {
    zh: "趋势回踩大波段 (2.5R)",
    en: "ST+EMA200 Pullback",
    tf: "1h",
    mode: "fixed",
  },
  macd_zero: {
    zh: "MACD 零轴顺势 (2.0R)",
    en: "MACD Zero-Axis",
    tf: "1h",
    mode: "fixed",
  },
  ema9_21_cross: {
    zh: "双均线极速交叉 (9/21)",
    en: "EMA 9/21 Trail",
    tf: "1h",
    mode: "supertrend",
  },
  mid_rsi: {
    zh: "波段推荐 (4H+1H+RSI)",
    en: "Swing (4H+1H+RSI)",
    tf: "1h",
    mode: "split",
  },
  short_aligned: {
    zh: "超短线 (1H三线+15m)",
    en: "Scalp (1H+15m)",
    tf: "15m",
    mode: "split",
  },
  gold_pit: {
    zh: "黄金坑 (1H+15m RSI)",
    en: "Gold Pit RSI",
    tf: "15m",
    mode: "split",
  },
  night_owl: {
    zh: "熬鹰专属 (0-8点回归)",
    en: "Night Owl Rev",
    tf: "1h",
    mode: "split",
  },
  mid_fixed15: {
    zh: "懒人固定1.5倍",
    en: "Fixed 1.5R",
    tf: "1h",
    mode: "fixed",
  },
  mid_aligned: {
    zh: "强趋势 (4H三线)",
    en: "4H Aligned",
    tf: "1h",
    mode: "split",
  },
  boll_rev: {
    zh: "邪修·布林外轨反包",
    en: "Boll Outer Rev",
    tf: "1h",
    mode: "split",
  },
  breakout: {
    zh: "突破追单 (1H破20根)",
    en: "1H Breakout",
    tf: "1h",
    mode: "fixed",
  },
  fake_2b: {
    zh: "主播最爱·15m假突破2B",
    en: "15m 2B Trap",
    tf: "15m",
    mode: "split",
  },
};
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
  const atr14 = calcATR(bars, 14);
  return {
    bars,
    ema,
    atr: atr14,
    atr14,
    atr50: calcATR(bars, 50),
    r: calcRSI(c),
    bb: calcBoll(c),
    mac: calcMACD(c),
    st: calcSupertrend(bars),
  };
}
const scanFrames = ["4h","1h","15m"];
const pairDefaults = { XAUUSDT:"h4_mid_aligned", XAGUSDT:"h4_mid_aligned", NVDAUSDT:"h4_mid_aligned", TSLAUSDT:"h4_mid_aligned", BTCUSDT:"donchian30_break", ETHUSDT:"inside", SOLUSDT:"h4_mid_aligned", BNBUSDT:"h4_mid_aligned", BTWUSDT:"ofi_mom_long", ZECUSDT:"donchian30_break" };
const slowRules = new Set(["mid_rsi","mid_aligned","macd_zero","inside"]);
function frameLabel(q) {
  return q.id==="adaptive_fast"?"15m":q.tf==="4h" ? "4h" : (q.tf==="15m" ? "1h → 15m" : "4h → 1h");
}
// Evaluate both live and historical signals at the instant the child candle closes.
// Freeze the boundary before the sweep. A new extreme needs time to become a level.
function rejectionSetup(bars,i){
  const sweep=bars[i-1],confirm=bars[i],box=bars.slice(i-13,i-1);
  const low=Math.min(...box.map(x=>x.l)),high=Math.max(...box.map(x=>x.h));
  const dir=sweep.l<low&&sweep.h<=high?1:sweep.h>high&&sweep.l>=low?-1:0;
  const level=dir>0?low:high;
  const span=high-low,range=sweep.h-sweep.l;
  const mature=dir>0?box.slice(0,-2).some(x=>x.l===low):box.slice(0,-2).some(x=>x.h===high);
  const wick=dir>0?Math.min(sweep.o,sweep.c)-sweep.l:sweep.h-Math.max(sweep.o,sweep.c);
  const reclaimed=!!dir&&mature&&span>0&&range>0&&wick>=range*.25&&
    (sweep.c-sweep.o)*dir>0&&(sweep.c-level)*dir>=span*.08&&sweep.c>low&&sweep.c<high;
  // Do not fade a second push while closes still hold beyond the prior range.
  let accepted=false;
  if(reclaimed){
    for(let j=i-4;j>=Math.max(i-13,12);j--){
      const base=bars.slice(j-12,j);
      const edge=dir>0?Math.min(...base.map(x=>x.l)):Math.max(...base.map(x=>x.h));
      if(bars.slice(j,i+1).every(x=>(x.c-edge)*dir<0)){accepted=true;break}
    }
  }
  const held=reclaimed&&!accepted&&(confirm.c-sweep.c)*dir>0&&(confirm.c-level)*dir>0&&
    (dir>0?confirm.l>=level:confirm.h<=level)&&confirm.c>low&&confirm.c<high;
  return {dir,level,held,reclaimed};
}
// Short horizon uses only closed 15m bars. The swing model has a 4h direction gate.
function adaptiveSetup(a,i,fast,parentDir){
  const bars=a.bars,b=bars[i],horizon=fast?4:12;
  function signals(k){
    const x=bars[k],prev=bars[k-1],mean=a.ema[20][k];
    const d=Math.sign(x.c-x.o),range=x.h-x.l;
    const edge=d>0?x.h-x.c:x.c-x.l;
    if(fast){
      const move=n=>x.c/bars[k-n].c-1;
      if(!range||!d)return [0,0,0];
      return [
        d*move(48)<-.003?d:0,
        d*move(12)<-.005?d:0,
        d*move(4)>.005&&x.v>prev.v?d:0
      ];
    }
    if(!d||!range||edge>range*.38)return [0,0];
    const impulse=(x.c-bars[k-4].c)*d;
    return [
      impulse>0&&x.v>prev.v&&Math.abs(x.o-x.c)>range*.55?d:0,
      (prev.c-mean)*d<0&&(x.c-mean)*d>=0?d:0
    ];
  }
  const now=signals(i),sum=[0,0,0],n=[0,0,0];

  if(now.some(Boolean)){
    // A prediction is scored only after its complete observation window has closed.
    for(let k=i-120;k<i-horizon;k++){
      const past=signals(k);
      for(let j=0;j<now.length;j++)if(now[j]&&past[j]){
        const r=past[j]*(bars[k+horizon].c/bars[k].c-1)-.0014;
        sum[j]+=Math.max(-.02,Math.min(.02,r));n[j]++;
      }
    }
  }
  const range=bars.slice(i-14,i).reduce((v,x)=>v+x.h-x.l,0)/14;
  const risk=fast?b.c*.012:Math.max(b.c*.009,range*1.6);
  const slope=Math.sign(a.ema[20][i]-a.ema[20][i-5]);
  let best=-Infinity,expert=-1;
  for(let j=0;j<now.length;j++){
    if(!now[j]||(!fast&&(now[j]!==parentDir||now[j]!==slope)))continue;
    const score=sum[j]/(n[j]+6);
    if(score>best){best=score;expert=j}
  }
  const dir=expert<0?0:now[expert];
  const ok=!!dir&&range>0&&b.h-b.l<range*2.5&&b.v>0&&best>=(fast?-.001:-.0015);
  return {dir,risk,ok,expert};
}
function scan(data, tf, i, options = {}) {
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
  function add(id, zh, en, dir, level, rule, ok, mult = 2, adaptive=null) {
    const baseId=id;
    if (tf==="4h") {
      if (!slowRules.has(id)) return;
      id="h4_"+id;
    }
    const entry = b.c,
      sl = adaptive ? entry-dir*adaptive.risk : dir > 0 ? lowStop() : highStop(),
      risk = Math.abs(entry - sl);
    function lowStop() {
      return Math.min(b.l, low(2)) * 0.998;
    }
    function highStop() {
      return Math.max(b.h, high(2)) * 1.002;
    }
    const source = originalStrategies[baseId];
    const original = source && tf==="4h" ? {...source, tf, zh:zh+" · 4h", en:en+" · 4h"} : source;
    const mode = options.modes?.[id] ?? original?.mode ?? "fixed";
    const safe = original
      ? risk / entry >= 0.005 && risk / entry <= 0.04
      : risk / entry >= 0.002 &&
        risk / entry <= 0.035 &&
        (b.h - b.l) / entry < 0.03;
    const aliases = {
      gold_pit: "黄金坑 · RSI",
      short_aligned: "超短线回踩",
      night_owl: "熬鹰 · 夜间回归",
      fake_2b: "假突破 2B",
      mid_fixed15: "懒人固定 1.5R",
      turtle_donchian: "海龟唐奇安",
      st_ema_pullback: "趋势回踩大波段",
      macd_zero: "MACD 零轴顺势",
      mid_rsi: "波段推荐 · RSI",
      mid_aligned: "强趋势 · 三线",
      boll_rev: "布林外轨反包",
      supertrend_4h1h: "超级趋势追踪",
      ema9_21_cross: "双均线交叉 9/21",
      struct_amd: "AMD 结构 · 诱空/诱多派发",
      struct_vwap: "VWAP 结构 · 偏离回归",
      struct_liq_sweep: "流动性扫损 · 前日高低",
    };

    const breakout=["volume","breakout","inside","turtle_donchian","swing_channel","lab_drive","lab_squeeze","lab_retest"].includes(baseId);
    const closeStrength=(dir>0?b.c-b.l:b.h-b.c)/Math.max(b.h-b.l,1e-9);
    let block=null;
    if(ok&&dir){
      if(!adaptive&&!breakout&&aligned===-dir&&slope===-dir)block="trend";
      else if(breakout&&(body!==dir||closeStrength<.65))block="weak";

    }
    results.push({block,adaptive:!!adaptive,expert:adaptive?.expert,
      id,
      baseId,
      zh: (aliases[baseId] || zh)+(tf==="4h"?" · 4h":""),
      en: en+(tf==="4h"?" · 4h":""),
      alias: zh,
      mode,
      original,
      experimental: id.startsWith("lab_"),
      stDir: a.st.dir[i],
      stLine: a.st.line[i],
      dir,
      level,
      rule,
      ok: !!ok,
      safe,
      signal: !!(dir && ok && safe && !block),
      tf,
      entry,
      sl,
      tp: entry + dir * risk * mult,
      risk,
      end,
      mult,
    });
  }
  if(tf!=="4h"){
    const model=adaptiveSetup(a,i,fast,aligned);
    const label=(fast?["12小时偏离回归","3小时快速修复","1小时放量动量"]:["放量动量","均线收复","偏离修复"])[model.expert]||"等待确认";
    const en=(fast?["12h reversion","3h recovery","1h impulse"]:["Volume impulse","Mean reclaim","Reversal"])[model.expert]||"Waiting";
    add(fast?"adaptive_fast":"adaptive_swing",fast?"自适应 · 短线":"自适应 · 中长线",
      fast?"Adaptive intraday":"Adaptive swing",model.dir,b.c,
      [label+(fast?" · 15分钟独立择机，按近期表现切换":" · 4小时方向与1小时斜率一致"),
       en+(fast?" · 15m local selection":" · aligned 4h direction and 1h slope")],
      model.ok,fast?1.6:2,model);
  }
  const bounce = (x, l = e, tol = 0.003) =>
    x === body &&
    (b.c - l) * x > 0 &&
    (x > 0 ? b.l <= l * (1 + tol) : b.h >= l * (1 - tol));
  const pull = (x, tol = 0.003) =>
    bounce(x, e, tol) ||
    (body === x &&
      (b.c - e) * x > 0 &&
      (x > 0
        ? prev.l <= a.ema[20][i - 1] * (1 + tol)
        : prev.h >= a.ema[20][i - 1] * (1 - tol)));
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
      pull(aligned, 0.002),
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
    const setup=rejectionSetup(a.bars,i);
    const x=setup.dir||sign(high(12)+low(12)-2*b.c);
    add("fake_2b","假突破反转","Failed breakout",x,setup.dir?setup.level:x>0?low(12):high(12),
      ["刺穿已形成的12根区间并收回，下一根守住边界并延续反转","Sweep a mature 12-bar range, reclaim and confirm on the next close"],
      setup.held);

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
    // Intraday reversal after a high-volume excursion, or continuation after consolidation.
    const range = b.h - b.l;
    const wick = body > 0 ? b.o - b.l : b.h - b.o;
    add("lab_wick", "放量长影反转", "Volume rejection", body, body>0?lo:hi,
      ["15m 刺破20根极值后收回，反向影线过半，量超均量2倍",
       "15m rejection of 20-bar extreme, wick >50%, volume >2x"],
      wick > range/2 && b.v>2*vol && (body>0 ? b.l<lo && b.c>lo : b.h>hi && b.c<hi),1.5);
    const impulse = sign(prev.c-a.bars[i-5].c);
    add("lab_drive", "日内动量延续", "Intraday drive", impulse, impulse>0?high(4):low(4),
      ["前1小时涨跌与1h趋势一致，15m 放量突破前4根且实体占六成",
       "Prior hour agrees with trend, 4-bar break on volume and 60% body"],
      impulse===trend && body===impulse && b.v>vol && Math.abs(b.c-b.o)>=range*.6 &&
      (impulse>0?b.c>high(4):b.c<low(4)));
    // AMD structure: 4h tight accumulation box -> manipulation sweep -> distribution reclaim
    const amdBox = a.bars.slice(i - 18, i - 2);
    const amdHi = Math.max(...amdBox.map(k => k.h));
    const amdLo = Math.min(...amdBox.map(k => k.l));
    const amdMid = (amdHi + amdLo) / 2;
    const amdSpan = amdHi - amdLo;
    const amdTight = amdSpan > 0 && amdSpan / b.c <= 0.025;
    const amdSweeps = a.bars.slice(i - 2, i);
    const sweepLow = amdSweeps.some(k => k.l < amdLo) && !amdSweeps.some(k => k.h > amdHi);
    const sweepHigh = amdSweeps.some(k => k.h > amdHi) && !amdSweeps.some(k => k.l < amdLo);
    const amdDir = sweepLow ? 1 : sweepHigh ? -1 : 0;
    add("struct_amd", "AMD 结构", "AMD structure", amdDir, amdDir > 0 ? amdLo : amdHi,
      ["4小时窄幅吸筹箱体被单边刺破诱盘后，放量反包站回箱体中轴",
       "4h tight accumulation swept on one side, then volume reclaim past midpoint"],
      amdTight && !!amdDir && body === amdDir && vol > 0 && b.v > vol * 1.2 &&
      (b.c - amdMid) * amdDir > 0, 2);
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
    bounce(d, e, 0.002),
    2.5,
  );
  add(
    "macd_zero",
    "MACD 交叉",
    "MACD cross",
    trend,
    e,
    [
      "顺 4h 趋势，MACD 交叉，反向 DIF 不超过价格的 0.3%",
      "MACD cross with 4h bias and 0.3% DIF filter",
    ],
    cross(trend, a.mac.dif, a.mac.dea) && trend * a.mac.dif[i] > -b.c * 0.003,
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
  const bandwidth = k => (a.bb.up[k]-a.bb.dn[k])/a.bars[k].c;
  const tight = bandwidth(i-1) < recent.reduce((n,_,k)=>n+bandwidth(i-20+k),0)/20;
  const bandEdge = body>0 ? a.bb.up[i-1] : a.bb.dn[i-1];
  add("lab_squeeze","布林收缩突破","Band expansion",body,bandEdge,
    ["前1h带宽低于20小时均值，放量收破前外轨，带宽扩大",
     "Below-average prior bandwidth, expanding break on volume"],
    tight && bandwidth(i)>bandwidth(i-1) && b.v>vol && body*(b.c-bandEdge)>0);
  const zone = sign((hi+lo)/2-b.c);
  const border = zone>0?lo+.2*(hi-lo):hi-.2*(hi-lo);
  add("lab_range","箱体边缘回归","Range rotation",zone,border,
    ["4h EMA20/50 相距小于0.6%，1h 从20小时箱体外侧两成反向收回",
     "Flat 4h EMA spread <0.6%, 1h return from outer channel fifth"],
    Math.abs(pe-pf)<.006*pc && body===zone && (b.c-border)*zone>0 &&
    (zone>0?b.l<=border:b.h>=border),1.5);
  const old = a.bars.slice(i-21,i-1);
  const pivot = trend>0?Math.max(...old.map(k=>k.h)):Math.min(...old.map(k=>k.l));
  add("lab_retest","突破后二次确认","Break and retest",trend,pivot,
    ["顺4h方向，前1h收破20小时区间，本小时回测边界并守住",
     "Prior 1h break of 20h range with 4h trend, then retest and hold"],
    trend*(prev.c-pivot)>0 && bounce(trend,pivot,0));
  const dayDir = sign(pc-p.bars[j-6].c);
  const mid = a.ema[50][i];
  add("lab_day","24h 动量再启动","24h momentum reset",dayDir,mid,
    ["过去24h方向与4h EMA200一致，1h收盘重新穿越EMA50且RSI同向越过中线或保持同侧",
     "24h move agrees with 4h EMA200 bias, 1h EMA50 recross and RSI confirmation"],
    dayDir===d && (prev.c-a.ema[50][i-1])*d<=0 && (b.c-mid)*d>0 && (r-50)*d>0,2.5);
  const bias = aligned === st ? aligned : 0;
  add("swing50", "中线 · 深回踩", "Swing EMA50", bias, a.ema[50][i],
    ["4h 三线排列与超级趋势一致，1h 回踩 EMA50 同向收盘",
     "4h EMA stack and ST agree, 1h EMA50 bounce"],
    bounce(bias, a.ema[50][i]));
  const boundary = aligned > 0 ? high(20) : low(20);
  add("swing_channel", "中线 · 通道扩张", "Swing channel", aligned, boundary,
    ["4h 三线排列，1h 收盘突破前20小时区间，成交量高于均量",
     "4h EMA stack, 1h close breaks 20h range on above-average volume"],
    (b.c - boundary) * aligned > 0 && b.v > vol);
  // UTC-day anchored VWAP ±1.5σ deviation reclaim (freeze band from prior closed bars before the sweep)
  const dayMs = 86400000, curDay = Math.floor(b.t / dayMs);
  let vSum = 0, pvSum = 0, pv2Sum = 0, dayBars = 0;
  for (let k = i - 1; k >= 0 && Math.floor(a.bars[k].t / dayMs) === curDay; k--) {
    const bk = a.bars[k], tp = (bk.h + bk.l + bk.c) / 3, vk = bk.v || 0;
    vSum += vk; pvSum += tp * vk; pv2Sum += tp * tp * vk; dayBars++;
  }
  const vwap = vSum > 0 ? pvSum / vSum : b.c;
  const vwapVar = vSum > 0 ? Math.max(0, pv2Sum / vSum - vwap * vwap) : 0;
  const vwapSd = Math.sqrt(vwapVar);
  const vwapUp = vwap + 1.5 * vwapSd, vwapDn = vwap - 1.5 * vwapSd;
  const vwapDir = vwapSd > 0 ? (b.l < vwapDn && b.c > vwapDn ? 1 : b.h > vwapUp && b.c < vwapUp ? -1 : 0) : 0;
  add("struct_vwap", "VWAP 结构", "VWAP deviation", vwapDir, vwapDir > 0 ? vwapDn : vwapUp,
    ["刺穿当日 UTC 锚定 VWAP ±1.5σ 通道后反向收回，仍有回归空间",
     "Sweep outside UTC-anchored VWAP ±1.5σ band and close back inside toward VWAP"],
    dayBars >= 3 && vwapSd > 0 && !!vwapDir && body === vwapDir && (b.c - vwap) * vwapDir < 0, 2);
  // Previous UTC day high/low liquidity sweep & rejection
  let pdh = -Infinity, pdl = Infinity, prevDayBars = 0;
  for (let k = i - 1; k >= 0; k--) {
    const bk = a.bars[k], kd = Math.floor(bk.t / dayMs);
    if (kd === curDay - 1) {
      if (bk.h > pdh) pdh = bk.h;
      if (bk.l < pdl) pdl = bk.l;
      prevDayBars++;
    } else if (kd < curDay - 1) break;
  }
  const barRange = b.h - b.l;
  const liqDir = prevDayBars >= 12 ? (b.l < pdl && b.c > pdl && !(b.h > pdh) ? 1 : b.h > pdh && b.c < pdh && !(b.l < pdl) ? -1 : 0) : 0;
  const liqWick = liqDir > 0 ? Math.min(b.o, b.c) - b.l : b.h - Math.max(b.o, b.c);
  add("struct_liq_sweep", "流动性扫损", "PDH/PDL sweep", liqDir, liqDir > 0 ? pdl : pdh,
    ["扫除前日 UTC 高/低点流动性后收回，反向影线 ≥40% 且放量确认",
     "Sweep prior UTC day high/low liquidity, reclaim inside with ≥40% wick and volume"],
    prevDayBars >= 12 && !!liqDir && barRange > 0 && liqWick >= barRange * 0.4 && vol > 0 && b.v >= vol * 1.1 && body === liqDir, 2);

  // Added from btw-scalp-lab: 1) Donchian30 + 4h Vol-Expansion Breakout (bidirectional)
  if (i >= 31) {
    let d30Hi = -Infinity, d30Lo = Infinity;
    for (let k = i - 30; k < i; k++) {
      if (a.bars[k].h > d30Hi) d30Hi = a.bars[k].h;
      if (a.bars[k].l < d30Lo) d30Lo = a.bars[k].l;
    }
    const pAtr14 = p?.atr14?.[j];
    const pAtr50 = p?.atr50?.[j];
    const volRatio4h = pAtr14 > 0 && pAtr50 > 0 ? pAtr14 / pAtr50 : null;
    const volExpOk = volRatio4h === null ? false : volRatio4h >= 0.90;
    const d30Dir = b.c > d30Hi ? 1 : b.c < d30Lo ? -1 : 0;
    const d30Risk = Math.max(b.c * 0.008, (a.atr[i] || b.c * 0.01) * 2.2);
    add("donchian30_break", "Donchian30·4h波动扩张", "Donchian30 4h vol-exp", d30Dir, d30Dir > 0 ? d30Hi : d30Lo,
      ["4h 波动扩张(ATR14/ATR50 ≥0.90)且收盘突破前 30 根高/低点，2.2×ATR 止损（btc-server 原版用 15 根反向通道出场）",
       "4h vol expansion (ATR14/ATR50 >=0.90) + 30-bar high/low close break, 2.2x ATR stop"],
      !!d30Dir && volExpOk, 3, { risk: d30Risk });
  }

  // Added from btw-scalp-lab: 2) Anti-Climax OFI Momentum Long-Only (1.3 <= vol/SMA20 <= 3.0, tbv/v >= 0.56)
  const brOfi = b.v > 0 && b.tbv > 0 ? b.tbv / b.v : null;
  const ofiVolRatio = vol > 0 ? b.v / vol : 0;
  const ofiVolOk = ofiVolRatio >= 1.3 && ofiVolRatio <= 3.0;
  const ofiBrOk = brOfi !== null && brOfi >= 0.56;
  const ofiBull = body > 0 && b.c > e && e > a.ema[50][i];
  const ofiRisk = Math.min(b.c * 0.06, Math.max(b.c * 0.008, (a.atr[i] || b.c * 0.01) * 1.8));
  add("ofi_mom_long", "反高潮吃单流纯多", "Anti-Climax OFI long", 1, e,
    ["放量 1.3×–3.0×(反高潮) + 主动买盘 tbv/v ≥56% + 阳线且 C>EMA20>EMA50，1.8×ATR 止损 / 2.5R 止盈",
     "Volume 1.3x-3.0x (anti-climax), taker buy ratio >=56%, bullish C>EMA20>EMA50, 1.8x ATR SL / 2.5R TP"],
    ofiVolOk && ofiBrOk && ofiBull, 2.5, { risk: ofiRisk });

  return results;
}
// Closed candles only. Stops already active at the open take precedence.
// A newly raised stop applies from the next candle.
function settle(pos, bar, q, options = {}) {
  const { entry, dir: d, risk, mode } = pos;
  const stop = pos.stop ?? pos.sl;
  const stopped = d > 0 ? bar.l <= stop : bar.h >= stop;
  const favorable = d > 0 ? bar.h : bar.l;
  const fraction = (options.closePct ?? 50) / 100;
  function close(exit, reason) {
    const gross = ((exit - entry) * d) / risk;
    const result =
      (pos.partial ? fraction + (1 - fraction) * gross : gross) -
      (0.001 * entry) / risk;
    return { exit, result, reason, partial: pos.partial || null };
  }
  if (stopped)
    return close(stop, pos.partial ? "be" : stop !== pos.sl ? "trail" : "sl");
  if (mode === "supertrend") {
    if (q.stDir !== d) return close(bar.c, "flip");
    if ((q.stLine - stop) * d > 0) pos.stop = q.stLine;
    return null;
  }
  if (mode === "split" && !pos.partial && d * (favorable - entry) >= risk) {
    pos.partial = { time: q.end, price: entry + d * risk, fraction };
    pos.stop =
      entry + d * Math.min(risk, (entry * (options.beBufferPct ?? 0.1)) / 100);
  }
  if (d * (favorable - pos.tp) >= 0) return close(pos.tp, "tp");
  return null;
}
function backtest(data, days = 7, options = {}) {
  const stats = {};
  for (const tf of scanFrames) {
    const bars = data[tf].bars;
    for (
      let i = bars.length - 1 - (days * 24 * hour) / intervals[tf];
      i < bars.length - 1;
      i++
    ) {
      for (const q of scan(data, tf, i, options)) {
        const s = (stats[q.id] ??= {
          n: 0,
          w: 0,
          net: 0,
          peak: 0,
          dd: 0,
          trades: [],
        });
        if (q.dir && q.ok && !q.safe) s.filtered = (s.filtered || 0) + 1;
        const variants = s.variants ??= Object.fromEntries(
          exitModes(q).map(mode => [mode, { trades: [], n: 0, w: 0, net: 0, peak: 0, dd: 0 }])
        );
        for (const mode in variants)
          advanceTrade(variants[mode], q, bars[i], options, mode);
        advanceTrade(s, q, bars[i], options, q.mode);
      }
    }
  }
  return stats;
}
function exitModes(q) {
  return q.mult > 1 ? ["fixed", "split", "supertrend"] : ["fixed", "supertrend"];
}
function advanceTrade(s, q, bar, options, mode) {
  const pos = s.pos,
    b = bar;
  if (pos) {
    const outcome = settle(pos, b, q, options);
    if (!outcome) return;
    const { result } = outcome;
    s.n++;
    s.w += Number(result > 0);
    s.net += result;
    s.peak = Math.max(s.peak, s.net);
    s.dd = Math.max(s.dd, s.peak - s.net);
    s.trades?.push({
      start: pos.end,
      end: q.end,
      dir: pos.dir,
      entry: pos.entry,
      risk: pos.risk,
      sl: pos.sl,
      ...outcome,
    });
    s.pos = null;
    return;
  }
  if (q.signal) s.pos = { ...q, mode };
}

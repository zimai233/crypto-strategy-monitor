// Linear USDT positions. Without an absolute quantity, one unit is the original lot.
const direction = (o) => (o.dir === "LONG" ? 1 : -1);
function exposure(o, price) {
  const d = direction(o),
    qty = o.qty ?? 1,
    realized = o.realized ?? 0;
  const open = d * (price - o.entry) * qty,
    stop = d * (o.sl - o.entry) * qty;
  const risk = Math.max(0, -stop),
    budget = o.budget ?? Math.abs(o.entry - (o.origSl ?? o.sl)) * qty;
  return {
    qty,
    open,
    realized,
    total: open + realized,
    stop: stop + realized,
    risk,
    budget,
    atRisk: Math.max(0, -stop - realized),
    margin: o.margin ?? (o.entry * qty) / o.lev,
  };
}
function adjustOrder(o, kind, price, fraction, sl = o.sl, tp2 = o.tp2) {
  const x = exposure(o, price),
    d = direction(o);
  if (
    ![price, sl, tp2].every((v) => v > 0 && Number.isFinite(v)) ||
    !(fraction >= 0 && Number.isFinite(fraction)) ||
    (kind === "cut" && fraction >= 1) ||
    (["cut", "roll"].includes(kind) && fraction === 0)
  )
    throw RangeError("quantity");
  const delta =
    x.qty * fraction * (kind === "cut" ? -1 : kind === "roll" ? 1 : 0);
  const qty = x.qty + delta;
  const entry = delta > 0 ? (x.qty * o.entry + price * delta) / qty : o.entry;
  if ((tp2 - entry) * d <= 0 || (tp2 - sl) * d <= 0) throw RangeError("levels");
  const realized =
    x.realized + (delta < 0 ? -delta * d * (price - o.entry) : 0);
  const margin = x.margin + (Math.max(0, delta) * price) / o.lev;
  const step = x.budget / qty;
  return {
    ...o,
    qty,
    entry,
    realized,
    margin,
    sl,
    tp2,
    budget: x.budget,
    tp1: entry + d * step,
    tp15: entry + d * step * 1.5,
  };
}
// Fraction to close at the proposed fill to keep total stop loss inside the original budget.
function trimToBudget(o, price, sl) {
  const x = exposure(o, price),
    d = direction(o);
  const excess = -(x.realized + d * (sl - o.entry) * x.qty) - x.budget;
  if (excess <= 0) return 0;
  const savings = d * (price - sl) * x.qty;
  return savings > 0 && excess <= savings ? excess / savings : null;
}
function contextFor(data) {
  const a = data["1h"],
    p = data["4h"],
    i = a.bars.length - 2,
    j = p.bars.length - 2;
  const bars = a.bars.slice(0, -1),
    atr = calcATR(bars),
    recent = bars.slice(-20),
    price = bars.at(-1).c;
  const atrRatio = atr / (calcATR(bars.slice(0, -24)) || atr);
  const trend = (series, k) => {
    const fast = series.ema[20][k],
      slow = series.ema[50][k],
      c = series.bars[k].c;
    return c > fast && fast > slow ? 1 : c < fast && fast < slow ? -1 : 0;
  };
  const h1 = trend(a, i),
    h4 = trend(p, j);
  const high = Math.max(...recent.map((b) => b.h)),
    low = Math.min(...recent.map((b) => b.l));
  return {
    atr,
    atrRatio,
    h1,
    h4,
    high,
    low,
    hot: atrRatio > 1.4 || atr / price > 0.025,
    ema: a.ema[20][i],
    rsi: a.r[i],
    last: price,
  };
}
function planFor(o, m, q, pauseRoll = false) {
  const c = m.context,
    x = exposure(o, m.price),
    d = direction(o);
  const follow = q?.mode === "supertrend";
  const opposed = q?.dir === -d || c.h4 === -d || c.h1 === -d || (follow && q.stDir === -d);
  const reversed = c.h4 === -d && c.h1 === -d && (q?.dir === -d || (follow && q.stDir === -d));
  const aligned = q?.dir === d && c.h4 === d && c.h1 === d;
  const r = x.budget ? x.total / x.budget : 0;
  const buffer = c.atr * (c.hot ? 2 : 1.5);
  const trail = follow ? q.stLine : m.price - d * buffer;
  const canTrail =
    (follow ? q.stDir === d : r >= 1 && d * (trail - o.entry) > 0) &&
    (trail - o.sl) * d > 0 &&
    (m.price - trail) * d > 0;
  const near = (m.price - o.sl) * d < 0.65 * c.atr;
  const rollSetup =
    aligned && !opposed &&
    !c.hot &&
    r >= 1 &&
    !near &&
    d * (o.tp2 - m.price) > c.atr &&
    Math.abs(m.price - c.ema) < 0.8 * c.atr &&
    x.atRisk <= x.budget;
  const roll = rollSetup && !pauseRoll;
  const protectedStop = d * (o.sl - o.entry) >= 0;
  const state =
    (m.price - o.sl) * d <= 0
      ? "stop"
      : (m.price - o.tp2) * d >= 0
        ? "target"
        : near
            ? "near"
            : x.atRisk > x.budget + 1e-8
              ? "over"
              : reversed && !canTrail && !(r>=1 && !protectedStop && d*(m.price-o.entry)>0)
                ? "reverse"
              : c.hot
                ? "volatile"
                : roll
                  ? "roll"
                  : canTrail
                    ? "trail"
                    : r >= 1 && !protectedStop && d*(m.price-o.entry)>0
                      ? "profit"
                      : "watch";
  return {
    state,
    near,
    stopAtr: c.atr>0 ? (m.price-o.sl)*d/c.atr : Infinity,
    roll,
    rollSetup,
    protectedStop,
    canTrail,
    trail,
    buffer,
    reversed,
    opposed,
    aligned,
    r,
    follow,
  };
}

// Linear-contract illustration. Round quantities down so the risk limit isn't exceeded.
function sizePlan({ equity, riskPct, margin, cap, cost, entry, sl, tp, dir }) {
  const gap = (entry - sl) * dir,
    reward = (tp - entry) * dir;
  if (
    ![equity, riskPct, margin, cap, entry, sl, tp].every(
      (v) => Number.isFinite(v) && v > 0,
    ) ||
    !Number.isFinite(cost) ||
    cost < 0 ||
    cost >= 100 ||
    riskPct > 100 ||
    margin > equity ||
    !Number.isInteger(cap) ||
    cap > 150 ||
    gap <= 0 ||
    reward <= 0 ||
    ![-1, 1].includes(dir)
  )
    return null;
  const lossPerCoin = gap + (entry * cost) / 100,
    budget = (equity * riskPct) / 100;
  const needed = (budget / lossPerCoin) * entry;
  const max = Math.min(cap, Math.floor((0.25 * entry) / lossPerCoin));
  if (max < 1) return null;
  const lev = Math.max(1, Math.min(max, Math.ceil(needed / margin)));
  const qty = Math.floor((Math.min(needed, margin * lev) / entry) * 1e8) / 1e8;
  if (!qty || !Number.isFinite(qty)) return null;
  const notional = qty * entry;
  return {
    qty,
    lev,
    notional,
    budget,
    loss: qty * lossPerCoin,
    margin: notional / lev,
    reward: qty * (reward - (entry * cost) / 100),
    max,
    limited: needed > margin * lev,
  };
}

function profitProgress(o, price, early = 60, urgent = 85) {
  const d = direction(o),
    span = d * (o.tp2 - o.entry),
    remaining = d * (o.tp2 - price);
  if (!(span > 0)) return null;
  const progress = 100 * (1 - remaining / span);
  return {
    progress,
    remaining,
    first: o.entry + (d * span * early) / 100,
    last: o.entry + (d * span * urgent) / 100,
    stage:
      remaining <= 0 || d * (price - o.sl) <= 0
        ? 0
        : progress + 1e-8 >= urgent
          ? 2
          : progress + 1e-8 >= early
            ? 1
            : 0,
  };
}

// Rebase a relative position and its ledger to the cumulative margin supplied.
function withMargin(order, margin) {
  const x = exposure(order, order.entry);
  const factor = margin/x.margin;
  if (![margin, factor, x.qty*factor].every(n=>Number.isFinite(n)&&n>0))
    throw RangeError("margin");
  return {...order, absolute:true, margin, qty:x.qty*factor,
    budget:x.budget*factor, realized:x.realized*factor,
    steps:(order.steps||[]).map(step=>{
      const copy={...step};
      for(const key of ["qty","realized","stop"])
        if(Number.isFinite(copy[key])) copy[key]*=factor;
      return copy;
    })};
}

// Keep the guidance clock on market samples, independent of repaint frequency.
const guidanceHistory = new WeakMap();
function steadyPlan(order, raw, sample, strategy) {
  if (!raw || !Number.isFinite(sample)) {
    guidanceHistory.delete(order);
    return raw;
  }
  const state = raw.state;
  let memory = guidanceHistory.get(order);
  if (!memory || memory.strategy !== strategy || sample < memory.last || sample-memory.last>35000) {
    memory = {strategy, last:sample, shown:"watch", candidate:state, since:sample};
    guidanceHistory.set(order,memory);
  }
  memory.last = sample;
  if (memory.candidate !== state) {
    memory.candidate = state;
    memory.since = sample;
  }
  // A near-stop warning stays visible until price clears a wider recovery band.
  const nearHold = memory.shown==="near" && raw.stopAtr < .85 &&
    ["watch","profit","roll","trail"].includes(state);
  if (nearHold) return {...raw,state:"near",near:true,nearHold:true,roll:false};
  const urgent = ["stop","target","reverse","over","volatile","near"].includes(state);
  if (urgent) {
    memory.shown = state;
    memory.previous = null;
  } else {
    if (memory.shown !== state && !["watch","checking"].includes(memory.shown)) {
      memory.previous = memory.shown;
      memory.previousTrail = memory.lastTrail;
      memory.shown = "checking";
      memory.since = sample;
    }
    const delay = memory.shown==="checking" ? 8000 : 4000;
    if (sample-memory.since>=delay) {
      memory.shown = state;
      memory.previous = null;
    }
  }
  if (memory.shown==="trail") memory.lastTrail=raw.trail;
  return {...raw, state:memory.shown, previous:memory.previous, previousTrail:memory.previousTrail,
    roll:memory.shown==="roll" && raw.roll,
    confirming:memory.shown!==state};
}

// Levels are anchored to the setup or market, never projected from a late fill.
const BREAKOUT_RULES=new Set(["volume","turtle_donchian","breakout","swing_channel","inside","lab_drive"]);
function referenceLevels(bars,price,entry,d,anchor){
  if(!(entry>0 && price>0 && bars?.length>=20 && [1,-1].includes(d))) return null;
  const atr=calcATR(bars);
  if(!(atr>0)) return null;
  const edge=(n,sign)=>Math.max(...bars.slice(-n).map(b=>sign>0?b.h:-b.l));
  const base=d*(anchor?.entry ?? price);
  const support=-edge(3,-d)-.2*atr;
  const stop=anchor ? d*anchor.sl : Math.max(support,base-1.5*atr);
  const ceiling=edge(20,d);
  const target=anchor ? d*anchor.tp : base+Math.min(2*(base-stop),2*atr);
  const riskDist=base-stop;
  const breakout=BREAKOUT_RULES.has(anchor?.baseId||anchor?.id);
  // Do not slash a confirmed breakout target (or crush a confirmed signal below 1R) using the 20-bar edge.
  const canCap=!breakout && anchor?.mode!=="supertrend" && !(anchor?.id && riskDist>0 && (ceiling-base)<riskDist);
  const capped=canCap && ceiling>base && ceiling<target;
  const goal=capped?ceiling:target;
  const sl=+(d*stop).toFixed(2), tp=+(d*goal).toFixed(2);
  if(!(sl>0 && tp>0 && [price,entry].every(p=>(p-sl)*d>0 && (tp-p)*d>0))) return null;
  const liveRisk=d*(entry-sl), liveReward=d*(tp-entry);
  const rr=liveRisk>0&&liveReward>0?+(liveReward/liveRisk).toFixed(2):0;
  return {sl,tp,capped,rr};
}

// Style overlays affect manual planning only. Ranked signals stay unchanged.
function quickExit(style){return style==="careful"||style==="mix"}
function styleEntry(style,m,q){
  const c=m.context,d=q?.dir,p=m.price;
  if(!["bold","mix"].includes(style)||!d||q.signal||q.expired||q.reachedEdge||q.counterLevel!=null||q.noPattern||q.safe===false||
    !c||c.hot||d!==c.h4||d!==c.h1||!(c.atr>0))return null;
  const bars=m.data["15m"].bars, b=bars.at(-1), prior=bars.slice(-5,-1);
  if(prior.length!==4||!b||d*(p-b.o)<=0)return null;
  const pivot=d>0?Math.max(...prior.map(x=>x.h)):Math.min(...prior.map(x=>x.l));
  const pull=q.preview?.ready && d*(p-q.preview.level)>0;
  const line=pull?q.preview.level:pivot;
  const gap=d*(p-line);
  const extreme=d>0?b.h:b.l;
  if(!(gap>0&&gap<=.3*c.atr)||d*(extreme-line)>.3*c.atr||(!pull&&d*(b.o-line)>0))return null;
  return {dir:d,line,pull,limit:line+d*.3*c.atr};
}
function styleLevels(style,v,entry,d){
  if(!v||!quickExit(style))return v;
  const risk=d*(entry-v.sl), room=d*(v.tp-entry);
  if(!(risk>0&&room>0))return v;
  const tp=+(entry+d*Math.min(room,risk)).toFixed(2);
  return d*(tp-entry)>0?{...v,tp}:v;
}
function styleChange(o,m){
  const style=o.style;
  if(!quickExit(style)&&style!=="bold")return null;
  const d=direction(o), e=o.entry, p=m.price, r=Math.abs(e-(o.origSl??o.sl));
  if(!r||d*(p-o.sl)<=0||d*(o.tp2-p)<=0||!(m.context?.atr>0))return null;
  const progress=(p-e)*d/r;
  const fast=quickExit(style);
  const buffer=Math.max(.15*m.context.atr,.001*p);
  let stop=o.sl,goal=o.tp2;
  const target=+(e+d*r).toFixed(2);
  // Never move a target behind price or invalidate a custom first exit.
  if(fast && d*(goal-target)>0 && d*(target-p)>buffer &&
     !(o.first&&!o.trimmed&&!o.halfClosed&&d*(o.first-target)>=0))goal=target;
  const locked=progress>=1?Math.floor((progress-.5)*4)/4:0;
  const hedge=+(e+d*Math.max(.001*e,locked*r)).toFixed(2);
  if(progress>=(fast ? .55 : 1.5)&&d*(hedge-stop)>0&&d*(p-hedge)>buffer)stop=hedge;
  return stop===o.sl&&goal===o.tp2?null:{stop,goal};
}

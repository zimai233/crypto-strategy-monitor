"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { broker } = require("./broker.cjs");
const { createNotifier, validateConfig } = require("./notify.cjs");
const { validate, compact, protocol } = require("./advisor.cjs");
const market = require("./market.cjs");
const pilot = require("./pilot.cjs");

function makeBars(count, ms, startT, fn) {
  return Array.from({ length: count }, (_, i) => {
    const t = startT + i * ms;
    const base = fn ? fn(i, t) : { o: 100, h: 101, l: 99, c: 100, v: 10 };
    return { t, tbv: (base.v || 10) * 0.5, ...base };
  });
}

test("structure strategies: family classification, closed-candle safety and live triggers", () => {
  const { engine, family, compatible } = market;
  assert.equal(family({ id: "struct_amd" }), "structure");
  assert.equal(family({ id: "struct_vwap" }), "structure");
  assert.equal(family({ id: "struct_liq_sweep" }), "structure");
  assert.equal(compatible({ id: "struct_vwap", dir: 1 }, { key: "range" }), true);
  assert.equal(compatible({ id: "struct_vwap", dir: -1 }, { key: "up" }), false);
  assert.equal(compatible({ id: "struct_vwap", dir: 1 }, { key: "up" }), true);

  // Build deterministic 15m AMD setup (bullish sweep below tight 4h box then reclaim past midpoint)
  const ms15 = 900000, ms1h = 3600000, ms4h = 14400000;
  const start = Date.UTC(2026, 11, 1, 0, 0, 0);
  const b15 = makeBars(400, ms15, start, (i) => {
    if (i >= 379 && i <= 394) return { o: 100, h: 100.6, l: 99.4, c: 100, v: 10 };
    if (i === 395) return { o: 99.8, h: 100.0, l: 98.8, c: 99.6, v: 18 }; // sweep low
    if (i === 396) return { o: 99.6, h: 100.1, l: 99.3, c: 99.8, v: 14 };
    if (i === 397) return { o: 99.6, h: 100.5, l: 99.5, c: 100.4, v: 22 }; // distribution reclaim > mid(100)
    return { o: 100, h: 100.8, l: 99.2, c: 100, v: 10 };
  });
  const b1h = makeBars(300, ms1h, start - 200 * ms1h, () => ({ o: 100, h: 101, l: 99, c: 100, v: 10 }));
  const b4h = makeBars(350, ms4h, start - 200 * ms4h, () => ({ o: 100, h: 101, l: 99, c: 100, v: 10 }));
  const data = { "15m": engine.indicators(b15), "1h": engine.indicators(b1h), "4h": engine.indicators(b4h) };
  const amd = engine.scan(data, "15m", 397).find(q => q.id === "struct_amd");
  assert.ok(amd);
  assert.equal(amd.dir, 1);
  assert.equal(amd.ok, true);

  // Verify UTC-anchored VWAP deviation reclaim and PDH/PDL liquidity sweep exist on 1h
  const dayStart = Date.UTC(2026, 11, 10, 0, 0, 0);
  const h1 = makeBars(260, ms1h, dayStart - 240 * ms1h, (i) => {
    const t = dayStart - 240 * ms1h + i * ms1h;
    const d = Math.floor(t / 86400000);
    const curD = Math.floor(dayStart / 86400000);
    // Prev day range: 98..102
    if (d === curD - 1) return { o: 100, h: 102, l: 98, c: 100, v: 10 };
    // Today bars: establish VWAP around 100 with variance, then sweep below PDL (98) and reclaim > 98 with long wick
    if (i === 240) return { o: 100, h: 101, l: 99.5, c: 100.5, v: 10 };
    if (i === 241) return { o: 100.5, h: 100.8, l: 99.0, c: 99.5, v: 10 };
    if (i === 242) return { o: 99.5, h: 100.5, l: 99.2, c: 100.2, v: 10 };
    if (i === 243) return { o: 99.0, h: 99.9, l: 97.2, c: 99.8, v: 18 };
    return { o: 100, h: 101, l: 99, c: 100, v: 10 };
  });
  const d2 = { "15m": data["15m"], "1h": engine.indicators(h1), "4h": data["4h"] };
  const h1Rows = engine.scan(d2, "1h", 243);
  const vwap = h1Rows.find(q => q.id === "struct_vwap");
  const liq = h1Rows.find(q => q.id === "struct_liq_sweep");
  assert.ok(vwap && vwap.ok && vwap.dir === 1);
  assert.ok(liq && liq.ok && liq.dir === 1);
});

test("microstructure helper computes funding/basis/OI and degrades gracefully on error", async () => {
  const ok = await market.fetchMicrostructure("BTCUSDT", async (p) =>
    p.includes("premiumIndex")
      ? { markPrice: "10010", indexPrice: "10000", lastFundingRate: "0.0001" }
      : { openInterest: "12345.6" }
  );
  assert.equal(ok.markPrice, 10010);
  assert.equal(ok.fundingRate, 0.0001);
  assert.equal(ok.basisPct, 0.1);
  assert.equal(ok.openInterest, 12345.6);

  const fail = await market.fetchMicrostructure("ETHUSDT", async () => { throw Error("offline"); });
  assert.equal(fail, null);
});

test("broker supports MARK_PRICE stops, funding reconciliation, and resilient emergency exit", async () => {
  const orders = [], calls = [];
  const symbol = "BTCUSDT";
  const posObj = { symbol, dir: 1, stop: 98, tp: 104, leverage: 2, stopWorkingType: "MARK_PRICE" };
  let livePos = null;
  const prices = async path => path.endsWith("exchangeInfo") ? { symbols: [{ symbol, status: "TRADING", contractType: "PERPETUAL", filters: [
    { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" },
    { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "100" },
    { filterType: "PRICE_FILTER", tickSize: "0.01" },
    { filterType: "MIN_NOTIONAL", notional: "5" }
  ] }] } : { price: 100, time: Date.now(), serverTime: Date.now() };

  const ex = broker(async (method, path, args = {}) => {
    calls.push({ method, path, args });
    if (path === "v1/positionSide/dual") return { dualSidePosition: false };
    if (path === "v1/symbolConfig") return [{ symbol, marginType: "ISOLATED", leverage: 2, isAutoAddMargin: false }];
    if (path === "v3/positionRisk") return livePos ? [livePos] : [];
    if (path === "v1/openOrders") return [];
    if (path === "v1/openAlgoOrders") return orders;
    if (path === "v1/order") {
      if (args.reduceOnly) { livePos = null; return { executedQty: args.quantity, status: "FILLED" }; }
      livePos = { symbol, positionSide: "BOTH", positionAmt: +args.quantity, entryPrice: 100 };
      return { symbol, clientOrderId: args.newClientOrderId, executedQty: +args.quantity, avgPrice: 100, status: "FILLED" };
    }
    if (path === "v1/algoOrder" && method === "POST") {
      const o = { ...args, positionSide: "BOTH", orderType: args.type, algoStatus: "NEW" };
      orders.push(o); return o;
    }
    if (path === "v1/userTrades") return [{ symbol, commissionAsset: "USDT", qty: 0.1, side: "BUY", realizedPnl: 0, commission: 0.02 },
      { symbol, commissionAsset: "USDT", qty: 0.1, side: "SELL", realizedPnl: 2, commission: 0.02 }];
    if (path === "v1/income") return [{ asset: "USDT", income: "-0.15" }, { asset: "USDT", income: "0.05" }];
    return [];
  }, prices);

  const q = { tf: "1h", id: "mid_rsi", signal: true, end: Date.now() - 1000, entry: 100, sl: 98, tp: 104, risk: 2, dir: 1 };
  await ex.enter(posObj, q, { amount: 100, risk: 3, minLeverage: 1, maxLeverage: 3, maxTotalNotional: 100, maxTotalMargin: 50 }, () => true, () => {});
  assert.equal(orders[0].workingType, "MARK_PRICE");
  assert.equal(orders[0].priceProtect, "true");
  assert.equal(await ex.reconcile(posObj), null);

  // Close position and verify funding fee is included in reconciled PnL
  livePos = null;
  posObj.opened = Date.now() - 60000;
  posObj.initial = 0.1;
  const receipt = await ex.reconcile(posObj);
  assert.ok(Math.abs(receipt.funding - (-0.1)) < 1e-9);
  assert.ok(Math.abs(receipt.tradePnl - 1.96) < 1e-9);
  assert.ok(Math.abs(receipt.pnl - 1.86) < 1e-9);

  // Emergency close must still reduce when exchange entryPrice drifts from local p.entry
  let emergencyHit = false, polls = 0;
  const ex2 = broker(async (method, path, args = {}) => {
    if (path === "v1/positionSide/dual") return { dualSidePosition: false };
    if (path === "v1/symbolConfig") return [{ symbol, marginType: "ISOLATED", leverage: 2, isAutoAddMargin: false }];
    if (path === "v3/positionRisk") {
      polls++;
      // First query returns empty to simulate brief sync lag, second returns drifted entryPrice
      if (polls === 1) return [];
      if (polls === 2) return [];
      return [{ symbol, positionSide: "BOTH", positionAmt: 0.5, entryPrice: 100.35 }];
    }
    if (path === "v1/openOrders") return [];
    if (path === "v1/openAlgoOrders") return [];
    if (path === "v1/order") {
      if (args.reduceOnly) { emergencyHit = true; return { executedQty: args.quantity, status: "FILLED" }; }
      return { symbol, clientOrderId: args.newClientOrderId, executedQty: 0.5, avgPrice: 100, status: "FILLED" };
    }
    if (path === "v1/algoOrder") throw Error("guard rejected");
    return [];
  }, prices);
  const p2 = { symbol, dir: 1, stop: 98, tp: 104, leverage: 2 };
  await assert.rejects(ex2.enter(p2, q, { amount: 100, risk: 3, minLeverage: 1, maxLeverage: 3, maxTotalNotional: 100, maxTotalMargin: 50 }, () => true, () => {}), /只减仓/);
  assert.equal(emergencyHit, true);
});

test("advisor requests why_this_could_fail, passes micro, and keeps backward compatibility", () => {
  const m = { symbol: "BTCUSDT", price: 100, at: 1000, context: { h4: 1, h1: 1, atr: 1, rsi: 50, ema: 99, hot: false, low: 95, high: 105 },
    micro: { fundingRate: 0.0002, basisPct: 0.05, openInterest: 500 },
    data: { "15m": { bars: Array.from({ length: 25 }, () => ({ o: 100, h: 101, l: 99, c: 100, v: 10 })) } },
    regime: { key: "up" } };
  const input = compact(m, [], null, null, false, null);
  assert.deepEqual(input.micro, { fundingRate: 0.0002, basisPct: 0.05, openInterest: 500 });
  const [prompt] = protocol(input);
  assert.match(prompt, /why_this_could_fail/);

  const v1 = validate({ action: "wait", reason: "观望", why_this_could_fail: "上方阻力接近", watch: "等回踩" }, [], null, false);
  assert.equal(v1.why_this_could_fail, "上方阻力接近");
  const v2 = validate({ action: "wait", reason: "观望", watch: "等回踩" }, [], null, false);
  assert.equal(v2.why_this_could_fail, "");
});

test("notifier validates HTTPS official domains, sends payloads, and never throws on errors", async () => {
  assert.throws(() => validateConfig({ channel: "discord", url: "http://discord.com/api/webhooks/1/a" }));
  assert.throws(() => validateConfig({ channel: "feishu", url: "https://127.0.0.1/hook" }));
  assert.throws(() => validateConfig({ channel: "feishu", url: "https://evil.example.com/hook" }));
  assert.throws(() => validateConfig({ channel: "telegram", token: "bad", chatId: "123456" }));

  const sent = [];
  const n = createNotifier(async (url, opts) => {
    sent.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, status: 200 };
  });
  n.configure({ channel: "feishu", url: "https://open.feishu.cn/open-apis/bot/v2/hook/test-123" });
  const res = await n.send("open", "模拟开仓 · BTCUSDT", "做多 2× @ 100");
  assert.equal(res.sent, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.msg_type, "text");
  assert.match(sent[0].body.content.text, /模拟开仓/);
  assert.equal(n.status().sentCount, 1);

  const failing = createNotifier(async () => { throw Error("network down"); });
  failing.configure({ channel: "discord", url: "https://discord.com/api/webhooks/123456/abcdef" });
  const errRes = await failing.send("fault", "异常");
  assert.equal(errRes.sent, false);
  assert.match(errRes.error, /network down/);
  assert.doesNotThrow(() => failing.emit("fault", "异常"));
});

test("pilot defaults disable exitOnProfit and validate stopWorkingType", () => {
  assert.equal(pilot.defaults.exitOnProfit, false);
  assert.equal(pilot.settings({ ...pilot.defaults }, false, false).exitOnProfit, false);
  assert.equal(pilot.settings({ ...pilot.defaults, stopWorkingType: "MARK_PRICE" }, false, false).stopWorkingType, "MARK_PRICE");
  assert.throws(() => pilot.settings({ ...pilot.defaults, stopWorkingType: "LAST_GUESS" }, false, false), /止损触发价类型/);
});

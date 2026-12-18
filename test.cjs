// Run with node --test test.cjs. No exchange or network required.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ctx = {};
vm.runInNewContext(
  ["engine.js", "risk.js"]
    .map((x) => fs.readFileSync(__dirname + "/" + x, "utf8"))
    .join("\n"),
  ctx,
);
const {
  adjustOrder,
  exposure,
  trimToBudget,
  sizePlan,
  indicators,
  scan,
  backtest,
  planFor,
} = ctx;
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-7, x + " != " + y);
for (const d of [1, -1]) {
  const o = {
    dir: d === 1 ? "LONG" : "SHORT",
    entry: 100,
    qty: 2,
    sl: 100 - d * 10,
    origSl: 100 - d * 10,
    tp2: 100 + d * 30,
    lev: 2,
  };
  test(o.dir + " weighted fills and fixed initial risk", () => {
    const a = adjustOrder(o, "roll", 100 + 6 * d, 0.5);
    near(a.entry, 100 + 2 * d);
    near(a.qty, 3);
    near(a.budget, 20);
    near(exposure(a, 100 + d * 6).total, 12);
    const b = adjustOrder(a, "cut", 100 + 12 * d, 0.5);
    near(b.qty, 1.5);
    near(b.realized, 15);
    near(exposure(b, 100 + 18 * d).total, 39);
    near(exposure(b, 100 + 12 * d).total, exposure(a, 100 + 12 * d).total);
    assert.throws(() => adjustOrder(o, "cut", 100, 1));
  });
  test(
    o.dir +
      " trim after widening stop preserves loss limit even on losing fills",
    () => {
      const sl = 100 - d * 20,
        fill = 100 - 5 * d;
      const fraction = trimToBudget(o, fill, sl);
      near(fraction, 2 / 3);
      const b = adjustOrder(o, "cut", fill, fraction, sl);
      near(exposure(b, sl).stop, -20);
      assert.equal(trimToBudget(o, 100 - 12 * d, sl), null);
    },
  );
  test(o.dir + " leverage bounds and fees", () => {
    const params = {
      equity: 1000,
      riskPct: 1,
      margin: 100,
      cap: 3,
      cost: 0.1,
      entry: 100,
      sl: 100 - d,
      tp: 100 + 2 * d,
      dir: d,
    };
    const v = sizePlan(params);
    assert.equal(v.lev, 3);
    near(v.margin, 100);
    near(v.loss, 3.3);
    assert.equal(sizePlan({ ...params, sl: 100 + d }), null);
    assert.equal(sizePlan({ ...params, margin: 1100 }), null);
    const capped = sizePlan({ ...params, riskPct: 10, margin: 10, cap: 100 });
    assert.ok(capped.loss <= capped.margin * 0.25);
  });
  test(
    o.dir + " stop and target take precedence over trend and volatility",
    () => {
      const m = { context: { atr: 3, h1: -d, h4: -d, hot: true }, price: o.sl };
      assert.equal(planFor(o, m, { dir: -d }).state, "stop");
      assert.equal(
        planFor(o, { ...m, price: o.tp2 }, { dir: -d }).state,
        "target",
      );
    },
  );
}
test("all strategies use closed child and parent candles only", () => {
  const data = {},
    end = 3600000 * 2000;
  for (const [k, ms, n] of [
    ["1h", 3600000, 450],
    ["4h", 14400000, 300],
    ["15m", 900000, 900],
  ]) {
    data[k] = indicators(
      Array.from({ length: n }, (_, i) => {
        const c = 100 + Math.sin(i * 0.38) * 2;
        return {
          t: end - (n - 1 - i) * ms,
          c,
          o: c - 0.3,
          h: c + 0.4,
          l: c - 0.5,
          v: 5 + (i % 13),
        };
      }),
    );
  }
  const run = () =>
    ["1h", "15m"].flatMap((tf) => scan(data, tf, data[tf].bars.length - 2));
  const rows = run(),
    before = backtest(data);
  assert.equal(new Set(rows.map((q) => q.id)).size, 18);
  assert.equal(Object.keys(before).length, 18);
  for (const [k, a] of Object.entries(data)) {
    a.bars.at(-1).c = 9999;
    data[k] = indicators(a.bars);
  }
  assert.deepEqual(run(), rows);
  assert.deepEqual(backtest(data), before);
});

for (const d of [1, -1]) {
  test("Prior alerts before final touch " + d, () => {
    const o = {
      dir: d === 1 ? "LONG" : "SHORT",
      entry: 100,
      sl: 100 - d * 6,
      tp2: 100 + d * 10,
    };
    for (const [distance, stage] of [
      [0, 0],
      [5.99, 0],
      [6, 1],
      [8.5, 2],
      [10, 0],
      [11, 0],
    ]) {
      const v = ctx.profitProgress(o, 100 + d * distance);
      assert.equal(v.stage, stage);
      near(v.remaining, 10 - distance);
    }
    assert.equal(ctx.profitProgress(o, 100 + d * 5, 40, 50).stage, 2);
  });
}

for (const d of [1, -1]) {
  const pos = () => ({
    dir: d,
    entry: 100,
    risk: 2,
    sl: 100 - 2 * d,
    tp: 100 + 4 * d,
    mode: "split",
  });
  const candle = (favorable, adverse) => ({
    h: 100 + (d > 0 ? favorable : adverse),
    l: 100 - (d > 0 ? adverse : favorable),
    c: 100 + d,
  });
  const bar = { end: 100, stDir: d, stLine: 100 + d * 0.5 };
  test("Scale-out and buffered stop " + d, () => {
    const p = pos(),
      options = { closePct: 40, beBufferPct: 0.1 };
    assert.equal(ctx.settle(p, candle(2.2, 0.5), bar, options), null);
    near(p.stop, 100 + d * 0.1);
    const outcome = ctx.settle(p, candle(1, 0), bar, options);
    assert.equal(outcome.reason, "be");
    near(outcome.result, 0.4 + 0.6 * 0.05 - 0.05);
    near(ctx.settle(pos(), candle(4.5, 0.3), bar, options).result, 1.55);
    assert.equal(ctx.settle(pos(), candle(5, 3), bar, options).reason, "sl");
  });
  test("Supertrend tracks without fixed target " + d, () => {
    const p = { ...pos(), mode: "supertrend" };
    assert.equal(ctx.settle(p, candle(5, 1), bar), null);
    near(p.stop, bar.stLine);
    assert.equal(ctx.settle(p, candle(1, 1), bar).reason, "trail");
    const other = { ...pos(), mode: "supertrend" };
    assert.equal(
      ctx.settle(other, candle(1, 0.5), { ...bar, stDir: -d }).reason,
      "flip",
    );
  });
}
test("15 original strategy identities and exit methods", () => {
  const originals = vm.runInNewContext("originalStrategies", ctx);
  assert.equal(Object.keys(originals).length, 15);
  assert.equal(originals.gold_pit.mode, "split");
  assert.equal(originals.ema9_21_cross.mode, "supertrend");
  assert.equal(originals.turtle_donchian.mode, "fixed");
});

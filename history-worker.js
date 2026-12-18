importScripts("engine.js?v=11");
self.onmessage = async ({ data: { symbol, days, cutoff, options } }) => {
  try {
    const data = {},
      jobs = [];
    for (const [tf, ms] of Object.entries(intervals)) {
      const last = Math.floor(cutoff / ms) * ms,
        count = (days * 86400000) / ms + 250;
      const bars = new Array(count);
      for (let offset = 0; offset < count; offset += 1000) {
        const n = Math.min(1000, count - offset),
          endTime = last - ms * offset + ms - 1;
        jobs.push(async () => {
          const url =
            "https://data-api.binance.vision/api/v3/klines?symbol=" +
            symbol +
            "&interval=" +
            tf +
            "&endTime=" +
            endTime +
            "&limit=" +
            n;
          const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
          if (!r.ok) throw Error("HTTP " + r.status);
          const rows = parseK(await r.json());
          if (
            rows.length !== n ||
            rows.some(
              (b, i) => b.t !== last - ms * (offset + n - i - 1) || !(b.c > 0),
            )
          )
            throw Error("Incomplete candles");
          for (let i = 0; i < n; i++) bars[count - offset - n + i] = rows[i];
        });
      }
      data[tf] = bars;
    }
    let done = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (jobs.length) {
          await jobs.shift()();
          postMessage({ progress: ++done / (done + jobs.length + 3) });
        }
      }),
    );
    for (const k of Object.keys(data)) data[k] = indicators(data[k]);
    postMessage({ stats: backtest(data, days, options) });
  } catch (e) {
    postMessage({ error: e.message });
  }
};

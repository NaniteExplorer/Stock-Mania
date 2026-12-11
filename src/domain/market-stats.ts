/**
 * Statistics for the public analysis page, computed from price history (plan:
 * _architecture/requirements/public-stock-explorer.md, "Analysis chart" section).
 *
 * Pure and display-only. Missing inputs give `null`, never 0.
 */

export interface StatBar {
  /** Epoch ms, ascending. */
  t: number;
  c: number;
  v: number | null;
}

const DAY = 86_400_000;

/**
 * Percent change from the last close at or before `fromT` to the latest close.
 * History that starts up to `slackMs` (default 7 days) after `fromT` uses its
 * first bar — a 5-year window rarely contains the exact 5-years-ago session.
 * Null if history doesn't reach back that far.
 */
export function returnSince(bars: ReadonlyArray<StatBar>, fromT: number, slackMs = 7 * DAY): number | null {
  if (bars.length < 2) return null;
  const last = bars[bars.length - 1];
  if (bars[0].t > fromT + slackMs) return null;
  let base: StatBar | null = bars[0];
  for (const b of bars) {
    if (b.t <= fromT) base = b;
    else break;
  }
  if (!base || base.c <= 0 || base === last) return null;
  return ((last.c - base.c) / base.c) * 100;
}

export type ReturnKey = "1W" | "1M" | "3M" | "YTD" | "1Y" | "5Y";

/** Returns over the standard windows, anchored at the latest bar's time. YTD anchors at the last close of the prior year (IST). */
export function periodReturns(bars: ReadonlyArray<StatBar>): Record<ReturnKey, number | null> {
  const empty = { "1W": null, "1M": null, "3M": null, YTD: null, "1Y": null, "5Y": null };
  if (bars.length < 2) return empty;
  const end = new Date(bars[bars.length - 1].t);
  const back = (months: number) => {
    const d = new Date(end);
    d.setUTCMonth(d.getUTCMonth() - months);
    return d.getTime();
  };
  const istYear = Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric" }).format(end));
  // 00:00 IST on 1 Jan = 18:30 UTC on 31 Dec; minus 1 ms = last instant of the prior year.
  const yearStart = Date.UTC(istYear, 0, 1) - 5.5 * 3_600_000 - 1;
  return {
    "1W": returnSince(bars, end.getTime() - 7 * DAY),
    "1M": returnSince(bars, back(1)),
    "3M": returnSince(bars, back(3)),
    YTD: returnSince(bars, yearStart),
    "1Y": returnSince(bars, back(12)),
    "5Y": returnSince(bars, back(60)),
  };
}

/** Where `value` sits in [low, high] as 0..1 (clamped). Null when any input is missing or the range is empty. */
export function rangePosition(value: number | null, low: number | null, high: number | null): number | null {
  if (value === null || low === null || high === null || !(high > low)) return null;
  return Math.min(1, Math.max(0, (value - low) / (high - low)));
}

/** Mean volume over the last `n` bars that report volume. Null when none do. */
export function averageVolume(bars: ReadonlyArray<StatBar>, n = 50): number | null {
  const vols = bars.filter((b) => b.v !== null && b.v > 0).slice(-n).map((b) => b.v as number);
  if (vols.length === 0) return null;
  return vols.reduce((a, b) => a + b, 0) / vols.length;
}

/**
 * Annualised volatility (%) = sample stdev of log returns × √periodsPerYear × 100.
 * Uses the last `window` returns. Null with fewer than 2 returns.
 */
export function annualisedVolatility(closes: ReadonlyArray<number>, periodsPerYear = 252, window = 252): number | null {
  const rets: number[] = [];
  for (let i = 1; i < closes.length; i += 1) {
    if (closes[i - 1] > 0 && closes[i] > 0) rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  const r = rets.slice(-window);
  if (r.length < 2) return null;
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  const variance = r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1);
  return Math.sqrt(variance) * Math.sqrt(periodsPerYear) * 100;
}

export interface Drawdown {
  /** Largest peak-to-trough fall, as a negative percent (0 when the series never falls). */
  pct: number;
  peakT: number;
  troughT: number;
}

/** Maximum drawdown over the series. Null with fewer than 2 bars. */
export function maxDrawdown(bars: ReadonlyArray<StatBar>): Drawdown | null {
  if (bars.length < 2) return null;
  let peak = bars[0];
  let best: Drawdown = { pct: 0, peakT: bars[0].t, troughT: bars[0].t };
  for (const b of bars) {
    if (b.c > peak.c) peak = b;
    if (peak.c <= 0) continue;
    const dd = ((b.c - peak.c) / peak.c) * 100;
    if (dd < best.pct) best = { pct: dd, peakT: peak.t, troughT: b.t };
  }
  return best;
}

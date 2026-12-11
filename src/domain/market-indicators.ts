/**
 * Technical indicators for the public analysis chart (plan:
 * _architecture/requirements/public-stock-explorer.md, "Analysis chart" section).
 *
 * Pure, display-only maths: no I/O, no framework, no library. Every function
 * returns an array aligned 1:1 with its input, with `null` where the indicator
 * is not yet defined (warm-up) — never a fabricated 0. Floats are acceptable
 * here because nothing is persisted or summed into a ledger; values are drawn
 * on a chart and rounded only for display.
 */

export type Series = ReadonlyArray<number>;
export type Line = Array<number | null>;

/** Simple moving average over `period` values. */
export function sma(values: Series, period: number): Line {
  assertPeriod(period);
  const out: Line = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/**
 * Exponential moving average, seeded with the SMA of the first `period` values
 * (the common charting convention), smoothing 2 / (period + 1).
 */
export function ema(values: Series, period: number): Line {
  assertPeriod(period);
  const out: Line = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let prev = 0;
  for (let i = 0; i < period; i += 1) prev += values[i];
  prev /= period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i += 1) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export interface Bands {
  middle: Line;
  upper: Line;
  lower: Line;
}

/** Bollinger bands: SMA ± `mult` × population standard deviation over `period`. */
export function bollinger(values: Series, period = 20, mult = 2): Bands {
  const middle = sma(values, period);
  const upper: Line = new Array(values.length).fill(null);
  const lower: Line = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i += 1) {
    const mean = middle[i] as number;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j += 1) sq += (values[j] - mean) ** 2;
    const sd = Math.sqrt(sq / period);
    upper[i] = mean + mult * sd;
    lower[i] = mean - mult * sd;
  }
  return { middle, upper, lower };
}

/**
 * Relative Strength Index with Wilder smoothing. First value at index `period`
 * (it needs `period` changes). All-gain windows give 100; flat windows give 50.
 */
export function rsi(values: Series, period = 14): Line {
  assertPeriod(period);
  const out: Line = new Array(values.length).fill(null);
  if (values.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const d = values[i] - values[i - 1];
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  out[period] = rsiFrom(gain, loss);
  for (let i = period + 1; i < values.length; i += 1) {
    const d = values[i] - values[i - 1];
    gain = (gain * (period - 1) + (d > 0 ? d : 0)) / period;
    loss = (loss * (period - 1) + (d < 0 ? -d : 0)) / period;
    out[i] = rsiFrom(gain, loss);
  }
  return out;
}

function rsiFrom(gain: number, loss: number): number {
  if (loss === 0) return gain === 0 ? 50 : 100;
  return 100 - 100 / (1 + gain / loss);
}

export interface Macd {
  macd: Line;
  signal: Line;
  histogram: Line;
}

/** MACD(fast, slow, signal): EMA(fast) − EMA(slow); signal = EMA of the MACD line. */
export function macd(values: Series, fast = 12, slow = 26, signalPeriod = 9): Macd {
  const f = ema(values, fast);
  const s = ema(values, slow);
  const line: Line = values.map((_, i) => (f[i] === null || s[i] === null ? null : (f[i] as number) - (s[i] as number)));
  const start = line.findIndex((v) => v !== null);
  const signal: Line = new Array(values.length).fill(null);
  if (start >= 0) {
    const tail = ema(line.slice(start) as number[], signalPeriod);
    tail.forEach((v, j) => {
      signal[start + j] = v;
    });
  }
  const histogram: Line = line.map((m, i) => (m === null || signal[i] === null ? null : m - (signal[i] as number)));
  return { macd: line, signal, histogram };
}

export interface VwapBar {
  /** Epoch ms. */
  t: number;
  h: number;
  l: number;
  c: number;
  v: number | null;
}

/**
 * Session VWAP: cumulative Σ(typical × volume) / Σ volume, reset at each new
 * session day in `timeZone` (IST by default; pass the exchange's zone).
 * Null until the session has traded volume.
 */
export function vwap(bars: ReadonlyArray<VwapBar>, timeZone = "Asia/Kolkata"): Line {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const out: Line = [];
  let session = "";
  let pv = 0;
  let vol = 0;
  for (const b of bars) {
    const key = day.format(new Date(b.t));
    if (key !== session) {
      session = key;
      pv = 0;
      vol = 0;
    }
    const v = b.v ?? 0;
    pv += ((b.h + b.l + b.c) / 3) * v;
    vol += v;
    out.push(vol > 0 ? pv / vol : null);
  }
  return out;
}

function assertPeriod(period: number): void {
  if (!Number.isInteger(period) || period < 1) throw new Error("period must be a positive integer");
}

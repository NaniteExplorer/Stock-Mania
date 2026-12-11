/**
 * Pure model for the analysis chart: ranges, indicator toggles, display
 * conversion and the accessible text summary. No React, no library — testable
 * by the plain-node spec runner (tests/market-indicators.spec.ts).
 */
import { usdToInr, type HistoryPoint } from "@/app/public-market.usecases";

export type ChartBar = HistoryPoint;
export type ChartKind = "candles" | "line" | "area";

export const CHART_RANGES = [
  { id: "1d", label: "1D", intraday: true },
  { id: "5d", label: "5D", intraday: true },
  { id: "1mo", label: "1M", intraday: true },
  { id: "3mo", label: "3M", intraday: false },
  { id: "6mo", label: "6M", intraday: false },
  { id: "ytd", label: "YTD", intraday: false },
  { id: "1y", label: "1Y", intraday: false },
  { id: "3y", label: "3Y", intraday: false },
  { id: "5y", label: "5Y", intraday: false },
  { id: "max", label: "Max", intraday: false },
] as const;
export type ChartRange = (typeof CHART_RANGES)[number]["id"];

export const CHART_KINDS: ReadonlyArray<{ id: ChartKind; label: string }> = [
  { id: "candles", label: "Candles" },
  { id: "line", label: "Line" },
  { id: "area", label: "Area" },
];

export const INDICATORS = [
  { id: "sma20", label: "SMA 20", group: "overlay" },
  { id: "sma50", label: "SMA 50", group: "overlay" },
  { id: "sma200", label: "SMA 200", group: "overlay" },
  { id: "ema20", label: "EMA 20", group: "overlay" },
  { id: "ema50", label: "EMA 50", group: "overlay" },
  { id: "ema200", label: "EMA 200", group: "overlay" },
  { id: "bb", label: "Bollinger 20,2", group: "overlay" },
  { id: "vwap", label: "VWAP", group: "intraday" },
  { id: "rsi", label: "RSI 14", group: "pane" },
  { id: "macd", label: "MACD 12,26,9", group: "pane" },
] as const;
export type IndicatorId = (typeof INDICATORS)[number]["id"];

export const isIntraday = (range: ChartRange): boolean => CHART_RANGES.find((r) => r.id === range)?.intraday ?? false;

/** Converts every price of every bar; volume is unchanged. Bars whose conversion fails are dropped. */
export function convertBars(bars: ReadonlyArray<ChartBar>, rate: number | null): ChartBar[] {
  if (rate === null) return [];
  const out: ChartBar[] = [];
  for (const b of bars) {
    const o = usdToInr(b.o, rate);
    const h = usdToInr(b.h, rate);
    const l = usdToInr(b.l, rate);
    const cl = usdToInr(b.c, rate);
    if (o === null || h === null || l === null || cl === null) continue;
    out.push({ t: b.t, o, h, l, c: cl, v: b.v });
  }
  return out;
}

const istDateTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false,
});
const istDate = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });

/** "12 Dec, 14:05 IST" intraday, "12 Dec 2026" otherwise. */
export function formatChartTime(t: number, intraday: boolean): string {
  const d = new Date(t);
  return intraday ? `${istDateTime.format(d)} IST` : istDate.format(d);
}

/** One-paragraph text alternative for the canvas chart. */
export function chartSummary(
  bars: ReadonlyArray<ChartBar>,
  rangeLabel: string,
  intraday: boolean,
  fmt: (v: number) => string,
): string {
  if (bars.length === 0) return `No price history for ${rangeLabel}.`;
  const first = bars[0];
  const last = bars[bars.length - 1];
  let hi = first;
  let lo = first;
  for (const b of bars) {
    if (b.h > hi.h) hi = b;
    if (b.l < lo.l) lo = b;
  }
  const pct = first.o > 0 ? ((last.c - first.o) / first.o) * 100 : null;
  const move = pct === null ? "" : pct === 0 ? " Unchanged over the range." : ` ${pct > 0 ? "Up" : "Down"} ${Math.abs(pct).toFixed(2)}% over the range.`;
  return (
    `${rangeLabel} price chart, ${bars.length} bars from ${formatChartTime(first.t, intraday)} to ${formatChartTime(last.t, intraday)}. ` +
    `Opened ${fmt(first.o)}, last ${fmt(last.c)}. High ${fmt(hi.h)} on ${formatChartTime(hi.t, intraday)}, ` +
    `low ${fmt(lo.l)} on ${formatChartTime(lo.t, intraday)}.${move}`
  );
}

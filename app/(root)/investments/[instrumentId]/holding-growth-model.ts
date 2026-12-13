/**
 * Pure model for the holding growth chart: invested-after-charges, value, and an
 * assumed-rate projection. No React, no repositories — the page hands in plain
 * numbers (minor units) and this file turns them into plottable series.
 *
 * The numbers here only ever scale pixels. Every figure the user reads as a
 * money amount is formatted on the server from `Money`, never from these floats.
 */

export type GrowthRange = "1Y" | "3Y" | "5Y" | "All";
export const GROWTH_RANGES: readonly GrowthRange[] = ["1Y", "3Y", "5Y", "All"];

export interface GrowthPrice {
  /** ISO date. */
  on: string;
  /** Close in minor units, already split-adjusted. `null` where no bar exists. */
  closeMinor: number | null;
}

export interface GrowthTrade {
  on: string;
  side: "BUY" | "SELL";
  /** Units in current (split-adjusted) shares. */
  units: number;
  /** For a buy: price × units + charges, in minor units. Ignored for a sell. */
  investedMinor: number;
}

export interface GrowthPoint {
  on: string;
  investedMinor: number;
  /** `null` when no close is stored for this date. */
  valueMinor: number | null;
}

export interface ProjectionPoint {
  on: string;
  midMinor: number;
  lowMinor: number;
  highMinor: number;
}

export interface Assumption {
  /** Annual rates as fractions, e.g. 0.10. */
  rate: number;
  low: number;
  high: number;
}

/** Equity default. An assumption shown in the caption, never a prediction. */
export const EQUITY_ASSUMPTION: Assumption = { rate: 0.1, low: 0.08, high: 0.12 };

const DAY_MS = 86_400_000;
const RANGE_DAYS: Record<GrowthRange, number> = { "1Y": 365, "3Y": 1096, "5Y": 1826, All: Number.POSITIVE_INFINITY };
/** Projection horizon in years for each range, so the future never dwarfs the past. */
const PROJECTION_YEARS: Record<GrowthRange, number> = { "1Y": 1, "3Y": 1, "5Y": 2, All: 3 };

function toTime(iso: string): number {
  return Date.parse(`${iso}T00:00:00Z`);
}
function toIso(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

/**
 * Walk the price dates and the trade dates together. Invested steps up with each
 * buy and falls by average cost on a sell; value is units held × close on dates
 * that have a stored close only — never interpolated.
 */
/**
 * The price series for the growth chart: daily bars when there are any, else
 * stored quotes — for a fund NAV first then CLOSE, otherwise CLOSE. Quotes are
 * returned oldest first. `quotesFor` is the only I/O, so this stays testable.
 */
export async function growthPriceSeries(
  bars: readonly GrowthPrice[],
  isFund: boolean,
  quotesFor: (type: "NAV" | "CLOSE") => Promise<readonly GrowthPrice[]>,
): Promise<readonly GrowthPrice[]> {
  if (bars.length > 0) return bars;
  for (const type of isFund ? (["NAV", "CLOSE"] as const) : (["CLOSE"] as const)) {
    const quotes = await quotesFor(type);
    if (quotes.length > 0) return [...quotes].sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));
  }
  return [];
}

export function buildGrowthSeries(
  prices: readonly GrowthPrice[],
  trades: readonly GrowthTrade[],
  live: { on: string; closeMinor: number } | null = null,
): GrowthPoint[] {
  const closes = new Map<string, number | null>();
  for (const price of prices) closes.set(price.on, price.closeMinor);
  if (live && (closes.get(live.on) ?? null) === null) closes.set(live.on, live.closeMinor);
  const dates = new Set<string>(closes.keys());
  for (const trade of trades) dates.add(trade.on);
  const ordered = [...dates].sort();
  const sortedTrades = [...trades].sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));

  const out: GrowthPoint[] = [];
  let units = 0;
  let invested = 0;
  let cursor = 0;
  for (const on of ordered) {
    while (cursor < sortedTrades.length && sortedTrades[cursor].on <= on) {
      const trade = sortedTrades[cursor];
      if (trade.side === "BUY") {
        units += trade.units;
        invested += trade.investedMinor;
      } else if (units > 0) {
        const sold = Math.min(trade.units, units);
        invested -= (invested / units) * sold;
        units -= sold;
      }
      cursor += 1;
    }
    if (out.length === 0 && units === 0) continue; // nothing held yet
    const close = closes.get(on) ?? null;
    out.push({ on, investedMinor: Math.round(invested), valueMinor: close === null ? null : Math.round(units * close) });
  }
  return out;
}

export function windowByRange(points: readonly GrowthPoint[], range: GrowthRange, today: string): GrowthPoint[] {
  const days = RANGE_DAYS[range];
  if (!Number.isFinite(days)) return [...points];
  const start = toIso(toTime(today) - days * DAY_MS);
  return points.filter((point) => point.on >= start);
}

/** Monthly compounding from today's value at the assumed rate and its band. */
export function projectFrom(
  valueMinor: number,
  today: string,
  range: GrowthRange,
  assumption: Assumption = EQUITY_ASSUMPTION,
): ProjectionPoint[] {
  const months = PROJECTION_YEARS[range] * 12;
  const start = new Date(toTime(today));
  const out: ProjectionPoint[] = [];
  for (let month = 0; month <= months; month += 1) {
    const years = month / 12;
    const on = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + month, start.getUTCDate()));
    out.push({
      on: toIso(on.getTime()),
      midMinor: Math.round(valueMinor * (1 + assumption.rate) ** years),
      lowMinor: Math.round(valueMinor * (1 + assumption.low) ** years),
      highMinor: Math.round(valueMinor * (1 + assumption.high) ** years),
    });
  }
  return out;
}

/** True when stored closes are sparse: fewer than 20, or under half the weekdays spanned. */
export function isThinCoverage(points: readonly GrowthPoint[]): boolean {
  const priced = points.filter((point) => point.valueMinor !== null);
  if (priced.length < 20) return true;
  const span = (toTime(priced[priced.length - 1].on) - toTime(priced[0].on)) / DAY_MS;
  return priced.length < (span * 5) / 7 / 2;
}

export function latestValue(points: readonly GrowthPoint[]): GrowthPoint | null {
  for (let index = points.length - 1; index >= 0; index -= 1) {
    if (points[index].valueMinor !== null) return points[index];
  }
  return null;
}

export function percentLabel(fraction: number): string {
  return `${Math.round(fraction * 1000) / 10}%`;
}

/** SVG geometry for a 1000×300 viewBox. Value line joins stored points only. */
export function chartPaths(
  past: readonly GrowthPoint[],
  projection: readonly ProjectionPoint[],
  width = 1000,
  height = 300,
): { invested: string; value: string; projection: string; band: string; todayX: number | null } {
  const empty = { invested: "", value: "", projection: "", band: "", todayX: null };
  if (past.length === 0) return empty;
  const t0 = toTime(past[0].on);
  const t1 = toTime(projection.length > 0 ? projection[projection.length - 1].on : past[past.length - 1].on);
  const span = Math.max(1, t1 - t0);
  const values = [
    ...past.map((p) => p.investedMinor),
    ...past.flatMap((p) => (p.valueMinor === null ? [] : [p.valueMinor])),
    ...projection.flatMap((p) => [p.lowMinor, p.highMinor]),
  ];
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const pad = 10;
  const x = (on: string) => ((toTime(on) - t0) / span) * width;
  const y = (v: number) => pad + (1 - (v - min) / (max - min || 1)) * (height - 2 * pad);
  const f = (n: number) => n.toFixed(1);

  let invested = "";
  past.forEach((p, i) => {
    if (i === 0) invested = `M${f(x(p.on))} ${f(y(p.investedMinor))}`;
    else invested += ` H${f(x(p.on))} V${f(y(p.investedMinor))}`;
  });
  const priced = past.filter((p) => p.valueMinor !== null);
  const value = priced.map((p, i) => `${i ? "L" : "M"}${f(x(p.on))} ${f(y(p.valueMinor as number))}`).join(" ");
  const proj = projection.map((p, i) => `${i ? "L" : "M"}${f(x(p.on))} ${f(y(p.midMinor))}`).join(" ");
  const band = projection.length
    ? projection.map((p, i) => `${i ? "L" : "M"}${f(x(p.on))} ${f(y(p.highMinor))}`).join(" ") +
      " " + [...projection].reverse().map((p) => `L${f(x(p.on))} ${f(y(p.lowMinor))}`).join(" ") + " Z"
    : "";
  return { invested, value, projection: proj, band, todayX: projection.length ? x(projection[0].on) : null };
}

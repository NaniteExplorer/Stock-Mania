/**
 * The dashboard worth chart (approved mockup screen 6): bars stacked Short / Mid
 * (and Long on Total), liabilities below zero, the Net or Total line on top.
 * Range and line are URL params (`?range=`, `?worth=`) so the view survives reload.
 */
import type { WorthPoint } from "@/app/investment-plans.usecases";

export type WorthRange = "6M" | "1Y" | "3Y" | "ALL";
export type WorthLineKind = "net" | "total";

export const RANGES: readonly WorthRange[] = ["6M", "1Y", "3Y", "ALL"];
/** Months back and the step between points; long ranges thin to keep the page cheap. */
export const RANGE_SPAN: Readonly<Record<WorthRange, { months: number; step: number; name: string }>> = {
  "6M": { months: 6, step: 1, name: "6 months" },
  "1Y": { months: 12, step: 1, name: "a year" },
  "3Y": { months: 36, step: 3, name: "3 years" },
  ALL: { months: 60, step: 6, name: "5 years" },
};

export const parseRange = (raw: string | string[] | undefined): WorthRange => {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return (RANGES as readonly string[]).includes(v ?? "") ? (v as WorthRange) : "1Y";
};
export const parseLine = (raw: string | string[] | undefined): WorthLineKind => ((Array.isArray(raw) ? raw[0] : raw) === "total" ? "total" : "net");

/** Href on `base` (dashboard or worth) that keeps every other param and sets one. */
export function chartHref(current: Readonly<Record<string, string | undefined>>, set: Readonly<Record<string, string>>, base = "/dashboard"): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...current, ...set })) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `${base}?${s}` : base;
}

export interface ChartBar {
  readonly label: string;
  readonly short: number;
  readonly mid: number;
  readonly long: number;
  readonly liabilities: number;
  readonly line: number;
}

/** Plot numbers (approximate rupees — the figures shown beside the chart stay exact Money). */
/**
 * Months before anything was recorded are empty, not a flat line of zeros: the
 * chart starts one point before the first month with any value, so the rise
 * from ₹0 still shows.
 */
export function trimEmptyStart(points: readonly WorthPoint[]): readonly WorthPoint[] {
  const empty = (p: WorthPoint) => p.short.isZero && p.mid.isZero && p.long.isZero && p.nearLiabilities.isZero && p.longLiabilities.isZero;
  const first = points.findIndex((p) => !empty(p));
  return first <= 0 ? points : points.slice(first - 1);
}

export function chartBars(points: readonly WorthPoint[], line: WorthLineKind): ChartBar[] {
  return trimEmptyStart(points).map((p) => ({
    label: p.asOf.toISO().slice(0, 7),
    short: Math.max(0, p.short.toApproximateNumber()),
    mid: Math.max(0, p.mid.toApproximateNumber()),
    long: line === "total" ? Math.max(0, p.long.toApproximateNumber()) : 0,
    liabilities: p.nearLiabilities.toApproximateNumber() + (line === "total" ? p.longLiabilities.toApproximateNumber() : 0),
    line: (line === "total" ? p.total : p.net).toApproximateNumber(),
  }));
}

/** Three to five round gridline values covering [lo, hi] (plot units, approximate rupees). */
export function niceTicks(lo: number, hi: number, target = 4): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / target, mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].map((m) => m * mag).find((v) => v >= raw)) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(12)));
  return out;
}

/** Short axis label: ₹1.2 Cr, ₹3.4 L, ₹56K. */
export function axisLabel(v: number): string {
  const a = Math.abs(v), s = v < 0 ? "−" : "";
  if (a >= 1e7) return `${s}₹${+(a / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `${s}₹${+(a / 1e5).toFixed(1)} L`;
  if (a >= 1e3) return `${s}₹${Math.round(a / 1e3)}K`;
  return `${s}₹${Math.round(a)}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-03" → "Mar 26". */
export function monthLabel(ym: string): string {
  const [y, m] = ym.split("-");
  return `${MONTHS[Number(m) - 1] ?? m} ${String(y).slice(2)}`;
}

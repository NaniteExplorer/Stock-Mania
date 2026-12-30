/**
 * Real XIRR as the Overview states it: "16.1% minus 5.3% CPI" (investments-v3 mockup
 * parity, track P-A). Active XIRR (open lots) minus the latest year-on-year CPI
 * inflation from the owner's stored CPI series. Subtraction, as the board labels it —
 * not the Fisher deflation Analytics shows over the whole holding period.
 *
 * Year-on-year needs the point twelve months before the latest one on the same base;
 * indices on different bases are never divided. Pure: no clock, no I/O.
 */
import type { CpiPoint } from "@/domain/cpi-series";

export type RealXirrReading =
  | {
      readonly ok: true;
      /** Fractions: 0.161 is 16.1%. */
      readonly nominal: number;
      readonly inflation: number;
      readonly real: number;
      readonly cpiMonth: string;
    }
  | { readonly ok: false; readonly reason: string };

export class CpiYearOnYearReader {
  /** Latest month's inflation over the same month a year earlier. */
  latest(points: readonly CpiPoint[]): { readonly month: string; readonly inflation: number } | { readonly reason: string } {
    if (points.length === 0) return { reason: "No CPI point is stored (Settings → CPI)." };
    const sorted = [...points].sort((a, b) => a.month.localeCompare(b.month));
    const end = sorted[sorted.length - 1]!;
    const startMonth = monthMinusYear(end.month);
    const start = sorted.find((point) => point.month === startMonth);
    if (!start) return { reason: `No CPI point for ${startMonth}, so ${end.month} inflation year-on-year is not known.` };
    if (start.base !== end.base) return { reason: `CPI for ${startMonth} is on base ${start.base} and ${end.month} on base ${end.base}; enter ${startMonth} on base ${end.base} to compare.` };
    if (start.indexScaled <= 0n) return { reason: `CPI for ${startMonth} is not positive.` };
    return { month: end.month, inflation: Number(end.indexScaled) / Number(start.indexScaled) - 1 };
  }
}

export class RealXirrCalculator {
  constructor(private readonly cpi: CpiYearOnYearReader = new CpiYearOnYearReader()) {}

  /** `nominal` is the active XIRR as a fraction, or the reason it is undefined. */
  compute(nominal: { ok: true; value: number } | { ok: false; reason: string }, points: readonly CpiPoint[]): RealXirrReading {
    if (!nominal.ok) return { ok: false, reason: nominal.reason };
    const yoy = this.cpi.latest(points);
    if ("reason" in yoy) return { ok: false, reason: yoy.reason };
    return Object.freeze({ ok: true, nominal: nominal.value, inflation: yoy.inflation, real: nominal.value - yoy.inflation, cpiMonth: yoy.month });
  }
}

function monthMinusYear(month: string): string {
  const [year, rest] = month.split("-");
  return `${Number(year) - 1}-${rest}`;
}

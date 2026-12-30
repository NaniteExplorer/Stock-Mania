/**
 * Fund trailing returns from stored NAV history (holding.md F3).
 *
 * Point-to-point: the last NAV on or before (asOf − N years), but only when it lies
 * within `toleranceDays` of that target; otherwise the period is unavailable rather
 * than measured from a nearer, wrong date. Float only on the NAV ratio, for display.
 */
import { Percentage } from "@/core/numeric";
import { CalendarDate } from "@/core/time";

export interface NavPoint {
  readonly on: string; // ISO
  readonly closeMinor: number;
}

export type TrailingReturn =
  | { readonly ok: true; readonly label: string; readonly rate: Percentage; readonly annualised: boolean; readonly from: string }
  | { readonly ok: false; readonly label: string; readonly because: string };

export class FundTrailingReturnCalculator {
  constructor(private readonly toleranceDays = 10) {}

  compute(points: readonly NavPoint[], asOf: CalendarDate): readonly TrailingReturn[] {
    const sorted = [...points].filter((point) => point.closeMinor > 0 && point.on <= asOf.toISO()).sort((a, b) => a.on.localeCompare(b.on));
    const last = sorted[sorted.length - 1];
    const first = sorted[0];
    if (!last || !first || sorted.length < 2) {
      const because = "Not enough stored NAV history";
      return [1, 3, 5].map((years) => ({ ok: false as const, label: `${years}Y`, because })).concat([{ ok: false as const, label: "Since start", because }]);
    }
    const rows: TrailingReturn[] = [1, 3, 5].map((years) => {
      const label = `${years}Y`;
      const target = CalendarDate.parse(last.on).plusYears(-years);
      const start = [...sorted].reverse().find((point) => point.on <= target.toISO());
      if (!start || CalendarDate.parse(start.on).daysUntil(target) > this.toleranceDays) {
        return { ok: false as const, label, because: `NAV history starts ${first.on}; needs ${years} year${years === 1 ? "" : "s"}` };
      }
      return { ok: true as const, label, rate: this.cagr(start.closeMinor, last.closeMinor, years), annualised: years > 1, from: start.on };
    });
    const spanDays = CalendarDate.parse(first.on).daysUntil(CalendarDate.parse(last.on));
    const years = spanDays / 365;
    rows.push(years >= 1
      ? { ok: true, label: "Since start", rate: this.cagr(first.closeMinor, last.closeMinor, years), annualised: true, from: first.on }
      : { ok: true, label: "Since start", rate: this.absolute(first.closeMinor, last.closeMinor), annualised: false, from: first.on });
    return rows;
  }

  private cagr(start: number, end: number, years: number): Percentage {
    return Percentage.of(((Math.pow(end / start, 1 / years) - 1) * 100).toFixed(4));
  }

  private absolute(start: number, end: number): Percentage {
    return Percentage.of(((end / start - 1) * 100).toFixed(4));
  }
}

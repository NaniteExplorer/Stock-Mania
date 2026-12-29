import { CalendarDate, FinancialYear } from "@/core/time";

export type HistoryPeriodKey = "6" | "12" | "36" | "60" | "fy" | "custom";

/** The window the History screen reports on, resolved from the URL. */
export interface HistoryPeriod {
  readonly key: HistoryPeriodKey;
  /** Month-end points requested from the net-worth series, oldest to `asOf`. */
  readonly months: number;
  /** Last day of the window: today, or the end of a past `to` month. */
  readonly asOf: CalendarDate;
  /** First day of the window. */
  readonly start: CalendarDate;
  /** `YYYY-MM` bounds, used to prefill the custom range form. */
  readonly fromMonth: string;
  readonly toMonth: string;
  /** "in the last 12 months", "in FY 2026-27", "from Jan 2026 to Jun 2026". */
  readonly phrase: string;
  /** "12 months", "FY 2026-27", "Jan 2026 – Jun 2026". */
  readonly label: string;
}

export interface HistoryPeriodOption {
  readonly key: HistoryPeriodKey;
  readonly label: string;
  readonly href: string;
}

type SearchParamValue = string | string[] | undefined;
export type HistorySearchParams = Readonly<Record<string, SearchParamValue>>;

const PRESET_MONTHS = [6, 12, 36, 60] as const;
const DEFAULT_MONTHS = 12;
export const COMPARE_PREVIOUS = "prev";
/** Ten years: the longest custom range the screen will request. */
const MAX_CUSTOM_MONTHS = 120;
const MONTH_KEY = /^(\d{4})-(0[1-9]|1[0-2])$/;
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/**
 * Parses the History period search params. The contract:
 * `?months=6|12|36|60`, `?fy=current`, `?from=YYYY-MM&to=YYYY-MM`, plus
 * `?compare=prev`. Anything
 * invalid (unknown months, reversed or future range, longer than ten years)
 * falls back to the last 12 months rather than erroring.
 */
export class HistoryPeriodSelection {
  constructor(private readonly today: CalendarDate) {}

  resolve(params: HistorySearchParams): HistoryPeriod {
    const from = this.first(params.from);
    const to = this.first(params.to);
    if (from !== undefined || to !== undefined) {
      const custom = this.custom(from, to);
      if (custom) return custom;
      return this.trailing(DEFAULT_MONTHS);
    }
    if (this.first(params.fy) === "current") return this.currentFinancialYear();
    const requested = Number.parseInt(this.first(params.months) ?? "", 10);
    const months = (PRESET_MONTHS as readonly number[]).includes(requested) ? requested : DEFAULT_MONTHS;
    return this.trailing(months);
  }

  /** `?compare=prev` turns on the previous-period comparison. */
  isComparing(params: HistorySearchParams): boolean {
    return this.first(params.compare) === COMPARE_PREVIOUS;
  }

  /** Preset links; each keeps the comparison toggle as it is. */
  options(compare = false): readonly HistoryPeriodOption[] {
    const suffix = compare ? `&compare=${COMPARE_PREVIOUS}` : "";
    const presets = PRESET_MONTHS.map((months) => ({
      key: String(months) as HistoryPeriodKey,
      label: months < 12 || months === 12 ? `${months}M` : `${months / 12}Y`,
      href: `/history?months=${months}${suffix}`,
    }));
    return [...presets, { key: "fy", label: "FY", href: `/history?fy=current${suffix}` }];
  }

  /**
   * The same-length window immediately before `period`: `period.months` calendar
   * months, ending with the month before `period.start`. Always a closed past
   * window, so its `asOf` is that month's last day.
   */
  previous(period: HistoryPeriod): HistoryPeriod {
    const end = period.start.startOfMonth().plusMonths(-1);
    const start = period.start.startOfMonth().plusMonths(-period.months);
    const fromLabel = this.monthLabel(start.toMonthKey());
    const toLabel = this.monthLabel(end.toMonthKey());
    return {
      key: "custom",
      months: period.months,
      asOf: end.endOfMonth(),
      start,
      fromMonth: start.toMonthKey(),
      toMonth: end.toMonthKey(),
      phrase: `from ${fromLabel} to ${toLabel}`,
      label: `${fromLabel} – ${toLabel}`,
    };
  }

  /** The search string that re-selects `period` (without `?`). */
  query(period: HistoryPeriod, compare: boolean): string {
    const base =
      period.key === "fy"
        ? "fy=current"
        : period.key === "custom"
          ? `from=${period.fromMonth}&to=${period.toMonth}`
          : `months=${period.months}`;
    return compare ? `${base}&compare=${COMPARE_PREVIOUS}` : base;
  }

  /** The link that flips the comparison and keeps the period. */
  compareToggleHref(period: HistoryPeriod, compare: boolean): string {
    return `/history?${this.query(period, !compare)}`;
  }

  /** The CSV export of exactly what is on screen. */
  exportHref(period: HistoryPeriod, compare: boolean): string {
    return `/history/export?${this.query(period, compare)}`;
  }

  /** "Dec 2026" from "2026-12". */
  monthLabel(monthKey: string): string {
    const match = MONTH_KEY.exec(monthKey);
    if (!match) return monthKey;
    return `${MONTH_NAMES[Number(match[2]) - 1]} ${match[1]}`;
  }

  private trailing(months: number): HistoryPeriod {
    const start = this.today.plusMonths(-(months - 1)).startOfMonth();
    return {
      key: String(months) as HistoryPeriodKey,
      months,
      asOf: this.today,
      start,
      fromMonth: start.toMonthKey(),
      toMonth: this.today.toMonthKey(),
      phrase: `in the last ${months} months`,
      label: `${months} months`,
    };
  }

  private currentFinancialYear(): HistoryPeriod {
    const year = FinancialYear.containing(this.today);
    const start = year.start.startOfMonth();
    return {
      key: "fy",
      months: this.monthSpan(start, this.today),
      asOf: this.today,
      start,
      fromMonth: start.toMonthKey(),
      toMonth: this.today.toMonthKey(),
      phrase: `in FY ${year.label}`,
      label: `FY ${year.label}`,
    };
  }

  private custom(from: string | undefined, to: string | undefined): HistoryPeriod | null {
    const start = this.parseMonth(from);
    const end = this.parseMonth(to ?? this.today.toMonthKey());
    if (!start || !end) return null;
    const currentMonth = this.today.startOfMonth();
    if (end.year * 12 + end.month > currentMonth.year * 12 + currentMonth.month) return null;
    const months = this.monthSpan(start, end);
    if (months < 1 || months > MAX_CUSTOM_MONTHS) return null;
    const isCurrent = end.toMonthKey() === this.today.toMonthKey();
    const asOf = isCurrent ? this.today : end.endOfMonth();
    const fromLabel = this.monthLabel(start.toMonthKey());
    const toLabel = this.monthLabel(end.toMonthKey());
    return {
      key: "custom",
      months,
      asOf,
      start,
      fromMonth: start.toMonthKey(),
      toMonth: end.toMonthKey(),
      phrase: `from ${fromLabel} to ${toLabel}`,
      label: `${fromLabel} – ${toLabel}`,
    };
  }

  /** Inclusive count of calendar months from `start`'s month to `end`'s month. */
  private monthSpan(start: CalendarDate, end: CalendarDate): number {
    return (end.year - start.year) * 12 + (end.month - start.month) + 1;
  }

  private parseMonth(value: string | undefined): CalendarDate | null {
    const match = value === undefined ? null : MONTH_KEY.exec(value);
    return match ? CalendarDate.of(Number(match[1]), Number(match[2]), 1) : null;
  }

  private first(value: SearchParamValue): string | undefined {
    return Array.isArray(value) ? value[0] : value;
  }
}

/**
 * Official yearly rates for PPF and EPF — the defaults every account starts from,
 * so a year never silently earns ₹0 because nobody typed its rate in.
 *
 * Precedence (deposit mapper): this account's own FY rate > the owner's shared FY
 * rate > this table > the account's single rate (years not yet declared).
 *
 * PPF is notified quarterly by the Ministry of Finance (small-savings notifications);
 * the model is yearly, so a year with several rates carries their month-weighted
 * average — the same monthly interest within rounding. 2016-17: 8.1 ×6, 8.0 ×6 →
 * 8.05. 2017-18: 7.9 ×3, 7.8 ×6, 7.6 ×3 → 7.775. 2018-19: 7.6 ×6, 8.0 ×6 → 7.8.
 * 2019-20: 8.0 ×3, 7.9 ×9 → 7.925. 2011-12: 8.0 ×8, 8.6 ×4 → 8.2. 7.1 since 1 Apr 2020, last
 * confirmed for Oct–Dec 2026 (notification of 30 Sep 2026).
 *
 * EPF is declared once per year by the EPFO Central Board of Trustees and ratified by
 * the Finance Ministry. 2025-26: 8.25 (CBT, ratified June 2026). A year not yet
 * declared is absent on purpose.
 *
 * Plan: _architecture/requirements/deposit-wallet-sync.md step 1.
 */
import { Rate } from "@/core/numeric";
import { CalendarDate, FinancialYear } from "@/core/time";

export type OfficialRateScheme = "PPF" | "EPF";

export const OFFICIAL_SCHEME_RATES: Readonly<Record<OfficialRateScheme, Readonly<Record<string, string>>>> = {
  PPF: {
    "2011-12": "8.2",
    "2012-13": "8.8",
    "2013-14": "8.7",
    "2014-15": "8.7",
    "2015-16": "8.7",
    "2016-17": "8.05",
    "2017-18": "7.775",
    "2018-19": "7.8",
    "2019-20": "7.925",
    "2020-21": "7.1",
    "2021-22": "7.1",
    "2022-23": "7.1",
    "2023-24": "7.1",
    "2024-25": "7.1",
    "2025-26": "7.1",
    "2026-27": "7.1",
  },
  EPF: {
    "2011-12": "8.25",
    "2012-13": "8.5",
    "2013-14": "8.75",
    "2014-15": "8.75",
    "2015-16": "8.8",
    "2016-17": "8.65",
    "2017-18": "8.55",
    "2018-19": "8.65",
    "2019-20": "8.5",
    "2020-21": "8.5",
    "2021-22": "8.1",
    "2022-23": "8.15",
    "2023-24": "8.25",
    "2024-25": "8.25",
    "2025-26": "8.25",
  },
};

/** The official rate (percent string) for a scheme's financial year, or null when not declared. */
export function officialSchemeRate(scheme: OfficialRateScheme, financialYear: string): string | null {
  return OFFICIAL_SCHEME_RATES[scheme][financialYear] ?? null;
}

/** Where a year's rate came from, in precedence order. */
export type RateSource = "ACCOUNT" | "SHARED" | "OFFICIAL" | "FALLBACK" | "NONE";

export interface RateYear {
  readonly financialYear: string;
  /** Percent a year as stored (e.g. "7.1"), or null when no rate applies. */
  readonly percent: string | null;
  readonly source: RateSource;
  /**
   * Phase 2 step 2 (additive): every distinct rate the year's months used, in
   * month order, when the year had more than one (PPF quarters) — `percent` is
   * then their month-weighted average. Absent for a single-rate year.
   */
  readonly percents?: readonly string[];
  /** Phase 2 step 2 (additive): true when an OFFICIAL rate is only carried forward (EPF year not yet declared). */
  readonly provisional?: boolean;
}

/** FY label ("2024-25") of an ISO date: April starts the year. */
export function financialYearOf(iso: string): string {
  const year = Number(iso.slice(0, 4));
  const start = Number(iso.slice(5, 7)) >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/**
 * Every financial year from opening to `today`, with the rate in use and its source.
 * Mirrors the deposit mapper's precedence, so the sheet shows what the maths uses.
 * `shared`/`own` map FY → percent string.
 */
export function rateHistory(input: {
  scheme: OfficialRateScheme;
  openedOn: string;
  today: string;
  shared: ReadonlyMap<string, string>;
  own: ReadonlyMap<string, string>;
  fallback: string | null;
  /** The official dated series; defaults to the yearly code table (seed). */
  timeline?: RateTimeline;
}): RateYear[] {
  const timeline = input.timeline ?? RateTimeline.fromYearly(input.scheme);
  const first = Number(financialYearOf(input.openedOn).slice(0, 4));
  const last = Number(financialYearOf(input.today).slice(0, 4));
  const years: RateYear[] = [];
  for (let start = first; start <= last; start++) {
    const fy = `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
    const own = input.own.get(fy);
    const shared = input.shared.get(fy);
    const official = officialYear(timeline, FinancialYear.parse(fy));
    if (own !== undefined) years.push({ financialYear: fy, percent: own, source: "ACCOUNT" });
    else if (shared !== undefined) years.push({ financialYear: fy, percent: shared, source: "SHARED" });
    else if (official !== null) years.push({ financialYear: fy, source: "OFFICIAL", ...official });
    else if (input.fallback !== null) years.push({ financialYear: fy, percent: input.fallback, source: "FALLBACK" });
    else years.push({ financialYear: fy, percent: null, source: "NONE" });
  }
  return years;
}

/**
 * A FY's official figure from the timeline: the single rate, or the month-weighted
 * average with the distinct rates listed. Months before the first row count as
 * missing (the mapper uses the fallback there); null when no month has a rate.
 */
function officialYear(timeline: RateTimeline, year: FinancialYear): { percent: string; percents?: readonly string[]; provisional?: boolean } | null {
  const months = timeline.monthlyRates(year).filter((info): info is RateInfo => info !== undefined);
  if (months.length === 0) return null;
  const distinct: string[] = [];
  for (const info of months) {
    const text = percentString(info.rate);
    if (distinct[distinct.length - 1] !== text) distinct.push(text);
  }
  const provisional = months.some((info) => info.provisional);
  const average = months.reduce((sum, info) => sum + info.rate.scaled, 0n) / BigInt(months.length);
  const percent = distinct.length === 1 ? distinct[0] : percentString(Rate.fromScaled(average, "ACT_365F"));
  return { percent, ...(distinct.length > 1 ? { percents: distinct } : {}), ...(provisional ? { provisional: true } : {}) };
}

/* ═══ Dated official rates (deposit-wallet-sync.md Phase 2 step 2) ═══════ */

/**
 * One official rate with the date it took effect. PPF rates are notified per
 * quarter, EPF rates per FY from 1 April; both are a dated series, so a change in
 * the middle of a year is a new row, never an average.
 */
export interface DatedRate {
  readonly scheme: OfficialRateScheme;
  readonly effectiveFrom: CalendarDate;
  readonly rate: Rate;
}

/** What applies on a date: the rate, the row it came from, and whether it is only carried forward. */
export interface RateInfo {
  readonly rate: Rate;
  readonly effectiveFrom: CalendarDate;
  /**
   * True when the date's FY is after the FY of the latest row and the scheme is
   * declared yearly (EPF): the running year has no declared rate yet, so the last
   * declared one stands in. PPF's latest quarterly rate simply continues.
   */
  readonly provisional: boolean;
}

/**
 * A scheme's official rates as a dated series. `rateOn(date)` is the latest row
 * whose `effectiveFrom` is on or before the date; before the first row there is none.
 * Pure: built from rows, no I/O.
 */
export class RateTimeline {
  private readonly rows: readonly DatedRate[];

  private constructor(
    readonly scheme: OfficialRateScheme,
    rows: readonly DatedRate[],
  ) {
    // Sorted once; a later duplicate date wins, so row order never changes a result.
    const byDate = new Map<string, DatedRate>();
    for (const row of rows) if (row.scheme === scheme) byDate.set(row.effectiveFrom.toISO(), row);
    this.rows = [...byDate.values()].sort((a, b) => a.effectiveFrom.compareTo(b.effectiveFrom));
  }

  static from(scheme: OfficialRateScheme, rows: readonly DatedRate[]): RateTimeline {
    return new RateTimeline(scheme, rows);
  }

  /** The seed / fallback: the yearly code table, each FY's rate effective 1 April. */
  static fromYearly(scheme: OfficialRateScheme): RateTimeline {
    return new RateTimeline(
      scheme,
      Object.entries(OFFICIAL_SCHEME_RATES[scheme]).map(([fy, percent]) => ({
        scheme,
        effectiveFrom: FinancialYear.parse(fy).start,
        rate: Rate.annual(percent, "ACT_365F"),
      })),
    );
  }

  get entries(): readonly DatedRate[] {
    return this.rows;
  }

  get isEmpty(): boolean {
    return this.rows.length === 0;
  }

  rateOn(on: CalendarDate): Rate | undefined {
    return this.rateInfoOn(on)?.rate;
  }

  rateInfoOn(on: CalendarDate): RateInfo | undefined {
    let found: DatedRate | undefined;
    for (const row of this.rows) {
      if (row.effectiveFrom.isAfter(on)) break;
      found = row;
    }
    if (!found) return undefined;
    const latest = this.rows[this.rows.length - 1];
    const provisional =
      this.scheme === "EPF" &&
      found === latest &&
      FinancialYear.containing(on).startYear > FinancialYear.containing(latest.effectiveFrom).startYear;
    return { rate: found.rate, effectiveFrom: found.effectiveFrom, provisional };
  }

  /** The rate of each of a FY's twelve months (rate on the 1st), April first. */
  monthlyRates(year: FinancialYear): readonly (RateInfo | undefined)[] {
    return Array.from({ length: 12 }, (_, offset) => this.rateInfoOn(year.start.plusMonths(offset)));
  }

  /** Same dates, each rate transformed (e.g. PPF premature closure: 1% less). */
  map(transform: (rate: Rate) => Rate): RateTimeline {
    return new RateTimeline(this.scheme, this.rows.map((row) => ({ ...row, rate: transform(row.rate) })));
  }
}

/** "7.1", "7.775": a rate as the plain percent string the Rates sheet shows. */
export function percentString(rate: Rate): string {
  return Number(rate.percent.toFixed(4)).toString();
}

/**
 * Persistence port for the editable official rates (global reference data, one
 * set for the whole installation — like `charge_rates` / `tax_rules`).
 */
export interface OfficialRateRow {
  readonly id: string;
  readonly scheme: OfficialRateScheme;
  readonly effectiveFrom: CalendarDate;
  readonly rate: Rate;
  readonly declaredOn: CalendarDate | null;
  readonly sourceNote: string | null;
}

export interface OfficialRateStore {
  /** Live rows (tombstones excluded), ordered by scheme then effective date. */
  officialRates(): Promise<readonly OfficialRateRow[]>;
  addOfficialRate(row: Omit<OfficialRateRow, "id">): Promise<{ id: string }>;
  /** Tombstones a live row; false when there was none. */
  removeOfficialRate(id: string): Promise<boolean>;
}

/** Timelines from stored rows; a scheme with no rows falls back to the code table. */
export function officialTimelines(rows: readonly OfficialRateRow[]): Record<OfficialRateScheme, RateTimeline> {
  const build = (scheme: OfficialRateScheme) => {
    const timeline = RateTimeline.from(scheme, rows);
    return timeline.isEmpty ? RateTimeline.fromYearly(scheme) : timeline;
  };
  return { PPF: build("PPF"), EPF: build("EPF") };
}

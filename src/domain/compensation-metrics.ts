/**
 * Career compensation metrics (CC-2, D-CC4/D-CC6/D-CC7). Pure functions; each
 * derived number carries the formula that produced it (RULES §2.8).
 *
 * Money stays bigint. Pro-rating sums `annual × days` exactly and divides by the
 * period's days once, half-even, per component. Percentages are computed in bigint
 * and become a `Percentage`; only CAGR, which needs a fractional power, goes through
 * a float — on a dimensionless ratio, never on an amount.
 */

import { divideRounded, Money, pow10 } from "@/core/money";
import { Percentage } from "@/core/numeric";
import { exactRatio } from "@/core/ratio";
import { CalendarDate, FinancialYear } from "@/core/time";
import {
  breakdownOf, COMPENSATION_CURRENCY, type CompensationRevision, type ComponentKind, type Employment, type EquityGrant,
} from "./compensation";

export type Derived<T> =
  | { readonly ok: true; readonly value: T; readonly formula: string }
  | { readonly ok: false; readonly reason: string };

/** Headline basis (Q1): the rate in force at period end (default), or what accrued in the period. */
export type CtcBasis = "ANNUALISED" | "EARNED";

export type StackKey = ComponentKind | "UNALLOCATED";

/** A reporting period: an Indian FY (default, D-CC5) or a calendar year. */
export interface CompensationPeriod {
  readonly label: string;
  readonly start: CalendarDate;
  readonly end: CalendarDate;
}

export function financialYearPeriod(fy: FinancialYear): CompensationPeriod {
  return { label: `FY ${fy.label}`, start: fy.start, end: fy.end };
}

export function calendarYearPeriod(anyDayIn: CalendarDate): CompensationPeriod {
  const year = anyDayIn.year;
  return { label: String(year), start: CalendarDate.of(year, 1, 1), end: CalendarDate.of(year, 12, 31) };
}

/** One dated rate: a revision applied from `from` through `through` (inclusive; null = open). */
export interface RateSegment {
  readonly employment: Employment;
  readonly revision: CompensationRevision;
  readonly from: CalendarDate;
  readonly through: CalendarDate | null;
}

/** Revisions run until the next revision of the same employment, or the employment's end (D-CC4). */
export function rateSegments(employments: readonly Employment[], revisions: readonly CompensationRevision[]): RateSegment[] {
  const segments: RateSegment[] = [];
  for (const employment of employments) {
    const own = revisions.filter((r) => r.employmentId === employment.id).sort((a, b) => a.effectiveOn.compareTo(b.effectiveOn));
    own.forEach((revision, index) => {
      const next = own[index + 1];
      const from = CalendarDate.max(revision.effectiveOn, employment.startedOn);
      const nextDay = next ? next.effectiveOn.plusDays(-1) : null;
      const through = nextDay === null ? employment.endedOn : employment.endedOn === null ? nextDay : CalendarDate.min(nextDay, employment.endedOn);
      if (through === null || !through.isBefore(from)) segments.push({ employment, revision, from, through });
    });
  }
  return segments.sort((a, b) => a.from.compareTo(b.from));
}

/** Units vested of a grant by `date`: nothing before the cliff, then evenly by completed month, capped. */
export function vestedFraction(grant: EquityGrant, date: CalendarDate): { readonly numerator: bigint; readonly denominator: bigint } {
  const totalMonths = BigInt(grant.vestingYears * 12);
  const months = grant.vestingStartOn.monthsUntil(date);
  if (months < grant.cliffMonths || months < 0) return { numerator: 0n, denominator: totalMonths };
  const vested = BigInt(months) > totalMonths ? totalMonths : BigInt(months);
  return { numerator: vested, denominator: totalMonths };
}

/** Past the cliff and not yet fully vested on `date`. */
export function isVesting(grant: EquityGrant, date: CalendarDate): boolean {
  const months = grant.vestingStartOn.monthsUntil(date);
  return months >= grant.cliffMonths && months < grant.vestingYears * 12;
}

/** Notional value vested by `date`, rounded once half-even. */
export function vestedValue(grant: EquityGrant, date: CalendarDate): Money {
  const f = vestedFraction(grant, date);
  return Money.fromMinor(divideRounded(grant.grantValue.minor * f.numerator, f.denominator, "HALF_EVEN"), COMPENSATION_CURRENCY);
}

export interface PeriodCompensation {
  readonly period: CompensationPeriod;
  readonly basis: CtcBasis;
  /** Null when there is nothing to show (a gap): no employment at period end (annualised) or in the period (earned). */
  readonly stack: ReadonlyMap<StackKey, Money> | null;
  readonly cash: Money | null;
  readonly total: Money | null;
  /** Some of the period was not employed, or the period is not over yet. */
  readonly partial: boolean;
  readonly formula: string;
}

const zero = () => Money.zero(COMPENSATION_CURRENCY);

/**
 * CTC for one period. Recurring components are the rate in force at the period end
 * (annualised) or each rate × its days ÷ the period's days (earned). One-time
 * components count in full in the period of their revision's effective date. Notional
 * equity follows its vesting (cliff, then monthly): annualised counts grant ÷ years
 * once the cliff has passed; earned counts what vested inside the period.
 */
export function periodCompensation(segments: readonly RateSegment[], period: CompensationPeriod, basis: CtcBasis, asOf: CalendarDate): PeriodCompensation {
  const through = CalendarDate.min(period.end, asOf);
  const periodDays = BigInt(period.start.daysUntil(period.end) + 1);
  const numerators = new Map<StackKey, bigint>();
  const add = (key: StackKey, minor: bigint) => numerators.set(key, (numerators.get(key) ?? 0n) + minor);
  let coveredDays = 0;
  let employedAtEnd = false;
  const grants = new Map<string, { grant: EquityGrant; endsOn: CalendarDate | null }>();

  if (through.isBefore(period.start)) return empty(period, basis, true);

  for (const segment of segments) {
    const start = CalendarDate.max(segment.from, period.start);
    const end = segment.through === null ? through : CalendarDate.min(segment.through, through);
    const days = start.isAfter(end) ? 0 : start.daysUntil(end) + 1;
    const covers = !segment.from.isAfter(through) && (segment.through === null || !segment.through.isBefore(through));
    if (covers) employedAtEnd = true;
    coveredDays += days;
    const breakdown = breakdownOf(segment.revision);
    const recurring = segment.revision.components.filter((c) => !c.isOneTime && c.equity === null);
    const unallocated = breakdown.unallocated !== null && breakdown.unallocated.isPositive ? breakdown.unallocated.minor : 0n;
    const weight = basis === "ANNUALISED" ? (covers ? periodDays : 0n) : BigInt(days);
    for (const c of recurring) add(c.kind, c.annual.minor * weight);
    if (unallocated > 0n) add("UNALLOCATED", unallocated * weight);
    for (const c of segment.revision.components) {
      if (c.equity !== null) grants.set(`${c.equity.vestingStartOn.toISO()}|${c.equity.grantValue.minor}|${c.equity.vestingYears}`, { grant: c.equity, endsOn: segment.employment.endedOn });
    }
  }

  // Count coverage once even when two employments overlap.
  coveredDays = Math.min(coveredDays, period.start.daysUntil(through) + 1);
  if (coveredDays === 0) return empty(period, basis, true);
  if (basis === "ANNUALISED" && !employedAtEnd) return empty(period, basis, true);

  const stack = new Map<StackKey, Money>();
  for (const [key, numerator] of numerators) {
    const minor = divideRounded(numerator, periodDays, "HALF_EVEN");
    if (minor !== 0n) stack.set(key, Money.fromMinor(minor, COMPENSATION_CURRENCY));
  }
  // One-time components: in full, in the period of their revision's effective date.
  const seen = new Set<string>();
  for (const segment of segments) {
    const revision = segment.revision;
    if (seen.has(revision.id) || revision.effectiveOn.isBefore(period.start) || revision.effectiveOn.isAfter(through)) continue;
    seen.add(revision.id);
    for (const c of revision.components.filter((x) => x.isOneTime)) stack.set(c.kind, (stack.get(c.kind) ?? zero()).plus(c.annual));
  }
  // Notional equity, deduplicated across revisions that repeat the same grant.
  for (const { grant, endsOn } of grants.values()) {
    const stop = endsOn === null ? through : CalendarDate.min(endsOn, through);
    const amount = basis === "ANNUALISED"
      ? (employedAtEnd && isVesting(grant, through) ? grant.grantValue.dividedBy(BigInt(grant.vestingYears), "HALF_EVEN") : zero())
      : vestedValue(grant, stop).minus(vestedValue(grant, period.start.plusDays(-1)));
    if (amount.isPositive) stack.set("EQUITY_GRANT", (stack.get("EQUITY_GRANT") ?? zero()).plus(amount));
  }

  const total = [...stack.values()].reduce((sum, m) => sum.plus(m), zero());
  const cash = total.minus(stack.get("EQUITY_GRANT") ?? zero());
  const partial = coveredDays < Number(periodDays);
  return {
    period, basis, stack, cash, total, partial,
    formula: basis === "ANNUALISED"
      ? `rate in force on ${through.toISO()} + one-time items dated in ${period.label}; ESOP/RSU = grant ÷ vesting years once past the cliff`
      : `Σ(annual rate × days in force) ÷ ${periodDays} days, rounded half-even once per component; one-time items in full; ESOP/RSU = value vested in ${period.label}`,
  };
}

function empty(period: CompensationPeriod, basis: CtcBasis, partial: boolean): PeriodCompensation {
  return { period, basis, stack: null, cash: null, total: null, partial, formula: "not employed — shown as a gap, not zero" };
}

/** (new − old) ÷ old as a percentage, exact in bigint, rounded half-even to six places. */
export function percentChange(from: Money | null, to: Money | null, what: string): Derived<Percentage> {
  if (from === null || to === null) return { ok: false, reason: `${what} is not known for both sides.` };
  if (from.isZero) return { ok: false, reason: `${what} was zero before, so a percentage is undefined.` };
  const scaled = divideRounded((to.minor - from.minor) * 100n * pow10(6), from.minor, "HALF_EVEN");
  return { ok: true, value: Percentage.fromScaled(scaled), formula: `(${what} after − ${what} before) ÷ ${what} before × 100` };
}

export interface Hike {
  readonly from: CompensationRevision;
  readonly to: CompensationRevision;
  /** The new revision is the first of a different employment (a job switch). */
  readonly isSwitch: boolean;
  readonly fixed: Derived<Percentage>;
  readonly cash: Derived<Percentage>;
  readonly total: Derived<Percentage>;
}

/** Hike at each revision vs the one before it, across employments. A switch compares the new job's first revision with the old job's last. */
export function hikes(revisions: readonly CompensationRevision[]): Hike[] {
  const ordered = [...revisions].sort((a, b) => a.effectiveOn.compareTo(b.effectiveOn));
  return ordered.slice(1).map((to, index) => {
    const from = ordered[index];
    const a = breakdownOf(from), b = breakdownOf(to);
    // Recurring cash only: a joining bonus is not a raise.
    return {
      from, to,
      isSwitch: from.employmentId !== to.employmentId,
      fixed: percentChange(a.fixedPay, b.fixedPay, "fixed pay"),
      cash: percentChange(a.cashCtc.minus(a.oneTime), b.cashCtc.minus(b.oneTime), "recurring cash CTC"),
      total: percentChange(a.totalCtc.minus(a.oneTime), b.totalCtc.minus(b.oneTime), "recurring total CTC"),
    };
  });
}

export interface YearOnYear {
  readonly period: CompensationPeriod;
  readonly change: Derived<Percentage>;
}

/** YoY % between consecutive periods' figures (annualised at period end by default). */
export function yearOnYear(rows: readonly PeriodCompensation[], includeEquity: boolean): YearOnYear[] {
  return rows.slice(1).map((row, index) => {
    const prev = rows[index];
    const pick = (r: PeriodCompensation) => (includeEquity ? r.total : r.cash);
    return { period: row.period, change: percentChange(pick(prev), pick(row), includeEquity ? "total CTC" : "cash CTC") };
  });
}

/** Fixed-pay CAGR, first base line to latest. Refused under one year or from zero (D-CC7). */
export function fixedPayCagr(revisions: readonly CompensationRevision[]): Derived<Percentage> {
  const withBase = [...revisions].sort((a, b) => a.effectiveOn.compareTo(b.effectiveOn)).flatMap((r) => {
    const fixed = breakdownOf(r).fixedPay;
    return fixed === null ? [] : [{ on: r.effectiveOn, fixed }];
  });
  if (withBase.length < 2) return { ok: false, reason: "Needs two pay changes with a base pay line." };
  const first = withBase[0], last = withBase[withBase.length - 1];
  const days = first.on.daysUntil(last.on);
  if (days < 365) return { ok: false, reason: "Needs at least one year between the first and latest base pay." };
  if (first.fixed.isZero) return { ok: false, reason: "The first base pay is zero, so growth is undefined." };
  const years = days / 365.2425;
  const growth = Math.pow(exactRatio(last.fixed.minor, first.fixed.minor), 1 / years) - 1;
  return {
    ok: true,
    value: Percentage.of((growth * 100).toFixed(6)),
    formula: `(latest base ÷ first base)^(1 ÷ ${years.toFixed(2)} years) − 1, from ${first.on.toISO()} to ${last.on.toISO()}`,
  };
}

/** Net monthly × 12 ÷ recurring cash CTC. */
export function inHandRatio(net: Money | null, revision: CompensationRevision): Derived<Percentage> {
  const b = breakdownOf(revision);
  const cash = b.cashCtc.minus(b.oneTime);
  if (net === null) return { ok: false, reason: "No in-hand pay entered." };
  if (cash.isZero) return { ok: false, reason: "Cash CTC is zero." };
  const scaled = divideRounded(net.minor * 12n * 100n * pow10(6), cash.minor, "HALF_EVEN");
  return { ok: true, value: Percentage.fromScaled(scaled), formula: "net monthly × 12 ÷ recurring cash CTC × 100" };
}

/** Variable (target) ÷ recurring cash CTC. */
export function variableShare(revision: CompensationRevision): Derived<Percentage> {
  const b = breakdownOf(revision);
  const cash = b.cashCtc.minus(b.oneTime);
  if (cash.isZero) return { ok: false, reason: "Cash CTC is zero." };
  const scaled = divideRounded(b.variableTarget.minor * 100n * pow10(6), cash.minor, "HALF_EVEN");
  return { ok: true, value: Percentage.fromScaled(scaled), formula: "variable target ÷ recurring cash CTC × 100" };
}

/** The periods to chart: from the earliest employment start to `asOf`. */
export function financialYearsSpanned(employments: readonly Employment[], asOf: CalendarDate): FinancialYear[] {
  if (employments.length === 0) return [];
  const first = employments.reduce((min, e) => CalendarDate.min(min, e.startedOn), employments[0].startedOn);
  const last = FinancialYear.containing(asOf);
  const years: FinancialYear[] = [];
  for (let fy = FinancialYear.containing(first); fy.startYear <= last.startYear; fy = fy.next()) years.push(fy);
  return years;
}

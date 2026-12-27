/**
 * Earnings hub Overview (earnings-hub.md, D-EH2): one growth story built from two
 * reference records — career revisions (what was promised) and the money journal
 * (what actually arrived). Pure: no I/O, no clock. Never part of net worth,
 * standing, ratings or projections (D-CC1, D-MJ1); `tests/earnings-overview.spec.ts`
 * and the two isolation specs hold that.
 *
 * Absence is never zero: a financial year with no pay in force has `promised: null`,
 * and a year with no journal entry at all has `received: null` ("unrecorded").
 */
import { Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import { CalendarDate, FinancialYear } from "@/core/time";
import { breakdownOf, COMPENSATION_CURRENCY, resolveInHand, type CompensationRevision, type Employment } from "./compensation";
import {
  financialYearPeriod, financialYearsSpanned, hikes, periodCompensation, rateSegments,
  type CtcBasis, type Derived, type Hike,
} from "./compensation-metrics";
import { NOT_EARNED, effectiveNet, financialYearOf, type InCategory, type JournalEntryInput } from "./money-journal";

/** Journal IN categories that count as money earned from work (D-EH3). */
export const EARNED_FROM_WORK: readonly InCategory[] = Object.freeze([
  "SALARY", "BONUS", "VARIABLE_PAY", "ARREARS", "LEAVE_ENCASHMENT", "JOINING_RETENTION_BONUS", "ESOP_RSU_SALE", "FREELANCE", "GRATUITY",
] as const);
const EARNED_SET: ReadonlySet<string> = new Set(EARNED_FROM_WORK);

export const RECEIVED_FORMULA = "Received = Σ in-hand (net, else gross − TDS − other deductions) of journal money-in entries in salary, bonus, variable pay, arrears, leave encashment, joining/retention bonus, ESOP/RSU sale, freelance and gratuity";
export const LIFETIME_FORMULA = "Lifetime earned = Σ in-hand of journal money-in entries that are your own earnings (salary, bonus, arrears, government contributions, interest…), excluding refunds, asset sales, PF withdrawals, loans paid back to you (#lent) and family money (#family-funded)";
export const TOTAL_RECEIVED_FORMULA = "Total received = Σ in-hand of every journal money-in entry (all categories and tags)";
/** Money-in that is not the owner's own earning: loan repayments and pass-through family money (D-NS7, 27b). */
const NOT_OWN_IN_TAGS: readonly string[] = ["lent", "family-funded"];

export function isEarnedFromWork(entry: Pick<JournalEntryInput, "direction" | "category">): boolean {
  return entry.direction === "IN" && EARNED_SET.has(entry.category);
}

export interface EarningsYear {
  readonly fy: FinancialYear;
  /** Null when no pay was in force (annualised: at year end; earned: at any point in the year). */
  readonly promised: Money | null;
  readonly promisedPartial: boolean;
  readonly promisedFormula: string;
  /** Null when the journal has no entry at all in this FY: unrecorded, not zero. */
  readonly received: Money | null;
  /** received ÷ promised × 100; null when either side is unknown or promised is zero. */
  readonly realisation: Percentage | null;
}

export interface EarningsInput {
  readonly employments: readonly Employment[];
  readonly revisions: readonly CompensationRevision[];
  readonly entries: readonly JournalEntryInput[];
  readonly asOf: CalendarDate;
  readonly basis: CtcBasis;
  readonly includeEquity: boolean;
}

/** Every FY from the earliest job start or journal entry to the FY containing `asOf`, oldest first. */
export function earningsYears(input: EarningsInput): EarningsYear[] {
  const current = FinancialYear.containing(input.asOf);
  const starts = [
    ...financialYearsSpanned(input.employments, input.asOf).map((fy) => fy.startYear),
    ...input.entries.map((e) => financialYearOf(e).startYear).filter((y) => y <= current.startYear),
  ];
  if (starts.length === 0) return [];
  const segments = rateSegments(input.employments, input.revisions);
  const recorded = new Map<number, Money>();
  for (const e of input.entries) {
    const y = financialYearOf(e).startYear;
    const base = recorded.get(y) ?? Money.zero(COMPENSATION_CURRENCY);
    recorded.set(y, isEarnedFromWork(e) ? base.plus(effectiveNet(e)) : base);
  }
  const years: EarningsYear[] = [];
  for (let y = Math.min(...starts); y <= current.startYear; y++) {
    const fy = FinancialYear.startingIn(y);
    const period = periodCompensation(segments, financialYearPeriod(fy), input.basis, input.asOf);
    const promised = period.stack === null ? null : input.includeEquity ? period.total : period.cash;
    const received = recorded.get(y) ?? null;
    years.push(Object.freeze({
      fy,
      promised,
      promisedPartial: period.partial,
      promisedFormula: period.formula,
      received,
      realisation: promised !== null && received !== null && promised.isPositive ? Percentage.ratio(received, promised) : null,
    }));
  }
  return years;
}

export interface EarningsKpis {
  /** Recurring CTC of the revision in force on `asOf` (one-time bonuses excluded). */
  readonly currentCtc: Derived<Money>;
  readonly currentInHand: Derived<Money>;
  /** Own earnings only (salary, bonus, arrears, government contributions…). */
  readonly lifetimeReceived: Derived<Money>;
  /** Every money-in entry, including refunds, loans paid back and family money. */
  readonly totalReceived: Derived<Money>;
  readonly lastHike: Derived<Percentage>;
  readonly lastHikeOn: CalendarDate | null;
  readonly lastHikeIsSwitch: boolean;
}

export function earningsKpis(input: EarningsInput): EarningsKpis {
  const inForce = rateSegments(input.employments, input.revisions).filter((s) => !s.from.isAfter(input.asOf) && (s.through === null || !s.through.isBefore(input.asOf)));
  const latest = inForce.at(-1)?.revision ?? null;
  let currentCtc: Derived<Money> = { ok: false, reason: "No pay change is in force today." };
  let currentInHand: Derived<Money> = { ok: false, reason: "No pay change is in force today." };
  if (latest) {
    const b = breakdownOf(latest);
    currentCtc = {
      ok: true,
      value: (input.includeEquity ? b.totalCtc : b.cashCtc).minus(b.oneTime),
      formula: input.includeEquity ? "total CTC (incl. notional ESOP) − one-time bonuses, pay change in force today" : "cash CTC (total − ESOP) − one-time bonuses, pay change in force today",
    };
    const net = resolveInHand(latest.inHand).net;
    currentInHand = net === null
      ? { ok: false, reason: "The pay change in force has no in-hand pay entered." }
      : { ok: true, value: net, formula: "monthly net pay of the revision in force (entered, else gross − PF − PT − TDS − other)" };
  }
  const allIns = input.entries.filter((e) => e.direction === "IN");
  const ins = allIns.filter((e) => !NOT_EARNED.has(e.category as InCategory) && !e.tags.some((t) => NOT_OWN_IN_TAGS.includes(t)));
  const total = (xs: readonly JournalEntryInput[]) => xs.reduce((t, e) => t.plus(effectiveNet(e)), Money.zero(COMPENSATION_CURRENCY));
  const lifetimeReceived: Derived<Money> = ins.length === 0
    ? { ok: false, reason: "No earning in the journal yet." }
    : { ok: true, value: total(ins), formula: LIFETIME_FORMULA };
  const totalReceived: Derived<Money> = allIns.length === 0
    ? { ok: false, reason: "No money-in entry in the journal yet." }
    : { ok: true, value: total(allIns), formula: TOTAL_RECEIVED_FORMULA };
  const past: Hike[] = hikes(input.revisions).filter((h) => !h.to.effectiveOn.isAfter(input.asOf));
  const last = past.at(-1) ?? null;
  const pick = last ? (input.includeEquity ? last.total : last.cash) : null;
  return {
    currentCtc,
    currentInHand,
    lifetimeReceived,
    totalReceived,
    lastHike: pick ?? { ok: false, reason: "Needs two pay changes." },
    lastHikeOn: last?.to.effectiveOn ?? null,
    lastHikeIsSwitch: last?.isSwitch ?? false,
  };
}

export interface TimelineEntry {
  readonly employment: Employment;
  /** Distinct titles over time: the role, then any title set on a revision. */
  readonly titles: readonly string[];
  readonly revisions: number;
}

/** Employers and roles, newest first. */
export function careerTimeline(employments: readonly Employment[], revisions: readonly CompensationRevision[]): TimelineEntry[] {
  return [...employments].sort((a, b) => b.startedOn.compareTo(a.startedOn)).map((employment) => {
    const own = revisions.filter((r) => r.employmentId === employment.id).sort((a, b) => a.effectiveOn.compareTo(b.effectiveOn));
    const titles = [employment.role, ...own.flatMap((r) => (r.titleAtRevision ? [r.titleAtRevision] : []))];
    return { employment, titles: titles.filter((t, i) => titles.indexOf(t) === i), revisions: own.length };
  });
}

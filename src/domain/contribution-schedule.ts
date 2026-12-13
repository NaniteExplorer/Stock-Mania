/**
 * Contribution schedules — SIPs, RDs and NPS / PPF / EPF autopay — as one
 * aggregate (requirement P5/P6, `_architecture/requirements/investments-redesign.md`).
 *
 * A schedule is terms plus an append-only list of owner actions. Nothing is
 * stored as "the current amount" or "this instalment's status": both are derived
 * here, every time, from the terms and the actions — the same replay rule
 * `deposits.ts` follows for balances. Deleting a derived value changes nothing.
 *
 * Owner actions (all optional, all reversible by a later action):
 *   OVERRIDE       this one instalment is a different amount
 *   SKIP           this one instalment is skipped
 *   PAID           this instalment was paid, on a date, for an amount
 *   CHANGE_AMOUNT  from this date onward the amount is X (step-up restarts from here)
 *   PAUSE          no instalments fall due from `from` to `until` inclusive
 *   STOP           no instalments fall due on or after this date
 *   RESUME         lifts a STOP from this date
 *
 * Instalment status, as of a date:
 *   PAID      paid within grace of the due date
 *   LATE      paid, but after the grace period
 *   SKIPPED   the owner skipped it
 *   UPCOMING  due after `asOf`
 *   DUE       due on or before `asOf`, still within grace
 *   MISSED    unpaid and past grace
 *
 * Posting (step 7 of the plan) reads `instalments()` and posts DUE/MISSED ones the
 * owner confirms or that auto-confirm; it lives in a use case, not here.
 */

import { Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import type { Cadence } from "@/core/recurrence";
import { CalendarDate } from "@/core/time";

export type ScheduleTarget = "SIP" | "RD" | "NPS" | "PPF" | "EPF";

export type StepUp =
  | { readonly kind: "PERCENT"; readonly percent: Percentage }
  | { readonly kind: "AMOUNT"; readonly amount: Money };

export interface ScheduleTerms {
  readonly target: ScheduleTarget;
  /** First due date. Later ones are counted from it, so 31 Jan → 28 Feb → 31 Mar. */
  readonly startsOn: CalendarDate;
  readonly cadence: Cadence;
  readonly amount: Money;
  /** Applied once a year, on each anniversary of the start (or of the last CHANGE_AMOUNT). */
  readonly stepUp: StepUp | null;
  /** Last day an instalment may fall on (RD tenure end, SIP end), or null. */
  readonly endsOn: CalendarDate | null;
  /** Days after the due date an unpaid instalment is DUE rather than MISSED. */
  readonly graceDays: number;
}

export type ScheduleAction =
  | { readonly type: "OVERRIDE"; readonly dueOn: CalendarDate; readonly amount: Money }
  | { readonly type: "SKIP"; readonly dueOn: CalendarDate }
  | { readonly type: "PAID"; readonly dueOn: CalendarDate; readonly paidOn: CalendarDate; readonly amount: Money }
  | { readonly type: "CHANGE_AMOUNT"; readonly from: CalendarDate; readonly amount: Money }
  | { readonly type: "PAUSE"; readonly from: CalendarDate; readonly until: CalendarDate }
  | { readonly type: "STOP"; readonly on: CalendarDate }
  | { readonly type: "RESUME"; readonly on: CalendarDate };

export type InstalmentStatus = "PAID" | "LATE" | "SKIPPED" | "UPCOMING" | "DUE" | "MISSED";

export interface Instalment {
  readonly dueOn: CalendarDate;
  /** The amount expected for this instalment, after step-up, changes and override. */
  readonly expected: Money;
  readonly status: InstalmentStatus;
  readonly paidOn: CalendarDate | null;
  readonly paidAmount: Money | null;
}

export type ScheduleState = "ACTIVE" | "PAUSED" | "STOPPED" | "ENDED";

const STEP: Record<Cadence, number> = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, ANNUAL: 12 };

/** Safety bound: 100 years of monthly instalments. */
const MAX_INSTALMENTS = 1200;

function validate(terms: ScheduleTerms): void {
  if (!terms.amount.isPositive) throw new RangeError("A schedule amount must be positive.");
  if (!Number.isInteger(terms.graceDays) || terms.graceDays < 0) {
    throw new RangeError("graceDays must be a non-negative whole number.");
  }
  if (terms.endsOn && terms.endsOn.isBefore(terms.startsOn)) {
    throw new RangeError("A schedule cannot end before it starts.");
  }
}

/**
 * Whether a date is inside a STOP not lifted by a later RESUME. Actions apply in
 * date order; on the same date the one appended later wins (actions are append-only).
 */
function stoppedOn(date: CalendarDate, actions: readonly ScheduleAction[]): boolean {
  let stopped = false;
  let latest: CalendarDate | null = null;
  for (const a of actions) {
    if (a.type !== "STOP" && a.type !== "RESUME") continue;
    if (a.on.isAfter(date)) continue;
    if (latest === null || a.on.isOnOrAfter(latest)) {
      latest = a.on;
      stopped = a.type === "STOP";
    }
  }
  return stopped;
}

function pausedOn(date: CalendarDate, actions: readonly ScheduleAction[]): boolean {
  return actions.some((a) => a.type === "PAUSE" && date.isOnOrAfter(a.from) && date.isOnOrBefore(a.until));
}

/** The base amount in force on a date and the date step-up years count from. */
function baseOn(date: CalendarDate, terms: ScheduleTerms, actions: readonly ScheduleAction[]): { amount: Money; since: CalendarDate } {
  let amount = terms.amount;
  let since = terms.startsOn;
  for (const a of actions) {
    if (a.type === "CHANGE_AMOUNT" && a.from.isOnOrBefore(date) && a.from.isOnOrAfter(since)) {
      amount = a.amount;
      since = a.from;
    }
  }
  return { amount, since };
}

function wholeYearsBetween(from: CalendarDate, to: CalendarDate): number {
  let years = Math.floor(from.monthsUntil(to) / 12);
  if (years > 0 && from.plusYears(years).isAfter(to)) years -= 1;
  return Math.max(0, years);
}

/** Amount after `years` annual step-ups. Each step rounds to the paisa (HALF_UP) and becomes the next base. */
export function steppedAmount(base: Money, stepUp: StepUp | null, years: number): Money {
  let amount = base;
  if (!stepUp) return amount;
  for (let i = 0; i < years; i += 1) {
    amount = stepUp.kind === "PERCENT"
      ? amount.plus(stepUp.percent.applyTo(amount, "HALF_UP"))
      : amount.plus(stepUp.amount);
  }
  return amount;
}

/** The expected amount for an instalment due on `dueOn`, before any per-instalment override. */
export function scheduledAmount(dueOn: CalendarDate, terms: ScheduleTerms, actions: readonly ScheduleAction[]): Money {
  const { amount, since } = baseOn(dueOn, terms, actions);
  return steppedAmount(amount, terms.stepUp, wholeYearsBetween(since, dueOn));
}

/**
 * Every instalment from the start through `through`, with status as of `asOf`.
 * Paused and stopped dates produce no instalment.
 */
export function instalments(
  terms: ScheduleTerms,
  actions: readonly ScheduleAction[],
  asOf: CalendarDate,
  through: CalendarDate,
): Instalment[] {
  validate(terms);
  const step = STEP[terms.cadence];
  const out: Instalment[] = [];
  for (let k = 0; k < MAX_INSTALMENTS; k += 1) {
    const dueOn = terms.startsOn.plusMonths(k * step);
    if (dueOn.isAfter(through)) break;
    if (terms.endsOn && dueOn.isAfter(terms.endsOn)) break;
    if (stoppedOn(dueOn, actions) || pausedOn(dueOn, actions)) continue;
    out.push(instalmentOn(dueOn, terms, actions, asOf));
  }
  return out;
}

function sameDay(a: CalendarDate, b: CalendarDate): boolean {
  return a.compareTo(b) === 0;
}

function lastOf<T extends ScheduleAction["type"]>(
  actions: readonly ScheduleAction[], type: T, dueOn: CalendarDate,
): Extract<ScheduleAction, { type: T }> | undefined {
  let found: Extract<ScheduleAction, { type: T }> | undefined;
  for (const a of actions) {
    if (a.type === type && "dueOn" in a && sameDay(a.dueOn, dueOn)) found = a as Extract<ScheduleAction, { type: T }>;
  }
  return found;
}

function instalmentOn(dueOn: CalendarDate, terms: ScheduleTerms, actions: readonly ScheduleAction[], asOf: CalendarDate): Instalment {
  const override = lastOf(actions, "OVERRIDE", dueOn);
  const expected = override ? override.amount : scheduledAmount(dueOn, terms, actions);
  const paid = lastOf(actions, "PAID", dueOn);
  if (paid) {
    const late = paid.paidOn.isAfter(dueOn.plusDays(terms.graceDays));
    return Object.freeze({ dueOn, expected, status: late ? "LATE" : "PAID", paidOn: paid.paidOn, paidAmount: paid.amount });
  }
  if (lastOf(actions, "SKIP", dueOn)) {
    return Object.freeze({ dueOn, expected, status: "SKIPPED", paidOn: null, paidAmount: null });
  }
  const status: InstalmentStatus = dueOn.isAfter(asOf)
    ? "UPCOMING"
    : asOf.isAfter(dueOn.plusDays(terms.graceDays)) ? "MISSED" : "DUE";
  return Object.freeze({ dueOn, expected, status, paidOn: null, paidAmount: null });
}

/** The schedule's state on a date. */
export function scheduleState(terms: ScheduleTerms, actions: readonly ScheduleAction[], asOf: CalendarDate): ScheduleState {
  if (terms.endsOn && asOf.isAfter(terms.endsOn)) return "ENDED";
  if (stoppedOn(asOf, actions)) return "STOPPED";
  if (pausedOn(asOf, actions)) return "PAUSED";
  return "ACTIVE";
}

/** The next instalment that is not yet settled (UPCOMING or DUE), if any, looking up to two cadence steps past `asOf` plus a year of pauses. */
export function nextInstalment(terms: ScheduleTerms, actions: readonly ScheduleAction[], asOf: CalendarDate): Instalment | null {
  const horizon = asOf.plusMonths(STEP[terms.cadence] * 2 + 12);
  return instalments(terms, actions, asOf, horizon).find((i) => i.status === "DUE" || i.status === "UPCOMING") ?? null;
}

/** Totals over a list of instalments: what was expected to date, and what was paid. */
export function contributed(list: readonly Instalment[], zero: Money): { expectedToDate: Money; paid: Money } {
  let expectedToDate = zero;
  let paid = zero;
  for (const i of list) {
    if (i.status === "UPCOMING" || i.status === "SKIPPED") continue;
    expectedToDate = expectedToDate.plus(i.expected);
    if (i.paidAmount) paid = paid.plus(i.paidAmount);
  }
  return { expectedToDate, paid };
}

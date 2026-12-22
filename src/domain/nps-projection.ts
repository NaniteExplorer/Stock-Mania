/**
 * NPS investment choice, allocation and corpus **estimate** (nps-projection.md, step 1).
 *
 * Pure: no I/O, no clock. Every figure here is an ESTIMATE from assumed returns —
 * it never enters net worth, the ledger or a rating (plan D1).
 *
 * Precision (RULES §1): money is bigint paisa; allocation shares and returns are
 * integer basis points (10000 = 100%; 1000 = 10% a year). The balance is carried at
 * 10⁻⁹ paisa internally and rounded half-up exactly once, at each output figure.
 * Display rounding (nearest ₹1,000) is a separate helper (plan D2).
 *
 * Compounding: monthly, nominal (annual bps ÷ 12). Each month the balance grows by
 * the allocation-weighted return, then that month's SIP is added (end of month).
 * Auto/BLC allocations are re-set on each birthday from the glide table (plan D5).
 */
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { GLIDE_PATHS, glideAllocationAt, type GlideChoice } from "./nps-glide-paths";

export type NpsChoice = "ACTIVE" | GlideChoice;
export const NPS_CHOICES: readonly NpsChoice[] = Object.freeze(["ACTIVE", "AUTO_LC75", "AUTO_LC50", "AUTO_LC25", "BLC"]);
export type NpsSubscriber = "NON_GOVT" | "GOVT";
export const NPS_SUBSCRIBERS: readonly NpsSubscriber[] = Object.freeze(["NON_GOVT", "GOVT"]);
export type NpsProjectionTier = "TIER_I" | "TIER_II";

/** Basis points per asset class: E equity, C corporate debt, G government securities, A alternatives. */
export interface ClassBps {
  readonly E: number;
  readonly C: number;
  readonly G: number;
  readonly A: number;
}
const CLASSES = ["E", "C", "G", "A"] as const;

/** Owner-approved defaults (2026-12-22): E 10%, C 8%, G 7.5%, A 8% a year. */
export const DEFAULT_NPS_RETURNS_BPS: ClassBps = Object.freeze({ E: 1000, C: 800, G: 750, A: 800 });
/** Low/high scenarios: each class ∓/± 2 percentage points, floor 0. */
export const SCENARIO_SPREAD_BPS = 200;
/** Active equity cap: 75% Tier I, 100% Tier II (research 2026-12-22; primary text not fetched). */
export const ACTIVE_EQUITY_CAP_BPS = 7500;
export const ACTIVE_EQUITY_CAP_TIER_II_BPS = 10000;
/** Alternative assets cap — UNVERIFIED (no current primary source); editable constant. */
export const ACTIVE_ALTERNATIVE_CAP_BPS = 500;
export const MAX_RETURN_BPS = 3000;

export interface NpsPlan {
  readonly choice: NpsChoice;
  /** ACTIVE only; null for Auto/BLC (derived from age). */
  readonly allocation: ClassBps | null;
  /** Null = the defaults. */
  readonly returns: ClassBps | null;
  /** Tier II horizon override; null = 60th birthday. Ignored for Tier I. */
  readonly targetDate: CalendarDate | null;
  readonly subscriber: NpsSubscriber;
}

export type FieldErrors = Record<string, string[]>;

function isBps(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
}

/** Active choice: four whole-bps shares summing to 100%, E ≤ 75% (Tier II 100%), A ≤ 5%. */
export function validateActiveAllocation(allocation: ClassBps | null | undefined, tier: NpsProjectionTier = "TIER_I"): FieldErrors {
  const errors: FieldErrors = {};
  if (!allocation) return { allocation: ["Active choice needs an E/C/G/A allocation."] };
  for (const key of CLASSES) {
    if (!isBps(allocation[key], 10000)) errors[`allocation.${key}`] = ["Enter a share between 0% and 100%."];
  }
  if (Object.keys(errors).length > 0) return errors;
  const sum = allocation.E + allocation.C + allocation.G + allocation.A;
  if (sum !== 10000) errors.allocation = [`Shares must add up to 100% (now ${(sum / 100).toFixed(2)}%).`];
  const cap = tier === "TIER_II" ? ACTIVE_EQUITY_CAP_TIER_II_BPS : ACTIVE_EQUITY_CAP_BPS;
  if (allocation.E > cap) errors["allocation.E"] = [`Equity is capped at ${cap / 100}% under Active choice.`];
  if (allocation.A > ACTIVE_ALTERNATIVE_CAP_BPS) errors["allocation.A"] = ["Alternative assets are capped at 5% under Active choice."];
  return errors;
}

export function validateReturns(returns: ClassBps | null | undefined): FieldErrors {
  if (returns == null) return {};
  const errors: FieldErrors = {};
  for (const key of CLASSES) {
    if (!isBps(returns[key], MAX_RETURN_BPS)) errors[`returns.${key}`] = ["Enter a yearly return between 0% and 30%."];
  }
  return errors;
}

export function validateNpsPlan(plan: NpsPlan, tier: NpsProjectionTier = "TIER_I"): FieldErrors {
  const errors: FieldErrors = {};
  if (!NPS_CHOICES.includes(plan.choice)) errors.choice = ["Pick an investment choice."];
  if (!NPS_SUBSCRIBERS.includes(plan.subscriber)) errors.subscriber = ["Pick government or non-government."];
  if (plan.choice === "ACTIVE") Object.assign(errors, validateActiveAllocation(plan.allocation, tier));
  else if (plan.allocation !== null) errors.allocation = ["Auto and Balanced choices take their allocation from age."];
  Object.assign(errors, validateReturns(plan.returns));
  return errors;
}

/** Whole years from `bornOn` to `on` (birthday counts). */
export function npsAgeOn(bornOn: CalendarDate, on: CalendarDate): number {
  let age = on.year - bornOn.year;
  if (on.month < bornOn.month || (on.month === bornOn.month && on.day < bornOn.day)) age -= 1;
  return age;
}

/** The allocation in force at an age. */
export function allocationAt(plan: Pick<NpsPlan, "choice" | "allocation">, age: number): ClassBps {
  if (plan.choice === "ACTIVE") return plan.allocation ?? { E: 0, C: 0, G: 10000, A: 0 };
  return glideAllocationAt(GLIDE_PATHS[plan.choice], age);
}

/** Tier I: 60th birthday. Tier II: owner's target date, else 60th birthday. */
export function npsHorizon(tier: NpsProjectionTier, bornOn: CalendarDate, targetDate: CalendarDate | null): CalendarDate {
  if (tier === "TIER_II" && targetDate) return targetDate;
  return bornOn.plusYears(60);
}

/** Low/expected/high return sets: each class −/+ SCENARIO_SPREAD_BPS, floor 0. */
export function scenarioReturns(expected: ClassBps): { low: ClassBps; expected: ClassBps; high: ClassBps } {
  const shift = (delta: number): ClassBps => ({
    E: Math.max(0, expected.E + delta),
    C: Math.max(0, expected.C + delta),
    G: Math.max(0, expected.G + delta),
    A: Math.max(0, expected.A + delta),
  });
  return { low: shift(-SCENARIO_SPREAD_BPS), expected, high: shift(SCENARIO_SPREAD_BPS) };
}

/* ═══ Exit rules ═══════════════════════════════════════════════════════ */

/**
 * Normal exit, Tier I only. VERIFIED 2026-12-22 against PFRDA press release "Key
 * amendments in PFRDA (Exits and Withdrawals under the NPS) Regulations, 2015"
 * (19 Dec 2025); the gazette text itself (a scan) was not read.
 *  Corpus ≤ ₹8 lakh → 100% lump sum (both subscriber types).
 *  ₹8–12 lakh → up to ₹6 lakh lump sum, rest annuity / SUR (both types).
 *  > ₹12 lakh → NON_GOVT up to 80% lump sum, ≥ 20% annuity; GOVT up to 60%, ≥ 40%.
 * Shown as the maximum lump sum; the alternative 80/20 (60/40) option is not modelled.
 */
export const NPS_EXIT_RULE_VERSION = "PFRDA exit amendment 2025 (press release 19 Dec 2025)";
export const NPS_EXIT_RULE_VERIFIED = true;
const LAKH = 100_000n * 100n; // paisa in ₹1 lakh

export interface ExitSplit {
  readonly lumpSum: Money;
  readonly annuity: Money;
  readonly rule: "FULL_LUMP_SUM" | "FIXED_6_LAKH" | "PERCENT_80_20" | "PERCENT_60_40";
  readonly ruleVersion: string;
  readonly verified: boolean;
}

export function npsExitSplit(corpus: Money, subscriber: NpsSubscriber): ExitSplit {
  const meta = { ruleVersion: NPS_EXIT_RULE_VERSION, verified: NPS_EXIT_RULE_VERIFIED };
  const c = corpus.currency;
  const m = corpus.minor < 0n ? 0n : corpus.minor;
  const split = (lump: bigint, rule: ExitSplit["rule"]): ExitSplit => ({ lumpSum: Money.fromMinor(lump, c), annuity: Money.fromMinor(m - lump, c), rule, ...meta });
  if (m <= 8n * LAKH) return split(m, "FULL_LUMP_SUM");
  if (m <= 12n * LAKH) return split(6n * LAKH, "FIXED_6_LAKH");
  if (subscriber === "GOVT") return split(halfUpDiv(m * 60n, 100n), "PERCENT_60_40");
  return split(halfUpDiv(m * 80n, 100n), "PERCENT_80_20");
}

/* ═══ Projection ═══════════════════════════════════════════════════════ */

const SCALE = 1_000_000_000n; // internal: 10⁻⁹ paisa
const BPS_SQ_PER_MONTH = 100_000_000n * 12n; // bps×bps for 100%, × 12 months

function halfUpDiv(n: bigint, d: bigint): bigint {
  return n >= 0n ? (n + d / 2n) / d : -((-n + d / 2n) / d);
}

export interface NpsYearPoint {
  readonly on: CalendarDate;
  readonly age: number;
  readonly value: Money;
}

export interface NpsScenario {
  readonly returns: ClassBps;
  readonly corpus: Money;
  readonly yearly: readonly NpsYearPoint[];
  /** Tier I only; null for Tier II (freely withdrawable). */
  readonly exit: ExitSplit | null;
}

export interface NpsProjectionInput {
  readonly tier: NpsProjectionTier;
  readonly currentValue: Money;
  /** Assumed monthly contribution; zero when there is no SIP. */
  readonly monthlySip: Money;
  readonly bornOn: CalendarDate | null;
  readonly asOf: CalendarDate;
  readonly plan: NpsPlan;
}

export type NpsProjection =
  | { readonly status: "needs-dob" }
  | { readonly status: "past-horizon"; readonly horizon: CalendarDate }
  | {
      readonly status: "ok";
      readonly kind: "ESTIMATE";
      readonly horizon: CalendarDate;
      readonly months: number;
      readonly scenarios: { readonly low: NpsScenario; readonly expected: NpsScenario; readonly high: NpsScenario };
      readonly glide: { readonly version: string; readonly verified: boolean } | null;
    };

function simulate(input: NpsProjectionInput, bornOn: CalendarDate, months: number, returns: ClassBps): NpsScenario {
  const currency = input.currentValue.currency;
  let balance = input.currentValue.minor * SCALE;
  const sip = input.monthlySip.minor * SCALE;
  const yearly: NpsYearPoint[] = [];
  for (let m = 1; m <= months; m++) {
    // Allocation in force during month m: age at the month's start.
    const alloc = allocationAt(input.plan, npsAgeOn(bornOn, input.asOf.plusMonths(m - 1)));
    const blended =
      BigInt(alloc.E) * BigInt(returns.E) + BigInt(alloc.C) * BigInt(returns.C) + BigInt(alloc.G) * BigInt(returns.G) + BigInt(alloc.A) * BigInt(returns.A);
    balance += (balance * blended) / BPS_SQ_PER_MONTH;
    balance += sip;
    if (m % 12 === 0 || m === months) {
      const on = input.asOf.plusMonths(m);
      yearly.push({ on, age: npsAgeOn(bornOn, on), value: Money.fromMinor(halfUpDiv(balance, SCALE), currency) });
    }
  }
  const corpus = months === 0 ? input.currentValue : yearly[yearly.length - 1].value;
  return { returns, corpus, yearly, exit: input.tier === "TIER_I" ? npsExitSplit(corpus, input.plan.subscriber) : null };
}

export function projectNps(input: NpsProjectionInput): NpsProjection {
  if (!input.bornOn) return { status: "needs-dob" };
  const horizon = npsHorizon(input.tier, input.bornOn, input.plan.targetDate);
  const months = input.asOf.monthsUntil(horizon);
  if (months <= 0) return { status: "past-horizon", horizon };
  const sets = scenarioReturns(input.plan.returns ?? DEFAULT_NPS_RETURNS_BPS);
  const bornOn = input.bornOn;
  const table = input.plan.choice === "ACTIVE" ? null : GLIDE_PATHS[input.plan.choice];
  return {
    status: "ok",
    kind: "ESTIMATE",
    horizon,
    months,
    scenarios: {
      low: simulate(input, bornOn, months, sets.low),
      expected: simulate(input, bornOn, months, sets.expected),
      high: simulate(input, bornOn, months, sets.high),
    },
    glide: table ? { version: table.version, verified: table.verified } : null,
  };
}

/** Display rounding (plan D2): nearest ₹1,000, half-up (away from zero). */
export function roundToNearestThousand(amount: Money): Money {
  const unit = 1000n * amount.currency.minorUnitsPerMajor;
  return Money.fromMinor(halfUpDiv(amount.minor, unit) * unit, amount.currency);
}

/** Monthly equivalent of a SIP amount at a frequency (bigint, half-up). */
export function monthlyEquivalent(amount: Money, frequency: "MONTHLY" | "QUARTERLY" | "HALF_YEARLY" | "YEARLY"): Money {
  const per = { MONTHLY: 1n, QUARTERLY: 3n, HALF_YEARLY: 6n, YEARLY: 12n }[frequency];
  return Money.fromMinor(halfUpDiv(amount.minor, per), amount.currency);
}

/* ═══ Storage codec (nps_allocation_json / nps_return_json) ═══════════ */

export function classBpsToJson(value: ClassBps | null): string | null {
  return value ? JSON.stringify({ E: value.E, C: value.C, G: value.G, A: value.A }) : null;
}

export function classBpsFromJson(json: string | null): ClassBps | null {
  if (!json) return null;
  try {
    const raw = JSON.parse(json) as Record<string, unknown>;
    const out = { E: raw.E, C: raw.C, G: raw.G, A: raw.A };
    return CLASSES.every((k) => isBps(out[k], 10000)) ? (out as ClassBps) : null;
  } catch {
    return null;
  }
}

/**
 * The yearly return assumed for an NPS account whose units are not recorded yet:
 * 9%, a balanced mix of the default class returns above (E 10%, C 8%, G 7.5%).
 * An ESTIMATE for display beside the account only — never a value, never in a total.
 */
export const NPS_ESTIMATE_RETURN_BPS = 900;

/**
 * What the money paid into NPS might be worth by `asOf` had it grown at
 * `returnBps` a year, compounded daily from each payment's date. Null when nothing
 * was paid in by then. Rows dated after `asOf` are ignored.
 */
export function estimatedNpsValue(
  payments: readonly { readonly on: CalendarDate; readonly amount: Money }[],
  asOf: CalendarDate,
  returnBps: number = NPS_ESTIMATE_RETURN_BPS,
): Money | null {
  const due = payments.filter((payment) => !payment.on.isAfter(asOf) && payment.amount.isPositive);
  if (due.length === 0) return null;
  const SCALE = 1_000_000_000n;
  let total = Money.zero(due[0].amount.currency);
  for (const payment of due) {
    const days = payment.on.daysUntil(asOf);
    const factor = Math.pow(1 + returnBps / 10_000, days / 365);
    total = total.plus(payment.amount.timesRatio(BigInt(Math.round(factor * Number(SCALE))), SCALE, "HALF_EVEN"));
  }
  return total;
}

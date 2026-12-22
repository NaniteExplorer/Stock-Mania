/**
 * Deposits and retirement products: FD, RD, PPF, EPF, NPS.
 *
 * **Nothing here stores a balance, and nothing accrues on a schedule.**
 * `valueOn(asOf)` computes the value from first principles every time — principal,
 * rate, compounding convention, elapsed periods. That replaces v1's nightly job
 * that mutated a stored balance, and the difference is not tidiness: a job that
 * failed on the 3rd left every deposit reporting a value no formula could
 * reproduce, and nothing detected it. The plan's done-when is that deleting the
 * accrual job changes no reported number; there is no job to delete.
 *
 * A note on the file: the target shape in `70-UPGRADE-PLAN.md` puts the whole
 * asset hierarchy in `domain/assets.ts`. Deposits and loans live in their own
 * files instead, because "one file per concept" is the rule and these are two
 * concepts with a great deal of arithmetic each — `assets.ts` would otherwise be
 * three thousand lines covering cash, credit, deposits, retirement and property.
 *
 * **Every calculation is exact integer arithmetic.** Compounding is the place a
 * float would be most tempting and most wrong: `(1 + r/4)^60` in floating point
 * drifts, and a maturity value that disagrees with the bank's certificate by ₹3 is
 * indistinguishable from one that disagrees by ₹3,000 in terms of trust. The
 * factor is computed as an exact bigint rational and applied through
 * `Money.timesRatio`, so the rounding happens once, at the end, where it is
 * visible.
 */

import { UserId } from "@/core/kernel";
import { Currency, Money, type RoundingMode } from "@/core/money";
import { Percentage, Quantity, Rate, UnitPrice } from "@/core/numeric";
import { CalendarDate, DateRange, FinancialYear } from "@/core/time";
import type { RateTimeline } from "@/domain/scheme-rate-history";
import { Count, Days, Ordinal, type Months } from "@/core/units";
import { Account, AccountId, AccountType } from "@/domain/accounts";
import type { BalanceSource } from "@/domain/assets";

/* ═══ Exact compounding ═══════════════════════════════════════════════ */

/** How often interest is added to the principal. */
export type CompoundingFrequency =
  | "DAILY"
  | "MONTHLY"
  | "QUARTERLY"
  | "HALF_YEARLY"
  | "ANNUALLY"
  | "AT_MATURITY";

export type InterestType = "SIMPLE" | "COMPOUND" | "FLAT" | "REDUCING_BALANCE";

/** Compounding periods per year. `AT_MATURITY` compounds once over the term. */
export function periodsPerYear(frequency: CompoundingFrequency): Count {
  return PERIODS_PER_YEAR[frequency];
}

const PERIODS_PER_YEAR: Readonly<Record<CompoundingFrequency, Count>> = Object.freeze({
  DAILY: Count(365),
  MONTHLY: Count(12),
  QUARTERLY: Count(4),
  HALF_YEARLY: Count(2),
  ANNUALLY: Count(1),
  AT_MATURITY: Count(1),
});

const RATE_DENOMINATOR = 10n ** 10n * 100n;

/**
 * The exact rational `(1 + r/m)^n`, as `{ numerator, denominator }`.
 *
 * The whole point of this function is that it never leaves the integers. `r/m` is
 * `scaled / (m × 1e10 × 100)`, so `1 + r/m` is `(m·D + scaled) / (m·D)` with
 * `D = 1e10 × 100`, and raising a rational to an integer power is raising each
 * side. The numbers get large — a 20-year monthly compounding is a 240th power, so
 * roughly 3,000 digits — which `bigint` handles exactly and a `number` does not
 * handle at all.
 */
export function compoundFactor(
  rate: Rate,
  frequency: CompoundingFrequency,
  periods: Count,
): { numerator: bigint; denominator: bigint } {
  if (!Number.isInteger(periods) || periods < 0) {
    throw new RangeError(`Compounding periods must be a non-negative whole number, got ${periods}.`);
  }
  const m = BigInt(periodsPerYear(frequency));
  const base = m * RATE_DENOMINATOR;
  const step = base + rate.scaled;
  return { numerator: step ** BigInt(periods), denominator: base ** BigInt(periods) };
}

/**
 * Simple interest over a number of days: `P × r × days / daysInYear`.
 *
 * Uses the rate's own day count, so an ACT/360 quote is not silently reported as
 * ACT/365F — the two differ by 1.4%, which is more than the spread between two
 * banks' FD rates.
 */
export function simpleInterest(
  principal: Money,
  rate: Rate,
  days: Days,
  mode: RoundingMode = "HALF_UP",
): Money {
  const factor = rate.accrualFactor(days);
  return principal.timesRatio(factor.numerator, factor.denominator, mode);
}

/* ═══ Schedules ═══════════════════════════════════════════════════════ */

/** One line of a deposit's growth: what it was worth, and what was added. */
export interface AccrualRow {
  readonly on: CalendarDate;
  /** Value at the start of the period. */
  readonly opening: Money;
  /** Money the holder put in during the period. */
  readonly contribution: Money;
  /** Interest credited at the end of the period. */
  readonly interest: Money;
  readonly closing: Money;
  /** What produced this row, so a figure on screen can be explained. */
  readonly note: string;
  /**
   * Phase 2 (deposit-wallet-sync.md): Kosh's own computed interest, set only when a
   * recorded actual figure (passbook / Wallet) replaced it in `interest`.
   */
  readonly estimatedInterest?: Money;
}

/** "2024-25 at 7.10% — passbook ₹X (estimate ₹Y, diff +₹Z)" for a replaced estimate. */
function actualInterestNote(base: string, actual: Money, estimate: Money): string {
  const diff = actual.minus(estimate);
  const sign = diff.isPositive ? "+" : diff.isNegative ? "−" : "";
  const magnitude = diff.isNegative ? diff.negated() : diff;
  return `${base} — passbook ₹${actual.toDecimalString()} (estimate ₹${estimate.toDecimalString()}, diff ${sign}₹${magnitude.toDecimalString()})`;
}

/**
 * "2024-25 at 7.10%" for a one-rate year; "2017-18 at 7.78% avg (7.90/7.80/7.60%)"
 * when its months used several (PPF quarters). Display only.
 */
function rateNote(label: string, months: readonly (Rate | undefined)[]): string {
  const rated = months.filter((rate): rate is Rate => rate !== undefined);
  if (rated.length === 0) return `${label} — no rate notified`;
  const distinct: Rate[] = [];
  for (const rate of rated) if (distinct.length === 0 || distinct[distinct.length - 1].scaled !== rate.scaled) distinct.push(rate);
  if (distinct.length === 1) return `${label} at ${distinct[0].percent.toFixed(2)}%`;
  const average = Rate.fromScaled(rated.reduce((sum, rate) => sum + rate.scaled, 0n) / BigInt(rated.length), distinct[0].dayCount);
  return `${label} at ${average.percent.toFixed(2)}% avg (${distinct.map((rate) => rate.percent.toFixed(2)).join("/")}%)`;
}

/** A deposit's whole life, period by period. */
export interface AccrualSchedule {
  readonly rows: readonly AccrualRow[];
  readonly totalContributed: Money;
  readonly totalInterest: Money;
  readonly maturityValue: Money;
}

function summarise(rows: readonly AccrualRow[], currency: Currency): AccrualSchedule {
  return {
    rows,
    totalContributed: Money.total(rows.map((row) => row.contribution), currency),
    totalInterest: Money.total(rows.map((row) => row.interest), currency),
    maturityValue: rows.length > 0 ? rows[rows.length - 1].closing : Money.zero(currency),
  };
}

/* ═══ DepositProduct ══════════════════════════════════════════════════ */

export type DepositKind =
  | "FIXED_DEPOSIT"
  | "RECURRING_DEPOSIT"
  | "PPF"
  | "EPF"
  | "NPS";

/**
 * Money placed with an institution that grows by a stated rule.
 *
 * The abstract class owns three things: the account it belongs to, the invariant
 * that a deposit is an asset, and the contract that a value is *computed*. Each
 * subclass supplies its own growth rule, and that rule is the only thing that
 * differs — which is why they are subclasses rather than a `kind` field read by an
 * `if` chain that every new product has to be added to.
 */
export abstract class DepositProduct {
  protected constructor(readonly account: Account) {
    if (account.type !== AccountType.ASSET) {
      throw new TypeError(
        `${account.displayName} is ${account.type.label.toLowerCase()}, not an asset — ` +
          `a deposit wraps an asset account.`,
      );
    }
  }

  abstract readonly kind: DepositKind;

  /** Whether the money can be taken out before maturity, and at what cost. */
  abstract readonly liquidity: "LOCKED" | "PENALTY_ON_EARLY_EXIT" | "PARTIAL_WITHDRAWAL" | "FREE";

  get id(): AccountId {
    return this.account.id;
  }

  get currency(): Currency {
    return this.account.currency;
  }

  get displayName(): string {
    return this.account.displayName;
  }

  /**
   * The deposit's value on a date, computed.
   *
   * `asOf` before the deposit started returns zero rather than throwing: a net
   * worth timeline runs over months in which the deposit did not exist, and
   * throwing would make the chart unrenderable rather than the number honest.
   */
  abstract valueOn(asOf: CalendarDate): Money;

  /** The whole life of the deposit, for the detail screen and for tests. */
  abstract schedule(): AccrualSchedule;

  /** Interest earned within a period — what a tax return needs. */
  interestWithin(range: DateRange): Money {
    return Money.total(
      this.schedule()
        .rows.filter((row) => range.contains(row.on))
        .map((row) => row.interest),
      this.currency,
    );
  }

  /**
   * Interest for a financial year, which is the unit Indian tax works in.
   *
   * Separate from {@link interestWithin} because the FY boundary is the one that
   * matters and constructing it by hand at each call site is how a March deposit
   * ends up in the wrong year.
   */
  interestInFinancialYear(year: FinancialYear): Money {
    return this.interestWithin(year.range);
  }

  toString(): string {
    return `${this.kind} ${this.account.code.toString()}`;
  }
}

/* ═══ Premature closure ═══════════════════════════════════════════════ */

export interface PrematureClosureOptions {
  /**
   * The bank's card rate for the tenure actually held, when the holder knows it.
   * Defaults to the contracted rate — an assumption the UI must label.
   */
  readonly heldPeriodRate?: Rate;
  /** Overrides the stored penalty (e.g. the bank waived or changed it). */
  readonly penalty?: Percentage;
}

export interface PrematureClosure {
  readonly asOf: CalendarDate;
  readonly effectiveRate: Rate;
  /** FD: the principal. RD: the instalments actually paid. */
  readonly principal: Money;
  /** Interest the held period would have earned at the contracted rate. */
  readonly contractedInterest: Money;
  /** Interest at the effective rate. */
  readonly interestEarned: Money;
  /** contractedInterest − interestEarned: the penalty, shown as reduced interest. */
  readonly penaltyImpact: Money;
  /** Payout FD only: interest already paid out before closure. */
  readonly alreadyPaidOut: Money;
  /** Payout FD only: paid-out interest above the recomputed amount, taken back from principal. */
  readonly clawback: Money;
  /** What the bank pays on closure. */
  readonly proceeds: Money;
}

/**
 * min(contracted, held-period card rate) − penalty, floored at zero.
 *
 * `Percentage` is scaled 1e6 and `Rate` 1e10, so the penalty is widened by 1e4
 * rather than converted through a decimal string — a 1% penalty must subtract
 * exactly 1.0000000000 from the rate, not 0.9999999999.
 */
export function effectiveClosureRate(contracted: Rate, heldPeriodRate?: Rate, penalty?: Percentage): Rate {
  const base = heldPeriodRate && heldPeriodRate.scaled < contracted.scaled ? heldPeriodRate.scaled : contracted.scaled;
  const reduced = base - (penalty ? BigInt(penalty.toScaledNumber()) * 10n ** 4n : 0n);
  return Rate.fromScaled(reduced > 0n ? reduced : 0n, contracted.dayCount);
}

/* ═══ FixedDeposit ════════════════════════════════════════════════════ */

export interface FixedDepositTerms {
  readonly principal: Money;
  readonly rate: Rate;
  readonly openedOn: CalendarDate;
  readonly maturesOn: CalendarDate;
  readonly interestType: Extract<InterestType, "SIMPLE" | "COMPOUND">;
  readonly compounding: CompoundingFrequency;
  /**
   * Whether interest is added to the deposit or paid out.
   *
   * A payout FD's value never grows: the interest leaves. Modelling it as growth
   * and then subtracting a withdrawal would count the same rupee twice, once as
   * value and once as income.
   */
  readonly payout: "CUMULATIVE" | "PERIODIC_PAYOUT";
  /** Penalty rate reduction on breaking early — typically 1% in India. */
  readonly prematureWithdrawalPenalty?: Percentage;
}

/**
 * A bank fixed deposit.
 *
 * Indian FDs compound **quarterly** by convention, which is why the frequency is
 * a required term rather than an assumption: the same 7.1% for five years pays
 * ₹1,41,478 compounded quarterly and ₹1,35,500 as simple interest on ₹1,00,000,
 * and a certificate quotes one of them.
 */
export class FixedDeposit extends DepositProduct {
  readonly kind = "FIXED_DEPOSIT" as const;
  readonly liquidity = "PENALTY_ON_EARLY_EXIT" as const;

  constructor(
    account: Account,
    readonly terms: FixedDepositTerms,
  ) {
    super(account);
    if (!terms.principal.isPositive) {
      throw new TypeError("A deposit needs a positive principal.");
    }
    if (!terms.maturesOn.isAfter(terms.openedOn)) {
      throw new TypeError(
        `A deposit must mature (${terms.maturesOn.toISO()}) after it opens (${terms.openedOn.toISO()}).`,
      );
    }
    if (terms.principal.currency.code !== account.currency.code) {
      throw new TypeError(
        `The principal is in ${terms.principal.currency.code} but the account is in ` +
          `${account.currency.code}.`,
      );
    }
  }

  /** Whole compounding periods elapsed between two dates. */
  private periodsBetween(from: CalendarDate, to: CalendarDate): number {
    const perYear = periodsPerYear(this.terms.compounding);
    if (this.terms.compounding === "DAILY") return Math.max(0, from.daysUntil(to));
    if (this.terms.compounding === "AT_MATURITY") {
      return to.isOnOrAfter(this.terms.maturesOn) ? 1 : 0;
    }
    const monthsPerPeriod = 12 / perYear;
    const months = (to.year - from.year) * 12 + (to.month - from.month) - (to.day < from.day ? 1 : 0);
    return Math.max(0, Math.floor(months / monthsPerPeriod));
  }

  override valueOn(asOf: CalendarDate): Money {
    if (asOf.isBefore(this.terms.openedOn)) return Money.zero(this.currency);
    const effective = CalendarDate.min(asOf, this.terms.maturesOn);

    if (this.terms.interestType === "SIMPLE") {
      const days = this.terms.openedOn.daysUntil(effective);
      const interest = simpleInterest(this.terms.principal, this.terms.rate, Days(days));
      return this.terms.payout === "PERIODIC_PAYOUT"
        ? this.terms.principal
        : this.terms.principal.plus(interest);
    }

    const periods = this.periodsBetween(this.terms.openedOn, effective);
    if (this.terms.payout === "PERIODIC_PAYOUT") return this.terms.principal;

    const factor = compoundFactor(this.terms.rate, this.terms.compounding, Count(periods));
    const compounded = this.terms.principal.timesRatio(factor.numerator, factor.denominator, "HALF_UP");

    /*
     * The stub period: banks pay simple interest on the days that do not complete
     * a compounding period. Ignoring it understates a deposit opened mid-quarter by
     * up to three months of interest — the most common way a computed maturity
     * value fails to match a certificate.
     */
    const wholePeriodsEnd = this.periodEnd(periods);
    const stubDays = Math.max(0, wholePeriodsEnd.daysUntil(effective));
    if (stubDays === 0) return compounded;
    return compounded.plus(simpleInterest(compounded, this.terms.rate, Days(stubDays)));
  }

  /** The date `periods` whole compounding periods after the deposit opened. */
  private periodEnd(periods: number): CalendarDate {
    if (this.terms.compounding === "DAILY") return this.terms.openedOn.plusDays(periods);
    if (this.terms.compounding === "AT_MATURITY") {
      return periods === 0 ? this.terms.openedOn : this.terms.maturesOn;
    }
    const monthsPerPeriod = 12 / periodsPerYear(this.terms.compounding);
    return this.terms.openedOn.plusMonths(periods * monthsPerPeriod);
  }

  /** The value at maturity — the figure a certificate prints. */
  maturityValue(): Money {
    return this.valueOn(this.terms.maturesOn);
  }

  /**
   * What breaking the deposit today pays.
   *
   * The penalty is a *rate reduction*, not a fee: Indian banks recompute the whole
   * period at the lower rate rather than deducting a charge, which produces a
   * different (smaller) number than subtracting a percentage of the interest.
   * Equivalent to `prematureClosure(asOf).proceeds` with the card rate for the
   * held period assumed equal to the contracted rate.
   */
  prematureWithdrawalValue(asOf: CalendarDate): Money {
    return this.prematureClosure(asOf).proceeds;
  }

  /**
   * The full premature-closure breakdown (slice 2).
   *
   * Effective rate = min(contracted, card rate for the period actually held) − penalty,
   * floored at zero. The card rate is rarely known to the app, so the caller may
   * supply it and it defaults to the contracted rate. Interest for the held period
   * uses the effective rate and the deposit's own compounding. For a payout FD the
   * interest already paid out at the contracted rate is compared with the
   * recomputed amount; any excess is clawed back from the principal.
   */
  prematureClosure(asOf: CalendarDate, options: PrematureClosureOptions = {}): PrematureClosure {
    if (asOf.isBefore(this.terms.openedOn)) {
      throw new RangeError(`${this.displayName} was not open on ${asOf.toISO()}.`);
    }
    const atOrAfterMaturity = asOf.isOnOrAfter(this.terms.maturesOn);
    const penalty = atOrAfterMaturity
      ? undefined
      : options.penalty ?? this.terms.prematureWithdrawalPenalty;
    const effective = atOrAfterMaturity
      ? this.terms.rate
      : effectiveClosureRate(this.terms.rate, options.heldPeriodRate, penalty);
    const principal = this.terms.principal;
    const contracted = this.interestFor(this.terms.rate, asOf);
    const earned = this.interestFor(effective, asOf);
    const alreadyPaidOut =
      this.terms.payout === "PERIODIC_PAYOUT" ? this.paidOutBy(asOf) : Money.zero(this.currency);
    const net = earned.minus(alreadyPaidOut);
    const clawback = net.isNegative ? net.negated() : Money.zero(this.currency);
    return {
      asOf,
      effectiveRate: effective,
      principal,
      contractedInterest: contracted,
      interestEarned: earned,
      penaltyImpact: contracted.minus(earned),
      alreadyPaidOut,
      clawback,
      proceeds: principal.plus(net),
    };
  }

  /** Total interest for the held period at `rate`, payout or not. */
  private interestFor(rate: Rate, asOf: CalendarDate): Money {
    if (this.terms.payout === "CUMULATIVE") {
      return new FixedDeposit(this.account, { ...this.terms, rate }).valueOn(asOf).minus(this.terms.principal);
    }
    const end = CalendarDate.min(asOf, this.terms.maturesOn);
    if (this.terms.interestType === "SIMPLE") {
      return simpleInterest(this.terms.principal, rate, Days(this.terms.openedOn.daysUntil(end)));
    }
    const periods = this.periodsBetween(this.terms.openedOn, end);
    const perPeriod = FixedDeposit.onePeriod(this.terms.principal, rate, this.terms.compounding);
    const stubDays = Math.max(0, this.periodEnd(periods).daysUntil(end));
    return perPeriod.times(periods).plus(simpleInterest(this.terms.principal, rate, Days(stubDays)));
  }

  /** Interest a payout FD has already paid out by `asOf`: whole periods at the contracted rate. */
  private paidOutBy(asOf: CalendarDate): Money {
    const end = CalendarDate.min(asOf, this.terms.maturesOn);
    if (this.terms.interestType === "SIMPLE") {
      const periods = this.periodsBetween(this.terms.openedOn, end);
      if (periods === 0) return Money.zero(this.currency);
      return simpleInterest(this.terms.principal, this.terms.rate, Days(this.terms.openedOn.daysUntil(this.periodEnd(periods))));
    }
    return this.periodicPayout().times(this.periodsBetween(this.terms.openedOn, end));
  }

  private static onePeriod(principal: Money, rate: Rate, compounding: CompoundingFrequency): Money {
    const factor = compoundFactor(rate, compounding, Count(1));
    return principal.timesRatio(factor.numerator, factor.denominator, "HALF_UP").minus(principal);
  }

  override schedule(): AccrualSchedule {
    const rows: AccrualRow[] = [];
    const perYear = periodsPerYear(this.terms.compounding);
    const totalPeriods = this.periodsBetween(this.terms.openedOn, this.terms.maturesOn);

    let opening = this.terms.principal;
    for (let period = 1; period <= Math.max(1, totalPeriods); period += 1) {
      const on = this.periodEnd(period);
      const value = this.valueOn(on);
      const interest = value.minus(opening);
      rows.push({
        on,
        opening,
        contribution: period === 1 ? this.terms.principal : Money.zero(this.currency),
        interest: this.terms.payout === "PERIODIC_PAYOUT" ? this.periodicPayout() : interest,
        closing: this.terms.payout === "PERIODIC_PAYOUT" ? this.terms.principal : value,
        note:
          this.terms.interestType === "SIMPLE"
            ? "Simple interest"
            : `Compounded ${this.terms.compounding.toLowerCase().replace("_", " ")} (${perYear}×/yr)`,
      });
      if (this.terms.payout === "CUMULATIVE") opening = value;
    }

    // The maturity row, when the term does not divide evenly into periods.
    const last = rows[rows.length - 1];
    if (last && last.on.isBefore(this.terms.maturesOn)) {
      const value = this.valueOn(this.terms.maturesOn);
      rows.push({
        on: this.terms.maturesOn,
        opening: last.closing,
        contribution: Money.zero(this.currency),
        interest: value.minus(last.closing),
        closing: value,
        note: "Maturity — simple interest on the part period",
      });
    }

    return summarise(rows, this.currency);
  }

  private periodicPayout(): Money {
    const factor = compoundFactor(this.terms.rate, this.terms.compounding, Count(1));
    return this.terms.principal
      .timesRatio(factor.numerator, factor.denominator, "HALF_UP")
      .minus(this.terms.principal);
  }
}

/* ═══ RecurringDeposit ════════════════════════════════════════════════ */

export interface RecurringDepositTerms {
  readonly instalment: Money;
  readonly rate: Rate;
  readonly openedOn: CalendarDate;
  /** Number of monthly instalments. */
  readonly months: Months;
  /** Indian RDs compound quarterly on each instalment. */
  readonly compounding: CompoundingFrequency;
  /**
   * Instalments the holder missed, by 1-based number.
   *
   * Modelled explicitly because a missed instalment is not just less money in: the
   * bank charges a penalty and the instalment earns nothing, so a schedule that
   * quietly assumed every instalment arrived would overstate the maturity value.
   */
  readonly missedInstalments?: readonly Ordinal[];
  /**
   * Instalments recorded as paid, by 1-based number (slice 2b, 2026-12-21).
   *
   * When present, ONLY these instalments count as money in: an instalment that is
   * due but unrecorded is overdue, earns nothing and adds nothing to value,
   * deposited, maturity or closure figures. The repository always supplies it for
   * a stored RD. Absent means a hypothetical RD (the entry preview), whose
   * schedule assumes every non-missed instalment arrives.
   */
  readonly paidInstalments?: readonly Ordinal[];
  /** Actual dates of recorded payments, absent only for hypothetical projections. */
  readonly paidInstalmentDates?: readonly { readonly instalmentNo: Ordinal; readonly paidOn: CalendarDate }[];
  /**
   * Auto-debit (0039): every due instalment is taken by the bank, so the loader
   * leaves `paidInstalments` unset and only missed marks are excluded. Absent = true.
   */
  readonly autoDebit?: boolean;
  /** Penalty per missed instalment — commonly ₹1–₹2 per ₹100 per month. */
  readonly missedInstalmentPenalty?: Money;
  /** Rate reduction on closing early — same convention as an FD (assumption: most banks use 1%). */
  readonly prematureWithdrawalPenalty?: Percentage;
}

/**
 * A recurring deposit.
 *
 * Each instalment compounds for its own remaining term, which is why the maturity
 * value is a sum over instalments rather than a single formula: instalment 1
 * compounds for the whole term and instalment 60 for none, and the "average
 * balance" shortcut that looks equivalent is not.
 */
export class RecurringDeposit extends DepositProduct {
  readonly kind = "RECURRING_DEPOSIT" as const;
  readonly liquidity = "PENALTY_ON_EARLY_EXIT" as const;

  constructor(
    account: Account,
    readonly terms: RecurringDepositTerms,
  ) {
    super(account);
    if (!terms.instalment.isPositive) throw new TypeError("An RD needs a positive instalment.");
    if (!Number.isInteger(terms.months) || terms.months < 1) {
      throw new RangeError(`An RD runs for a whole number of months, got ${terms.months}.`);
    }
  }

  get maturesOn(): CalendarDate {
    return this.terms.openedOn.plusMonths(this.terms.months);
  }

  private missed(instalment: number): boolean {
    return (this.terms.missedInstalments ?? []).includes(Ordinal(instalment));
  }

  /** Whether instalment `n` counts as money in (see `paidInstalments`). */
  private counted(instalment: number): boolean {
    if (this.missed(instalment)) return false;
    const paid = this.terms.paidInstalments;
    return paid === undefined || paid.includes(Ordinal(instalment));
  }

  private paymentDate(n: number): CalendarDate {
    return this.terms.paidInstalmentDates?.find((payment) => payment.instalmentNo === n)?.paidOn ?? this.instalmentDate(n);
  }

  /** Contractual due date; actual recorded dates may differ. */
  private instalmentDate(n: number): CalendarDate {
    return this.terms.openedOn.plusMonths(n - 1);
  }

  override valueOn(asOf: CalendarDate): Money {
    if (asOf.isBefore(this.terms.openedOn)) return Money.zero(this.currency);
    const effective = CalendarDate.min(asOf, this.maturesOn);

    let total = Money.zero(this.currency);
    for (let n = 1; n <= this.terms.months; n += 1) {
      const paidOn = this.paymentDate(n);
      if (paidOn.isAfter(asOf)) continue;
      if (!this.counted(n)) continue;

      // Whole compounding periods this instalment has completed.
      const perYear = periodsPerYear(this.terms.compounding);
      const monthsPerPeriod = 12 / perYear;
      const monthsHeld =
        (effective.year - paidOn.year) * 12 + (effective.month - paidOn.month) -
        (effective.day < paidOn.day ? 1 : 0);
      const periods = Math.max(0, Math.floor(monthsHeld / monthsPerPeriod));

      const factor = compoundFactor(this.terms.rate, this.terms.compounding, Count(periods));
      let value = this.terms.instalment.timesRatio(factor.numerator, factor.denominator, "HALF_UP");

      // Simple interest on the months that do not complete a period, as banks pay.
      const stubDays = Math.max(0, paidOn.plusMonths(periods * monthsPerPeriod).daysUntil(effective));
      if (stubDays > 0) {
        value = value.plus(simpleInterest(value, this.terms.rate, Days(Math.max(0, stubDays))));
      }
      total = total.plus(value);
    }

    const penalty = this.terms.missedInstalmentPenalty;
    if (penalty && this.terms.missedInstalments) {
      const charged = this.terms.missedInstalments.filter((n) =>
        this.instalmentDate(n).isOnOrBefore(effective),
      ).length;
      total = total.minus(penalty.times(charged));
    }

    return total;
  }

  maturityValue(): Money {
    return this.valueOn(this.maturesOn);
  }

  /** The date instalment `n` (1-based) falls due. */
  instalmentDueOn(n: number): CalendarDate {
    return this.instalmentDate(n);
  }

  /** Instalment numbers due on or before `asOf`. */
  instalmentsDueBy(asOf: CalendarDate): number[] {
    const due: number[] = [];
    for (let n = 1; n <= this.terms.months; n += 1) {
      if (this.instalmentDate(n).isAfter(asOf)) break;
      due.push(n);
    }
    return due;
  }

  /** What has gone in by `asOf`: due instalments that count (recorded paid, not missed). */
  depositedBy(asOf: CalendarDate): Money {
    let paid = 0;
    for (let n = 1; n <= this.terms.months; n += 1) {
      if (this.counted(n) && this.paymentDate(n).isOnOrBefore(asOf)) paid += 1;
    }
    return this.terms.instalment.times(paid);
  }

  /**
   * Closing an RD early: the instalments actually paid, valued at
   * min(contracted, held-period card rate) − penalty. Missed-instalment penalties
   * still apply. Bank-specific rules (e.g. no interest under 3 months at some
   * banks) are not modelled — see the plan's assumptions.
   */
  prematureClosure(asOf: CalendarDate, options: PrematureClosureOptions = {}): PrematureClosure {
    if (asOf.isBefore(this.terms.openedOn)) {
      throw new RangeError(`${this.displayName} was not open on ${asOf.toISO()}.`);
    }
    const atOrAfterMaturity = asOf.isOnOrAfter(this.maturesOn);
    const penalty = atOrAfterMaturity
      ? undefined
      : options.penalty ?? this.terms.prematureWithdrawalPenalty;
    const effective = atOrAfterMaturity
      ? this.terms.rate
      : effectiveClosureRate(this.terms.rate, options.heldPeriodRate, penalty);
    const deposited = this.depositedBy(asOf);
    const contractedValue = this.valueOn(asOf);
    const effectiveValue = new RecurringDeposit(this.account, { ...this.terms, rate: effective }).valueOn(asOf);
    const zero = Money.zero(this.currency);
    return {
      asOf,
      effectiveRate: effective,
      principal: deposited,
      contractedInterest: contractedValue.minus(deposited),
      interestEarned: effectiveValue.minus(deposited),
      penaltyImpact: contractedValue.minus(effectiveValue),
      alreadyPaidOut: zero,
      clawback: zero,
      proceeds: effectiveValue,
    };
  }

  override schedule(): AccrualSchedule {
    const rows: AccrualRow[] = [];
    let previous = Money.zero(this.currency);

    for (let n = 1; n <= this.terms.months; n += 1) {
      const on = this.instalmentDate(n).plusMonths(1);
      const value = this.valueOn(on);
      const contribution = this.counted(n) ? this.terms.instalment : Money.zero(this.currency);
      rows.push({
        on,
        opening: previous,
        contribution,
        interest: value.minus(previous).minus(contribution),
        closing: value,
        note: this.missed(n) ? `Instalment ${n} missed` : this.counted(n) ? `Instalment ${n}` : `Instalment ${n} not recorded`,
      });
      previous = value;
    }

    return summarise(rows, this.currency);
  }
}

/* ═══ PublicProvidentFund ═════════════════════════════════════════════ */

export interface PpfTerms {
  readonly openedOn: CalendarDate;
  /** Contributions, by financial-year label (`"2026-27"`). */
  readonly contributions: readonly { readonly financialYear: string; readonly amount: Money }[];
  /**
   * FY rate overrides (this account's own, else the owner's shared), applied to all
   * twelve months of the year. Phase 2 step 2: official rates live in `officialRates`.
   */
  readonly ratesByFinancialYear: ReadonlyMap<string, Rate>;
  /**
   * Phase 2 step 2: the official dated series (quarterly). Each month accrues at
   * its own rate. Precedence per month: FY override > this > `rate`.
   */
  readonly officialRates?: RateTimeline;
  /**
   * 2026-12-22: the account's own rate, entered like an RD's (owner request). Used
   * for every month with no FY override and no official rate.
   */
  readonly rate?: Rate;
  /** Extensions taken after the initial 15 years, in 5-year blocks. */
  readonly extensionBlocks?: Count;
  /**
   * Slice 3: dated deposits (scheme_contributions). They count toward their FY's
   * ₹1.5L ceiling together with any FY lump in `contributions`.
   */
  readonly dated?: readonly { readonly on: CalendarDate; readonly amount: Money }[];
  /** Slice 3: balances carried in from before tracking. Not a contribution: no ceiling applies. */
  readonly openingBalances?: readonly { readonly on: CalendarDate; readonly amount: Money }[];
  /**
   * Phase 2: actual interest credited per FY (passbook / Wallet). Replaces the
   * computed interest of that FY; later years compound from the actual closing.
   */
  readonly actualInterestByFinancialYear?: ReadonlyMap<string, Money>;
}

/** The statutory ceiling on a year's PPF contribution. */
export const PPF_ANNUAL_LIMIT = Money.fromRupees("150000");
/** The statutory minimum, below which the account is treated as discontinued. */
export const PPF_ANNUAL_MINIMUM = Money.fromRupees("500");
const PPF_INITIAL_YEARS = 15;
const PPF_EXTENSION_YEARS = 5;
/** Premature closure: five complete FYs after the opening FY, at 1% less interest. */
const PPF_PREMATURE_YEARS = 5;
const PPF_PREMATURE_PENALTY = "1";

/**
 * A Public Provident Fund account.
 *
 * Three statutory facts are enforced rather than documented: the ₹1.5 lakh annual
 * ceiling, the 15-year lock, and extension only in whole 5-year blocks. They are
 * enforced because breaching them is not a rounding difference — a contribution
 * above the ceiling earns no interest at all and is returned, so a projection that
 * accepted ₹2 lakh would overstate the balance for fifteen years.
 *
 * Interest is worked out monthly on the lowest balance between the 5th and the
 * month end and credited annually at FY end (slice 3: the official rule, see
 * {@link PublicProvidentFund.schedule}).
 */
export class PublicProvidentFund extends DepositProduct {
  readonly kind = "PPF" as const;
  readonly liquidity = "LOCKED" as const;

  constructor(
    account: Account,
    readonly terms: PpfTerms,
  ) {
    super(account);
    for (const contribution of this.yearContributions()) {
      if (contribution.amount.isGreaterThan(PPF_ANNUAL_LIMIT)) {
        throw new TypeError(
          `A PPF contribution of ${contribution.amount.toString()} in ${contribution.financialYear} ` +
            `exceeds the ${PPF_ANNUAL_LIMIT.toString()} statutory limit — the excess earns no ` +
            `interest and is returned, so it must not be modelled as invested.`,
        );
      }
    }
    if (terms.extensionBlocks !== undefined && !Number.isInteger(terms.extensionBlocks)) {
      throw new TypeError("PPF extends in whole five-year blocks.");
    }
  }

  /**
   * A FY's rate for display: its override, else the official rate in force on
   * 1 April, else the account rate. The maths uses {@link monthRate} per month;
   * {@link ratesIn} lists a year with several rates.
   */
  rateFor(financialYear: string): Rate | undefined {
    return this.monthRate(FinancialYear.parse(financialYear).start);
  }

  /** The rate a month accrues at (by its 1st): FY override > official timeline > account rate. */
  monthRate(monthStart: CalendarDate): Rate | undefined {
    return (
      this.terms.ratesByFinancialYear.get(FinancialYear.containing(monthStart).label) ??
      this.terms.officialRates?.rateOn(monthStart) ??
      this.terms.rate
    );
  }

  /** The twelve month rates of a FY, April first. */
  ratesIn(financialYear: string): readonly (Rate | undefined)[] {
    const year = FinancialYear.parse(financialYear);
    return Array.from({ length: 12 }, (_, offset) => this.monthRate(year.start.plusMonths(offset)));
  }

  /** When the account matures, including any extension blocks taken. */
  get maturesOn(): CalendarDate {
    const base = FinancialYear.containing(this.terms.openedOn).end.plusYears(PPF_INITIAL_YEARS);
    return base.plusYears((this.terms.extensionBlocks ?? 0) * PPF_EXTENSION_YEARS);
  }

  /** Whether money can be taken out at all on a date. */
  canWithdrawOn(asOf: CalendarDate): boolean {
    return asOf.isOnOrAfter(this.maturesOn);
  }

  /**
   * Whether a year's contribution keeps the account active.
   *
   * A year below the ₹500 minimum makes the account "discontinued": it stops
   * earning until a penalty is paid. Reporting that as a normal year would show a
   * balance the passbook does not.
   */
  yearsBelowMinimum(): readonly string[] {
    return this.yearContributions()
      .filter((contribution) => contribution.amount.isLessThan(PPF_ANNUAL_MINIMUM))
      .map((contribution) => contribution.financialYear);
  }

  /** FY totals: the FY lumps plus the dated deposits in each FY (opening balances excluded). */
  yearContributions(): readonly { financialYear: string; amount: Money }[] {
    const byYear = new Map<string, Money>();
    for (const lump of this.terms.contributions) {
      byYear.set(lump.financialYear, (byYear.get(lump.financialYear) ?? Money.zero(this.currency)).plus(lump.amount));
    }
    for (const deposit of this.terms.dated ?? []) {
      const label = FinancialYear.containing(deposit.on).label;
      byYear.set(label, (byYear.get(label) ?? Money.zero(this.currency)).plus(deposit.amount));
    }
    return [...byYear.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([financialYear, amount]) => ({ financialYear, amount }));
  }

  /**
   * Every amount paid in, dated. An FY lump with no date is treated as paid on
   * 1 April of its year — on or before the 5th, so it earns all twelve months,
   * which is what the pre-slice-3 model assumed.
   */
  private deposits(): { on: CalendarDate; amount: Money }[] {
    return [
      ...this.terms.contributions.map((lump) => ({ on: FinancialYear.parse(lump.financialYear).start, amount: lump.amount })),
      ...(this.terms.dated ?? []),
      ...(this.terms.openingBalances ?? []),
    ].sort((a, b) => a.on.compareTo(b.on));
  }

  /**
   * The official monthly rule (owner decision, slice 3): interest for a month is
   * on the **lowest balance between the close of the 5th and the month end**, and
   * the year's interest is credited at FY end. Deposits only ever raise the
   * balance, so the lowest balance is the balance at the close of the 5th: a
   * deposit on or before the 5th earns that month, one on the 6th does not.
   *
   * One rounding per year: interest = Σ(monthly lowest balance) × rate ÷ 12.
   */
  override schedule(): AccrualSchedule {
    const rows: AccrualRow[] = [];
    const deposits = this.deposits();
    let year = FinancialYear.containing(this.terms.openedOn);
    const earliest = deposits[0]?.on;
    if (earliest && earliest.isBefore(year.start)) year = FinancialYear.containing(earliest);
    let balance = Money.zero(this.currency);
    const end = this.maturesOn;

    while (year.end.isOnOrBefore(end)) {
      const opening = balance;
      const month = this.accrueMonths(year, opening, deposits, 12);
      const contribution = month.contribution;
      const estimate = this.monthlyInterest(month.weighted);
      const actual = this.terms.actualInterestByFinancialYear?.get(year.label);
      const interest = actual ?? estimate;
      const base = rateNote(year.label, this.ratesIn(year.label));

      balance = month.balance.plus(interest);
      rows.push({
        on: year.end,
        opening,
        contribution,
        interest,
        closing: balance,
        note: actual ? actualInterestNote(base, actual, estimate) : base,
        ...(actual ? { estimatedInterest: estimate } : {}),
      });
      year = year.next();
    }

    return summarise(rows, this.currency);
  }

  /** Σ(lowest × rate_scaled) in minor units → interest, one rounding: ÷ (RATE_DENOMINATOR × 12). */
  private monthlyInterest(weighted: bigint): Money {
    return Money.fromMinor(1n, this.currency).timesRatio(weighted, RATE_DENOMINATOR * 12n, "HALF_UP");
  }

  /**
   * Walks the first `months` months of a FY: money paid in, Σ(monthly lowest
   * balance), and Σ(monthly lowest balance in minor × that month's rate_scaled) —
   * unrounded, so a year with one rate gives exactly lowestSum × rate.
   */
  private accrueMonths(
    year: FinancialYear,
    opening: Money,
    deposits: readonly { on: CalendarDate; amount: Money }[],
    months: number,
  ): { balance: Money; contribution: Money; lowestSum: Money; weighted: bigint } {
    let balance = opening;
    let contribution = Money.zero(this.currency);
    let lowestSum = Money.zero(this.currency);
    let weighted = 0n;
    for (let offset = 0; offset < months; offset += 1) {
      const monthStart = year.start.plusMonths(offset);
      const fifth = CalendarDate.of(monthStart.year, monthStart.month, 5);
      const monthEnd = monthStart.endOfMonth();
      let byFifth = Money.zero(this.currency);
      let after = Money.zero(this.currency);
      for (const deposit of deposits) {
        if (deposit.on.isBefore(monthStart) || deposit.on.isAfter(monthEnd)) continue;
        if (deposit.on.isOnOrBefore(fifth)) byFifth = byFifth.plus(deposit.amount);
        else after = after.plus(deposit.amount);
      }
      balance = balance.plus(byFifth);
      lowestSum = lowestSum.plus(balance);
      weighted += balance.minor * (this.monthRate(monthStart)?.scaled ?? 0n);
      balance = balance.plus(after);
      contribution = contribution.plus(byFifth).plus(after);
    }
    return { balance, contribution, lowestSum, weighted };
  }

  /**
   * Interest earned in the running FY but not yet credited (credit happens at FY
   * end): the monthly rule over the months that have fully ended by `asOf`. A
   * month still in progress earns nothing yet — its lowest balance is not known.
   * Zero past maturity, with no rate notified, or before the account starts.
   *
   * 2026-12-22: added so PPF shows accrued interest like an RD/FD does between
   * credits; crediting itself is unchanged (still at FY end, see schedule()).
   */
  accruedInRunningYear(asOf: CalendarDate, options: { daily?: boolean } = {}): Money {
    const zero = Money.zero(this.currency);
    const year = FinancialYear.containing(asOf);
    if (year.end.isAfter(this.maturesOn)) return zero;
    if (this.ratesIn(year.label).every((rate) => rate === undefined)) return zero;
    const months = (() => {
      let n = 0;
      while (n < 12 && year.start.plusMonths(n).endOfMonth().isOnOrBefore(asOf)) n += 1;
      return n;
    })();
    // 12: FY end — the schedule row already credits it.
    if (months === 12) return zero;
    const rows = this.schedule().rows;
    const previous = rows.filter((row) => row.on.isBefore(year.start));
    const opening = previous.length === 0 ? zero : previous[previous.length - 1].closing;
    const deposits = this.deposits();
    const endedMonths = this.accrueMonths(year, opening, deposits, months);
    const ended = endedMonths.lowestSum;
    const full = this.monthlyInterest(endedMonths.weighted);
    // Daily estimate for the running month (2026-12-22, owner request: like RD).
    // Deposits only raise the balance, so once the 5th has closed the month's
    // lowest balance is fixed; its interest is spread evenly over the month's days.
    // A deposit after the 5th is not in it — it earns nothing this month.
    // Deliberate step: days 1–5 add nothing (the lowest balance is not yet fixed),
    // so on the 6th the first six days' share lands at once. Never a drop.
    // On a month end that month is already counted in full above.
    if (options.daily === false || asOf.day <= 5 || asOf.equals(asOf.endOfMonth())) return full;
    const monthLowest = this.accrueMonths(year, opening, deposits, months + 1).lowestSum.minus(ended);
    const runningRate = this.monthRate(year.start.plusMonths(months));
    if (!runningRate) return full;
    const daysInMonth = BigInt(asOf.endOfMonth().day);
    const running = monthLowest.timesRatio(runningRate.scaled * BigInt(asOf.day), RATE_DENOMINATOR * 12n * daysInMonth, "HALF_UP");
    return full.plus(running);
  }

  /**
   * The last FY-end closing on or before `asOf`, plus money paid in since then,
   * plus interest earned in the running FY but not yet credited.
   */
  override valueOn(asOf: CalendarDate): Money {
    const rows = this.schedule().rows.filter((row) => row.on.isOnOrBefore(asOf));
    const last = rows.length === 0 ? null : rows[rows.length - 1];
    const since = this.deposits()
      .filter((deposit) => deposit.on.isOnOrBefore(asOf) && (!last || deposit.on.isAfter(last.on)))
      .reduce((sum, deposit) => sum.plus(deposit.amount), Money.zero(this.currency));
    return (last ? last.closing : Money.zero(this.currency)).plus(since).plus(this.accruedInRunningYear(asOf));
  }

  /** Money actually paid in (contributions, FY lumps, opening balances) on or before `asOf`. */
  paidInBy(asOf: CalendarDate): Money {
    return this.deposits()
      .filter((deposit) => deposit.on.isOnOrBefore(asOf))
      .reduce((sum, deposit) => sum.plus(deposit.amount), Money.zero(this.currency));
  }

  /**
   * First day premature closure is allowed: after five complete financial years
   * from the end of the FY the account was opened in (PPF Scheme 2019, para 12).
   * Allowed reasons (illness, higher education, residency change) are the
   * holder's to attest; the app does not ask for proof.
   */
  get earliestClosureOn(): CalendarDate {
    return FinancialYear.containing(this.terms.openedOn).end.plusYears(PPF_PREMATURE_YEARS).plusDays(1);
  }

  /**
   * What premature closure pays (PPF Scheme 2019, para 12): interest for every
   * year since opening at 1% below the rate that applied, up to the end of the
   * month before closure — no daily estimate for the running month.
   */
  prematureClosure(closedOn: CalendarDate): { proceeds: Money; normalValue: Money; penaltyImpact: Money; paidIn: Money } {
    const cut = (rate: Rate) => {
      const lowered = rate.minus(Rate.annual(PPF_PREMATURE_PENALTY, rate.dayCount));
      return lowered.isNegative ? Rate.annual("0", rate.dayCount) : lowered;
    };
    const penalised = new PublicProvidentFund(this.account, {
      ...this.terms,
      ratesByFinancialYear: new Map([...this.terms.ratesByFinancialYear].map(([fy, rate]) => [fy, cut(rate)])),
      officialRates: this.terms.officialRates?.map(cut),
      rate: this.terms.rate ? cut(this.terms.rate) : undefined,
    });
    const proceeds = penalised.closingValueOn(closedOn);
    const normalValue = this.closingValueOn(closedOn);
    return { proceeds, normalValue, penaltyImpact: normalValue.minus(proceeds), paidIn: this.paidInBy(closedOn) };
  }

  /** Value with ended months only (what a closure pays before any penalty). */
  private closingValueOn(asOf: CalendarDate): Money {
    const rows = this.schedule().rows.filter((row) => row.on.isOnOrBefore(asOf));
    const last = rows.length === 0 ? null : rows[rows.length - 1];
    const since = this.deposits()
      .filter((deposit) => deposit.on.isOnOrBefore(asOf) && (!last || deposit.on.isAfter(last.on)))
      .reduce((sum, deposit) => sum.plus(deposit.amount), Money.zero(this.currency));
    return (last ? last.closing : Money.zero(this.currency)).plus(since).plus(this.accruedInRunningYear(asOf, { daily: false }));
  }

  /**
   * PPF is EEE — exempt on contribution, on accrual and on withdrawal.
   *
   * Stated as a method rather than a comment because the tax engine asks, and the
   * answer being wrong for one product is a wrong tax return rather than a wrong
   * label.
   */
  taxTreatment(): { contribution: "EXEMPT"; accrual: "EXEMPT"; withdrawal: "EXEMPT" } {
    return { contribution: "EXEMPT", accrual: "EXEMPT", withdrawal: "EXEMPT" };
  }
}

/* ═══ EmployeeProvidentFund ═══════════════════════════════════════════ */

export interface EpfContribution {
  readonly financialYear: string;
  readonly employee: Money;
  readonly employer: Money;
  /** Voluntary Provident Fund — the employee's own top-up, taxed like the rest. */
  readonly voluntary: Money;
}

export interface EpfTerms {
  readonly openedOn: CalendarDate;
  readonly contributions: readonly EpfContribution[];
  /** FY rate overrides (account own, else shared); all twelve months of the year. */
  readonly ratesByFinancialYear: ReadonlyMap<string, Rate>;
  /**
   * Phase 2 step 2: the official dated series (EPF: from 1 April per FY; the
   * running undeclared year carries the last rate). Precedence per month:
   * FY override > this.
   */
  readonly officialRates?: RateTimeline;
  /**
   * The threshold above which interest on employee contributions is taxable —
   * ₹2.5 lakh a year (₹5 lakh where the employer does not contribute), from
   * FY2021-22.
   */
  readonly taxableContributionThreshold?: Money;
  /** Slice 3: balance carried in from before tracking, added at the start of its FY (employee bucket). */
  readonly openingBalances?: readonly { readonly on: CalendarDate; readonly amount: Money }[];
  /**
   * Phase 2: actual interest credited per FY (passbook / Wallet). Replaces the
   * computed interest of that FY, shared across the three buckets in proportion
   * to the computed split (all to employee when nothing was computed).
   */
  readonly actualInterestByFinancialYear?: ReadonlyMap<string, Money>;
}

export interface EpfBalances {
  readonly employee: Money;
  readonly employer: Money;
  readonly voluntary: Money;
  readonly total: Money;
}

/**
 * An EPF account, with its three sub-balances tracked separately.
 *
 * Separately because they behave differently and the difference is money: the
 * employer's share has its own withdrawal rules, and interest on employee plus
 * voluntary contributions above ₹2.5 lakh a year is **taxable** while the rest is
 * not. One combined balance cannot answer the taxable-interest question at all,
 * which is the plan's done-when.
 */
export class EmployeeProvidentFund extends DepositProduct {
  readonly kind = "EPF" as const;
  readonly liquidity = "LOCKED" as const;

  constructor(
    account: Account,
    readonly terms: EpfTerms,
  ) {
    super(account);
  }

  /** The three balances as of a date, each grown at its own year's rate. */
  balancesOn(asOf: CalendarDate): EpfBalances {
    const zero = Money.zero(this.currency);
    let employee = zero;
    let employer = zero;
    let voluntary = zero;

    for (const row of this.yearRows()) {
      if (row.year.start.isAfter(asOf)) break;
      // Balance carried in from before tracking counts from its own date (it sits in
      // the employee bucket; yearRows grows it but never lists it as a contribution).
      employee = employee.plus((this.terms.openingBalances ?? [])
        .filter((entry) => FinancialYear.containing(entry.on).label === row.year.label && entry.on.isOnOrBefore(asOf))
        .reduce((sum, entry) => sum.plus(entry.amount), zero));
      // The running FY (2026-12-22 fix): its contributions are already in the account,
      // so they count — leaving them out showed EPF worth less than was paid in. EPFO
      // credits interest once, at the year end, so a running year's estimated interest
      // is not added yet; a recorded actual credit for it is.
      const running = row.year.end.isAfter(asOf);
      const credited = !running || (this.terms.actualInterestByFinancialYear?.has(row.year.label) ?? false);
      employee = employee.plus(row.employee.contribution).plus(credited ? row.employee.interest : zero);
      employer = employer.plus(row.employer.contribution).plus(credited ? row.employer.interest : zero);
      voluntary = voluntary.plus(row.voluntary.contribution).plus(credited ? row.voluntary.interest : zero);
      if (running) break;
    }

    return { employee, employer, voluntary, total: employee.plus(employer).plus(voluntary) };
  }

  override valueOn(asOf: CalendarDate): Money {
    return this.balancesOn(asOf).total;
  }

  /**
   * Interest that is taxable, by financial year.
   *
   * Only the part attributable to employee plus voluntary contributions **above**
   * the threshold is taxable, so this is a proportion of that year's interest on
   * those two balances — not the whole of it, and not the employer's.
   */
  taxableInterestByYear(): readonly { financialYear: string; taxable: Money; exempt: Money }[] {
    const threshold = this.terms.taxableContributionThreshold;
    return this.yearRows().map((row) => {
      const ownContribution = row.employee.contribution.plus(row.voluntary.contribution);
      const ownInterest = row.employee.interest.plus(row.voluntary.interest);
      if (!threshold || !ownContribution.isGreaterThan(threshold)) {
        return { financialYear: row.year.label, taxable: Money.zero(this.currency), exempt: ownInterest };
      }
      const excess = ownContribution.minus(threshold);
      const taxable = ownInterest.timesRatio(excess.minor, ownContribution.minor, "HALF_UP");
      return { financialYear: row.year.label, taxable, exempt: ownInterest.minus(taxable) };
    });
  }

  override schedule(): AccrualSchedule {
    const rows = this.yearRows().map((row) => {
      const contribution = row.employee.contribution
        .plus(row.employer.contribution)
        .plus(row.voluntary.contribution);
      const interest = row.employee.interest.plus(row.employer.interest).plus(row.voluntary.interest);
      return {
        on: row.year.end,
        opening: row.opening,
        contribution,
        interest,
        closing: row.opening.plus(contribution).plus(interest),
        note: row.estimatedInterest
          ? actualInterestNote(`${row.year.label}${row.rate ? ` at ${row.rate.percent.toFixed(2)}%` : ""}`, interest, row.estimatedInterest)
          : `${row.year.label} — employee ${row.employee.contribution.toString()}, employer ${row.employer.contribution.toString()}, VPF ${row.voluntary.contribution.toString()}`,
        ...(row.estimatedInterest ? { estimatedInterest: row.estimatedInterest } : {}),
      };
    });
    return summarise(rows, this.currency);
  }

  /** Per-year growth of each sub-balance, which everything else is derived from. */
  private yearRows(): readonly {
    year: FinancialYear;
    opening: Money;
    employee: { contribution: Money; interest: Money };
    employer: { contribution: Money; interest: Money };
    voluntary: { contribution: Money; interest: Money };
    rate?: Rate;
    estimatedInterest?: Money;
  }[] {
    const zero = Money.zero(this.currency);
    const byYear = new Map(this.terms.contributions.map((row) => [row.financialYear, row]));
    const openingByYear = new Map<string, Money>();
    // A carried-in balance earns from the month it is in the account: from its own
    // month when dated the 1st, otherwise from the next month (0 = April, 12 = none).
    const carriesByYear = new Map<string, { amount: Money; from: number }[]>();
    for (const carried of this.terms.openingBalances ?? []) {
      const label = FinancialYear.containing(carried.on).label;
      openingByYear.set(label, (openingByYear.get(label) ?? zero).plus(carried.amount));
      const month = (carried.on.month + 8) % 12;
      const from = carried.on.day === 1 ? month : month + 1;
      carriesByYear.set(label, [...(carriesByYear.get(label) ?? []), { amount: carried.amount, from }]);
    }
    const actualByYear = this.terms.actualInterestByFinancialYear;
    const labels = [...new Set([...byYear.keys(), ...openingByYear.keys(), ...(actualByYear?.keys() ?? [])])].sort();
    if (labels.length === 0) return [];

    const out: {
      year: FinancialYear;
      opening: Money;
      employee: { contribution: Money; interest: Money };
      employer: { contribution: Money; interest: Money };
      voluntary: { contribution: Money; interest: Money };
      rate?: Rate;
      estimatedInterest?: Money;
    }[] = [];

    let employee = zero;
    let employer = zero;
    let voluntary = zero;

    let year = FinancialYear.parse(labels[0]);
    const lastYear = FinancialYear.parse(labels[labels.length - 1]);

    while (year.startYear <= lastYear.startYear) {
      const contribution = byYear.get(year.label);
      const override = this.terms.ratesByFinancialYear.get(year.label);
      const monthRates = Array.from({ length: 12 }, (_, offset) => override ?? this.terms.officialRates?.rateOn(year.start.plusMonths(offset)));
      const uniform = monthRates.every((candidate) => candidate?.scaled === monthRates[0]?.scaled);
      const rated = monthRates.filter((candidate): candidate is Rate => candidate !== undefined);
      const rate: Rate | undefined = uniform
        ? monthRates[0]
        : Rate.fromScaled(rated.reduce((sum, candidate) => sum + candidate.scaled, 0n) / 12n, rated[0].dayCount);
      const employeeBefore = employee;
      const carries = carriesByYear.get(year.label) ?? [];
      employee = employee.plus(openingByYear.get(year.label) ?? zero);
      const opening = employee.plus(employer).plus(voluntary);

      /*
       * EPF interest is credited monthly on the running balance and paid annually,
       * so a year's twelve equal contributions earn, on average, 6.5 months of
       * interest: (12+11+…+1)/12 = 6.5. The interest base is therefore
       * `opening + contribution × 13/24`, not `opening + contribution`.
       *
       * The difference is not academic. On ₹1.8 lakh of contributions at 8.25% the
       * naive version credits ₹14,850 where EPFO credits ₹8,044 — ₹6,800 of
       * invented money in year one, compounding for a working life.
       */
      const grow = (balance: Money, added: Money, carried: readonly { amount: Money; from: number }[] = []) => {
        if (!uniform) {
          // Phase 2 step 2: month m (0 = April) earns on balance + added × (m+1)/12 at
          // its own rate ÷ 12 — the same 13/24 weighting, unrounded, divided once.
          let weighted = 0n;
          monthRates.forEach((monthRate, m) => {
            const inAccount = carried.reduce((sum, c) => (m >= c.from ? sum + c.amount.minor : sum), 0n);
            if (monthRate) weighted += ((balance.minor + inAccount) * 12n + added.minor * BigInt(m + 1)) * monthRate.scaled;
          });
          return { contribution: added, interest: Money.fromMinor(1n, this.currency).timesRatio(weighted, RATE_DENOMINATOR * 144n, "HALF_UP") };
        }
        const carriedBase = carried.reduce((sum, c) => sum.plus(c.amount.timesRatio(BigInt(Math.max(0, 12 - c.from)), 12n, "HALF_EVEN")), zero);
        const interestBase = balance.plus(carriedBase).plus(added.timesRatio(13n, 24n, "HALF_EVEN"));
        const interest = rate
          ? interestBase.timesRatio(rate.scaled, RATE_DENOMINATOR, "HALF_UP")
          : zero;
        return { contribution: added, interest };
      };

      let employeeRow = grow(employeeBefore, contribution?.employee ?? zero, carries);
      let employerRow = grow(employer, contribution?.employer ?? zero);
      let voluntaryRow = grow(voluntary, contribution?.voluntary ?? zero);

      // Phase 2: a recorded actual figure replaces the computed interest, split in
      // the computed proportions so taxable-interest stays consistent.
      const actual = actualByYear?.get(year.label);
      let estimatedInterest: Money | undefined;
      if (actual) {
        estimatedInterest = employeeRow.interest.plus(employerRow.interest).plus(voluntaryRow.interest);
        const share = (part: Money) =>
          estimatedInterest!.isPositive ? actual.timesRatio(part.minor, estimatedInterest!.minor, "HALF_UP") : zero;
        const employerInterest = share(employerRow.interest);
        const voluntaryInterest = share(voluntaryRow.interest);
        employerRow = { ...employerRow, interest: employerInterest };
        voluntaryRow = { ...voluntaryRow, interest: voluntaryInterest };
        employeeRow = { ...employeeRow, interest: actual.minus(employerInterest).minus(voluntaryInterest) };
      }

      employee = employee.plus(employeeRow.contribution).plus(employeeRow.interest);
      employer = employer.plus(employerRow.contribution).plus(employerRow.interest);
      voluntary = voluntary.plus(voluntaryRow.contribution).plus(voluntaryRow.interest);

      out.push({
        year,
        opening,
        employee: employeeRow,
        employer: employerRow,
        voluntary: voluntaryRow,
        rate,
        estimatedInterest,
      });
      year = year.next();
    }

    return out;
  }
}

/* ═══ NationalPensionSystem ═══════════════════════════════════════════ */

export type NpsScheme = "E" | "C" | "G" | "A";
export type NpsTier = "TIER_I" | "TIER_II";

export interface NpsHolding {
  readonly scheme: NpsScheme;
  readonly units: Quantity;
}

export interface NpsTerms {
  readonly tier: NpsTier;
  readonly openedOn: CalendarDate;
  readonly holdings: readonly NpsHolding[];
  /** Slice 3: money paid in (Σ contributions + opening balances). Null when nothing is recorded. */
  readonly cost?: Money | null;
  /** Slice 3: some money rows have no units yet, so value falls back to cost. */
  readonly unitsPending?: boolean;
  /** The PFM's NAV code per asset class, once the owner picked a PFM (`nps-nav.ts`). */
  readonly schemeCodes?: ReadonlyMap<NpsScheme, string>;
  /** The picked PFM's id (scheme-id prefix, e.g. `SM001`), if any. */
  readonly pfmId?: string | null;
}

/**
 * An NPS account.
 *
 * **NPS is priced, not accrued**, and that is the whole reason it is a separate
 * class rather than another interest-bearing deposit. The balance is units of four
 * scheme funds, each with its own NAV published daily; there is no rate to compound
 * and no schedule to generate. Modelling it as a deposit with an assumed return —
 * which is what every spreadsheet does — produces a number that is wrong by
 * whatever the market did.
 *
 * `valueOn` therefore takes the prices as an argument: a value with no NAV is not
 * a value, and returning `null` for a missing NAV is more honest than substituting
 * yesterday's.
 */
export class NationalPensionSystem extends DepositProduct {
  readonly kind = "NPS" as const;

  constructor(
    account: Account,
    readonly terms: NpsTerms,
  ) {
    super(account);
  }

  get liquidity(): "LOCKED" | "FREE" {
    // Tier II is withdrawable at will; Tier I is locked until 60 bar exceptions.
    return this.terms.tier === "TIER_II" ? "FREE" : "LOCKED";
  }

  unitsIn(scheme: NpsScheme): Quantity {
    return Quantity.sum(
      this.terms.holdings.filter((holding) => holding.scheme === scheme).map((holding) => holding.units),
    );
  }

  /**
   * Value from NAVs — `null` when any held scheme has no NAV.
   *
   * All-or-nothing rather than partial, because a partial total looks like a
   * complete one on a screen: a portfolio worth ₹8 lakh reported as ₹5 lakh because
   * one scheme's NAV was missing is worse than reporting nothing.
   */
  valueFrom(navs: ReadonlyMap<NpsScheme, UnitPrice>): Money | null {
    let total = Money.zero(this.currency);
    for (const holding of this.terms.holdings) {
      // A scheme with no units (a code-only row) is not held, so needs no NAV.
      if (holding.units.isZero) continue;
      const nav = navs.get(holding.scheme);
      if (!nav) return null;
      total = total.plus(nav.times(holding.units));
    }
    return total;
  }

  /**
   * The `DepositProduct` contract, which cannot ask for a NAV.
   *
   * Deliberately returns zero rather than guessing: the caller that has prices
   * uses {@link valueFrom}, and a caller that does not must not be handed an
   * invented figure. This is the one place the shared abstraction does not fit, and
   * pretending otherwise would be the bug.
   */
  override valueOn(_asOf: CalendarDate): Money {
    return Money.zero(this.currency);
  }

  /** Allocation across the four schemes, by units — the E/C/G/A split. */
  allocation(navs: ReadonlyMap<NpsScheme, UnitPrice>): readonly { scheme: NpsScheme; value: Money; share: Percentage }[] {
    const total = this.valueFrom(navs);
    if (!total || total.isZero) return [];
    const schemes: NpsScheme[] = ["E", "C", "G", "A"];
    return schemes.flatMap((scheme) => {
      const units = this.unitsIn(scheme);
      if (units.isZero) return [];
      const nav = navs.get(scheme);
      if (!nav) return [];
      const value = nav.times(units);
      return [{ scheme, value, share: Percentage.ratio(value, total) }];
    });
  }

  override schedule(): AccrualSchedule {
    // There is no accrual schedule for a priced product, and inventing one would
    // imply a return nobody promised.
    return summarise([], this.currency);
  }
}

/* ═══ Ports ═══════════════════════════════════════════════════════════ */

/** What a caller supplies to store a deposit's terms. */
export interface DepositTermsInput {
  readonly accountId: AccountId;
  readonly kind: DepositKind;
  readonly currency: Currency;
  readonly openedOn: CalendarDate;
  readonly accrualBasis: InterestType;
  readonly compounding: CompoundingFrequency;
  readonly payout: "CUMULATIVE" | "PERIODIC_PAYOUT";
  readonly rate?: Rate;
  readonly principal?: Money;
  readonly instalment?: Money;
  readonly months?: Months;
  readonly maturesOn?: CalendarDate;
  readonly prematurePenalty?: Percentage;
  readonly npsTier?: NpsTier;
  readonly extensionBlocks?: Count;
  /** RD only: auto-debit (default true). */
  readonly autoDebit?: boolean;
}

/** Safe edits to stored terms (slice 2b EditDeposit). Undefined = unchanged. */
export interface DepositTermsPatch {
  readonly rate?: Rate;
  /** PPF/EPF/NPS only: moved back to the first Wallet payment when that is earlier. */
  readonly openedOn?: CalendarDate;
  readonly maturesOn?: CalendarDate;
  readonly months?: Months;
  readonly autoDebit?: boolean;
}

/** A year's money into a scheme. PPF uses `amount`; EPF uses the three parts. */
export interface DepositContributionInput {
  readonly accountId: AccountId;
  readonly financialYear: string;
  readonly amount?: Money;
  readonly employee?: Money;
  readonly employer?: Money;
  readonly voluntary?: Money;
}

/**
 * Persistence for deposits, retirement schemes and loans.
 *
 * One port across all of them because they share a shape: terms in, product out.
 * `load*` returns constructed domain objects rather than rows, so the mapping from
 * five stored kinds to five classes lives in exactly one place — two screens that
 * each did their own mapping is how two screens end up disagreeing about what an
 * EPF balance is.
 */
export interface DepositStore {
  saveTerms(userId: UserId, input: DepositTermsInput): Promise<void>;
  /**
   * Legacy FY total (pre-slice-3). Adds to the year's row instead of overwriting it.
   * @deprecated New writes go through scheme_contributions (RecordSchemeContributions).
   */
  saveContribution(userId: UserId, input: DepositContributionInput): Promise<void>;
  saveSchemeRate(userId: UserId, schemeKey: string, financialYear: string, rate: Rate): Promise<void>;
  /** Live stored FY rates: shared (`PPF`/`EPF`) and per-account (account id) rows. */
  schemeRateRows(userId: UserId): Promise<readonly { schemeKey: string; financialYear: string; rate: Rate }[]>;
  /** Soft-deletes one stored FY rate, so the next one in precedence applies again. */
  removeSchemeRate(userId: UserId, schemeKey: string, financialYear: string): Promise<void>;
  saveNpsHolding(
    userId: UserId,
    accountId: AccountId,
    scheme: NpsScheme,
    units: Quantity,
    schemeCode?: string | null,
  ): Promise<void>;
  /** Sets the NAV code per asset class for an NPS account; units are untouched. */
  setNpsSchemeCodes(userId: UserId, accountId: AccountId, codes: ReadonlyMap<NpsScheme, string>): Promise<void>;
  /** `asOf` (slice 3) is the date scheme SIPs are assumed paid up to; defaults to today. */
  loadDeposits(userId: UserId, accounts: readonly Account[], asOf?: CalendarDate): Promise<readonly DepositProduct[]>;
  loadDeposit(userId: UserId, account: Account): Promise<DepositProduct | null>;
  /** Slice 2b: patches stored terms in place (terms are configuration, class B). */
  updateTerms(userId: UserId, accountId: AccountId, patch: DepositTermsPatch): Promise<void>;
}

/**
 * A deposit's value against the ledger's own record of it.
 *
 * The reconciliation that matters for a deposit: the computed value and the
 * postings should agree, and where they do not, the difference is interest that
 * has accrued but has not been booked. Naming that difference is what turns "the
 * numbers disagree" into "₹4,231 of interest is not yet in the journal".
 */
export async function accruedButUnbooked(
  deposit: DepositProduct,
  asOf: CalendarDate,
  balances: BalanceSource,
): Promise<{ computed: Money; booked: Money; unbooked: Money }> {
  const computed = deposit.valueOn(asOf);
  const booked = await balances.balanceOf(deposit.account.userId, deposit.id, asOf);
  return { computed, booked, unbooked: computed.minus(booked) };
}

/**
 * Helpers for *entering* a deposit: tenure ↔ maturity date, and a live preview.
 *
 * Kept apart from `deposits.ts` because nothing here is a growth rule. The preview
 * builds a throwaway `FixedDeposit` / `RecurringDeposit` and asks it for its
 * maturity value, so the entry form shows exactly the number the deposit page
 * will later compute — there is no second copy of the compounding maths.
 *
 * Pure and browser-safe: no I/O, no server imports. Inputs are the raw form text,
 * so a half-typed form returns `null` rather than throwing.
 */

import { UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { Rate } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { Months } from "@/core/units";
import { Account, AccountCode, AccountType } from "@/domain/accounts";
import { FixedDeposit, RecurringDeposit, type CompoundingFrequency } from "@/domain/deposits";

/** A tenure as banks quote it on an FD receipt: "3Y 6M 0D". */
export interface Tenure {
  readonly years: number;
  readonly months: number;
  readonly days: number;
}

const WHOLE = /^\d{1,4}$/;
const AMOUNT = /^\d+(\.\d{1,2})?$/;
const RATE = /^\d+(\.\d{1,4})?$/;

/** Parses the three tenure boxes. All blank, a bad number, or a zero tenure is `null`. */
export function parseTenure(years: string, months: string, days: string): Tenure | null {
  const parts = [years, months, days].map((part) => part.trim());
  if (parts.every((part) => part === "")) return null;
  if (parts.some((part) => part !== "" && !WHOLE.test(part))) return null;
  const [y, m, d] = parts.map((part) => (part === "" ? 0 : Number(part)));
  if (y + m + d === 0) return null;
  return { years: y, months: m, days: d };
}

/** The maturity date a tenure gives: months first (calendar-aware), then days. */
export function maturityFromTenure(openedOn: CalendarDate, tenure: Tenure): CalendarDate {
  return openedOn.plusMonths(tenure.years * 12 + tenure.months).plusDays(tenure.days);
}

/**
 * The tenure between two dates, as whole years, months, then leftover days.
 * `null` when the maturity is not after the opening date.
 */
export function tenureBetween(openedOn: CalendarDate, maturesOn: CalendarDate): Tenure | null {
  if (!maturesOn.isAfter(openedOn)) return null;
  let whole = (maturesOn.year - openedOn.year) * 12 + (maturesOn.month - openedOn.month);
  while (whole > 0 && openedOn.plusMonths(whole).isAfter(maturesOn)) whole -= 1;
  const days = openedOn.plusMonths(whole).daysUntil(maturesOn);
  return { years: Math.floor(whole / 12), months: whole % 12, days };
}

/** "3 years 6 months" — for the read-only derived line. */
export function describeTenure(tenure: Tenure): string {
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const parts = [
    tenure.years > 0 ? unit(tenure.years, "year") : "",
    tenure.months > 0 ? unit(tenure.months, "month") : "",
    tenure.days > 0 ? unit(tenure.days, "day") : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : "0 days";
}

/** Parses an ISO date from a form, or `null`. */
export function parseDate(value: string): CalendarDate | null {
  const text = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  try {
    return CalendarDate.parse(text);
  } catch {
    return null;
  }
}

export interface DepositPreview {
  readonly maturesOn: CalendarDate;
  /** What the holder puts in over the term. */
  readonly invested: Money;
  /** What the deposit is worth on its maturity date. */
  readonly maturityValue: Money;
  /** Maturity value less invested. Zero for a payout FD, whose interest leaves. */
  readonly interest: Money;
  readonly paysOut: boolean;
}

let previewAccount: Account | null = null;
/** A throwaway asset account; the deposit classes need one to exist. */
function account(): Account {
  previewAccount ??= Account.open({
    userId: UserId.from("preview"),
    code: AccountCode.parse("Assets:Preview"),
    name: "Preview",
    type: AccountType.ASSET,
  });
  return previewAccount;
}

export interface FdPreviewInput {
  readonly principal: string;
  readonly rate: string;
  readonly openedOn: CalendarDate;
  readonly maturesOn: CalendarDate;
  readonly interestType: "SIMPLE" | "COMPOUND";
  readonly compounding: CompoundingFrequency;
  readonly payout: "CUMULATIVE" | "PERIODIC_PAYOUT";
}

/** The maturity figures for a fixed deposit, or `null` if the terms are incomplete. */
export function previewFixedDeposit(input: FdPreviewInput): DepositPreview | null {
  const principal = input.principal.trim();
  const rate = input.rate.trim();
  if (!AMOUNT.test(principal) || !RATE.test(rate)) return null;
  if (!input.maturesOn.isAfter(input.openedOn)) return null;
  try {
    const amount = Money.fromRupees(principal);
    if (!amount.isPositive) return null;
    const fd = new FixedDeposit(account(), {
      principal: amount,
      rate: Rate.annual(rate),
      openedOn: input.openedOn,
      maturesOn: input.maturesOn,
      interestType: input.interestType,
      compounding: input.compounding,
      payout: input.payout,
    });
    const maturityValue = fd.maturityValue();
    return {
      maturesOn: input.maturesOn,
      invested: amount,
      maturityValue,
      interest: maturityValue.minus(amount),
      paysOut: input.payout === "PERIODIC_PAYOUT",
    };
  } catch {
    return null;
  }
}

export interface RdPreviewInput {
  readonly instalment: string;
  readonly rate: string;
  readonly months: string;
  readonly openedOn: CalendarDate;
  readonly compounding: CompoundingFrequency;
}

/** Parses RD months: a whole number 1–600, else `null`. */
export function parseMonths(value: string): number | null {
  const text = value.trim();
  if (!WHOLE.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= 600 ? n : null;
}

/** The maturity figures for a recurring deposit, or `null` if the terms are incomplete. */
export function previewRecurringDeposit(input: RdPreviewInput): DepositPreview | null {
  const instalment = input.instalment.trim();
  const rate = input.rate.trim();
  const months = parseMonths(input.months);
  if (!AMOUNT.test(instalment) || !RATE.test(rate) || months === null) return null;
  try {
    const amount = Money.fromRupees(instalment);
    if (!amount.isPositive) return null;
    const rd = new RecurringDeposit(account(), {
      instalment: amount,
      rate: Rate.annual(rate),
      openedOn: input.openedOn,
      months: Months(months),
      compounding: input.compounding,
    });
    const invested = amount.times(months);
    const maturityValue = rd.maturityValue();
    return {
      maturesOn: rd.maturesOn,
      invested,
      maturityValue,
      interest: maturityValue.minus(invested),
      paysOut: false,
    };
  } catch {
    return null;
  }
}

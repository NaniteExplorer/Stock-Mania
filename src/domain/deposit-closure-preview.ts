/**
 * Premature-closure preview for the "Close early" sheet (deposits slice 2).
 *
 * The page sends a deposit's terms to the browser as plain strings; this rebuilds
 * the real `FixedDeposit` / `RecurringDeposit` and calls `prematureClosure`, so the
 * live breakdown and the booked figures come from one piece of arithmetic.
 */

import { UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Percentage, Rate } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { Months, Ordinal } from "@/core/units";
import { Account, AccountCode, AccountType } from "@/domain/accounts";
import { FixedDeposit, RecurringDeposit, type CompoundingFrequency, type PrematureClosure } from "@/domain/deposits";

/** Serializable terms, built on the server from a loaded deposit. */
export type ClosureTerms =
  | {
      readonly kind: "FIXED_DEPOSIT";
      readonly currency: string;
      readonly principalMinor: string;
      /** Rate as a percent decimal string, e.g. "7.1". */
      readonly rate: string;
      readonly openedOn: string;
      readonly maturesOn: string;
      readonly interestType: "SIMPLE" | "COMPOUND";
      readonly compounding: CompoundingFrequency;
      readonly payout: "CUMULATIVE" | "PERIODIC_PAYOUT";
      /** Percent decimal string, or null when none is stored. */
      readonly penalty: string | null;
    }
  | {
      readonly kind: "RECURRING_DEPOSIT";
      readonly currency: string;
      readonly instalmentMinor: string;
      readonly rate: string;
      readonly openedOn: string;
      readonly months: number;
      readonly compounding: CompoundingFrequency;
      readonly missed: readonly number[];
      /** Slice 2b: recorded paid instalments; null for a hypothetical RD (assume all). */
      readonly paid: readonly number[] | null;
      readonly penalty: string | null;
    };

export function closureTermsOf(deposit: FixedDeposit | RecurringDeposit): ClosureTerms {
  const t = deposit.terms;
  const penalty = t.prematureWithdrawalPenalty ? t.prematureWithdrawalPenalty.toFixed(6) : null;
  const rate = t.rate.percent.toFixed(6);
  if (deposit instanceof FixedDeposit) {
    const f = deposit.terms;
    return {
      kind: "FIXED_DEPOSIT", currency: deposit.currency.code, principalMinor: f.principal.toMinorNumber().toString(), rate,
      openedOn: f.openedOn.toISO(), maturesOn: f.maturesOn.toISO(), interestType: f.interestType,
      compounding: f.compounding, payout: f.payout, penalty,
    };
  }
  const r = deposit.terms;
  return {
    kind: "RECURRING_DEPOSIT", currency: deposit.currency.code, instalmentMinor: r.instalment.toMinorNumber().toString(), rate,
    openedOn: r.openedOn.toISO(), months: r.months, compounding: r.compounding,
    missed: (r.missedInstalments ?? []).map((n) => Number(n)),
    paid: r.paidInstalments ? r.paidInstalments.map((n) => Number(n)) : null, penalty,
  };
}

let previewAccount: Account | null = null;
function account(): Account {
  previewAccount ??= Account.open({
    userId: UserId.from("preview"),
    code: AccountCode.parse("Assets:Preview"),
    name: "Preview",
    type: AccountType.ASSET,
  });
  return previewAccount;
}

const RATE = /^\d{1,2}(\.\d{1,4})?$/;

/** Rebuilds the deposit from its serialized terms. */
export function depositFromTerms(terms: ClosureTerms): FixedDeposit | RecurringDeposit {
  const currency = Currency.of(terms.currency);
  const penalty = terms.penalty === null ? undefined : Percentage.of(terms.penalty);
  if (terms.kind === "FIXED_DEPOSIT") {
    return new FixedDeposit(account(), {
      principal: Money.fromMinor(BigInt(terms.principalMinor), currency),
      rate: Rate.annual(terms.rate),
      openedOn: CalendarDate.parse(terms.openedOn),
      maturesOn: CalendarDate.parse(terms.maturesOn),
      interestType: terms.interestType,
      compounding: terms.compounding,
      payout: terms.payout,
      prematureWithdrawalPenalty: penalty,
    });
  }
  return new RecurringDeposit(account(), {
    instalment: Money.fromMinor(BigInt(terms.instalmentMinor), currency),
    rate: Rate.annual(terms.rate),
    openedOn: CalendarDate.parse(terms.openedOn),
    months: Months(terms.months),
    compounding: terms.compounding,
    missedInstalments: terms.missed.length > 0 ? terms.missed.map((n) => Ordinal(n)) : undefined,
    paidInstalments: terms.paid === null || terms.paid === undefined ? undefined : terms.paid.map((n) => Ordinal(n)),
    prematureWithdrawalPenalty: penalty,
  });
}

/**
 * The closure breakdown for the sheet, or `null` when the inputs are incomplete or
 * invalid (a blank rate, a date outside the deposit's life).
 */
export function previewClosure(
  terms: ClosureTerms,
  input: { closedOn: string; heldPeriodRate: string; penalty: string },
): PrematureClosure | null {
  try {
    const closedOn = CalendarDate.parse(input.closedOn);
    const held = input.heldPeriodRate.trim();
    const penalty = input.penalty.trim();
    if (held !== "" && !RATE.test(held)) return null;
    if (penalty !== "" && !RATE.test(penalty)) return null;
    const deposit = depositFromTerms(terms);
    const maturesOn = deposit instanceof FixedDeposit ? deposit.terms.maturesOn : deposit.maturesOn;
    if (closedOn.isBefore(deposit.terms.openedOn) || closedOn.isOnOrAfter(maturesOn)) return null;
    return deposit.prematureClosure(closedOn, {
      heldPeriodRate: held === "" ? undefined : Rate.annual(held),
      penalty: penalty === "" ? undefined : Percentage.of(penalty),
    });
  } catch {
    return null;
  }
}

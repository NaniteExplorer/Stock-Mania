/**
 * A recorded trade's charges, broken down, and the tax credits that are *not* charges.
 *
 * Plan: `_architecture/requirements/avg-buy-price-incl-excl-tax.md` (T1). The plan
 * named this file `charges.ts`; that file already holds the broker charge *engine*
 * (rate tables, `ChargeBreakdown` of computed items), so the recorded-trade shape
 * lives here instead, under `TradeChargeBreakdown`, to avoid two meanings for one name.
 *
 * Every component is a real cost and so belongs in the "all-in" figures. Only STT
 * is barred from the tax computation (Income-tax Act 2025 s.72; s.48 second proviso
 * of the 1961 Act before 1-Apr-2026), so `nonDeductible` is exactly STT and
 * `deductible` is everything else. A tax credit (TCS under LRS, TDS) is money the
 * owner gets back against their tax bill: it is never part of either.
 *
 * Pure. No rate is hard-coded here — this file only adds up what was entered.
 */

import { DomainError } from "@/core/kernel";
import { Currency, Money } from "@/core/money";

/** How a trade's charge columns were filled (decision D3). */
export type ChargesStatus = "ENTERED" | "CONTRACT_NOTE" | "FUSED" | "UNKNOWN";

export const CHARGES_STATUSES: readonly ChargesStatus[] = ["ENTERED", "CONTRACT_NOTE", "FUSED", "UNKNOWN"];

export interface TradeChargeBreakdown {
  readonly brokerage: Money;
  readonly stt: Money;
  readonly exchangeTxn: Money;
  readonly sebiFee: Money;
  readonly stampDuty: Money;
  readonly gst: Money;
  readonly dp: Money;
  readonly other: Money;
}

export type TaxCreditKind = "TCS_LRS" | "TDS";

/** TCS/TDS paid alongside a trade. Always INR: it is a credit against Indian tax. */
export interface TaxCredit {
  readonly amount: Money;
  readonly kind: TaxCreditKind;
}

export const TradeChargeErrorCodes = {
  negative: "CHARGE_NEGATIVE",
  currencyMismatch: "CHARGE_CURRENCY_MISMATCH",
  taxCreditOnNonRemittance: "TAX_CREDIT_ON_NON_REMITTANCE",
  taxCreditNegative: "TAX_CREDIT_NEGATIVE",
} as const;

export const CHARGE_COMPONENTS = [
  "brokerage",
  "stt",
  "exchangeTxn",
  "sebiFee",
  "stampDuty",
  "gst",
  "dp",
  "other",
] as const satisfies readonly (keyof TradeChargeBreakdown)[];

export type ChargeComponent = (typeof CHARGE_COMPONENTS)[number];

/** Display names, in the order the "Charges paid" strip lists them. */
export const CHARGE_COMPONENT_LABELS: Readonly<Record<ChargeComponent, string>> = {
  brokerage: "Brokerage",
  stt: "STT",
  exchangeTxn: "Exchange",
  sebiFee: "SEBI",
  stampDuty: "Stamp",
  gst: "GST",
  dp: "DP",
  other: "Other",
};

export function zeroBreakdown(currency: Currency): TradeChargeBreakdown {
  const zero = Money.zero(currency);
  return { brokerage: zero, stt: zero, exchangeTxn: zero, sebiFee: zero, stampDuty: zero, gst: zero, dp: zero, other: zero };
}

/** Builds a breakdown from a partial one; missing components are zero. Validates. */
export function chargeBreakdown(currency: Currency, parts: Partial<TradeChargeBreakdown>): TradeChargeBreakdown {
  const breakdown = { ...zeroBreakdown(currency), ...parts };
  assertValidBreakdown(breakdown);
  return breakdown;
}

/** A single fused total (legacy entry, or "I don't have the breakdown"): all of it is `other`. */
export function fusedBreakdown(total: Money): TradeChargeBreakdown {
  return chargeBreakdown(total.currency, { other: total });
}

/** Throws `CHARGE_NEGATIVE` / `CHARGE_CURRENCY_MISMATCH`. */
export function assertValidBreakdown(b: TradeChargeBreakdown): void {
  const currency = b.brokerage.currency;
  for (const key of CHARGE_COMPONENTS) {
    const part = b[key];
    if (part.currency.code !== currency.code) {
      throw new DomainError(
        TradeChargeErrorCodes.currencyMismatch,
        `Every charge must be in one currency; ${key} is ${part.currency.code}, brokerage is ${currency.code}.`,
      );
    }
    if (part.isNegative) {
      throw new DomainError(TradeChargeErrorCodes.negative, `A charge cannot be negative (${key}).`);
    }
  }
}

export function totalCharges(b: TradeChargeBreakdown): Money {
  return CHARGE_COMPONENTS.reduce((sum, key) => sum.plus(b[key]), Money.zero(b.brokerage.currency));
}

/** STT: a real cost, never deductible against a capital gain. */
export function nonDeductible(b: TradeChargeBreakdown): Money {
  return b.stt;
}

/** Everything but STT. */
export function deductible(b: TradeChargeBreakdown): Money {
  return totalCharges(b).minus(b.stt);
}

export function addBreakdowns(a: TradeChargeBreakdown, b: TradeChargeBreakdown): TradeChargeBreakdown {
  const out = {} as Record<ChargeComponent, Money>;
  for (const key of CHARGE_COMPONENTS) out[key] = a[key].plus(b[key]);
  return out;
}

/**
 * The status a *new* write gets. Never UNKNOWN: a form that saved charges saved a
 * claim, an explicit zero included. A fused total with no breakdown is FUSED.
 */
export function statusForNewWrite(b: TradeChargeBreakdown, declaredFused: boolean): ChargesStatus {
  if (declaredFused && !b.other.isZero) return "FUSED";
  return "ENTERED";
}

/**
 * Validates a tax credit against the trade it rides on.
 * TCS under LRS exists only on a remittance abroad, so only on a foreign instrument.
 */
export function assertValidTaxCredit(credit: TaxCredit, instrumentCurrency: Currency): void {
  if (credit.amount.isNegative) {
    throw new DomainError(TradeChargeErrorCodes.taxCreditNegative, "A tax credit cannot be negative.");
  }
  if (credit.amount.currency.code !== Currency.INR.code) {
    throw new DomainError(TradeChargeErrorCodes.currencyMismatch, "A tax credit (TCS/TDS) is recorded in INR.");
  }
  if (credit.kind === "TCS_LRS" && instrumentCurrency.code === Currency.INR.code && credit.amount.isPositive) {
    throw new DomainError(
      TradeChargeErrorCodes.taxCreditOnNonRemittance,
      "TCS under LRS is collected only on money sent abroad; this is an Indian instrument.",
    );
  }
}

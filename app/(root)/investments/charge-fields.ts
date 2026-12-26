/**
 * The entry forms' charge fields → a per-component breakdown, a status and a tax
 * credit (avg-buy-price-incl-excl-tax.md T5, decisions D3).
 *
 * Pure and framework-free so it can be tested without a server action:
 *  - each component the user typed lands in its own column (STT stays separable);
 *  - "I don't have the charge breakdown" saves one fused total as FUSED;
 *  - leaving every charge empty saves an explicit zero only once the user ticks
 *    "No charges" (an explicit claim, ENTERED) — the metal lane, whose two fields
 *    are always shown, is exempt;
 *  - "Tax credit (TCS/TDS)" is never a charge: it is returned on its own, never in
 *    the total, and never in the cash identity.
 */

import { Currency, Money } from "@/core/money";
import {
  chargeBreakdown,
  fusedBreakdown,
  totalCharges,
  type ChargesStatus,
  type TaxCredit,
  type TaxCreditKind,
  type TradeChargeBreakdown,
} from "@/domain/trade-charges";

export interface ChargeFieldValues {
  readonly brokerage?: string;
  readonly stt?: string;
  readonly stampDuty?: string;
  readonly gst?: string;
  readonly exchangeTxn?: string;
  readonly sebiFee?: string;
  readonly dpCharges?: string;
  readonly otherCharges?: string;
  /** Legacy single-field names, still accepted: exchange fees → exchangeTxn, "STT, GST and stamp" → other. */
  readonly exchangeFees?: string;
  readonly statutoryCharges?: string;
  readonly chargesFused?: string;
  readonly fusedCharges?: string;
  readonly noCharges?: string;
  readonly taxCredit?: string;
  readonly taxCreditKind?: string;
}

export type ParsedCharges =
  | {
      readonly ok: true;
      readonly breakdown: TradeChargeBreakdown;
      readonly total: Money;
      readonly status: ChargesStatus;
      readonly taxCredit: TaxCredit | null;
    }
  | { readonly ok: false; readonly field: string; readonly message: string };

const AMOUNT = /^\d+(\.\d{1,2})?$/;

function read(value: string | undefined): string {
  return (value ?? "").replace(/[\s,₹$]/g, "");
}

export function parseChargeFields(
  values: ChargeFieldValues,
  currency: Currency,
  opts: { readonly requireExplicitZero: boolean },
): ParsedCharges {
  const amount = (field: string, raw: string | undefined, ccy: Currency): Money | { error: ParsedCharges } => {
    const text = read(raw);
    if (text === "") return Money.zero(ccy);
    if (!AMOUNT.test(text)) return { error: { ok: false, field, message: "Enter an amount like 12.50." } };
    return Money.fromRupees(text, ccy);
  };
  const isError = (m: Money | { error: ParsedCharges }): m is { error: ParsedCharges } => !(m instanceof Money);

  // The tax credit first: it is independent of how the charges were captured.
  let taxCredit: TaxCredit | null = null;
  const credit = amount("taxCredit", values.taxCredit, Currency.INR);
  if (isError(credit)) return credit.error;
  if (credit.isPositive) {
    const kind = values.taxCreditKind;
    if (kind !== "TCS_LRS" && kind !== "TDS") {
      return { ok: false, field: "taxCreditKind", message: "Choose whether this is TCS or TDS." };
    }
    if (kind === "TCS_LRS" && currency.code === Currency.INR.code) {
      return { ok: false, field: "taxCreditKind", message: "TCS under LRS applies only to money sent abroad (foreign holdings)." };
    }
    taxCredit = { amount: credit, kind: kind as TaxCreditKind };
  }

  if (values.chargesFused === "yes") {
    const fused = amount("fusedCharges", values.fusedCharges, currency);
    if (isError(fused)) return fused.error;
    if (fused.isZero) {
      return { ok: false, field: "fusedCharges", message: "Enter the total charges, or untick \u201cI don't have the charge breakdown\u201d." };
    }
    return { ok: true, breakdown: fusedBreakdown(fused), total: fused, status: "FUSED", taxCredit };
  }

  const fields: [keyof ChargeFieldValues, string | undefined][] = [
    ["brokerage", values.brokerage],
    ["stt", values.stt],
    ["stampDuty", values.stampDuty],
    ["gst", values.gst],
    ["exchangeTxn", values.exchangeTxn],
    ["sebiFee", values.sebiFee],
    ["dpCharges", values.dpCharges],
    ["otherCharges", values.otherCharges],
    ["exchangeFees", values.exchangeFees],
    ["statutoryCharges", values.statutoryCharges],
  ];
  const parsed: Partial<Record<keyof ChargeFieldValues, Money>> = {};
  for (const [field, raw] of fields) {
    const m = amount(field, raw, currency);
    if (isError(m)) return m.error;
    parsed[field] = m;
  }
  const anyTyped = fields.some(([, raw]) => read(raw) !== "");
  if (!anyTyped && opts.requireExplicitZero && values.noCharges !== "yes") {
    return {
      ok: false,
      field: "noCharges",
      message: "Enter the charges from the contract note, or tick \u201cNo charges\u201d to save an explicit zero.",
    };
  }
  const z = Money.zero(currency);
  const breakdown = chargeBreakdown(currency, {
    brokerage: parsed.brokerage ?? z,
    stt: parsed.stt ?? z,
    stampDuty: parsed.stampDuty ?? z,
    gst: parsed.gst ?? z,
    exchangeTxn: (parsed.exchangeTxn ?? z).plus(parsed.exchangeFees ?? z),
    sebiFee: parsed.sebiFee ?? z,
    dp: parsed.dpCharges ?? z,
    // A legacy "STT, GST and stamp" lump cannot be split honestly, so it is `other`.
    other: (parsed.otherCharges ?? z).plus(parsed.statutoryCharges ?? z),
  });
  const legacyLump = !(parsed.statutoryCharges ?? z).isZero;
  return {
    ok: true,
    breakdown,
    total: totalCharges(breakdown),
    status: legacyLump ? "FUSED" : "ENTERED",
    taxCredit,
  };
}

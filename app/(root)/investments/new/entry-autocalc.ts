/**
 * Client-side model for the entry form's four linked fields
 * (total invested = units × price per unit + taxes & charges).
 *
 * All arithmetic is delegated to `deriveEntry`; this module only parses the
 * owner's strings into exact value objects, decides which field is derived
 * (the least recently edited), and formats the result back to strings. No
 * float math.
 *
 * The listed form splits charges into four sub-fields. Their sum is the
 * "charges" field; when charges are the derived field, brokerage is the
 * balancing figure (derived charges minus the other three sub-fields).
 */

import { Currency, Money } from "@/core/money";
import { Quantity, UnitPrice } from "@/core/numeric";
import { deriveEntry, fieldToDerive, type DeriveResult, type EntryField, type EntrySide } from "@/domain/entry-derive";

export type { EntryField };

export interface AutocalcInput {
  readonly total: string;
  readonly units: string;
  readonly price: string;
  /** Charge sub-fields; their exact sum is the `charges` field. Brokerage balances. */
  readonly brokerage: string;
  /** Legacy sub-fields, still summed when given. */
  readonly exchangeFees?: string;
  readonly statutoryCharges?: string;
  /**
   * Legacy only. A tax credit (TCS/TDS) is not a charge (avg-buy-price-incl-excl-tax.md);
   * the current form never sends it here.
   */
  readonly taxWithheld?: string;
  /** 0051: the per-component charges besides brokerage (STT, stamp, GST, exchange, SEBI, DP/other). */
  readonly otherCharges?: readonly string[];
  readonly currency: "INR" | "USD";
  /** Defaults to BUY. A sell's total is the proceeds: units × price − charges. */
  readonly side?: EntrySide;
}

export interface AutocalcResult {
  /** The field the form fills, or null when too few fields are typed to derive anything. */
  readonly derived: EntryField;
  /** Display strings for the derived field; for charges, the balancing brokerage. Null when nothing is filled. */
  readonly value: string | null;
  /** A plain-language warning when the typed figures do not add up. Never paired with a value. */
  readonly warning: string | null;
}

const DECIMAL = /^\d+(\.\d+)?$/;
const tidy = (v: string) => v.replace(/[\s,₹$]/g, "");

/** Records an edit: moves `field` to the end of the edit order (oldest first). */
export function touch(order: readonly EntryField[], field: EntryField): EntryField[] {
  return [...order.filter((f) => f !== field), field];
}

/** The derived field for this edit order — the one of the four not among the three most recent edits. */
export function derivedField(order: readonly EntryField[]): EntryField {
  return fieldToDerive(order);
}

const REASONS: Readonly<Record<Exclude<DeriveResult, { ok: true }>["reason"], string | null>> = {
  NEED_THREE: null,
  ZERO_UNITS: "Units can’t be zero.",
  ZERO_PRICE: "Price per unit can’t be zero.",
  NEGATIVE: "Amounts can’t be negative.",
  CURRENCY_MISMATCH: "These figures are in different currencies.",
  DONT_ADD_UP: "Those don’t add up: units × price is more than the total. Check the price or the total.",
};

export function warningFor(reason: Exclude<DeriveResult, { ok: true }>["reason"]): string | null {
  return REASONS[reason];
}

function money(text: string, currency: Currency): Money | null {
  const t = tidy(text);
  return DECIMAL.test(t) ? Money.fromRupees(t, currency) : null;
}

function chargesSum(input: AutocalcInput, currency: Currency, withBrokerage: boolean): Money | null {
  const parts = [
    ...(withBrokerage ? [input.brokerage] : []),
    input.exchangeFees ?? "",
    input.statutoryCharges ?? "",
    input.taxWithheld ?? "",
    ...(input.otherCharges ?? []),
  ].map((p) => tidy(p));
  if (parts.every((p) => p === "")) return null;
  let sum = Money.zero(currency);
  for (const p of parts) {
    if (p === "") continue;
    if (!DECIMAL.test(p)) return null;
    sum = sum.plus(Money.fromRupees(p, currency));
  }
  return sum;
}

const SELL_DONT_ADD_UP = "Those don’t add up: the amount received is more than units × price, or charges exceed it. Check the price or the total.";

/** Derives the fourth field from the other three. Pure; safe to call on every keystroke. */
export function autocalc(input: AutocalcInput, order: readonly EntryField[]): AutocalcResult {
  const derived = derivedField(order);
  const currency = Currency.of(input.currency);
  const units = DECIMAL.test(tidy(input.units)) ? Quantity.fromString(tidy(input.units)) : null;
  const price = DECIMAL.test(tidy(input.price)) ? UnitPrice.of(tidy(input.price), currency) : null;
  const fields = {
    total: money(input.total, currency),
    units,
    price,
    charges: chargesSum(input, currency, true),
  };
  const result = deriveEntry(fields, derived, input.side ?? "BUY");
  if (!result.ok) {
    const sellMismatch = result.reason === "DONT_ADD_UP" && input.side === "SELL";
    return { derived, value: null, warning: sellMismatch ? SELL_DONT_ADD_UP : warningFor(result.reason) };
  }
  const f = result.fields;
  switch (derived) {
    case "total":
      return { derived, value: f.total.toDecimalString(), warning: null };
    case "units":
      return { derived, value: f.units.toDecimalString(), warning: null };
    case "price":
      return { derived, value: f.price.toDecimalString(), warning: null };
    case "charges": {
      const others = chargesSum(input, currency, false) ?? Money.zero(currency);
      const brokerage = f.charges.minus(others);
      if (brokerage.isNegative) return { derived, value: null, warning: REASONS.DONT_ADD_UP };
      return { derived, value: brokerage.toDecimalString(), warning: null };
    }
  }
}

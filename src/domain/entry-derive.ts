/**
 * The add-entry form's four linked fields, and the one rule that ties them:
 *
 *   total invested = units × price per unit + taxes & charges
 *
 * The owner fills any three; the fourth is derived. Which three is decided by the
 * form (the three most recently edited), not here. This module only computes.
 *
 * Exact arithmetic throughout: money in paise, units and price at the 8-decimal
 * `Quantity` scale. The single rounding point for each derived field is named:
 * total and charges round as a valuation (HALF_EVEN); price and units round to
 * their 8-decimal scale HALF_EVEN, which is finer than any published NAV.
 *
 * Mandatory fields depend on the kind: a market purchase (stock, fund, ETF,
 * digital gold, commodity) needs total and units; FD, RD, NPS, PPF and EPF do not
 * use units at all (approved 2026-12-13, round 2).
 */

import { divideRounded, Money } from "@/core/money";
import { Quantity, UnitPrice } from "@/core/numeric";

export type EntryField = "total" | "units" | "price" | "charges";

export interface EntryFields {
  readonly total: Money | null;
  readonly units: Quantity | null;
  readonly price: UnitPrice | null;
  readonly charges: Money | null;
}

export type DeriveResult =
  | { readonly ok: true; readonly derived: EntryField; readonly fields: Required<{ [K in keyof EntryFields]: NonNullable<EntryFields[K]> }> }
  | { readonly ok: false; readonly reason: "NEED_THREE" | "ZERO_UNITS" | "ZERO_PRICE" | "NEGATIVE" | "CURRENCY_MISMATCH" | "DONT_ADD_UP" };

const SCALE = 10n ** 8n;

/**
 * Derives `target` from the other three. `target` must be the one field the
 * owner did not type; the other three must be present.
 *
 * "DONT_ADD_UP" means the typed numbers are inconsistent — charges would come
 * out negative, or units × price already exceeds the total. The form shows that
 * as a warning rather than inventing a figure.
 */
/**
 * A buy pays `total = units × price + charges`; a sell receives
 * `total = units × price − charges`. The side only flips the sign of charges.
 */
export type EntrySide = "BUY" | "SELL";

export function deriveEntry(fields: EntryFields, target: EntryField, side: EntrySide = "BUY"): DeriveResult {
  const { total, units, price, charges } = fields;
  // Only the three typed fields are checked; the target's stale value is ignored.
  const given = { total, units, price, charges, [target]: null } as EntryFields;
  if ((given.total?.isNegative ?? false) || (given.charges?.isNegative ?? false)) return { ok: false, reason: "NEGATIVE" };
  if (given.units && given.units.compareTo(Quantity.ZERO) < 0) return { ok: false, reason: "NEGATIVE" };
  if (given.price && given.price.scaled < 0n) return { ok: false, reason: "NEGATIVE" };
  if (given.units?.isZero) return { ok: false, reason: "ZERO_UNITS" };
  if (given.price?.isZero) return { ok: false, reason: "ZERO_PRICE" };
  const currencies = [given.total?.currency, given.charges?.currency, given.price?.currency].filter((c) => c !== undefined);
  if (currencies.some((c) => !c.equals(currencies[0]))) return { ok: false, reason: "CURRENCY_MISMATCH" };
  switch (target) {
    case "total": {
      if (!units || !price || !charges) return { ok: false, reason: "NEED_THREE" };
      const gross = price.times(units, "HALF_EVEN");
      const t = side === "BUY" ? gross.plus(charges) : gross.minus(charges);
      if (t.isNegative) return { ok: false, reason: "DONT_ADD_UP" };
      return done("total", { total: t, units, price, charges });
    }
    case "charges": {
      if (!total || !units || !price) return { ok: false, reason: "NEED_THREE" };
      const gross = price.times(units, "HALF_EVEN");
      const c = side === "BUY" ? total.minus(gross) : gross.minus(total);
      if (c.isNegative) return { ok: false, reason: "DONT_ADD_UP" };
      return done("charges", { total, units, price, charges: c });
    }
    case "price": {
      if (!total || !units || !charges) return { ok: false, reason: "NEED_THREE" };
      if (units.isZero) return { ok: false, reason: "ZERO_UNITS" };
      const net = side === "BUY" ? total.minus(charges) : total.plus(charges);
      if (!net.isPositive) return { ok: false, reason: "DONT_ADD_UP" };
      // Owner decision 2026-12-13: a calculated price is rounded to the paisa
      // (minor unit), HALF_EVEN, so it matches what statements show.
      const minor = divideRounded(net.minor * SCALE, units.scaled, "HALF_EVEN");
      const scaled = (minor * SCALE) / total.currency.minorUnitsPerMajor;
      return done("price", { total, units, price: UnitPrice.fromScaled(scaled, total.currency), charges });
    }
    case "units": {
      if (!total || !price || !charges) return { ok: false, reason: "NEED_THREE" };
      if (price.isZero) return { ok: false, reason: "ZERO_PRICE" };
      const net = side === "BUY" ? total.minus(charges) : total.plus(charges);
      if (!net.isPositive) return { ok: false, reason: "DONT_ADD_UP" };
      const scaled = divideRounded(
        net.minor * SCALE * SCALE,
        total.currency.minorUnitsPerMajor * price.scaled,
        "HALF_EVEN",
      );
      return done("units", { total, units: Quantity.fromScaled(scaled), price, charges });
    }
  }
}

function done(derived: EntryField, fields: { total: Money; units: Quantity; price: UnitPrice; charges: Money }): DeriveResult {
  return { ok: true, derived, fields: Object.freeze(fields) };
}

/** Which field to derive, given the edit order (oldest first). Charges default to derived when nothing is typed yet. */
export function fieldToDerive(editOrder: readonly EntryField[]): EntryField {
  const lastThree = editOrder.filter((f, i) => editOrder.lastIndexOf(f) === i).slice(-3);
  const all: EntryField[] = ["charges", "price", "units", "total"];
  return all.find((f) => !lastThree.includes(f)) ?? "charges";
}

export type EntryKind =
  | "STOCK" | "MUTUAL_FUND" | "ETF" | "DIGITAL_GOLD" | "COMMODITY"
  | "FD" | "RD" | "NPS" | "PPF" | "EPF";

const MARKET: ReadonlySet<EntryKind> = new Set(["STOCK", "MUTUAL_FUND", "ETF", "DIGITAL_GOLD", "COMMODITY"]);

/** Fields the owner must supply (directly or by derivation) before the entry can be saved. */
export function requiredFields(kind: EntryKind): readonly EntryField[] {
  return MARKET.has(kind) ? ["total", "units"] : ["total"];
}

/** Whether the four-field rule applies at all. FD, RD, NPS, PPF and EPF use amount-only forms. */
export function usesUnits(kind: EntryKind): boolean {
  return MARKET.has(kind);
}

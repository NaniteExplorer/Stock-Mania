/**
 * Every label and tooltip for the Net / Gross cost and P/L figures, in one place.
 *
 * Decision D1 (owner, 2026-12-25): the before-charges figure is "Gross P/L · before
 * charges", never "Total" — "Total worth" already means Net + Long horizon on the
 * Dashboard (MEMORY.md). Changing a word here changes it everywhere.
 */

export const PL_LABELS = {
  avgAllIn: "Avg cost · all-in",
  avgAllInSr: "Average cost including charges",
  avgPrice: "Avg price · price only",
  avgPriceSr: "Average price excluding charges",
  netPl: "Net P/L · after charges",
  grossPl: "Gross P/L · before charges",
  netShort: "Net",
  grossShort: "Gross",
  chargesPaid: "Charges paid",
  taxCredit: "Tax credit — not a cost",
  breakdownUnknown: "Breakdown unknown",
  noUnitsHeld: "No units held",
  priceUnavailable: "Price unavailable",
} as const;

export const PL_TOOLTIPS = {
  avgAllIn:
    "Price plus charges you paid to buy: brokerage, STT, exchange & SEBI fees, stamp duty, GST. Tax credits like TCS are not included.",
  avgPrice: "What the units cost at the traded price, no charges.",
  net: "Market value minus all-in cost. Sell charges are not estimated.",
  gross: "Market value minus price-only cost.",
  breakdownUnknown:
    "These charges were saved as one total, so the STT inside them cannot be separated for tax.",
} as const;

/** "Charges not recorded for N buys" — the tag Net carries when any open lot is UNKNOWN. */
export function chargesNotRecordedTag(count: number): string {
  return `Charges not recorded for ${count} buy${count === 1 ? "" : "s"}`;
}

export function chargesNotRecordedTooltip(count: number): string {
  return `Charges were not recorded for ${count} buy${count === 1 ? "" : "s"}; Net may be overstated. Add them from the contract note.`;
}

/** The statute STT is barred under, by disposal date (Income-tax Act 2025 in force 1-Apr-2026). */
export function sttStatuteCitation(disposedOnIso: string): string {
  return disposedOnIso >= "2026-04-01"
    ? "Income-tax Act 2025 s.72 (formerly s.48)"
    : "Income-tax Act 1961 s.48";
}

export const STT_NOTE_CITATION = "Income-tax Act 2025 s.72; s.48 before 1-Apr-2026";

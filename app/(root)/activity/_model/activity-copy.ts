/**
 * Owner-facing copy for Activity. RULES §11.5: Wallet is read-only, so no text here asks
 * the owner to edit or change anything in Wallet; a correction is a new entry in Kosh.
 */
export const ACTIVITY_COPY = Object.freeze({
  eyebrow: "Activity",
  headline: "Every change, on record",
  lead: "What changed, when, and where it came from. Your own ledger changes can be undone for 30 days.",
  lockedLabel: "Locked · synced from Wallet",
  lockedNote: "Locked rows came from a Wallet sync. They stay read-only so every sync stays consistent. To correct one, record a correcting entry.",
  windowNote: "Undo reaches back 30 days. Older changes are kept on record, not undone.",
  clampNote: "Dates are limited to the 30-day undo window.",
  clampedNote: "Your dates fell outside the 30-day undo window and were moved inside it.",
  emptyRange: "No changes match this range and source.",
  emptySearch: "No changes match your search.",
});

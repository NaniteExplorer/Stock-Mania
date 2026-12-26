import type { AccountsAnalyticsView } from "@/app/account-analytics.usecases";
import { Currency, Money } from "@/core/money";
import type { Cadence } from "@/core/recurrence";

type RecurringView = AccountsAnalyticsView["recurring"][number];

/** What the commitment form opens with. The owner checks it before anything is saved. */
export interface CommitmentDraft {
  readonly name: string;
  readonly cadence: Cadence;
  readonly startsOn: string;
  readonly price: string;
}

/** An existing commitment, reduced to what matching needs. */
export interface TrackedCommitment {
  readonly name: string;
  readonly cadence: Cadence;
  readonly priceMinor: string | null;
}

/** 28 and 84 day plans are left out: they drift against the calendar, so a monthly date would be wrong. */
const CADENCES: readonly { cadence: Cadence; min: number; max: number }[] = [
  { cadence: "MONTHLY", min: 29, max: 35 },
  { cadence: "QUARTERLY", min: 88, max: 98 },
  { cadence: "HALF_YEARLY", min: 175, max: 190 },
  { cadence: "ANNUAL", min: 350, max: 380 },
];

/** Null when the gap is not one a commitment can have (weekly, for example). */
export function draftFrom(recurring: RecurringView): CommitmentDraft | null {
  const match = CADENCES.find(({ min, max }) => recurring.cadenceDays >= min && recurring.cadenceDays <= max);
  if (!match) return null;
  return {
    name: recurring.label.trim().slice(0, 120),
    cadence: match.cadence,
    // The latest real charge, so the next one is counted from a known date.
    startsOn: recurring.lastDate,
    price: Money.fromMinor(BigInt(recurring.typical), Currency.INR).toDecimalString(),
  };
}

/** Words on many bank lines or business names, which say nothing about who is paid. */
const GENERIC = new Set(("upi neft imps rtgs pos ach nach ecs txn ref autopay auto pay payment payments paid mandate debit credit card bank "
  + "hdfc icici axis sbi kotak yes idfc idbi okhdfcbank okicici okaxis oksbi ybl paytm razorpay billdesk payu "
  + "india indian private pvt limited ltd llp inc com www the and for from monthly annual yearly quarterly subscription plan bill").split(" "));

function nameWords(text: string): ReadonlySet<string> {
  return new Set(text.toLowerCase().split(/[^a-z]+/).filter((word) => word.length > 2 && !GENERIC.has(word)));
}

/** The words of a bank line. Its numbers change with every charge. */
const lettersOf = (text: string): string => text.toLowerCase().replace(/[^a-z]+/g, " ").trim();

/** Already recorded: same cadence, the same name or a shared telling word, and a price within 10% (or not entered). */
export function isTracked(recurring: RecurringView, draft: CommitmentDraft, commitments: readonly TrackedCommitment[]): boolean {
  const words = nameWords(recurring.label);
  const typical = BigInt(recurring.typical);
  return commitments.some((commitment) => {
    if (commitment.cadence !== draft.cadence) return false;
    // An unchanged name counts even when every word in it is generic ("SBI CARD PAYMENT").
    const sameName = lettersOf(draft.name) !== "" && lettersOf(commitment.name) === lettersOf(draft.name);
    if (!sameName && ![...nameWords(commitment.name)].some((word) => words.has(word))) return false;
    if (commitment.priceMinor === null) return true;
    const gap = BigInt(commitment.priceMinor) - typical;
    return (gap < 0n ? -gap : gap) * 10n <= typical;
  });
}

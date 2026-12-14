/**
 * Card catalog and benefit status (card-benefits.md, Phase 1; PRODUCT-REQUIREMENT.md §10).
 *
 * A catalog card is reference data from an open dataset, with its source and the date it
 * was checked. Kosh links one to a card account when the owner chooses, and works out
 * lounge status from the card's own ledger spends and the visits the owner logged.
 *
 * Kosh never claims eligibility when a condition cannot be checked. If spends before the
 * window may be missing, or the dataset's cycle is one Kosh cannot place, the answer is
 * UNKNOWN with a reason. That holds even when the visible spends already meet a gate,
 * because a refund on a day Kosh does not hold would lower the total (QA R1, 2026-12-14).
 */
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";

export type LoungeScope = "domestic" | "international";

export interface LoungeTerm {
  readonly scope: LoungeScope;
  /** Visits per cycle; "unlimited", or null when the dataset does not say. */
  readonly visits: number | "unlimited" | null;
  readonly cycle: string | null;
  readonly spendThresholdInr: number | null;
  readonly spendThresholdCycle: string | null;
  readonly via: readonly string[];
  readonly notes: string | null;
}

export interface CatalogCard {
  readonly id: string;
  readonly name: string;
  readonly issuer: string;
  readonly issuerName: string;
  readonly network: string | null;
  readonly tier: string | null;
  readonly coBrand: string | null;
  readonly status: string;
  readonly fees: {
    readonly joiningInr: number | null;
    readonly annualInr: number | null;
    readonly waiver: { readonly spendInr: number | null; readonly cycle: string | null; readonly text: string | null } | null;
    readonly forexMarkupPct: number | null;
  } | null;
  readonly rewards: { readonly currencyName: string | null; readonly baseRate: number | null; readonly perInr: number | null; readonly unitValueInr: number | null } | null;
  readonly lounges: readonly LoungeTerm[];
  readonly milestones: readonly { readonly spendInr: number | null; readonly cycle: string | null; readonly benefit: string | null }[];
  readonly fuel: { readonly pct: number | null; readonly capPerCycleInr: number | null; readonly cycle: string | null } | null;
  readonly other: readonly { readonly name: string | null; readonly description: string | null }[];
  readonly source: { readonly url: string | null; readonly retrievedOn: string | null };
  readonly effectiveFrom: string | null;
}

/** Terms checked more than this many days ago are flagged for re-verification. */
export const STALE_AFTER_DAYS = 90;

/** One spend or refund on the card, as the statements carry it. */
export interface CardSpend {
  readonly on: CalendarDate;
  /** Positive for a spend, negative for a refund. */
  readonly amount: Money;
}

/** A benefit use the owner logged, e.g. one lounge visit. */
export interface BenefitUse {
  readonly id: string;
  readonly accountId: string;
  /** "lounge:domestic" or "lounge:international". */
  readonly benefitKey: string;
  readonly usedOn: CalendarDate;
  readonly quantity: number;
  readonly note: string | null;
}

export interface Window {
  readonly from: CalendarDate;
  readonly through: CalendarDate;
  readonly label: string;
}

const QUARTER_NAMES = ["Jan–Mar", "Apr–Jun", "Jul–Sep", "Oct–Dec"] as const;

/** The calendar period of `cycle` that contains `date`, or null for a cycle Kosh cannot place. */
export function periodContaining(cycle: string | null, date: CalendarDate): Window | null {
  switch (cycle) {
    case "monthly": {
      const from = date.startOfMonth();
      return { from, through: from.endOfMonth(), label: from.toMonthKey() };
    }
    case "quarterly": {
      const q = Math.floor((date.month - 1) / 3);
      const from = CalendarDate.of(date.year, q * 3 + 1, 1);
      return { from, through: from.plusMonths(2).endOfMonth(), label: `${QUARTER_NAMES[q]} ${date.year}` };
    }
    case "annual": {
      // Issuers often count a card year from the card's anniversary, which Kosh does not
      // know; the calendar year is shown and labelled as an assumption by the caller.
      return { from: CalendarDate.of(date.year, 1, 1), through: CalendarDate.of(date.year, 12, 31), label: `${date.year}` };
    }
    default:
      return null;
  }
}

/** The period before the one containing `date`: where a "preceding quarter" spend gate is measured. */
export function previousPeriod(cycle: string | null, date: CalendarDate): Window | null {
  const current = periodContaining(cycle, date);
  return current ? periodContaining(cycle, current.from.plusDays(-1)) : null;
}

export type LoungeState = "AVAILABLE" | "SPEND_SHORT" | "USED_UP" | "UNKNOWN";

export interface LoungeStatus {
  readonly term: LoungeTerm;
  readonly state: LoungeState;
  /** The period the visit quota belongs to, or null when it cannot be placed. */
  readonly period: Window | null;
  readonly visitsAllowed: number | "unlimited" | null;
  readonly visitsUsed: number;
  readonly visitsLeft: number | "unlimited" | null;
  readonly spendWindow: Window | null;
  readonly spent: Money | null;
  readonly threshold: Money | null;
  /** How much more spend the gate needs; only when it is not met and history is complete. */
  readonly shortBy: Money | null;
  /** True when the annual quota is counted by calendar year, not the card anniversary. */
  readonly calendarYearAssumed: boolean;
  /** Plain-words explanation shown beside the status. */
  readonly reason: string;
}

const sumIn = (spends: readonly CardSpend[], window: Window, zero: Money) =>
  spends
    .filter((s) => s.on.isOnOrAfter(window.from) && s.on.isOnOrBefore(window.through))
    .reduce((total, s) => total.plus(s.amount), zero);

/**
 * Lounge status for one term.
 *
 * - The visit quota is counted in the calendar period of the term's cycle.
 * - A spend gate is measured over the preceding period of its cycle (how ICICI, Axis
 *   and HDFC word it). That reading is an assumption, so the status shows the window.
 * - `historyFrom` is the earliest day Kosh holds spends for this card. If it is after the
 *   window start and the gate is not yet met, the answer is UNKNOWN, never SPEND_SHORT.
 */
export function loungeStatus(input: {
  readonly term: LoungeTerm;
  readonly today: CalendarDate;
  readonly spends: readonly CardSpend[];
  readonly historyFrom: CalendarDate | null;
  readonly uses: readonly BenefitUse[];
  readonly zero: Money;
}): LoungeStatus {
  const { term, today, spends, historyFrom, uses, zero } = input;
  const period = periodContaining(term.cycle, today);
  const key = `lounge:${term.scope}`;
  const visitsUsed = period
    ? uses.filter((u) => u.benefitKey === key && u.usedOn.isOnOrAfter(period.from) && u.usedOn.isOnOrBefore(period.through)).reduce((n, u) => n + u.quantity, 0)
    : 0;
  const allowed = term.visits;
  const visitsLeft: number | "unlimited" | null = allowed === null ? null : allowed === "unlimited" ? "unlimited" : Math.max(0, allowed - visitsUsed);
  const base = { term, period, visitsAllowed: allowed, visitsUsed, visitsLeft, calendarYearAssumed: term.cycle === "annual" };

  if (!period || allowed === null) {
    return { ...base, state: "UNKNOWN", spendWindow: null, spent: null, threshold: null, shortBy: null, reason: "The catalog does not give this card's visit count or cycle in a form Kosh can track." };
  }

  let spendWindow: Window | null = null;
  let spent: Money | null = null;
  let threshold: Money | null = null;
  let shortBy: Money | null = null;
  if (term.spendThresholdInr !== null && term.spendThresholdInr > 0) {
    threshold = Money.fromRupees(term.spendThresholdInr, zero.currency);
    spendWindow = previousPeriod(term.spendThresholdCycle, today);
    if (!spendWindow) {
      return { ...base, state: "UNKNOWN", spendWindow, spent, threshold, shortBy, reason: `Needs ${threshold.toString()} of spend, measured in a way Kosh cannot place.` };
    }
    spent = sumIn(spends, spendWindow, zero);
    const partial = historyFrom === null || historyFrom.isAfter(spendWindow.from);
    if (partial) {
      return { ...base, state: "UNKNOWN", spendWindow, spent, threshold, shortBy, reason: `Kosh holds ${spent.toString()} of spend for ${spendWindow.label}, but not every day of it, so it cannot tell whether the ${threshold.toString()} gate was met.` };
    }
    if (spent.isLessThan(threshold)) {
      shortBy = threshold.minus(spent);
      return { ...base, state: "SPEND_SHORT", spendWindow, spent, threshold, shortBy, reason: `Locked: ${spent.toString()} spent in ${spendWindow.label}; the gate is ${threshold.toString()}.` };
    }
  }

  if (visitsLeft === 0) {
    return { ...base, state: "USED_UP", spendWindow, spent, threshold, shortBy, reason: `All ${allowed} visits for ${period.label} are logged.` };
  }
  const gate = threshold && spendWindow ? ` Spend gate met: ${spent!.toString()} in ${spendWindow.label}.` : "";
  return { ...base, state: "AVAILABLE", spendWindow, spent, threshold, shortBy, reason: `${visitsLeft === "unlimited" ? "Unlimited visits" : `${visitsLeft} of ${allowed} visits left`} for ${period.label}.${gate}` };
}

/** Days since the catalog's source was checked, or null when it has no date. */
export function ageInDays(retrievedOn: string | null, today: CalendarDate): number | null {
  if (!retrievedOn) return null;
  try {
    return CalendarDate.parse(retrievedOn).daysUntil(today);
  } catch {
    return null;
  }
}

/** Card links and benefit-use log (class B owner data). */
export interface CardBenefitReader {
  linksFor(userId: { value: string }, accountIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  usesFor(userId: { value: string }, accountId: string, since: CalendarDate): Promise<readonly BenefitUse[]>;
}

export interface CardBenefitWriter {
  link(userId: { value: string }, accountId: string, productId: string): Promise<void>;
  unlink(userId: { value: string }, accountId: string): Promise<void>;
  logUse(userId: { value: string }, use: Omit<BenefitUse, "id">): Promise<void>;
  removeUse(userId: { value: string }, useId: string): Promise<void>;
}

export const BENEFIT_KEYS = ["lounge:domestic", "lounge:international"] as const;

const SUGGEST_STOPWORDS = new Set(["bank", "credit", "card", "cc", "the", "and", "of", "india", "ltd"]);
const tokensOf = (text: string) =>
  text.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !SUGGEST_STOPWORDS.has(t));

/** Edit distance with an early cap, for typos like "Saphiro" for "Sapphiro". */
function within(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length]! <= max;
}

const tokenMatches = (want: string, have: string) =>
  want === have || (want.length >= 5 && have.length >= 5 && within(want, have, 2));

/**
 * A best guess at which catalog card an account is, from its own name and institution.
 * Only a suggestion for the picker and the card face: benefits still need the owner to
 * confirm the match. Every name token must be found in the product (issuer tokens may
 * come from the institution instead); ties go to the product with the fewest extra
 * tokens, so "Flipkart Axis" picks the base card over "Super Elite". Null when nothing
 * fits all tokens or two products fit equally well.
 */
export function suggestCatalogCard<T extends { id: string; name: string; issuerName: string; status?: string }>(
  cards: readonly T[],
  accountName: string,
  institution: string | null,
): T | null {
  const wanted = tokensOf(accountName);
  const institutionTokens0 = tokensOf(institution ?? "");
  // One bare word ("Platinum") with no institution to narrow it is too weak a signal.
  if (wanted.length === 0 || (wanted.length === 1 && institutionTokens0.length === 0)) return null;
  const institutionTokens = institutionTokens0;
  let best: { card: T; extra: number } | null = null;
  let tied = false;
  for (const card of cards) {
    const productTokens = tokensOf(`${card.name} ${card.issuerName}`);
    if (institutionTokens.length > 0 && !institutionTokens.some((t) => productTokens.some((p) => tokenMatches(t, p)))) continue;
    if (!wanted.every((w) => productTokens.some((p) => tokenMatches(w, p)))) continue;
    const extra = productTokens.filter((p) => !wanted.some((w) => tokenMatches(w, p)) && !institutionTokens.includes(p)).length
      + (card.status && card.status !== "active" ? 0.5 : 0);
    if (!best || extra < best.extra) {
      best = { card, extra };
      tied = false;
    } else if (extra === best.extra) tied = true;
  }
  return best && !tied ? best.card : null;
}

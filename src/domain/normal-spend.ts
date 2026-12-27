/**
 * Normal (everyday) spend per salary cycle, and the spend breakdown
 * (`lifetime-money-journal.md`, Amendment 2026-12-27, D-NS1..D-NS5).
 *
 *   normal = book NW the day before the salary
 *          + earned money in (journal)        — interest and not-earned money left out
 *          + investment income (ledger)        — interest, dividends, realised gains
 *          + other book changes (ledger)       — opening balances, adjustments, payroll-funded
 *          − major spends (journal)
 *          − book NW at the cycle end
 *
 * Owner-approved read-only exception to D-MJ11 (D-NS1): book net worth and journal
 * figures meet here, for this one figure, and nowhere else. Pure: no I/O, bigint
 * minor units, INR only. Signed, never clamped.
 */
import { Money } from "@/core/money";
import type { CalendarDate } from "@/core/time";
import { Count, Days } from "@/core/units";
import { CATEGORY_LABELS, JOURNAL_CURRENCY, NOT_EARNED, effectiveNet, type JournalCategory, type MoneyJournalEntry } from "./money-journal";
import type { SalaryCycle } from "./salary-cycles";

/** A book figure that is either known or unknown with its reason (never a silent zero). */
export type BookFigure =
  | { readonly kind: "known"; readonly value: Money }
  | { readonly kind: "unknown"; readonly reason: string };

/* ─── Which spends count as major (D-NS2, D-NS3) ──────────────────── */

export const NORMAL_TAG = "normal";
export const MAJOR_TAG = "major";
/**
 * D-NS6: money from family for a specific purchase is not the owner's to claim. A spend tagged
 * #family-funded is left out of normal spend, major spends and the pie, and listed as "paid by
 * family". A money-in entry with the tag is not counted as money received either, so logging
 * both sides of the same gift cancels exactly.
 */
export const FUNDED_TAG = "family-funded";
/**
 * D-NS7: money lent to someone and paid back. A money-out entry tagged #lent is taken out of
 * normal spend (it is not spending) and kept out of the pie; a money-in entry tagged #lent is the
 * loan coming back: added to money in so the formula balances, but never counted as earnings.
 */
export const LENT_TAG = "lent";
export type SpendTreatment = "NORMAL" | "MAJOR" | "NEUTRAL" | "FUNDED" | "LENT";

/** Categories that count as normal spend unless tagged `#major` (owner default, D-NS2). */
const NORMAL_BY_DEFAULT: ReadonlySet<JournalCategory> = new Set<JournalCategory>(["FAMILY_SUPPORT"]);

export interface Treatment { readonly treatment: SpendTreatment; readonly reason: string }

/**
 * How one journal spend enters the formula. Neutral spends leave book net worth unchanged
 * (the money became an asset or paid down a ledger loan), so they are neither subtracted
 * nor part of normal spend, whatever the tag says.
 */
const NO_ASSETS: ReadonlySet<string> = new Set();

/** `carriedAssets`: asset accounts whose purchase is linked in the ledger, so book net worth holds them. */
export function treatmentOf(entry: MoneyJournalEntry, hasLedgerLoans: boolean, carriedAssets: ReadonlySet<string> = NO_ASSETS): Treatment {
  if (entry.physicalAssetId !== null && carriedAssets.has(entry.physicalAssetId)) return { treatment: "NEUTRAL", reason: "Linked to an asset you hold, so your book net worth did not drop." };
  if (entry.category === "LOAN_REPAYMENT_LUMP" && hasLedgerLoans) return { treatment: "NEUTRAL", reason: "Pays down a loan in your accounts, so your book net worth did not drop." };
  if (entry.tags.includes(LENT_TAG)) return { treatment: "LENT", reason: "Tagged #lent: money lent out, not spent. Its return is tagged #lent too." };
  if (entry.tags.includes(FUNDED_TAG)) return { treatment: "FUNDED", reason: "Tagged #family-funded: paid with money from family, so not your spend." };
  if (entry.tags.includes(NORMAL_TAG)) return { treatment: "NORMAL", reason: "Tagged #normal." };
  if (entry.tags.includes(MAJOR_TAG)) return { treatment: "MAJOR", reason: "Tagged #major." };
  if (NORMAL_BY_DEFAULT.has(entry.category)) return { treatment: "NORMAL", reason: `${CATEGORY_LABELS[entry.category]} counts as normal spend. Tag it #major to change that.` };
  return { treatment: "MAJOR", reason: `${CATEGORY_LABELS[entry.category]} counts as a major spend. Tag it #normal to change that.` };
}

/** Earned money in: salary, bonus, freelance, gifts… Interest comes from the ledger instead; not-earned money moves value you already had. */
export function isEarnedIn(entry: MoneyJournalEntry): boolean {
  return entry.direction === "IN" && entry.category !== "INTEREST_DIVIDEND" && !NOT_EARNED.has(entry.category) && !entry.tags.includes(FUNDED_TAG) && !entry.tags.includes(LENT_TAG);
}

/* ─── Ledger inputs ──────────────────────────────────────────────── */

/** One day of ledger movement that changes book net worth without being spending. Positive raises net worth. */
export interface BookChangeDay {
  readonly on: CalendarDate;
  /** Interest, dividends and realised gains credited to income accounts. */
  readonly investmentIncome: Money;
  /** Equity-funded changes: opening balances, valuation changes, payroll-funded retirement money. */
  readonly otherBookChanges: Money;
  /**
   * D-NS9: Wallet "HouseHold" money, kept apart by the owner: household money received minus
   * household spending (signed, as it moved net worth). Optional; absent means zero.
   */
  readonly household?: Money;
}

/** Port: owner-scoped, read-only ledger aggregate (adapter: `src/infra/money-journal-readers.ts`). */
export interface NormalSpendLedgerReader {
  bookChanges(userId: { readonly value: string }, from: CalendarDate, to: CalendarDate): Promise<{ readonly days: readonly BookChangeDay[]; readonly hasLoans: boolean; readonly carriedAssets: ReadonlySet<string> }>;
}

/* ─── The figure ─────────────────────────────────────────────────── */

export interface NormalSpendParts {
  readonly nwBefore: Money;
  readonly earned: Money;
  readonly investmentIncome: Money;
  readonly otherBookChanges: Money;
  readonly majorSpends: Money;
  /** #lent money out in range (subtracted) and #lent repayments in range (added). */
  readonly lentOut: Money;
  readonly lentBack: Money;
  /** D-NS9: household money received minus household spending (net-worth effect), added back so neither counts. */
  readonly household: Money;
  readonly nwEnd: Money;
}

export type NormalSpend =
  | { readonly kind: "known"; readonly value: Money; readonly perDay: Money; readonly negative: boolean; readonly parts: NormalSpendParts }
  | { readonly kind: "unknown"; readonly reason: string };

export const NORMAL_SPEND_REASONS = Object.freeze({
  ledger: "Your accounts could not be read just now, so normal spend is unavailable. Journal figures are unaffected.",
});

const zero = () => Money.zero(JOURNAL_CURRENCY);
const sum = (values: readonly Money[]) => values.reduce((t, v) => t.plus(v), zero());

export interface NormalSpendInput {
  readonly cycle: Pick<SalaryCycle, "start" | "end" | "days" | "entries">;
  /** Book NW at the end of the day before the salary. */
  readonly nwBefore: BookFigure;
  /** Book NW at the end of the cycle's last day (today for the open cycle). */
  readonly nwEnd: BookFigure;
  /** Ledger days inside [start, end]; null when the ledger could not be read. */
  readonly bookChanges: readonly BookChangeDay[] | null;
  readonly hasLedgerLoans: boolean;
  readonly carriedAssets?: ReadonlySet<string>;
}

/** D-NS1. Unknown whenever an input is unknown — the reason is the input's own. */
export function normalSpend(input: NormalSpendInput): NormalSpend {
  const { cycle } = input;
  if (input.nwBefore.kind === "unknown") return { kind: "unknown", reason: input.nwBefore.reason };
  if (input.nwEnd.kind === "unknown") return { kind: "unknown", reason: input.nwEnd.reason };
  if (input.bookChanges === null) return { kind: "unknown", reason: NORMAL_SPEND_REASONS.ledger };
  const inside = input.bookChanges.filter((d) => !d.on.isBefore(cycle.start) && !d.on.isAfter(cycle.end));
  const parts: NormalSpendParts = {
    nwBefore: input.nwBefore.value,
    earned: sum(cycle.entries.filter(isEarnedIn).map(effectiveNet)),
    investmentIncome: sum(inside.map((d) => d.investmentIncome)),
    otherBookChanges: sum(inside.map((d) => d.otherBookChanges)),
    majorSpends: sum(cycle.entries.filter((e) => e.direction === "OUT" && treatmentOf(e, input.hasLedgerLoans, input.carriedAssets).treatment === "MAJOR").map((e) => e.gross)),
    lentOut: sum(cycle.entries.filter((e) => e.direction === "OUT" && e.tags.includes(LENT_TAG)).map((e) => e.gross)),
    lentBack: sum(cycle.entries.filter((e) => e.direction === "IN" && e.tags.includes(LENT_TAG)).map(effectiveNet)),
    household: sum(inside.map((d) => d.household ?? Money.zero(JOURNAL_CURRENCY))),
    nwEnd: input.nwEnd.value,
  };
  const value = parts.nwBefore.plus(parts.earned).plus(parts.investmentIncome).plus(parts.otherBookChanges).plus(parts.lentBack).plus(parts.household).minus(parts.majorSpends).minus(parts.lentOut).minus(parts.nwEnd);
  const days = Math.max(cycle.days, 1);
  return Object.freeze({ kind: "known", value, perDay: value.dividedBy(days, "HALF_UP"), negative: value.isNegative, parts: Object.freeze(parts) });
}

/* ─── Spend breakdown (the pie, D-NS4) ───────────────────────────── */

export const SPEND_GROUPS = [
  { key: "NORMAL", label: "Normal spend" },
  { key: "GADGETS", label: "Gadgets & electronics" },
  { key: "LIFESTYLE", label: "Travel & lifestyle" },
  { key: "HEALTH", label: "Health & medical" },
  { key: "EDUCATION", label: "Education" },
  { key: "FAMILY", label: "Family support" },
  { key: "ASSETS", label: "Home, vehicle & gold" },
  { key: "TAX_LOANS", label: "Tax & loans" },
] as const;
export type SpendGroupKey = (typeof SPEND_GROUPS)[number]["key"];

const GROUP_OF: Readonly<Record<string, SpendGroupKey>> = {
  GADGET_ELECTRONICS: "GADGETS",
  TRAVEL: "LIFESTYLE", FURNITURE_APPLIANCE: "LIFESTYLE", WEDDING_EVENT: "LIFESTYLE", GIFT_GIVEN: "LIFESTYLE", OTHER_OUT: "LIFESTYLE",
  HEALTH_FITNESS: "HEALTH", MEDICAL: "HEALTH",
  EDUCATION: "EDUCATION",
  FAMILY_SUPPORT: "FAMILY",
  PROPERTY_HOME: "ASSETS", JEWELLERY_GOLD: "ASSETS", VEHICLE: "ASSETS",
  TAX_PAID: "TAX_LOANS", LOAN_REPAYMENT_LUMP: "TAX_LOANS",
};

export interface SpendSlice { readonly key: SpendGroupKey; readonly label: string; readonly amount: Money; readonly count: Count }

export interface SpendBreakdown {
  /** Largest first; zero slices dropped. Sums exactly to `total`. */
  readonly slices: readonly SpendSlice[];
  readonly total: Money;
  /** True when the range's normal spend was unknown or negative: the pie then holds major spends only. */
  readonly normalLeftOut: boolean;
  /** Neutral spends in range (became assets or repaid a ledger loan): not spending, not in the pie. */
  readonly neutral: Money;
  /** Spends tagged #family-funded in range: paid by family, not in the pie. */
  readonly funded: Money;
  /** #lent: money lent out and paid back in range, and the gap still out. Not in the pie. */
  readonly lentOut: Money;
  readonly lentBack: Money;
  readonly days: Days;
}

const inside = (d: CalendarDate, from: CalendarDate, to: CalendarDate) => !d.isBefore(from) && !d.isAfter(to);
const daysBetween = (from: CalendarDate, to: CalendarDate) => {
  let n = 1;
  for (let d = from; d.isBefore(to); d = d.plusDays(1)) n += 1;
  return n;
};

export interface RangeSpendInput {
  readonly from: CalendarDate;
  readonly to: CalendarDate;
  /** All live journal entries; only those dated inside [from, to] are used. */
  readonly entries: readonly MoneyJournalEntry[];
  /** Book NW at the end of the day before `from`. */
  readonly nwBefore: BookFigure;
  /** Book NW at the end of `to`. */
  readonly nwEnd: BookFigure;
  readonly bookChanges: readonly BookChangeDay[] | null;
  readonly hasLedgerLoans: boolean;
  readonly carriedAssets?: ReadonlySet<string>;
}

/**
 * D-NS5 (Amendment 2026-12-27b): normal spend over any date range, read from book net worth
 * at the two ends. The same formula as a cycle: money received and spent inside the range
 * cancels in net worth, so unlogged money that came in and went out adds nothing.
 */
export function rangeSpend(input: RangeSpendInput): NormalSpend {
  const entries = input.entries.filter((e) => inside(e.occurredOn, input.from, input.to));
  return normalSpend({
    cycle: { start: input.from, end: input.to, days: daysBetween(input.from, input.to), entries },
    nwBefore: input.nwBefore, nwEnd: input.nwEnd, bookChanges: input.bookChanges,
    hasLedgerLoans: input.hasLedgerLoans, carriedAssets: input.carriedAssets,
  });
}

/** The pie for one range: its normal spend (when known and not negative) plus its major spends by group. */
export function spendBreakdown(input: RangeSpendInput, normal: NormalSpend): SpendBreakdown {
  const carried = input.carriedAssets ?? NO_ASSETS;
  const totals = new Map<SpendGroupKey, { minor: bigint; count: number }>();
  const add = (key: SpendGroupKey, minor: bigint) => {
    const cur = totals.get(key) ?? { minor: 0n, count: 0 };
    totals.set(key, { minor: cur.minor + minor, count: cur.count + 1 });
  };
  const usable = normal.kind === "known" && !normal.negative;
  if (usable) add("NORMAL", normal.value.minor);
  let neutral = 0n;
  let funded = 0n;
  let lentOut = 0n;
  let lentBack = 0n;
  for (const e of input.entries) {
    if (!inside(e.occurredOn, input.from, input.to)) continue;
    if (e.direction === "IN") { if (e.tags.includes(LENT_TAG)) lentBack += effectiveNet(e).minor; continue; }
    const t = treatmentOf(e, input.hasLedgerLoans, carried).treatment;
    if (t === "NEUTRAL") neutral += e.gross.minor;
    else if (t === "FUNDED") funded += e.gross.minor;
    else if (t === "LENT") lentOut += e.gross.minor;
    else if (t === "MAJOR") add(GROUP_OF[e.category] ?? "LIFESTYLE", e.gross.minor);
    // NORMAL spends are already inside the Normal slice (book net worth fell by them).
  }
  const label = new Map<string, string>(SPEND_GROUPS.map((g) => [g.key, g.label]));
  const slices: SpendSlice[] = [...totals.entries()]
    .filter(([, v]) => v.minor > 0n)
    .map(([key, v]) => Object.freeze({ key, label: label.get(key)!, amount: Money.fromMinor(v.minor, JOURNAL_CURRENCY), count: Count(v.count) }))
    .sort((a, b) => b.amount.compareTo(a.amount) || a.key.localeCompare(b.key));
  return Object.freeze({
    slices: Object.freeze(slices),
    total: sum(slices.map((s) => s.amount)),
    normalLeftOut: !usable,
    neutral: Money.fromMinor(neutral, JOURNAL_CURRENCY),
    funded: Money.fromMinor(funded, JOURNAL_CURRENCY),
    lentOut: Money.fromMinor(lentOut, JOURNAL_CURRENCY),
    lentBack: Money.fromMinor(lentBack, JOURNAL_CURRENCY),
    days: Days(daysBetween(input.from, input.to)),
  });
}

export interface RunningPoint { readonly key: string; readonly end: CalendarDate; readonly total: Money }

/**
 * Running total of normal spend, oldest → newest. Cycles are back to back, so the sum of
 * their figures equals the range figure from the first start to each end (net worth
 * telescopes): a negative cycle and the spike after it cancel here. The line covers the
 * unbroken run of known cycles that ends with the newest; an unknown cycle ends it.
 */
export function runningTotal(rows: readonly { readonly cycle: Pick<SalaryCycle, "key" | "end">; readonly normal: NormalSpend }[]): readonly RunningPoint[] {
  const run: { key: string; end: CalendarDate; value: Money }[] = [];
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const n = rows[i].normal;
    if (n.kind !== "known") break;
    run.unshift({ key: rows[i].cycle.key, end: rows[i].cycle.end, value: n.value });
  }
  let total = zero();
  return Object.freeze(run.map((r) => { total = total.plus(r.value); return Object.freeze({ key: r.key, end: r.end, total }); }));
}

/** Average of the known, non-negative normal spend of closed cycles (the open one is still running). */
export function averageNormal(rows: readonly { readonly open: boolean; readonly normal: NormalSpend; readonly days: number }[]): { perCycle: Money; perDay: Money; cycles: Count } | null {
  const usable = rows.filter((r) => !r.open && r.normal.kind === "known" && !r.normal.negative);
  if (usable.length === 0) return null;
  const total = sum(usable.map((r) => (r.normal.kind === "known" ? r.normal.value : zero())));
  const days = usable.reduce((d, r) => d + Math.max(r.days, 1), 0);
  return { perCycle: total.dividedBy(usable.length, "HALF_UP"), perDay: total.dividedBy(days, "HALF_UP"), cycles: Count(usable.length) };
}

/**
 * The lifetime money journal: the owner's own record of major money in and
 * major spends, kept **beside** the ledger and never in it
 * (`_architecture/requirements/lifetime-money-journal.md`, D-MJ1..D-MJ5).
 *
 * - It never posts and is never read by net worth, standing, ratings or
 *   projections. `tests/money-journal-isolation.spec.ts` holds that line.
 * - Journal totals are never summed with ledger totals (D-MJ2).
 * - The financial year is always derived with `FinancialYear` and never stored.
 * - A year with no entries is **unrecorded**, not a zero year.
 * - A ledger match is a *hint*, never a merge (D-MJ5).
 */

import { DomainError, type UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import { FinancialYear, type CalendarDate } from "@/core/time";
import { Count, Days } from "@/core/units";

/* ─── Categories (D-MJ4) ─────────────────────────────────────────── */

export const IN_CATEGORIES = [
  "SALARY", "BONUS", "VARIABLE_PAY", "ARREARS", "LEAVE_ENCASHMENT", "ESOP_RSU_SALE", "JOINING_RETENTION_BONUS",
  "FREELANCE", "GRATUITY", "PF_WITHDRAWAL", "REFUND_REIMBURSEMENT", "GIFT", "INTEREST_DIVIDEND", "ASSET_SALE", "OTHER_IN",
] as const;
export const OUT_CATEGORIES = [
  "GADGET_ELECTRONICS", "EDUCATION", "HEALTH_FITNESS", "TRAVEL", "VEHICLE", "PROPERTY_HOME", "FURNITURE_APPLIANCE",
  "JEWELLERY_GOLD", "WEDDING_EVENT", "MEDICAL", "GIFT_GIVEN", "LOAN_REPAYMENT_LUMP", "TAX_PAID", "FAMILY_SUPPORT", "OTHER_OUT",
] as const;

export type JournalDirection = "IN" | "OUT";
export type InCategory = (typeof IN_CATEGORIES)[number];
export type OutCategory = (typeof OUT_CATEGORIES)[number];
export type JournalCategory = InCategory | OutCategory;
export const JOURNAL_CATEGORIES: readonly JournalCategory[] = Object.freeze([...IN_CATEGORIES, ...OUT_CATEGORIES]);

/** Money that came in but was not earned: it returns, converts or withdraws value the owner already had. */
export const NOT_EARNED: ReadonlySet<JournalCategory> = new Set<JournalCategory>(["REFUND_REIMBURSEMENT", "ASSET_SALE", "PF_WITHDRAWAL"]);

export const CATEGORY_LABELS: Readonly<Record<JournalCategory, string>> = Object.freeze({
  SALARY: "Salary", BONUS: "Bonus", VARIABLE_PAY: "Variable pay", ARREARS: "Arrears", LEAVE_ENCASHMENT: "Leave encashment",
  ESOP_RSU_SALE: "ESOP / RSU sale", JOINING_RETENTION_BONUS: "Joining / retention bonus", FREELANCE: "Freelance",
  GRATUITY: "Gratuity", PF_WITHDRAWAL: "PF withdrawal", REFUND_REIMBURSEMENT: "Refund / reimbursement", GIFT: "Gift received",
  INTEREST_DIVIDEND: "Interest / dividend", ASSET_SALE: "Asset sale", OTHER_IN: "Other money in",
  GADGET_ELECTRONICS: "Gadgets & electronics", EDUCATION: "Education", HEALTH_FITNESS: "Health & fitness", TRAVEL: "Travel",
  VEHICLE: "Vehicle", PROPERTY_HOME: "Property & home", FURNITURE_APPLIANCE: "Furniture & appliances",
  JEWELLERY_GOLD: "Jewellery & gold", WEDDING_EVENT: "Wedding & events", MEDICAL: "Medical", GIFT_GIVEN: "Gift given",
  LOAN_REPAYMENT_LUMP: "Lump-sum loan repayment", TAX_PAID: "Tax paid", FAMILY_SUPPORT: "Family support", OTHER_OUT: "Other major spend",
});

const IN_SET: ReadonlySet<string> = new Set(IN_CATEGORIES);
const OUT_SET: ReadonlySet<string> = new Set(OUT_CATEGORIES);

export function isJournalCategory(value: string): value is JournalCategory {
  return IN_SET.has(value) || OUT_SET.has(value);
}

export function directionOf(category: JournalCategory): JournalDirection {
  return IN_SET.has(category) ? "IN" : "OUT";
}

/* ─── The entry ──────────────────────────────────────────────────── */

export const JOURNAL_LIMITS = Object.freeze({ title: Count(120), counterparty: Count(120), note: Count(1000), tag: Count(32), tags: Count(10) });
/** INR only for now (D-MJ3); the table's CHECK says the same. */
export const JOURNAL_CURRENCY = Currency.INR;

/* ─── For whom (D-MJ6, D-MJ7) — an attribute, not a category ──────── */

export const FOR_WHOM = ["SELF", "FAMILY"] as const;
export type ForWhom = (typeof FOR_WHOM)[number];
/**
 * Mirrors `RELATIONS` / `RELATION_LABELS` in `src/domain/family-held.ts`. Copied, not imported:
 * the family register is an import-graph island (`tests/family-held-isolation.spec.ts`).
 * `tests/salary-cycles.spec.ts` asserts the two lists and labels stay identical.
 */
export const BENEFICIARY_RELATIONS = ["SPOUSE", "CHILD", "PARENT", "SIBLING", "GRANDPARENT", "GRANDCHILD", "PARENT_IN_LAW", "SIBLING_SPOUSE", "OTHER_RELATIVE", "NON_RELATIVE"] as const;
export type BeneficiaryRelation = (typeof BENEFICIARY_RELATIONS)[number];
type Relation = BeneficiaryRelation;
export const BENEFICIARY_RELATION_LABELS: Readonly<Record<Relation, string>> = Object.freeze({
  SPOUSE: "Spouse", CHILD: "Child", PARENT: "Parent", SIBLING: "Sibling", GRANDPARENT: "Grandparent", GRANDCHILD: "Grandchild",
  PARENT_IN_LAW: "Parent-in-law", SIBLING_SPOUSE: "Sibling's spouse", OTHER_RELATIVE: "Other relative", NON_RELATIVE: "Not a relative",
});
export const BENEFICIARY_NAME_MAX = Count(60);

export function isBeneficiaryRelation(value: string): value is Relation {
  return (BENEFICIARY_RELATIONS as readonly string[]).includes(value);
}

export function relationLabel(relation: Relation): string {
  return BENEFICIARY_RELATION_LABELS[relation];
}

export interface JournalEntryInput {
  readonly occurredOn: CalendarDate;
  readonly direction: JournalDirection;
  readonly category: JournalCategory;
  readonly title: string;
  readonly counterparty: string | null;
  readonly note: string | null;
  /** What was paid or received before deductions. Never negative. */
  readonly gross: Money;
  readonly tds: Money | null;
  readonly otherDeductions: Money | null;
  /** As the owner stated it; null means "derive it". */
  readonly net: Money | null;
  readonly tags: readonly string[];
  readonly postingId: string | null;
  readonly incomeStreamId: string | null;
  readonly physicalAssetId: string | null;
  /** For whom the money went (or came). Absent reads as SELF (rows before migration 0053). */
  readonly forWhom?: ForWhom;
  /** FAMILY only: trimmed, 1–60 characters. */
  readonly beneficiaryName?: string | null;
  /** FAMILY only: one of the family register's `RELATIONS`. */
  readonly beneficiaryRelation?: Relation | null;
}

export interface MoneyJournalEntry extends JournalEntryInput {
  readonly id: string;
}

const refuse = (message: string): never => {
  throw new DomainError("MONEY_JOURNAL_REFUSED", message);
};

function text(value: string | null, label: string, max: number, required: boolean): string | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return required ? refuse(`${label} is required.`) : null;
  if (trimmed.length > max) refuse(`${label} is at most ${max} characters.`);
  return trimmed;
}

/** For-whom fields of an entry, defaulting old rows to SELF. */
export function forWhomOf(entry: Pick<JournalEntryInput, "forWhom" | "beneficiaryName" | "beneficiaryRelation">): {
  forWhom: ForWhom; beneficiaryName: string | null; beneficiaryRelation: Relation | null;
} {
  return { forWhom: entry.forWhom ?? "SELF", beneficiaryName: entry.beneficiaryName ?? null, beneficiaryRelation: entry.beneficiaryRelation ?? null };
}

/**
 * P12-AC2: SELF ⇒ no name and no relation; FAMILY ⇒ a non-blank name (≤ 60) and a relation
 * from the register's list. Refuses with a field-named message.
 */
export function validateForWhom(entry: Pick<JournalEntryInput, "forWhom" | "beneficiaryName" | "beneficiaryRelation">): {
  forWhom: ForWhom; beneficiaryName: string | null; beneficiaryRelation: Relation | null;
} {
  const f = forWhomOf(entry);
  if (f.forWhom !== "SELF" && f.forWhom !== "FAMILY") refuse("For whom must be Self or Family.");
  const name = f.beneficiaryName?.trim() ?? "";
  if (f.forWhom === "SELF") {
    if (name || f.beneficiaryRelation !== null) refuse("Beneficiary: a Self entry has no family member name or relation.");
    return { forWhom: "SELF", beneficiaryName: null, beneficiaryRelation: null };
  }
  if (!name) refuse("Beneficiary name is required for a family entry.");
  if (name.length > BENEFICIARY_NAME_MAX) refuse(`Beneficiary name is at most ${BENEFICIARY_NAME_MAX} characters.`);
  if (f.beneficiaryRelation === null || !isBeneficiaryRelation(f.beneficiaryRelation)) refuse("Relation is required for a family entry.");
  return { forWhom: "FAMILY", beneficiaryName: name, beneficiaryRelation: f.beneficiaryRelation };
}

/** P12-AC4: one person = (case-folded trimmed name, relation). Null for SELF. */
export function beneficiaryKey(entry: Pick<JournalEntryInput, "forWhom" | "beneficiaryName" | "beneficiaryRelation">): string | null {
  const f = forWhomOf(entry);
  if (f.forWhom !== "FAMILY" || !f.beneficiaryName || !f.beneficiaryRelation) return null;
  return `${f.beneficiaryName.trim().toLocaleLowerCase("en-IN")}|${f.beneficiaryRelation}`;
}

function amount(value: Money | null, label: string): Money | null {
  if (value === null) return null;
  if (!value.currency.equals(JOURNAL_CURRENCY)) refuse(`${label} must be in INR; the journal records rupees only for now.`);
  if (value.isNegative) refuse(`${label} cannot be negative.`);
  return value;
}

/** Trimmed, lower-cased, de-duplicated, in the order given. */
export function normaliseTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim().toLowerCase();
    if (!tag) continue;
    if (tag.length > JOURNAL_LIMITS.tag) refuse(`A tag is at most ${JOURNAL_LIMITS.tag} characters.`);
    if (!out.includes(tag)) out.push(tag);
  }
  if (out.length > JOURNAL_LIMITS.tags) refuse(`At most ${JOURNAL_LIMITS.tags} tags.`);
  return out;
}

/**
 * Judges and normalises an entry. Refuses (DomainError): a category of the other
 * direction, a non-INR or negative amount, deductions above gross, deductions on
 * a spend, two ledger links, an income-stream link on a spend, a future date.
 */
export function validateJournalEntry(input: JournalEntryInput, today: CalendarDate): JournalEntryInput {
  if (input.direction !== "IN" && input.direction !== "OUT") refuse("Direction must be money in or money out.");
  if (!isJournalCategory(input.category)) refuse(`Unknown category ${String(input.category)}.`);
  if (directionOf(input.category) !== input.direction) {
    refuse(`${CATEGORY_LABELS[input.category]} is a ${directionOf(input.category) === "IN" ? "money-in" : "money-out"} category.`);
  }
  if (input.occurredOn.isAfter(today)) refuse("The journal records what already happened; the date is in the future.");
  const gross = amount(input.gross, "Amount")!;
  const tds = amount(input.tds, "TDS");
  const otherDeductions = amount(input.otherDeductions, "Other deductions");
  const net = amount(input.net, "In-hand amount");
  if (input.direction === "OUT" && (tds !== null || otherDeductions !== null || net !== null)) {
    refuse("Deductions and an in-hand amount apply to money in only.");
  }
  const deducted = (tds?.minor ?? 0n) + (otherDeductions?.minor ?? 0n);
  if (deducted > gross.minor) refuse("Deductions cannot exceed the gross amount.");
  if (net !== null && net.isGreaterThan(gross)) refuse("The in-hand amount cannot exceed the gross amount.");
  const whom = validateForWhom(input);
  const postingId = text(input.postingId, "Posting", 64, false);
  const incomeStreamId = text(input.incomeStreamId, "Income stream", 64, false);
  if (postingId !== null && incomeStreamId !== null) refuse("Link a ledger posting or an income stream, not both.");
  if (incomeStreamId !== null && input.direction !== "IN") refuse("Only money in can be linked to an income stream.");
  return Object.freeze({
    occurredOn: input.occurredOn,
    direction: input.direction,
    category: input.category,
    title: text(input.title, "Title", JOURNAL_LIMITS.title, true)!,
    counterparty: text(input.counterparty, "Counterparty", JOURNAL_LIMITS.counterparty, false),
    note: text(input.note, "Note", JOURNAL_LIMITS.note, false),
    gross, tds, otherDeductions, net,
    tags: Object.freeze(normaliseTags(input.tags)),
    postingId, incomeStreamId,
    physicalAssetId: text(input.physicalAssetId, "Physical asset", 64, false),
    ...whom,
  });
}

/* ─── Amounts ────────────────────────────────────────────────────── */

export function deductionsOf(entry: JournalEntryInput): Money {
  return Money.fromMinor((entry.tds?.minor ?? 0n) + (entry.otherDeductions?.minor ?? 0n), entry.gross.currency);
}

/** Gross less stated deductions — what the net *should* be. */
export function derivedNet(entry: JournalEntryInput): Money {
  return entry.gross.minus(deductionsOf(entry));
}

/** The figure that reached the owner: the stated net when given, otherwise the derived one. */
export function effectiveNet(entry: JournalEntryInput): Money {
  return entry.net ?? derivedNet(entry);
}

/** Stated − derived, when both exist and disagree; null otherwise. Both are kept, the gap is shown. */
export function netGap(entry: JournalEntryInput): Money | null {
  if (entry.net === null) return null;
  const gap = entry.net.minus(derivedNet(entry));
  return gap.isZero ? null : gap;
}

export const financialYearOf = (entry: Pick<JournalEntryInput, "occurredOn">): FinancialYear => FinancialYear.containing(entry.occurredOn);

/* ─── Filters ────────────────────────────────────────────────────── */

export interface JournalFilter {
  readonly direction?: JournalDirection;
  readonly category?: JournalCategory;
  readonly fy?: FinancialYear;
  readonly tag?: string;
  readonly query?: string;
}

export function filterEntries<T extends JournalEntryInput>(entries: readonly T[], filter: JournalFilter): T[] {
  const q = filter.query?.trim().toLowerCase() ?? "";
  const tag = filter.tag?.trim().toLowerCase() ?? "";
  return entries.filter((e) =>
    (filter.direction === undefined || e.direction === filter.direction)
    && (filter.category === undefined || e.category === filter.category)
    && (filter.fy === undefined || filter.fy.contains(e.occurredOn))
    && (!tag || e.tags.includes(tag))
    && (!q || [e.title, e.counterparty ?? "", e.note ?? ""].some((s) => s.toLowerCase().includes(q))));
}

/** Newest first; a stable tie-break on id keeps the list from jumping. */
export function sortNewestFirst<T extends MoneyJournalEntry>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => b.occurredOn.compareTo(a.occurredOn) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/* ─── Aggregates — journal only, never mixed with ledger totals ─── */

const zero = () => Money.zero(JOURNAL_CURRENCY);
const sum = (values: readonly Money[]) => values.reduce((total, v) => total.plus(v), zero());

export interface LifetimeTotals {
  readonly entries: Count;
  readonly receivedGross: Money;
  readonly receivedTds: Money;
  readonly receivedOtherDeductions: Money;
  /** Effective net of every IN entry. */
  readonly receivedNet: Money;
  /** Effective net of IN entries whose category is earned. */
  readonly earnedNet: Money;
  readonly earnedGross: Money;
  readonly spent: Money;
  readonly firstOn: CalendarDate | null;
  readonly lastOn: CalendarDate | null;
  /** Entries whose stated net disagrees with gross − deductions. */
  readonly netGaps: Count;
}

export function lifetimeTotals(entries: readonly JournalEntryInput[]): LifetimeTotals {
  const ins = entries.filter((e) => e.direction === "IN");
  const earned = ins.filter((e) => !NOT_EARNED.has(e.category));
  const dates = entries.map((e) => e.occurredOn).sort((a, b) => a.compareTo(b));
  return Object.freeze({
    entries: Count(entries.length),
    receivedGross: sum(ins.map((e) => e.gross)),
    receivedTds: sum(ins.map((e) => e.tds ?? zero())),
    receivedOtherDeductions: sum(ins.map((e) => e.otherDeductions ?? zero())),
    receivedNet: sum(ins.map(effectiveNet)),
    earnedNet: sum(earned.map(effectiveNet)),
    earnedGross: sum(earned.map((e) => e.gross)),
    spent: sum(entries.filter((e) => e.direction === "OUT").map((e) => e.gross)),
    firstOn: dates[0] ?? null,
    lastOn: dates[dates.length - 1] ?? null,
    netGaps: Count(entries.filter((e) => netGap(e) !== null).length),
  });
}

/**
 * Major spends as a share of earned in-hand money: `OUT ÷ earned IN (net) × 100`.
 * Never a savings rate (D-MJ2): it ignores everyday spending entirely.
 * Null when nothing earned was recorded — a ratio over nothing is not 0%.
 */
export function majorSpendRatio(spent: Money, earnedNet: Money): Percentage | null {
  return earnedNet.isPositive ? Percentage.ratio(spent, earnedNet) : null;
}
export const MAJOR_SPEND_RATIO_FORMULA = "Major-spend ratio = major spends ÷ earned money in (in-hand) × 100";

/** Year-on-year change, or null when the earlier figure is zero (a change from nothing has no percentage). */
export function yoy(current: Money, previous: Money): Percentage | null {
  return previous.isPositive ? Percentage.ratio(current.minus(previous), previous) : null;
}

export interface FinancialYearRow {
  readonly fy: FinancialYear;
  readonly entries: Count;
  readonly receivedNet: Money;
  readonly receivedGross: Money;
  readonly receivedTds: Money;
  readonly earnedNet: Money;
  readonly spent: Money;
  /** Null unless the previous FY is also recorded and its figure is positive. */
  readonly earnedYoY: Percentage | null;
  readonly spentYoY: Percentage | null;
  readonly ratio: Percentage | null;
}

/** One row per **recorded** FY, oldest first. Unrecorded years are absent — see `unrecordedYears`. */
export function byFinancialYear(entries: readonly JournalEntryInput[]): FinancialYearRow[] {
  const groups = new Map<number, JournalEntryInput[]>();
  for (const e of entries) {
    const start = financialYearOf(e).startYear;
    groups.set(start, [...(groups.get(start) ?? []), e]);
  }
  const rows: FinancialYearRow[] = [];
  for (const start of [...groups.keys()].sort((a, b) => a - b)) {
    const totals = lifetimeTotals(groups.get(start)!);
    const previous = rows.length > 0 && rows[rows.length - 1].fy.startYear === start - 1 ? rows[rows.length - 1] : null;
    rows.push(Object.freeze({
      fy: FinancialYear.startingIn(start),
      entries: totals.entries,
      receivedNet: totals.receivedNet,
      receivedGross: totals.receivedGross,
      receivedTds: totals.receivedTds,
      earnedNet: totals.earnedNet,
      spent: totals.spent,
      earnedYoY: previous ? yoy(totals.earnedNet, previous.earnedNet) : null,
      spentYoY: previous ? yoy(totals.spent, previous.spent) : null,
      ratio: majorSpendRatio(totals.spent, totals.earnedNet),
    }));
  }
  return rows;
}

/** Financial years between the first and last recorded ones that have no entries. */
export function unrecordedYears(rows: readonly FinancialYearRow[]): FinancialYear[] {
  if (rows.length < 2) return [];
  const recorded = new Set(rows.map((r) => r.fy.startYear));
  const out: FinancialYear[] = [];
  for (let y = rows[0].fy.startYear + 1; y < rows[rows.length - 1].fy.startYear; y++) {
    if (!recorded.has(y)) out.push(FinancialYear.startingIn(y));
  }
  return out;
}

export interface CategoryTotal {
  readonly category: JournalCategory;
  readonly direction: JournalDirection;
  readonly total: Money;
  readonly count: Count;
}

/** IN by effective net, OUT by gross; largest first. */
export function byCategory(entries: readonly JournalEntryInput[], direction: JournalDirection): CategoryTotal[] {
  const totals = new Map<JournalCategory, { total: Money; count: number }>();
  for (const e of entries) {
    if (e.direction !== direction) continue;
    const prev = totals.get(e.category) ?? { total: zero(), count: 0 };
    totals.set(e.category, { total: prev.total.plus(direction === "IN" ? effectiveNet(e) : e.gross), count: prev.count + 1 });
  }
  return [...totals.entries()]
    .map(([category, t]) => Object.freeze({ category, direction, total: t.total, count: Count(t.count) }))
    .sort((a, b) => b.total.compareTo(a.total) || a.category.localeCompare(b.category));
}

export function topSpends<T extends MoneyJournalEntry>(entries: readonly T[], limit: Count = Count(10)): T[] {
  return entries
    .filter((e) => e.direction === "OUT")
    .sort((a, b) => b.gross.compareTo(a.gross) || b.occurredOn.compareTo(a.occurredOn))
    .slice(0, Math.max(0, limit));
}

/* ─── Ledger hints (D-MJ5) — advisory, never a merge ─────────────── */

export const DUPLICATE_WINDOW_DAYS: Days = Days(3);

/** One bank-side ledger movement, owner-scoped, as the store reads it. */
export interface LedgerMovementFact {
  readonly postingId: string;
  readonly on: CalendarDate;
  /** Absolute amount. */
  readonly amount: Money;
  readonly isReversed: boolean;
}

export type LedgerHint =
  | { readonly kind: "none" }
  | { readonly kind: "also-in-ledger"; readonly via: "posting" | "income-stream" }
  | { readonly kind: "linked-reversed"; readonly postingId: string }
  | { readonly kind: "linked-missing"; readonly postingId: string }
  | { readonly kind: "possible-duplicate"; readonly postingIds: readonly string[] };

/**
 * - A linked posting that is live → "also in ledger"; reversed → warning; gone → warning.
 * - A linked income stream → "also in ledger".
 * - Unlinked: any live, unreversed movement of the same amount (gross or in-hand)
 *   within ±3 days → "possible duplicate".
 */
export function ledgerHint(
  entry: MoneyJournalEntry,
  linked: ReadonlyMap<string, LedgerMovementFact>,
  movements: readonly LedgerMovementFact[],
): LedgerHint {
  if (entry.postingId !== null) {
    const fact = linked.get(entry.postingId);
    if (!fact) return { kind: "linked-missing", postingId: entry.postingId };
    return fact.isReversed ? { kind: "linked-reversed", postingId: entry.postingId } : { kind: "also-in-ledger", via: "posting" };
  }
  if (entry.incomeStreamId !== null) return { kind: "also-in-ledger", via: "income-stream" };
  const amounts = new Set([entry.gross.minor, effectiveNet(entry).minor]);
  const matches = movements.filter((m) =>
    !m.isReversed
    && m.amount.currency.equals(entry.gross.currency)
    && amounts.has(m.amount.minor)
    && Math.abs(entry.occurredOn.daysUntil(m.on)) <= DUPLICATE_WINDOW_DAYS);
  return matches.length > 0 ? { kind: "possible-duplicate", postingIds: matches.map((m) => m.postingId) } : { kind: "none" };
}

/* ─── Ports ──────────────────────────────────────────────────────── */

/** Owner-scoped reads. Another owner's id is indistinguishable from an absent one. */
export interface MoneyJournalRepository {
  find(userId: UserId, id: string): Promise<MoneyJournalEntry | null>;
  list(userId: UserId): Promise<readonly MoneyJournalEntry[]>;
  /** Tombstoned entries, newest removal first — the restore list. */
  removed(userId: UserId): Promise<readonly MoneyJournalEntry[]>;
  /** Linked postings by id (live or reversed; absent when gone) and unlinked candidates near the entries' dates. */
  ledgerFacts(userId: UserId, entries: readonly MoneyJournalEntry[]): Promise<{
    linked: ReadonlyMap<string, LedgerMovementFact>;
    movements: readonly LedgerMovementFact[];
  }>;
}

/** Every write is one audited atomic operation; nothing is hard-deleted. */
export interface MoneyJournalWriter {
  create(userId: UserId, input: JournalEntryInput): Promise<MoneyJournalEntry>;
  update(userId: UserId, id: string, input: JournalEntryInput): Promise<MoneyJournalEntry>;
  tombstone(userId: UserId, id: string): Promise<void>;
  restore(userId: UserId, id: string): Promise<MoneyJournalEntry>;
}

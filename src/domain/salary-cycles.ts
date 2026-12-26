/**
 * Salary-to-salary cycles over the money journal (`lifetime-money-journal.md`,
 * Amendment 2026-12-26, P12-AC5/AC6, D-MJ8..D-MJ11). Pure read model: computed on
 * read, never stored, never posted.
 *
 * - Only category SALARY opens a cycle (OD5). Salaries on the same day open one cycle.
 * - Cycle k = [salary_k, salary_{k+1} − 1 day]; the last is open to today.
 * - Entries before the first salary are "Before first salary", not a cycle.
 * - A cycle longer than 45 days is flagged LONG (OD6); nothing is inferred.
 * - Splits (for whom, by category) use OUT entries only and sum exactly to spent.
 *
 * This module imports nothing about net worth, standing, scoring or projections
 * (`tests/money-journal-isolation.spec.ts`). Net worth is attached by the use case,
 * read-only, and never summed with these figures (D-MJ11).
 */
import { Money } from "@/core/money";
import type { CalendarDate } from "@/core/time";
import { Count, Days } from "@/core/units";
import {
  CATEGORY_LABELS,
  DUPLICATE_WINDOW_DAYS,
  JOURNAL_CURRENCY,
  NOT_EARNED,
  beneficiaryKey,
  effectiveNet,
  forWhomOf,
  relationLabel,
  type BeneficiaryRelation as Relation,
  type JournalCategory,
  type MoneyJournalEntry,
} from "./money-journal";

export const LONG_CYCLE_DAYS: Days = Days(45);

const zero = () => Money.zero(JOURNAL_CURRENCY);
const sum = (values: readonly Money[]) => values.reduce((t, v) => t.plus(v), zero());

/** Deterministic order: date, then id (same-day salaries share one cycle, so the tie-break only fixes display order). */
function byDateThenId(a: MoneyJournalEntry, b: MoneyJournalEntry): number {
  return a.occurredOn.compareTo(b.occurredOn) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export interface WhomShare {
  /** "self" or the beneficiary identity key (case-folded name | relation). */
  readonly key: string;
  readonly label: string;
  readonly name: string | null;
  readonly relation: Relation | null;
  readonly total: Money;
  readonly count: Count;
}

export interface CategoryShare {
  readonly category: JournalCategory;
  readonly label: string;
  readonly total: Money;
  readonly count: Count;
}

export interface WindowTotals {
  /** Effective net of SALARY entries. */
  readonly salaryIncome: Money;
  /** Effective net of other earned IN entries (bonus, arrears, …). */
  readonly otherEarnings: Money;
  /** salaryIncome + otherEarnings. */
  readonly income: Money;
  /** Effective net of not-earned IN (refunds, asset sales, PF withdrawals), shown apart. */
  readonly otherMoneyIn: Money;
  /** Σ OUT gross. */
  readonly spent: Money;
  /** income − spent, signed, never clamped. */
  readonly saved: Money;
  /** Self first, then members by amount (OUT only). Sums exactly to spent. */
  readonly byWhom: readonly WhomShare[];
  /** Largest first (OUT only). Sums exactly to spent. */
  readonly byCategory: readonly CategoryShare[];
  /** Family share of spent: Σ non-self ÷ spent, as a 0–1000 permille integer; null when nothing was spent. */
  readonly familyPermille: number | null;
  readonly entries: readonly MoneyJournalEntry[];
}

export interface SalaryCycle extends WindowTotals {
  /** Stable key: ISO date of the opening salary. */
  readonly key: string;
  readonly start: CalendarDate;
  /** Inclusive. Open cycle: today. */
  readonly end: CalendarDate;
  readonly open: boolean;
  /** Inclusive length in days. */
  readonly days: number;
  readonly long: boolean;
  readonly salaries: readonly MoneyJournalEntry[];
  /** Distinct counterparties of the opening salaries (employers), in order. */
  readonly employers: readonly string[];
}

export interface CycleBook {
  /** Oldest first. */
  readonly cycles: readonly SalaryCycle[];
  /** Entries dated before the first salary; null when there are none. */
  readonly beforeFirstSalary: (WindowTotals & { readonly end: CalendarDate }) | null;
}

/** Display label for a beneficiary; the relation is appended when the same name is used with another relation (P12-AC4). */
function labelFor(name: string, relation: Relation, ambiguous: boolean): string {
  return ambiguous ? `${name} (${relationLabel(relation)})` : name;
}

export function totalsOf(entries: readonly MoneyJournalEntry[]): WindowTotals {
  const sorted = [...entries].sort(byDateThenId);
  const ins = sorted.filter((e) => e.direction === "IN");
  const outs = sorted.filter((e) => e.direction === "OUT");
  const salaryIncome = sum(ins.filter((e) => e.category === "SALARY").map(effectiveNet));
  const otherEarnings = sum(ins.filter((e) => e.category !== "SALARY" && !NOT_EARNED.has(e.category)).map(effectiveNet));
  const otherMoneyIn = sum(ins.filter((e) => NOT_EARNED.has(e.category)).map(effectiveNet));
  const spent = sum(outs.map((e) => e.gross));
  const income = salaryIncome.plus(otherEarnings);

  // For whom — OUT only (OD7: for-whom on IN is stored, not split).
  const whom = new Map<string, { name: string | null; relation: Relation | null; total: Money; count: number }>();
  const relationsByName = new Map<string, Set<Relation>>();
  for (const e of outs) {
    const key = beneficiaryKey(e) ?? "self";
    const f = forWhomOf(e);
    const prev = whom.get(key) ?? { name: key === "self" ? null : f.beneficiaryName!.trim(), relation: key === "self" ? null : f.beneficiaryRelation, total: zero(), count: 0 };
    whom.set(key, { ...prev, total: prev.total.plus(e.gross), count: prev.count + 1 });
    if (key !== "self") {
      const folded = f.beneficiaryName!.trim().toLocaleLowerCase("en-IN");
      relationsByName.set(folded, (relationsByName.get(folded) ?? new Set()).add(f.beneficiaryRelation!));
    }
  }
  const byWhom: WhomShare[] = [...whom.entries()]
    .map(([key, w]) => Object.freeze({
      key,
      label: key === "self" ? "Self" : labelFor(w.name!, w.relation!, (relationsByName.get(w.name!.toLocaleLowerCase("en-IN"))?.size ?? 0) > 1),
      name: w.name, relation: w.relation, total: w.total, count: Count(w.count),
    }))
    .sort((a, b) => (a.key === "self" ? -1 : b.key === "self" ? 1 : b.total.compareTo(a.total) || a.label.localeCompare(b.label)));

  const cats = new Map<JournalCategory, { total: Money; count: number }>();
  for (const e of outs) {
    const prev = cats.get(e.category) ?? { total: zero(), count: 0 };
    cats.set(e.category, { total: prev.total.plus(e.gross), count: prev.count + 1 });
  }
  const byCategory: CategoryShare[] = [...cats.entries()]
    .map(([category, c]) => Object.freeze({ category, label: CATEGORY_LABELS[category], total: c.total, count: Count(c.count) }))
    .sort((a, b) => b.total.compareTo(a.total) || a.category.localeCompare(b.category));

  const family = sum(byWhom.filter((w) => w.key !== "self").map((w) => w.total));
  const familyPermille = spent.isPositive ? Number((family.minor * 1000n) / spent.minor) : null;

  return Object.freeze({
    salaryIncome, otherEarnings, income, otherMoneyIn, spent,
    saved: income.minus(spent),
    byWhom: Object.freeze(byWhom), byCategory: Object.freeze(byCategory), familyPermille,
    entries: Object.freeze(sorted),
  });
}

/**
 * P12-AC5. Builds every cycle from live journal entries. `today` closes the open cycle.
 * Entries dated after `today` (should not exist: the domain refuses future dates) are ignored.
 */
export function buildSalaryCycles(entries: readonly MoneyJournalEntry[], today: CalendarDate): CycleBook {
  const live = entries.filter((e) => !e.occurredOn.isAfter(today)).sort(byDateThenId);
  const starts: CalendarDate[] = [];
  for (const e of live) {
    if (e.category !== "SALARY") continue;
    if (starts.length === 0 || starts[starts.length - 1].compareTo(e.occurredOn) !== 0) starts.push(e.occurredOn);
  }
  const before = starts.length === 0 ? live : live.filter((e) => e.occurredOn.isBefore(starts[0]));
  const beforeFirstSalary = before.length === 0 ? null : Object.freeze({ ...totalsOf(before), end: starts.length === 0 ? today : starts[0].plusDays(-1) });

  const cycles: SalaryCycle[] = starts.map((start, k) => {
    const next = starts[k + 1];
    const open = next === undefined;
    const end = open ? today : next.plusDays(-1);
    const inWindow = live.filter((e) => !e.occurredOn.isBefore(start) && !e.occurredOn.isAfter(end));
    const totals = totalsOf(inWindow);
    const salaries = totals.entries.filter((e) => e.category === "SALARY" && e.occurredOn.compareTo(start) === 0);
    const employers = [...new Set(salaries.map((e) => e.counterparty?.trim() ?? "").filter(Boolean))];
    const days = start.daysUntil(end) + 1;
    return Object.freeze({ ...totals, key: start.toISO(), start, end, open, days, long: days > LONG_CYCLE_DAYS, salaries: Object.freeze(salaries), employers: Object.freeze(employers) });
  });
  return Object.freeze({ cycles: Object.freeze(cycles), beforeFirstSalary });
}

/* ─── Family register memo and duplicate hint (D-MJ10, P12-AC9) ──── */

/** A live family register record (posted to accounts), as the use case reads it. Never added to journal totals. */
export interface RegisterFact {
  readonly id: string;
  readonly on: CalendarDate;
  /** Amount paid (cost); `charges` kept apart so a hint can match either. */
  readonly cost: Money;
  readonly charges: Money;
}

export interface RegisterMemo {
  readonly total: Money;
  readonly count: Count;
  readonly from: CalendarDate;
  readonly to: CalendarDate;
}

/** Register records dated inside [from, to]: a separate read-only memo, never journal spend. */
export function registerMemo(register: readonly RegisterFact[], from: CalendarDate, to: CalendarDate): RegisterMemo {
  const inside = register.filter((r) => !r.on.isBefore(from) && !r.on.isAfter(to));
  return Object.freeze({ total: sum(inside.map((r) => r.cost.plus(r.charges))), count: Count(inside.length), from, to });
}

/**
 * Advisory only (D-MJ5 style): a FAMILY-tagged journal OUT whose amount equals a live
 * register record's cost (or cost + charges) within ±3 days. Returns the matching ids.
 */
export function registerDuplicateIds(entry: MoneyJournalEntry, register: readonly RegisterFact[]): readonly string[] {
  if (entry.direction !== "OUT" || forWhomOf(entry).forWhom !== "FAMILY") return [];
  return register
    .filter((r) => (r.cost.minor === entry.gross.minor || r.cost.plus(r.charges).minor === entry.gross.minor)
      && Math.abs(entry.occurredOn.daysUntil(r.on)) <= DUPLICATE_WINDOW_DAYS)
    .map((r) => r.id);
}

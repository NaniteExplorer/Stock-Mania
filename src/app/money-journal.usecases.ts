/**
 * Use cases for the lifetime money journal. Thin on purpose: the rules live in
 * `src/domain/money-journal.ts`, the audited writes in the writer port. Expected
 * failures become values the UI can show; anything else stays observable.
 *
 * The owner always comes from the authenticated context, never from a form field.
 * Nothing here touches the ledger, net worth, standing or projections (D-MJ1).
 */
import { AppError, Err, Ok, ValidationError, type Result, type UseCase, type UserId } from "@/core/kernel";
import type { CalendarDate } from "@/core/time";
import {
  byCategory,
  byFinancialYear,
  filterEntries,
  ledgerHint,
  lifetimeTotals,
  majorSpendRatio,
  sortNewestFirst,
  topSpends,
  unrecordedYears,
  type CategoryTotal,
  type FinancialYearRow,
  type JournalEntryInput,
  type JournalFilter,
  type LedgerHint,
  type LifetimeTotals,
  type MoneyJournalEntry,
  type MoneyJournalRepository,
  type MoneyJournalWriter,
} from "@/domain/money-journal";
import type { Percentage } from "@/core/numeric";
import { Count } from "@/core/units";
import type { FinancialYear } from "@/core/time";

async function guarded<T>(work: () => Promise<T>): Promise<Result<T>> {
  try {
    return Ok(await work());
  } catch (error) {
    if (error instanceof AppError) return Err(error);
    if (error instanceof RangeError || error instanceof TypeError) return Err(new ValidationError(error.message));
    throw error;
  }
}

export class CreateJournalEntry implements UseCase<{ userId: UserId; input: JournalEntryInput }, MoneyJournalEntry> {
  constructor(private readonly writer: MoneyJournalWriter) {}
  execute({ userId, input }: { userId: UserId; input: JournalEntryInput }): Promise<Result<MoneyJournalEntry>> {
    return guarded(() => this.writer.create(userId, input));
  }
}

export class UpdateJournalEntry implements UseCase<{ userId: UserId; id: string; input: JournalEntryInput }, MoneyJournalEntry> {
  constructor(private readonly writer: MoneyJournalWriter) {}
  execute({ userId, id, input }: { userId: UserId; id: string; input: JournalEntryInput }): Promise<Result<MoneyJournalEntry>> {
    return guarded(() => this.writer.update(userId, id, input));
  }
}

export class RemoveJournalEntry implements UseCase<{ userId: UserId; id: string }, void> {
  constructor(private readonly writer: MoneyJournalWriter) {}
  execute({ userId, id }: { userId: UserId; id: string }): Promise<Result<void>> {
    return guarded(() => this.writer.tombstone(userId, id));
  }
}

export class RestoreJournalEntry implements UseCase<{ userId: UserId; id: string }, MoneyJournalEntry> {
  constructor(private readonly writer: MoneyJournalWriter) {}
  execute({ userId, id }: { userId: UserId; id: string }): Promise<Result<MoneyJournalEntry>> {
    return guarded(() => this.writer.restore(userId, id));
  }
}

export interface JournalRow {
  readonly entry: MoneyJournalEntry;
  readonly hint: LedgerHint;
}

/** Everything `/journal` shows. Totals are over **all** entries; the list honours the filter. */
export interface JournalOverview {
  readonly asOf: CalendarDate;
  readonly total: number;
  readonly rows: readonly JournalRow[];
  readonly lifetime: LifetimeTotals;
  readonly ratio: Percentage | null;
  readonly years: readonly FinancialYearRow[];
  readonly unrecorded: readonly FinancialYear[];
  readonly inByCategory: readonly CategoryTotal[];
  readonly outByCategory: readonly CategoryTotal[];
  readonly topSpends: readonly MoneyJournalEntry[];
  readonly removed: readonly MoneyJournalEntry[];
  readonly tags: readonly string[];
  /** True when the ledger hints could not be read; the journal itself still shows. */
  readonly hintsUnavailable: boolean;
}

export class JournalOverviewQuery {
  constructor(private readonly repository: MoneyJournalRepository) {}

  /** `withHints: false` skips the ledger duplicate scan, for callers that never show hints (the Earnings Overview). */
  async execute({ userId, filter, asOf, withHints = true }: { userId: UserId; filter: JournalFilter; asOf: CalendarDate; withHints?: boolean }): Promise<JournalOverview> {
    const [entries, removed] = await Promise.all([this.repository.list(userId), this.repository.removed(userId)]);
    const shown = sortNewestFirst(filterEntries(entries, filter));
    let hintsUnavailable = false;
    let facts: Awaited<ReturnType<MoneyJournalRepository["ledgerFacts"]>> = { linked: new Map(), movements: [] };
    if (withHints) try {
      facts = await this.repository.ledgerFacts(userId, shown);
    } catch {
      // Partial state: hints are advisory, so a failed ledger read degrades to "no hints", said aloud.
      hintsUnavailable = true;
    }
    const lifetime = lifetimeTotals(entries);
    const years = byFinancialYear(entries);
    return {
      asOf,
      total: entries.length,
      rows: shown.map((entry) => ({ entry, hint: hintsUnavailable ? { kind: "none" } : ledgerHint(entry, facts.linked, facts.movements) })),
      lifetime,
      ratio: majorSpendRatio(lifetime.spent, lifetime.earnedNet),
      years,
      unrecorded: unrecordedYears(years),
      inByCategory: byCategory(entries, "IN"),
      outByCategory: byCategory(entries, "OUT"),
      topSpends: topSpends(entries, Count(10)),
      removed,
      tags: [...new Set(entries.flatMap((e) => e.tags))].sort(),
      hintsUnavailable,
    };
  }
}

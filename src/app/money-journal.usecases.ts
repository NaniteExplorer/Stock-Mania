/**
 * Use cases for the lifetime money journal. Thin on purpose: the rules live in
 * `src/domain/money-journal.ts`, the audited writes in the writer port. Expected
 * failures become values the UI can show; anything else stays observable.
 *
 * The owner always comes from the authenticated context, never from a form field.
 * Nothing here touches the ledger, net worth, standing or projections (D-MJ1).
 */
import { AppError, Err, Ok, ValidationError, type Result, type UseCase, type UserId } from "@/core/kernel";
import { CalendarDate } from "@/core/time";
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
  isBeneficiaryRelation,
  type BeneficiaryRelation,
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
import {
  buildSalaryCycles,
  registerDuplicateIds,
  registerMemo,
  type CycleBook,
  type RegisterFact,
  type RegisterMemo,
  type SalaryCycle,
} from "@/domain/salary-cycles";
import { Currency, Money as MoneyValue, type Money } from "@/core/money";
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

/* ─── Salary cycles (Amendment 2026-12-26, P12) — read-only ───────── */

/** Book net worth from the ledger, read-only (P12-AC7). Never written, never summed with journal figures. */
export interface CycleNetWorthReader {
  firstActivityOn(userId: UserId): Promise<CalendarDate | null>;
  netWorthAsOf(userId: UserId, asOf: CalendarDate): Promise<Money>;
}

/** A live family register record; posted to accounts, so only ever a memo here (D-MJ10). */
export interface RegisterRecord extends RegisterFact {
  readonly name: string;
  readonly relation: string;
}

export interface FamilyRegisterReader {
  live(userId: UserId): Promise<readonly RegisterRecord[]>;
}

/** Journal-side names for suggestions (the repository implements it). */
export interface BeneficiaryNameSource {
  beneficiaries(userId: UserId): Promise<readonly { name: string; relation: string }[]>;
}

export type NetWorthCell =
  | { readonly kind: "known"; readonly value: Money }
  | { readonly kind: "unknown"; readonly reason: string };

export interface CycleRow {
  readonly cycle: SalaryCycle;
  readonly nwStart: NetWorthCell;
  readonly nwEnd: NetWorthCell;
  readonly register: RegisterMemo | null;
}

export interface SalaryCyclesView {
  readonly asOf: CalendarDate;
  readonly hasEntries: boolean;
  /** Newest first. */
  readonly rows: readonly CycleRow[];
  readonly beforeFirstSalary: CycleBook["beforeFirstSalary"];
  /** True when the family register could not be read; memos are then absent, said aloud. */
  readonly registerUnavailable: boolean;
}

export interface SalaryCycleDetail {
  readonly asOf: CalendarDate;
  readonly row: CycleRow;
  /** Journal entry id → register record ids it may duplicate (advisory). */
  readonly registerHints: ReadonlyMap<string, readonly string[]>;
  readonly registerUnavailable: boolean;
  readonly previousKey: string | null;
  readonly nextKey: string | null;
}

export interface BeneficiarySuggestion {
  readonly name: string;
  readonly relation: BeneficiaryRelation;
}

/** Net worth is read for at most this many of the newest cycles in the list (one read per boundary). */
export const CYCLE_NET_WORTH_LIMIT = 24;

export const NW_REASONS = Object.freeze({
  noAccounts: "No account transactions are recorded, so there is no book net worth for this date.",
  beforeFirst: "This date is before your first recorded account transaction.",
  failed: "Your accounts could not be read just now, so book net worth is unavailable. Journal figures are unaffected.",
  older: `Book net worth is read for the latest ${CYCLE_NET_WORTH_LIMIT} cycles only. Open the cycle to see it.`,
});

/**
 * Salary-to-salary cycles. Reads the journal, book net worth and the family register,
 * all owner-scoped and read-only: this class holds no writer (P12-AC10).
 */
export class SalaryCyclesQuery {
  constructor(
    private readonly repository: MoneyJournalRepository,
    private readonly netWorth: CycleNetWorthReader,
    private readonly register: FamilyRegisterReader,
  ) {}

  private async netWorthCells(userId: UserId, dates: readonly CalendarDate[]): Promise<Map<string, NetWorthCell>> {
    const out = new Map<string, NetWorthCell>();
    let first: CalendarDate | null;
    try {
      first = await this.netWorth.firstActivityOn(userId);
    } catch {
      for (const d of dates) out.set(d.toISO(), { kind: "unknown", reason: NW_REASONS.failed });
      return out;
    }
    const unique = [...new Map(dates.map((d) => [d.toISO(), d])).values()];
    await Promise.all(unique.map(async (d) => {
      if (first === null) return void out.set(d.toISO(), { kind: "unknown", reason: NW_REASONS.noAccounts });
      if (d.isBefore(first)) return void out.set(d.toISO(), { kind: "unknown", reason: NW_REASONS.beforeFirst });
      try {
        out.set(d.toISO(), { kind: "known", value: await this.netWorth.netWorthAsOf(userId, d) });
      } catch {
        // Partial state: a failed ledger read never fails the page (P12-AC8).
        out.set(d.toISO(), { kind: "unknown", reason: NW_REASONS.failed });
      }
    }));
    return out;
  }

  private async registerFacts(userId: UserId): Promise<{ facts: readonly RegisterRecord[]; unavailable: boolean }> {
    try {
      return { facts: await this.register.live(userId), unavailable: false };
    } catch {
      return { facts: [], unavailable: true };
    }
  }

  async execute({ userId, asOf }: { userId: UserId; asOf: CalendarDate }): Promise<SalaryCyclesView> {
    const [entries, register] = await Promise.all([this.repository.list(userId), this.registerFacts(userId)]);
    const book = buildSalaryCycles(entries, asOf);
    const newest = [...book.cycles].reverse();
    const withNw = newest.slice(0, CYCLE_NET_WORTH_LIMIT);
    const cells = await this.netWorthCells(userId, withNw.flatMap((c) => [c.start, c.end]));
    const older: NetWorthCell = { kind: "unknown", reason: NW_REASONS.older };
    return {
      asOf,
      hasEntries: entries.length > 0,
      rows: newest.map((cycle, i) => ({
        cycle,
        nwStart: i < CYCLE_NET_WORTH_LIMIT ? cells.get(cycle.start.toISO())! : older,
        nwEnd: i < CYCLE_NET_WORTH_LIMIT ? cells.get(cycle.end.toISO())! : older,
        register: register.unavailable ? null : registerMemo(register.facts, cycle.start, cycle.end),
      })),
      beforeFirstSalary: book.beforeFirstSalary,
      registerUnavailable: register.unavailable,
    };
  }

  /** One cycle by its key (ISO start date). Null for an unknown key or another owner's — indistinguishable (P12-AC13). */
  async detail({ userId, asOf, key }: { userId: UserId; asOf: CalendarDate; key: string }): Promise<SalaryCycleDetail | null> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
    const [entries, register] = await Promise.all([this.repository.list(userId), this.registerFacts(userId)]);
    const cycles = buildSalaryCycles(entries, asOf).cycles;
    const index = cycles.findIndex((c) => c.key === key);
    if (index < 0) return null;
    const cycle = cycles[index];
    const cells = await this.netWorthCells(userId, [cycle.start, cycle.end]);
    const hints = new Map<string, readonly string[]>();
    for (const e of cycle.entries) {
      const ids = registerDuplicateIds(e, register.facts);
      if (ids.length > 0) hints.set(e.id, ids);
    }
    return {
      asOf,
      row: {
        cycle,
        nwStart: cells.get(cycle.start.toISO())!,
        nwEnd: cells.get(cycle.end.toISO())!,
        register: register.unavailable ? null : registerMemo(register.facts, cycle.start, cycle.end),
      },
      registerHints: hints,
      registerUnavailable: register.unavailable,
      previousKey: cycles[index - 1]?.key ?? null,
      nextKey: cycles[index + 1]?.key ?? null,
    };
  }
}

/**
 * Name suggestions for the "For whom" control (P12-AC3): register holders first, then
 * names already used in the journal; one per identity (case-folded name, relation).
 * A failed read just yields fewer suggestions.
 */
export class BeneficiarySuggestionsQuery {
  constructor(private readonly journal: BeneficiaryNameSource, private readonly register: FamilyRegisterReader) {}

  async execute({ userId }: { userId: UserId }): Promise<readonly BeneficiarySuggestion[]> {
    const [fromRegister, fromJournal] = await Promise.all([
      this.register.live(userId).catch(() => [] as readonly RegisterRecord[]),
      this.journal.beneficiaries(userId).catch(() => [] as readonly { name: string; relation: string }[]),
    ]);
    const out = new Map<string, BeneficiarySuggestion>();
    for (const { name, relation } of [...fromRegister, ...fromJournal]) {
      const trimmed = name.trim();
      if (!trimmed || !isBeneficiaryRelation(relation)) continue;
      const key = `${trimmed.toLocaleLowerCase("en-IN")}|${relation}`;
      if (!out.has(key)) out.set(key, { name: trimmed, relation });
    }
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name) || a.relation.localeCompare(b.relation));
  }
}

/** The shape the family register's repository already returns; structural, so the journal imports nothing from the register island. */
export interface RegisterItemShape {
  readonly id: string;
  readonly purchaseDate: string;
  readonly costMinor: bigint;
  readonly chargesMinor: bigint;
  readonly beneficiaryName: string;
  readonly relation: string;
}

/** Adapts the register's live-items read (wired in the composition root) to the journal's read port. */
export function familyRegisterReaderFrom(listLive: (userId: UserId) => Promise<readonly RegisterItemShape[]>): FamilyRegisterReader {
  return {
    live: async (userId) => (await listLive(userId)).map((i) => Object.freeze({
      id: i.id, on: CalendarDate.parse(i.purchaseDate), name: i.beneficiaryName, relation: i.relation,
      cost: MoneyValue.fromMinor(i.costMinor, Currency.INR), charges: MoneyValue.fromMinor(i.chargesMinor, Currency.INR),
    })),
  };
}

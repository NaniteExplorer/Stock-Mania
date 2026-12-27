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
import { normalSpend, rangeSpend, type BookChangeDay, type NormalSpend, type NormalSpendLedgerReader, type RangeSpendInput } from "@/domain/normal-spend";
import type { Percentage } from "@/core/numeric";
import { Count } from "@/core/units";
import { FinancialYear } from "@/core/time";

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
  /** Book NW at the end of the day before the salary (D-NS1). */
  readonly nwBefore: NetWorthCell;
  readonly nwStart: NetWorthCell;
  readonly nwEnd: NetWorthCell;
  readonly register: RegisterMemo | null;
  /** Everyday spend left after major spends (Amendment 2026-12-27). */
  readonly normal: NormalSpend;
}

interface LedgerFacts { days: readonly BookChangeDay[] | null; hasLoans: boolean; carriedAssets: ReadonlySet<string> }
const NO_CARRIED: ReadonlySet<string> = new Set();

/** D-NS5: normal spend over one date range, read from book net worth at its two ends. */
export interface RangeTotal {
  readonly from: CalendarDate;
  readonly to: CalendarDate;
  /** The asked range was moved to fit [first salary in reach, today]: journal income starts at the first salary. */
  readonly clamped: boolean;
  readonly input: RangeSpendInput;
  readonly normal: NormalSpend;
}

export interface SalaryCyclesView {
  readonly asOf: CalendarDate;
  readonly hasEntries: boolean;
  /** Newest first. */
  readonly rows: readonly CycleRow[];
  readonly beforeFirstSalary: CycleBook["beforeFirstSalary"];
  /** True when the family register could not be read; memos are then absent, said aloud. */
  readonly registerUnavailable: boolean;
  /** The owner has a loan or mortgage in the ledger: a lump-sum loan repayment is then neutral (D-NS3). */
  readonly hasLedgerLoans: boolean;
  /** Asset accounts with a linked purchase: only spends linked to these are neutral. */
  readonly carriedAssets: ReadonlySet<string>;
  /** Null when there is no salary cycle yet, or normal spend is not set up. */
  readonly totals: { readonly lifetime: RangeTotal | null; readonly fy: RangeTotal | null; readonly range: RangeTotal | null };
}

export interface SalaryCycleDetail {
  readonly asOf: CalendarDate;
  readonly row: CycleRow;
  /** Journal entry id → register record ids it may duplicate (advisory). */
  readonly registerHints: ReadonlyMap<string, readonly string[]>;
  readonly registerUnavailable: boolean;
  readonly hasLedgerLoans: boolean;
  readonly carriedAssets: ReadonlySet<string>;
  readonly previousKey: string | null;
  readonly nextKey: string | null;
}

export interface BeneficiarySuggestion {
  readonly name: string;
  readonly relation: BeneficiaryRelation;
}

/** Net worth is read for at most this many of the newest cycles in the list (one read per boundary). */
/** Raised from 24 for the lifetime spend breakdown (D-NS5); boundaries are shared, so about one read per cycle. */
export const CYCLE_NET_WORTH_LIMIT = 60;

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
    /** Optional so older wiring keeps working; without it normal spend reads unknown with a reason. */
    private readonly ledger?: NormalSpendLedgerReader,
  ) {}

  private async bookChanges(userId: UserId, cycles: readonly SalaryCycle[]): Promise<LedgerFacts> {
    if (!this.ledger || cycles.length === 0) return { days: null, hasLoans: false, carriedAssets: NO_CARRIED };
    const from = cycles.reduce((m, c) => (c.start.isBefore(m) ? c.start : m), cycles[0].start);
    const to = cycles.reduce((m, c) => (c.end.isAfter(m) ? c.end : m), cycles[0].end);
    try {
      return await this.ledger.bookChanges(userId, from, to);
    } catch {
      return { days: null, hasLoans: false, carriedAssets: NO_CARRIED };
    }
  }

  private row(cycle: SalaryCycle, cells: Map<string, NetWorthCell>, ledger: LedgerFacts, register: RegisterMemo | null): CycleRow {
    const nwBefore = cells.get(cycle.start.plusDays(-1).toISO())!;
    const nwStart = cells.get(cycle.start.toISO())!;
    const nwEnd = cells.get(cycle.end.toISO())!;
    const normal = this.ledger
      ? normalSpend({ cycle, nwBefore, nwEnd, bookChanges: ledger.days, hasLedgerLoans: ledger.hasLoans, carriedAssets: ledger.carriedAssets })
      : { kind: "unknown" as const, reason: "Normal spend is not set up here." };
    return { cycle, nwBefore, nwStart, nwEnd, register, normal };
  }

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

  async execute({ userId, asOf, range }: { userId: UserId; asOf: CalendarDate; range?: { from: CalendarDate | null; to: CalendarDate | null } }): Promise<SalaryCyclesView> {
    const [entries, register] = await Promise.all([this.repository.list(userId), this.registerFacts(userId)]);
    const book = buildSalaryCycles(entries, asOf);
    const newest = [...book.cycles].reverse();
    const withNw = newest.slice(0, CYCLE_NET_WORTH_LIMIT);
    // Ranges never start before the oldest cycle in reach: journal income starts with the first salary.
    const first = withNw.length > 0 ? withNw[withNw.length - 1].start : null;
    const bounds = first === null ? [] : this.rangeBounds(first, asOf, range);
    const [cells, ledger] = await Promise.all([
      this.netWorthCells(userId, [...withNw.flatMap((c) => [c.start.plusDays(-1), c.start, c.end]), ...bounds.flatMap((b) => (b ? [b.from.plusDays(-1), b.to] : []))]),
      this.bookChanges(userId, withNw),
    ]);
    const total = (b: { from: CalendarDate; to: CalendarDate; clamped: boolean } | null): RangeTotal | null => {
      if (b === null || !this.ledger) return null;
      const input: RangeSpendInput = {
        from: b.from, to: b.to, entries, nwBefore: cells.get(b.from.plusDays(-1).toISO())!, nwEnd: cells.get(b.to.toISO())!,
        bookChanges: ledger.days, hasLedgerLoans: ledger.hasLoans, carriedAssets: ledger.carriedAssets,
      };
      return { ...b, input, normal: rangeSpend(input) };
    };
    const older: NetWorthCell = { kind: "unknown", reason: NW_REASONS.older };
    return {
      asOf,
      hasEntries: entries.length > 0,
      rows: newest.map((cycle, i) => {
        const memo = register.unavailable ? null : registerMemo(register.facts, cycle.start, cycle.end);
        return i < CYCLE_NET_WORTH_LIMIT
          ? this.row(cycle, cells, ledger, memo)
          : { cycle, nwBefore: older, nwStart: older, nwEnd: older, register: memo, normal: older };
      }),
      beforeFirstSalary: book.beforeFirstSalary,
      registerUnavailable: register.unavailable,
      hasLedgerLoans: ledger.hasLoans,
      carriedAssets: ledger.carriedAssets,
      totals: { lifetime: total(bounds[0] ?? null), fy: total(bounds[1] ?? null), range: total(bounds[2] ?? null) },
    };
  }

  /** [lifetime, this FY, asked range], each clamped to [first salary, asOf]; null when empty. */
  private rangeBounds(first: CalendarDate, asOf: CalendarDate, range?: { from: CalendarDate | null; to: CalendarDate | null }) {
    const clamp = (from: CalendarDate, to: CalendarDate) => {
      const f = from.isBefore(first) ? first : from;
      const t = to.isAfter(asOf) ? asOf : to;
      return f.isAfter(t) ? null : { from: f, to: t, clamped: from.isBefore(first) || to.isAfter(asOf) };
    };
    const lifetime = clamp(first, asOf);
    const fy = clamp(FinancialYear.containing(asOf).start, asOf);
    const asked = range && (range.from || range.to) ? clamp(range.from ?? first, range.to ?? asOf) : lifetime;
    return [lifetime, fy, asked];
  }

  /** One cycle by its key (ISO start date). Null for an unknown key or another owner's — indistinguishable (P12-AC13). */
  async detail({ userId, asOf, key }: { userId: UserId; asOf: CalendarDate; key: string }): Promise<SalaryCycleDetail | null> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
    const [entries, register] = await Promise.all([this.repository.list(userId), this.registerFacts(userId)]);
    const cycles = buildSalaryCycles(entries, asOf).cycles;
    const index = cycles.findIndex((c) => c.key === key);
    if (index < 0) return null;
    const cycle = cycles[index];
    const [cells, ledger] = await Promise.all([
      this.netWorthCells(userId, [cycle.start.plusDays(-1), cycle.start, cycle.end]),
      this.bookChanges(userId, [cycle]),
    ]);
    const hints = new Map<string, readonly string[]>();
    for (const e of cycle.entries) {
      const ids = registerDuplicateIds(e, register.facts);
      if (ids.length > 0) hints.set(e.id, ids);
    }
    return {
      asOf,
      row: this.row(cycle, cells, ledger, register.unavailable ? null : registerMemo(register.facts, cycle.start, cycle.end)),
      registerHints: hints,
      registerUnavailable: register.unavailable,
      hasLedgerLoans: ledger.hasLoans,
      carriedAssets: ledger.carriedAssets,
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

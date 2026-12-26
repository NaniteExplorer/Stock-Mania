/**
 * Drizzle adapters for the lifetime money journal (`money_journal_entries`).
 *
 * Class B: create, update, tombstone, restore — each one `UnitOfWork.mutateAtomic`,
 * audited as `money_journal_entry`, touching **no** ledger account (it never posts:
 * D-MJ1). Every read and write is scoped to the owner; another owner's id reads
 * exactly like an absent one (NotFoundError). Nothing is hard-deleted (A03).
 *
 * The ledger is only *read*, for advisory hints (D-MJ5): linked postings and
 * nearby bank-side movements. Those reads are owner-scoped as well.
 */
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { DomainError, NotFoundError, newUuid, type UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import {
  DUPLICATE_WINDOW_DAYS,
  JOURNAL_CURRENCY,
  forWhomOf,
  isBeneficiaryRelation,
  isJournalCategory,
  validateJournalEntry,
  type JournalEntryInput,
  type LedgerMovementFact,
  type MoneyJournalEntry,
  type MoneyJournalRepository,
  type MoneyJournalWriter,
} from "@/domain/money-journal";
import type { Database } from "./db/client";
import { incomeStreams, ledgerAccounts, physicalAssets, postings, transactions } from "./db/schema";
import { moneyJournalEntries } from "./money-journal-table";
import { UnitOfWork, type RequestContext, type TransactionExecutor } from "./unit-of-work";

type Executor = Database | TransactionExecutor;

/** Columns read with exact minor units: never through a JS number. */
const columns = {
  id: moneyJournalEntries.id,
  occurredOn: moneyJournalEntries.occurredOn,
  direction: moneyJournalEntries.direction,
  category: moneyJournalEntries.category,
  title: moneyJournalEntries.title,
  counterparty: moneyJournalEntries.counterparty,
  note: moneyJournalEntries.note,
  gross: sql<string>`CAST(${moneyJournalEntries.grossMinor} AS TEXT)`,
  tds: sql<string | null>`CAST(${moneyJournalEntries.tdsMinor} AS TEXT)`,
  other: sql<string | null>`CAST(${moneyJournalEntries.otherDeductionsMinor} AS TEXT)`,
  net: sql<string | null>`CAST(${moneyJournalEntries.netMinor} AS TEXT)`,
  currency: moneyJournalEntries.currency,
  tags: moneyJournalEntries.tags,
  postingId: moneyJournalEntries.postingId,
  incomeStreamId: moneyJournalEntries.incomeStreamId,
  physicalAssetId: moneyJournalEntries.physicalAssetId,
  forWhom: moneyJournalEntries.forWhom,
  beneficiaryName: moneyJournalEntries.beneficiaryName,
  beneficiaryRelation: moneyJournalEntries.beneficiaryRelation,
};
interface Row {
  id: string; occurredOn: string; direction: string; category: string; title: string;
  counterparty: string | null; note: string | null;
  gross: string; tds: string | null; other: string | null; net: string | null;
  currency: string; tags: string; postingId: string | null; incomeStreamId: string | null; physicalAssetId: string | null;
  forWhom: string | null; beneficiaryName: string | null; beneficiaryRelation: string | null;
}

function parseTags(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

function toEntry(row: Row): MoneyJournalEntry {
  const currency = Currency.of(row.currency);
  const money = (minor: string | null) => (minor === null ? null : Money.fromMinor(BigInt(minor), currency));
  const category = row.category;
  if (!isJournalCategory(category)) throw new Error(`Stored journal entry ${row.id} has unknown category ${category}.`);
  return Object.freeze({
    id: row.id,
    occurredOn: CalendarDate.parse(row.occurredOn),
    direction: row.direction as "IN" | "OUT",
    category,
    title: row.title,
    counterparty: row.counterparty,
    note: row.note,
    gross: money(row.gross)!,
    tds: money(row.tds),
    otherDeductions: money(row.other),
    net: money(row.net),
    tags: Object.freeze(parseTags(row.tags)),
    postingId: row.postingId,
    incomeStreamId: row.incomeStreamId,
    physicalAssetId: row.physicalAssetId,
    forWhom: row.forWhom === "FAMILY" ? "FAMILY" : "SELF",
    beneficiaryName: row.beneficiaryName,
    beneficiaryRelation: row.beneficiaryRelation !== null && isBeneficiaryRelation(row.beneficiaryRelation) ? row.beneficiaryRelation : null,
  });
}

async function readOne(executor: Executor, userId: UserId, id: string, live: boolean): Promise<MoneyJournalEntry | null> {
  const [row] = await executor
    .select(columns)
    .from(moneyJournalEntries)
    .where(and(
      eq(moneyJournalEntries.userId, userId.value), eq(moneyJournalEntries.id, id),
      live ? isNull(moneyJournalEntries.deletedAt) : isNotNull(moneyJournalEntries.deletedAt),
    ))
    .limit(1);
  return row ? toEntry(row as Row) : null;
}

/** Snapshot for the audit log; bigints as decimal strings. */
const snapshot = (entry: MoneyJournalEntry) => ({
  id: entry.id, occurredOn: entry.occurredOn.toISO(), direction: entry.direction, category: entry.category,
  title: entry.title, counterparty: entry.counterparty, note: entry.note,
  grossMinor: entry.gross.minor.toString(), tdsMinor: entry.tds?.minor.toString() ?? null,
  otherDeductionsMinor: entry.otherDeductions?.minor.toString() ?? null, netMinor: entry.net?.minor.toString() ?? null,
  currency: entry.gross.currency.code, tags: [...entry.tags],
  postingId: entry.postingId, incomeStreamId: entry.incomeStreamId, physicalAssetId: entry.physicalAssetId,
  ...forWhomOf(entry),
});

/** Linked rows must be the owner's and live; otherwise the link reads as not found. */
async function checkLinks(executor: Executor, userId: UserId, input: JournalEntryInput): Promise<void> {
  if (input.postingId !== null) {
    const [row] = await executor
      .select({ id: postings.id })
      .from(postings)
      .innerJoin(transactions, eq(transactions.id, postings.transactionId))
      .where(and(eq(postings.id, input.postingId), isNull(postings.deletedAt), eq(transactions.userId, userId.value), isNull(transactions.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundError("Posting", input.postingId);
  }
  if (input.incomeStreamId !== null) {
    const [row] = await executor
      .select({ id: incomeStreams.id })
      .from(incomeStreams)
      .where(and(eq(incomeStreams.id, input.incomeStreamId), eq(incomeStreams.userId, userId.value), isNull(incomeStreams.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundError("Income stream", input.incomeStreamId);
  }
  if (input.physicalAssetId !== null) {
    const [row] = await executor
      .select({ id: physicalAssets.accountId })
      .from(physicalAssets)
      .where(and(eq(physicalAssets.accountId, input.physicalAssetId), eq(physicalAssets.userId, userId.value), isNull(physicalAssets.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundError("Physical asset", input.physicalAssetId);
  }
}

const values = (input: JournalEntryInput) => ({
  occurredOn: input.occurredOn.toISO(),
  direction: input.direction,
  category: input.category,
  title: input.title,
  counterparty: input.counterparty,
  note: input.note,
  // Bound as text and cast in SQL, so a bigint never passes through a JS number.
  grossMinor: sql`CAST(${input.gross.minor.toString()} AS INTEGER)`,
  tdsMinor: input.tds === null ? null : sql`CAST(${input.tds.minor.toString()} AS INTEGER)`,
  otherDeductionsMinor: input.otherDeductions === null ? null : sql`CAST(${input.otherDeductions.minor.toString()} AS INTEGER)`,
  netMinor: input.net === null ? null : sql`CAST(${input.net.minor.toString()} AS INTEGER)`,
  currency: JOURNAL_CURRENCY.code,
  tags: JSON.stringify(input.tags),
  postingId: input.postingId,
  incomeStreamId: input.incomeStreamId,
  physicalAssetId: input.physicalAssetId,
  ...forWhomOf(input),
});

export class DrizzleMoneyJournalRepository implements MoneyJournalRepository {
  constructor(private readonly db: Database) {}

  find(userId: UserId, id: string): Promise<MoneyJournalEntry | null> {
    return readOne(this.db, userId, id, true);
  }

  async list(userId: UserId): Promise<readonly MoneyJournalEntry[]> {
    const rows = await this.db
      .select(columns)
      .from(moneyJournalEntries)
      .where(and(eq(moneyJournalEntries.userId, userId.value), isNull(moneyJournalEntries.deletedAt)))
      .orderBy(desc(moneyJournalEntries.occurredOn), moneyJournalEntries.id);
    return rows.map((row) => toEntry(row as Row));
  }

  /** Distinct family names already used in the journal, with their relation (suggestions, P12-AC3). */
  async beneficiaries(userId: UserId): Promise<readonly { name: string; relation: string }[]> {
    const rows = await this.db
      .selectDistinct({ name: moneyJournalEntries.beneficiaryName, relation: moneyJournalEntries.beneficiaryRelation })
      .from(moneyJournalEntries)
      .where(and(eq(moneyJournalEntries.userId, userId.value), eq(moneyJournalEntries.forWhom, "FAMILY"), isNotNull(moneyJournalEntries.beneficiaryName)))
      .orderBy(moneyJournalEntries.beneficiaryName)
      .limit(200);
    return rows.flatMap((r) => (r.name && r.relation ? [{ name: r.name, relation: r.relation }] : []));
  }

  async removed(userId: UserId): Promise<readonly MoneyJournalEntry[]> {
    const rows = await this.db
      .select(columns)
      .from(moneyJournalEntries)
      .where(and(eq(moneyJournalEntries.userId, userId.value), isNotNull(moneyJournalEntries.deletedAt)))
      .orderBy(desc(moneyJournalEntries.deletedAt))
      .limit(50);
    return rows.map((row) => toEntry(row as Row));
  }

  async ledgerFacts(userId: UserId, entries: readonly MoneyJournalEntry[]) {
    // Uncorrelated IN: SQLite builds the reversed-id set once. A correlated EXISTS has no
    // index on reverses_transaction_id and rescans every transaction per row (32s on 38k rows).
    const reversed = sql<number>`(${transactions.id} IN (SELECT r.reverses_transaction_id FROM ${transactions} AS r WHERE r.user_id = ${userId.value} AND r.reverses_transaction_id IS NOT NULL AND r.deleted_at IS NULL))`;
    const select = {
      postingId: postings.id, txnDate: transactions.txnDate, currency: postings.currency,
      amountMinor: sql<string>`CAST(abs(${postings.amountMinor}) AS TEXT)`, isReversed: reversed,
    };
    const fact = (row: { postingId: string; txnDate: string; currency: string; amountMinor: string; isReversed: number }): LedgerMovementFact => Object.freeze({
      postingId: row.postingId, on: CalendarDate.parse(row.txnDate),
      amount: Money.fromMinor(BigInt(row.amountMinor), Currency.of(row.currency)), isReversed: Number(row.isReversed) === 1,
    });

    const linkedIds = [...new Set(entries.flatMap((e) => (e.postingId ? [e.postingId] : [])))];
    const linked = new Map<string, LedgerMovementFact>();
    if (linkedIds.length > 0) {
      const rows = await this.db.select(select).from(postings)
        .innerJoin(transactions, eq(transactions.id, postings.transactionId))
        .where(and(inArray(postings.id, linkedIds), isNull(postings.deletedAt), eq(transactions.userId, userId.value), isNull(transactions.deletedAt)));
      for (const row of rows) linked.set(row.postingId, fact(row));
    }

    const unlinked = entries.filter((e) => e.postingId === null && e.incomeStreamId === null);
    if (unlinked.length === 0) return { linked, movements: [] };
    const dates = unlinked.map((e) => e.occurredOn).sort((a, b) => a.compareTo(b));
    const from = dates[0].plusDays(-DUPLICATE_WINDOW_DAYS).toISO();
    const to = dates[dates.length - 1].plusDays(DUPLICATE_WINDOW_DAYS).toISO();
    // Bank-side legs only (ASSET accounts): the money that actually moved, one leg per transaction.
    const rows = await this.db.select(select).from(postings)
      .innerJoin(transactions, eq(transactions.id, postings.transactionId))
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, postings.accountId))
      .where(and(
        isNull(postings.deletedAt), isNull(postings.instrumentId),
        eq(transactions.userId, userId.value), isNull(transactions.deletedAt), eq(transactions.isForecast, false),
        isNull(transactions.reversesTransactionId), gte(transactions.txnDate, from), lte(transactions.txnDate, to),
        eq(ledgerAccounts.userId, userId.value), isNull(ledgerAccounts.deletedAt), eq(ledgerAccounts.type, "ASSET"),
      ))
      .limit(2000);
    return { linked, movements: rows.map(fact) };
  }
}

/** Context comes from the authenticated composition root, never from a form field. */
export class DrizzleMoneyJournalWriter implements MoneyJournalWriter {
  constructor(
    private readonly db: Database,
    private readonly context: RequestContext,
  ) {}

  private owner(userId: UserId): void {
    if (this.context.userId !== userId.value || this.context.actorId !== userId.value) {
      throw new Error("Money journal owner does not match the authenticated actor.");
    }
  }

  private today(): CalendarDate {
    return CalendarDate.parse(this.context.clock.today());
  }

  async create(userId: UserId, input: JournalEntryInput): Promise<MoneyJournalEntry> {
    this.owner(userId);
    const valid = validateJournalEntry(input, this.today());
    const id = newUuid();
    const now = this.context.clock.now();
    const entry: MoneyJournalEntry = Object.freeze({ ...valid, id });
    return new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "CREATE",
      entityType: "money_journal_entry",
      entityId: id,
      before: null,
      touchedAccountIds: [],
      event: { type: "money_journal_entry.created", aggregateType: "money_journal_entry", aggregateId: id, payload: snapshot(entry), effectiveOn: null },
      apply: async (tx) => {
        await checkLinks(tx, userId, valid);
        await tx.insert(moneyJournalEntries).values({ id, userId: userId.value, ...values(valid), createdAt: now, updatedAt: now });
        return { result: entry, after: snapshot(entry) };
      },
    });
  }

  async update(userId: UserId, id: string, input: JournalEntryInput): Promise<MoneyJournalEntry> {
    this.owner(userId);
    const valid = validateJournalEntry(input, this.today());
    const now = this.context.clock.now();
    const entry: MoneyJournalEntry = Object.freeze({ ...valid, id });
    return new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "UPDATE",
      entityType: "money_journal_entry",
      entityId: id,
      before: null,
      touchedAccountIds: [],
      event: { type: "money_journal_entry.updated", aggregateType: "money_journal_entry", aggregateId: id, payload: snapshot(entry), effectiveOn: null },
      apply: async (tx) => {
        const current = await readOne(tx, userId, id, true);
        if (!current) throw new NotFoundError("Journal entry", id);
        await checkLinks(tx, userId, valid);
        await tx.update(moneyJournalEntries).set({ ...values(valid), updatedAt: now })
          .where(and(eq(moneyJournalEntries.userId, userId.value), eq(moneyJournalEntries.id, id), isNull(moneyJournalEntries.deletedAt)));
        return { result: entry, after: snapshot(entry), before: snapshot(current) };
      },
    });
  }

  async tombstone(userId: UserId, id: string): Promise<void> {
    this.owner(userId);
    const now = this.context.clock.now();
    await new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "SOFT_DELETE",
      entityType: "money_journal_entry",
      entityId: id,
      before: null,
      touchedAccountIds: [],
      event: { type: "money_journal_entry.removed", aggregateType: "money_journal_entry", aggregateId: id, payload: { id }, effectiveOn: null },
      apply: async (tx) => {
        const current = await readOne(tx, userId, id, true);
        if (!current) throw new NotFoundError("Journal entry", id);
        await tx.update(moneyJournalEntries).set({ deletedAt: now, updatedAt: now })
          .where(and(eq(moneyJournalEntries.userId, userId.value), eq(moneyJournalEntries.id, id), isNull(moneyJournalEntries.deletedAt)));
        return { result: undefined, after: null, before: snapshot(current) };
      },
    });
  }

  async restore(userId: UserId, id: string): Promise<MoneyJournalEntry> {
    this.owner(userId);
    const now = this.context.clock.now();
    return new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "RESTORE",
      entityType: "money_journal_entry",
      entityId: id,
      before: null,
      touchedAccountIds: [],
      event: { type: "money_journal_entry.restored", aggregateType: "money_journal_entry", aggregateId: id, payload: { id }, effectiveOn: null },
      apply: async (tx) => {
        const removed = await readOne(tx, userId, id, false);
        if (!removed) throw new NotFoundError("Removed journal entry", id);
        // A link that has since gone (or changed owner) refuses the restore with its reason.
        try {
          await checkLinks(tx, userId, removed);
        } catch (error) {
          if (error instanceof NotFoundError) throw new DomainError("MONEY_JOURNAL_REFUSED", "Something this entry was linked to no longer exists; it cannot be restored as it was.");
          throw error;
        }
        await tx.update(moneyJournalEntries).set({ deletedAt: null, updatedAt: now })
          .where(and(eq(moneyJournalEntries.userId, userId.value), eq(moneyJournalEntries.id, id)));
        return { result: removed, after: snapshot(removed), before: { ...snapshot(removed), deleted: true } };
      },
    });
  }
}

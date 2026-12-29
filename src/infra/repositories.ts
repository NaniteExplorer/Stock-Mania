/**
 * Every Drizzle repository, one class each, plus the row-to-entity mappers they
 * own. Consolidated from five files under `infrastructure/`.
 *
 * This is the only layer that knows SQL. The interfaces it implements are
 * declared in `domain/`, next to the aggregates they serve, so the dependency
 * arrow points inward: `infra` -> `domain`, never the reverse.
 *
 * Phase 1f adds the remaining repositories, routes every read through the
 * soft-delete views, and puts each mutation behind a UnitOfWork that writes an
 * audit event.
 */

import { AppError, FixedClock, Result, SystemClock, UserId, ValidationError, newUuid } from "@/core/kernel";
import { UnitOfWork, newRequestContext } from "@/infra/unit-of-work";
import { Currency, Money } from "@/core/money";
import { Count, Days, DaySpan, Months, Ordinal, SortKey } from "@/core/units";
import { CalendarDate, DateRange, FinancialYear } from "@/core/time";
import { Account, AccountCode, AccountId, AccountRepository, AccountSubtype, AccountType, AccountTypeName, NET_WORTH_EXCLUDED_CODES, PostingDirection } from "@/domain/accounts";
import { BillingCycleRule, CardTerms, CardTermsRepository } from "@/domain/assets";
import { EarnedIncomePolicy } from "@/domain/earned-income";
import { CashBoundaryPolicy, MonthlyCashFlowAccumulator } from "@/domain/cash-boundary";
import { DepositContributionInput, DepositProduct, DepositStore, DepositTermsInput, type DepositTermsPatch, EmployeeProvidentFund, FixedDeposit, NationalPensionSystem, PublicProvidentFund, RecurringDeposit } from "@/domain/deposits";
import type { DepositEvent, DepositEventStore, NewDepositEvent } from "@/domain/deposit-events";
import { LEGACY_ROW_PREFIX, actualInterestByFinancialYear, deriveSipConfigRows, effectiveRows, npsUnitsFromRows, yearTotals, sipFromJson, sipToJson, type NewSchemeRow, type SchemeAccountRows, type SchemeContributionStore, type SchemeKind, type SchemeRow, type SipConfig } from "@/domain/scheme-contribution";
import { Loan, LoanStore, LoanTermsInput, StoredLoanTerms, loanFor } from "@/domain/loans";
import { InstrumentId, InstrumentKind, InstrumentProps, InstrumentRepository, MarketInstrument } from "@/domain/instruments";
import { Institution, InstitutionId, InstitutionKind, InstitutionRepository, normaliseInstitutionName } from "@/domain/institutions";
import { Disposal, Lot, LotFxStamp, LotId, LotRepository, StoredLotMatch, TradeVoidPlan, TradeRecord } from "@/domain/lots";
import { CorporateActionRepository, StoredCorporateAction } from "@/domain/corporate";
import type { InvestmentActivityQuery, InvestmentEvent } from "@/domain/investment-activity";
import { StoredTaxSettings, TaxSettingsRepository } from "@/domain/tax";
import type {
  CachedProjection,
  JournalReplaySource,
  JournalSum,
  UnbalancedEntry,
} from "@/app/reproducibility.usecases";
import { Bar, BarGranularity, BarRepository, makeBar, weekdayGaps } from "@/domain/analysis";
import { GoldLease, GoldLeaseRepository, LeaseId, LeaseStatus, PayoutFrequency, PayoutMode } from "@/domain/leasing";
import { Percentage, Quantity, Rate, UnitPrice } from "@/core/numeric";
import { FxQuote, FxRateRepository, PriceDivergence, PriceSourceType, Quote, QuoteRepository, QuoteType, StoredFxRate } from "@/domain/pricing";
import {
  CatalogCandidate,
  CatalogInstrumentId,
  CatalogProviderMapping,
  CatalogSnapshot,
  InstrumentCatalogRepository,
  MoneycontrolScIdRow,
  QUOTE_KEY_REVALIDATION_INTERVAL_MS,
  QuoteKeyResolution,
  normalizeCatalogText,
  verifiedIsin,
} from "@/domain/instrument-catalog";
import { AccountBalance, AccountFlow, BalanceQuery, MonthlyFlow, Posting, PostingId, PostingStatus, StoredTransaction, Transaction, TransactionId, TransactionKind, TransactionPage, TransactionQuery, TransactionRepository, TransactionSource, TypeTotals, RestoreRefusedError, TombstoneRefusedError, TransactionAlreadyReversedError, UNDO_MESSAGES, UndoRefusedError, restoreRefusal, tombstoneRefusal, undoPlan, type AuditOptions, type SaveBatchOptions, type BatchAction, type BatchEntry, type InvertedBatch, type RestoreFacts } from "@/domain/transactions";
import type { AccountMovementSource, LedgerMovement } from "@/domain/balance-health";
import { BudgetRepository, CategoryRuleRepository, ImportBatchSourceClassifier, ImportBatchPage, ImportBatchPageQuery, ImportBatchRecord, ImportBatchStats, ImportBatchStatus, ImportCoverageCell, ImportDiagnostics, ImportRepository, ImportRowStatus, RowStatusPatch, ImportTrust, KeywordRule, MovementIntent, RowDirection, SelfPayeeQuery, StagedRow, StoredBudget, type PendingImportBatch } from "@/domain/banking";
import { RateTimeline, officialTimelines, type OfficialRateRow, type OfficialRateScheme, type OfficialRateStore } from "@/domain/scheme-rate-history";
import { auditEvents, goldLeases, institutions, users as usersTable, ledgerEvents, netWorthSnapshots, projectionCache, taxSettings, priceBars, budgets, categoryRules, corporateActions, counterparties, creditCardTerms, depositContributions, depositEvents, depositTerms, schemeContributions, fxRates, importBatches, importRows, instrumentCatalog, instrumentCatalogFetches, instrumentCatalogLinks, instrumentCatalogListings, instrumentProviderMappings, instruments, ledgerAccounts, loanPrepayments, loanTerms, lotMatches, lots, npsHoldings, officialSchemeRates, postings, priceDivergences, priceQuotes, schemeRates, trades, transactions } from "@/infra/db/schema";
import { Database } from "@/infra/db/client";
import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, isNull, like, lt, lte, max, min, ne, or, sql } from "drizzle-orm";
/* ═══ AccountMapper ═══════════════════════════════════════════════════ */

type AccountRow = typeof ledgerAccounts.$inferSelect;
type AccountInsert = typeof ledgerAccounts.$inferInsert;

/**
 * Translates between the `ledger_accounts` row and the `Account` entity.
 *
 * Mappers exist so the domain never has to accommodate the storage shape. That
 * boundary is what keeps `Account` free of nullable primitives and lets the
 * database use whatever representation SQLite is good at — and it is where a
 * future move to Postgres would be absorbed.
 */
export const AccountMapper = {
  toDomain(row: AccountRow): Account {
    return Account.rehydrate({
      id: AccountId.from(row.id),
      userId: UserId.from(row.userId),
      code: AccountCode.parse(row.code),
      name: row.name,
      type: AccountType.of(row.type),
      subtype: (row.subtype as AccountSubtype | null) ?? null,
      parentId: row.parentId ? AccountId.from(row.parentId) : null,
      currency: Currency.of(row.currency),
      institution: row.institution,
      accountNumberSuffix: row.accountNumberSuffix,
      isClosed: row.isClosed,
      isSystem: row.isSystem,
      sortOrder: SortKey(row.sortOrder),
    });
  },

  toRow(account: Account): AccountInsert {
    return {
      id: account.id.value,
      userId: account.userId.value,
      code: account.code.toString(),
      name: account.name,
      type: account.type.name,
      subtype: account.subtype,
      parentId: account.parentId?.value ?? null,
      currency: account.currency.code,
      institution: account.institution,
      accountNumberSuffix: account.accountNumberSuffix,
      isClosed: account.isClosed,
      isSystem: account.isSystem,
      sortOrder: account.sortOrder,
      updatedAt: new Date(),
    };
  },
};

/* ═══ TransactionMapper ═══════════════════════════════════════════════ */

type TxnRow = typeof transactions.$inferSelect;
type TxnInsert = typeof transactions.$inferInsert;
type PostingRow = typeof postings.$inferSelect;
type PostingInsert = typeof postings.$inferInsert;

/**
 * Translates between the `transactions` + `postings` rows and the `Transaction`
 * aggregate.
 *
 * Always both tables together. Rehydrating a transaction without its postings
 * would produce an object that fails its own constructor, so there is no method
 * here that maps one without the other.
 *
 * It rehydrates to {@link StoredTransaction}, not to the subclass that wrote the
 * row. That is the honest mapping: the row carries the postings and the type, and
 * a `Sell` needs the lots it consumed, which live in `lots` rather than here.
 * Reconstructing a `Sell` from two postings would have to invent a disposal list,
 * and an invented cost basis is a wrong tax number.
 */
export const TransactionMapper = {
  toDomain(txn: TxnRow, postingRows: readonly PostingRow[]): Transaction {
    return StoredTransaction.rehydrate({
      id: TransactionId.from(txn.id),
      kind: txn.txnType as TransactionKind,
      context: {
        userId: UserId.from(txn.userId),
        txnDate: CalendarDate.parse(txn.txnDate),
        description: txn.description,
        settlementDate: txn.settlementDate ? CalendarDate.parse(txn.settlementDate) : null,
        counterpartyId: txn.counterpartyId,
        txnSource: txn.source as TransactionSource,
        reference: txn.reference,
        externalId: txn.externalId,
        importBatchId: txn.importBatchId,
        fingerprint: txn.fingerprint,
        isForecast: txn.isForecast,
      },
      postings: postingRows.map((row) =>
        Posting.rehydrate({
          id: PostingId.from(row.id),
          accountId: AccountId.from(row.accountId),
          direction: row.direction as PostingDirection,
          amount: Money.fromMinor(row.amountMinor, Currency.of(row.currency)),
          seq: Ordinal(row.seq),
          memo: row.memo,
          instrumentId: row.instrumentId,
          quantity: row.quantityScaled === null ? null : Quantity.fromScaled(row.quantityScaled),
          unitCost:
            row.unitCostMinor === null
              ? null
              : Money.fromMinor(row.unitCostMinor, Currency.of(row.currency)),
          categoryId: row.categoryId,
          status: row.status as PostingStatus,
        }),
      ),
      reversesTransactionId: txn.reversesTransactionId
        ? TransactionId.from(txn.reversesTransactionId)
        : null,
    });
  },

  /** Groups flat rows into one aggregate per transaction, preserving order. */
  toDomainMany(txnRows: readonly TxnRow[], postingRows: readonly PostingRow[]): Transaction[] {
    const byTransaction = new Map<string, PostingRow[]>();
    for (const posting of postingRows) {
      const bucket = byTransaction.get(posting.transactionId);
      if (bucket) bucket.push(posting);
      else byTransaction.set(posting.transactionId, [posting]);
    }
    return txnRows.map((txn) => TransactionMapper.toDomain(txn, byTransaction.get(txn.id) ?? []));
  },

  toTransactionRow(txn: Transaction): TxnInsert {
    const context = txn.context;
    return {
      id: txn.id.value,
      userId: txn.userId.value,
      txnType: txn.kind,
      txnDate: txn.txnDate.toISO(),
      settlementDate: context.settlementDate?.toISO() ?? null,
      description: txn.description,
      source: context.txnSource ?? "MANUAL",
      reference: context.reference ?? null,
      externalId: context.externalId ?? null,
      counterpartyId: context.counterpartyId ?? null,
      importBatchId: context.importBatchId ?? null,
      reversesTransactionId: txn.reversesTransactionId?.value ?? null,
      isForecast: context.isForecast ?? false,
      fingerprint: context.fingerprint ?? null,
    };
  },

  toPostingRows(txn: Transaction): PostingInsert[] {
    return txn.postings().map((posting) => ({
      id: posting.id.value,
      transactionId: txn.id.value,
      accountId: posting.accountId.value,
      direction: posting.direction,
      // `Money` already holds the exact integer this column wants.
      amountMinor: posting.amount.toMinorNumber(),
      currency: posting.amount.currency.code,
      seq: posting.seq,
      memo: posting.memo,
      instrumentId: posting.instrumentId,
      quantityScaled: posting.quantity?.toScaledNumber() ?? null,
      unitCostMinor: posting.unitCost?.toMinorNumber() ?? null,
      categoryId: posting.categoryId,
      status: posting.status,
    }));
  },
};

/* ═══ DrizzleAccountRepository ════════════════════════════════════════ */

/**
 * libSQL implementation of {@link AccountRepository}.
 *
 * The only layer in the ledger that knows SQL exists. Every query filters on
 * `userId` in the same `and(...)` as its other conditions — never as an
 * afterthought — so there is no code path that can return another user's rows.
 */
export class DrizzleAccountRepository implements AccountRepository {
  constructor(private readonly db: Database) {}

  async save(account: Account): Promise<void> {
    const row = AccountMapper.toRow(account);
    await this.db
      .insert(ledgerAccounts)
      .values(row)
      .onConflictDoUpdate({ target: ledgerAccounts.id, set: row });
  }

  async insertNew(account: Account): Promise<void> {
    await this.db.insert(ledgerAccounts).values(AccountMapper.toRow(account));
  }

  async saveMany(accounts: readonly Account[]): Promise<void> {
    if (accounts.length === 0) return;
    const rows = accounts.map((account) => AccountMapper.toRow(account));
    // One statement, one transaction: seeding the chart either lands whole or not
    // at all, so a failure cannot leave a half-built tree with dangling parents.
    await this.db.insert(ledgerAccounts).values(rows).onConflictDoNothing();
  }

  async findById(userId: UserId, id: AccountId): Promise<Account | null> {
    const [row] = await this.db
      .select()
      .from(ledgerAccounts)
      .where(and(eq(ledgerAccounts.userId, userId.value), isNull(ledgerAccounts.deletedAt), eq(ledgerAccounts.id, id.value)))
      .limit(1);
    return row ? AccountMapper.toDomain(row) : null;
  }

  async findByCode(userId: UserId, code: AccountCode): Promise<Account | null> {
    const [row] = await this.db
      .select()
      .from(ledgerAccounts)
      .where(and(eq(ledgerAccounts.userId, userId.value), isNull(ledgerAccounts.deletedAt), eq(ledgerAccounts.code, code.toString())))
      .limit(1);
    return row ? AccountMapper.toDomain(row) : null;
  }

  async findManyByCodes(userId: UserId, codes: readonly AccountCode[]): Promise<Account[]> {
    if (codes.length === 0) return [];
    const rows = await this.db
      .select()
      .from(ledgerAccounts)
      .where(
        and(
          eq(ledgerAccounts.userId, userId.value), isNull(ledgerAccounts.deletedAt),
          inArray(
            ledgerAccounts.code,
            codes.map((code) => code.toString()),
          ),
        ),
      );
    return rows.map(AccountMapper.toDomain);
  }

  async list(userId: UserId, options?: { includeClosed?: boolean }): Promise<Account[]> {
    const rows = await this.db
      .select()
      .from(ledgerAccounts)
      .where(
        and(
          eq(ledgerAccounts.userId, userId.value), isNull(ledgerAccounts.deletedAt),
          options?.includeClosed ? undefined : eq(ledgerAccounts.isClosed, false),
        ),
      )
      .orderBy(asc(ledgerAccounts.sortOrder), asc(ledgerAccounts.code));
    return rows.map(AccountMapper.toDomain);
  }

  async listByType(
    userId: UserId,
    type: AccountType,
    options?: { includeClosed?: boolean },
  ): Promise<Account[]> {
    const rows = await this.db
      .select()
      .from(ledgerAccounts)
      .where(
        and(
          eq(ledgerAccounts.userId, userId.value), isNull(ledgerAccounts.deletedAt),
          eq(ledgerAccounts.type, type.name),
          options?.includeClosed ? undefined : eq(ledgerAccounts.isClosed, false),
        ),
      )
      .orderBy(asc(ledgerAccounts.sortOrder), asc(ledgerAccounts.code));
    return rows.map(AccountMapper.toDomain);
  }

  /**
   * Every account beneath `id`, at any depth.
   *
   * Uses a recursive CTE rather than N round trips per level: the tree is walked
   * once inside the database, which matters because this runs on every re-parent
   * to check for a cycle.
   */
  async descendantsOf(userId: UserId, id: AccountId): Promise<Account[]> {
    const rows = await this.db.all<typeof ledgerAccounts.$inferSelect>(sql`
      WITH RECURSIVE subtree(id) AS (
        SELECT id FROM ${ledgerAccounts}
          WHERE parent_id = ${id.value} AND user_id = ${userId.value}
        UNION
        SELECT a.id FROM ${ledgerAccounts} a
          JOIN subtree s ON a.parent_id = s.id
          WHERE a.user_id = ${userId.value}
      )
      SELECT a.* FROM ${ledgerAccounts} a JOIN subtree s ON a.id = s.id
    `);
    return rows.map(AccountMapper.toDomain);
  }

  /**
   * How many postings this account still has — the number the delete controls
   * are gated on.
   *
   * It joins `transactions` for the same reason every balance query does: a
   * posting whose transaction is tombstoned is not there any more. Without that
   * join, an account whose history had already been deleted still reported its
   * old posting count, so the app refused to delete it as non-empty *and* offered
   * to delete a history that was already gone — a dead end with no way out of it
   * from the UI.
   */
  async countPostings(userId: UserId, id: AccountId): Promise<Count> {
    const [row] = await this.db
      .select({ total: count() })
      .from(postings)
      .innerJoin(ledgerAccounts, eq(postings.accountId, ledgerAccounts.id))
      .innerJoin(transactions, eq(postings.transactionId, transactions.id))
      .where(
        and(
          eq(postings.accountId, id.value),
          eq(ledgerAccounts.userId, userId.value),
          isNull(postings.deletedAt),
          isNull(transactions.deletedAt),
          isNull(ledgerAccounts.deletedAt),
        ),
      );
    return Count(row?.total ?? 0);
  }

  /**
   * Every account's live posting count in one grouped query — the list page's
   * replacement for calling {@link countPostings} once per row. Same joins and
   * tombstone rules; accounts with no postings are simply absent (read as 0).
   */
  async countPostingsByAccount(userId: UserId): Promise<ReadonlyMap<string, Count>> {
    const rows = await this.db
      .select({ accountId: postings.accountId, total: count() })
      .from(postings)
      .innerJoin(ledgerAccounts, eq(postings.accountId, ledgerAccounts.id))
      .innerJoin(transactions, eq(postings.transactionId, transactions.id))
      .where(
        and(
          eq(ledgerAccounts.userId, userId.value),
          isNull(postings.deletedAt),
          isNull(transactions.deletedAt),
          isNull(ledgerAccounts.deletedAt),
        ),
      )
      .groupBy(postings.accountId);
    return new Map(rows.map((row) => [row.accountId, Count(row.total)]));
  }

  /**
   * Every account's most recent live transaction date, in one grouped query.
   * Same tombstone rules as {@link countPostingsByAccount}; no postings means absent.
   */
  async lastPostingDatesByAccount(userId: UserId): Promise<ReadonlyMap<string, CalendarDate>> {
    const rows = await this.db
      .select({ accountId: postings.accountId, latest: max(transactions.txnDate) })
      .from(postings)
      .innerJoin(ledgerAccounts, eq(postings.accountId, ledgerAccounts.id))
      .innerJoin(transactions, eq(postings.transactionId, transactions.id))
      .where(
        and(
          eq(ledgerAccounts.userId, userId.value),
          isNull(postings.deletedAt),
          isNull(transactions.deletedAt),
          isNull(ledgerAccounts.deletedAt),
        ),
      )
      .groupBy(postings.accountId);
    return new Map(
      rows.flatMap((row) => (row.latest ? [[row.accountId, CalendarDate.parse(String(row.latest))] as const] : [])),
    );
  }

  /**
   * Soft delete — invariant A03.
   *
   * Was a hard `DELETE`, which the A03 guard caught. Deleting an account with
   * postings would either cascade away history or fail on the restrict, and
   * neither is what "remove this from my list" should mean. The row stays,
   * `deletedAt` is stamped, and every read filters it.
   */
  async softDelete(userId: UserId, id: AccountId, at: Date): Promise<void> {
    await this.db
      .update(ledgerAccounts)
      .set({ deletedAt: at })
      .where(and(eq(ledgerAccounts.userId, userId.value), eq(ledgerAccounts.id, id.value)));
  }

  /** Undo of the above. Possible precisely because nothing was destroyed. */
  async restore(userId: UserId, id: AccountId): Promise<void> {
    await this.db
      .update(ledgerAccounts)
      .set({ deletedAt: null })
      .where(and(eq(ledgerAccounts.userId, userId.value), eq(ledgerAccounts.id, id.value)));
  }
}

/* ═══ DrizzleTransactionRepository ════════════════════════════════════════ */

/** SQLite caps parameters per statement; batch anything unbounded. */
const PARAM_CHUNK = 400;

/**
 * libSQL implementation of {@link TransactionRepository}.
 *
 * Entries and their postings are always written inside a single transaction. That
 * is not a nicety: a half-written txn is an unbalanced txn, which is the one
 * state the whole design exists to make impossible. `Transaction`'s constructor
 * guards the in-memory shape; this transaction guards the stored one.
 */
/** The audit entity type of a ledger transaction — what `batch()` reads back. */
const TXN_ENTITY = "transaction";

export class DrizzleTransactionRepository implements TransactionRepository {
  constructor(private readonly db: Database) {}

  async save(txn: Transaction): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.insert(transactions).values(TransactionMapper.toTransactionRow(txn));
      await tx.insert(postings).values(TransactionMapper.toPostingRows(txn));
    });
  }

  async saveMany(txns: readonly Transaction[]): Promise<void> {
    if (txns.length === 0) return;
    await this.db.transaction(async (tx) => {
      // Chunked so a large import does not exceed the statement parameter limit,
      // while still being one transaction overall — an import lands whole.
      for (let i = 0; i < txns.length; i += 50) {
        const batch = txns.slice(i, i + 50);
        await tx.insert(transactions).values(batch.map(TransactionMapper.toTransactionRow));
        await tx.insert(postings).values(batch.flatMap(TransactionMapper.toPostingRows));
      }
    });
  }

  /**
   * Live transactions a pull source posted, by `externalId` prefix — what a
   * mutable source (Wallet) diffs against. Implements `SourceEntryQuery`.
   */
  async findLiveByExternalIdPrefix(
    userId: UserId,
    prefix: string,
  ): Promise<{ transactionId: string; externalId: string; fingerprint: string | null }[]> {
    const escaped = prefix.replace(/[\\%_]/g, (c) => `\\${c}`);
    const rows = await this.db
      .select({ id: transactions.id, externalId: transactions.externalId, fingerprint: transactions.fingerprint })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId.value),
          isNull(transactions.deletedAt),
          sql`${transactions.externalId} LIKE ${escaped + "%"} ESCAPE '\\'`,
        ),
      );
    return rows.flatMap((row) =>
      row.externalId ? [{ transactionId: row.id, externalId: row.externalId, fingerprint: row.fingerprint }] : [],
    );
  }

  /**
   * Whether any live transaction from a pull source (by `externalId` prefix)
   * still posts to this account. Scopes the Wallet history guard to the
   * account a source is leaving, rather than to every Wallet import.
   */
  async hasLiveImportsOn(userId: UserId, prefix: string, accountId: string): Promise<boolean> {
    const escaped = prefix.replace(/[\\%_]/g, (c) => `\\${c}`);
    const [row] = await this.db
      .select({ id: transactions.id })
      .from(transactions)
      .innerJoin(postings, eq(postings.transactionId, transactions.id))
      .where(
        and(
          eq(transactions.userId, userId.value),
          isNull(transactions.deletedAt),
          isNull(postings.deletedAt),
          eq(postings.accountId, accountId),
          sql`${transactions.externalId} LIKE ${escaped + "%"} ESCAPE '\\'`,
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async findById(userId: UserId, id: TransactionId): Promise<Transaction | null> {
    const [txn] = await this.db
      .select()
      .from(transactions)
      .where(and(eq(transactions.userId, userId.value), isNull(transactions.deletedAt), eq(transactions.id, id.value)))
      .limit(1);
    if (!txn) return null;

    const postingRows = await this.db
      .select()
      .from(postings)
      .where(eq(postings.transactionId, txn.id))
      .orderBy(asc(postings.seq));

    return TransactionMapper.toDomain(txn, postingRows);
  }

  async find(userId: UserId, query: TransactionQuery): Promise<TransactionPage> {
    const conditions = [eq(transactions.userId, userId.value)];
    // Tombstones stay hidden unless asked for: the evidence an undo leaves sits behind this filter.
    if (query.removed === "ONLY") conditions.push(isNotNull(transactions.deletedAt));
    else if (query.removed !== "INCLUDE") conditions.push(isNull(transactions.deletedAt));

    if (query.range) {
      conditions.push(gte(transactions.txnDate, query.range.start.toISO()));
      conditions.push(lte(transactions.txnDate, query.range.end.toISO()));
    }
    if (query.kinds?.length) {
      conditions.push(inArray(transactions.txnType, [...query.kinds]));
    }
    if (query.importBatchId) {
      conditions.push(eq(transactions.importBatchId, query.importBatchId));
    }
    if (query.search?.trim()) {
      const term = `%${query.search.trim().toLowerCase()}%`;
      conditions.push(
        or(
          like(sql`lower(${transactions.description})`, term),
          like(sql`lower(coalesce(${transactions.reference}, ''))`, term),
        )!,
      );
    }
    if (query.accountIds?.length) {
      // Entries touching any of these accounts. A subquery keeps the result one
      // row per txn — a join would duplicate an txn that has two matching legs.
      conditions.push(
        sql`${transactions.id} IN (
          SELECT ${postings.transactionId} FROM ${postings}
          WHERE ${inArray(
            postings.accountId,
            query.accountIds.map((id) => id.value),
          )}
        )`,
      );
    }

    const where = and(...conditions);

    const [[totals], txnRows] = await Promise.all([
      this.db.select({ total: count() }).from(transactions).where(where),
      this.db
        .select()
        .from(transactions)
        .where(where)
        .orderBy(desc(transactions.txnDate), desc(transactions.createdAt))
        .limit(query.limit ?? 100)
        .offset(query.offset ?? 0),
    ]);

    if (txnRows.length === 0) {
      return { transactions: [], totalCount: Count(totals?.total ?? 0) };
    }

    const postingRows = await this.db
      .select()
      .from(postings)
      .where(
        inArray(
          postings.transactionId,
          txnRows.map((row) => row.id),
        ),
      )
      .orderBy(asc(postings.seq));

    return {
      transactions: TransactionMapper.toDomainMany(txnRows, postingRows),
      totalCount: Count(totals?.total ?? 0),
    };
  }

  async existsWithFingerprint(userId: UserId, fingerprint: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: transactions.id })
      .from(transactions)
      .where(
        and(eq(transactions.userId, userId.value), isNull(transactions.deletedAt), eq(transactions.fingerprint, fingerprint)),
      )
      .limit(1);
    return row !== undefined;
  }

  async findExistingFingerprints(
    userId: UserId,
    fingerprints: readonly string[],
  ): Promise<ReadonlySet<string>> {
    const found = new Set<string>();
    for (let i = 0; i < fingerprints.length; i += PARAM_CHUNK) {
      const chunk = fingerprints.slice(i, i + PARAM_CHUNK);
      const rows = await this.db
        .select({ fingerprint: transactions.fingerprint })
        .from(transactions)
        .where(
          and(eq(transactions.userId, userId.value), isNull(transactions.deletedAt), inArray(transactions.fingerprint, chunk)),
        );
      for (const row of rows) {
        if (row.fingerprint) found.add(row.fingerprint);
      }
    }
    return found;
  }

  async hasReversal(userId: UserId, id: TransactionId): Promise<boolean> {
    const [row] = await this.db
      .select({ id: transactions.id })
      .from(transactions)
      .where(
        and(eq(transactions.userId, userId.value), isNull(transactions.deletedAt), eq(transactions.reversesTransactionId, id.value)),
      )
      .limit(1);
    return row !== undefined;
  }

  /**
   * Undoes an import — invariant A03, and the reason it matters here.
   *
   * This was a hard `DELETE` relying on `ON DELETE CASCADE` to take the postings
   * with it. That destroyed the evidence of what was imported, so "undo the
   * import and tell me what it had done" was unanswerable. Stamping `deletedAt`
   * keeps the rows; the postings are excluded by the same filter through their
   * txn.
   */
  async softDeleteByImportBatch(
    userId: UserId,
    importBatchId: string,
    at: Date,
    options?: AuditOptions,
  ): Promise<Count> {
    // One audited batch (task 2.2): the whole import undoes as one unit, its legs go
    // with it, and a reconciled leg refuses the lot (L10) rather than half-undoing it.
    return this.audited(userId, at, options, async (uow, q) => {
      const live = await q
        .select({ id: transactions.id })
        .from(transactions)
        .where(
          and(
            eq(transactions.userId, userId.value),
            eq(transactions.importBatchId, importBatchId),
            isNull(transactions.deletedAt),
          ),
        );
      await this.tombstoneAll(uow, q, userId, live.map((row) => row.id), at, true);
      return Count(live.length);
    });
  }

  async softDeleteMany(
    userId: UserId,
    ids: readonly TransactionId[],
    at: Date,
    options?: AuditOptions,
  ): Promise<{ requestId: string; count: Count }> {
    return this.audited(userId, at, options, async (uow, q, requestId) => {
      const unique = [...new Set(ids.map((id) => id.value))];
      await this.tombstoneAll(uow, q, userId, unique, at, true);
      return { requestId, count: Count(unique.length) };
    });
  }

  async saveBatch(
    userId: UserId,
    txns: readonly Transaction[],
    at: Date,
    options?: SaveBatchOptions,
  ): Promise<{ requestId: string }> {
    return this.audited(userId, at, options, async (uow, q, requestId) => {
      // Slice 3b: a new deposit's account and terms (+ SIP) go in first, in the
      // same transaction, so its postings can reference it and a failure anywhere
      // leaves no deposit behind.
      if (options?.openDeposit) {
        const { account, terms, sip } = options.openDeposit;
        if (account.userId.value !== userId.value) throw new Error("saveBatch: deposit belongs to another user");
        await q.insert(ledgerAccounts).values(AccountMapper.toRow(account));
        await q.insert(depositTerms).values(depositTermsRow(userId, terms, sip));
      }
      // Replace-in-place corrections (wallet reclassification): the originals are
      // tombstoned first, in the same SQL transaction and under the same request id,
      // so a replacement may reuse their externalId/fingerprint (live-unique) and the
      // pair commits, rolls back and undoes as one unit. Strict: an unknown,
      // already-removed or reconciled original refuses the whole batch.
      const replaced = [...new Set(options?.tombstoneTransactionIds ?? [])];
      if (replaced.length > 0) await this.tombstoneAll(uow, q, userId, replaced, at, true);
      for (const txn of txns) {
        if (txn.userId.value !== userId.value) throw new Error("saveBatch: transaction belongs to another user");
        // Checked inside the transaction (slice 2b repair): two concurrent reversals
        // of one original cannot both commit — SQLite serialises the writers.
        if (txn.reversesTransactionId) {
          const [already] = await q
            .select({ id: transactions.id })
            .from(transactions)
            .where(and(eq(transactions.userId, userId.value), isNull(transactions.deletedAt), eq(transactions.reversesTransactionId, txn.reversesTransactionId.value)))
            .limit(1);
          if (already) throw new TransactionAlreadyReversedError();
        }
        const legs = TransactionMapper.toPostingRows(txn);
        await uow.mutateAtomic({
          action: txn.isReversal ? "REVERSE" : "CREATE",
          entityType: TXN_ENTITY,
          entityId: txn.id.value,
          before: null,
          event: {
            type: txn.isReversal ? "TransactionReversed" : "TransactionRecorded",
            aggregateType: TXN_ENTITY,
            aggregateId: txn.id.value,
            payload: { transactionId: txn.id.value, reverses: txn.reversesTransactionId?.value ?? null },
            effectiveOn: txn.txnDate,
          },
          touchedAccountIds: [...new Set(legs.map((leg) => leg.accountId))],
          apply: async (tx) => {
            await tx.insert(transactions).values(TransactionMapper.toTransactionRow(txn));
            await tx.insert(postings).values(legs);
            return { result: undefined, after: { at: at.toISOString() } };
          },
        });
      }
      // Same SQL transaction as the postings: a row is linked exactly when its
      // transaction exists. Scoped by user, so a foreign row id updates nothing.
      for (const link of options?.importRowLinks ?? []) {
        await q
          .update(importRows)
          .set({ matchedTransactionId: link.transactionId, matchPass: null, updatedAt: at })
          .where(and(eq(importRows.userId, userId.value), eq(importRows.id, link.rowId)));
      }
      // D1: the lifecycle fact commits with its legs, under the same undo unit.
      const lifecycle = [...(options?.depositEvent ? [options.depositEvent] : []), ...(options?.depositEvents ?? [])];
      if (lifecycle.length > 0) {
        const inBatch = new Set(txns.map((txn) => txn.id.value));
        for (const event of lifecycle) {
          const linked = [event.transactionId, event.interestTransactionId].filter((id): id is string => id !== null);
          if (linked.length === 0 || linked.some((id) => !inBatch.has(id))) {
            throw new Error("saveBatch: depositEvent must link transactions in this batch");
          }
        }
        for (const event of lifecycle) await insertDepositEvent(q, userId, event, at);
      }
      const dropIds = [...new Set(options?.tombstoneDepositEventIds ?? [])];
      if (dropIds.length > 0) {
        const dropped = await q
          .update(depositEvents)
          .set({ deletedAt: at })
          .where(and(eq(depositEvents.userId, userId.value), inArray(depositEvents.id, dropIds), isNull(depositEvents.deletedAt)))
          .returning({ id: depositEvents.id });
        // A concurrent remove got there first: roll the reversal back with it.
        if (dropped.length !== dropIds.length) throw new ValidationError("That record was already removed.");
      }
      // Slice 3: scheme contribution rows commit (and roll back) with their legs.
      const schemeDrop = [...new Set(options?.tombstoneSchemeContributionIds ?? [])];
      if (schemeDrop.length > 0) {
        const dropped = await q
          .update(schemeContributions)
          .set({ deletedAt: at })
          .where(and(eq(schemeContributions.userId, userId.value), inArray(schemeContributions.id, schemeDrop), isNull(schemeContributions.deletedAt)))
          .returning({ id: schemeContributions.id });
        if (dropped.length !== schemeDrop.length) throw new ValidationError("That contribution was already removed.");
      }
      if ((options?.schemeContributions ?? []).length > 0) {
        const inBatch = new Set(txns.map((txn) => txn.id.value));
        for (const row of options?.schemeContributions ?? []) {
          const linked = [row.transactionId, row.equityTransactionId].filter((id): id is string => id !== null);
          if (row.kind !== "SIP_SKIP" && (linked.length === 0 || linked.some((id) => !inBatch.has(id)))) {
            throw new Error("saveBatch: a scheme contribution must link transactions in this batch");
          }
          await insertSchemeRow(q, userId, row);
        }
      }
      return { requestId };
    });
  }

  async batch(userId: UserId, requestId: string): Promise<readonly BatchEntry[]> {
    return this.batchIn(this.db, userId, requestId);
  }

  async invertBatch(userId: UserId, requestId: string, at: Date, options?: AuditOptions): Promise<InvertedBatch> {
    return this.audited(userId, at, options, async (uow, q, undoRequestId) => {
      const plan = undoPlan(await this.batchIn(q, userId, requestId), at);
      if (plan instanceof UndoRefusedError) throw plan;
      const ids = plan.map((step) => step.transactionId);
      if (await this.touchedSinceIn(q, userId, requestId, ids)) {
        throw new UndoRefusedError("SUPERSEDED", UNDO_MESSAGES.SUPERSEDED);
      }
      const tombstoned = plan.filter((step) => step.op === "TOMBSTONE").map((step) => step.transactionId);
      const restored = plan.filter((step) => step.op === "RESTORE").map((step) => step.transactionId);
      try {
        await this.tombstoneAll(uow, q, userId, tombstoned.map((id) => id.value), at, true);
        for (const id of restored) await this.restoreAudited(uow, q, userId, id.value, at);
      } catch (error) {
        if (error instanceof RestoreRefusedError || error instanceof TombstoneRefusedError) {
          throw new UndoRefusedError("BLOCKED", error.message, error);
        }
        throw error;
      }
      return { requestId: undoRequestId, tombstoned, restored };
    });
  }

  async touchedSince(userId: UserId, requestId: string, ids: readonly TransactionId[]): Promise<boolean> {
    return this.touchedSinceIn(this.db, userId, requestId, ids);
  }

  /** Live and removed rows alike: a sync's removals stay protected too (wallet-lock plan). */
  async externalIdsOf(userId: UserId, ids: readonly TransactionId[]): Promise<ReadonlyMap<string, string | null>> {
    const wanted = [...new Set(ids.map((id) => id.value))];
    if (wanted.length === 0) return new Map();
    const rows = await this.db
      .select({ id: transactions.id, externalId: transactions.externalId })
      .from(transactions)
      .where(and(eq(transactions.userId, userId.value), inArray(transactions.id, wanted)));
    return new Map(rows.map((row) => [row.id, row.externalId ?? null]));
  }

  /**
   * One SQL transaction whose audited steps each go through `mutateAtomic` (a
   * savepoint inside it) under one request id — the undo unit (ARCHITECTURE §10.2).
   * A throw anywhere rolls the whole batch back.
   */
  private async audited<T>(
    userId: UserId,
    at: Date,
    options: AuditOptions | undefined,
    work: (uow: UnitOfWork, q: Database, requestId: string) => Promise<T>,
  ): Promise<T> {
    const requestId = options?.requestId ?? newUuid();
    return this.db.transaction(async (tx) => {
      const q = tx as unknown as Database;
      const uow = new UnitOfWork(q, newRequestContext(userId.value, new FixedClock(at), { requestId }));
      return work(uow, q, requestId);
    });
  }

  private async batchIn(q: Database, userId: UserId, requestId: string): Promise<readonly BatchEntry[]> {
    const rows = await q
      .select({ entityId: auditEvents.entityId, action: auditEvents.action, afterJson: auditEvents.afterJson, at: auditEvents.at })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.userId, userId.value),
          eq(auditEvents.requestId, requestId),
          eq(auditEvents.entityType, TXN_ENTITY),
        ),
      )
      .orderBy(sql`rowid`);
    return rows
      .filter((row) => row.action !== "UPDATE")
      .map((row) => {
        let at = row.at;
        try {
          const after = row.afterJson ? (JSON.parse(row.afterJson) as { at?: string }) : null;
          if (after?.at) at = new Date(after.at);
        } catch {
          /* an after-image without a time: fall back to when it was written */
        }
        return { transactionId: TransactionId.from(row.entityId), action: row.action as BatchAction, at };
      });
  }

  private async touchedSinceIn(q: Database, userId: UserId, requestId: string, ids: readonly TransactionId[]): Promise<boolean> {
    if (ids.length === 0) return false;
    const values = ids.map((id) => id.value);
    const [mark] = await q
      .select({ seq: max(ledgerEvents.seq) })
      .from(ledgerEvents)
      .where(and(eq(ledgerEvents.userId, userId.value), eq(ledgerEvents.requestId, requestId)));
    if (mark?.seq == null) return false;
    for (let i = 0; i < values.length; i += PARAM_CHUNK) {
      const chunk = values.slice(i, i + PARAM_CHUNK);
      const [newer] = await q
        .select({ seq: ledgerEvents.seq })
        .from(ledgerEvents)
        .where(
          and(
            eq(ledgerEvents.userId, userId.value),
            gt(ledgerEvents.seq, mark.seq),
            eq(ledgerEvents.aggregateType, TXN_ENTITY),
            inArray(ledgerEvents.aggregateId, chunk),
          ),
        )
        .limit(1);
      if (newer) return true;
      // A reversal written outside the audited path still supersedes: a live row
      // that reverses one of these, and is not itself part of the batch.
      const reversals = await q
        .select({ id: transactions.id })
        .from(transactions)
        .where(
          and(
            eq(transactions.userId, userId.value),
            isNull(transactions.deletedAt),
            inArray(transactions.reversesTransactionId, chunk),
            gt(transactions.createdAt, sql`(SELECT max(${auditEvents.at}) FROM ${auditEvents} WHERE ${auditEvents.requestId} = ${requestId})`),
          ),
        )

      if (reversals.some((row) => !values.includes(row.id))) return true;
    }
    return false;
  }

  /**
   * Tombstones transactions and their legs, one audited `SOFT_DELETE` each. `strict`
   * refuses — before any write — an unknown or already-removed id and any reconciled
   * leg (L10), naming every blocking row.
   */
  private async tombstoneAll(
    uow: UnitOfWork,
    q: Database,
    userId: UserId,
    ids: readonly string[],
    at: Date,
    strict: boolean,
  ): Promise<void> {
    if (ids.length === 0) return;
    const rows: { id: string; deletedAt: Date | null; txnDate: string }[] = [];
    const legs: { transactionId: string; accountId: string; status: string }[] = [];
    for (let i = 0; i < ids.length; i += PARAM_CHUNK) {
      const chunk = ids.slice(i, i + PARAM_CHUNK);
      rows.push(
        ...(await q
          .select({ id: transactions.id, deletedAt: transactions.deletedAt, txnDate: transactions.txnDate })
          .from(transactions)
          .where(and(eq(transactions.userId, userId.value), inArray(transactions.id, chunk)))),
      );
      legs.push(
        ...(await q
          .select({ transactionId: postings.transactionId, accountId: postings.accountId, status: postings.status })
          .from(postings)
          .where(inArray(postings.transactionId, chunk))),
      );
    }
    const found = new Map(rows.map((row) => [row.id, row]));
    if (strict) {
      const missing = ids.filter((id) => !found.has(id));
      if (missing.length > 0) throw tombstoneRefusal("NOT_FOUND", missing);
      const removed = rows.filter((row) => row.deletedAt !== null).map((row) => row.id);
      if (removed.length > 0) throw tombstoneRefusal("ALREADY_REMOVED", removed);
    }
    const reconciled = [...new Set(legs.filter((leg) =>
      leg.status === "RECONCILED" && found.get(leg.transactionId)?.deletedAt === null,
    ).map((leg) => leg.transactionId))];
    if (reconciled.length > 0) throw tombstoneRefusal("RECONCILED", reconciled);
    for (const id of ids) {
      const row = found.get(id);
      if (!row || row.deletedAt !== null) continue;
      await uow.mutateAtomic({
        action: "SOFT_DELETE",
        entityType: TXN_ENTITY,
        entityId: id,
        before: { deletedAt: null },
        event: {
          type: "TransactionRemoved",
          aggregateType: TXN_ENTITY,
          aggregateId: id,
          payload: { transactionId: id },
          effectiveOn: CalendarDate.parse(row.txnDate),
        },
        touchedAccountIds: [...new Set(legs.filter((leg) => leg.transactionId === id).map((leg) => leg.accountId))],
        apply: async (tx) => {
          await tx
            .update(transactions)
            .set({ deletedAt: at })
            .where(and(eq(transactions.userId, userId.value), eq(transactions.id, id)));
          await tx
            .update(postings)
            .set({ deletedAt: at })
            .where(and(eq(postings.transactionId, id), isNull(postings.deletedAt)));
          return { result: undefined, after: { deletedAt: at.toISOString(), at: at.toISOString() } };
        },
      });
    }
  }

  /** Restore one tombstone as an audited `RESTORE`; the policy check happens inside its savepoint. */
  private async restoreAudited(uow: UnitOfWork, q: Database, userId: UserId, id: string, at: Date): Promise<void> {
    const [row] = await q
      .select({ txnDate: transactions.txnDate })
      .from(transactions)
      .where(and(eq(transactions.userId, userId.value), eq(transactions.id, id)));
    const legs = await q.select({ accountId: postings.accountId }).from(postings).where(eq(postings.transactionId, id));
    await uow.mutateAtomic({
      action: "RESTORE",
      entityType: TXN_ENTITY,
      entityId: id,
      before: null,
      event: {
        type: "TransactionRestored",
        aggregateType: TXN_ENTITY,
        aggregateId: id,
        payload: { transactionId: id },
        effectiveOn: row ? CalendarDate.parse(row.txnDate) : null,
      },
      touchedAccountIds: [...new Set(legs.map((leg) => leg.accountId))],
      apply: async (tx) => {
        // The facts are read and the rows cleared inside one savepoint, so nothing can
        // change between the check and the write; a refusal throws before any write.
        await DrizzleTransactionRepository.assertRestorable(tx as unknown as Database, userId, id, at);
        await tx
          .update(transactions)
          .set({ deletedAt: null })
          .where(and(eq(transactions.userId, userId.value), eq(transactions.id, id)));
        // Postings are only ever tombstoned with their transaction, so all of them come back.
        await tx.update(postings).set({ deletedAt: null }).where(eq(postings.transactionId, id));
        return { result: undefined, after: { deletedAt: null, at: at.toISOString() } };
      },
    });
  }

  async softDeleteByAccount(userId: UserId, accountId: AccountId, at: Date): Promise<Count> {
    const transactionIds = this.db
      .select({ id: postings.transactionId })
      .from(postings)
      .where(and(eq(postings.accountId, accountId.value), isNull(postings.deletedAt)));

    return this.db.transaction(async (tx) => {
      const updated = await tx
        .update(transactions)
        .set({ deletedAt: at })
        .where(
          and(
            eq(transactions.userId, userId.value),
            isNull(transactions.deletedAt),
            inArray(transactions.id, transactionIds),
          ),
        )
        .returning({ id: transactions.id });

      /*
       * The legs, tombstoned with the entry that owns them.
       *
       * Tombstoning the transaction alone leaves its postings live, and every
       * read then depends on remembering to join `transactions` and filter both.
       * Most do; two comments in this file record what happened the two times one
       * did not. Deleting both sides removes the trap rather than documenting it,
       * and it costs one statement inside the transaction that was already open.
       */
      if (updated.length > 0) {
        await tx
          .update(postings)
          .set({ deletedAt: at })
          .where(
            and(
              inArray(
                postings.transactionId,
                updated.map((row) => row.id),
              ),
              isNull(postings.deletedAt),
            ),
          );
      }
      return Count(updated.length);
    });
  }

  /**
   * Soft delete — invariant A03.
   *
   * Note this is not how a *mistake* is corrected. An txn that posted the wrong
   * amount is fixed with a reversing txn, so both the error and the correction
   * are visible. This is for an txn that should never have existed at all, such
   * as a duplicate from a re-import.
   */
  async softDelete(userId: UserId, id: TransactionId, at: Date, options?: AuditOptions): Promise<void> {
    // Unknown or already-removed ids remain no-ops; live reconciled rows refuse
    // under L10, exactly as they do on the batch paths.
    await this.audited(userId, at, options, (uow, q) => this.tombstoneAll(uow, q, userId, [id.value], at, false));
  }

  /**
   * Undo of a tombstone (task 2.1). The facts are read and the rows cleared inside
   * one SQL transaction, so nothing can change between the check and the write; a
   * refusal throws before any write, leaving the database as it was. Audited as
   * `RESTORE` (2.2).
   */
  async restore(userId: UserId, id: TransactionId, at: Date, options?: AuditOptions): Promise<void> {
    await this.audited(userId, at, options, (uow, q) => this.restoreAudited(uow, q, userId, id.value, at));
  }

  private static async assertRestorable(tx: Database, userId: UserId, id: string, at: Date): Promise<void> {
    const [txn] = await tx
      .select({ deletedAt: transactions.deletedAt, fingerprint: transactions.fingerprint, externalId: transactions.externalId })
      .from(transactions)
      .where(and(eq(transactions.userId, userId.value), eq(transactions.id, id)));

    let facts: RestoreFacts | null = null;
    if (txn) {
      const legs = await tx
        .select({ status: postings.status, accountName: ledgerAccounts.name, accountDeletedAt: ledgerAccounts.deletedAt })
        .from(postings)
        .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, postings.accountId))
        .where(eq(postings.transactionId, id));
      const clashes = txn.fingerprint === null && txn.externalId === null
        ? []
        : await tx
            .select({ id: transactions.id })
            .from(transactions)
            .where(
              and(
                eq(transactions.userId, userId.value),
                ne(transactions.id, id),
                isNull(transactions.deletedAt),
                or(
                  txn.fingerprint === null ? sql`0` : eq(transactions.fingerprint, txn.fingerprint),
                  txn.externalId === null ? sql`0` : eq(transactions.externalId, txn.externalId),
                ),
              ),
            )
            .limit(1);
      facts = {
        deletedAt: txn.deletedAt,
        reconciled: legs.some((leg) => leg.status === "RECONCILED"),
        removedAccount: legs.find((leg) => leg.accountDeletedAt !== null)?.accountName ?? null,
        duplicate: clashes.length > 0,
      };
    }

    const refusal = restoreRefusal(facts, at);
    if (refusal) throw refusal;
  }

  async earliestTxnDate(userId: UserId): Promise<CalendarDate | null> {
    const [row] = await this.db
      .select({ earliest: min(transactions.txnDate) })
      .from(transactions)
      // A tombstoned txn must not set the start of the net-worth timeline.
      .where(and(eq(transactions.userId, userId.value), isNull(transactions.deletedAt)));
    return row?.earliest ? CalendarDate.parse(row.earliest) : null;
  }
}

/* ═══ DrizzleBalanceQuery ═════════════════════════════════════════════ */

/**
 * The signed contribution of a posting to its account's own balance, in SQL.
 *
 * This is `AccountType.signedEffect` expressed once as a CASE, and it is the only
 * place the rule is duplicated outside the domain. A debit raises an asset or
 * expense and lowers a liability, equity or income; a credit does the reverse.
 *
 * Keeping it in a single exported fragment means every aggregate below shares the
 * definition — the failure mode to avoid is two reports disagreeing because one
 * of them re-derived the sign.
 */
/**
 * The balance-sheet bucket an account's postings total into: its type, except
 * that an asset outside net worth (`countsTowardNetWorth`, the domain rule) is
 * `UNMATCHED`. Built from `NET_WORTH_EXCLUDED_CODES` so SQL and domain agree.
 */
const NET_WORTH_BUCKET = sql<string>`CASE WHEN ${ledgerAccounts.type} = 'ASSET' AND (${sql.join(
  NET_WORTH_EXCLUDED_CODES.map(
    (code) => sql`${ledgerAccounts.code} = ${code} OR ${ledgerAccounts.code} LIKE ${`${code}:%`}`,
  ),
  sql` OR `,
)}) THEN 'UNMATCHED' ELSE ${ledgerAccounts.type} END`;

const SIGNED_AMOUNT = sql<number>`
  CASE
    WHEN ${ledgerAccounts.type} IN ('ASSET', 'EXPENSE')
      THEN CASE WHEN ${postings.direction} = 'DEBIT' THEN ${postings.amountMinor} ELSE -${postings.amountMinor} END
    ELSE
      CASE WHEN ${postings.direction} = 'CREDIT' THEN ${postings.amountMinor} ELSE -${postings.amountMinor} END
  END
`;

/**
 * libSQL implementation of {@link BalanceQuery}.
 *
 * Aggregates run in the database — `SUM` over an indexed join, not every posting
 * pulled into Node and folded. `BalanceCalculator` is the pure reference these
 * queries are checked against.
 */
export class DrizzleBalanceQuery implements BalanceQuery {
  constructor(
    private readonly db: Database,
    private readonly currency: Currency = Currency.reporting,
    private readonly converter?: {
      convert(amount: Money, into: Currency, asOf: CalendarDate, userId?: UserId): Promise<Result<{ amount: Money }, AppError>>;
    },
  ) {}

  private money(minor: number | null): Money {
    return Money.fromMinor(minor ?? 0, this.currency);
  }

  private async reportingMoney(
    amount: Money,
    asOf: CalendarDate,
    userId: UserId,
  ): Promise<Money> {
    if (amount.currency.code === this.currency.code) return amount;
    if (!this.converter) {
      throw new Error(`No FX converter configured for ${amount.currency.code}/${this.currency.code}.`);
    }
    const converted = await this.converter.convert(amount, this.currency, asOf, userId);
    if (!converted.ok) throw converted.error;
    return converted.value.amount;
  }

  async balanceSheet(
    userId: UserId,
    asOf: CalendarDate,
    options?: { includeClosed?: boolean; includeEmpty?: boolean },
  ): Promise<AccountBalance[]> {
    // LEFT JOIN so an account with no postings still appears at zero — the user
    // needs to see an account they just created.
    const rows = await this.db
      .select({
        accountId: ledgerAccounts.id,
        code: ledgerAccounts.code,
        name: ledgerAccounts.name,
        type: ledgerAccounts.type,
        subtype: ledgerAccounts.subtype,
        institution: ledgerAccounts.institution,
        isClosed: ledgerAccounts.isClosed,
        currency: ledgerAccounts.currency,
        balance: sql<number>`COALESCE(SUM(${SIGNED_AMOUNT}), 0)`,
        postingCount: sql<number>`COUNT(${postings.id})`,
      })
      .from(ledgerAccounts)
      .leftJoin(
        postings,
        and(
          eq(postings.accountId, ledgerAccounts.id),
          isNull(postings.deletedAt),
          /*
           * `deleted_at IS NULL` inside the subselect, and it is not optional.
           *
           * Without it this query counted the postings of *deleted* transactions
           * while `totals()` and `balanceOf()` — which join `transactions`
           * directly and have always filtered it — did not. Two reads of the same
           * ledger then disagreed, which is exactly what B02 is there to notice:
           * a dashboard showed a ₹16.6L net worth built entirely from
           * transactions that had been deleted, and reported its own accounting
           * identity as broken beneath it.
           *
           * The tombstone convention is that a deleted transaction takes its
           * postings out of every read *through the transaction*, so a read that
           * reaches postings without consulting it is always wrong.
           */
          sql`${postings.transactionId} IN (
            SELECT ${transactions.id} FROM ${transactions}
            WHERE ${transactions.userId} = ${userId.value}
              AND ${transactions.deletedAt} IS NULL
              AND ${transactions.txnDate} <= ${asOf.toISO()}
          )`,
        ),
      )
      .where(
        and(
          eq(ledgerAccounts.userId, userId.value), isNull(ledgerAccounts.deletedAt),
          sql`${ledgerAccounts.type} IN ('ASSET', 'LIABILITY', 'EQUITY')`,
          options?.includeClosed ? undefined : eq(ledgerAccounts.isClosed, false),
        ),
      )
      .groupBy(ledgerAccounts.id)
      .orderBy(ledgerAccounts.sortOrder, ledgerAccounts.code);

    return rows
      .filter((row) => options?.includeEmpty !== false || row.postingCount > 0)
      .map((row) => ({
        accountId: AccountId.from(row.accountId),
        code: row.code,
        name: row.name,
        type: row.type as AccountTypeName,
        subtype: row.subtype,
        institution: row.institution,
        isClosed: row.isClosed,
        balance: Money.fromMinor(row.balance ?? 0, Currency.of(row.currency)),
        postingCount: Count(Number(row.postingCount)),
      }));
  }

  async balanceOf(userId: UserId, accountId: AccountId, asOf: CalendarDate): Promise<Money> {
    const [account] = await this.db
      .select({ currency: ledgerAccounts.currency })
      .from(ledgerAccounts)
      // Tombstoned like every other scoped read of this table (A03). A deleted
      // account has no currency to report in, and falling back to the reporting
      // currency is the honest answer rather than resurrecting the row.
      .where(and(eq(ledgerAccounts.userId, userId.value), eq(ledgerAccounts.id, accountId.value), isNull(ledgerAccounts.deletedAt)))
      .limit(1);
    const [row] = await this.db
      .select({
        balance: sql<number>`COALESCE(SUM(${SIGNED_AMOUNT}), 0)`,
      })
      .from(postings)
      .innerJoin(ledgerAccounts, eq(postings.accountId, ledgerAccounts.id))
      .innerJoin(transactions, eq(postings.transactionId, transactions.id))
      .where(
        and(
          eq(transactions.userId, userId.value), isNull(transactions.deletedAt),
          isNull(postings.deletedAt),
          eq(postings.accountId, accountId.value),
          sql`${transactions.txnDate} <= ${asOf.toISO()}`,
        ),
      );
    return Money.fromMinor(row?.balance ?? 0, Currency.of(account?.currency ?? this.currency.code));
  }

  async totals(userId: UserId, asOf: CalendarDate): Promise<TypeTotals> {
    const rows = await this.db
      .select({
        type: NET_WORTH_BUCKET,
        currency: postings.currency,
        balance: sql<number>`COALESCE(SUM(${SIGNED_AMOUNT}), 0)`,
      })
      .from(postings)
      .innerJoin(ledgerAccounts, eq(postings.accountId, ledgerAccounts.id))
      .innerJoin(transactions, eq(postings.transactionId, transactions.id))
      .where(
        and(eq(transactions.userId, userId.value), isNull(transactions.deletedAt), isNull(postings.deletedAt), sql`${transactions.txnDate} <= ${asOf.toISO()}`),
      )
      .groupBy(NET_WORTH_BUCKET, postings.currency);

    const byType = new Map<string, Money>();
    for (const row of rows) {
      const native = Money.fromMinor(row.balance, Currency.of(row.currency));
      const reporting = await this.reportingMoney(native, asOf, userId);
      byType.set(row.type, (byType.get(row.type) ?? Money.zero(this.currency)).plus(reporting));
    }
    const zero = Money.zero(this.currency);
    const assets = byType.get("ASSET") ?? zero;
    const liabilities = byType.get("LIABILITY") ?? zero;

    return {
      asOf,
      assets,
      liabilities,
      equity: byType.get("EQUITY") ?? zero,
      // Income and expense are deliberately excluded: they are flows, and adding
      // them would count every transaction twice. Unmatched transfers are held
      // apart (`countsTowardNetWorth`).
      netWorth: assets.minus(liabilities),
      unmatchedTransfers: byType.get("UNMATCHED") ?? zero,
    };
  }

  async netWorthSeries(
    userId: UserId,
    months: number,
    asOf: CalendarDate,
  ): Promise<TypeTotals[]> {
    if (!Number.isInteger(months) || months < 1 || months > 1500) {
      throw new RangeError(`months must be an integer from 1 to 1500, got ${months}`);
    }

    const firstMonth = asOf.plusMonths(-(months - 1)).startOfMonth();
    const foreign = await this.db
      .select({ currency: ledgerAccounts.currency })
      .from(ledgerAccounts)
      .where(
        and(
          eq(ledgerAccounts.userId, userId.value),
          isNull(ledgerAccounts.deletedAt),
          sql`${ledgerAccounts.currency} <> ${this.currency.code}`,
        ),
      )
      .limit(1);
    if (foreign.length > 0) {
      // Snapshot rows contain reporting-currency totals. Until their revision key
      // includes FX-rate revisions, recompute mixed-currency month ends so an FX
      // update can never leave a plausible but stale INR history behind.
      return Promise.all(
        Array.from({ length: months }, (_, index) =>
          this.totals(userId, firstMonth.plusMonths(index).endOfMonth()),
        ),
      );
    }
    const monthKeys = Array.from({ length: months }, (_, index) =>
      firstMonth.plusMonths(index).toMonthKey(),
    );
    const cached = await this.db
      .select()
      .from(netWorthSnapshots)
      .where(
        and(
          eq(netWorthSnapshots.userId, userId.value),
          inArray(netWorthSnapshots.month, monthKeys),
        ),
      );
    if (cached.length === months) {
      const byMonth = new Map(cached.map((row) => [row.month, row]));
      return monthKeys.map((month, index) => {
        const row = byMonth.get(month)!;
        return {
          asOf: firstMonth.plusMonths(index).endOfMonth(),
          assets: Money.fromMinor(row.assetsMinor, this.currency),
          liabilities: Money.fromMinor(row.liabilitiesMinor, this.currency),
          equity: Money.zero(this.currency),
          netWorth: Money.fromMinor(row.netWorthMinor, this.currency),
          unmatchedTransfers: null,
        };
      });
    }

    const opening = await this.totals(userId, firstMonth.plusDays(-1));
    const rows = await this.db
      .select({
        month: sql<string>`substr(${transactions.txnDate}, 1, 7)`,
        type: NET_WORTH_BUCKET,
        amount: sql<number>`COALESCE(SUM(${SIGNED_AMOUNT}), 0)`,
      })
      .from(postings)
      .innerJoin(ledgerAccounts, eq(postings.accountId, ledgerAccounts.id))
      .innerJoin(transactions, eq(postings.transactionId, transactions.id))
      .where(
        and(
          eq(transactions.userId, userId.value),
          isNull(transactions.deletedAt),
          isNull(postings.deletedAt),
          gte(transactions.txnDate, firstMonth.toISO()),
          lte(transactions.txnDate, asOf.endOfMonth().toISO()),
          sql`${ledgerAccounts.type} IN ('ASSET', 'LIABILITY')`,
        ),
      )
      .groupBy(sql`substr(${transactions.txnDate}, 1, 7)`, NET_WORTH_BUCKET)
      .orderBy(sql`substr(${transactions.txnDate}, 1, 7)`);

    const deltas = new Map<string, { assets: Money; liabilities: Money; unmatched: Money }>();
    for (const row of rows) {
      const current = deltas.get(row.month) ?? {
        assets: Money.zero(this.currency),
        liabilities: Money.zero(this.currency),
        unmatched: Money.zero(this.currency),
      };
      if (row.type === "ASSET") current.assets = this.money(row.amount);
      if (row.type === "LIABILITY") current.liabilities = this.money(row.amount);
      if (row.type === "UNMATCHED") current.unmatched = this.money(row.amount);
      deltas.set(row.month, current);
    }

    let assets = opening.assets;
    let liabilities = opening.liabilities;
    let unmatched = opening.unmatchedTransfers ?? Money.zero(this.currency);
    const result: TypeTotals[] = [];
    for (let index = 0; index < months; index += 1) {
      const on = firstMonth.plusMonths(index).endOfMonth();
      const delta = deltas.get(on.toMonthKey());
      if (delta) {
        assets = assets.plus(delta.assets);
        liabilities = liabilities.plus(delta.liabilities);
        unmatched = unmatched.plus(delta.unmatched);
      }
      result.push({
        asOf: on,
        assets,
        liabilities,
        equity: Money.zero(this.currency),
        netWorth: assets.minus(liabilities),
        unmatchedTransfers: unmatched,
      });
    }
    await this.db.transaction(async (tx) => {
      for (const total of result) {
        await tx
          .insert(netWorthSnapshots)
          .values({
            id: newUuid(),
            userId: userId.value,
            month: total.asOf.toMonthKey(),
            assetsMinor: total.assets.toMinorNumber(),
            liabilitiesMinor: total.liabilities.toMinorNumber(),
            netWorthMinor: total.netWorth.toMinorNumber(),
            computedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [netWorthSnapshots.userId, netWorthSnapshots.month],
            set: {
              assetsMinor: total.assets.toMinorNumber(),
              liabilitiesMinor: total.liabilities.toMinorNumber(),
              netWorthMinor: total.netWorth.toMinorNumber(),
              computedAt: new Date(),
            },
          });
      }
    });
    return result;
  }

  async monthlyFlows(userId: UserId, range: DateRange): Promise<MonthlyFlow[]> {
    const rows = await this.db
      .select({
        month: sql<string>`substr(${transactions.txnDate}, 1, 7)`,
        type: ledgerAccounts.type,
        code: ledgerAccounts.code,
        currency: postings.currency,
        total: sql<number>`COALESCE(SUM(${SIGNED_AMOUNT}), 0)`,
      })
      .from(postings)
      .innerJoin(ledgerAccounts, eq(postings.accountId, ledgerAccounts.id))
      .innerJoin(transactions, eq(postings.transactionId, transactions.id))
      .where(
        and(
          eq(transactions.userId, userId.value), isNull(transactions.deletedAt),
          isNull(postings.deletedAt),
          sql`${transactions.txnDate} >= ${range.start.toISO()}`,
          sql`${transactions.txnDate} <= ${range.end.toISO()}`,
          sql`${ledgerAccounts.type} IN ('INCOME', 'EXPENSE')`,
        ),
      )
      .groupBy(sql`substr(${transactions.txnDate}, 1, 7)`, ledgerAccounts.type, ledgerAccounts.code, postings.currency);

    const zero = Money.zero(this.currency);
    const policy = new EarnedIncomePolicy();
    const byMonth = new Map<string, MonthlyFlow>();
    // Seed every month in the range so a gap renders as zero rather than
    // disappearing from the chart and compressing the x-axis.
    for (const month of range.months()) {
      const key = month.start.toMonthKey();
      byMonth.set(key, { month: key, income: zero, expense: zero, earnedIncome: zero, coreExpense: zero });
    }
    for (const row of rows) {
      const flow = byMonth.get(row.month) ?? { month: row.month, income: zero, expense: zero, earnedIncome: zero, coreExpense: zero };
      const native = Money.fromMinor(row.total, Currency.of(row.currency));
      const reporting = await this.reportingMoney(
        native,
        CalendarDate.parse(`${row.month}-01`).endOfMonth(),
        userId,
      );
      if (row.type === "INCOME") flow.income = flow.income.plus(reporting);
      else flow.expense = flow.expense.plus(reporting);
      // Additive: the same rows through the earned-income allow-list (refunds net expenses).
      const treatment = policy.treatmentOf(row.code, row.type);
      if (treatment === "EARNED_INCOME") flow.earnedIncome = (flow.earnedIncome ?? zero).plus(reporting);
      else if (treatment === "CORE_EXPENSE") flow.coreExpense = (flow.coreExpense ?? zero).plus(reporting);
      else if (treatment === "CONTRA_EXPENSE") flow.coreExpense = (flow.coreExpense ?? zero).minus(reporting);
      byMonth.set(row.month, flow);
    }

    return [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));
  }

  async monthlyCashFlows(userId: UserId, range: DateRange): Promise<MonthlyFlow[]> {
    // One row per (transaction, account, currency): the debit-positive sum of its
    // postings on balance-sheet accounts. The boundary rule itself lives in
    // CashBoundaryPolicy; SQL only narrows to the account types it can accept.
    const rows = await this.db
      .select({
        transactionId: transactions.id,
        month: sql<string>`substr(${transactions.txnDate}, 1, 7)`,
        type: ledgerAccounts.type,
        code: ledgerAccounts.code,
        currency: postings.currency,
        debits: sql<number>`COALESCE(SUM(CASE WHEN ${postings.direction} = 'DEBIT' THEN ${postings.amountMinor} ELSE 0 END), 0)`,
        credits: sql<number>`COALESCE(SUM(CASE WHEN ${postings.direction} = 'CREDIT' THEN ${postings.amountMinor} ELSE 0 END), 0)`,
      })
      .from(postings)
      .innerJoin(ledgerAccounts, eq(postings.accountId, ledgerAccounts.id))
      .innerJoin(transactions, eq(postings.transactionId, transactions.id))
      .where(
        and(
          eq(transactions.userId, userId.value), isNull(transactions.deletedAt),
          isNull(postings.deletedAt),
          eq(transactions.isForecast, false),
          sql`${transactions.txnDate} >= ${range.start.toISO()}`,
          sql`${transactions.txnDate} <= ${range.end.toISO()}`,
          sql`${ledgerAccounts.type} IN ('ASSET', 'LIABILITY')`,
        ),
      )
      .groupBy(transactions.id, sql`substr(${transactions.txnDate}, 1, 7)`, ledgerAccounts.type, ledgerAccounts.code, postings.currency);

    const zero = Money.zero(this.currency);
    const policy = new CashBoundaryPolicy();
    const byMonth = new Map<string, MonthlyFlow>();
    for (const month of range.months()) {
      const key = month.start.toMonthKey();
      byMonth.set(key, { month: key, income: zero, expense: zero });
    }
    const nets = new Map<string, { month: string; net: Money; transit: boolean }>();
    for (const row of rows) {
      const currency = Currency.of(row.currency);
      const type = row.type as AccountTypeName;
      if (policy.isTransitLeg(row.code)) {
        const entry = nets.get(row.transactionId) ?? { month: row.month, net: zero, transit: false };
        entry.transit = true;
        nets.set(row.transactionId, entry);
      }
      const effect = policy
        .effectOf(row.code, type, "DEBIT", Money.fromMinor(row.debits, currency))
        .plus(policy.effectOf(row.code, type, "CREDIT", Money.fromMinor(row.credits, currency)));
      if (effect.isZero) continue;
      const reporting = await this.reportingMoney(effect, CalendarDate.parse(`${row.month}-01`).endOfMonth(), userId);
      const entry = nets.get(row.transactionId) ?? { month: row.month, net: zero, transit: false };
      entry.net = entry.net.plus(reporting);
      nets.set(row.transactionId, entry);
    }
    // Transit halves are pooled per month before classification (Amendment H11).
    const accumulator = new MonthlyCashFlowAccumulator(this.currency, policy);
    for (const { month, net, transit } of nets.values()) accumulator.add(month, net, transit);
    for (const [month, totals] of accumulator.result()) {
      const flow = byMonth.get(month) ?? { month, income: zero, expense: zero };
      flow.income = flow.income.plus(totals.income);
      flow.expense = flow.expense.plus(totals.expense);
      byMonth.set(month, flow);
    }
    return [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));
  }

  async flowsByAccount(
    userId: UserId,
    range: DateRange,
    options?: { type?: "INCOME" | "EXPENSE"; rollUp?: boolean },
  ): Promise<AccountFlow[]> {
    const typeFilter = options?.type
      ? eq(ledgerAccounts.type, options.type)
      : sql`${ledgerAccounts.type} IN ('INCOME', 'EXPENSE')`;

    // Driven from `ledgerAccounts` with a LEFT JOIN, not from `postings`.
    // A rollup target such as `Expenses:Food` usually has no postings of its own —
    // only its children do — so an inner join would omit exactly the rows the
    // rollup needs to accumulate into.
    const rows = await this.db
      .select({
        accountId: ledgerAccounts.id,
        code: ledgerAccounts.code,
        name: ledgerAccounts.name,
        type: ledgerAccounts.type,
        currency: ledgerAccounts.currency,
        amount: sql<number>`COALESCE(SUM(${SIGNED_AMOUNT}), 0)`,
        postingCount: sql<number>`COUNT(${postings.id})`,
      })
      .from(ledgerAccounts)
      .leftJoin(
        postings,
        and(
          eq(postings.accountId, ledgerAccounts.id),
          isNull(postings.deletedAt),
          // Same tombstone filter as `balanceSheet`, missing for the same reason:
          // a subselect is easy to write without remembering what the join to
          // `transactions` would have forced you to consider.
          sql`${postings.transactionId} IN (
            SELECT ${transactions.id} FROM ${transactions}
            WHERE ${transactions.userId} = ${userId.value}
              AND ${transactions.deletedAt} IS NULL
              AND ${transactions.txnDate} >= ${range.start.toISO()}
              AND ${transactions.txnDate} <= ${range.end.toISO()}
          )`,
        ),
      )
      .where(and(eq(ledgerAccounts.userId, userId.value), isNull(ledgerAccounts.deletedAt), typeFilter))
      .groupBy(ledgerAccounts.id);

    const flows: AccountFlow[] = await Promise.all(
      rows.map(async (row) => ({
        accountId: AccountId.from(row.accountId),
        code: row.code,
        name: row.name,
        type: row.type as AccountTypeName,
        amount: await this.reportingMoney(
          Money.fromMinor(row.amount, Currency.of(row.currency)),
          range.end,
          userId,
        ),
        postingCount: Count(Number(row.postingCount)),
      })),
    );

    const result = options?.rollUp ? this.rollUp(flows) : flows;

    // Drop accounts with no activity in the period — a category chart should show
    // what was spent, not all 40 available categories at zero.
    return result.filter((flow) => flow.postingCount > 0 || !flow.amount.isZero);
  }

  /**
   * Adds each account's total into all of its ancestors, so `Expenses:Food`
   * reports its whole subtree.
   *
   * Done in JS over an already-aggregated result — a handful of rows — rather than
   * as a recursive CTE, because the code prefix already encodes the tree and this
   * keeps the SQL above readable.
   */
  private rollUp(flows: readonly AccountFlow[]): AccountFlow[] {
    const byCode = new Map(flows.map((flow) => [flow.code, { ...flow }]));

    for (const flow of flows) {
      const segments = flow.code.split(":");
      for (let depth = 1; depth < segments.length; depth += 1) {
        const ancestorCode = segments.slice(0, depth).join(":");
        const ancestor = byCode.get(ancestorCode);
        if (ancestor) {
          ancestor.amount = ancestor.amount.plus(flow.amount);
          ancestor.postingCount = Count(ancestor.postingCount + flow.postingCount);
        }
      }
    }

    return [...byCode.values()].sort((a, b) => b.amount.compareTo(a.amount));
  }

  async balanceSeries(
    userId: UserId,
    accountId: AccountId,
    range: DateRange,
  ): Promise<{ date: CalendarDate; balance: Money }[]> {
    // The opening position: everything before the window, as one figure.
    const opening = await this.balanceOf(userId, accountId, range.start.plusDays(-1));

    const rows = await this.db
      .select({
        date: transactions.txnDate,
        currency: postings.currency,
        delta: sql<number>`COALESCE(SUM(${SIGNED_AMOUNT}), 0)`,
      })
      .from(postings)
      .innerJoin(ledgerAccounts, eq(postings.accountId, ledgerAccounts.id))
      .innerJoin(transactions, eq(postings.transactionId, transactions.id))
      .where(
        and(
          eq(transactions.userId, userId.value), isNull(transactions.deletedAt),
          isNull(postings.deletedAt),
          eq(postings.accountId, accountId.value),
          sql`${transactions.txnDate} >= ${range.start.toISO()}`,
          sql`${transactions.txnDate} <= ${range.end.toISO()}`,
        ),
      )
      .groupBy(transactions.txnDate, postings.currency)
      .orderBy(transactions.txnDate);

    let running = opening;
    return rows.map((row) => {
      running = running.plus(Money.fromMinor(row.delta, Currency.of(row.currency)));
      return { date: CalendarDate.parse(row.date), balance: running };
    });
  }
}

/* ═══ DrizzleQuoteRepository ═══════════════════════════════════════════ */

/**
 * libSQL implementation of {@link QuoteRepository}.
 *
 * **Append-only, and there is no method that is not.** A vendor correction inserts
 * a row and points the old one at it through {@link supersede}; nothing overwrites a
 * price. That is what makes "what did we believe this was worth on 31 March, using
 * the data we had then" answerable years later, and it is the one thing all four
 * reference implementations get wrong — every one of them updates prices in place.
 *
 * The unique index includes `ingestedAt` for the same reason: with §3.8's
 * four-column key, a correction would have to overwrite the original and the second
 * time axis would be decoration.
 */
export class DrizzleQuoteRepository implements QuoteRepository {
  constructor(private readonly db: Database) {}

  async append(quotes: readonly Quote[]): Promise<void> {
    if (quotes.length === 0) return;
    const rows = quotes.map((quote) => ({
      id: newUuid(),
      instrumentId: quote.instrumentId,
      asOf: quote.asOf.toISO(),
      quoteType: quote.quoteType,
      priceScaled: quote.price.toScaledNumber(),
      currency: quote.price.currency.code,
      providerId: quote.providerId,
      sourceType: quote.sourceType,
      ingestedAt: quote.ingestedAt,
    }));

    await this.db.transaction(async (tx) => {
      for (let i = 0; i < rows.length; i += 200) {
        await tx
          .insert(priceQuotes)
          .values(rows.slice(i, i + 200))
          // Re-ingesting the same provider's same belief at the same instant is a
          // repeated fetch, not a correction — so it is a no-op rather than an error
          // a scheduler would have to catch.
          .onConflictDoNothing();
      }
    });
  }

  async supersede(supersededQuoteId: string, bySupersedingQuoteId: string): Promise<void> {
    await this.db
      .update(priceQuotes)
      .set({ supersededBy: bySupersedingQuoteId })
      .where(eq(priceQuotes.id, supersededQuoteId));
  }

  async findLatestOnOrBefore(
    instrumentId: string,
    quoteType: QuoteType,
    asOf: CalendarDate,
    limit: Count = Count(50),
  ): Promise<readonly Quote[]> {
    const rows = await this.db
      .select()
      .from(priceQuotes)
      .where(
        and(
          eq(priceQuotes.instrumentId, instrumentId),
          eq(priceQuotes.quoteType, quoteType),
          lte(priceQuotes.asOf, asOf.toISO()),
        ),
      )
      // Newest date first, then newest belief about that date — the order the
      // resolution ladder walks.
      .orderBy(desc(priceQuotes.asOf), desc(priceQuotes.ingestedAt))
      .limit(limit);

    return rows.map(QuoteMapper.toDomain);
  }

  async findRange(
    instrumentId: string,
    quoteType: QuoteType,
    dateRange: DateRange,
  ): Promise<readonly Quote[]> {
    const rows = await this.db
      .select()
      .from(priceQuotes)
      .where(
        and(
          eq(priceQuotes.instrumentId, instrumentId),
          eq(priceQuotes.quoteType, quoteType),
          gte(priceQuotes.asOf, dateRange.start.toISO()),
          lte(priceQuotes.asOf, dateRange.end.toISO()),
          isNull(priceQuotes.supersededBy),
        ),
      )
      .orderBy(asc(priceQuotes.asOf), desc(priceQuotes.ingestedAt));

    return rows.map(QuoteMapper.toDomain);
  }

  async coverage(
    instrumentId: string,
    quoteType: QuoteType,
  ): Promise<{ from: CalendarDate; through: CalendarDate } | null> {
    const [row] = await this.db
      .select({ from: min(priceQuotes.asOf), through: max(priceQuotes.asOf) })
      .from(priceQuotes)
      .where(and(eq(priceQuotes.instrumentId, instrumentId), eq(priceQuotes.quoteType, quoteType)));

    if (!row?.from || !row.through) return null;
    return { from: CalendarDate.parse(row.from), through: CalendarDate.parse(row.through) };
  }

  async recordDivergence(divergence: PriceDivergence): Promise<void> {
    await this.db.insert(priceDivergences).values({
      id: newUuid(),
      instrumentId: divergence.instrumentId,
      asOf: divergence.asOf.toISO(),
      quoteType: divergence.quoteType,
      providerA: divergence.providerA,
      providerB: divergence.providerB,
      // Stored as money because a divergence report is read by a person, and the
      // paisa-level difference between two vendors is not the interesting part.
      priceAMinor: divergence.priceA.toMoney().toMinorNumber(),
      priceBMinor: divergence.priceB.toMoney().toMinorNumber(),
      currency: divergence.priceA.currency.code,
      deltaPercentScaled: divergence.deltaPercent.toScaledNumber(),
    });
  }
}

const QuoteMapper = {
  toDomain(row: typeof priceQuotes.$inferSelect): Quote {
    return {
      instrumentId: row.instrumentId,
      asOf: CalendarDate.parse(row.asOf),
      quoteType: row.quoteType as QuoteType,
      price: UnitPrice.fromScaled(row.priceScaled, Currency.of(row.currency)),
      providerId: row.providerId,
      sourceType: row.sourceType as PriceSourceType,
      ingestedAt: row.ingestedAt,
      supersededBy: row.supersededBy,
    };
  },
};

/* ═══ DrizzleGoldLeaseRepository ══════════════════════════════════════ */

/**
 * libSQL implementation of {@link GoldLeaseRepository}.
 *
 * Terms in, terms out: the accrued grams, the TDS and the value are recomputed by
 * `GoldLease` on every read, so no row here can disagree with the arithmetic
 * behind it. The single stored *fact* is `creditedQuantityScaled` — how many grams
 * an accrual posting has actually put into the ledger — which is not derivable
 * from the terms and is exactly what stops a second accrual run double-booking.
 */
export class DrizzleGoldLeaseRepository implements GoldLeaseRepository {
  constructor(private readonly db: Database) {}

  async findById(userId: UserId, id: LeaseId): Promise<GoldLease | null> {
    const [row] = await this.db
      .select()
      .from(goldLeases)
      .where(
        and(
          eq(goldLeases.userId, userId.value),
          eq(goldLeases.id, id.value),
          isNull(goldLeases.deletedAt),
        ),
      )
      .limit(1);
    return row ? GoldLeaseMapper.toDomain(row) : null;
  }

  async findByReference(userId: UserId, reference: string): Promise<GoldLease | null> {
    const [row] = await this.db
      .select()
      .from(goldLeases)
      .where(
        and(
          eq(goldLeases.userId, userId.value),
          eq(goldLeases.reference, reference),
          isNull(goldLeases.deletedAt),
        ),
      )
      .limit(1);
    return row ? GoldLeaseMapper.toDomain(row) : null;
  }

  async list(
    userId: UserId,
    options?: { instrumentId?: InstrumentId; status?: LeaseStatus },
  ): Promise<readonly GoldLease[]> {
    const rows = await this.db
      .select()
      .from(goldLeases)
      .where(
        and(
          eq(goldLeases.userId, userId.value),
          isNull(goldLeases.deletedAt),
          options?.instrumentId ? eq(goldLeases.instrumentId, options.instrumentId.value) : undefined,
          options?.status ? eq(goldLeases.status, options.status) : undefined,
        ),
      )
      .orderBy(asc(goldLeases.startOn), asc(goldLeases.reference));
    return rows.map(GoldLeaseMapper.toDomain);
  }

  /**
   * Deliberately no `isNull(deletedAt)`: the unique index this feeds does not
   * exclude tombstones either, so hiding them here is what let a freed
   * reference be handed out twice.
   */
  async takenReferences(userId: UserId): Promise<readonly string[]> {
    const rows = await this.db
      .select({ reference: goldLeases.reference })
      .from(goldLeases)
      .where(eq(goldLeases.userId, userId.value));
    return rows.map((row) => row.reference);
  }

  async save(lease: GoldLease): Promise<void> {
    const row = GoldLeaseMapper.toRow(lease);
    await this.db
      .insert(goldLeases)
      .values(row)
      .onConflictDoUpdate({ target: goldLeases.id, set: { ...row, id: undefined } });
  }

  async softDelete(userId: UserId, id: LeaseId, at: Date): Promise<void> {
    await this.db
      .update(goldLeases)
      .set({ deletedAt: at, updatedAt: at })
      .where(and(eq(goldLeases.userId, userId.value), eq(goldLeases.id, id.value)));
  }

  async recordCredit(
    userId: UserId,
    id: LeaseId,
    creditedTotal: Quantity,
    transactionId: string,
  ): Promise<void> {
    /*
     * Writes the running total rather than adding to it, and takes the total from
     * the domain rather than computing it here — so a retried accrual is
     * idempotent instead of doubling the credit, which an increment would not be.
     */
    await this.db
      .update(goldLeases)
      .set({
        creditedQuantityScaled: creditedTotal.toScaledNumber(),
        lastAccrualTransactionId: transactionId,
        updatedAt: new Date(),
      })
      .where(and(eq(goldLeases.userId, userId.value), eq(goldLeases.id, id.value)));
  }
}

const GoldLeaseMapper = {
  toDomain(row: typeof goldLeases.$inferSelect): GoldLease {
    return new GoldLease({
      id: LeaseId.from(row.id),
      userId: UserId.from(row.userId),
      reference: row.reference,
      instrumentId: InstrumentId.from(row.instrumentId),
      holdingAccountId: AccountId.from(row.holdingAccountId),
      platform: row.platform,
      quantity: Quantity.fromScaled(row.quantityScaled),
      startOn: CalendarDate.parse(row.startOn),
      closesOn: CalendarDate.parse(row.closesOn),
      annualRate: Percentage.fromScaled(row.annualRateScaled),
      payoutFrequency: row.payoutFrequency as PayoutFrequency,
      payoutMode: row.payoutMode as PayoutMode,
      payoutAccountId: row.payoutAccountId ? AccountId.from(row.payoutAccountId) : null,
      tdsRate: Percentage.fromScaled(row.tdsRateScaled),
      status: row.status as LeaseStatus,
      endedOn: row.endedOn ? CalendarDate.parse(row.endedOn) : null,
      sourceReference: row.sourceReference,
      creditedQuantity: Quantity.fromScaled(row.creditedQuantityScaled),
      notes: row.notes,
    });
  },

  toRow(lease: GoldLease): typeof goldLeases.$inferInsert {
    const { props } = lease;
    return {
      id: props.id.value,
      userId: props.userId.value,
      reference: props.reference,
      instrumentId: props.instrumentId.value,
      holdingAccountId: props.holdingAccountId.value,
      platform: props.platform,
      quantityScaled: props.quantity.toScaledNumber(),
      startOn: props.startOn.toISO(),
      closesOn: props.closesOn.toISO(),
      // `toScaledNumber()`, not `Number(...scaled)`: the float rule rejects the
      // latter, and rightly — it is the same reach for a raw bigint that turns a
      // rate into an approximation everywhere else.
      annualRateScaled: props.annualRate.toScaledNumber(),
      payoutFrequency: lease.payoutFrequency,
      payoutMode: lease.payoutMode,
      payoutAccountId: props.payoutAccountId?.value ?? null,
      tdsRateScaled: lease.tdsRate.toScaledNumber(),
      status: lease.status,
      endedOn: props.endedOn?.toISO() ?? null,
      sourceReference: props.sourceReference ?? null,
      creditedQuantityScaled: lease.credited.toScaledNumber(),
      notes: props.notes ?? null,
      updatedAt: new Date(),
    };
  },
};

/* ═══ DrizzleJournalReplaySource ══════════════════════════════════════ */

/**
 * The raw journal, for the reproducibility job.
 *
 * Every method here is deliberately *not* the path the reports use. Balances are
 * folded in TypeScript through the domain's own reference calculator rather than
 * summed in SQL, because the whole value of the nightly diff is that two
 * independent computations over one journal agree — a second SQL `SUM` with the
 * same `CASE` expression would agree with the first by construction and prove
 * nothing.
 */
export class DrizzleJournalReplaySource implements JournalReplaySource {
  constructor(private readonly db: Database) {}

  async users(): Promise<readonly UserId[]> {
    const rows = await this.db.select({ id: usersTable.id }).from(usersTable);
    return rows.map((row) => UserId.from(row.id));
  }

  async unbalancedEntries(userId: UserId): Promise<readonly UnbalancedEntry[]> {
    /*
     * L01, in SQL and per currency.
     *
     * Per currency because a two-currency entry balances in each leg's own
     * currency and never across them — summing the two together would report a
     * perfectly good FX entry as broken.
     */
    const rows = await this.db.all<{ transaction_id: string; currency: string; diff: number }>(
      sql`SELECT p.transaction_id AS transaction_id, p.currency AS currency,
                 SUM(CASE WHEN p.direction = 'DEBIT' THEN p.amount_minor ELSE -p.amount_minor END) AS diff
            FROM postings p
            JOIN transactions t ON t.id = p.transaction_id
           WHERE t.user_id = ${userId.value}
             AND p.deleted_at IS NULL
             AND t.deleted_at IS NULL
           GROUP BY p.transaction_id, p.currency
          HAVING diff <> 0`,
    );
    return rows.map((row) => ({
      transactionId: row.transaction_id,
      currency: row.currency,
      differenceMinor: BigInt(row.diff),
    }));
  }

  async accountBalancesFromPostings(
    userId: UserId,
    asOf: CalendarDate,
  ): Promise<readonly JournalSum[]> {
    const rows = await this.db.all<{
      account_id: string;
      code: string;
      type: string;
      currency: string;
      direction: string;
      amount_minor: number;
    }>(
      sql`SELECT a.id AS account_id, a.code AS code, a.type AS type,
                 p.currency AS currency, p.direction AS direction, p.amount_minor AS amount_minor
            FROM postings p
            JOIN transactions t ON t.id = p.transaction_id
            JOIN ledger_accounts a ON a.id = p.account_id
           WHERE t.user_id = ${userId.value}
             AND t.txn_date <= ${asOf.toISO()}
             AND p.deleted_at IS NULL
             AND t.deleted_at IS NULL
             AND a.deleted_at IS NULL
             AND a.type IN ('ASSET', 'LIABILITY', 'EQUITY')`,
    );

    // Folded here, one posting at a time, with the sign taken from the account's
    // normal balance — the same rule `BalanceCalculator` applies, arrived at
    // independently of the query layer's `CASE` expression.
    const totals = new Map<string, JournalSum>();
    for (const row of rows) {
      const debitPositive = row.type === "ASSET" || row.type === "EXPENSE";
      const signed =
        (row.direction === "DEBIT") === debitPositive
          ? BigInt(row.amount_minor)
          : -BigInt(row.amount_minor);
      const existing = totals.get(row.account_id);
      totals.set(row.account_id, {
        accountId: row.account_id,
        code: row.code,
        currency: row.currency,
        balanceMinor: (existing?.balanceMinor ?? 0n) + signed,
      });
    }
    return [...totals.values()];
  }

  async cachedProjections(userId: UserId): Promise<readonly CachedProjection[]> {
    const rows = await this.db
      .select()
      .from(projectionCache)
      .where(eq(projectionCache.userId, userId.value));
    return rows.map((row) => ({
      projection: row.projection,
      scope: row.scope,
      asOf: row.asOf ?? null,
      payloadJson: row.payloadJson,
    }));
  }

  async counts(
    userId: UserId,
  ): Promise<{ transactions: number; postings: number; ledgerEvents: number }> {
    const [txn] = await this.db
      .select({ n: count() })
      .from(transactions)
      .where(and(eq(transactions.userId, userId.value), isNull(transactions.deletedAt)));
    const [post] = await this.db.all<{ n: number }>(
      sql`SELECT COUNT(*) AS n FROM postings p JOIN transactions t ON t.id = p.transaction_id
           WHERE t.user_id = ${userId.value} AND p.deleted_at IS NULL`,
    );
    const [events] = await this.db
      .select({ n: count() })
      .from(ledgerEvents)
      .where(eq(ledgerEvents.userId, userId.value));
    return {
      transactions: Number(txn?.n ?? 0),
      postings: Number(post?.n ?? 0),
      ledgerEvents: Number(events?.n ?? 0),
    };
  }
}

/* ═══ DrizzleTaxSettingsRepository ════════════════════════════════════ */

/**
 * libSQL implementation of {@link TaxSettingsRepository}.
 *
 * One row per user per financial year, and no fallback to the previous year's
 * row: a slab rate carried forward silently would apply last year's income to
 * this year's tax. `findFor` returns `null` and the caller says so on screen.
 *
 * `totalIncome` and the resident status are not columns — the table predates
 * them, and they are per-assessment inputs rather than settings. They come back
 * as zero and RESIDENT, which the tax report shows as an assumption.
 */
export class DrizzleTaxSettingsRepository implements TaxSettingsRepository {
  constructor(private readonly db: Database) {}

  async findFor(userId: UserId, financialYear: FinancialYear): Promise<StoredTaxSettings | null> {
    const [row] = await this.db
      .select()
      .from(taxSettings)
      .where(
        and(
          eq(taxSettings.userId, userId.value),
          eq(taxSettings.financialYear, financialYear.label),
          isNull(taxSettings.deletedAt),
        ),
      )
      .limit(1);
    if (!row) return null;
    return {
      financialYear: row.financialYear,
      regimeKey: row.regimeKey,
      marginalSlabRate: Percentage.fromScaled(row.marginalSlabPercent),
      ltcgExemption: Money.fromMinor(BigInt(row.ltcgExemptionMinor), Currency.reporting),
      usesNewRegime: row.usesNewRegime,
      totalIncome: Money.zero(Currency.reporting),
      residentStatus: "RESIDENT",
    };
  }

  async save(userId: UserId, settings: StoredTaxSettings): Promise<void> {
    const row = {
      id: newUuid(),
      userId: userId.value,
      financialYear: settings.financialYear,
      regimeKey: settings.regimeKey,
      marginalSlabPercent: settings.marginalSlabRate.toScaledNumber(),
      ltcgExemptionMinor: settings.ltcgExemption.toMinorNumber(),
      usesNewRegime: settings.usesNewRegime,
      updatedAt: new Date(),
    };
    await this.db
      .insert(taxSettings)
      .values(row)
      // Keyed on (user, year), so editing this year's slab rate is an update and
      // last year's row is untouched — which is what keeps a reprinted return
      // from changing.
      .onConflictDoUpdate({
        target: [taxSettings.userId, taxSettings.financialYear],
        set: { ...row, id: undefined, userId: undefined, financialYear: undefined },
      });
  }
}

/* ═══ DrizzleBarRepository ════════════════════════════════════════════ */

/**
 * libSQL implementation of {@link BarRepository}.
 *
 * Append-only like the quote store, and for the same reason: a vendor's
 * corrected bar is a new row pointing at the old one, so "what did we believe on
 * the day" stays answerable after the fact. That is not fastidiousness — it is
 * the difference between a backtest and a story.
 *
 * The impossible-bar checks live in the database as constraints *and* in
 * `makeBar` in the domain. Two enforcements of one rule is deliberate here:
 * the domain one gives a readable message, the database one is the guarantee.
 */
export class DrizzleBarRepository implements BarRepository {
  constructor(private readonly db: Database) {}

  async append(bars: readonly Bar[]): Promise<void> {
    if (bars.length === 0) return;
    const rows = bars.map((bar) => {
      // Validated on the way in, not on the way out: a bar the store would
      // refuse should fail where the caller can see which bar it was.
      const checked = makeBar(bar);
      return {
        id: newUuid(),
        instrumentId: checked.instrumentId,
        granularity: checked.granularity,
        asOf: checked.asOf.toISO(),
        openScaled: checked.open.toScaledNumber(),
        highScaled: checked.high.toScaledNumber(),
        lowScaled: checked.low.toScaledNumber(),
        closeScaled: checked.close.toScaledNumber(),
        volume: checked.volume === null ? null : Number(checked.volume),
        currency: checked.currency.code,
        providerId: checked.providerId,
        ingestedAt: checked.ingestedAt,
      };
    });

    await this.db.transaction(async (tx) => {
      for (let i = 0; i < rows.length; i += 200) {
        // The same provider's same bar at the same instant is a repeated fetch,
        // not a correction.
        await tx.insert(priceBars).values(rows.slice(i, i + 200)).onConflictDoNothing();
      }
    });
  }

  async findRange(
    instrumentId: string,
    granularity: BarGranularity,
    dateRange: DateRange,
  ): Promise<readonly Bar[]> {
    const rows = await this.db
      .select()
      .from(priceBars)
      .where(
        and(
          eq(priceBars.instrumentId, instrumentId),
          eq(priceBars.granularity, granularity),
          gte(priceBars.asOf, dateRange.start.toISO()),
          lte(priceBars.asOf, dateRange.end.toISO()),
          isNull(priceBars.supersededBy),
        ),
      )
      .orderBy(asc(priceBars.asOf), desc(priceBars.ingestedAt));

    return rows.map(BarMapper.toDomain);
  }

  async coverage(
    instrumentId: string,
    granularity: BarGranularity,
  ): Promise<{ from: CalendarDate; through: CalendarDate; count: Count } | null> {
    const [row] = await this.db
      .select({ from: min(priceBars.asOf), through: max(priceBars.asOf), rows: count() })
      .from(priceBars)
      .where(
        and(
          eq(priceBars.instrumentId, instrumentId),
          eq(priceBars.granularity, granularity),
          isNull(priceBars.supersededBy),
        ),
      );

    if (!row?.from || !row.through) return null;
    return {
      from: CalendarDate.parse(row.from),
      through: CalendarDate.parse(row.through),
      count: Count(Number(row.rows)),
    };
  }

  async supersede(supersededBarId: string, bySupersedingBarId: string): Promise<void> {
    await this.db
      .update(priceBars)
      .set({ supersededBy: bySupersedingBarId })
      .where(eq(priceBars.id, supersededBarId));
  }

  /**
   * A restatement: insert the new belief, point the old one at it, keep both.
   *
   * One transaction, because the half-applied state — new rows in, old rows still
   * live — is a series with every restated day duplicated, and a chart drawn from
   * it would show two lines. The supersede runs *after* the insert so the id it
   * points at exists.
   *
   * Ids are minted here rather than read back, so the link is known without a
   * round trip and the whole thing is a fixed number of statements regardless of
   * how many years a newly logged split just invalidated.
   */
  async restate(bars: readonly Bar[]): Promise<{ appended: Count; superseded: Count }> {
    if (bars.length === 0) return { appended: Count(0), superseded: Count(0) };

    const rows = bars.map((bar) => {
      const checked = makeBar(bar);
      return {
        id: newUuid(),
        instrumentId: checked.instrumentId,
        granularity: checked.granularity,
        asOf: checked.asOf.toISO(),
        openScaled: checked.open.toScaledNumber(),
        highScaled: checked.high.toScaledNumber(),
        lowScaled: checked.low.toScaledNumber(),
        closeScaled: checked.close.toScaledNumber(),
        volume: checked.volume === null ? null : Number(checked.volume),
        currency: checked.currency.code,
        providerId: checked.providerId,
        ingestedAt: checked.ingestedAt,
      };
    });

    let superseded = 0;
    await this.db.transaction(async (tx) => {
      for (let i = 0; i < rows.length; i += 200) {
        await tx.insert(priceBars).values(rows.slice(i, i + 200)).onConflictDoNothing();
      }
      for (const row of rows) {
        const result = await tx
          .update(priceBars)
          .set({ supersededBy: row.id })
          .where(
            and(
              eq(priceBars.instrumentId, row.instrumentId),
              eq(priceBars.granularity, row.granularity),
              eq(priceBars.asOf, row.asOf),
              isNull(priceBars.supersededBy),
              // Never point a row at itself: that would erase the new belief too.
              ne(priceBars.id, row.id),
            ),
          );
        superseded += Number(result.rowsAffected ?? 0);
      }
    });

    return { appended: Count(rows.length), superseded: Count(superseded) };
  }

  async gaps(
    instrumentId: string,
    granularity: BarGranularity,
    range: DateRange,
  ): Promise<readonly DateRange[]> {
    const rows = await this.db
      .select({ asOf: priceBars.asOf })
      .from(priceBars)
      .where(
        and(
          eq(priceBars.instrumentId, instrumentId),
          eq(priceBars.granularity, granularity),
          gte(priceBars.asOf, range.start.toISO()),
          lte(priceBars.asOf, range.end.toISO()),
          isNull(priceBars.supersededBy),
        ),
      );
    return weekdayGaps(range, new Set(rows.map((row) => row.asOf)), granularity);
  }
}

const BarMapper = {
  toDomain(row: typeof priceBars.$inferSelect): Bar {
    const currency = Currency.of(row.currency);
    return {
      instrumentId: row.instrumentId,
      asOf: CalendarDate.parse(row.asOf),
      granularity: row.granularity as BarGranularity,
      open: UnitPrice.fromScaled(row.openScaled, currency),
      high: UnitPrice.fromScaled(row.highScaled, currency),
      low: UnitPrice.fromScaled(row.lowScaled, currency),
      close: UnitPrice.fromScaled(row.closeScaled, currency),
      volume: row.volume === null ? null : BigInt(row.volume),
      currency,
      providerId: row.providerId,
      ingestedAt: row.ingestedAt,
      supersededBy: row.supersededBy,
    };
  },
};

/* ═══ DrizzleFxRateRepository ══════════════════════════════════════════ */

/**
 * libSQL implementation of {@link FxRateRepository}.
 *
 * A user-asserted rate is a **row**, not a column update on the provider's row.
 * Both are returned by the same query and `FxBook` decides; storing the assertion
 * by overwriting would lose what the vendor said, and "why is this year's return
 * different from what I filed" needs both numbers.
 */
export class DrizzleFxRateRepository implements FxRateRepository {
  constructor(private readonly db: Database) {}

  async append(rates: readonly FxQuote[]): Promise<void> {
    if (rates.length === 0) return;
    await this.db
      .insert(fxRates)
      .values(
        rates.map((rate) => ({
          id: newUuid(),
          userId: null,
          base: rate.base,
          quote: rate.quote,
          asOf: rate.asOf.toISO(),
          providerId: rate.providerId,
          providerRateScaled: rate.rate.toScaledNumber(),
          userRateScaled: null,
          sourceType: rate.sourceType,
          derivation: rate.derivation ?? null,
          ingestedAt: rate.ingestedAt,
        })),
      )
      .onConflictDoNothing();
  }

  async findLatestOnOrBefore(
    base: string,
    quote: string,
    asOf: CalendarDate,
    userId?: UserId,
    limit: Count = Count(50),
  ): Promise<readonly StoredFxRate[]> {
    const rows = await this.db
      .select()
      .from(fxRates)
      .where(
        and(
          eq(fxRates.base, base),
          eq(fxRates.quote, quote),
          lte(fxRates.asOf, asOf.toISO()),
          // A provider row is everyone's; a user's assertion is only theirs.
          userId
            ? or(isNull(fxRates.userId), eq(fxRates.userId, userId.value))
            : isNull(fxRates.userId),
        ),
      )
      .orderBy(desc(fxRates.asOf), desc(fxRates.ingestedAt))
      .limit(limit);

    return rows.map((row) => ({
      base: row.base,
      quote: row.quote,
      asOf: CalendarDate.parse(row.asOf),
      rate: Quantity.fromScaled(row.providerRateScaled ?? row.userRateScaled ?? 0),
      providerId: row.providerId,
      sourceType: row.sourceType as PriceSourceType,
      ingestedAt: row.ingestedAt,
      derivation: row.derivation,
      userId: row.userId,
      userRate: row.userRateScaled === null ? null : Quantity.fromScaled(row.userRateScaled),
    }));
  }

  async setUserRate(rate: FxQuote & { userId: UserId }): Promise<void> {
    await this.db.insert(fxRates).values({
      id: newUuid(),
      userId: rate.userId.value,
      base: rate.base,
      quote: rate.quote,
      asOf: rate.asOf.toISO(),
      providerId: rate.providerId,
      providerRateScaled: null,
      userRateScaled: rate.rate.toScaledNumber(),
      sourceType: "MANUAL",
      derivation: null,
      ingestedAt: rate.ingestedAt,
    });
  }
}

/* ═══ DrizzleImportRepository ═════════════════════════════════════════ */

/**
 * libSQL implementation of {@link ImportRepository}.
 *
 * `raw_json` holds what the file said and `parsed_json` holds what we made of it,
 * as two separate columns. That separation is what makes a mis-parse fixable: the
 * proposal can be recomputed from the raw row without asking the user to upload
 * the file again, and the raw row is the evidence when the two disagree.
 */
/** Opaque keyset cursor for the import history: `<createdAtMs>.<id>`, base64url. */
const ImportCursor = {
  encode(at: Date, id: string): string {
    return Buffer.from(`${at.getTime()}.${id}`, "utf8").toString("base64url");
  },
  decode(cursor: string): { at: Date; id: string } | null {
    try {
      const text = Buffer.from(cursor, "base64url").toString("utf8");
      const dot = text.indexOf(".");
      const ms = Number(text.slice(0, dot));
      if (dot < 1 || !Number.isSafeInteger(ms)) return null;
      return { at: new Date(ms), id: text.slice(dot + 1) };
    } catch {
      return null;
    }
  },
};

export class DrizzleImportRepository implements ImportRepository {
  constructor(
    private readonly db: Database,
    private readonly classifier: ImportBatchSourceClassifier = new ImportBatchSourceClassifier(),
  ) {}

  async findBatchByFileHash(userId: UserId, fileHash: string): Promise<ImportBatchRecord | null> {
    const [row] = await this.db
      .select()
      .from(importBatches)
      .where(
        and(
          eq(importBatches.userId, userId.value),
          isNull(importBatches.deletedAt),
          eq(importBatches.fileHash, fileHash),
          // An undone import frees its hash: re-importing a corrected file is
          // exactly what a user does next, and I02 must not block that.
          sql`${importBatches.status} <> 'UNDONE'`,
        ),
      )
      .limit(1);
    return row ? ImportMapper.toBatch(row) : null;
  }

  async createBatch(
    userId: UserId,
    batch: ImportBatchRecord,
    rows: readonly StagedRow[],
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.insert(importBatches).values({
        id: batch.id,
        userId: userId.value,
        kind: batch.kind,
        accountId: batch.accountId?.value ?? null,
        fileName: batch.fileName,
        fileHash: batch.fileHash,
        rowsRead: batch.rowsRead,
        rowsImported: batch.rowsImported,
        rowsDuplicate: batch.rowsDuplicate,
        rowsFailed: batch.rowsFailed,
        status: batch.status,
        problemsJson: ImportMapper.toDiagnosticsJson(batch.diagnostics),
      });

      for (let index = 0; index < rows.length; index += PARAM_CHUNK) {
        const chunk = rows.slice(index, index + PARAM_CHUNK);
        await tx.insert(importRows).values(
          chunk.map((row) => ({
            id: row.id,
            batchId: batch.id,
            userId: userId.value,
            rowIndex: row.rowIndex,
            rawJson: row.raw,
            parsedJson: ImportMapper.toParsedJson(row),
            status: row.status,
            matchedTransactionId: row.matchedTransactionId,
            matchPass: row.matchPass,
            rejectedReason: row.rejectedReason,
          })),
        );
      }
    });
  }

  /**
   * Staged-but-unposted rows per destination account.
   *
   * "Unposted" is `PARSED`, or `CONFIRMED` with no transaction behind it — the
   * same pair the review screen counts as remaining, kept identical on purpose so
   * a warning and the screen it points at can never disagree about how much is
   * left.
   */
  async pendingRowCounts(
    userId: UserId,
  ): Promise<readonly { accountId: string; rows: Count; batches: Count; pending: readonly PendingImportBatch[] }[]> {
    // One read, grouped per batch; per-account totals are summed here so the
    // account warning and the dashboard's batch link come from the same rows.
    const rows = await this.db
      .select({
        accountId: importBatches.accountId,
        batchId: importBatches.id,
        fileHash: importBatches.fileHash,
        rows: count(importRows.id),
      })
      .from(importRows)
      .innerJoin(importBatches, eq(importRows.batchId, importBatches.id))
      .where(
        and(
          eq(importRows.userId, userId.value),
          isNull(importRows.deletedAt),
          isNull(importBatches.deletedAt),
          sql`${importBatches.status} <> 'UNDONE'`,
          or(
            eq(importRows.status, "PARSED"),
            and(eq(importRows.status, "CONFIRMED"), isNull(importRows.matchedTransactionId)),
          ),
        ),
      )
      .groupBy(importBatches.accountId, importBatches.id, importBatches.fileHash);

    const byAccount = new Map<string, PendingImportBatch[]>();
    for (const row of rows) {
      if (row.accountId === null) continue;
      const list = byAccount.get(row.accountId) ?? [];
      list.push({ batchId: row.batchId, source: this.classifier.source(row.fileHash), rows: Number(row.rows) });
      byAccount.set(row.accountId, list);
    }
    return [...byAccount].map(([accountId, pending]) => ({
      accountId,
      rows: Count(pending.reduce((total, batch) => total + batch.rows, 0)),
      batches: Count(pending.length),
      pending,
    }));
  }

  async findBatch(userId: UserId, batchId: string): Promise<ImportBatchRecord | null> {
    const [row] = await this.db
      .select()
      .from(importBatches)
      .where(
        and(
          eq(importBatches.userId, userId.value),
          isNull(importBatches.deletedAt),
          eq(importBatches.id, batchId),
        ),
      )
      .limit(1);
    return row ? ImportMapper.toBatch(row) : null;
  }

  async listBatches(userId: UserId, limit = 20): Promise<readonly ImportBatchRecord[]> {
    const rows = await this.db
      .select()
      .from(importBatches)
      .where(and(eq(importBatches.userId, userId.value), isNull(importBatches.deletedAt)))
      .orderBy(desc(importBatches.createdAt))
      .limit(limit);
    return rows.map(ImportMapper.toBatch);
  }

  async listRows(
    userId: UserId,
    batchId: string,
    options?: { statuses?: readonly ImportRowStatus[] },
  ): Promise<readonly StagedRow[]> {
    /*
     * A duplicate match is a claim about a *live* ledger transaction. Transactions
     * are soft-deleted, so the intentionally non-FK `matched_transaction_id` can
     * outlive the row it matched. Release that stale claim before applying the
     * caller's status filter; otherwise `listRows(..., { statuses: ["PARSED"] })`
     * can never surface it for confirmation and real statement movement remains
     * withheld indefinitely.
     *
     * Only matcher-owned rows (`MATCHED`) are repaired. A CONFIRMED row uses the
     * same column to remember the transaction it posted and must not silently be
     * turned back into an unreviewed import row.
     */
    await this.db
      .update(importRows)
      .set({
        status: "PARSED",
        matchedTransactionId: null,
        matchPass: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(importRows.userId, userId.value),
          eq(importRows.batchId, batchId),
          eq(importRows.status, "MATCHED"),
          isNull(importRows.deletedAt),
          sql`${importRows.matchedTransactionId} IS NOT NULL`,
          sql`NOT EXISTS (
            SELECT 1
            FROM ${transactions}
            WHERE ${transactions.userId} = ${importRows.userId}
              AND ${transactions.id} = ${importRows.matchedTransactionId}
              AND ${transactions.deletedAt} IS NULL
          )`,
        ),
      );

    const rows = await this.db
      .select()
      .from(importRows)
      .where(
        and(
          eq(importRows.userId, userId.value),
          isNull(importRows.deletedAt),
          eq(importRows.batchId, batchId),
          options?.statuses?.length ? inArray(importRows.status, [...options.statuses]) : undefined,
        ),
      )
      .orderBy(asc(importRows.rowIndex));
    return rows.map(ImportMapper.toStagedRow);
  }

  async setRowStatus(
    userId: UserId,
    rowId: string,
    patch: {
      status: ImportRowStatus;
      proposedAccountId?: AccountId | null;
      matchedTransactionId?: string | null;
      matchPass?: number | null;
      rejectedReason?: string | null;
    },
  ): Promise<void> {
    const [existing] = await this.db
      .select()
      .from(importRows)
      .where(and(eq(importRows.userId, userId.value), eq(importRows.id, rowId)))
      .limit(1);
    if (!existing) return;

    const current = ImportMapper.toStagedRow(existing);
    const next: StagedRow = {
      ...current,
      status: patch.status,
      proposedAccountId:
        patch.proposedAccountId === undefined ? current.proposedAccountId : patch.proposedAccountId,
    };

    await this.db
      .update(importRows)
      .set({
        status: patch.status,
        parsedJson: ImportMapper.toParsedJson(next),
        matchedTransactionId:
          patch.matchedTransactionId === undefined
            ? existing.matchedTransactionId
            : patch.matchedTransactionId,
        matchPass: patch.matchPass === undefined ? existing.matchPass : patch.matchPass,
        rejectedReason:
          patch.rejectedReason === undefined ? existing.rejectedReason : patch.rejectedReason,
        updatedAt: new Date(),
      })
      .where(and(eq(importRows.userId, userId.value), eq(importRows.id, rowId)));
  }

  /**
   * {@link setRowStatus} for many rows in one database transaction (12h): one read
   * of the rows, one update each, one commit. Same patch semantics — an omitted
   * field keeps its stored value; an unknown or foreign row id is skipped.
   */
  async setRowStatuses(
    userId: UserId,
    patches: readonly { rowId: string; patch: RowStatusPatch }[],
  ): Promise<void> {
    if (patches.length === 0) return;
    await this.db.transaction(async (tx) => {
      const ids = [...new Set(patches.map((entry) => entry.rowId))];
      const existingById = new Map<string, typeof importRows.$inferSelect>();
      for (let i = 0; i < ids.length; i += PARAM_CHUNK) {
        const found = await tx
          .select()
          .from(importRows)
          .where(and(eq(importRows.userId, userId.value), inArray(importRows.id, ids.slice(i, i + PARAM_CHUNK))));
        for (const row of found) existingById.set(row.id, row);
      }
      const updatedAt = new Date();
      for (const { rowId, patch } of patches) {
        const existing = existingById.get(rowId);
        if (!existing) continue;
        const current = ImportMapper.toStagedRow(existing);
        const next: StagedRow = {
          ...current,
          status: patch.status,
          proposedAccountId:
            patch.proposedAccountId === undefined ? current.proposedAccountId : patch.proposedAccountId,
        };
        const values = {
          status: patch.status,
          parsedJson: ImportMapper.toParsedJson(next),
          matchedTransactionId:
            patch.matchedTransactionId === undefined ? existing.matchedTransactionId : patch.matchedTransactionId,
          matchPass: patch.matchPass === undefined ? existing.matchPass : patch.matchPass,
          rejectedReason: patch.rejectedReason === undefined ? existing.rejectedReason : patch.rejectedReason,
          updatedAt,
        };
        await tx
          .update(importRows)
          .set(values)
          .where(and(eq(importRows.userId, userId.value), eq(importRows.id, rowId)));
        // A later patch for the same row in this call sees this one.
        existingById.set(rowId, { ...existing, ...values });
      }
    });
  }

  async setBatchOutcome(
    userId: UserId,
    batchId: string,
    outcome: {
      status: ImportBatchStatus;
      rowsImported?: number;
      rowsDuplicate?: number;
      rowsFailed?: number;
      completedAt?: Date;
    },
  ): Promise<void> {
    await this.db
      .update(importBatches)
      .set({
        status: outcome.status,
        ...(outcome.rowsImported === undefined ? {} : { rowsImported: outcome.rowsImported }),
        ...(outcome.rowsDuplicate === undefined ? {} : { rowsDuplicate: outcome.rowsDuplicate }),
        ...(outcome.rowsFailed === undefined ? {} : { rowsFailed: outcome.rowsFailed }),
        ...(outcome.completedAt === undefined ? {} : { completedAt: outcome.completedAt }),
      })
      .where(and(eq(importBatches.userId, userId.value), eq(importBatches.id, batchId)));
  }

  async softDeleteBatchesForAccount(
    userId: UserId,
    accountId: AccountId,
    at: Date,
  ): Promise<Count> {
    return this.db.transaction(async (tx) => {
      const batchIds = await tx
        .select({ id: importBatches.id })
        .from(importBatches)
        .where(
          and(
            eq(importBatches.userId, userId.value),
            eq(importBatches.accountId, accountId.value),
            isNull(importBatches.deletedAt),
          ),
        );
      if (batchIds.length === 0) return Count(0);

      const ids = batchIds.map((row) => row.id);
      await tx
        .update(importRows)
        .set({ deletedAt: at, updatedAt: at })
        .where(
          and(
            eq(importRows.userId, userId.value),
            inArray(importRows.batchId, ids),
            isNull(importRows.deletedAt),
          ),
        );
      await tx
        .update(importBatches)
        .set({ deletedAt: at })
        .where(and(eq(importBatches.userId, userId.value), inArray(importBatches.id, ids)));
      return Count(ids.length);
    });
  }

  async pageBatches(userId: UserId, query: ImportBatchPageQuery): Promise<ImportBatchPage> {
    const limit = Math.min(Math.max(Number(query.limit ?? 25), 1), 200);
    const filters = [eq(importBatches.userId, userId.value), isNull(importBatches.deletedAt)];
    const needle = query.q?.trim().toLowerCase();
    if (needle) {
      const escaped = needle.replace(/[!%_]/g, (c) => `!${c}`);
      filters.push(sql`lower(${importBatches.fileName}) LIKE ${`%${escaped}%`} ESCAPE '!'`);
    }
    if (query.status) filters.push(eq(importBatches.status, query.status));
    if (query.accountId) filters.push(eq(importBatches.accountId, query.accountId));
    if (query.month && /^\d{4}-\d{2}$/.test(query.month)) {
      filters.push(sql`EXISTS (
        SELECT 1 FROM ${importRows}
        WHERE ${importRows.batchId} = ${importBatches.id}
          AND ${importRows.userId} = ${userId.value}
          AND ${importRows.deletedAt} IS NULL
          AND substr(json_extract(${importRows.parsedJson}, '$.date'), 1, 7) = ${query.month}
      )`);
    }

    const after = query.after ? ImportCursor.decode(query.after) : null;
    const before = !after && query.before ? ImportCursor.decode(query.before) : null;
    if (after) {
      filters.push(
        or(
          gt(importBatches.createdAt, after.at),
          and(eq(importBatches.createdAt, after.at), gt(importBatches.id, after.id)),
        )!,
      );
    } else if (before) {
      filters.push(
        or(
          lt(importBatches.createdAt, before.at),
          and(eq(importBatches.createdAt, before.at), lt(importBatches.id, before.id)),
        )!,
      );
    }

    const rows = await this.db
      .select()
      .from(importBatches)
      .where(and(...filters))
      .orderBy(
        ...(after
          ? [asc(importBatches.createdAt), asc(importBatches.id)]
          : [desc(importBatches.createdAt), desc(importBatches.id)]),
      )
      .limit(limit + 1);

    const more = rows.length > limit;
    const slice = rows.slice(0, limit);
    if (after) slice.reverse();
    const first = slice[0];
    const last = slice[slice.length - 1];
    const hasOlder = after ? slice.length > 0 : more;
    const hasNewer = after ? more : before !== null && slice.length > 0;
    return {
      batches: slice.map(ImportMapper.toBatch),
      olderCursor: hasOlder && last ? ImportCursor.encode(last.createdAt, last.id) : null,
      newerCursor: hasNewer && first ? ImportCursor.encode(first.createdAt, first.id) : null,
    };
  }

  async batchStats(
    userId: UserId,
    batchIds: readonly string[],
  ): Promise<readonly ImportBatchStats[]> {
    if (batchIds.length === 0) return [];
    const dateExpr = sql<string | null>`json_extract(${importRows.parsedJson}, '$.date')`;
    const rows = await this.db
      .select({
        batchId: importRows.batchId,
        remaining: sql<number>`SUM(CASE WHEN ${importRows.status} = 'PARSED'
          OR (${importRows.status} = 'CONFIRMED' AND ${importRows.matchedTransactionId} IS NULL)
          THEN 1 ELSE 0 END)`,
        firstDate: sql<string | null>`MIN(${dateExpr})`,
        lastDate: sql<string | null>`MAX(${dateExpr})`,
      })
      .from(importRows)
      .where(
        and(
          eq(importRows.userId, userId.value),
          isNull(importRows.deletedAt),
          inArray(importRows.batchId, [...batchIds]),
        ),
      )
      .groupBy(importRows.batchId);
    return rows.map((row) => ({
      batchId: row.batchId,
      remaining: Count(Number(row.remaining ?? 0)),
      firstDate: row.firstDate ?? null,
      lastDate: row.lastDate ?? null,
    }));
  }

  async findOpenPullBatch(
    userId: UserId,
    accountId: AccountId,
    fileHashPrefix: string,
  ): Promise<ImportBatchRecord | null> {
    const escaped = fileHashPrefix.replace(/[\\%_]/g, (c) => `\\${c}`);
    const [row] = await this.db
      .select()
      .from(importBatches)
      .where(
        and(
          eq(importBatches.userId, userId.value),
          eq(importBatches.accountId, accountId.value),
          isNull(importBatches.deletedAt),
          sql`${importBatches.fileHash} LIKE ${escaped + "%"} ESCAPE '\\'`,
          sql`${importBatches.status} NOT IN ('UNDONE', 'COMPLETED')`,
        ),
      )
      .orderBy(desc(importBatches.createdAt), desc(importBatches.id))
      .limit(1);
    return row ? ImportMapper.toBatch(row) : null;
  }

  async findPullRowsByExternalIds(
    userId: UserId,
    accountId: AccountId,
    fileHashPrefix: string,
    externalIds: readonly string[],
  ): Promise<readonly StagedRow[]> {
    const ids = [...new Set(externalIds)];
    if (ids.length === 0) return [];
    const escaped = fileHashPrefix.replace(/[\\%_]/g, (c) => `\\${c}`);
    const out: StagedRow[] = [];
    for (let index = 0; index < ids.length; index += PARAM_CHUNK) {
      const chunk = ids.slice(index, index + PARAM_CHUNK);
      const rows = await this.db
        .select({ row: importRows })
        .from(importRows)
        .innerJoin(importBatches, eq(importRows.batchId, importBatches.id))
        .where(
          and(
            eq(importRows.userId, userId.value),
            eq(importBatches.userId, userId.value),
            eq(importBatches.accountId, accountId.value),
            isNull(importRows.deletedAt),
            isNull(importBatches.deletedAt),
            ne(importBatches.status, "UNDONE"),
            sql`${importBatches.fileHash} LIKE ${escaped + "%"} ESCAPE '\\'`,
            inArray(sql`json_extract(${importRows.parsedJson}, '$.externalId')`, chunk),
          ),
        );
      for (const { row } of rows) out.push(ImportMapper.toStagedRow(row));
    }
    return out;
  }

  async maxRowIndex(userId: UserId, batchId: string): Promise<number> {
    const [row] = await this.db
      .select({ value: max(importRows.rowIndex) })
      .from(importRows)
      .where(and(eq(importRows.userId, userId.value), eq(importRows.batchId, batchId)));
    return row?.value ?? -1;
  }

  async appendRows(
    userId: UserId,
    batchId: string,
    rows: readonly StagedRow[],
    supersede?: { readonly rowIds: readonly string[]; readonly reason: string },
  ): Promise<void> {
    const superseded = supersede?.rowIds ?? [];
    if (rows.length === 0 && superseded.length === 0) return;
    const context = newRequestContext(userId.value, new SystemClock());
    await new UnitOfWork(this.db, context).mutateAtomic({
      action: "UPDATE",
      entityType: "import_batches",
      entityId: batchId,
      before: null,
      touchedAccountIds: [],
      event: {
        type: "import_batch.rows_appended",
        aggregateType: "import_batches",
        aggregateId: batchId,
        payload: { appended: rows.length, superseded: superseded.length },
        effectiveOn: null,
      },
      apply: async (tx) => {
        const [batch] = await tx
          .select()
          .from(importBatches)
          .where(and(eq(importBatches.userId, userId.value), eq(importBatches.id, batchId), isNull(importBatches.deletedAt)))
          .limit(1);
        if (!batch) throw new ValidationError("That import batch no longer exists.");
        for (let index = 0; index < rows.length; index += PARAM_CHUNK) {
          const chunk = rows.slice(index, index + PARAM_CHUNK);
          await tx.insert(importRows).values(
            chunk.map((row) => ({
              id: row.id,
              batchId,
              userId: userId.value,
              rowIndex: row.rowIndex,
              rawJson: row.raw,
              parsedJson: ImportMapper.toParsedJson({ ...row, batchId }),
              status: row.status,
              matchedTransactionId: row.matchedTransactionId,
              matchPass: row.matchPass,
              rejectedReason: row.rejectedReason,
            })),
          );
        }
        const now = new Date();
        for (let index = 0; index < superseded.length; index += PARAM_CHUNK) {
          await tx
            .update(importRows)
            .set({ status: "REJECTED", rejectedReason: supersede?.reason ?? null, updatedAt: now })
            .where(
              and(
                eq(importRows.userId, userId.value),
                inArray(importRows.id, superseded.slice(index, index + PARAM_CHUNK)),
              ),
            );
        }
        const duplicates = rows.filter((row) => row.status === "MATCHED").length;
        const after = {
          status: "PARTIAL" as const,
          rowsRead: batch.rowsRead + rows.length,
          rowsDuplicate: batch.rowsDuplicate + duplicates,
        };
        await tx
          .update(importBatches)
          .set(after)
          .where(and(eq(importBatches.userId, userId.value), eq(importBatches.id, batchId)));
        return {
          result: undefined,
          before: { status: batch.status, rowsRead: batch.rowsRead, rowsDuplicate: batch.rowsDuplicate },
          after: { ...after, appendedRowIds: rows.map((row) => row.id), supersededRowIds: superseded },
        };
      },
    });
  }

  async coverage(userId: UserId, year: Ordinal): Promise<readonly ImportCoverageCell[]> {
    const monthExpr = sql<string>`substr(json_extract(${importRows.parsedJson}, '$.date'), 1, 7)`;
    /*
     * Covered means "really in the ledger" (import-batch-reconciliation D5): a
     * row added by this batch (CONFIRMED) or recognised as already recorded
     * (MATCHED, pass 0), linked to a transaction that is still live. A staged
     * row, a "looks familiar" suggestion, or a row whose transaction was later
     * removed is waiting, not covered; a skipped row is neither.
     */
    const live = sql`${transactions.id} IS NOT NULL`;
    const linked = sql`(${importRows.status} = 'CONFIRMED' OR (${importRows.status} = 'MATCHED' AND ${importRows.matchPass} = 0)) AND ${live}`;
    /*
     * A Wallet sync goes through the statement pipeline, so its batches are
     * BANK_STATEMENT too. Each of its rows carries `source: "wallet"` in the
     * verbatim raw line (wallet-source.ts); that, not the batch name, tells a
     * synced month from one backed by an uploaded statement.
     *
     * Count distinct transactions, not rows: every re-sync (and an overlapping
     * statement) records a MATCHED pass-0 row for a transaction an earlier
     * batch already posted, so a row count inflates the month.
     */
    const fromWallet = sql`(CASE WHEN json_valid(${importRows.rawJson}) THEN json_extract(${importRows.rawJson}, '$.source') = 'wallet' ELSE 0 END)`;
    const rows = await this.db
      .select({
        accountId: importBatches.accountId,
        month: monthExpr,
        rows: sql<number>`COUNT(DISTINCT CASE WHEN ${linked} AND NOT ${fromWallet} THEN ${transactions.id} END)`,
        synced: sql<number>`COUNT(DISTINCT CASE WHEN ${linked} AND ${fromWallet} THEN ${transactions.id} END)`,
        linkedRows: sql<number>`SUM(CASE WHEN ${linked} THEN 1 ELSE 0 END)`,
        skipped: sql<number>`SUM(CASE WHEN ${importRows.status} = 'REJECTED' THEN 1 ELSE 0 END)`,
        total: count(importRows.id),
      })
      .from(importRows)
      .innerJoin(importBatches, eq(importRows.batchId, importBatches.id))
      .leftJoin(
        transactions,
        and(
          eq(transactions.id, importRows.matchedTransactionId),
          eq(transactions.userId, userId.value),
          isNull(transactions.deletedAt),
        ),
      )
      .where(
        and(
          eq(importRows.userId, userId.value),
          isNull(importRows.deletedAt),
          isNull(importBatches.deletedAt),
          eq(importBatches.kind, "BANK_STATEMENT"),
          ne(importBatches.status, "UNDONE"),
          isNotNull(importBatches.accountId),
          sql`substr(json_extract(${importRows.parsedJson}, '$.date'), 1, 4) = ${String(year).padStart(4, "0")}`,
        ),
      )
      .groupBy(importBatches.accountId, monthExpr);
    return rows
      .filter((row): row is typeof row & { accountId: string } => row.accountId !== null)
      .map((row) => {
        const linkedRows = Number(row.linkedRows ?? 0);
        const skipped = Number(row.skipped ?? 0);
        return {
          accountId: row.accountId,
          month: Ordinal(Number(row.month.slice(5, 7))),
          rows: Count(Number(row.rows ?? 0)),
          synced: Count(Number(row.synced ?? 0)),
          staged: Count(Number(row.total) - linkedRows - skipped),
          skipped: Count(skipped),
        };
      });
  }

  async liveTransactionsByFingerprint(
    userId: UserId,
    fingerprints: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    const unique = [...new Set(fingerprints)];
    const out = new Map<string, string>();
    for (let index = 0; index < unique.length; index += PARAM_CHUNK) {
      const found = await this.db
        .select({ id: transactions.id, fingerprint: transactions.fingerprint })
        .from(transactions)
        .where(
          and(
            eq(transactions.userId, userId.value),
            isNull(transactions.deletedAt),
            inArray(transactions.fingerprint, unique.slice(index, index + PARAM_CHUNK)),
          ),
        );
      for (const row of found) if (row.fingerprint) out.set(row.fingerprint, row.id);
    }
    return out;
  }

  async liveTransactionIds(userId: UserId, ids: readonly string[]): Promise<ReadonlySet<string>> {
    const unique = [...new Set(ids)];
    const out = new Set<string>();
    for (let index = 0; index < unique.length; index += PARAM_CHUNK) {
      const found = await this.db
        .select({ id: transactions.id })
        .from(transactions)
        .where(
          and(
            eq(transactions.userId, userId.value),
            isNull(transactions.deletedAt),
            inArray(transactions.id, unique.slice(index, index + PARAM_CHUNK)),
          ),
        );
      for (const row of found) out.add(row.id);
    }
    return out;
  }

  async batchesLinkedToBatchTransactions(userId: UserId, batchId: string): Promise<readonly string[]> {
    const rows = await this.db
      .selectDistinct({ batchId: importRows.batchId })
      .from(importRows)
      .innerJoin(importBatches, eq(importRows.batchId, importBatches.id))
      .where(
        and(
          eq(importRows.userId, userId.value),
          isNull(importRows.deletedAt),
          isNull(importBatches.deletedAt),
          ne(importBatches.status, "UNDONE"),
          ne(importRows.batchId, batchId),
          sql`${importRows.matchedTransactionId} IN (
            SELECT ${transactions.id} FROM ${transactions}
            WHERE ${transactions.userId} = ${userId.value} AND ${transactions.importBatchId} = ${batchId}
          )`,
        ),
      );
    return rows.map((row) => row.batchId);
  }

  async applyReconciliation(
    userId: UserId,
    batchId: string,
    patches: readonly { rowId: string; patch: RowStatusPatch }[],
    outcome: { status: ImportBatchStatus; rowsImported: Count; rowsDuplicate: Count; completedAt?: Date },
  ): Promise<void> {
    const context = newRequestContext(userId.value, new SystemClock());
    await new UnitOfWork(this.db, context).mutateAtomic({
      action: "UPDATE",
      entityType: "import_batches",
      entityId: batchId,
      before: null,
      touchedAccountIds: [],
      event: {
        type: "import_batch.reconciled",
        aggregateType: "import_batches",
        aggregateId: batchId,
        payload: { rows: patches.length, status: outcome.status },
        effectiveOn: null,
      },
      apply: async (tx) => {
        const [batch] = await tx
          .select()
          .from(importBatches)
          .where(and(eq(importBatches.userId, userId.value), eq(importBatches.id, batchId), isNull(importBatches.deletedAt)))
          .limit(1);
        if (!batch) throw new ValidationError("That import batch no longer exists.");
        const now = new Date();
        for (const { rowId, patch } of patches) {
          await tx
            .update(importRows)
            .set({
              status: patch.status,
              ...(patch.matchedTransactionId === undefined ? {} : { matchedTransactionId: patch.matchedTransactionId }),
              ...(patch.matchPass === undefined ? {} : { matchPass: patch.matchPass }),
              ...(patch.rejectedReason === undefined ? {} : { rejectedReason: patch.rejectedReason }),
              updatedAt: now,
            })
            .where(and(eq(importRows.userId, userId.value), eq(importRows.batchId, batchId), eq(importRows.id, rowId)));
        }
        const after = {
          status: outcome.status,
          rowsImported: outcome.rowsImported,
          rowsDuplicate: outcome.rowsDuplicate,
          ...(outcome.completedAt === undefined ? {} : { completedAt: outcome.completedAt }),
        };
        await tx
          .update(importBatches)
          .set(after)
          .where(and(eq(importBatches.userId, userId.value), eq(importBatches.id, batchId)));
        return {
          result: undefined,
          before: { status: batch.status, rowsImported: batch.rowsImported, rowsDuplicate: batch.rowsDuplicate },
          after: { ...after, patches: patches.map(({ rowId, patch }) => ({ rowId, ...patch })) },
        };
      },
    });
  }

  async unpostedRowsInOtherPendingBatches(
    userId: UserId,
    accountId: AccountId,
    excludeBatchId: string,
  ): Promise<readonly { batchId: string; fileName: string; stagedOn: string; row: StagedRow }[]> {
    const rows = await this.db
      .select({ row: importRows, fileName: importBatches.fileName, createdAt: importBatches.createdAt })
      .from(importRows)
      .innerJoin(importBatches, eq(importRows.batchId, importBatches.id))
      .where(
        and(
          eq(importRows.userId, userId.value),
          eq(importBatches.userId, userId.value),
          eq(importBatches.accountId, accountId.value),
          ne(importBatches.id, excludeBatchId),
          eq(importBatches.status, "PARTIAL"),
          isNull(importRows.deletedAt),
          isNull(importBatches.deletedAt),
          or(
            eq(importRows.status, "PARSED"),
            and(eq(importRows.status, "MATCHED"), isNull(importRows.matchedTransactionId)),
            and(eq(importRows.status, "CONFIRMED"), isNull(importRows.matchedTransactionId)),
          ),
        ),
      );
    return rows.map(({ row, fileName, createdAt }) => ({
      batchId: row.batchId,
      fileName,
      stagedOn: createdAt.toISOString().slice(0, 10),
      row: ImportMapper.toStagedRow(row),
    }));
  }

  async softDeleteBatch(userId: UserId, batchId: string, at: Date): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(importRows)
        .set({ deletedAt: at, updatedAt: at })
        .where(
          and(
            eq(importRows.userId, userId.value),
            eq(importRows.batchId, batchId),
            isNull(importRows.deletedAt),
          ),
        );

      await tx
        .update(importBatches)
        .set({ deletedAt: at })
        .where(
          and(
            eq(importBatches.userId, userId.value),
            eq(importBatches.id, batchId),
            isNull(importBatches.deletedAt),
          ),
        );
    });
  }
}

type ImportBatchRow = typeof importBatches.$inferSelect;
type ImportRowRow = typeof importRows.$inferSelect;

/** The JSON shape of a staged row's parse. Money as minor units, never a float. */
/**
 * `import_batches.problems_json`, as it is actually written.
 *
 * Money is stored as minor units in a string plus its currency code, never as a
 * JSON number: paise above 2^53 would round, and would look fine until they did.
 * The same rule `ParsedRowJson` follows below, for the same reason.
 */
interface DiagnosticsJson {
  verdict: {
    trust: ImportTrust;
    checked: number;
    breaks: { rowIndex: number; expectedMinor: string; printedMinor: string }[];
    mapping: Record<string, number>;
    closingMinor: string | null;
    controls: { status: "ABSENT" | "MATCHED" | "MISMATCHED"; detail: string | null };
  };
  currency: string;
  problems: { rowIndex: number; reason: string; raw: string }[];
  override: { reason: string; at: string } | null;
  statement: { accountSuffix: string | null; periodFrom: string | null; periodTo: string | null } | null;
  warnings: string[];
  fingerprint: string | null;
}

interface ParsedRowJson {
  date: string;
  description: string;
  reference: string | null;
  amountMinor: string;
  currency: string;
  direction: RowDirection;
  balanceAfterMinor: string | null;
  occurrence: number;
  proposedAccountId: string | null;
  intent: MovementIntent;
  because: string;
  /** Only written by a mutable pull source (Wallet); absent on file imports. */
  externalId?: string | null;
}

export const ImportMapper = {
  toBatch(row: ImportBatchRow): ImportBatchRecord {
    return {
      id: row.id,
      kind: row.kind,
      accountId: row.accountId ? AccountId.from(row.accountId) : null,
      fileName: row.fileName,
      fileHash: row.fileHash,
      rowsRead: Count(row.rowsRead),
      rowsImported: Count(row.rowsImported),
      rowsDuplicate: Count(row.rowsDuplicate),
      rowsFailed: Count(row.rowsFailed),
      status: row.status,
      diagnostics: ImportMapper.fromDiagnosticsJson(row.problemsJson),
    };
  },

  toDiagnosticsJson(diagnostics: ImportDiagnostics | null): string | null {
    if (!diagnostics) return null;
    const currency =
      diagnostics.verdict.closingBalance?.currency.code ??
      diagnostics.verdict.breaks[0]?.printed.currency.code ??
      Currency.reporting.code;
    const payload: DiagnosticsJson = {
      verdict: {
        trust: diagnostics.verdict.trust,
        checked: diagnostics.verdict.checked,
        breaks: diagnostics.verdict.breaks.map((brk) => ({
          rowIndex: brk.rowIndex,
          expectedMinor: brk.expected.minor.toString(),
          printedMinor: brk.printed.minor.toString(),
        })),
        mapping: { ...diagnostics.verdict.mapping },
        closingMinor: diagnostics.verdict.closingBalance?.minor.toString() ?? null,
        controls: { ...diagnostics.verdict.controls },
      },
      currency,
      problems: diagnostics.problems.map((problem) => ({ ...problem })),
      override: diagnostics.override,
      statement: diagnostics.statement,
      warnings: [...diagnostics.warnings],
      fingerprint: diagnostics.fingerprint,
    };
    return JSON.stringify(payload);
  },

  /*
   * Tolerant on the way in: every batch staged before this column was written
   * has `null` here, and a few have the bare `StatementProblem[]` the column was
   * originally specified to hold. Neither is corruption, and neither should stop
   * a review screen from rendering.
   */
  fromDiagnosticsJson(raw: string | null): ImportDiagnostics | null {
    if (!raw) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
    if (typeof parsed !== "object" || parsed === null) return null;
    const payload = parsed as Partial<DiagnosticsJson>;
    if (!payload.verdict) return null;

    let currency = Currency.reporting;
    try {
      if (payload.currency) currency = Currency.of(payload.currency);
    } catch {
      // An unknown code is not worth losing the whole diagnostic over.
    }
    const money = (minor: string | null | undefined): Money | null =>
      minor === null || minor === undefined ? null : Money.fromMinor(BigInt(minor), currency);

    return {
      verdict: {
        trust: payload.verdict.trust,
        checked: Count(payload.verdict.checked),
        breaks: (payload.verdict.breaks ?? []).map((brk: DiagnosticsJson["verdict"]["breaks"][number]) => ({
          rowIndex: Ordinal(brk.rowIndex),
          expected: money(brk.expectedMinor)!,
          printed: money(brk.printedMinor)!,
        })),
        mapping: Object.fromEntries(Object.entries(payload.verdict.mapping ?? {}).map(([key, index]) => [key, Ordinal(index)])),
        closingBalance: money(payload.verdict.closingMinor),
        // Absent on every batch written before the control check existed, which
        // is honest: nothing checked them.
        controls: payload.verdict.controls ?? { status: "ABSENT", detail: null },
      },
      problems: (payload.problems ?? []).map((problem) => ({ ...problem, rowIndex: Ordinal(problem.rowIndex) })),
      override: payload.override ?? null,
      statement: payload.statement ?? null,
      warnings: payload.warnings ?? [],
      fingerprint: payload.fingerprint ?? null,
    };
  },

  toParsedJson(row: StagedRow): string {
    const payload: ParsedRowJson = {
      date: row.date.toISO(),
      description: row.description,
      reference: row.reference,
      // A string, so the exact integer survives JSON. A number would lose paise
      // above 2^53 and, worse, would look fine right up until it did.
      amountMinor: row.amount.minor.toString(),
      currency: row.amount.currency.code,
      direction: row.direction,
      balanceAfterMinor: row.balanceAfter?.minor.toString() ?? null,
      occurrence: row.occurrence,
      proposedAccountId: row.proposedAccountId?.value ?? null,
      intent: row.intent,
      because: row.because,
      ...(row.externalId ? { externalId: row.externalId } : {}),
    };
    return JSON.stringify(payload);
  },

  toStagedRow(row: ImportRowRow): StagedRow {
    const parsed = JSON.parse(row.parsedJson ?? "{}") as Partial<ParsedRowJson>;
    return {
      id: row.id,
      batchId: row.batchId,
      rowIndex: Ordinal(row.rowIndex),
      status: row.status,
      date: CalendarDate.parse(parsed.date ?? "1970-01-01"),
      description: parsed.description ?? "",
      reference: parsed.reference ?? null,
      amount: Money.fromMinor(
        BigInt(parsed.amountMinor ?? "0"),
        Currency.of(parsed.currency ?? Currency.reporting.code),
      ),
      direction: parsed.direction ?? "DEBIT",
      balanceAfter:
        parsed.balanceAfterMinor == null
          ? null
          : Money.fromMinor(
              BigInt(parsed.balanceAfterMinor),
              Currency.of(parsed.currency ?? Currency.reporting.code),
            ),
      occurrence: Ordinal(parsed.occurrence ?? 0),
      raw: row.rawJson,
      proposedAccountId: parsed.proposedAccountId ? AccountId.from(parsed.proposedAccountId) : null,
      intent: parsed.intent ?? "SPEND",
      because: parsed.because ?? "",
      matchedTransactionId: row.matchedTransactionId,
      matchPass: row.matchPass === null ? null : Ordinal(row.matchPass),
      rejectedReason: row.rejectedReason,
      externalId: parsed.externalId ?? null,
    };
  },
};

/* ═══ DrizzleCategoryRuleRepository ═══════════════════════════════════ */

/**
 * libSQL implementation of {@link CategoryRuleRepository}.
 *
 * Ordering is deliberately *not* done here. The categoriser sorts what it is
 * given, because the tie-break rules are policy and a re-import must not depend
 * on the order a query happened to return.
 */
export class DrizzleCategoryRuleRepository implements CategoryRuleRepository {
  constructor(private readonly db: Database) {}

  async list(userId: UserId): Promise<readonly KeywordRule[]> {
    const rows = await this.db
      .select()
      .from(categoryRules)
      .where(and(eq(categoryRules.userId, userId.value), isNull(categoryRules.deletedAt)));
    return rows.map((row) => ({
      id: row.id,
      pattern: row.pattern,
      matchType: row.matchType,
      accountId: AccountId.from(row.accountId),
      appliesTo: row.appliesTo,
      priority: SortKey(row.priority),
      isEnabled: row.isEnabled,
    }));
  }

  /**
   * Inserts the rules it does not already have, and returns how many landed.
   *
   * The count is a before/after difference rather than the driver's
   * `rowsAffected`, which reports 0 for an `ON CONFLICT DO NOTHING` insert over
   * libSQL — so the seeder wrote 282 rules and reported "created 0". A count that
   * disagrees with what happened is worse than no count, because the screen
   * repeats it.
   */
  async saveMany(userId: UserId, rules: readonly Omit<KeywordRule, "id">[]): Promise<Count> {
    if (rules.length === 0) return Count(0);
    const before = await this.count(userId);
    for (let index = 0; index < rules.length; index += PARAM_CHUNK) {
      const chunk = rules.slice(index, index + PARAM_CHUNK);
      await this.db
        .insert(categoryRules)
        .values(
          chunk.map((rule) => ({
            id: newUuid(),
            userId: userId.value,
            pattern: rule.pattern,
            matchType: rule.matchType,
            accountId: rule.accountId.value,
            appliesTo: rule.appliesTo,
            priority: rule.priority,
            isEnabled: rule.isEnabled,
          })),
        )
        // Seeding is idempotent: the unique index on (user, pattern, appliesTo)
        // means re-running the seeder tops up rather than failing. It also
        // collapses a keyword that two built-in groups both claim.
        .onConflictDoNothing();
    }
    return Count((await this.count(userId)) - before);
  }

  private async count(userId: UserId): Promise<number> {
    const [row] = await this.db
      .select({ total: count() })
      .from(categoryRules)
      .where(and(eq(categoryRules.userId, userId.value), isNull(categoryRules.deletedAt)));
    return row?.total ?? 0;
  }

  async bumpMatchCounts(userId: UserId, ruleIds: readonly string[]): Promise<void> {
    if (ruleIds.length === 0) return;
    await this.db
      .update(categoryRules)
      .set({ matchCount: sql`${categoryRules.matchCount} + 1` })
      .where(and(eq(categoryRules.userId, userId.value), inArray(categoryRules.id, [...ruleIds])));
  }
}

/* ═══ DrizzleSelfPayeeQuery ═══════════════════════════════════════════ */

/** The user's own names and handles, from `counterparties.is_self`. */
export class DrizzleSelfPayeeQuery implements SelfPayeeQuery {
  constructor(private readonly db: Database) {}

  async list(userId: UserId): Promise<readonly string[]> {
    const rows = await this.db
      .select({ name: counterparties.name, normalised: counterparties.normalisedName })
      .from(counterparties)
      .where(
        and(
          eq(counterparties.userId, userId.value),
          isNull(counterparties.deletedAt),
          eq(counterparties.isSelf, true),
        ),
      );
    // Both spellings: the categoriser normalises again anyway, and the raw name
    // may contain an account number that normalising dropped.
    return rows.flatMap((row) => [row.name, row.normalised]);
  }
}

/* ═══ DrizzleBudgetRepository ═════════════════════════════════════════ */

export class DrizzleBudgetRepository implements BudgetRepository {
  constructor(private readonly db: Database) {}

  async listFor(userId: UserId, months: readonly string[]): Promise<readonly StoredBudget[]> {
    const rows = await this.db
      .select()
      .from(budgets)
      .where(
        and(
          eq(budgets.userId, userId.value),
          isNull(budgets.deletedAt),
          months.length > 0
            ? or(isNull(budgets.month), inArray(budgets.month, [...months]))
            : isNull(budgets.month),
        ),
      );
    return rows.map((row) => ({
      id: row.id,
      accountId: AccountId.from(row.accountId),
      month: row.month,
      limit: Money.fromMinor(row.limitMinor),
      warnAtPercent: Percentage.of(row.warnAtPercent.toString()),
      carryover: row.carryover,
    }));
  }

  async upsert(userId: UserId, budget: Omit<StoredBudget, "id">): Promise<string> {
    const row = {
      id: newUuid(),
      userId: userId.value,
      accountId: budget.accountId.value,
      month: budget.month,
      limitMinor: budget.limit.toMinorNumber(),
      warnAtPercent: budget.warnAtPercent.toApproximateNumber(),
      carryover: budget.carryover,
      updatedAt: new Date(),
    };
    const [written] = await this.db
      .insert(budgets)
      .values(row)
      .onConflictDoUpdate({
        target: [budgets.userId, budgets.accountId, budgets.month],
        set: {
          limitMinor: row.limitMinor,
          warnAtPercent: row.warnAtPercent,
          carryover: row.carryover,
          deletedAt: null,
          updatedAt: row.updatedAt,
        },
      })
      .returning({ id: budgets.id });
    return written?.id ?? row.id;
  }

  /** Soft delete — A03. A removed budget must not erase last month's report. */
  async remove(userId: UserId, budgetId: string, at: Date): Promise<void> {
    await this.db
      .update(budgets)
      .set({ deletedAt: at })
      .where(and(eq(budgets.userId, userId.value), eq(budgets.id, budgetId)));
  }
}

/* ═══ DrizzleCardTermsRepository ══════════════════════════════════════ */

/**
 * libSQL implementation of {@link CardTermsRepository}.
 *
 * Every scaled integer is rehydrated through the value object that owns its scale
 * — `Rate.fromScaled` would be wrong here because `Rate` has no such constructor
 * that keeps the day count, so the day count travels in its own column and the
 * two are recombined in one place rather than at every call site.
 */
export class DrizzleCardTermsRepository implements CardTermsRepository {
  constructor(private readonly db: Database) {}

  async findFor(userId: UserId, accountId: AccountId): Promise<CardTerms | null> {
    const [row] = await this.db
      .select()
      .from(creditCardTerms)
      .where(
        and(
          eq(creditCardTerms.userId, userId.value),
          isNull(creditCardTerms.deletedAt),
          eq(creditCardTerms.accountId, accountId.value),
        ),
      )
      .limit(1);
    return row ? CardTermsMapper.toDomain(row) : null;
  }

  async findManyFor(
    userId: UserId,
    accountIds: readonly AccountId[],
  ): Promise<ReadonlyMap<string, CardTerms>> {
    if (accountIds.length === 0) return new Map();
    const rows = await this.db
      .select()
      .from(creditCardTerms)
      .where(
        and(
          eq(creditCardTerms.userId, userId.value),
          isNull(creditCardTerms.deletedAt),
          inArray(
            creditCardTerms.accountId,
            accountIds.map((id) => id.value),
          ),
        ),
      );
    return new Map(rows.map((row) => [row.accountId, CardTermsMapper.toDomain(row)]));
  }

  async save(userId: UserId, accountId: AccountId, terms: CardTerms): Promise<void> {
    const row = {
      id: newUuid(),
      userId: userId.value,
      accountId: accountId.value,
      currency: terms.creditLimit.currency.code,
      creditLimitMinor: terms.creditLimit.toMinorNumber(),
      statementDay: terms.cycle.statementDay,
      graceDays: terms.cycle.graceDays,
      financeRateScaled: terms.financeRate.toScaledNumber(),
      financeConvention: terms.financeRate.dayCount,
      minimumDuePercentScaled: terms.minimumDuePercent.toScaledNumber(),
      minimumDueFloorMinor: terms.minimumDueFloor.toMinorNumber(),
      lateFeeMinor: terms.lateFee.toMinorNumber(),
      annualFeeMinor: terms.annualFee.toMinorNumber(),
      gstOnChargesPercentScaled: terms.gstOnCharges.toScaledNumber(),
      pointsPerHundredScaled: terms.pointsPerHundred.toScaledNumber(),
      updatedAt: new Date(),
    };
    await this.db
      .insert(creditCardTerms)
      .values(row)
      .onConflictDoUpdate({
        target: creditCardTerms.accountId,
        set: { ...row, id: undefined, deletedAt: null },
      });
  }
}

type CardTermsRow = typeof creditCardTerms.$inferSelect;

export const CardTermsMapper = {
  toDomain(row: CardTermsRow): CardTerms {
    const currency = Currency.of(row.currency);
    return {
      creditLimit: Money.fromMinor(row.creditLimitMinor, currency),
      cycle: new BillingCycleRule(Ordinal(row.statementDay), Days(row.graceDays)),
      financeRate: Rate.fromScaled(row.financeRateScaled, row.financeConvention),
      minimumDuePercent: Percentage.fromScaled(row.minimumDuePercentScaled),
      minimumDueFloor: Money.fromMinor(row.minimumDueFloorMinor, currency),
      lateFee: Money.fromMinor(row.lateFeeMinor, currency),
      annualFee: Money.fromMinor(row.annualFeeMinor, currency),
      gstOnCharges: Percentage.fromScaled(row.gstOnChargesPercentScaled),
      pointsPerHundred: Quantity.fromScaled(row.pointsPerHundredScaled),
    };
  },
};

/* ═══ DrizzleDepositRepository ════════════════════════════════════════ */

/**
 * Deposits, their contributions, their notified rates and their NPS units.
 *
 * One repository across four tables because they are one aggregate: a PPF account
 * without its yearly contributions and rates cannot compute anything, so loading
 * them separately would only create the opportunity to forget one. `load` returns
 * the constructed domain object, not rows — the mapping from five products to five
 * classes is knowledge this layer already needs, and duplicating it in every caller
 * is how two screens end up disagreeing about what an EPF balance is.
 */
export class DrizzleDepositRepository implements DepositStore, LoanStore, SchemeContributionStore, OfficialRateStore {
  constructor(private readonly db: Database) {}

  async saveTerms(userId: UserId, input: DepositTermsInput): Promise<void> {
    // sip_json / sip_day are left out so a re-save of terms keeps an existing SIP.
    const { sipJson: _sipJson, sipDay: _sipDay, ...row } = depositTermsRow(userId, input, null);
    void _sipJson;
    void _sipDay;
    await this.db
      .insert(depositTerms)
      .values(row)
      .onConflictDoUpdate({
        target: depositTerms.accountId,
        set: { ...row, id: undefined, deletedAt: null },
      });
  }

  async updateTerms(userId: UserId, accountId: AccountId, patch: DepositTermsPatch): Promise<void> {
    const set: Partial<typeof depositTerms.$inferInsert> = { updatedAt: new Date() };
    if (patch.rate) {
      set.interestRateScaled = patch.rate.toScaledNumber();
      set.dayCountConvention = patch.rate.dayCount;
    }
    if (patch.maturesOn) set.maturesOn = patch.maturesOn.toISO();
    if (patch.openedOn) set.openedOn = patch.openedOn.toISO();
    if (patch.months !== undefined) set.months = patch.months;
    if (patch.autoDebit !== undefined) set.autoDebit = patch.autoDebit;
    await this.db
      .update(depositTerms)
      .set(set)
      .where(and(eq(depositTerms.userId, userId.value), eq(depositTerms.accountId, accountId.value), isNull(depositTerms.deletedAt)));
  }

  async saveContribution(userId: UserId, input: DepositContributionInput): Promise<void> {
    const row = {
      id: newUuid(),
      userId: userId.value,
      accountId: input.accountId.value,
      financialYear: input.financialYear,
      amountMinor: input.amount?.toMinorNumber() ?? 0,
      employeeMinor: input.employee?.toMinorNumber() ?? 0,
      employerMinor: input.employer?.toMinorNumber() ?? 0,
      voluntaryMinor: input.voluntary?.toMinorNumber() ?? 0,
      currency: (input.amount ?? input.employee ?? Money.zero()).currency.code,
      updatedAt: new Date(),
    };
    await this.db
      .insert(depositContributions)
      .values(row)
      .onConflictDoUpdate({
        target: [depositContributions.accountId, depositContributions.financialYear],
        // Slice 3 fix: a second contribution in the same FY adds to the first. A
        // tombstoned row restarts from this contribution alone.
        set: {
          amountMinor: sql`CASE WHEN ${depositContributions.deletedAt} IS NULL THEN ${depositContributions.amountMinor} ELSE 0 END + ${row.amountMinor}`,
          employeeMinor: sql`CASE WHEN ${depositContributions.deletedAt} IS NULL THEN ${depositContributions.employeeMinor} ELSE 0 END + ${row.employeeMinor}`,
          employerMinor: sql`CASE WHEN ${depositContributions.deletedAt} IS NULL THEN ${depositContributions.employerMinor} ELSE 0 END + ${row.employerMinor}`,
          voluntaryMinor: sql`CASE WHEN ${depositContributions.deletedAt} IS NULL THEN ${depositContributions.voluntaryMinor} ELSE 0 END + ${row.voluntaryMinor}`,
          deletedAt: null,
          updatedAt: row.updatedAt,
        },
      });
  }

  async schemeRateRows(userId: UserId): Promise<readonly { schemeKey: string; financialYear: string; rate: Rate }[]> {
    const rows = await this.db
      .select()
      .from(schemeRates)
      .where(and(eq(schemeRates.userId, userId.value), isNull(schemeRates.deletedAt)));
    return rows.map((row) => ({ schemeKey: row.schemeKey, financialYear: row.financialYear, rate: Rate.fromScaled(row.rateScaled, "ACT_365F") }));
  }

  /* ── Phase 2 step 2: official dated rates (global reference data, 0042) ── */

  async officialRates(): Promise<readonly OfficialRateRow[]> {
    let rows: (typeof officialSchemeRates.$inferSelect)[];
    try {
      rows = await this.db
        .select()
        .from(officialSchemeRates)
        .where(isNull(officialSchemeRates.deletedAt))
        .orderBy(asc(officialSchemeRates.schemeKey), asc(officialSchemeRates.effectiveFrom));
    } catch (error) {
      // A database not yet migrated to 0042 has no table: fall back to the code
      // table (an empty list does that) instead of failing every deposit read.
      const text = `${String(error)} ${String((error as { cause?: unknown })?.cause ?? "")}`;
      if (/no such table: official_scheme_rates/.test(text)) return [];
      throw error;
    }
    return rows.map((row) => ({
      id: row.id,
      scheme: row.schemeKey,
      effectiveFrom: CalendarDate.parse(row.effectiveFrom),
      rate: Rate.fromScaled(row.rateScaled, "ACT_365F"),
      declaredOn: row.declaredOn === null ? null : CalendarDate.parse(row.declaredOn),
      sourceNote: row.sourceNote,
    }));
  }

  async addOfficialRate(row: Omit<OfficialRateRow, "id">): Promise<{ id: string }> {
    const id = newUuid();
    await this.db.insert(officialSchemeRates).values({
      id,
      schemeKey: row.scheme,
      effectiveFrom: row.effectiveFrom.toISO(),
      rateScaled: row.rate.toScaledNumber(),
      declaredOn: row.declaredOn?.toISO() ?? null,
      sourceNote: row.sourceNote,
    });
    return { id };
  }

  async removeOfficialRate(id: string): Promise<boolean> {
    const done = await this.db
      .update(officialSchemeRates)
      .set({ deletedAt: new Date() })
      .where(and(eq(officialSchemeRates.id, id), isNull(officialSchemeRates.deletedAt)))
      .returning({ id: officialSchemeRates.id });
    return done.length > 0;
  }

  async removeSchemeRate(userId: UserId, schemeKey: string, financialYear: string): Promise<void> {
    await this.db
      .update(schemeRates)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(schemeRates.userId, userId.value), eq(schemeRates.schemeKey, schemeKey), eq(schemeRates.financialYear, financialYear), isNull(schemeRates.deletedAt)));
  }

  async saveSchemeRate(
    userId: UserId,
    schemeKey: string,
    financialYear: string,
    rate: Rate,
  ): Promise<void> {
    const row = {
      id: newUuid(),
      userId: userId.value,
      schemeKey,
      financialYear,
      rateScaled: rate.toScaledNumber(),
      updatedAt: new Date(),
    };
    await this.db
      .insert(schemeRates)
      .values(row)
      .onConflictDoUpdate({
        target: [schemeRates.userId, schemeRates.schemeKey, schemeRates.financialYear],
        set: { ...row, id: undefined, deletedAt: null },
      });
  }

  async saveNpsHolding(
    userId: UserId,
    accountId: AccountId,
    scheme: "E" | "C" | "G" | "A",
    units: Quantity,
    schemeCode: string | null = null,
  ): Promise<void> {
    const row = {
      id: newUuid(),
      userId: userId.value,
      accountId: accountId.value,
      scheme,
      unitsScaled: units.toScaledNumber(),
      schemeCode,
      updatedAt: new Date(),
    };
    await this.db
      .insert(npsHoldings)
      .values(row)
      .onConflictDoUpdate({
        target: [npsHoldings.accountId, npsHoldings.scheme],
        set: { ...row, id: undefined, deletedAt: null },
      });
  }

  /**
   * Records which NAV code prices each NPS asset class, leaving units alone. A
   * class missing from `codes` is cleared; a new row starts at zero units, and a
   * soft-deleted row is revived at zero units, never with its old figure.
   */
  async setNpsSchemeCodes(userId: UserId, accountId: AccountId, codes: ReadonlyMap<"E" | "C" | "G" | "A", string>): Promise<void> {
    const now = new Date();
    for (const scheme of ["E", "C", "G", "A"] as const) {
      const schemeCode = codes.get(scheme) ?? null;
      await this.db
        .insert(npsHoldings)
        .values({ id: newUuid(), userId: userId.value, accountId: accountId.value, scheme, unitsScaled: 0, schemeCode, updatedAt: now })
        .onConflictDoUpdate({
          target: [npsHoldings.accountId, npsHoldings.scheme],
          set: {
            schemeCode,
            updatedAt: now,
            unitsScaled: sql`CASE WHEN ${npsHoldings.deletedAt} IS NULL THEN ${npsHoldings.unitsScaled} ELSE 0 END`,
            deletedAt: null,
          },
          // Only the owner's own row: the unique key is per account, and the account
          // was already checked to be theirs by the use case.
          setWhere: eq(npsHoldings.userId, userId.value),
        });
    }
  }

  async savePrepayment(
    userId: UserId,
    accountId: AccountId,
    prepayment: { paidOn: CalendarDate; amount: Money; reduces: "TERM" | "INSTALMENT" },
  ): Promise<void> {
    await this.db.insert(loanPrepayments).values({
      id: newUuid(),
      userId: userId.value,
      accountId: accountId.value,
      paidOn: prepayment.paidOn.toISO(),
      amountMinor: prepayment.amount.toMinorNumber(),
      currency: prepayment.amount.currency.code,
      reduces: prepayment.reduces,
    });
  }

  async saveLoanTerms(userId: UserId, input: LoanTermsInput): Promise<void> {
    const row = {
      id: newUuid(),
      userId: userId.value,
      accountId: input.accountId.value,
      kind: input.kind,
      currency: input.principal.currency.code,
      principalMinor: input.principal.toMinorNumber(),
      interestRateScaled: input.annualRate.toScaledNumber(),
      dayCountConvention: input.annualRate.dayCount,
      accrualBasis: input.accrualBasis,
      periods: input.periods,
      paymentFrequency: input.frequency,
      disbursedOn: input.disbursedOn.toISO(),
      firstPaymentOn: input.firstPaymentOn?.toISO() ?? null,
      prepaymentPenaltyPercentScaled: input.prepaymentPenalty?.toScaledNumber() ?? null,
      updatedAt: new Date(),
    };
    await this.db
      .insert(loanTerms)
      .values(row)
      .onConflictDoUpdate({
        target: loanTerms.accountId,
        set: { ...row, id: undefined, deletedAt: null },
      });
  }

  /** Every deposit the user holds, constructed. */
  async loadDeposits(userId: UserId, accounts: readonly Account[], asOf?: CalendarDate): Promise<readonly DepositProduct[]> {
    const byId = new Map(accounts.map((account) => [account.id.value, account]));
    const today = asOf ?? CalendarDate.fromUtcInstant(new Date());
    const [terms, contributions, rates, holdings, missedEvents, dated, official] = await Promise.all([
      this.db
        .select()
        .from(depositTerms)
        .where(and(eq(depositTerms.userId, userId.value), isNull(depositTerms.deletedAt))),
      this.db
        .select()
        .from(depositContributions)
        .where(and(eq(depositContributions.userId, userId.value), isNull(depositContributions.deletedAt))),
      this.db
        .select()
        .from(schemeRates)
        .where(and(eq(schemeRates.userId, userId.value), isNull(schemeRates.deletedAt))),
      this.db
        .select()
        .from(npsHoldings)
        .where(and(eq(npsHoldings.userId, userId.value), isNull(npsHoldings.deletedAt))),
      // Slice 2: RD instalment facts live in deposit_events; the RD is built with them.
      // Slice 2b: PAID rows count only while their transfer is live (undo removes them).
      this.db
        .select({ accountId: depositEvents.accountId, instalmentNo: depositEvents.instalmentNo, kind: depositEvents.kind, effectiveOn: depositEvents.effectiveOn })
        .from(depositEvents)
        .where(
          and(
            eq(depositEvents.userId, userId.value),
            inArray(depositEvents.kind, ["INSTALMENT_MISSED", "INSTALMENT_PAID"]),
            isNull(depositEvents.deletedAt),
            depositEventLinksLive,
          ),
        ),
      // Slice 3: dated scheme rows whose money is still live.
      this.db
        .select()
        .from(schemeContributions)
        .where(and(eq(schemeContributions.userId, userId.value), isNull(schemeContributions.deletedAt), schemeRowLinksLive)),
      this.officialRates(),
    ]);
    // Phase 2 step 2: an empty table (no 0042) falls back to the yearly code table.
    const timelines = officialTimelines(official);

    return terms.flatMap((row) => {
      const account = byId.get(row.accountId);
      if (!account) return [];
      const numbers = (kind: "INSTALMENT_MISSED" | "INSTALMENT_PAID") =>
        missedEvents
          .filter((event) => event.kind === kind && event.accountId === row.accountId && event.instalmentNo !== null)
          .map((event) => event.instalmentNo as number);
      const built = DepositMapper.toDomain(account, row, contributions, rates, holdings, numbers("INSTALMENT_MISSED"), numbers("INSTALMENT_PAID"), { rows: dated, asOf: today }, missedEvents.filter((event) => event.kind === "INSTALMENT_PAID" && event.accountId === row.accountId && event.instalmentNo !== null).map((event) => ({ instalmentNo: Ordinal(event.instalmentNo!), paidOn: CalendarDate.parse(event.effectiveOn) })), timelines);
      return built ? [built] : [];
    });
  }

  async loadDeposit(
    userId: UserId,
    account: Account,
  ): Promise<DepositProduct | null> {
    const all = await this.loadDeposits(userId, [account]);
    return all[0] ?? null;
  }

  /* ── Slice 3: dated scheme contributions ── */

  async schemeRows(userId: UserId, accountId: string, kind: SchemeKind, asOf: CalendarDate): Promise<SchemeAccountRows> {
    const [[terms], legacy, stored] = await Promise.all([
      this.db
        .select({ sipJson: depositTerms.sipJson })
        .from(depositTerms)
        .where(and(eq(depositTerms.userId, userId.value), eq(depositTerms.accountId, accountId), isNull(depositTerms.deletedAt)))
        .limit(1),
      this.db
        .select()
        .from(depositContributions)
        .where(and(eq(depositContributions.userId, userId.value), eq(depositContributions.accountId, accountId), isNull(depositContributions.deletedAt))),
      this.db
        .select()
        .from(schemeContributions)
        .where(and(eq(schemeContributions.userId, userId.value), eq(schemeContributions.accountId, accountId), isNull(schemeContributions.deletedAt), schemeRowLinksLive)),
    ]);
    return schemeAccountRows(kind, legacy, stored, terms?.sipJson ?? null, asOf);
  }

  async findSchemeRow(userId: UserId, id: string): Promise<(SchemeRow & { accountId: string }) | null> {
    if (id.startsWith(LEGACY_ROW_PREFIX)) {
      const [row] = await this.db
        .select()
        .from(depositContributions)
        .where(and(eq(depositContributions.userId, userId.value), eq(depositContributions.id, id.slice(LEGACY_ROW_PREFIX.length)), isNull(depositContributions.deletedAt)))
        .limit(1);
      if (!row) return null;
      const [terms] = await this.db.select({ kind: depositTerms.kind }).from(depositTerms).where(and(eq(depositTerms.userId, userId.value), eq(depositTerms.accountId, row.accountId))).limit(1);
      return { ...legacyToSchemeRow(terms?.kind === "EPF" ? "EPF" : "PPF", row), accountId: row.accountId };
    }
    const [row] = await this.db
      .select()
      .from(schemeContributions)
      .where(and(eq(schemeContributions.userId, userId.value), eq(schemeContributions.id, id), isNull(schemeContributions.deletedAt)))
      .limit(1);
    return row ? { ...schemeRowToDomain(row), accountId: row.accountId } : null;
  }

  async appendSchemeRow(userId: UserId, row: NewSchemeRow): Promise<void> {
    await insertSchemeRow(this.db, userId, row);
  }

  async tombstoneSchemeRow(userId: UserId, id: string): Promise<void> {
    const at = new Date();
    if (id.startsWith(LEGACY_ROW_PREFIX)) {
      const done = await this.db
        .update(depositContributions)
        .set({ deletedAt: at, updatedAt: at })
        .where(and(eq(depositContributions.userId, userId.value), eq(depositContributions.id, id.slice(LEGACY_ROW_PREFIX.length)), isNull(depositContributions.deletedAt)))
        .returning({ id: depositContributions.id });
      if (done.length !== 1) throw new ValidationError("That contribution was already removed.");
      return;
    }
    const done = await this.db
      .update(schemeContributions)
      .set({ deletedAt: at })
      .where(and(eq(schemeContributions.userId, userId.value), eq(schemeContributions.id, id), isNull(schemeContributions.deletedAt)))
      .returning({ id: schemeContributions.id });
    if (done.length !== 1) throw new ValidationError("That contribution was already removed.");
  }

  async saveSip(userId: UserId, accountId: string, sip: SipConfig | null): Promise<void> {
    const open = sip ? [...sip.segments].reverse().find((plan) => plan.endOn === null) : undefined;
    await this.db
      .update(depositTerms)
      .set({ sipJson: sip ? sipToJson(sip) : null, sipDay: open?.day ?? null, updatedAt: new Date() })
      .where(and(eq(depositTerms.userId, userId.value), eq(depositTerms.accountId, accountId), isNull(depositTerms.deletedAt)));
  }

  /** Every loan the user holds, constructed with its prepayments. */
  async loadLoans(userId: UserId, accounts: readonly Account[]): Promise<readonly Loan[]> {
    const byId = new Map(accounts.map((account) => [account.id.value, account]));
    const [terms, prepayments] = await Promise.all([
      this.db.select().from(loanTerms).where(and(eq(loanTerms.userId, userId.value), isNull(loanTerms.deletedAt))),
      this.db
        .select()
        .from(loanPrepayments)
        .where(and(eq(loanPrepayments.userId, userId.value), isNull(loanPrepayments.deletedAt))),
    ]);

    return terms.flatMap((row) => {
      const account = byId.get(row.accountId);
      if (!account) return [];
      return [LoanMapper.toDomain(account, row, prepayments)];
    });
  }
}

/**
 * Deposit lifecycle events (slice 2). Append-only: there is no update method,
 * and a correction is a tombstone plus a reversal of the linked transactions.
 */
export class DrizzleDepositEventRepository implements DepositEventStore {
  constructor(private readonly db: Database) {}

  async listEvents(userId: UserId, accountId?: AccountId): Promise<readonly DepositEvent[]> {
    const rows = await this.db
      .select()
      .from(depositEvents)
      .where(
        and(
          eq(depositEvents.userId, userId.value),
          isNull(depositEvents.deletedAt),
          depositEventLinksLive,
          accountId ? eq(depositEvents.accountId, accountId.value) : undefined,
        ),
      );
    return rows.map(depositEventToDomain);
  }

  async findByIdempotencyKey(userId: UserId, key: string): Promise<DepositEvent | null> {
    const rows = await this.db
      .select()
      .from(depositEvents)
      .where(
        and(
          eq(depositEvents.userId, userId.value),
          eq(depositEvents.idempotencyKey, key),
          isNull(depositEvents.deletedAt),
          depositEventLinksLive,
        ),
      )
      .limit(1);
    return rows[0] ? depositEventToDomain(rows[0]) : null;
  }

  async tombstone(userId: UserId, eventId: string): Promise<void> {
    await this.db
      .update(depositEvents)
      .set({ deletedAt: new Date() })
      .where(and(eq(depositEvents.userId, userId.value), eq(depositEvents.id, eventId), isNull(depositEvents.deletedAt)));
  }

  async tombstonedCount(userId: UserId, key: string): Promise<number> {
    const [row] = await this.db
      .select({ n: count() })
      .from(depositEvents)
      .where(and(eq(depositEvents.userId, userId.value), eq(depositEvents.idempotencyKey, key), isNotNull(depositEvents.deletedAt)));
    return Number(row?.n ?? 0);
  }

  /** Standalone write, for events that move no money (INSTALMENT_MISSED). */
  async append(userId: UserId, event: NewDepositEvent): Promise<DepositEvent> {
    return this.db.transaction(async (tx) => insertDepositEvent(tx as unknown as Database, userId, event, new Date()));
  }
}

/**
 * D1: an event is live only while the transactions it links are live. Undoing the
 * batch that wrote it (tombstoning its legs) therefore removes it from status
 * derivation and idempotency lookups, and a redo (restoring the legs) brings it back.
 */
const depositEventLinksLive = sql`(${depositEvents.transactionId} IS NULL OR EXISTS (SELECT 1 FROM transactions lt WHERE lt.id = ${depositEvents.transactionId} AND lt.deleted_at IS NULL)) AND (${depositEvents.earningsTransactionId} IS NULL OR EXISTS (SELECT 1 FROM transactions le WHERE le.id = ${depositEvents.earningsTransactionId} AND le.deleted_at IS NULL))`;

/**
 * Writes one deposit event inside the caller's SQL transaction. A row holding the
 * same key whose legs were undone is tombstoned first, so a retry after an undo is
 * not blocked by the live-key unique index; a genuinely live duplicate still is.
 */
export async function insertDepositEvent(q: Database, userId: UserId, event: NewDepositEvent, at: Date): Promise<DepositEvent> {
  await q
    .update(depositEvents)
    .set({ deletedAt: at })
    .where(
      and(
        eq(depositEvents.userId, userId.value),
        eq(depositEvents.idempotencyKey, event.idempotencyKey),
        isNull(depositEvents.deletedAt),
        sql`NOT (${depositEventLinksLive})`,
      ),
    );
  const id = newUuid();
  await q.insert(depositEvents).values({
    id,
    userId: userId.value,
    accountId: event.accountId.value,
    kind: event.kind,
    effectiveOn: event.effectiveOn.toISO(),
    instalmentNo: event.instalmentNo,
    amountMinor: event.amount?.toMinorNumber() ?? null,
    currency: event.amount?.currency.code ?? Currency.reporting.code,
    transactionId: event.transactionId,
    earningsTransactionId: event.interestTransactionId,
    renewedToAccountId: event.renewedToAccountId?.value ?? null,
    detailsJson: JSON.stringify(event.details),
    idempotencyKey: event.idempotencyKey,
  });
  return { ...event, id };
}

/* ── Slice 3: scheme contribution rows ── */

/** A scheme row counts only while every transaction it links is live (an undo drops it). */
const schemeRowLinksLive = sql`(${schemeContributions.transactionId} IS NULL OR EXISTS (SELECT 1 FROM transactions st WHERE st.id = ${schemeContributions.transactionId} AND st.deleted_at IS NULL)) AND (${schemeContributions.equityTransactionId} IS NULL OR EXISTS (SELECT 1 FROM transactions se WHERE se.id = ${schemeContributions.equityTransactionId} AND se.deleted_at IS NULL))`;

type SchemeContributionRow = typeof schemeContributions.$inferSelect;

/** Inserts one scheme row; a dead row under the same key (its legs undone) is tombstoned first. */
/** One deposit_terms row (slice 3b: with the SIP config when a deposit is opened with one). */
function depositTermsRow(userId: UserId, input: DepositTermsInput, sip: SipConfig | null) {
  const open = sip ? [...sip.segments].reverse().find((plan) => plan.endOn === null) : undefined;
  return {
    id: newUuid(),
    userId: userId.value,
    accountId: input.accountId.value,
    kind: input.kind,
    currency: input.currency.code,
    principalMinor: input.principal?.toMinorNumber() ?? null,
    instalmentMinor: input.instalment?.toMinorNumber() ?? null,
    months: input.months ?? null,
    interestRateScaled: input.rate?.toScaledNumber() ?? null,
    dayCountConvention: input.rate?.dayCount ?? ("ACT_365F" as const),
    accrualBasis: input.accrualBasis,
    compounding: input.compounding,
    payout: input.payout,
    openedOn: input.openedOn.toISO(),
    maturesOn: input.maturesOn?.toISO() ?? null,
    prematurePenaltyPercentScaled: input.prematurePenalty?.toScaledNumber() ?? null,
    npsTier: input.npsTier ?? null,
    extensionBlocks: input.extensionBlocks ?? null,
    autoDebit: input.autoDebit ?? true,
    updatedAt: new Date(),
    sipJson: sip ? sipToJson(sip) : null,
    sipDay: open?.day ?? null,
  };
}

export async function insertSchemeRow(q: Database, userId: UserId, row: NewSchemeRow): Promise<void> {
  await q
    .update(schemeContributions)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(schemeContributions.userId, userId.value),
        eq(schemeContributions.idempotencyKey, row.idempotencyKey),
        isNull(schemeContributions.deletedAt),
        sql`NOT (${schemeRowLinksLive})`,
      ),
    );
  await q.insert(schemeContributions).values({
    id: newUuid(),
    userId: userId.value,
    accountId: row.accountId,
    kind: row.kind,
    contributedOn: row.on.toISO(),
    financialYear: row.financialYear,
    amountMinor: row.amount.toMinorNumber(),
    employeeMinor: row.employee.toMinorNumber(),
    employerMinor: row.employer.toMinorNumber(),
    voluntaryMinor: row.voluntary.toMinorNumber(),
    currency: row.amount.currency.code,
    npsScheme: row.npsScheme,
    unitsScaled: row.units?.toScaledNumber() ?? null,
    navScaled: row.nav?.toScaledNumber() ?? null,
    source: row.source,
    sipDueOn: row.sipDueOn?.toISO() ?? null,
    transactionId: row.transactionId,
    equityTransactionId: row.equityTransactionId,
    fromAccountId: row.fromAccountId,
    idempotencyKey: row.idempotencyKey,
  });
}

export function schemeRowToDomain(row: SchemeContributionRow): SchemeRow {
  const currency = Currency.of(row.currency);
  const money = (minor: number) => Money.fromMinor(minor, currency);
  return {
    id: row.id,
    kind: row.kind,
    on: CalendarDate.parse(row.contributedOn),
    financialYear: row.financialYear,
    amount: money(row.amountMinor),
    employee: money(row.employeeMinor),
    employer: money(row.employerMinor),
    voluntary: money(row.voluntaryMinor),
    npsScheme: row.npsScheme,
    units: row.unitsScaled === null ? null : Quantity.fromScaled(row.unitsScaled),
    nav: row.navScaled === null ? null : UnitPrice.fromScaled(row.navScaled, currency),
    source: row.source,
    sipDueOn: row.sipDueOn ? CalendarDate.parse(row.sipDueOn) : null,
    transactionId: row.transactionId,
    equityTransactionId: row.equityTransactionId,
    fromAccountId: row.fromAccountId,
    derived: false,
  };
}

/** A legacy deposit_contributions FY row, read as a passbook year total. */
export function legacyToSchemeRow(kind: SchemeKind, row: typeof depositContributions.$inferSelect): SchemeRow {
  const currency = Currency.of(row.currency);
  const money = (minor: number) => Money.fromMinor(minor, currency);
  const epf = kind === "EPF";
  return {
    id: LEGACY_ROW_PREFIX + row.id,
    kind: "PASSBOOK_YEAR",
    on: FinancialYear.parse(row.financialYear).start,
    financialYear: row.financialYear,
    amount: epf ? money(row.employeeMinor + row.employerMinor + row.voluntaryMinor) : money(row.amountMinor),
    employee: money(row.employeeMinor),
    employer: money(row.employerMinor),
    voluntary: money(row.voluntaryMinor),
    npsScheme: null,
    units: null,
    nav: null,
    source: "IMPORT",
    sipDueOn: null,
    transactionId: null,
    equityTransactionId: null,
    fromAccountId: null,
    derived: false,
  };
}

/** Legacy + stored + derived SIP rows for one account, oldest first. */
export function schemeAccountRows(
  kind: SchemeKind,
  legacy: readonly (typeof depositContributions.$inferSelect)[],
  stored: readonly SchemeContributionRow[],
  sipJson: string | null,
  asOf: CalendarDate,
): SchemeAccountRows {
  const all = [...legacy.map((row) => legacyToSchemeRow(kind, row)), ...stored.map(schemeRowToDomain)];
  const sip = sipFromJson(sipJson, Currency.of);
  // AUTO segments assume due dates paid (derived rows, flagged `derived`); MANUAL segments add nothing.
  const derived = deriveSipConfigRows(kind, sip, all, asOf);
  return { rows: [...all, ...derived].sort((a, b) => a.on.compareTo(b.on)), sip };
}

function depositEventToDomain(row: typeof depositEvents.$inferSelect): DepositEvent {
  const currency = Currency.of(row.currency);
  return {
    id: row.id,
    accountId: AccountId.from(row.accountId),
    kind: row.kind,
    effectiveOn: CalendarDate.parse(row.effectiveOn),
    instalmentNo: row.instalmentNo,
    amount: row.amountMinor === null ? null : Money.fromMinor(row.amountMinor, currency),
    transactionId: row.transactionId,
    interestTransactionId: row.earningsTransactionId,
    renewedToAccountId: row.renewedToAccountId ? AccountId.from(row.renewedToAccountId) : null,
    details: JSON.parse(row.detailsJson) as Record<string, string>,
    idempotencyKey: row.idempotencyKey,
  };
}

type DepositTermsRow = typeof depositTerms.$inferSelect;
type DepositContributionRow = typeof depositContributions.$inferSelect;
type SchemeRateRow = typeof schemeRates.$inferSelect;
type NpsHoldingRow = typeof npsHoldings.$inferSelect;
type LoanTermsRow = typeof loanTerms.$inferSelect;
type LoanPrepaymentRow = typeof loanPrepayments.$inferSelect;

export const DepositMapper = {
  /**
   * Builds the right subclass, or `null` when the row cannot support one.
   *
   * `null` rather than a throw or a default: a half-entered FD with no maturity
   * date should be skipped by the list screen and fixed by its owner, not crash
   * every other deposit's valuation with it.
   */
  toDomain(
    account: Account,
    row: DepositTermsRow,
    contributions: readonly DepositContributionRow[],
    rates: readonly SchemeRateRow[],
    holdings: readonly NpsHoldingRow[],
    missedInstalments: readonly number[] = [],
    /** Slice 2b: recorded paid RD instalments. Always a list for a stored RD. */
    paidInstalments: readonly number[] = [],
    /** Slice 3: every live dated scheme row of the user, and the date SIPs derive to. */
    scheme: { rows: readonly SchemeContributionRow[]; asOf: CalendarDate } = { rows: [], asOf: CalendarDate.fromUtcInstant(new Date()) },
    paidInstalmentDates: readonly { readonly instalmentNo: Ordinal; readonly paidOn: CalendarDate }[] = [],
    /** Phase 2 step 2: official dated rates; defaults to the yearly code table. */
    official: Readonly<Record<OfficialRateScheme, RateTimeline>> = { PPF: RateTimeline.fromYearly("PPF"), EPF: RateTimeline.fromYearly("EPF") },
  ): DepositProduct | null {
    const currency = Currency.of(row.currency);
    const rate = (): Rate =>
      Rate.fromScaled(row.interestRateScaled ?? 0, row.dayCountConvention);
    const mine = contributions.filter((entry) => entry.accountId === row.accountId);
    // FY overrides (deposit-wallet-sync.md): the owner's shared FY rates, overlaid by
    // this account's own FY rates — built in that order so precedence never depends on
    // row order. Phase 2 step 2: official rates are a dated timeline (`officialRates`),
    // consulted per month only where no FY override exists.
    const rateMap = (schemeKey: OfficialRateScheme) => {
      const map = new Map<string, Rate>();
      for (const entry of rates) if (entry.schemeKey === schemeKey) map.set(entry.financialYear, Rate.fromScaled(entry.rateScaled, "ACT_365F"));
      for (const entry of rates) if (entry.schemeKey === row.accountId) map.set(entry.financialYear, Rate.fromScaled(entry.rateScaled, "ACT_365F"));
      return map;
    };

    const schemeKind: SchemeKind | null = row.kind === "PPF" || row.kind === "EPF" || row.kind === "NPS" ? row.kind : null;
    const accountRows = schemeKind
      ? schemeAccountRows(schemeKind, mine, scheme.rows.filter((entry) => entry.accountId === row.accountId), row.sipJson, scheme.asOf).rows
      : [];
    const effective = effectiveRows(accountRows);
    // Phase 2: recorded actual interest per FY (INTEREST_CREDIT rows; never contributions).
    const actualInterest = actualInterestByFinancialYear(accountRows);
    const openings = effective.filter((entry) => entry.kind === "OPENING_BALANCE").map((entry) => ({ on: entry.on, amount: entry.amount }));

    switch (row.kind) {
      case "FIXED_DEPOSIT": {
        if (row.principalMinor === null || row.maturesOn === null) return null;
        return new FixedDeposit(account, {
          principal: Money.fromMinor(row.principalMinor, currency),
          rate: rate(),
          openedOn: CalendarDate.parse(row.openedOn),
          maturesOn: CalendarDate.parse(row.maturesOn),
          interestType: row.accrualBasis === "SIMPLE" ? "SIMPLE" : "COMPOUND",
          compounding: row.compounding,
          payout: row.payout,
          prematureWithdrawalPenalty:
            row.prematurePenaltyPercentScaled === null
              ? undefined
              : Percentage.fromScaled(row.prematurePenaltyPercentScaled),
        });
      }
      case "RECURRING_DEPOSIT": {
        if (row.instalmentMinor === null || row.months === null) return null;
        return new RecurringDeposit(account, {
          instalment: Money.fromMinor(row.instalmentMinor, currency),
          rate: rate(),
          openedOn: CalendarDate.parse(row.openedOn),
          months: Months(row.months),
          compounding: row.compounding,
          missedInstalments: missedInstalments.length > 0 ? missedInstalments.map((n) => Ordinal(n)) : undefined,
          // Auto-debit: every due instalment is paid unless marked missed.
          paidInstalments: row.autoDebit ? undefined : paidInstalments.map((n) => Ordinal(n)),
          // Recorded payments carry their actual dates, also on auto-debit RDs.
          paidInstalmentDates,
          autoDebit: row.autoDebit,
          prematureWithdrawalPenalty:
            row.prematurePenaltyPercentScaled === null
              ? undefined
              : Percentage.fromScaled(row.prematurePenaltyPercentScaled),
        });
      }
      case "PPF":
        return new PublicProvidentFund(account, {
          openedOn: CalendarDate.parse(row.openedOn),
          // Passbook years (legacy FY rows included) are FY lumps; dated rows keep their dates.
          contributions: effective
            .filter((entry) => entry.kind === "PASSBOOK_YEAR")
            .map((entry) => ({ financialYear: entry.financialYear, amount: entry.amount })),
          dated: effective.filter((entry) => entry.kind === "CONTRIBUTION").map((entry) => ({ on: entry.on, amount: entry.amount })),
          openingBalances: openings,
          // Every year uses its own rate (official, yours, or this account's); the
          // account's single rate covers only years with none — e.g. not yet notified.
          ratesByFinancialYear: rateMap("PPF"),
          officialRates: official.PPF,
          rate: row.interestRateScaled === null ? undefined : Rate.fromScaled(row.interestRateScaled, "ACT_365F"),
          extensionBlocks: row.extensionBlocks === null ? undefined : Count(row.extensionBlocks),
          actualInterestByFinancialYear: actualInterest.size > 0 ? actualInterest : undefined,
        });
      case "EPF":
        return new EmployeeProvidentFund(account, {
          openedOn: CalendarDate.parse(row.openedOn),
          // Monthly rows fold into FY totals; a passbook year replaces its months (no double count).
          // Only rows dated up to asOf (2026-12-22, QA R1): value counts the running FY's
          // contributions, so a pre-entered future row must not count before Invested does.
          contributions: [...yearTotals(effective.filter((entry) => !entry.on.isAfter(scheme.asOf)), currency).values()].map((total) => ({
            financialYear: total.financialYear,
            employee: total.employee,
            employer: total.employer,
            voluntary: total.voluntary,
          })),
          openingBalances: openings,
          ratesByFinancialYear: rateMap("EPF"),
          officialRates: official.EPF,
          // ₹2.5 lakh from FY2021-22; stored per user would be better once a
          // second threshold exists, and hard-coding it here would hide it.
          taxableContributionThreshold: Money.fromRupees("250000", currency),
          actualInterestByFinancialYear: actualInterest.size > 0 ? actualInterest : undefined,
        });
      case "NPS": {
        // A statement figure in nps_holdings is the total for its scheme and
        // overrides units summed from contribution rows for that scheme.
        const statement = holdings
          .filter((entry) => entry.accountId === row.accountId)
          .map((entry) => ({ scheme: entry.scheme, units: Quantity.fromScaled(entry.unitsScaled) }));
        const fromRows = npsUnitsFromRows(effective);
        const covered = new Set(statement.filter((entry) => !entry.units.isZero).map((entry) => entry.scheme));
        const derivedHoldings = [...fromRows.units.entries()]
          .filter(([scheme]) => !covered.has(scheme))
          .map(([scheme, units]) => ({ scheme, units }));
        return new NationalPensionSystem(account, {
          tier: row.npsTier ?? "TIER_I",
          openedOn: CalendarDate.parse(row.openedOn),
          holdings: [...statement, ...derivedHoldings],
          cost: fromRows.cost,
          unitsPending: fromRows.pending && covered.size === 0,
          schemeCodes: new Map(holdings
            .filter((entry) => entry.accountId === row.accountId && entry.schemeCode)
            .map((entry) => [entry.scheme, entry.schemeCode!] as const)),
          pfmId: holdings.find((entry) => entry.accountId === row.accountId && entry.schemeCode)?.schemeCode?.slice(0, 5) ?? null,
        });
      }
    }
  },
};

export const LoanMapper = {
  toDomain(
    account: Account,
    row: LoanTermsRow,
    prepayments: readonly LoanPrepaymentRow[],
  ): Loan {
    const currency = Currency.of(row.currency);
    const mine = prepayments
      .filter((entry) => entry.accountId === row.accountId)
      .map((entry) => ({
        on: CalendarDate.parse(entry.paidOn),
        amount: Money.fromMinor(entry.amountMinor, Currency.of(entry.currency)),
        reduces: entry.reduces,
      }));

    const stored: StoredLoanTerms = {
      accountId: AccountId.from(row.accountId),
      kind: row.kind,
      principal: Money.fromMinor(row.principalMinor, currency),
      annualRate: Rate.fromScaled(row.interestRateScaled, row.dayCountConvention),
      periods: Count(row.periods),
      frequency: row.paymentFrequency,
      disbursedOn: CalendarDate.parse(row.disbursedOn),
      firstPaymentOn: row.firstPaymentOn ? CalendarDate.parse(row.firstPaymentOn) : null,
      interestType: row.accrualBasis === "FLAT" ? "FLAT" : "REDUCING_BALANCE",
      prepaymentPenalty:
        row.prepaymentPenaltyPercentScaled === null
          ? null
          : Percentage.fromScaled(row.prepaymentPenaltyPercentScaled),
      prepayments: mine,
    };

    return loanFor(account, stored);
  },
};

/* ═══ DrizzleInstrumentRepository ═════════════════════════════════════ */

/**
 * libSQL implementation of {@link InstrumentRepository}.
 *
 * The stored `kind` is the discriminator `MarketInstrument.of` switches on — the
 * one switch in the codebase, by design. This mapper is the only other place that
 * knows the thirteen kinds exist, and it knows them as data rather than as
 * behaviour.
 */
export class DrizzleInstrumentRepository implements InstrumentRepository {
  constructor(private readonly db: Database) {}

  async findById(userId: UserId, id: InstrumentId): Promise<MarketInstrument | null> {
    const [row] = await this.db
      .select()
      .from(instruments)
      .where(
        and(
          eq(instruments.userId, userId.value),
          isNull(instruments.deletedAt),
          eq(instruments.id, id.value),
        ),
      )
      .limit(1);
    return row ? InstrumentMapper.toDomain(row) : null;
  }

  async findBySymbol(userId: UserId, symbol: string): Promise<MarketInstrument | null> {
    const [row] = await this.db
      .select()
      .from(instruments)
      .where(
        and(
          eq(instruments.userId, userId.value),
          isNull(instruments.deletedAt),
          eq(instruments.symbol, symbol),
        ),
      )
      .limit(1);
    return row ? InstrumentMapper.toDomain(row) : null;
  }

  async isSymbolReserved(userId: UserId, symbol: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: instruments.id })
      .from(instruments)
      .where(and(eq(instruments.userId, userId.value), eq(instruments.symbol, symbol)))
      .limit(1);
    return row !== undefined;
  }

  async list(
    userId: UserId,
    options?: { includeClosed?: boolean },
  ): Promise<readonly MarketInstrument[]> {
    const rows = await this.db
      .select()
      .from(instruments)
      .where(
        and(
          eq(instruments.userId, userId.value),
          isNull(instruments.deletedAt),
          options?.includeClosed ? undefined : eq(instruments.isClosed, false),
        ),
      )
      .orderBy(asc(instruments.symbol));
    return rows.map(InstrumentMapper.toDomain);
  }

  async save(userId: UserId, kind: InstrumentKind, props: InstrumentProps): Promise<void> {
    const row = {
      id: props.id.value,
      userId: userId.value,
      symbol: props.symbol,
      name: props.name,
      kind: InstrumentMapper.toStoredKind(kind),
      instrumentClass: kind,
      taxAssetClass: InstrumentMapper.toTaxAssetClass(kind),
      isin: props.isin ?? null,
      exchange: props.exchange ?? null,
      currency: props.currency.code,
      quoteSource: InstrumentMapper.toQuoteSource(kind),
      quoteSourceRef: props.quoteRef ?? null,
      assetAccountId: props.assetAccountId.value,
      institutionId: props.institutionId?.value ?? null,
      metadata: props.metadata === undefined ? null : JSON.stringify(props.metadata),
      isClosed: props.isClosed ?? false,
      updatedAt: new Date(),
    };
    await this.db
      .insert(instruments)
      .values(row)
      .onConflictDoUpdate({ target: instruments.id, set: { ...row, id: undefined } });
  }

  async softDelete(userId: UserId, id: InstrumentId, at: Date): Promise<void> {
    await this.db
      .update(instruments)
      .set({ deletedAt: at, updatedAt: at })
      .where(and(eq(instruments.userId, userId.value), eq(instruments.id, id.value)));
  }

  async countTrades(userId: UserId, id: InstrumentId): Promise<Count> {
    const [row] = await this.db
      .select({ n: count() })
      .from(trades)
      .where(
        and(
          eq(trades.userId, userId.value),
          isNull(trades.deletedAt),
          eq(trades.instrumentId, id.value),
        ),
      );
    return Count(Number(row?.n ?? 0));
  }
}

type InstrumentRow = typeof instruments.$inferSelect;

export const InstrumentMapper = {
  toDomain(row: InstrumentRow): MarketInstrument {
    return MarketInstrument.of(row.instrumentClass as InstrumentKind, {
      id: InstrumentId.from(row.id),
      userId: UserId.from(row.userId),
      symbol: row.symbol,
      name: row.name,
      currency: Currency.of(row.currency),
      isin: row.isin,
      exchange: row.exchange,
      quoteRef: row.quoteSourceRef,
      assetAccountId: AccountId.from(row.assetAccountId),
      institutionId: row.institutionId === null ? null : InstitutionId.from(row.institutionId),
      /*
       * Parsed here and validated in the leaf's constructor, which is why a
       * malformed blob throws on read rather than surfacing as a missing strike
       * three screens later.
       */
      metadata: row.metadata === null ? undefined : (JSON.parse(row.metadata) as unknown),
      isClosed: row.isClosed,
    });
  },

  /** The coarse `kind` the pre-existing schema column carries. */
  toStoredKind(kind: InstrumentKind): "EQUITY" | "ETF" | "MUTUAL_FUND" | "BOND" | "GOVT_SECURITY" | "DIGITAL_GOLD" | "DIGITAL_SILVER" | "DIGITAL_METAL" | "REIT" | "CRYPTO" | "DERIVATIVE" | "OTHER" {
    switch (kind) {
      case "LISTED_EQUITY":
        return "EQUITY";
      case "ETF":
        return "ETF";
      case "INDEX_FUND":
      case "MUTUAL_FUND":
      case "LIQUID_FUND":
      case "DEBT_FUND":
      case "ELSS_FUND":
        return "MUTUAL_FUND";
      case "BOND":
        return "BOND";
      case "GOVT_SECURITY":
      case "SOVEREIGN_GOLD_BOND":
        return "GOVT_SECURITY";
      case "DIGITAL_GOLD":
        return "DIGITAL_GOLD";
      case "DIGITAL_SILVER":
        return "DIGITAL_SILVER";
      case "DIGITAL_PLATINUM":
        return "DIGITAL_METAL";
      case "REIT":
        return "REIT";
      case "CRYPTO":
        return "CRYPTO";
      case "OPTION":
      case "FUTURE":
        return "DERIVATIVE";
    }
  },

  /**
   * The tax class the reporting tables key on.
   *
   * Derived from the leaf rather than stored independently, because two columns
   * that both claim to say how something is taxed will eventually disagree — and
   * the leaf is the one with the reasoning attached.
   */
  toTaxAssetClass(kind: InstrumentKind): "LISTED_EQUITY" | "EQUITY_MUTUAL_FUND" | "DEBT" | "GOLD" | "CRYPTO" | "UNLISTED" | "FNO_BUSINESS" | "OTHER" {
    switch (kind) {
      case "LISTED_EQUITY":
      case "REIT":
        return "LISTED_EQUITY";
      case "ETF":
      case "INDEX_FUND":
      case "MUTUAL_FUND":
      case "ELSS_FUND":
        return "EQUITY_MUTUAL_FUND";
      case "LIQUID_FUND":
      case "DEBT_FUND":
      case "BOND":
      case "GOVT_SECURITY":
        return "DEBT";
      case "SOVEREIGN_GOLD_BOND":
      case "DIGITAL_GOLD":
      case "DIGITAL_SILVER":
      case "DIGITAL_PLATINUM":
        return "GOLD";
      case "CRYPTO":
        return "CRYPTO";
      case "OPTION":
      case "FUTURE":
        return "FNO_BUSINESS";
    }
  },

  toQuoteSource(kind: InstrumentKind): "MANUAL" | "AMFI" | "NSE" | "METALS" {
    switch (kind) {
      case "LISTED_EQUITY":
      case "ETF":
      case "REIT":
        return "NSE";
      case "INDEX_FUND":
      case "MUTUAL_FUND":
      case "LIQUID_FUND":
      case "DEBT_FUND":
      case "ELSS_FUND":
        return "AMFI";
      case "DIGITAL_GOLD":
      case "DIGITAL_SILVER":
      case "DIGITAL_PLATINUM":
      case "SOVEREIGN_GOLD_BOND":
        return "METALS";
      default:
        return "MANUAL";
    }
  },
};


/* ═══ DrizzleInstitutionRepository ════════════════════════════════════ */

/**
 * Platforms.
 *
 * The one thing worth pointing at: `findByName` matches on the **normalised**
 * name, not the stored one. The table's unique index is on the raw name, so
 * "Tanishq" and "tanishq " would both be accepted by SQLite and would split a
 * per-platform total in two — which is the exact failure the entity exists to
 * prevent. Matching here in the repository, over a small per-user list, is the
 * cheap fix; the alternative is a stored normalised column and a migration to
 * backfill it, which is worth doing if this list ever grows past a few dozen.
 */
export class DrizzleInstitutionRepository implements InstitutionRepository {
  constructor(private readonly db: Database) {}

  async findById(userId: UserId, id: InstitutionId): Promise<Institution | null> {
    const [row] = await this.db
      .select()
      .from(institutions)
      .where(
        and(
          eq(institutions.userId, userId.value),
          isNull(institutions.deletedAt),
          eq(institutions.id, id.value),
        ),
      )
      .limit(1);
    return row ? InstitutionMapper.toDomain(row) : null;
  }

  async findByName(userId: UserId, name: string): Promise<Institution | null> {
    const needle = normaliseInstitutionName(name);
    if (needle === "") return null;
    const rows = await this.db
      .select()
      .from(institutions)
      .where(and(eq(institutions.userId, userId.value), isNull(institutions.deletedAt)));
    const row = rows.find((candidate) => normaliseInstitutionName(candidate.name) === needle);
    return row ? InstitutionMapper.toDomain(row) : null;
  }

  async list(
    userId: UserId,
    options?: { includeArchived?: boolean },
  ): Promise<readonly Institution[]> {
    const rows = await this.db
      .select()
      .from(institutions)
      .where(
        and(
          eq(institutions.userId, userId.value),
          isNull(institutions.deletedAt),
          options?.includeArchived ? undefined : eq(institutions.isArchived, false),
        ),
      )
      .orderBy(asc(institutions.name));
    return rows.map(InstitutionMapper.toDomain);
  }

  async save(institution: Institution): Promise<void> {
    const row = InstitutionMapper.toRow(institution);
    await this.db
      .insert(institutions)
      .values(row)
      .onConflictDoUpdate({ target: institutions.id, set: { ...row, id: undefined } });
  }

  async softDelete(userId: UserId, id: InstitutionId): Promise<void> {
    await this.db
      .update(institutions)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(institutions.userId, userId.value), eq(institutions.id, id.value)));
  }
}

type InstitutionRow = typeof institutions.$inferSelect;

export const InstitutionMapper = {
  toDomain(row: InstitutionRow): Institution {
    return new Institution({
      id: InstitutionId.from(row.id),
      userId: UserId.from(row.userId),
      name: row.name,
      providerId: row.providerId,
      kind: row.kind as InstitutionKind,
      country: row.country,
      sellSpread: Percentage.fromScaled(row.sellSpreadScaled),
      notes: row.notes,
      isArchived: row.isArchived,
    });
  },

  toRow(institution: Institution): typeof institutions.$inferInsert {
    const props = institution.props;
    return {
      id: props.id.value,
      userId: props.userId.value,
      name: props.name,
      providerId: props.providerId ?? null,
      kind: props.kind,
      country: props.country,
      sellSpreadScaled: props.sellSpread.toScaledNumber(),
      notes: props.notes ?? null,
      isArchived: props.isArchived,
      updatedAt: new Date(),
    };
  },
};

/* ═══ DrizzleLotRepository ════════════════════════════════════════════ */

/**
 * libSQL implementation of {@link LotRepository}.
 *
 * `saveLots` writes the whole set for a position rather than the changed rows,
 * because a disposal touches several lots at once and a partial write would leave
 * a position whose lot remainders no longer sum to its quantity — invariant P01,
 * and the one a half-applied sale breaks.
 */
export class DrizzleLotRepository implements LotRepository {
  constructor(private readonly db: Database) {}

  async recordTrade(userId: UserId, trade: TradeRecord): Promise<void> {
    const row = {
      id: trade.id,
      userId: userId.value,
      instrumentId: trade.instrumentId.value,
      side: trade.side,
      tradedOn: trade.tradedOn.toISO(),
      quantity: trade.quantity.toScaledNumber(),
      pricePerUnitMinor: trade.pricePerUnit.toMinorNumber(),
      // 0051: a breakdown, when the caller has one, lands component by component.
      // Without one, `otherChargesMinor` is the honest home for a single total —
      // pretending it was all brokerage would make it deductible when some of it
      // (STT) may not be — and the status says FUSED (or ENTERED for an explicit 0).
      ...chargeColumns(trade),
      chargesStatus: trade.chargesStatus ?? (trade.chargeBreakdown || trade.charges.isZero ? "ENTERED" : "FUSED"),
      taxCreditMinor: trade.taxCredit ? trade.taxCredit.amount.toMinorNumber() : 0,
      taxCreditKind: trade.taxCredit && trade.taxCredit.amount.isPositive ? trade.taxCredit.kind : null,
      transactionId: trade.transactionId,
      settlementAccountId: trade.settlementAccountId,
      // Batch C (0050): the submit nonce and the metadata a correction needs to replay the trade.
      idempotencyKey: trade.idempotencyKey ?? null,
      isRbiRedemption: trade.isRbiRedemption ?? false,
      lotMethod: trade.lotMethod ?? null,
      chargeTreatment: trade.chargeTreatment ?? null,
      deductibleChargesMinor: trade.deductibleCharges ? trade.deductibleCharges.toMinorNumber() : null,
    };
    await this.db
      .insert(trades)
      .values(row)
      .onConflictDoUpdate({ target: trades.id, set: { ...row, id: undefined } });
  }

  async openLots(userId: UserId, instrumentId: InstrumentId, asOf?: CalendarDate): Promise<readonly Lot[]> {
    const rows = await this.db
      .select()
      .from(lots)
      .where(
        and(
          eq(lots.userId, userId.value),
          isNull(lots.deletedAt),
          eq(lots.instrumentId, instrumentId.value),
          sql`${lots.remainingQuantity} > 0`,
          // F1 at the source: a sale dated `asOf` can only see lots held by then.
          asOf ? lte(lots.acquiredOn, asOf.toISO()) : undefined,
        ),
      )
      .orderBy(asc(lots.acquiredOn));
    return rows.map(LotMapper.toDomain);
  }

  async allLots(userId: UserId, instrumentId: InstrumentId): Promise<readonly Lot[]> {
    const rows = await this.db
      .select()
      .from(lots)
      .where(
        and(
          eq(lots.userId, userId.value),
          isNull(lots.deletedAt),
          eq(lots.instrumentId, instrumentId.value),
        ),
      )
      .orderBy(asc(lots.acquiredOn));
    return rows.map(LotMapper.toDomain);
  }

  async saveLots(userId: UserId, toSave: readonly Lot[]): Promise<void> {
    if (toSave.length === 0) return;
    await this.db.transaction(async (tx) => {
      for (const lot of toSave) {
        const row = LotMapper.toRow(userId, lot);
        await tx
          .insert(lots)
          .values(row)
          .onConflictDoUpdate({ target: lots.id, set: { ...row, id: undefined } });
      }
    });
  }

  async saveDisposals(
    userId: UserId,
    sellTransactionId: string,
    disposals: readonly Disposal[],
  ): Promise<void> {
    /*
     * Disposals with no lot are skipped, and that is deliberate rather than a gap:
     * under average cost no particular lot was consumed, so there is no row for
     * `lot_matches.lot_id` to reference. Writing the sale's own id there would
     * satisfy the foreign key and mean nothing.
     */
    const withLots = disposals.filter((disposal) => disposal.lotId !== null);
    if (withLots.length === 0) return;
    await this.db.insert(lotMatches).values(
      withLots.map((disposal) => ({
        id: newUuid(),
        userId: userId.value,
        sellTradeId: sellTransactionId,
        lotId: disposal.lotId!.value,
        quantity: disposal.quantity.toScaledNumber(),
        proceedsMinor: disposal.proceeds.toMinorNumber(),
        costBasisMinor: disposal.costBasis.toMinorNumber(),
        buyChargesMinor: disposal.buyCharges.toMinorNumber(),
        sellChargesMinor: disposal.sellCharges.toMinorNumber(),
        nonDeductibleBuyChargesMinor: disposal.nonDeductibleBuyCharges?.toMinorNumber() ?? 0,
        nonDeductibleSellChargesMinor: disposal.nonDeductibleSellCharges?.toMinorNumber() ?? 0,
        realizedGainMinor: disposal.gain.toMinorNumber(),
        holdingDays: disposal.holdingDays,
        // The tier is fixed at the moment of sale, per the schema's own note: a
        // later change to the long-term threshold must not rewrite last year's tax.
        taxTier: disposal.holdingDays >= 365 ? ("LTCG" as const) : ("STCG" as const),
        financialYear: FinancialYear.containing(disposal.disposedOn).label,
        currency: disposal.proceeds.currency.code,
      })),
    );
  }

  async disposalsWithin(
    userId: UserId,
    from: CalendarDate,
    to: CalendarDate,
  ): Promise<readonly Disposal[]> {
    const rows = await this.db
      .select({
        match: lotMatches,
        trade: trades,
        lotFxRate: lots.fxRate,
        // 0051: the buy trade's charge status, so a match on a FUSED/UNKNOWN buy is flagged.
        buyChargesStatus: sql<string | null>`(SELECT bt.breakdown_status FROM trades bt WHERE bt.id = ${lots.buyTradeId})`,
      })
      .from(lotMatches)
      .innerJoin(trades, and(eq(lotMatches.sellTradeId, trades.id), eq(trades.userId, userId.value)))
      .leftJoin(lots, and(eq(lots.id, lotMatches.lotId), eq(lots.userId, userId.value)))
      .where(
        and(
          eq(lotMatches.userId, userId.value),
          isNull(lotMatches.deletedAt),
          /*
           * The sale's own tombstone, not just the match's. Voiding a sale
           * tombstones both, but a report that joined `trades` without this
           * filter would keep reporting a gain the user has already undone —
           * and it would be a *filed* gain, which is the worst place for a
           * leak like this to surface.
           */
          isNull(trades.deletedAt),
          gte(trades.tradedOn, from.toISO()),
          lte(trades.tradedOn, to.toISO()),
        ),
      );

    return rows.map(({ match, trade, lotFxRate, buyChargesStatus }) => ({
      lotId: LotId.from(match.lotId),
      instrumentId: InstrumentId.from(trade.instrumentId),
      quantity: Quantity.fromScaled(match.quantity),
      acquiredOn: CalendarDate.parse(trade.tradedOn).plusDays(-match.holdingDays),
      disposedOn: CalendarDate.parse(trade.tradedOn),
      proceeds: Money.fromMinor(match.proceedsMinor, Currency.of(match.currency)),
      costBasis: Money.fromMinor(match.costBasisMinor, Currency.of(match.currency)),
      buyCharges: Money.fromMinor(match.buyChargesMinor, Currency.of(match.currency)),
      sellCharges: Money.fromMinor(match.sellChargesMinor, Currency.of(match.currency)),
      nonDeductibleBuyCharges: Money.fromMinor(match.nonDeductibleBuyChargesMinor, Currency.of(match.currency)),
      nonDeductibleSellCharges: Money.fromMinor(match.nonDeductibleSellChargesMinor, Currency.of(match.currency)),
      gain: Money.fromMinor(match.realizedGainMinor, Currency.of(match.currency)),
      holdingDays: DaySpan(match.holdingDays),
      redeemedByRbi: trade.isRbiRedemption,
      chargesBreakdownUnknown: isUnsplitStatus(trade.chargesStatus) || isUnsplitStatus(buyChargesStatus),
      lotFxRate: lotFxRate === null || lotFxRate === undefined ? null : Quantity.fromScaled(lotFxRate),
    }));
  }

  /* ── Corrections ──────────────────────────────────────────────────── */

  async findTrade(userId: UserId, tradeId: string): Promise<TradeRecord | null> {
    const [row] = await this.db
      .select({ trade: trades, currency: instruments.currency })
      .from(trades)
      .innerJoin(instruments, eq(trades.instrumentId, instruments.id))
      .where(
        and(eq(trades.userId, userId.value), isNull(trades.deletedAt), eq(trades.id, tradeId)),
      )
      .limit(1);
    return row ? TradeMapper.toDomain(row.trade, row.currency) : null;
  }

  async findTradeByIdempotencyKey(
    userId: UserId,
    key: string,
  ): Promise<(TradeRecord & { readonly voided: boolean }) | null> {
    // Voided rows included on purpose: the unique index covers them, so a retry of
    // a submit whose trade was since voided must be told so, not re-posted.
    const [row] = await this.db
      .select({ trade: trades, currency: instruments.currency })
      .from(trades)
      .innerJoin(instruments, eq(trades.instrumentId, instruments.id))
      .where(and(eq(trades.userId, userId.value), eq(trades.idempotencyKey, key)))
      .limit(1);
    return row ? { ...TradeMapper.toDomain(row.trade, row.currency), voided: row.trade.deletedAt !== null } : null;
  }

  async taxCreditsWithin(userId: UserId, from: CalendarDate, to: CalendarDate): Promise<Money> {
    const [row] = await this.db
      .select({ total: sql<number | null>`SUM(${trades.taxCreditMinor})` })
      .from(trades)
      .where(
        and(
          eq(trades.userId, userId.value),
          isNull(trades.deletedAt),
          gte(trades.tradedOn, from.toISO()),
          lte(trades.tradedOn, to.toISO()),
        ),
      );
    return Money.fromMinor(Number(row?.total ?? 0), Currency.INR);
  }

  async lotFxRates(userId: UserId, instrumentId: InstrumentId): Promise<ReadonlyMap<string, Quantity>> {
    const rows = await this.db
      .select({ id: lots.id, fxRate: lots.fxRate })
      .from(lots)
      .where(
        and(
          eq(lots.userId, userId.value),
          eq(lots.instrumentId, instrumentId.value),
          isNull(lots.deletedAt),
          isNotNull(lots.fxRate),
        ),
      );
    return new Map(rows.flatMap((row) => (row.fxRate === null ? [] : [[row.id, Quantity.fromScaled(row.fxRate)] as const])));
  }

  async stampLotFx(userId: UserId, lotId: LotId, stamp: LotFxStamp): Promise<void> {
    await this.db
      .update(lots)
      .set({
        inrCostMinor: stamp.inrCost.toMinorNumber(),
        fxRate: stamp.rate.toScaledNumber(),
        fxSource: stamp.source,
      })
      .where(and(eq(lots.userId, userId.value), eq(lots.id, lotId.value)));
  }

  async tradesFor(userId: UserId, instrumentId: InstrumentId): Promise<readonly TradeRecord[]> {
    const rows = await this.db
      .select({ trade: trades, currency: instruments.currency })
      .from(trades)
      .innerJoin(instruments, eq(trades.instrumentId, instruments.id))
      .where(
        and(
          eq(trades.userId, userId.value),
          isNull(trades.deletedAt),
          eq(trades.instrumentId, instrumentId.value),
        ),
      )
      .orderBy(asc(trades.tradedOn), asc(trades.id));
    return rows.map((row) => TradeMapper.toDomain(row.trade, row.currency));
  }

  async lotsFromBuy(userId: UserId, buyTradeId: string): Promise<readonly Lot[]> {
    const rows = await this.db
      .select()
      .from(lots)
      .where(
        and(
          eq(lots.userId, userId.value),
          isNull(lots.deletedAt),
          eq(lots.buyTradeId, buyTradeId),
        ),
      )
      .orderBy(asc(lots.acquiredOn));
    return rows.map(LotMapper.toDomain);
  }

  async matchesForSell(userId: UserId, sellTradeId: string): Promise<readonly StoredLotMatch[]> {
    const rows = await this.db
      .select()
      .from(lotMatches)
      .where(
        and(
          eq(lotMatches.userId, userId.value),
          isNull(lotMatches.deletedAt),
          eq(lotMatches.sellTradeId, sellTradeId),
        ),
      );
    return rows.map(toStoredMatch);
  }

  async matchesAgainstLot(userId: UserId, lotId: LotId): Promise<readonly StoredLotMatch[]> {
    const rows = await this.db
      .select()
      .from(lotMatches)
      .where(
        and(
          eq(lotMatches.userId, userId.value),
          isNull(lotMatches.deletedAt),
          eq(lotMatches.lotId, lotId.value),
        ),
      );
    return rows.map(toStoredMatch);
  }

  /**
   * The whole unwind, in one transaction.
   *
   * The order inside it matters even though the transaction makes it atomic,
   * because it is also the order a reader reconstructs: lots are restored
   * **before** their matches are tombstoned, so the only inconsistent state the
   * sequence can pass through double-counts units — which invariant P01 detects
   * loudly — rather than losing them, which nothing would.
   *
   * Deletes are tombstones, never `DELETE`. `tests/schema-guard.spec.ts` enforces
   * that, and the reason is A03: a correction that erased the row would leave the
   * ledger's reversal pointing at nothing.
   */
  async voidTrade(userId: UserId, plan: TradeVoidPlan, at: Date): Promise<void> {
    await this.db.transaction(async (tx) => {
      for (const lot of plan.lotsToRestore) {
        const row = LotMapper.toRow(userId, lot);
        await tx
          .insert(lots)
          .values(row)
          .onConflictDoUpdate({ target: lots.id, set: { ...row, id: undefined } });
      }

      if (plan.matchesToTombstone.length > 0) {
        await tx
          .update(lotMatches)
          .set({ deletedAt: at })
          .where(
            and(
              eq(lotMatches.userId, userId.value),
              inArray(lotMatches.id, [...plan.matchesToTombstone]),
            ),
          );
      }

      if (plan.lotsToTombstone.length > 0) {
        await tx
          .update(lots)
          .set({ deletedAt: at })
          .where(
            and(
              eq(lots.userId, userId.value),
              inArray(lots.id, plan.lotsToTombstone.map((id) => id.value)),
            ),
          );
      }

      await tx
        .update(trades)
        .set({ deletedAt: at })
        .where(and(eq(trades.userId, userId.value), eq(trades.id, plan.tradeId)));
    });
  }
}

type TradeRow = typeof trades.$inferSelect;

const TradeMapper = {
  /*
   * The currency comes from the instrument, because `trades` has no column for
   * it — a trade is always in the instrument's own currency, and storing it
   * twice would be a second place for it to be wrong.
   */
  toDomain(row: TradeRow, currencyCode: string): TradeRecord {
    const currency = Currency.of(currencyCode);
    /*
     * Every charge column summed back into one figure, which is the inverse of
     * what `recordTrade` did to it. Lossy in principle — the STT/brokerage split
     * matters for deductibility — and lossless in practice today, because only
     * `otherChargesMinor` is ever written outside a contract-note import. A
     * correction that re-records a trade therefore cannot yet restore that split,
     * which is why `CorrectTrade` says so rather than pretending otherwise.
     */
    const charges =
      row.brokerageMinor +
      row.sttMinor +
      row.exchangeTxnChargeMinor +
      row.sebiTurnoverFeeMinor +
      row.stampDutyMinor +
      row.gstMinor +
      row.dpChargesMinor +
      row.otherChargesMinor;
    return {
      id: row.id,
      instrumentId: InstrumentId.from(row.instrumentId),
      side: row.side,
      tradedOn: CalendarDate.parse(row.tradedOn),
      quantity: Quantity.fromScaled(row.quantity),
      pricePerUnit: Money.fromMinor(row.pricePerUnitMinor, currency),
      charges: Money.fromMinor(charges, currency),
      /*
       * `RecordBuy` and `RecordSell` use the same id for the trade and the
       * transaction it posted, so the fallback is that same value rather than a
       * guess — it only fires for a trade row written without a journal entry,
       * which nothing currently does.
       */
      transactionId: row.transactionId ?? row.id,
      settlementAccountId: row.settlementAccountId,
      idempotencyKey: row.idempotencyKey,
      isRbiRedemption: row.isRbiRedemption,
      lotMethod: row.lotMethod,
      chargeTreatment: row.chargeTreatment,
      deductibleCharges:
        row.deductibleChargesMinor === null ? null : Money.fromMinor(row.deductibleChargesMinor, currency),
      chargeBreakdown: {
        brokerage: Money.fromMinor(row.brokerageMinor, currency),
        stt: Money.fromMinor(row.sttMinor, currency),
        exchangeTxn: Money.fromMinor(row.exchangeTxnChargeMinor, currency),
        sebiFee: Money.fromMinor(row.sebiTurnoverFeeMinor, currency),
        stampDuty: Money.fromMinor(row.stampDutyMinor, currency),
        gst: Money.fromMinor(row.gstMinor, currency),
        dp: Money.fromMinor(row.dpChargesMinor, currency),
        other: Money.fromMinor(row.otherChargesMinor, currency),
      },
      chargesStatus: row.chargesStatus,
      taxCredit:
        row.taxCreditMinor > 0 && row.taxCreditKind
          ? { amount: Money.fromMinor(row.taxCreditMinor, Currency.INR), kind: row.taxCreditKind }
          : null,
    };
  },
};

/** 0051: a status whose charges cannot be split into deductible and STT. */
function isUnsplitStatus(status: string | null | undefined): boolean {
  return status === "FUSED" || status === "UNKNOWN";
}

/** 0051: the per-component charge columns for a trade row. */
function chargeColumns(trade: TradeRecord) {
  const b = trade.chargeBreakdown;
  if (!b) {
    return {
      brokerageMinor: 0,
      sttMinor: 0,
      exchangeTxnChargeMinor: 0,
      sebiTurnoverFeeMinor: 0,
      stampDutyMinor: 0,
      gstMinor: 0,
      dpChargesMinor: 0,
      otherChargesMinor: trade.charges.toMinorNumber(),
    };
  }
  return {
    brokerageMinor: b.brokerage.toMinorNumber(),
    sttMinor: b.stt.toMinorNumber(),
    exchangeTxnChargeMinor: b.exchangeTxn.toMinorNumber(),
    sebiTurnoverFeeMinor: b.sebiFee.toMinorNumber(),
    stampDutyMinor: b.stampDuty.toMinorNumber(),
    gstMinor: b.gst.toMinorNumber(),
    dpChargesMinor: b.dp.toMinorNumber(),
    otherChargesMinor: b.other.toMinorNumber(),
  };
}

function toStoredMatch(row: typeof lotMatches.$inferSelect): StoredLotMatch {
  return {
    id: row.id,
    sellTradeId: row.sellTradeId,
    lotId: LotId.from(row.lotId),
    quantity: Quantity.fromScaled(row.quantity),
  };
}


type LotRow = typeof lots.$inferSelect;

export const LotMapper = {
  toDomain(row: LotRow): Lot {
    const currency = Currency.of(row.currency);
    const originalQuantity = Quantity.fromScaled(row.originalQuantity);
    return Lot.rehydrate({
      id: LotId.from(row.id),
      instrumentId: InstrumentId.from(row.instrumentId),
      acquiredOn: CalendarDate.parse(row.acquiredOn),
      originalQuantity,
      remainingQuantity: Quantity.fromScaled(row.remainingQuantity),
      // New rows retain the authoritative total. Legacy rows fall back to the
      // historical per-unit reconstruction until they are rewritten.
      cost: row.costMinor === null
        ? originalQuantity.valueAt(Money.fromMinor(row.costPerUnitMinor, currency), "HALF_EVEN")
        : Money.fromMinor(row.costMinor, currency),
      buyCharges: Money.fromMinor(row.buyChargesMinor, currency),
      nonDeductibleBuyCharges: Money.fromMinor(row.nonDeductibleBuyChargesMinor, currency),
      openedByTransactionId: row.buyTradeId,
    });
  },

  toRow(userId: UserId, lot: Lot) {
    return {
      id: lot.id.value,
      userId: userId.value,
      instrumentId: lot.props.instrumentId.value,
      buyTradeId: lot.props.openedByTransactionId,
      acquiredOn: lot.acquiredOn.toISO(),
      originalQuantity: lot.props.originalQuantity.toScaledNumber(),
      remainingQuantity: lot.props.remainingQuantity.toScaledNumber(),
      costPerUnitMinor: lot.costPerUnit.toMinorNumber(),
      costMinor: lot.props.cost.toMinorNumber(),
      buyChargesMinor: lot.props.buyCharges.toMinorNumber(),
      nonDeductibleBuyChargesMinor: lot.nonDeductibleBuyCharges.toMinorNumber(),
      currency: lot.currency.code,
    };
  },
};

/* ═══ DrizzleCorporateActionRepository ════════════════════════════════ */

export class DrizzleCorporateActionRepository implements CorporateActionRepository {
  constructor(
    private readonly db: Database,
    private readonly userId: UserId,
  ) {}

  async listFor(
    instrumentId: InstrumentId,
    options?: { appliedOnly?: boolean },
  ): Promise<readonly StoredCorporateAction[]> {
    const rows = await this.db
      .select()
      .from(corporateActions)
      .where(
        and(
          eq(corporateActions.userId, this.userId.value),
          isNull(corporateActions.deletedAt),
          eq(corporateActions.instrumentId, instrumentId.value),
          options?.appliedOnly ? eq(corporateActions.status, "APPLIED") : undefined,
        ),
      )
      .orderBy(asc(corporateActions.exDate));

    return rows.map((row) => ({
      id: row.id,
      kind: row.actionType,
      instrumentId: InstrumentId.from(row.instrumentId),
      exDate: CalendarDate.parse(row.exDate),
      recordDate: row.recordDate ? CalendarDate.parse(row.recordDate) : null,
      terms: {
        ratioFrom: row.ratioFromScaled === null ? "" : Quantity.fromScaled(row.ratioFromScaled).toDecimalString(),
        ratioTo: row.ratioToScaled === null ? "" : Quantity.fromScaled(row.ratioToScaled).toDecimalString(),
        cash: row.cashAmountMinor === null ? "" : Money.fromMinor(row.cashAmountMinor, Currency.of(row.currency)).toDecimalString(),
        targetInstrumentId: row.targetInstrumentId ?? "",
        source: row.source,
      },
      transactionId: row.appliedTransactionId,
      appliedAt: row.appliedAt,
    }));
  }

  async save(action: StoredCorporateAction): Promise<void> {
    const row = {
      id: action.id,
      userId: this.userId.value,
      instrumentId: action.instrumentId.value,
      actionType: action.kind,
      exDate: action.exDate.toISO(),
      recordDate: action.recordDate?.toISO() ?? null,
      ratioFromScaled: action.terms.ratioFrom ? Quantity.fromString(action.terms.ratioFrom).toScaledNumber() : null,
      ratioToScaled: action.terms.ratioTo ? Quantity.fromString(action.terms.ratioTo).toScaledNumber() : null,
      cashAmountMinor: action.terms.cash ? Money.fromRupees(action.terms.cash).toMinorNumber() : null,
      targetInstrumentId: action.terms.targetInstrumentId || null,
      source: action.terms.source ?? "MANUAL",
      status: action.transactionId ? ("APPLIED" as const) : ("PENDING" as const),
      appliedTransactionId: action.transactionId,
      appliedAt: action.appliedAt,
    };
    await this.db
      .insert(corporateActions)
      .values(row)
      .onConflictDoUpdate({
        target: [corporateActions.instrumentId, corporateActions.actionType, corporateActions.exDate],
        set: { ...row, id: undefined },
      });
  }

  async markApplied(id: string, transactionId: string, at: Date): Promise<void> {
    await this.db
      .update(corporateActions)
      .set({ status: "APPLIED", appliedTransactionId: transactionId, appliedAt: at })
      .where(and(eq(corporateActions.userId, this.userId.value), eq(corporateActions.id, id)));
  }
}

/* ═══ DrizzleInstrumentCatalogRepository ═════════════════════════════ */

type CatalogListingRow = typeof instrumentCatalogListings.$inferSelect;
type CatalogIdentityRow = typeof instrumentCatalog.$inferSelect;
type CatalogMappingRow = typeof instrumentProviderMappings.$inferSelect;

export class DrizzleInstrumentCatalogRepository implements InstrumentCatalogRepository {
  constructor(private readonly db: Database) {}

  async latestSuccessfulFetch(source?: string) {
    const [row] = await this.db
      .select()
      .from(instrumentCatalogFetches)
      .where(and(
        source ? eq(instrumentCatalogFetches.source, source) : undefined,
        ne(instrumentCatalogFetches.checksum, ""),
        isNull(instrumentCatalogFetches.deletedAt),
      ))
      .orderBy(desc(instrumentCatalogFetches.fetchedAt))
      .limit(1);
    return row
      ? { source: row.source, fetchedAt: row.fetchedAt, checksum: row.checksum, rowCount: Count(row.rowCount) }
      : null;
  }

  async latestFetchAttempt(source: string) {
    const [row] = await this.db.select().from(instrumentCatalogFetches)
      .where(and(
        eq(instrumentCatalogFetches.source, source),
        isNull(instrumentCatalogFetches.deletedAt),
      ))
      .orderBy(desc(instrumentCatalogFetches.fetchedAt)).limit(1);
    return row
      ? { source: row.source, attemptedAt: row.fetchedAt, outcome: row.checksum ? "SUCCESS" as const : "FAILED" as const }
      : null;
  }

  async recordFetchFailure(source: string, attemptedAt: Date): Promise<void> {
    await this.db.insert(instrumentCatalogFetches).values({
      id: newUuid(), source, fetchedAt: attemptedAt, checksum: "", rowCount: 0,
    }).onConflictDoNothing();
  }

  async count(): Promise<Count> {
    const [row] = await this.db.select({ value: count() }).from(instrumentCatalog)
      .where(isNull(instrumentCatalog.deletedAt));
    return Count(row?.value ?? 0);
  }

  async ingest(snapshot: CatalogSnapshot) {
    let instrumentCount = 0;
    let listingCount = 0;
    let mappingCount = 0;
    let unmatchedMappings = 0;

    for (const record of snapshot.instruments) {
      if (record.verifiedIsin && verifiedIsin(record.verifiedIsin) !== record.verifiedIsin) {
        throw new Error("Instrument catalogue received an unverified ISIN.");
      }
      const normalizedSymbol = normalizeCatalogText(record.listing.symbol);
      const normalizedName = normalizeCatalogText(record.listing.name);
      let identity: CatalogIdentityRow | undefined;
      if (record.verifiedIsin) {
        [identity] = await this.db
          .select()
          .from(instrumentCatalog)
          .where(eq(instrumentCatalog.isin, record.verifiedIsin))
          .limit(1);
      }

      const [existingListing] = await this.db
        .select({ identity: instrumentCatalog, listing: instrumentCatalogListings })
        .from(instrumentCatalogListings)
        .innerJoin(
          instrumentCatalog,
          eq(instrumentCatalog.id, instrumentCatalogListings.catalogInstrumentId),
        )
        .where(and(
          eq(instrumentCatalogListings.exchange, record.listing.exchange),
          eq(instrumentCatalogListings.segment, record.listing.segment),
          eq(instrumentCatalogListings.normalizedSymbol, normalizedSymbol),
        ))
        .limit(1);

      if (identity && existingListing && identity.id !== existingListing.identity.id) {
        throw new Error("Instrument catalogue identity conflict for an exchange listing.");
      }
      identity ??= existingListing?.identity;
      if (!identity) {
        const id = CatalogInstrumentId.create().value;
        await this.db.insert(instrumentCatalog).values({
          id,
          isin: record.verifiedIsin,
          name: record.name,
          instrumentType: record.instrumentType,
          updatedAt: snapshot.fetchedAt,
        });
        [identity] = await this.db.select().from(instrumentCatalog).where(eq(instrumentCatalog.id, id)).limit(1);
        instrumentCount += 1;
      } else {
        if (identity.isin && record.verifiedIsin && identity.isin !== record.verifiedIsin) {
          throw new Error("Instrument catalogue received conflicting verified ISINs.");
        }
        await this.db.update(instrumentCatalog).set({
          isin: identity.isin ?? record.verifiedIsin,
          name: record.name,
          instrumentType: record.instrumentType,
          updatedAt: snapshot.fetchedAt,
        }).where(eq(instrumentCatalog.id, identity.id));
      }

      let listing = existingListing?.listing;
      if (!listing) {
        const id = newUuid();
        await this.db.insert(instrumentCatalogListings).values({
          id,
          catalogInstrumentId: identity.id,
          exchange: record.listing.exchange,
          segment: record.listing.segment,
          symbol: record.listing.symbol,
          normalizedSymbol,
          name: record.listing.name,
          normalizedName,
          instrumentType: record.listing.instrumentType,
          currency: record.listing.currency,
          active: true,
          source: snapshot.source,
          fetchedAt: snapshot.fetchedAt,
          checksum: snapshot.checksum,
          updatedAt: snapshot.fetchedAt,
        });
        [listing] = await this.db.select().from(instrumentCatalogListings)
          .where(eq(instrumentCatalogListings.id, id)).limit(1);
        listingCount += 1;
      } else {
        await this.db.update(instrumentCatalogListings).set({
          catalogInstrumentId: identity.id,
          symbol: record.listing.symbol,
          normalizedSymbol,
          name: record.listing.name,
          normalizedName,
          instrumentType: record.listing.instrumentType,
          currency: record.listing.currency,
          active: true,
          source: snapshot.source,
          fetchedAt: snapshot.fetchedAt,
          checksum: snapshot.checksum,
          updatedAt: snapshot.fetchedAt,
        }).where(eq(instrumentCatalogListings.id, listing.id));
      }

      for (const mapping of record.providerMappings) {
        await this.storeMapping(identity.id, listing.id, mapping, snapshot);
        mappingCount += 1;
      }
    }

    for (const mapping of snapshot.mappings) {
      const [listing] = await this.db.select().from(instrumentCatalogListings).where(and(
        eq(instrumentCatalogListings.exchange, mapping.exchange),
        eq(instrumentCatalogListings.segment, mapping.segment),
        eq(instrumentCatalogListings.normalizedSymbol, normalizeCatalogText(mapping.tradingSymbol)),
        eq(instrumentCatalogListings.active, true),
      )).limit(1);
      if (!listing) {
        unmatchedMappings += 1;
        continue;
      }
      await this.storeMapping(listing.catalogInstrumentId, listing.id, mapping, snapshot);
      mappingCount += 1;
    }

    if (snapshot.instruments.length > 0) {
      await this.db.update(instrumentCatalogListings).set({ active: false }).where(and(
        eq(instrumentCatalogListings.source, snapshot.source),
        lt(instrumentCatalogListings.fetchedAt, snapshot.fetchedAt),
        isNull(instrumentCatalogListings.deletedAt),
      ));
    }
    if (snapshot.instruments.length + snapshot.mappings.length > 0) {
      const effectiveThrough = SystemClock.toReportingDate(snapshot.fetchedAt);
      await this.db.update(instrumentProviderMappings).set({ effectiveThrough }).where(and(
        eq(instrumentProviderMappings.source, snapshot.source),
        isNull(instrumentProviderMappings.effectiveThrough),
        lt(instrumentProviderMappings.fetchedAt, snapshot.fetchedAt),
        isNull(instrumentProviderMappings.deletedAt),
      ));
    }

    await this.db.insert(instrumentCatalogFetches).values({
      id: newUuid(),
      source: snapshot.source,
      fetchedAt: snapshot.fetchedAt,
      checksum: snapshot.checksum,
      rowCount: snapshot.instruments.length + snapshot.mappings.length,
    }).onConflictDoUpdate({
      target: [instrumentCatalogFetches.source, instrumentCatalogFetches.fetchedAt],
      set: { checksum: snapshot.checksum, rowCount: snapshot.instruments.length + snapshot.mappings.length },
    });

    return { instruments: Count(instrumentCount), listings: Count(listingCount), mappings: Count(mappingCount), unmatchedMappings: Count(unmatchedMappings) };
  }

  async search(normalizedQuery: string, limit: number) {
    const exactRows = await this.searchRows(and(
      eq(instrumentCatalogListings.active, true),
      or(
        eq(instrumentCatalogListings.normalizedSymbol, normalizedQuery),
        eq(instrumentCatalog.isin, normalizedQuery),
      ),
    ));

    const tokens = normalizedQuery.split(" ").filter(Boolean);
    const abbreviationPattern = tokens.length >= 2
      ? `%${tokens.slice(0, 3).map((token) => token.slice(0, 4)).join("%")}%`
      : null;
    const broadRows = await this.searchRows(and(
      eq(instrumentCatalogListings.active, true),
      or(
        like(instrumentCatalogListings.normalizedSymbol, `${normalizedQuery}%`),
        like(instrumentCatalogListings.normalizedName, `%${normalizedQuery}%`),
        abbreviationPattern ? like(instrumentCatalogListings.normalizedName, abbreviationPattern) : undefined,
      ),
    ), limit);

    const merged = new Map<string, CatalogCandidate>();
    for (const candidate of [...exactRows, ...broadRows]) merged.set(candidate.listing.id, candidate);
    return {
      candidates: [...merged.values()].slice(0, Math.max(limit, exactRows.length)),
      exactIdentifierMatches: exactRows,
    };
  }

  async linkPortfolioInstrument(input: {
    userId: UserId;
    portfolioInstrumentId: string;
    catalogInstrumentId: CatalogInstrumentId;
    listingId: string;
    linkedAt: Date;
  }): Promise<boolean> {
    const [owned] = await this.db.select({ id: instruments.id }).from(instruments).where(and(
      eq(instruments.id, input.portfolioInstrumentId),
      eq(instruments.userId, input.userId.value),
      isNull(instruments.deletedAt),
    )).limit(1);
    const [listing] = await this.db.select({ id: instrumentCatalogListings.id })
      .from(instrumentCatalogListings)
      .innerJoin(instrumentCatalog, eq(instrumentCatalog.id, instrumentCatalogListings.catalogInstrumentId))
      .where(and(
        eq(instrumentCatalogListings.id, input.listingId),
        eq(instrumentCatalogListings.catalogInstrumentId, input.catalogInstrumentId.value),
        isNull(instrumentCatalogListings.deletedAt),
        isNull(instrumentCatalog.deletedAt),
      )).limit(1);
    if (!owned || !listing) return false;

    await this.db.insert(instrumentCatalogLinks).values({
      portfolioInstrumentId: input.portfolioInstrumentId,
      catalogInstrumentId: input.catalogInstrumentId.value,
      listingId: input.listingId,
      linkedAt: input.linkedAt,
    }).onConflictDoUpdate({
      target: instrumentCatalogLinks.portfolioInstrumentId,
      set: {
        catalogInstrumentId: input.catalogInstrumentId.value,
        listingId: input.listingId,
        linkedAt: input.linkedAt,
      },
    });
    return true;
  }

  private async storeMapping(
    catalogInstrumentId: string,
    listingId: string,
    mapping: {
      provider: string;
      providerInstrumentId: string;
      providerToken: string | null;
      tradingSymbol: string;
      effectiveFrom: string;
    },
    snapshot: CatalogSnapshot,
  ): Promise<void> {
    const [active] = await this.db.select().from(instrumentProviderMappings).where(and(
      eq(instrumentProviderMappings.listingId, listingId),
      eq(instrumentProviderMappings.provider, mapping.provider),
      isNull(instrumentProviderMappings.effectiveThrough),
    )).orderBy(desc(instrumentProviderMappings.effectiveFrom)).limit(1);
    const same = active
      && active.providerInstrumentId === mapping.providerInstrumentId
      && active.providerToken === mapping.providerToken
      && active.tradingSymbol === mapping.tradingSymbol;
    if (same) {
      await this.db.update(instrumentProviderMappings).set({
        source: snapshot.source,
        fetchedAt: snapshot.fetchedAt,
        checksum: snapshot.checksum,
      }).where(eq(instrumentProviderMappings.id, active.id));
      return;
    }
    if (active?.effectiveFrom === mapping.effectiveFrom) {
      await this.db.update(instrumentProviderMappings).set({
        providerInstrumentId: mapping.providerInstrumentId,
        providerToken: mapping.providerToken,
        tradingSymbol: mapping.tradingSymbol,
        source: snapshot.source,
        fetchedAt: snapshot.fetchedAt,
        checksum: snapshot.checksum,
      }).where(eq(instrumentProviderMappings.id, active.id));
      return;
    }
    if (active) {
      await this.db.update(instrumentProviderMappings)
        .set({ effectiveThrough: mapping.effectiveFrom })
        .where(eq(instrumentProviderMappings.id, active.id));
    }
    await this.db.insert(instrumentProviderMappings).values({
      id: newUuid(),
      catalogInstrumentId,
      listingId,
      provider: mapping.provider,
      providerInstrumentId: mapping.providerInstrumentId,
      providerToken: mapping.providerToken,
      tradingSymbol: mapping.tradingSymbol,
      effectiveFrom: mapping.effectiveFrom,
      effectiveThrough: null,
      source: snapshot.source,
      fetchedAt: snapshot.fetchedAt,
      checksum: snapshot.checksum,
    });
  }


  /* ── The priceability gate (C10, C6) ─────────────────────────────── */

  /**
   * Listings due a first probe or a re-confirmation, oldest first.
   *
   * Nulls sort first in SQLite, so "never validated" naturally outranks "validated
   * a while ago" without a second query — which is the order that matters, because
   * an unvalidated row is currently unaddable and a stale-ish valid one is not.
   * Rows already marked stale are excluded: re-probing a symbol that has died is
   * spending the budget on the one answer we already have.
   */
  async listingsDueQuoteKeyCheck(limit: number, asAt: Date) {
    const cutoff = new Date(asAt.getTime() - QUOTE_KEY_REVALIDATION_INTERVAL_MS);
    const rows = await this.db
      .select()
      .from(instrumentCatalogListings)
      .where(and(
        eq(instrumentCatalogListings.active, true),
        eq(instrumentCatalogListings.quoteStale, false),
        isNull(instrumentCatalogListings.deletedAt),
        or(
          isNull(instrumentCatalogListings.quoteValidatedAt),
          lt(instrumentCatalogListings.quoteValidatedAt, cutoff),
        ),
      ))
      .orderBy(asc(instrumentCatalogListings.quoteValidatedAt))
      .limit(limit);

    return rows.map((listing) => ({
      listingId: listing.id,
      exchange: listing.exchange,
      symbol: listing.symbol,
      currency: listing.currency,
      instrumentType: listing.instrumentType,
      quoteKey: listing.quoteKey,
      quoteProvider: listing.quoteProvider,
      quoteValidatedAt: listing.quoteValidatedAt,
      quoteStale: listing.quoteStale,
      firstTradeDate: listing.firstTradeDate,
    }));
  }

  /**
   * The same rows as {@link listingsDueQuoteKeyCheck}, restricted to an explicit
   * set of ids.
   *
   * This is what lets a search schedule a probe for the dozen rows it just
   * showed instead of waiting for the sweep to reach them. The due-ness filter
   * is deliberately kept: an id whose key was confirmed an hour ago comes back
   * empty, so a caller cannot turn this into an unbounded re-probe by passing
   * the same ids repeatedly.
   */
  async listingsForQuoteKeyProbe(listingIds: readonly string[], asAt: Date) {
    if (listingIds.length === 0) return [];
    const cutoff = new Date(asAt.getTime() - QUOTE_KEY_REVALIDATION_INTERVAL_MS);
    const rows = await this.db
      .select()
      .from(instrumentCatalogListings)
      .where(and(
        inArray(instrumentCatalogListings.id, [...listingIds]),
        eq(instrumentCatalogListings.active, true),
        eq(instrumentCatalogListings.quoteStale, false),
        isNull(instrumentCatalogListings.deletedAt),
        or(
          isNull(instrumentCatalogListings.quoteValidatedAt),
          lt(instrumentCatalogListings.quoteValidatedAt, cutoff),
        ),
      ));

    return rows.map((listing) => ({
      listingId: listing.id,
      exchange: listing.exchange,
      symbol: listing.symbol,
      currency: listing.currency,
      instrumentType: listing.instrumentType,
      quoteKey: listing.quoteKey,
      quoteProvider: listing.quoteProvider,
      quoteValidatedAt: listing.quoteValidatedAt,
      quoteStale: listing.quoteStale,
      firstTradeDate: listing.firstTradeDate,
    }));
  }

  /**
   * Writes an accepted key.
   *
   * `first_trade_date` is written only when the source supplied one and the row
   * does not already have it: the inception date is a property of the instrument,
   * not of this probe, and letting a later probe with a shorter window overwrite
   * it would move the chart's left edge for no reason.
   */
  async recordQuoteKey(resolution: QuoteKeyResolution): Promise<void> {
    const [existing] = await this.db
      .select({ firstTradeDate: instrumentCatalogListings.firstTradeDate })
      .from(instrumentCatalogListings)
      .where(eq(instrumentCatalogListings.id, resolution.listingId))
      .limit(1);

    await this.db.update(instrumentCatalogListings).set({
      quoteKey: resolution.quoteKey,
      quoteProvider: resolution.quoteProvider,
      quoteValidatedAt: resolution.validatedAt,
      quoteStale: false,
      firstTradeDate: existing?.firstTradeDate ?? resolution.firstTradeDate ?? null,
      updatedAt: resolution.validatedAt,
    }).where(eq(instrumentCatalogListings.id, resolution.listingId));
  }

  /**
   * Marks a key dead. Nothing is deleted and the key itself is kept.
   *
   * Keeping the dead key is the point: the holding is still valued from the bars
   * it already has, and the badge the UI shows says *which* symbol stopped
   * resolving. Clearing it would leave a holding that is unpriced for no
   * discoverable reason.
   */
  async markQuoteStale(listingId: string, at: Date, reason: string): Promise<void> {
    await this.db.update(instrumentCatalogListings).set({
      quoteStale: true,
      quoteValidatedAt: at,
      updatedAt: at,
    }).where(eq(instrumentCatalogListings.id, listingId));
    void reason;
  }

  async touchQuoteKey(listingId: string, at: Date): Promise<void> {
    await this.db.update(instrumentCatalogListings).set({
      quoteValidatedAt: at,
      updatedAt: at,
    }).where(eq(instrumentCatalogListings.id, listingId));
  }

  async recordMoneycontrolScIds(rows: readonly MoneycontrolScIdRow[]): Promise<Count> {
    let written = 0;
    for (const row of rows) {
      await this.db.update(instrumentCatalogListings)
        .set({ moneycontrolScId: row.scId })
        .where(eq(instrumentCatalogListings.id, row.listingId));
      written += 1;
    }
    return Count(written);
  }

  async moneycontrolScIdMap(): Promise<ReadonlyMap<string, string>> {
    const rows = await this.db
      .select({
        symbol: instrumentCatalogListings.normalizedSymbol,
        scId: instrumentCatalogListings.moneycontrolScId,
      })
      .from(instrumentCatalogListings)
      .where(and(
        eq(instrumentCatalogListings.active, true),
        isNotNull(instrumentCatalogListings.moneycontrolScId),
        isNull(instrumentCatalogListings.deletedAt),
      ));

    const map = new Map<string, string>();
    for (const row of rows) if (row.scId) map.set(row.symbol, row.scId);
    return map;
  }

  private async searchRows(condition: ReturnType<typeof and>, limit?: number): Promise<CatalogCandidate[]> {
    const query = this.db.select({ identity: instrumentCatalog, listing: instrumentCatalogListings })
      .from(instrumentCatalogListings)
      .innerJoin(instrumentCatalog, eq(instrumentCatalog.id, instrumentCatalogListings.catalogInstrumentId))
      .where(and(
        condition,
        isNull(instrumentCatalogListings.deletedAt),
        isNull(instrumentCatalog.deletedAt),
      ))
      .orderBy(asc(instrumentCatalogListings.normalizedSymbol));
    const rows = limit ? await query.limit(limit) : await query;
    if (rows.length === 0) return [];
    const listingIds = rows.map((row) => row.listing.id);
    const mappings = await this.db.select().from(instrumentProviderMappings).where(and(
      inArray(instrumentProviderMappings.listingId, listingIds),
      isNull(instrumentProviderMappings.effectiveThrough),
      isNull(instrumentProviderMappings.deletedAt),
    ));
    return rows.map(({ identity, listing }) => this.toCandidate(identity, listing, mappings));
  }

  private toCandidate(
    identity: CatalogIdentityRow,
    listing: CatalogListingRow,
    mappings: readonly CatalogMappingRow[],
  ): CatalogCandidate {
    return {
      catalogInstrumentId: CatalogInstrumentId.from(identity.id),
      isin: identity.isin,
      name: identity.name,
      instrumentType: identity.instrumentType,
      listing: {
        id: listing.id,
        exchange: listing.exchange,
        segment: listing.segment,
        symbol: listing.symbol,
        name: listing.name,
        instrumentType: listing.instrumentType,
        currency: listing.currency,
        active: listing.active,
        quoteKey: listing.quoteKey,
        quoteStale: listing.quoteStale,
        quoteValidatedAt: listing.quoteValidatedAt,
        firstTradeDate: listing.firstTradeDate,
        source: listing.source,
        fetchedAt: listing.fetchedAt,
        checksum: listing.checksum,
      },
      providerMappings: mappings.filter((mapping) => mapping.listingId === listing.id).map(this.toMapping),
    };
  }

  private readonly toMapping = (mapping: CatalogMappingRow): CatalogProviderMapping => ({
    id: mapping.id,
    provider: mapping.provider,
    providerInstrumentId: mapping.providerInstrumentId,
    providerToken: mapping.providerToken,
    tradingSymbol: mapping.tradingSymbol,
    effectiveFrom: mapping.effectiveFrom,
    effectiveThrough: mapping.effectiveThrough,
    source: mapping.source,
    fetchedAt: mapping.fetchedAt,
    checksum: mapping.checksum,
  });
}

/* ═══ Investment activity ═════════════════════════════════════════════ */

/** The eight charge columns, in the order a contract note prints them. */
const CHARGE_COLUMNS = [
  ["Brokerage", "brokerageMinor"],
  ["STT", "sttMinor"],
  ["Exchange transaction", "exchangeTxnChargeMinor"],
  ["SEBI turnover", "sebiTurnoverFeeMinor"],
  ["Stamp duty", "stampDutyMinor"],
  ["GST", "gstMinor"],
  ["DP charges", "dpChargesMinor"],
  ["Other", "otherChargesMinor"],
] as const satisfies readonly (readonly [string, keyof TradeRow])[];

/**
 * Everything recorded against one holding, for the screen that shows it.
 *
 * Driven from the instrument's own asset account and from `postings.instrument_id`,
 * not from `trades`. That is the whole reason it works for every kind of
 * investment at once: a dividend, a gold lease payout, a TDS deduction and a
 * deposit's interest credit write no trade row, and all of them post here.
 */
export class DrizzleInvestmentActivityQuery implements InvestmentActivityQuery {
  constructor(private readonly db: Database) {}

  async forInstrument(
    userId: UserId,
    instrumentId: InstrumentId,
  ): Promise<readonly InvestmentEvent[]> {
    const [instrument] = await this.db
      .select({ assetAccountId: instruments.assetAccountId, currency: instruments.currency })
      .from(instruments)
      .where(and(eq(instruments.userId, userId.value), eq(instruments.id, instrumentId.value)))
      .limit(1);
    if (!instrument) return [];

    const currency = Currency.of(instrument.currency);
    const money = (minor: number) => Money.fromMinor(minor, currency);

    /*
     * Two ways a posting can belong to a holding, and both are needed. The
     * instrument tag is the precise one and is what a dividend credited straight
     * to a bank account carries; the asset account catches everything written by
     * a path that posts to the account without naming the instrument on the leg.
     */
    const touched = await this.db
      .selectDistinct({ transactionId: postings.transactionId })
      .from(postings)
      .innerJoin(transactions, eq(postings.transactionId, transactions.id))
      .where(
        and(
          eq(transactions.userId, userId.value),
          isNull(transactions.deletedAt),
          isNull(postings.deletedAt),
          or(
            eq(postings.instrumentId, instrumentId.value),
            eq(postings.accountId, instrument.assetAccountId),
          ),
        ),
      );
    const transactionIds = touched.map((row) => row.transactionId);
    if (transactionIds.length === 0) return [];

    const [headers, legs, tradeRows] = await Promise.all([
      this.db
        .select({
          id: transactions.id,
          txnDate: transactions.txnDate,
          description: transactions.description,
          source: transactions.source,
          reference: transactions.reference,
          importBatchId: transactions.importBatchId,
        })
        .from(transactions)
        .where(inArray(transactions.id, transactionIds)),
      this.db
        .select({
          transactionId: postings.transactionId,
          accountId: postings.accountId,
          code: ledgerAccounts.code,
          name: ledgerAccounts.name,
          type: ledgerAccounts.type,
          direction: postings.direction,
          amountMinor: postings.amountMinor,
          postingCurrency: postings.currency,
          memo: postings.memo,
          seq: postings.seq,
        })
        .from(postings)
        .innerJoin(ledgerAccounts, eq(postings.accountId, ledgerAccounts.id))
        .where(and(inArray(postings.transactionId, transactionIds), isNull(postings.deletedAt)))
        .orderBy(asc(postings.seq)),
      this.db
        .select()
        .from(trades)
        .where(
          and(
            eq(trades.userId, userId.value),
            isNull(trades.deletedAt),
            eq(trades.instrumentId, instrumentId.value),
          ),
        ),
    ]);

    type Leg = (typeof legs)[number];
    const legsByTransaction = new Map<string, Leg[]>();
    for (const leg of legs) {
      const list = legsByTransaction.get(leg.transactionId) ?? [];
      list.push(leg);
      legsByTransaction.set(leg.transactionId, list);
    }
    // `transactionId` falls back to the trade's own id for the same reason
    // `TradeMapper` does: the two are written as one value.
    const tradeByTransaction = new Map(
      tradeRows.map((row) => [row.transactionId ?? row.id, row] as const),
    );

    const events = headers.map((header): InvestmentEvent => {
      const rows = legsByTransaction.get(header.id) ?? [];
      const trade = tradeByTransaction.get(header.id) ?? null;

      const postingLines = rows.map((row) => ({
        accountCode: row.code,
        accountName: row.name,
        direction: row.direction as "DEBIT" | "CREDIT",
        amount: Money.fromMinor(row.amountMinor, Currency.of(row.postingCurrency)),
        memo: row.memo,
      }));

      const charges = trade
        ? CHARGE_COLUMNS.filter(([, column]) => Number(trade[column]) !== 0).map(([label, column]) => ({
            label,
            amount: money(Number(trade[column])),
          }))
        : [];
      const chargeTotal = charges.reduce((sum, line) => sum.plus(line.amount), money(0));

      const quantity = trade ? Quantity.fromScaled(trade.quantity) : null;
      const pricePerUnit = trade ? money(trade.pricePerUnitMinor) : null;

      /*
       * What the holding itself moved by, and the fallback matters. A dividend
       * paid in cash never touches the asset account — it is tagged with the
       * instrument and credited to a bank — so an asset-only reading would show
       * it as zero, which is the one number it certainly is not.
       */
      const signedOf = (subset: readonly Leg[]) =>
        subset.reduce(
          (sum, row) =>
            row.direction === "DEBIT"
              ? sum.plus(money(row.amountMinor))
              : sum.minus(money(row.amountMinor)),
          money(0),
        );
      const onHolding = rows.filter((row) => row.accountId === instrument.assetAccountId);
      const income = rows.filter((row) => row.type === "INCOME");
      const netToHolding = onHolding.length > 0 ? signedOf(onHolding) : signedOf(income).negated();

      return {
        kind: income.length > 0 ? "INCOME" : trade ? "TRADE" : "OTHER",
        transactionId: header.id,
        tradeId: trade?.id ?? null,
        on: CalendarDate.parse(header.txnDate),
        description: header.description,
        side: trade ? (trade.side as "BUY" | "SELL") : null,
        quantity,
        pricePerUnit,
        consideration: quantity && pricePerUnit ? quantity.valueAt(pricePerUnit, "HALF_EVEN") : null,
        charges,
        chargeTotal,
        netToHolding,
        postings: postingLines,
        origin: {
          source: header.source,
          reference: header.reference,
          importBatchId: header.importBatchId,
        },
      };
    });

    return events.sort(
      (a, b) => a.on.compareTo(b.on) || a.transactionId.localeCompare(b.transactionId),
    );
  }
}

/* ═══ Account health: ledger movements ════════════════════════════════ */

/**
 * Every live movement on one account with its signed effect (money in is
 * positive for an asset account, by the same sign rule as `balanceOf`). Read-only;
 * feeds the account health check (statement-import-enterprise.md, 2026-12-12d).
 */
export class DrizzleAccountMovementQuery implements AccountMovementSource {
  constructor(private readonly db: Database) {}

  async movementsOf(userId: UserId, accountId: AccountId): Promise<readonly LedgerMovement[]> {
    const rows = await this.db
      .select({
        transactionId: transactions.id,
        date: transactions.txnDate,
        description: transactions.description,
        importBatchId: transactions.importBatchId,
        fingerprint: transactions.fingerprint,
        currency: postings.currency,
        signed: SIGNED_AMOUNT,
      })
      .from(postings)
      .innerJoin(ledgerAccounts, eq(postings.accountId, ledgerAccounts.id))
      .innerJoin(transactions, eq(postings.transactionId, transactions.id))
      .where(
        and(
          eq(transactions.userId, userId.value), isNull(transactions.deletedAt),
          isNull(postings.deletedAt),
          eq(postings.accountId, accountId.value),
        ),
      )
      .orderBy(asc(transactions.txnDate), asc(transactions.id));

    return rows.map((row) => ({
      transactionId: row.transactionId,
      date: CalendarDate.parse(row.date),
      signedAmount: Money.fromMinor(row.signed, Currency.of(row.currency)),
      importBatchId: row.importBatchId,
      description: row.description,
      fingerprint: row.fingerprint,
    }));
  }
}

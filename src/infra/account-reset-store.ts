/**
 * Drizzle side of account reset / delete / import freshness
 * (requirement: account-reset-and-import-freshness). No schema change: batches
 * already carry `created_at`, and coverage is the latest live imported txn date.
 */

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Clock, UserId } from "@/core/kernel";
import { CalendarDate } from "@/core/time";
import { Count } from "@/core/units";
import type { AccountId } from "@/domain/accounts";
import { Currency, Money } from "@/core/money";
import type { AccountFootprint, DepositFootprint, TransferReversal } from "@/domain/account-reset";
import type { AccountImportSummary, AccountResetStore } from "@/app/account-reset.usecases";
import type { Database } from "./db/client";
import {
  depositContributions,
  schemeContributions,
  depositEvents,
  depositTerms,
  importBatches,
  importRows,
  ledgerAccounts,
  npsHoldings,
  postings,
  schemeRates,
  transactions,
} from "./db/schema";
import { UnitOfWork, newRequestContext } from "./unit-of-work";
import { TransactionMapper } from "./repositories";

type Num = number | string | bigint | null;
const n = (value: Num) => Count(Number(value ?? 0));

export class DrizzleAccountResetStore implements AccountResetStore {
  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  async footprint(userId: UserId, accountId: AccountId): Promise<AccountFootprint> {
    const u = userId.value;
    const a = accountId.value;
    const [row] = await this.db.all<{ imports: Num; imported: Num; manual: Num; trades: Num; transfers: Num }>(sql`
      WITH mine AS (
        SELECT id FROM import_batches
         WHERE user_id = ${u} AND account_id = ${a} AND deleted_at IS NULL AND status <> 'UNDONE'
      ),
      touching AS (
        SELECT DISTINCT t.id, t.import_batch_id AS batch, t.source, t.txn_type,
          EXISTS (
            SELECT 1 FROM postings p2 JOIN ledger_accounts a2 ON a2.id = p2.account_id
             WHERE p2.transaction_id = t.id AND p2.account_id <> ${a} AND p2.deleted_at IS NULL
               AND a2.type IN ('ASSET', 'LIABILITY') AND a2.is_system = 0
          ) AS other_account
          FROM postings p
          JOIN transactions t ON t.id = p.transaction_id
          JOIN ledger_accounts la ON la.id = p.account_id
         WHERE p.account_id = ${a} AND la.user_id = ${u} AND t.user_id = ${u}
           AND p.deleted_at IS NULL AND t.deleted_at IS NULL
      )
      SELECT
        (SELECT count(*) FROM mine) AS imports,
        (SELECT count(*) FROM transactions t
          WHERE t.user_id = ${u} AND t.deleted_at IS NULL AND t.import_batch_id IN (SELECT id FROM mine)) AS imported,
        (SELECT count(*) FROM touching WHERE batch IS NULL AND source = 'TRADE') AS trades,
        (SELECT count(*) FROM touching
          WHERE (batch IS NOT NULL AND batch NOT IN (SELECT id FROM mine))
             OR (batch IS NULL AND source <> 'TRADE' AND txn_type <> 'OPENING_BALANCE' AND other_account)) AS transfers,
        (SELECT count(*) FROM touching
          WHERE batch IS NULL AND source <> 'TRADE' AND txn_type <> 'OPENING_BALANCE' AND NOT other_account) AS manual
    `);
    return {
      imports: n(row?.imports ?? 0),
      importedEntries: n(row?.imported ?? 0),
      manualEntries: n(row?.manual ?? 0),
      trades: n(row?.trades ?? 0),
      transfers: n(row?.transfers ?? 0),
    };
  }

  async depositFootprint(userId: UserId, accountId: AccountId): Promise<DepositFootprint> {
    const u = userId.value;
    const a = accountId.value;
    const [row] = await this.db.all<{ terms: Num; contributions: Num; holdings: Num; rates: Num; events: Num }>(sql`
      SELECT
        (SELECT count(*) FROM deposit_terms WHERE user_id = ${u} AND account_id = ${a} AND deleted_at IS NULL) AS terms,
        (SELECT count(*) FROM deposit_contributions WHERE user_id = ${u} AND account_id = ${a} AND deleted_at IS NULL)
          + (SELECT count(*) FROM scheme_contributions WHERE user_id = ${u} AND account_id = ${a} AND deleted_at IS NULL) AS contributions,
        (SELECT count(*) FROM nps_holdings WHERE user_id = ${u} AND account_id = ${a} AND deleted_at IS NULL) AS holdings,
        (SELECT count(*) FROM scheme_rates WHERE user_id = ${u} AND scheme_key = ${a} AND deleted_at IS NULL) AS rates,
        (SELECT count(*) FROM deposit_events WHERE user_id = ${u} AND account_id = ${a} AND deleted_at IS NULL) AS events
    `);
    return {
      terms: n(row?.terms ?? 0),
      contributions: n(row?.contributions ?? 0),
      holdings: n(row?.holdings ?? 0),
      rates: n(row?.rates ?? 0),
      events: n(row?.events ?? 0),
    };
  }

  async transferReversals(userId: UserId, accountId: AccountId): Promise<readonly TransferReversal[]> {
    return this.pendingReversals(this.db, userId, accountId);
  }

  /**
   * Live transfers touching the account that a delete must reverse (D2b-1): not a
   * trade, not the opening balance, not one of the account's own imports (those
   * are undone), touching another of the user's real accounts, not itself a
   * reversal and not already reversed — so a reversed pair nets to zero and is skipped.
   */
  private async pendingReversals(q: Database, userId: UserId, accountId: AccountId): Promise<TransferReversal[]> {
    const u = userId.value;
    const a = accountId.value;
    const rows = await q.all<{ id: string; txn_date: string; net: Num; currency: string; counterparty: string | null }>(sql`
      SELECT t.id, t.txn_date,
        SUM(CASE WHEN p.direction = 'DEBIT' THEN p.amount_minor ELSE -p.amount_minor END) AS net,
        MIN(p.currency) AS currency,
        (SELECT a2.name FROM postings p2 JOIN ledger_accounts a2 ON a2.id = p2.account_id
          WHERE p2.transaction_id = t.id AND p2.account_id <> ${a} AND p2.deleted_at IS NULL
            AND a2.type IN ('ASSET', 'LIABILITY') AND a2.is_system = 0
          ORDER BY p2.seq LIMIT 1) AS counterparty
        FROM postings p
        JOIN transactions t ON t.id = p.transaction_id
        JOIN ledger_accounts la ON la.id = p.account_id
       WHERE p.account_id = ${a} AND la.user_id = ${u} AND t.user_id = ${u}
         AND p.deleted_at IS NULL AND t.deleted_at IS NULL
         AND t.source <> 'TRADE' AND t.txn_type <> 'OPENING_BALANCE'
         AND t.reverses_transaction_id IS NULL
         AND (t.import_batch_id IS NULL OR t.import_batch_id NOT IN (
               SELECT id FROM import_batches WHERE user_id = ${u} AND account_id = ${a} AND deleted_at IS NULL AND status <> 'UNDONE'))
         AND NOT EXISTS (SELECT 1 FROM transactions r WHERE r.user_id = ${u} AND r.reverses_transaction_id = t.id AND r.deleted_at IS NULL)
       GROUP BY t.id, t.txn_date
      HAVING counterparty IS NOT NULL
       ORDER BY t.txn_date, t.id
    `);
    return rows.map((row) => {
      const net = Number(row.net ?? 0);
      return {
        transactionId: row.id,
        txnDate: CalendarDate.parse(String(row.txn_date).slice(0, 10)),
        amount: Money.fromMinor(Math.abs(net), Currency.of(row.currency)),
        direction: net >= 0 ? ("IN" as const) : ("OUT" as const),
        counterparty: row.counterparty ?? "another account",
      };
    });
  }

  async liveBatchIds(userId: UserId, accountId: AccountId): Promise<readonly string[]> {
    const rows = await this.db
      .select({ id: importBatches.id })
      .from(importBatches)
      .where(
        and(
          eq(importBatches.userId, userId.value),
          eq(importBatches.accountId, accountId.value),
          isNull(importBatches.deletedAt),
          sql`${importBatches.status} <> 'UNDONE'`,
        ),
      )
      .orderBy(importBatches.createdAt);
    return rows.map((row) => row.id);
  }

  async summaries(userId: UserId): Promise<ReadonlyMap<string, AccountImportSummary>> {
    /*
     * last_sync_at: the newest live batch for a still-linked Wallet account whose
     * rows came from Wallet (raw line `source: "wallet"`). A sync that found
     * nothing new still counts: Wallet vouched for the account up to then. A
     * no-change sync writes no batch at all, so the active link's own
     * last_sync_at (wallet-sync.usecases `store.finish`) is taken too.
     */
    const rows = await this.db.all<{ account_id: string; imports: Num; entries: Num; last_at: Num; through: string | null; last_sync_at: Num; first_synced_on: string | null }>(sql`
      SELECT b.account_id,
             count(DISTINCT b.id) AS imports,
             count(DISTINCT t.id) AS entries,
             max(b.created_at) AS last_at,
             max(t.txn_date) AS through,
             max(
               coalesce((SELECT max(l.last_sync_at) FROM wallet_links l
                          WHERE l.user_id = b.user_id AND l.deleted_at IS NULL AND l.status = 'active'
                            AND EXISTS (SELECT 1 FROM wallet_account_map m
                                         WHERE m.user_id = b.user_id AND m.kosh_account_id = b.account_id AND m.deleted_at IS NULL)), 0),
               coalesce((SELECT max(sb.created_at)
                FROM import_batches sb
               WHERE sb.user_id = b.user_id AND sb.account_id = b.account_id
                 AND sb.deleted_at IS NULL AND sb.status <> 'UNDONE'
                 AND EXISTS (SELECT 1 FROM wallet_account_map m
                              WHERE m.user_id = sb.user_id AND m.kosh_account_id = sb.account_id AND m.deleted_at IS NULL)
                 AND EXISTS (SELECT 1 FROM import_rows r
                              WHERE r.batch_id = sb.id AND r.user_id = sb.user_id
                                AND json_valid(r.raw_json) AND json_extract(r.raw_json, '$.source') = 'wallet')
             ), 0)) AS last_sync_at,
             (SELECT min(substr(json_extract(r.parsed_json, '$.date'), 1, 10))
                FROM import_rows r JOIN import_batches sb ON sb.id = r.batch_id
               WHERE sb.user_id = b.user_id AND sb.account_id = b.account_id
                 AND sb.deleted_at IS NULL AND sb.status <> 'UNDONE' AND r.deleted_at IS NULL
                 AND json_valid(r.raw_json) AND json_extract(r.raw_json, '$.source') = 'wallet'
             ) AS first_synced_on
        FROM import_batches b
        LEFT JOIN transactions t ON t.import_batch_id = b.id AND t.deleted_at IS NULL AND t.user_id = ${userId.value}
       WHERE b.user_id = ${userId.value} AND b.deleted_at IS NULL AND b.status <> 'UNDONE' AND b.account_id IS NOT NULL
       GROUP BY b.account_id
    `);
    return new Map(
      rows.map((row) => [
        row.account_id,
        {
          imports: n(row.imports),
          importedEntries: n(row.entries),
          lastImportedAt: row.last_at === null ? null : new Date(Number(row.last_at)),
          coveredThrough: row.through ? CalendarDate.parse(String(row.through).slice(0, 10)) : null,
          lastSyncedAt: row.last_sync_at === null || Number(row.last_sync_at) === 0 ? null : new Date(Number(row.last_sync_at)),
          firstSyncedOn: row.first_synced_on ? CalendarDate.parse(String(row.first_synced_on).slice(0, 10)) : null,
        },
      ]),
    );
  }

  async deleteAccount(userId: UserId, accountId: AccountId, at: Date, options?: { readonly reverseTransfers?: boolean }): Promise<void> {
    const context = newRequestContext(userId.value, this.clock);
    // One SQL transaction (D2b-1): the reversals and every tombstone commit or roll
    // back together. Each audited step is a savepoint inside it.
    await this.db.transaction(async (outer) => {
    const q = outer as unknown as Database;
    const uow = new UnitOfWork(q, context);
    if (options?.reverseTransfers) {
      // Recomputed here, inside the transaction: the preview is never trusted.
      const today = CalendarDate.parse(this.clock.today());
      const pending = await this.pendingReversals(q, userId, accountId);
      for (const item of pending) {
        const [txnRow] = await q.select().from(transactions).where(and(eq(transactions.userId, userId.value), eq(transactions.id, item.transactionId), isNull(transactions.deletedAt))).limit(1);
        if (!txnRow) throw new Error("A transfer changed while deleting; try again.");
        const legRows = await q.select().from(postings).where(and(eq(postings.transactionId, item.transactionId), isNull(postings.deletedAt)));
        const original = TransactionMapper.toDomain(txnRow, legRows);
        const reversal = original.reverse({
          reversedOn: original.txnDate.isAfter(today) ? today : original.txnDate,
          description: `Reversal of: ${original.description} (deposit deleted)`,
        });
        const legs = TransactionMapper.toPostingRows(reversal);
        await uow.mutateAtomic({
          action: "REVERSE",
          entityType: "transaction",
          entityId: reversal.id.value,
          before: null,
          event: {
            type: "TransactionReversed",
            aggregateType: "transaction",
            aggregateId: reversal.id.value,
            payload: { transactionId: reversal.id.value, reverses: original.id.value },
            effectiveOn: reversal.txnDate,
          },
          touchedAccountIds: [...new Set(legs.map((leg) => leg.accountId))],
          apply: async (tx) => {
            await tx.insert(transactions).values(TransactionMapper.toTransactionRow(reversal));
            await tx.insert(postings).values(legs);
            return { result: undefined, after: { at: at.toISOString() } };
          },
        });
      }
    }
    await uow.mutateAtomic({
      action: "SOFT_DELETE",
      entityType: "ledger_accounts",
      entityId: accountId.value,
      before: null,
      touchedAccountIds: [accountId.value],
      event: { type: "account.deleted", aggregateType: "ledger_accounts", aggregateId: accountId.value, payload: null, effectiveOn: null },
      apply: async (tx) => {
        const [account] = await tx
          .select({ id: ledgerAccounts.id, name: ledgerAccounts.name, code: ledgerAccounts.code })
          .from(ledgerAccounts)
          .where(and(eq(ledgerAccounts.id, accountId.value), eq(ledgerAccounts.userId, userId.value), isNull(ledgerAccounts.deletedAt)))
          .limit(1);
        if (!account) throw new Error("That account no longer exists.");

        // The opening balance is part of the account's setup, not a user entry.
        const opening = await tx
          .select({ id: transactions.id })
          .from(transactions)
          .innerJoin(postings, eq(postings.transactionId, transactions.id))
          .where(
            and(
              eq(transactions.userId, userId.value),
              eq(postings.accountId, accountId.value),
              eq(transactions.txnType, "OPENING_BALANCE"),
              isNull(transactions.importBatchId),
              isNull(transactions.deletedAt),
            ),
          );
        const openingIds = opening.map((row) => row.id);
        if (openingIds.length > 0) {
          await tx.update(postings).set({ deletedAt: at }).where(and(inArray(postings.transactionId, openingIds), isNull(postings.deletedAt)));
          await tx.update(transactions).set({ deletedAt: at }).where(and(eq(transactions.userId, userId.value), inArray(transactions.id, openingIds)));
        }

        // Undone batches leave the import history with the account.
        const batches = await tx
          .select({ id: importBatches.id })
          .from(importBatches)
          .where(and(eq(importBatches.userId, userId.value), eq(importBatches.accountId, accountId.value), isNull(importBatches.deletedAt)));
        const batchIds = batches.map((row) => row.id);
        if (batchIds.length > 0) {
          await tx.update(importRows).set({ deletedAt: at, updatedAt: at }).where(and(eq(importRows.userId, userId.value), inArray(importRows.batchId, batchIds), isNull(importRows.deletedAt)));
          await tx.update(importBatches).set({ deletedAt: at }).where(and(eq(importBatches.userId, userId.value), inArray(importBatches.id, batchIds)));
        }

        // Deposits slice 2b: the account's deposit rows go with it — tombstoned,
        // never hard-deleted, so the audit trail and replay stay intact.
        const mine = (table: typeof depositTerms | typeof depositContributions | typeof npsHoldings | typeof depositEvents) =>
          and(eq(table.userId, userId.value), eq(table.accountId, accountId.value), isNull(table.deletedAt));
        const terms = await tx.update(depositTerms).set({ deletedAt: at, updatedAt: at }).where(mine(depositTerms)).returning({ id: depositTerms.id });
        const contributions = await tx.update(depositContributions).set({ deletedAt: at, updatedAt: at }).where(mine(depositContributions)).returning({ id: depositContributions.id });
        const holdings = await tx.update(npsHoldings).set({ deletedAt: at, updatedAt: at }).where(mine(npsHoldings)).returning({ id: npsHoldings.id });
        const events = await tx.update(depositEvents).set({ deletedAt: at }).where(mine(depositEvents)).returning({ id: depositEvents.id });
        // Slice 3: dated scheme rows go with the account (their transfers were reversed above).
        const dated = await tx
          .update(schemeContributions)
          .set({ deletedAt: at })
          .where(and(eq(schemeContributions.userId, userId.value), eq(schemeContributions.accountId, accountId.value), isNull(schemeContributions.deletedAt)))
          .returning({ id: schemeContributions.id });
        const rates = await tx
          .update(schemeRates)
          .set({ deletedAt: at, updatedAt: at })
          .where(and(eq(schemeRates.userId, userId.value), eq(schemeRates.schemeKey, accountId.value), isNull(schemeRates.deletedAt)))
          .returning({ id: schemeRates.id });

        await tx.update(ledgerAccounts).set({ deletedAt: at }).where(and(eq(ledgerAccounts.userId, userId.value), eq(ledgerAccounts.id, accountId.value)));
        return {
          result: undefined,
          before: { name: account.name, code: account.code },
          after: {
            deletedAt: at.toISOString(),
            openingEntries: openingIds.length,
            importBatches: batchIds.length,
            depositTerms: terms.length,
            depositContributions: contributions.length,
            schemeContributions: dated.length,
            npsHoldings: holdings.length,
            schemeRates: rates.length,
            depositEvents: events.length,
          },
        };
      },
    });
    });
  }
}

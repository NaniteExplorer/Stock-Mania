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
import type { AccountFootprint } from "@/domain/account-reset";
import type { AccountImportSummary, AccountResetStore } from "@/app/account-reset.usecases";
import type { Database } from "./db/client";
import { importBatches, importRows, ledgerAccounts, postings, transactions } from "./db/schema";
import { UnitOfWork, newRequestContext } from "./unit-of-work";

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
    const rows = await this.db.all<{ account_id: string; imports: Num; entries: Num; last_at: Num; through: string | null }>(sql`
      SELECT b.account_id,
             count(DISTINCT b.id) AS imports,
             count(DISTINCT t.id) AS entries,
             max(b.created_at) AS last_at,
             max(t.txn_date) AS through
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
        },
      ]),
    );
  }

  async deleteAccount(userId: UserId, accountId: AccountId, at: Date): Promise<void> {
    const context = newRequestContext(userId.value, this.clock);
    await new UnitOfWork(this.db, context).mutateAtomic({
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

        await tx.update(ledgerAccounts).set({ deletedAt: at }).where(and(eq(ledgerAccounts.userId, userId.value), eq(ledgerAccounts.id, accountId.value)));
        return {
          result: undefined,
          before: { name: account.name, code: account.code },
          after: { deletedAt: at.toISOString(), openingEntries: openingIds.length, importBatches: batchIds.length },
        };
      },
    });
  }
}

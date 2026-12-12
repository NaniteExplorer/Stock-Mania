/**
 * Drizzle side of the Accounts analytics
 * (`_architecture/requirements/accounts-analytics.md`).
 *
 * Three grouped reads, no per-account round trips:
 *  1. the scoped accounts (bank/savings/cash, INR, live, counting toward net worth);
 *  2. their opening balances before the window and daily deltas inside it,
 *     `GROUP BY account_id, txn_date`;
 *  3. the individual postings ("movements") for the metrics window, each tagged
 *     `external` when every other posting of its transaction is INCOME/EXPENSE.
 *
 * Every statement filters `user_id` and the soft-delete tombstones of accounts,
 * transactions and postings. Amounts stay integer minor units (`bigint`).
 */

import { sql } from "drizzle-orm";
import type { UserId } from "@/core/kernel";
import { countsTowardNetWorth } from "@/domain/accounts";
import type { AnalyticsAccount, AnalyticsAccountKind, DailyDelta, Movement } from "@/domain/account-analytics";
import type { Database } from "./db/client";

type Num = number | string | bigint | null;
const big = (value: Num) => BigInt(String(value ?? 0).split(".")[0]);

export const ANALYTICS_SUBTYPES: readonly AnalyticsAccountKind[] = ["BANK", "SAVINGS", "CASH"];
/** Analytics are rupee-only; another currency is listed but not summed or converted. */
export const ANALYTICS_CURRENCY = "INR";

/** Asset-side signed amount: a debit is money in. */
const SIGNED = sql`CASE WHEN p.direction = 'DEBIT' THEN p.amount_minor ELSE -p.amount_minor END`;

export interface AnalyticsSource {
  accounts: AnalyticsAccount[];
  openings: Map<string, bigint>;
  deltas: DailyDelta[];
  movements: Movement[];
  /** Earliest live posting date on a scoped account, if any. */
  firstDate: string | null;
}

export class DrizzleAccountAnalyticsQuery {
  constructor(private readonly db: Database) {}

  async accounts(userId: UserId): Promise<(AnalyticsAccount & { code: string; isClosed: boolean })[]> {
    const rows = await this.db.all<{ id: string; name: string; code: string; subtype: string; min_balance_minor: Num; is_closed: Num }>(sql`
      SELECT id, name, code, subtype, min_balance_minor, is_closed
      FROM ledger_accounts
      WHERE user_id = ${userId.value}
        AND deleted_at IS NULL
        AND type = 'ASSET'
        AND currency = ${ANALYTICS_CURRENCY}
        AND subtype IN ('BANK', 'SAVINGS', 'CASH')
      ORDER BY sort_order, name
    `);
    return rows
      .filter((row) => countsTowardNetWorth(row.code))
      .map((row) => ({
        id: row.id,
        name: row.name,
        code: row.code,
        kind: row.subtype as AnalyticsAccountKind,
        minBalanceMinor: row.min_balance_minor === null ? null : big(row.min_balance_minor),
        isClosed: Boolean(Number(row.is_closed ?? 0)),
      }));
  }

  /**
   * Balances and movements for the given accounts.
   * `seriesStart..end` drives the daily balances; `movementsStart..end` the postings.
   */
  async load(
    userId: UserId,
    accountIds: readonly string[],
    window: { seriesStart: string; movementsStart: string; end: string },
  ): Promise<Omit<AnalyticsSource, "accounts">> {
    if (accountIds.length === 0) return { openings: new Map(), deltas: [], movements: [], firstDate: null };
    const ids = sql.join(accountIds.map((id) => sql`${id}`), sql`, `);
    const live = sql`t.user_id = ${userId.value} AND t.deleted_at IS NULL AND p.deleted_at IS NULL AND p.account_id IN (${ids})`;

    const [openingRows, deltaRows, firstRows, movementRows] = await Promise.all([
      this.db.all<{ account_id: string; total: Num }>(sql`
        SELECT p.account_id, COALESCE(SUM(${SIGNED}), 0) AS total
        FROM postings p JOIN transactions t ON t.id = p.transaction_id
        WHERE ${live} AND t.txn_date < ${window.seriesStart}
        GROUP BY p.account_id
      `),
      this.db.all<{ account_id: string; txn_date: string; delta: Num }>(sql`
        SELECT p.account_id, t.txn_date, COALESCE(SUM(${SIGNED}), 0) AS delta
        FROM postings p JOIN transactions t ON t.id = p.transaction_id
        WHERE ${live} AND t.txn_date >= ${window.seriesStart} AND t.txn_date <= ${window.end}
        GROUP BY p.account_id, t.txn_date
      `),
      this.db.all<{ first: string | null }>(sql`
        SELECT MIN(t.txn_date) AS first
        FROM postings p JOIN transactions t ON t.id = p.transaction_id
        WHERE ${live}
      `),
      this.db.all<{
        account_id: string;
        txn_date: string;
        amount: Num;
        description: string;
        other_non_flow: Num;
        other_flow: Num;
        category_code: string | null;
        category_name: string | null;
      }>(sql`
        SELECT p.account_id, t.txn_date, ${SIGNED} AS amount, t.description,
          (SELECT COUNT(*) FROM postings o JOIN ledger_accounts oa ON oa.id = o.account_id
            WHERE o.transaction_id = p.transaction_id AND o.id <> p.id AND o.deleted_at IS NULL
              AND oa.type NOT IN ('INCOME', 'EXPENSE')) AS other_non_flow,
          (SELECT COUNT(*) FROM postings o JOIN ledger_accounts oa ON oa.id = o.account_id
            WHERE o.transaction_id = p.transaction_id AND o.id <> p.id AND o.deleted_at IS NULL
              AND oa.type IN ('INCOME', 'EXPENSE')) AS other_flow,
          (SELECT oa.code FROM postings o JOIN ledger_accounts oa ON oa.id = o.account_id
            WHERE o.transaction_id = p.transaction_id AND o.deleted_at IS NULL AND oa.type IN ('INCOME', 'EXPENSE')
            ORDER BY o.amount_minor DESC, oa.code LIMIT 1) AS category_code,
          (SELECT oa.name FROM postings o JOIN ledger_accounts oa ON oa.id = o.account_id
            WHERE o.transaction_id = p.transaction_id AND o.deleted_at IS NULL AND oa.type IN ('INCOME', 'EXPENSE')
            ORDER BY o.amount_minor DESC, oa.code LIMIT 1) AS category_name
        FROM postings p JOIN transactions t ON t.id = p.transaction_id
        WHERE ${live} AND t.txn_date >= ${window.movementsStart} AND t.txn_date <= ${window.end}
        ORDER BY t.txn_date, p.id
      `),
    ]);

    return {
      openings: new Map(openingRows.map((row) => [row.account_id, big(row.total)])),
      deltas: deltaRows.map((row) => ({ accountId: row.account_id, date: row.txn_date, delta: big(row.delta) })),
      firstDate: firstRows[0]?.first ?? null,
      movements: movementRows.map((row) => ({
        accountId: row.account_id,
        date: row.txn_date,
        amount: big(row.amount),
        description: row.description,
        categoryCode: row.category_code,
        categoryName: row.category_name,
        external: Number(row.other_non_flow ?? 0) === 0 && Number(row.other_flow ?? 0) > 0,
      })),
    };
  }

  /** Sets (or clears, with null) the owner-entered minimum balance. Owner-scoped. */
  async setMinBalance(userId: UserId, accountId: string, minor: bigint | null): Promise<void> {
    await this.db.run(sql`
      UPDATE ledger_accounts SET min_balance_minor = ${minor === null ? null : Number(minor)}
      WHERE id = ${accountId} AND user_id = ${userId.value} AND deleted_at IS NULL
    `);
  }

  async minBalance(userId: UserId, accountId: string): Promise<bigint | null> {
    const [row] = await this.db.all<{ min_balance_minor: Num }>(sql`
      SELECT min_balance_minor FROM ledger_accounts
      WHERE id = ${accountId} AND user_id = ${userId.value} AND deleted_at IS NULL
    `);
    return row && row.min_balance_minor !== null ? big(row.min_balance_minor) : null;
  }
}

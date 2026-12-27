/**
 * Read-only adapters for the salary-cycle view (lifetime-money-journal.md P12-AC7..AC9).
 *
 * - Net worth: the composition root passes the ledger's balance query (the SQL path of
 *   `BalanceCalculator.netWorthAsOf`, book value: assets − liabilities). This file only
 *   adds the first-activity date, so a cycle before any account transaction reads unknown.
 * - Family register: adapted in the composition root (`container.ts`) from the register's own
 *   repository, because the register is an import-graph island; never added to journal totals (D-MJ10).
 *
 * Nothing in this file inserts, updates or deletes anything.
 */
import { and, eq, isNull, min, sql } from "drizzle-orm";
import type { UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import type { CycleNetWorthReader } from "@/app/money-journal.usecases";
import type { BookChangeDay, NormalSpendLedgerReader } from "@/domain/normal-spend";
import type { Database } from "./db/client";
import { transactions } from "./db/schema";

/** The ledger's book-net-worth read, structurally typed so this module imports no ledger code. */
export interface BookNetWorthSource {
  totals(userId: UserId, asOf: CalendarDate): Promise<{ netWorth: Money }>;
}

export class DrizzleCycleNetWorthReader implements CycleNetWorthReader {
  constructor(private readonly db: Database, private readonly source: BookNetWorthSource) {}

  async firstActivityOn(userId: UserId): Promise<CalendarDate | null> {
    const [row] = await this.db
      .select({ first: min(transactions.txnDate) })
      .from(transactions)
      .where(and(eq(transactions.userId, userId.value), isNull(transactions.deletedAt), eq(transactions.isForecast, false)));
    return row?.first ? CalendarDate.parse(row.first) : null;
  }

  async netWorthAsOf(userId: UserId, asOf: CalendarDate): Promise<Money> {
    return (await this.source.totals(userId, asOf)).netWorth;
  }
}

/**
 * Normal spend (Amendment 2026-12-27, D-NS1): per-day ledger movements that change book
 * net worth without being spending — investment income (INCOME legs of interest,
 * dividends, realised gains, corporate actions) and equity-funded changes (opening
 * balances, valuation changes, payroll-funded retirement money). Balance adjustments (Equity
 * subtype ADJUSTMENT) are left out: they stand for spending or income the imports missed.
 * Also lists asset accounts whose purchase is linked (asset_acquisitions), so only those
 * asset-linked journal spends are neutral.
 * Reversed transactions and reversals are both left out. INR only. Owner-scoped. Reads only.
 */
export class DrizzleNormalSpendLedgerReader implements NormalSpendLedgerReader {
  constructor(private readonly db: Database) {}

  async bookChanges(userId: { readonly value: string }, from: CalendarDate, to: CalendarDate): Promise<{ days: readonly BookChangeDay[]; hasLoans: boolean; carriedAssets: ReadonlySet<string> }> {
    const u = userId.value;
    const rows = await this.db.all<{ day: string; income: string; equity: string; household: string }>(sql`
      WITH live AS (
        SELECT t.id, t.txn_type, t.txn_date, t.description FROM transactions t
        WHERE t.user_id = ${u} AND t.deleted_at IS NULL AND t.is_forecast = 0 AND t.txn_type <> 'REVERSAL'
          AND t.txn_date >= ${from.toISO()} AND t.txn_date <= ${to.toISO()}
          AND t.id NOT IN (SELECT r.reverses_transaction_id FROM transactions r
                           WHERE r.user_id = ${u} AND r.deleted_at IS NULL AND r.reverses_transaction_id IS NOT NULL)
      )
      SELECT live.txn_date AS day,
        CAST(COALESCE(SUM(CASE WHEN a.type = 'INCOME' AND live.txn_type IN ('INTEREST','DIVIDEND','SELL','CORPORATE_ACTION')
          THEN (CASE WHEN p.direction = 'CREDIT' THEN p.amount_minor ELSE -p.amount_minor END) ELSE 0 END), 0) AS TEXT) AS income,
        CAST(COALESCE(SUM(CASE WHEN a.type = 'EQUITY' AND COALESCE(a.subtype, '') <> 'ADJUSTMENT'
          -- D-NS8: an opening balance that records a purchase (a payment of the same amount from a
          -- bank or card within 3 days, e.g. bank -> SafeGold) is a move between holdings, not new money.
          AND NOT (live.txn_type = 'OPENING_BALANCE' AND EXISTS (
            SELECT 1 FROM transactions t2
            JOIN postings p2 ON p2.transaction_id = t2.id AND p2.deleted_at IS NULL AND p2.status <> 'VOID'
            JOIN ledger_accounts a2 ON a2.id = p2.account_id AND a2.user_id = ${u} AND a2.type IN ('ASSET','LIABILITY')
            WHERE t2.user_id = ${u} AND t2.deleted_at IS NULL AND t2.is_forecast = 0 AND t2.txn_type = 'WITHDRAWAL'
              AND p2.direction = 'CREDIT' AND p2.amount_minor = p.amount_minor
              AND ABS(julianday(t2.txn_date) - julianday(live.txn_date)) <= 3))
          THEN (CASE WHEN p.direction = 'CREDIT' THEN p.amount_minor ELSE -p.amount_minor END) ELSE 0 END), 0) AS TEXT) AS equity
        -- D-NS9: Wallet "HouseHold" money is kept apart by the owner; its net-worth effect, by day.
        , CAST(COALESCE(SUM(CASE WHEN a.type IN ('ASSET','LIABILITY') AND live.description GLOB '*· HouseHold'
          THEN (CASE WHEN p.direction = 'DEBIT' THEN p.amount_minor ELSE -p.amount_minor END) ELSE 0 END), 0) AS TEXT) AS household
      FROM postings p JOIN live ON live.id = p.transaction_id
      JOIN ledger_accounts a ON a.id = p.account_id AND a.user_id = ${u}
      WHERE p.deleted_at IS NULL AND p.status <> 'VOID' AND p.currency = 'INR' AND a.type IN ('INCOME','EQUITY','ASSET','LIABILITY')
      GROUP BY live.txn_date
    `);
    const loans = await this.db.all<{ n: number }>(sql`
      SELECT count(*) AS n FROM ledger_accounts WHERE user_id = ${u} AND deleted_at IS NULL AND type = 'LIABILITY' AND subtype IN ('LOAN','MORTGAGE')`);
    const carried = await this.db.all<{ id: string }>(sql`
      SELECT DISTINCT q.asset_account_id AS id FROM asset_acquisitions q
      JOIN postings p ON p.id = q.posting_id AND p.deleted_at IS NULL AND p.status <> 'VOID'
      JOIN transactions t ON t.id = p.transaction_id AND t.deleted_at IS NULL AND t.user_id = ${u}
      WHERE q.user_id = ${u} AND q.deleted_at IS NULL`);
    const inr = (minor: string) => Money.fromMinor(BigInt(minor), Currency.INR);
    return {
      days: rows.map((r) => Object.freeze({ on: CalendarDate.parse(r.day), investmentIncome: inr(r.income), otherBookChanges: inr(r.equity), household: inr(r.household) })),
      hasLoans: Number(loans[0]?.n ?? 0) > 0,
      carriedAssets: new Set(carried.map((r) => r.id)),
    };
  }
}

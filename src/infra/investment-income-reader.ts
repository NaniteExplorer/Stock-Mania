/**
 * Investment income, linked to its instrument (investments-v3-returns-and-analytics.md, AC6).
 *
 * The ledger's DIVIDEND/INTEREST postings carry no `instrument_id` (invariant L12 keeps
 * commodity columns for unit-moving legs), so the link is read from the two places that
 * record it:
 *
 *   1. `corporate_actions.applied_transaction_id` — a cash dividend applied through
 *      `ApplyCorporateAction` names its instrument and the transaction it booked.
 *   2. `instrument_incomes` — rows with a `transaction_id` link that transaction; rows
 *      without one are standalone receipts.
 *
 * The amount of a linked transaction is its gross income (the INCOME-account credit),
 * so TDS — an asset recoverable in the return — is not lost. A transaction linked by
 * both sources counts once (deduplicated by transaction id). A DIVIDEND transaction with
 * no link is listed as unlinked and never assigned to an instrument by guesswork.
 * Unlinked INTEREST is not listed: savings and deposit interest are not investment income.
 *
 * Owner-scoped. Reversed transactions and reversals are left out. Reads only.
 */
import { sql } from "drizzle-orm";
import type { UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import type { InvestmentIncomeReader, LinkedIncome, UnlinkedIncome } from "@/app/investment-returns.usecases";
import type { Database } from "./db/client";

type IncomeKind = "DIVIDEND" | "INTEREST";

export class DrizzleInvestmentIncomeReader implements InvestmentIncomeReader {
  constructor(private readonly db: Database) {}

  private live(u: string, through: string) {
    return sql`
      SELECT t.id, t.txn_type, t.txn_date, t.description FROM transactions t
      WHERE t.user_id = ${u} AND t.deleted_at IS NULL AND t.is_forecast = 0
        AND t.txn_type IN ('DIVIDEND','INTEREST') AND t.txn_date <= ${through}
        AND t.id NOT IN (SELECT r.reverses_transaction_id FROM transactions r
                         WHERE r.user_id = ${u} AND r.deleted_at IS NULL AND r.reverses_transaction_id IS NOT NULL)`;
  }

  async listLinked(userId: UserId, through: CalendarDate): Promise<readonly LinkedIncome[]> {
    const u = userId.value;
    const d = through.toISO();
    const rows = await this.db.all<{ id: string; instrument_id: string; kind: IncomeKind; on: string; minor: string; currency: string }>(sql`
      WITH live AS (${this.live(u, d)}),
      links AS (
        SELECT ca.applied_transaction_id AS txn_id, ca.instrument_id FROM corporate_actions ca
        WHERE ca.user_id = ${u} AND ca.deleted_at IS NULL AND ca.applied_transaction_id IS NOT NULL
        UNION
        SELECT ii.transaction_id, ii.instrument_id FROM instrument_incomes ii
        WHERE ii.user_id = ${u} AND ii.deleted_at IS NULL AND ii.transaction_id IS NOT NULL
      ),
      single AS (SELECT txn_id, MIN(instrument_id) AS instrument_id, COUNT(DISTINCT instrument_id) AS n FROM links GROUP BY txn_id)
      SELECT live.id AS id, single.instrument_id AS instrument_id, live.txn_type AS kind, live.txn_date AS "on",
             CAST(SUM(CASE WHEN p.direction = 'CREDIT' THEN p.amount_minor ELSE -p.amount_minor END) AS TEXT) AS minor,
             p.currency AS currency
      FROM live
      JOIN single ON single.txn_id = live.id AND single.n = 1
      JOIN postings p ON p.transaction_id = live.id AND p.deleted_at IS NULL AND p.status <> 'VOID'
      JOIN ledger_accounts a ON a.id = p.account_id AND a.user_id = ${u} AND a.type = 'INCOME'
      GROUP BY live.id, p.currency
      UNION ALL
      SELECT ii.id, ii.instrument_id, ii.kind, ii.received_on, CAST(ii.amount_minor AS TEXT), ii.currency
      FROM instrument_incomes ii
      WHERE ii.user_id = ${u} AND ii.deleted_at IS NULL AND ii.transaction_id IS NULL
        AND ii.kind IN ('DIVIDEND','INTEREST') AND ii.received_on <= ${d}
    `);
    return Object.freeze(rows
      .filter((row) => BigInt(row.minor) > 0n)
      .map((row) => Object.freeze({
        sourceTransactionId: row.id,
        instrumentId: row.instrument_id,
        kind: row.kind,
        on: CalendarDate.parse(row.on),
        amount: Money.fromMinor(BigInt(row.minor), Currency.of(row.currency)),
      })));
  }

  async listUnlinked(userId: UserId, through: CalendarDate): Promise<readonly UnlinkedIncome[]> {
    const u = userId.value;
    const d = through.toISO();
    const rows = await this.db.all<{ id: string; kind: IncomeKind; on: string; description: string; minor: string; currency: string }>(sql`
      WITH live AS (${this.live(u, d)}),
      links AS (
        SELECT ca.applied_transaction_id AS txn_id, ca.instrument_id FROM corporate_actions ca
        WHERE ca.user_id = ${u} AND ca.deleted_at IS NULL AND ca.applied_transaction_id IS NOT NULL
        UNION
        SELECT ii.transaction_id, ii.instrument_id FROM instrument_incomes ii
        WHERE ii.user_id = ${u} AND ii.deleted_at IS NULL AND ii.transaction_id IS NOT NULL
      ),
      single AS (SELECT txn_id FROM links GROUP BY txn_id HAVING COUNT(DISTINCT instrument_id) = 1)
      SELECT live.id AS id, live.txn_type AS kind, live.txn_date AS "on", live.description AS description,
             CAST(SUM(CASE WHEN p.direction = 'CREDIT' THEN p.amount_minor ELSE -p.amount_minor END) AS TEXT) AS minor,
             p.currency AS currency
      FROM live
      JOIN postings p ON p.transaction_id = live.id AND p.deleted_at IS NULL AND p.status <> 'VOID'
      JOIN ledger_accounts a ON a.id = p.account_id AND a.user_id = ${u} AND a.type = 'INCOME'
      WHERE live.txn_type = 'DIVIDEND' AND live.id NOT IN (SELECT txn_id FROM single)
      GROUP BY live.id, p.currency
    `);
    return Object.freeze(rows.map((row) => Object.freeze({
      sourceTransactionId: row.id,
      kind: row.kind,
      on: CalendarDate.parse(row.on),
      amount: Money.fromMinor(BigInt(row.minor), Currency.of(row.currency)),
      description: row.description,
    })));
  }
}

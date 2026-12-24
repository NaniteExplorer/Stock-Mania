/**
 * Read-only ledger aggregate for "Where it went" (earnings-money-flow.md step 5).
 *
 * One grouped query: postings summed by (month, transaction type, account,
 * instrument kind, funding flags). The funding flags and the reversed set are
 * uncorrelated CTEs computed once per request, so cost grows with the number of
 * postings, not postings × lookups. Owner-scoped on every table it reads. Writes
 * nothing; never feeds net worth.
 */
import { sql } from "drizzle-orm";
import type { UserId } from "@/core/kernel";
import type { CalendarDate } from "@/core/time";
import type { FlowLedgerRow, MoneyFlowLedgerReader } from "@/domain/money-flow";
import type { Database } from "./db/client";

type Raw = {
  month: string; txn_type: string; account_id: string; type: FlowLedgerRow["accountType"]; subtype: string | null;
  dkind: string | null; ikind: string | null; eq: number; loan: number; currency: string; signed: string;
};

export class DrizzleMoneyFlowLedgerReader implements MoneyFlowLedgerReader {
  constructor(private readonly db: Database) {}

  async flowRows(userId: UserId, asOf: CalendarDate): Promise<{ rows: readonly FlowLedgerRow[]; skippedOtherCurrency: number; hasLoans: boolean }> {
    const u = userId.value;
    const result = await this.db.all<Raw>(sql`
      WITH live AS (
        SELECT t.id, t.txn_type, t.txn_date FROM transactions t
        WHERE t.user_id = ${u} AND t.deleted_at IS NULL AND t.is_forecast = 0 AND t.txn_type <> 'REVERSAL' AND t.txn_date <= ${asOf.toISO()}
          AND t.id NOT IN (SELECT r.reverses_transaction_id FROM transactions r
                           WHERE r.user_id = ${u} AND r.deleted_at IS NULL AND r.reverses_transaction_id IS NOT NULL)
      ),
      legs AS (
        SELECT p.transaction_id AS tid, p.account_id, p.instrument_id, p.direction, p.amount_minor, p.currency, a.type, a.subtype
        FROM postings p JOIN live ON live.id = p.transaction_id
        JOIN ledger_accounts a ON a.id = p.account_id AND a.user_id = ${u}
        WHERE p.deleted_at IS NULL AND p.status <> 'VOID'
      ),
      flags AS (
        SELECT tid, MAX(type = 'EQUITY') AS eq, MAX(type = 'LIABILITY' AND subtype IN ('LOAN','MORTGAGE')) AS loan FROM legs GROUP BY tid
      ),
      dk AS (SELECT account_id, MIN(kind) AS kind FROM deposit_terms WHERE user_id = ${u} AND deleted_at IS NULL GROUP BY account_id)
      SELECT substr(live.txn_date, 1, 7) AS month, live.txn_type, legs.account_id, legs.type, legs.subtype,
             dk.kind AS dkind, i.kind AS ikind, flags.eq, flags.loan, legs.currency,
             CAST(SUM(CASE WHEN legs.direction = 'DEBIT' THEN legs.amount_minor ELSE -legs.amount_minor END) AS TEXT) AS signed
      FROM legs JOIN live ON live.id = legs.tid JOIN flags ON flags.tid = legs.tid
      LEFT JOIN dk ON dk.account_id = legs.account_id
      LEFT JOIN instruments i ON i.id = legs.instrument_id AND i.user_id = ${u}
      GROUP BY month, live.txn_type, legs.account_id, legs.type, legs.subtype, dkind, ikind, flags.eq, flags.loan, legs.currency
    `);
    const loans = await this.db.all<{ n: number }>(sql`
      SELECT count(*) AS n FROM ledger_accounts WHERE user_id = ${u} AND deleted_at IS NULL AND type = 'LIABILITY' AND subtype IN ('LOAN','MORTGAGE')`);
    let skipped = 0;
    const rows: FlowLedgerRow[] = [];
    for (const r of result) {
      if (r.currency !== "INR") { skipped += 1; continue; }
      rows.push({
        month: r.month, txnType: r.txn_type, accountId: r.account_id, accountType: r.type, accountSubtype: r.subtype,
        depositKind: r.dkind, instrumentKind: r.ikind, equityFunded: Number(r.eq) === 1, loanTxn: Number(r.loan) === 1, signedMinor: BigInt(r.signed),
      });
    }
    return { rows, skippedOtherCurrency: skipped, hasLoans: Number(loans[0]?.n ?? 0) > 0 };
  }
}

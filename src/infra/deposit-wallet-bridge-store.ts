/**
 * Drizzle side of the Wallet → deposit bridge (deposit-wallet-sync.md step 3–4).
 * Reads Wallet transfers into deposit accounts that no deposit record uses yet,
 * the NPS split settings, and orphaned split rows whose Wallet payment is gone.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import type { UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import type { DepositSplitSetting, DepositWalletBridgeStore, OrphanSplitRow, WalletAccountLink, WalletDepositPayment, WalletPaymentStats } from "@/domain/deposit-wallet-bridge";
import type { Database } from "./db/client";
import { depositTerms } from "./db/schema";

type Num = number | bigint | string;

export class DrizzleDepositWalletBridgeStore implements DepositWalletBridgeStore {
  constructor(private readonly db: Database) {}

  async unlinkedWalletPayments(userId: UserId, accountIds: readonly string[]): Promise<WalletDepositPayment[]> {
    if (accountIds.length === 0) return [];
    const ids = sql.join(accountIds.map((id) => sql`${id}`), sql`, `);
    const rows = await this.db.all<{ id: string; external_id: string; txn_date: string; account_id: string; direction: string; amount_minor: Num; currency: string; from_account_id: string | null; from_income: Num | null }>(sql`
      SELECT t.id, t.external_id, t.txn_date, p.account_id, p.direction, p.amount_minor, p.currency,
        (SELECT o.account_id FROM postings o WHERE o.transaction_id = t.id AND o.account_id <> p.account_id LIMIT 1) AS from_account_id,
        (SELECT COUNT(*) FROM postings o JOIN ledger_accounts la ON la.id = o.account_id
          WHERE o.transaction_id = t.id AND o.account_id <> p.account_id AND la.type = 'INCOME') AS from_income
      FROM transactions t
      JOIN postings p ON p.transaction_id = t.id
      WHERE t.user_id = ${userId.value}
        AND t.deleted_at IS NULL
        AND t.external_id LIKE 'wallet:%'
        AND p.account_id IN (${ids})
        AND NOT EXISTS (SELECT 1 FROM scheme_contributions sc WHERE sc.transaction_id = t.id AND sc.deleted_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM deposit_events de WHERE de.transaction_id = t.id AND de.deleted_at IS NULL)
    `);
    return rows.map((row) => {
      const amount = Money.fromMinor(BigInt(row.amount_minor), Currency.of(row.currency));
      return {
        transactionId: row.id,
        externalId: row.external_id,
        accountId: row.account_id,
        on: CalendarDate.parse(row.txn_date.slice(0, 10)),
        // Money into an asset is a debit; a credit is money taken out (negative).
        amount: row.direction === "DEBIT" ? amount : amount.negated(),
        fromAccountId: row.from_account_id,
        fromIncome: Number(row.from_income ?? 0) > 0,
      };
    });
  }

  async walletLinks(userId: UserId): Promise<WalletAccountLink[]> {
    const rows = await this.db.all<{ kosh_account_id: string; wallet_account_name: string }>(sql`
      SELECT kosh_account_id, wallet_account_name FROM wallet_account_map
      WHERE user_id = ${userId.value} AND deleted_at IS NULL
      ORDER BY wallet_account_name
    `);
    return rows.map((row) => ({ koshAccountId: row.kosh_account_id, walletAccountName: row.wallet_account_name }));
  }

  async walletPaymentStats(userId: UserId): Promise<WalletPaymentStats[]> {
    // Live = not tombstoned and the adopted Wallet transaction is not deleted
    // (a record deleted/edited in Wallet tombstones its transaction).
    const rows = await this.db.all<{ account_id: string; n: Num; last_on: string | null }>(sql`
      SELECT account_id, SUM(n) AS n, MAX(last_on) AS last_on FROM (
        SELECT sc.account_id, COUNT(*) AS n, MAX(sc.contributed_on) AS last_on
        FROM scheme_contributions sc JOIN transactions t ON t.id = sc.transaction_id AND t.deleted_at IS NULL
        WHERE sc.user_id = ${userId.value} AND sc.deleted_at IS NULL AND sc.source = 'WALLET' AND sc.kind = 'CONTRIBUTION'
        GROUP BY sc.account_id
        UNION ALL
        SELECT de.account_id, COUNT(*) AS n, MAX(de.effective_on) AS last_on
        FROM deposit_events de JOIN transactions t ON t.id = de.transaction_id AND t.deleted_at IS NULL
        WHERE de.user_id = ${userId.value} AND de.deleted_at IS NULL AND de.kind = 'INSTALMENT_PAID'
          AND json_extract(de.details_json, '$.source') = 'WALLET'
        GROUP BY de.account_id
      ) GROUP BY account_id
    `);
    return rows.map((row) => ({
      accountId: row.account_id,
      count: Number(row.n ?? 0),
      lastOn: row.last_on ? CalendarDate.parse(row.last_on.slice(0, 10)) : null,
    }));
  }

  async splits(userId: UserId): Promise<DepositSplitSetting[]> {
    const rows = await this.db
      .select({ accountId: depositTerms.accountId, toAccountId: depositTerms.splitToAccountId, scaled: depositTerms.splitPercentScaled })
      .from(depositTerms)
      .where(and(eq(depositTerms.userId, userId.value), isNull(depositTerms.deletedAt)));
    return rows.flatMap((row) =>
      row.toAccountId && row.scaled !== null && row.scaled > 0
        ? [{ accountId: row.accountId, toAccountId: row.toAccountId, share: Percentage.fromScaled(row.scaled) }]
        : [],
    );
  }

  async saveSplit(userId: UserId, accountId: string, split: { toAccountId: string; share: Percentage } | null): Promise<void> {
    await this.db
      .update(depositTerms)
      .set({ splitToAccountId: split?.toAccountId ?? null, splitPercentScaled: split ? split.share.toScaledNumber() : null, updatedAt: new Date() })
      .where(and(eq(depositTerms.userId, userId.value), eq(depositTerms.accountId, accountId), isNull(depositTerms.deletedAt)));
  }

  async orphanSplitRows(userId: UserId): Promise<OrphanSplitRow[]> {
    const rows = await this.db.all<{ id: string; account_id: string; idempotency_key: string }>(sql`
      SELECT sc.id, sc.account_id, sc.idempotency_key FROM scheme_contributions sc
      WHERE sc.user_id = ${userId.value} AND sc.deleted_at IS NULL AND sc.idempotency_key LIKE '%:wallet-split:%'
    `);
    const orphans: OrphanSplitRow[] = [];
    for (const row of rows) {
      const origin = /:wallet-split:([^:]+):/.exec(row.idempotency_key)?.[1];
      if (!origin) continue;
      const [live] = await this.db.all<{ n: Num }>(sql`SELECT COUNT(*) AS n FROM transactions WHERE id = ${origin} AND deleted_at IS NULL`);
      if (Number(live?.n ?? 0) === 0) orphans.push({ rowId: row.id, accountId: row.account_id });
    }
    return orphans;
  }
}

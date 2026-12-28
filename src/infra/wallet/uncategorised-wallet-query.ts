/**
 * Read side for {@link ReclassifyWalletTransactions}: live Wallet-synced
 * transactions (externalId `wallet:…`) with a live leg on `Income:Uncategorized`
 * or `Expenses:Uncategorized`. Openings (`wallet-opening:…`) are excluded.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { UserId } from "@/core/kernel";
import { SystemAccountCodes } from "@/domain/accounts";
import type { UncategorisedWalletQuery } from "@/app/wallet-reclassification.usecases";
import type { Database } from "../db/client";
import { ledgerAccounts, postings, transactions } from "../db/schema";

export class DrizzleUncategorisedWalletQuery implements UncategorisedWalletQuery {
  constructor(private readonly db: Database) {}

  async uncategorisedWalletTransactionIds(userId: UserId): Promise<readonly string[]> {
    const rows = await this.db
      .selectDistinct({ id: transactions.id, txnDate: transactions.txnDate })
      .from(transactions)
      .innerJoin(postings, eq(postings.transactionId, transactions.id))
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, postings.accountId))
      .where(
        and(
          eq(transactions.userId, userId.value),
          isNull(transactions.deletedAt),
          isNull(postings.deletedAt),
          sql`${transactions.externalId} LIKE 'wallet:%'`,
          eq(ledgerAccounts.userId, userId.value),
          inArray(ledgerAccounts.code, [SystemAccountCodes.uncategorizedIncome, SystemAccountCodes.uncategorizedExpense]),
        ),
      )
      .orderBy(transactions.txnDate, transactions.id);
    return rows.map((row) => row.id);
  }
}

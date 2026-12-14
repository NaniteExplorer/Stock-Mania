import { and, eq, isNull } from "drizzle-orm";
import type { UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import type { WalletTrackedRecordsPort } from "@/app/wallet-sync.usecases";
import { walletLocalDate, type WalletRecord } from "@/domain/wallet-sync";
import type { Database } from "../db/client";
import { walletTrackedRecords } from "../db/schema";

/**
 * Wallet insurance-account records, stored outside the ledger (migration 0037).
 * The whole set for the user is replaced on each sync, in one transaction, so an
 * account that stops being tracked leaves nothing behind. Posts nothing.
 */
export class DrizzleWalletTrackedRecords implements WalletTrackedRecordsPort {
  constructor(private readonly db: Database) {}

  async isEmpty(userId: UserId): Promise<boolean> {
    const [row] = await this.db.select({ id: walletTrackedRecords.recordId }).from(walletTrackedRecords)
      .where(and(eq(walletTrackedRecords.userId, userId.value), isNull(walletTrackedRecords.deletedAt))).limit(1);
    return row === undefined;
  }

  async replace(userId: UserId, walletAccountIds: readonly string[], records: readonly WalletRecord[], at: Date): Promise<void> {
    const allowed = new Set(walletAccountIds);
    const rows = records.flatMap((record) => {
      if (!allowed.has(record.accountId)) return [];
      try {
        const currency = Currency.of(record.currencyCode);
        const magnitude = Money.fromRupees(record.amount.trim().replace(/^[-+]/, ""), currency).minor;
        if (magnitude === 0n || magnitude > BigInt(Number.MAX_SAFE_INTEGER)) return [];
        const minor = record.amount.trim().startsWith("-") ? -magnitude : magnitude;
        return [{ userId: userId.value, recordId: record.id, walletAccountId: record.accountId, recordOn: walletLocalDate(record.recordDate),
          amountMinor: Number(minor), currency: currency.code, note: (record.note.trim() || record.categoryName?.trim() || "Wallet record").slice(0, 200), syncedAt: at }];
      } catch { return []; }
    });
    await this.db.transaction(async (tx) => {
      await tx.delete(walletTrackedRecords).where(eq(walletTrackedRecords.userId, userId.value));
      for (let i = 0; i < rows.length; i += 200) await tx.insert(walletTrackedRecords).values(rows.slice(i, i + 200));
    });
  }
}

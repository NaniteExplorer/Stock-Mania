/**
 * Read side for {@link ResolveTransitTransfers} (earned-income-and-wallet-reclassification.md,
 * amendment 2026-12-29). Reads Kosh's own ledger only — never Wallet. Live rows only;
 * amounts stay integer minor units.
 */
import { sql } from "drizzle-orm";
import type { UserId } from "@/core/kernel";
import type { ExistingTransferPosting, LedgerDirection, TransitLeg } from "@/domain/transit-transfer-matcher";
import { TRANSIT_PAIR_REFERENCE_PREFIX, type TransitLedgerQuery } from "@/app/transit-resolution.usecases";
import type { Database } from "../db/client";

type Num = number | bigint | string;

export class DrizzleTransitLedgerQuery implements TransitLedgerQuery {
  constructor(private readonly db: Database) {}

  async openWalletTransitLegs(userId: UserId, transitAccountId: string): Promise<readonly TransitLeg[]> {
    const rows = await this.db.all<{ id: string; txn_date: string; direction: LedgerDirection; amount_minor: Num; counterpart: string }>(sql`
      select t.id, t.txn_date, p.direction, p.amount_minor, o.account_id as counterpart
      from transactions t
      join postings p on p.transaction_id = t.id and p.deleted_at is null and p.account_id = ${transitAccountId}
      join postings o on o.transaction_id = t.id and o.deleted_at is null and o.account_id <> ${transitAccountId}
      join ledger_accounts a on a.id = o.account_id and a.type in ('ASSET', 'LIABILITY')
      where t.user_id = ${userId.value}
        and t.deleted_at is null
        and t.reverses_transaction_id is null
        and t.external_id like 'wallet:%'
        and (select count(*) from postings c where c.transaction_id = t.id and c.deleted_at is null) = 2
        and p.currency = o.currency
        and not exists (select 1 from transactions r where r.reverses_transaction_id = t.id and r.deleted_at is null)
      order by t.txn_date, t.id`);
    return rows.map((row) => ({
      transactionId: row.id,
      date: row.txn_date,
      amountMinor: BigInt(row.amount_minor),
      transitDirection: row.direction,
      counterpartAccountId: row.counterpart,
    }));
  }

  async existingTransferPostings(
    userId: UserId,
    transitAccountId: string,
    accountIds: readonly string[],
    range: { readonly from: string; readonly to: string },
  ): Promise<readonly ExistingTransferPosting[]> {
    if (accountIds.length === 0) return [];
    const ids = sql.join(accountIds.map((id) => sql`${id}`), sql`, `);
    const rows = await this.db.all<{ id: string; account_id: string; direction: LedgerDirection; amount_minor: Num; txn_date: string }>(sql`
      select t.id, p.account_id, p.direction, p.amount_minor, t.txn_date
      from transactions t
      join postings p on p.transaction_id = t.id and p.deleted_at is null
      where t.user_id = ${userId.value}
        and t.deleted_at is null
        and t.reverses_transaction_id is null
        and t.txn_date between ${range.from} and ${range.to}
        and p.account_id in (${ids})
        and coalesce(t.reference, '') not like ${TRANSIT_PAIR_REFERENCE_PREFIX + "%"}
        and not exists (select 1 from transactions r where r.reverses_transaction_id = t.id and r.deleted_at is null)
        and not exists (select 1 from postings x where x.transaction_id = t.id and x.deleted_at is null and x.account_id = ${transitAccountId})
        and (select count(*) from postings c where c.transaction_id = t.id and c.deleted_at is null) = 2
        and exists (
          select 1 from postings x join ledger_accounts xa on xa.id = x.account_id
          where x.transaction_id = t.id and x.deleted_at is null and x.id <> p.id and xa.type in ('ASSET', 'LIABILITY')
        )`);
    return rows.map((row) => ({
      transactionId: row.id,
      accountId: row.account_id,
      direction: row.direction,
      amountMinor: BigInt(row.amount_minor),
      date: row.txn_date,
    }));
  }

  async liveTransitPairReferences(userId: UserId): Promise<ReadonlySet<string>> {
    const rows = await this.db.all<{ reference: string }>(sql`
      select reference from transactions
      where user_id = ${userId.value} and deleted_at is null and reference like ${TRANSIT_PAIR_REFERENCE_PREFIX + "%"}`);
    return new Set(rows.map((row) => row.reference));
  }

  async staleTransitResolutionIds(userId: UserId, transitAccountId: string): Promise<readonly string[]> {
    // (a) A live reversal of a Wallet transit original the sync has since tombstoned.
    const orphans = await this.db.all<{ id: string }>(sql`
      select r.id from transactions r
      join transactions t on t.id = r.reverses_transaction_id
      where r.user_id = ${userId.value} and r.deleted_at is null
        and t.deleted_at is not null and t.external_id like 'wallet:%'
        and exists (select 1 from postings p where p.transaction_id = t.id and p.account_id = ${transitAccountId})`);
    // (b) A live paired transfer whose either original is no longer live.
    const pairs = await this.db.all<{ id: string; reference: string }>(sql`
      select id, reference from transactions
      where user_id = ${userId.value} and deleted_at is null and reference like ${TRANSIT_PAIR_REFERENCE_PREFIX + "%"}`);
    const stale: string[] = orphans.map((row) => row.id);
    for (const pair of pairs) {
      const originals = pair.reference.slice(TRANSIT_PAIR_REFERENCE_PREFIX.length).split(":");
      const ids = sql.join(originals.map((id) => sql`${id}`), sql`, `);
      const live = await this.db.all<{ id: string }>(sql`select id from transactions where id in (${ids}) and deleted_at is null`);
      if (live.length === originals.length) continue;
      stale.push(pair.id);
      // The surviving original's reversal goes too, so that leg is open again.
      const reversals = await this.db.all<{ id: string }>(sql`
        select id from transactions where reverses_transaction_id in (${ids}) and deleted_at is null`);
      stale.push(...reversals.map((row) => row.id));
    }
    return [...new Set(stale)];
  }
}

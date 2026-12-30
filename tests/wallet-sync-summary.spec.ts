/**
 * summaries().lastSyncedAt follows the Wallet link's own last successful sync, so a
 * no-change sync (which writes no import batch) still moves "Synced" forward
 * (money-pages-v3-redesign §5, QA defect 2026-12-30).
 *
 * Scratch libSQL file built from migrations; synthetic data only.
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { eq } from "drizzle-orm";
import * as schema from "@/infra/db/schema";
import { importBatches, importRows, users, walletAccountMap, walletLinks } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { CalendarDate } from "@/core/time";
import { AccountId } from "@/domain/accounts";
import { AccountFreshnessPolicy } from "@/domain/account-reset";
import { DrizzleAccountRepository, DrizzleTransactionRepository } from "@/infra/repositories";
import { OpenAccount, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { OpenCashAccount } from "@/app/banking.usecases";
import { DrizzleAccountResetStore } from "@/infra/account-reset-store";
import { check, done, section } from "./harness";

const DB_FILE = "./tmp/wallet-sync-summary.db";
const idOf = (value: unknown): string => (typeof value === "string" ? value : (value as { value: string }).value);

async function main() {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    try { rmSync(DB_FILE + suffix); } catch { /* not there */ }
  }
  const client = createClient({ url: "file:" + DB_FILE });
  const db = drizzle(client, { schema }) as unknown as Database;
  const dir = "./src/infra/db/migrations";
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(`${dir}/${file}`, "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await client.execute(statement.trim());
    }
  }
  const userId = UserId.from("user_wallet_summary_1");
  const now = new Date("2026-12-30T06:00:00Z");
  await db.insert(users).values({ id: userId.value, name: "QA", email: "wallet-summary@example.com", emailVerified: true, createdAt: now, updatedAt: now });
  const clock = new FixedClock(now);
  const accounts = new DrizzleAccountRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  await new SeedChartOfAccounts(accounts).execute({ userId });
  const opened = await new OpenCashAccount(accounts, new OpenAccount(accounts, journal, clock)).execute({
    userId, name: "Synced Savings", subtype: "BANK", institution: "QA", openingBalance: null, openingBalanceOn: CalendarDate.parse("2026-09-01"),
  });
  if (!opened.ok) throw new Error("could not open account");
  const accountId = AccountId.from(idOf(opened.value.accountId));

  // One real sync batch on 5 Nov carrying a Wallet row.
  const batchAt = new Date("2026-11-05T10:00:00Z");
  await db.insert(importBatches).values({ id: "b1", userId: userId.value, kind: "BANK_STATEMENT", accountId: accountId.value, fileName: "Wallet sync — QA", fileHash: "h1", status: "COMPLETED", createdAt: batchAt });
  await db.insert(importRows).values({ id: "r1", batchId: "b1", userId: userId.value, rowIndex: 0, rawJson: JSON.stringify({ source: "wallet" }), parsedJson: JSON.stringify({ date: "2026-09-28" }), createdAt: batchAt, updatedAt: batchAt });
  await db.insert(walletAccountMap).values({ userId: userId.value, walletAccountId: "w1", walletAccountName: "QA", koshAccountId: accountId.value, createdAt: batchAt });
  // Later no-change sync: only the link's last_sync_at moves.
  const noChangeSync = new Date("2026-12-28T17:05:00Z");
  await db.insert(walletLinks).values({ userId: userId.value, linkId: "l1", status: "active", lastSyncAt: noChangeSync, createdAt: batchAt, updatedAt: noChangeSync });

  const store = new DrizzleAccountResetStore(db, clock);
  const policy = new AccountFreshnessPolicy();
  const today = CalendarDate.parse("2026-12-30");

  section("a no-change sync moves Synced forward");
  let summary = (await store.summaries(userId)).get(accountId.value);
  check("lastSyncedAt is the link's sync", summary?.lastSyncedAt?.toISOString(), noChangeSync.toISOString());
  check("first Wallet entry", summary?.firstSyncedOn?.toISO(), "2026-09-28");
  let view = policy.describe(summary, today);
  check("2 days since sync", Number(view.daysBehind), 2);
  check("not stale", view.stale, false);

  section("a link needing reconnect no longer vouches; the batch time is used");
  await db.update(walletLinks).set({ status: "needs_reconnect" }).where(eq(walletLinks.linkId, "l1"));
  summary = (await store.summaries(userId)).get(accountId.value);
  check("falls back to the batch", summary?.lastSyncedAt?.toISOString(), batchAt.toISOString());
  view = policy.describe(summary, today);
  check("55 days behind and stale", `${Number(view.daysBehind)}:${view.stale}`, "55:true");

  section("an unmapped account is not treated as synced");
  await db.update(walletLinks).set({ status: "active" }).where(eq(walletLinks.linkId, "l1"));
  await db.update(walletAccountMap).set({ deletedAt: now }).where(eq(walletAccountMap.walletAccountId, "w1"));
  summary = (await store.summaries(userId)).get(accountId.value);
  check("no sync time", summary?.lastSyncedAt ?? null, null);

  done();
}

main().catch((error) => { console.error(error); process.exit(1); });

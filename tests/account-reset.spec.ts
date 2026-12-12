/**
 * Clear imported data, delete account, and import freshness
 * (requirement: account-reset-and-import-freshness). Synthetic data only.
 */

import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "@/infra/db/schema";
import { auditEvents, importBatches, ledgerAccounts, transactions, users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId, newUuid } from "@/core/kernel";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { Count } from "@/core/units";
import {
  DrizzleAccountMovementQuery,
  DrizzleAccountRepository,
  DrizzleImportRepository,
  DrizzleTransactionRepository,
} from "@/infra/repositories";
import { DrizzleAccountResetStore } from "@/infra/account-reset-store";
import { OpenAccount, RecordTransaction, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { RecomputeBalanceAdjustments, UndoImport } from "@/app/banking.usecases";
import { ClearAccountImports, DeleteAccount, PreviewAccountReset } from "@/app/account-reset.usecases";
import { balanceAdjustmentFingerprint } from "@/domain/balance-health";
import {
  confirmsName,
  deletionRefusal,
  describeFreshness,
  describeImportCounts,
  formatImportedAt,
} from "@/domain/account-reset";
import type { AccountId } from "@/domain/accounts";
import { preselectedAccountId } from "../app/(root)/imports/preselect";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/account-reset.db";
const rupees = (value: string) => Money.fromRupees(value);
const on = (value: string) => CalendarDate.parse(value);
const zero = { imports: Count(0), importedEntries: Count(0), manualEntries: Count(0), trades: Count(0), transfers: Count(0) };

function pureChecks() {
  section("/imports?account= preselect validation");
  const own = [{ id: "11111111-1111-4111-8111-111111111111" }];
  check("own open account preselected", preselectedAccountId(own[0].id, own), own[0].id);
  check("unknown / foreign / closed id ignored", preselectedAccountId("22222222-2222-4222-8222-222222222222", own), undefined);
  check("missing param ignored", preselectedAccountId(undefined, own), undefined);
  check("blank param ignored", preselectedAccountId("  ", own), undefined);

  section("freshness formatting (IST)");
  // 06:00 UTC = 11:30 IST.
  check("instant shown in IST, lower-case am", formatImportedAt(new Date("2026-12-12T06:00:00Z")), "12 Dec 2026, 11:30 am");
  check("pm and midnight crossing", formatImportedAt(new Date("2026-12-11T19:05:00Z")), "12 Dec 2026, 12:35 am");
  check("noon", formatImportedAt(new Date("2026-09-01T06:30:00Z")), "1 Sep 2026, 12:00 pm");
  const today = on("2026-12-12");
  check("never imported", describeFreshness(undefined, today).label, "Never imported");
  const fresh = describeFreshness({ lastImportedAt: new Date("2026-12-12T06:00:00Z"), coveredThrough: on("2026-11-30") }, today);
  check("full label", fresh.label, "Imported 12 Dec 2026, 11:30 am · statements up to 30 Nov 2026");
  check("12 days old is not stale", fresh.stale, false);
  check(
    "45 days is still fresh",
    describeFreshness({ lastImportedAt: new Date(), coveredThrough: on("2026-10-28") }, today).stale,
    false,
  );
  check(
    "46 days is stale",
    describeFreshness({ lastImportedAt: new Date(), coveredThrough: on("2026-10-27") }, today).stale,
    true,
  );
  check("counts copy", describeImportCounts({ imports: Count(3), importedEntries: Count(2682) }), "3 imports · 2,682 entries");

  section("typed name and refusal copy");
  checkTrue("exact name confirms", confirmsName("  Dummy Bank ", "Dummy Bank"));
  checkTrue("case differs: refused", !confirmsName("dummy bank", "Dummy Bank"));
  checkTrue("blank refused", !confirmsName("", ""));
  check("nothing blocks", deletionRefusal("X", { ...zero, imports: Count(4) }), null);
  check(
    "plain reasons",
    deletionRefusal("X", { ...zero, manualEntries: Count(1), trades: Count(2), transfers: Count(1) }),
    "X can't be deleted: it has 1 entry you added by hand, 2 trades, 1 transfer linked to another account. Remove those first, or close the account instead.",
  );
}

async function main() {
  pureChecks();

  for (const suffix of ["", "-shm", "-wal"]) {
    try {
      rmSync(DB_FILE + suffix);
    } catch {
      /* not there */
    }
  }
  const client = createClient({ url: "file:" + DB_FILE });
  const db = drizzle(client, { schema }) as unknown as Database;
  const dir = "./src/infra/db/migrations";
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(`${dir}/${file}`, "utf8").split("--> statement-breakpoint")) {
      const trimmed = statement.trim();
      if (trimmed) await client.execute(trimmed);
    }
  }

  const userId = UserId.from("user_reset_1");
  const stranger = UserId.from("user_reset_2");
  const now = new Date("2026-12-12T06:00:00Z");
  for (const id of [userId, stranger]) {
    await db.insert(users).values({ id: id.value, name: "T", email: `${id.value}@example.com`, emailVerified: true, createdAt: now, updatedAt: now });
  }

  const clock = new FixedClock(now);
  const accounts = new DrizzleAccountRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  const imports = new DrizzleImportRepository(db);
  const store = new DrizzleAccountResetStore(db, clock);
  const recompute = new RecomputeBalanceAdjustments(accounts, imports, new DrizzleAccountMovementQuery(db), journal, clock);
  const clear = new ClearAccountImports(accounts, store, new UndoImport(imports, journal, clock), recompute);
  const remove = new DeleteAccount(accounts, store, clear, () => now);
  const preview = new PreviewAccountReset(accounts, store);
  const record = new RecordTransaction(accounts, journal);
  const openAccount = new OpenAccount(accounts, journal, clock);
  await new SeedChartOfAccounts(accounts).execute({ userId });

  const open = async (name: string) => {
    const opened = await openAccount.execute({ userId, name, type: "ASSET", subtype: "BANK", openingBalance: rupees("1000"), openingBalanceOn: on("2026-01-01") });
    if (!opened.ok) throw new Error("open failed");
    return opened.value.accountId;
  };
  const groceries = (await accounts.list(userId, { includeClosed: true })).find((a) => a.code.toString() === "Expenses:Food:Groceries")!;

  const batch = async (accountId: AccountId, createdAt: Date) => {
    const id = newUuid();
    await db.insert(importBatches).values({ id, userId: userId.value, kind: "BANK_STATEMENT", accountId: accountId.value, fileName: "synthetic.csv", fileHash: newUuid(), status: "COMPLETED", createdAt });
    return id;
  };
  const spend = async (accountId: AccountId, date: string, batchId: string | null, fingerprint: string | null = null) => {
    const result = await record.execute({ userId, fromAccountId: accountId, toAccountId: groceries.id, amount: rupees("10.50"), postedOn: on(date), narration: "synthetic", source: batchId ? "IMPORT" : "MANUAL", importBatchId: batchId, fingerprint });
    if (!result.ok) throw new Error(result.error.message);
  };
  const live = async (accountId: AccountId) => (await journal.find(userId, { accountIds: [accountId] })).totalCount;

  // A: two imports (one carrying a 12e balance adjustment) and one manual entry.
  const a = await open("Dummy Bank");
  const b1 = await batch(a, new Date("2026-12-01T05:00:00Z"));
  const b2 = await batch(a, new Date("2026-12-12T06:00:00Z"));
  await spend(a, "2026-08-10", b1);
  await spend(a, "2026-08-29", b2);
  await spend(a, "2026-08-31", b2, balanceAdjustmentFingerprint(b2, "2026-08"));
  await spend(a, "2026-09-05", null);

  section("freshness: one query for every account");
  const summaries = await store.summaries(userId);
  const sa = summaries.get(a.value)!;
  check("two live imports", Number(sa.imports), 2);
  check("three imported entries", Number(sa.importedEntries), 3);
  check("last import is the newest batch", sa.lastImportedAt?.toISOString(), "2026-12-12T06:00:00.000Z");
  check("coverage end", sa.coveredThrough?.toISO(), "2026-08-31");
  check("stale against 12 Dec", describeFreshness(sa, on("2026-12-12")).stale, true);

  section("clear: confirmation and ownership are enforced");
  const wrong = await clear.execute({ userId, accountId: a, confirmName: "Dummy" });
  checkTrue("wrong typed name refused", !wrong.ok);
  const foreign = await clear.execute({ userId: stranger, accountId: a, confirmName: "Dummy Bank" });
  checkTrue("another user's account is not found", !foreign.ok);
  check("nothing was removed", await live(a), 5);

  section("clear: imports go, manual entries and the account stay");
  const before = await preview.execute({ userId, accountId: a });
  check("preview counts imports", before.ok && Number(before.value.footprint.imports), 2);
  check("preview counts imported entries", before.ok && Number(before.value.footprint.importedEntries), 3);
  const cleared = await clear.execute({ userId, accountId: a, confirmName: "Dummy Bank" });
  checkTrue("clear succeeds", cleared.ok);
  check("two imports cleared", cleared.ok && Number(cleared.value.imports), 2);
  check("opening + manual entry survive", await live(a), 2);
  const adjustmentLive = await db.select({ id: transactions.id }).from(transactions).where(and(eq(transactions.fingerprint, balanceAdjustmentFingerprint(b2, "2026-08")), isNull(transactions.deletedAt)));
  check("the balance adjustment went with its batch", adjustmentLive.length, 0);
  check("account still there", (await accounts.findById(userId, a))?.displayName, "Dummy Bank");
  check("now never imported", describeFreshness((await store.summaries(userId)).get(a.value), on("2026-12-12")).label, "Never imported");
  const again = await clear.execute({ userId, accountId: a, confirmName: "Dummy Bank" });
  check("idempotent: second clear removes nothing", again.ok && Number(again.value.imports), 0);
  check("and leaves the manual entry", await live(a), 2);

  section("delete: refusals");
  const refusedManual = await remove.execute({ userId, accountId: a, confirmName: "Dummy Bank" });
  checkTrue("manual entry blocks delete", !refusedManual.ok && refusedManual.error.message.includes("1 entry you added by hand"));

  const c = await open("Other Bank");
  const t = await record.execute({ userId, fromAccountId: c, toAccountId: (await open("Third Bank")), amount: rupees("5"), postedOn: on("2026-09-01"), narration: "move" });
  checkTrue("transfer recorded", t.ok);
  const refusedTransfer = await remove.execute({ userId, accountId: c, confirmName: "Other Bank" });
  checkTrue("transfer blocks delete", !refusedTransfer.ok && refusedTransfer.error.message.includes("transfer linked to another account"));

  section("delete: imports-only account goes, imports cleared in the same step");
  const d = await open("Mistake Bank");
  const b3 = await batch(d, new Date("2026-12-10T05:00:00Z"));
  await spend(d, "2026-11-01", b3);
  const notTyped = await remove.execute({ userId, accountId: d, confirmName: "" });
  checkTrue("delete needs the typed name", !notTyped.ok);
  const foreignDelete = await remove.execute({ userId: stranger, accountId: d, confirmName: "Mistake Bank" });
  checkTrue("delete enforces ownership", !foreignDelete.ok);
  const deleted = await remove.execute({ userId, accountId: d, confirmName: "Mistake Bank" });
  checkTrue("delete succeeds", deleted.ok);
  check("its import was cleared", deleted.ok && Number(deleted.value.imports), 1);
  check("account is gone", await accounts.findById(userId, d), null);
  const [row] = await db.select({ deletedAt: ledgerAccounts.deletedAt }).from(ledgerAccounts).where(eq(ledgerAccounts.id, d.value));
  checkTrue("soft-deleted, not destroyed", row?.deletedAt !== null);
  const liveBatch = await db.select({ id: importBatches.id }).from(importBatches).where(and(eq(importBatches.id, b3), isNull(importBatches.deletedAt)));
  check("its batch left the history", liveBatch.length, 0);
  const audit = await db.select({ action: auditEvents.action, actor: auditEvents.actorId }).from(auditEvents).where(and(eq(auditEvents.entityType, "ledger_accounts"), eq(auditEvents.entityId, d.value)));
  check("audit log records who deleted it", audit.map((e) => `${e.action}:${e.actor}`).join(","), `SOFT_DELETE:${userId.value}`);

  done();
}

await main();

/**
 * Wallet lock (plan: wallet-lock-and-settings-history-activity-redesign.md, W1–W5).
 *
 * A transaction a Wallet sync wrote (`external_id` "wallet:<recordId>") is never
 * edited, reversed, removed, undone or redone from Kosh. Refusals write nothing.
 * The sync's own repository primitives still work, and manual rows are unaffected.
 * Runs against a real libSQL file with the migrations applied.
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import { users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId, newUuid as newRequestId } from "@/core/kernel";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { AccountCode } from "@/domain/accounts";
import { SourceOwnedTransactionError, TransactionSourceOwnershipPolicy, UNDO_MESSAGES, UndoRefusedError, type TransactionId } from "@/domain/transactions";
import { DrizzleAccountRepository, DrizzleTransactionRepository } from "@/infra/repositories";
import { DrizzleActivityLog } from "@/infra/activity-log";
import { EditTransaction, InMemoryRedoCursorStore, OpenAccount, RecordTransaction, RemoveTransactions, ReverseTransaction, SeedChartOfAccounts, UndoBatch } from "@/app/ledger.usecases";
import { ListActivity } from "@/app/activity.usecases";
import { RemoveExtraCopy, UndoMismatchFix } from "@/app/banking.usecases";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/wallet-source-lock.db";

async function main() {
  section("TransactionSourceOwnershipPolicy");
  const policy = new TransactionSourceOwnershipPolicy();
  check("wallet id is owned", policy.isSourceOwned("wallet:abc"), true);
  check("null is not owned", policy.isSourceOwned(null), false);
  check("another id is not owned", policy.isSourceOwned("bank:abc"), false);
  check("prefix must lead", policy.isSourceOwned("x-wallet:abc"), false);

  for (const suffix of ["", "-shm", "-wal"]) {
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

  const now = new Date();
  const clock = new FixedClock(now);
  const userId = UserId.from("user_wallet_lock_1");
  const other = UserId.from("user_wallet_lock_2");
  for (const id of [userId, other]) {
    await db.insert(users).values({ id: id.value, name: "T", email: `${id.value}@example.com`, emailVerified: true, createdAt: now, updatedAt: now });
  }
  const accounts = new DrizzleAccountRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  await new SeedChartOfAccounts(accounts).execute({ userId });
  const opened = await new OpenAccount(accounts, journal, clock).execute({
    userId, name: "Savings", type: "ASSET", subtype: "BANK",
    openingBalance: Money.fromRupees("100000"), openingBalanceOn: CalendarDate.parse("2026-01-01"),
  });
  if (!opened.ok) throw new Error("setup failed");
  const savings = opened.value.accountId;
  const groceries = (await accounts.findByCode(userId, AccountCode.parse("Expenses:Food:Groceries")))!;
  const record = new RecordTransaction(accounts, journal);
  const spend = async (amount: string, externalId: string | null): Promise<TransactionId> => {
    const r = await record.execute({
      userId, fromAccountId: savings, toAccountId: groceries.id, amount: Money.fromRupees(amount),
      postedOn: CalendarDate.parse("2026-01-12"), narration: "Groceries",
      externalId, source: externalId ? "IMPORT" : "MANUAL",
    });
    if (!r.ok) throw new Error(r.error.message);
    return r.value.transactionId;
  };
  const walletA = await spend("250", "wallet:rec-a");
  const walletB = await spend("300", "wallet:rec-b");
  const manual = await spend("400", null);
  const liveCount = async () => (await journal.externalIdsOf(userId, [walletA, walletB, manual])).size;

  section("externalIdsOf: owner-scoped, includes removed rows");
  const ids = await journal.externalIdsOf(userId, [walletA, manual]);
  check("wallet id read back", ids.get(walletA.value), "wallet:rec-a");
  check("manual row has no external id", ids.get(manual.value), null);
  check("another owner sees nothing", (await journal.externalIdsOf(other, [walletA])).size, 0);

  section("W2: edit, reverse and remove refuse Wallet rows and write nothing");
  const edit = await new EditTransaction(accounts, journal, clock).execute({
    userId, transactionId: walletA, fromAccountId: savings, toAccountId: groceries.id,
    amount: Money.fromRupees("999"), postedOn: CalendarDate.parse("2026-01-12"), narration: "Changed",
  });
  checkTrue("edit refused as source-owned", !edit.ok && edit.error instanceof SourceOwnedTransactionError);
  check("edit refusal code", !edit.ok ? edit.error.code : "", "LEDGER_SOURCE_OWNED");
  check("no reversal was written", await journal.hasReversal(userId, walletA), false);

  const reverse = await new ReverseTransaction(journal, clock).execute({ userId, transactionId: walletA });
  checkTrue("reverse refused as source-owned", !reverse.ok && reverse.error instanceof SourceOwnedTransactionError);
  check("still no reversal", await journal.hasReversal(userId, walletA), false);

  const removeMixed = await new RemoveTransactions(journal, clock).execute({ userId, transactionIds: [manual, walletB] });
  checkTrue("a mixed removal is refused whole", !removeMixed.ok && removeMixed.error instanceof SourceOwnedTransactionError);
  checkTrue("the manual row in that batch is still live", (await journal.findById(userId, manual)) !== null);
  checkTrue("the wallet row is still live", (await journal.findById(userId, walletB)) !== null);

  section("W4: the sync's own primitives still work; W1: its batches never undo");
  const syncRemoval = await journal.softDeleteMany(userId, [walletB], now, {});
  check("the sync can still remove its own row", syncRemoval.count, 1);
  const undo = new UndoBatch(journal, new InMemoryRedoCursorStore(), clock);
  const undoRemoval = await undo.execute({ userId, sessionId: "s1", requestId: syncRemoval.requestId });
  checkTrue("undoing a sync removal is refused", !undoRemoval.ok && undoRemoval.error instanceof UndoRefusedError);
  check("with the SOURCE_OWNED reason", !undoRemoval.ok && undoRemoval.error instanceof UndoRefusedError ? undoRemoval.error.reason : "", "SOURCE_OWNED");
  check("the removed wallet row stays removed", await journal.findById(userId, walletB), null);
  check("removed rows still count in the lookup", await liveCount(), 3);

  section("W3: Activity marks Wallet batches locked, manual batches undoable");
  const list = new ListActivity(new DrizzleActivityLog(db), journal, new InMemoryRedoCursorStore(), new FixedClock(new Date()));
  const rows = (await list.execute({ userId, sessionId: "s1" })).rows;
  const syncRow = rows.find((row) => row.requestId === syncRemoval.requestId);
  checkTrue("the sync removal is listed", syncRow !== undefined);
  check("it is source-owned", syncRow?.sourceOwned, true);
  check("Undo unavailable with the Wallet reason", syncRow?.undo, { available: false, reason: UNDO_MESSAGES.SOURCE_OWNED });
  check("Redo never offered", syncRow?.redo.available, false);

  const manualRemoval = await new RemoveTransactions(journal, clock).execute({ userId, transactionIds: [manual] });
  if (!manualRemoval.ok) throw new Error(manualRemoval.error.message);
  const manualRow = (await list.execute({ userId, sessionId: "s1" })).rows.find((row) => row.requestId === manualRemoval.value.requestId);
  check("a manual removal is not source-owned", manualRow?.sourceOwned, false);
  check("and can be undone", manualRow?.undo.available, true);
  const undone = await undo.execute({ userId, sessionId: "s1", requestId: manualRemoval.value.requestId });
  check("manual undo succeeds", undone.ok, true);
  checkTrue("the manual row is back", (await journal.findById(userId, manual)) !== null);

  section("Remove extra copy never removes a Wallet row");
  // The lock runs before any evidence is loaded, so these collaborators must never be reached.
  const unreachable = new Proxy({}, { get: () => { throw new Error("reached past the Wallet lock"); } });
  const removeCopy = new RemoveExtraCopy(
    unreachable as never, unreachable as never, unreachable as never, journal, unreachable as never, clock,
  );
  const copyRefused = await removeCopy.execute({ userId, accountId: savings, transactionId: walletA.value });
  checkTrue("refused as source-owned", !copyRefused.ok && copyRefused.error instanceof SourceOwnedTransactionError);
  checkTrue("the Wallet row is still live", (await journal.findById(userId, walletA)) !== null);

  section("Undo mismatch fix never undoes a batch that touched a Wallet row");
  // A fix batch that removed a Wallet row (stand-in: a removal written straight to the journal).
  const fixBatch = newRequestId();
  await journal.softDeleteMany(userId, [walletA], now, { requestId: fixBatch });
  const undoFix = new UndoMismatchFix(journal, unreachable as never, clock);
  const fixRefused = await undoFix.execute({ userId, accountId: savings, requestId: fixBatch });
  checkTrue("refused as SOURCE_OWNED", !fixRefused.ok && fixRefused.error instanceof UndoRefusedError && fixRefused.error.reason === "SOURCE_OWNED");
  checkTrue("the message says the fix touched a Wallet record", !fixRefused.ok && fixRefused.error.message.startsWith("This fix touched a record synced from Wallet."));
  checkTrue("the Wallet row stays as the sync left it (still removed)", (await journal.findById(userId, walletA)) === null);

  client.close();
  done();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

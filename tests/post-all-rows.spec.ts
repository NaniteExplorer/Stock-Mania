/**
 * "Add all N rows" (2026-12-12g), end to end against a real libSQL file.
 *
 * Synthetic statements only. Asserts that every unreviewed row posts, that
 * "Looks familiar" rows stay held, that own-account transfers park in Transfers
 * in Transit (never Income/Expense), that the account lands on the printed
 * closing balance, that a second run posts nothing, that a chart whose
 * Uncategorised account was closed still posts, and that a statement whose
 * running balance breaks is refused.
 */

import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import { users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { AccountCode, AccountId, SystemAccountCodes } from "@/domain/accounts";
import {
  DrizzleAccountRepository,
  DrizzleBalanceQuery,
  DrizzleCategoryRuleRepository,
  DrizzleImportRepository,
  DrizzleSelfPayeeQuery,
  DrizzleTransactionRepository,
} from "@/infra/repositories";
import { OpenAccount, RecordTransaction, SeedChartOfAccounts } from "@/app/ledger.usecases";
import {
  OpenCashAccount,
  PostAllRows,
  PostImportBatch,
  SeedCategoryRules,
  SmartReviewImport,
  StageStatementImport,
} from "@/app/banking.usecases";
import { checkBalanceContinuity, parseDelimitedText, parseStatementRows, toBankingStatement } from "@/infra/statements";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/post-all-rows.db";

/* Opening 1,00,000.00; printed closing 1,47,300.00. */
const STATEMENT = `Date,Narration,Withdrawal (Dr),Deposit (Cr),Closing Balance
01/04/2026,SALARY CREDIT APR ACME LTD,,50000.00,150000.00
03/04/2026,UPI-SWIGGY ORDER DINNER,500.00,,149500.00
05/04/2026,UPI/P2A/111/TEST USER/self transfer/Other Bank,2000.00,,147500.00
07/04/2026,QQZX VENDOR 77,300.00,,147200.00
09/04/2026,QQZX REFUND 88,,100.00,147300.00`;

const BROKEN = `Date,Narration,Withdrawal (Dr),Deposit (Cr),Closing Balance
01/04/2026,QQZX ONE,100.00,,900.00
02/04/2026,QQZX TWO,100.00,,700.00`;

async function main() {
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
      if (statement.trim()) await client.execute(statement.trim());
    }
  }

  // Every round trip to libSQL is counted (12h budget). Statements run inside
  // one transaction go through the transaction object and count once, via
  // `transaction` — which is the point: one commit, not one per row.
  let dbCalls = 0;
  for (const method of ["execute", "batch", "transaction"] as const) {
    const original = (client[method] as (...args: unknown[]) => unknown).bind(client);
    (client as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
      dbCalls += 1;
      return original(...args);
    };
  }

  const now = new Date("2026-06-01T10:00:00Z");
  const clock = new FixedClock(now);
  const accountRepo = new DrizzleAccountRepository(db);
  const txnRepo = new DrizzleTransactionRepository(db);
  const balances = new DrizzleBalanceQuery(db);
  const importRepo = new DrizzleImportRepository(db);
  const ruleRepo = new DrizzleCategoryRuleRepository(db);
  const selfPayees = new DrizzleSelfPayeeQuery(db);
  const record = new RecordTransaction(accountRepo, txnRepo);
  const openCash = new OpenCashAccount(accountRepo, new OpenAccount(accountRepo, txnRepo, clock));
  const stage = new StageStatementImport(accountRepo, txnRepo, importRepo, ruleRepo, selfPayees);
  const postAll = new PostAllRows(
    importRepo,
    accountRepo,
    new SeedChartOfAccounts(accountRepo),
    new SmartReviewImport(importRepo, accountRepo, ruleRepo, selfPayees),
    new PostImportBatch(importRepo, accountRepo, record, clock, balances),
  );
  const endOfApril = CalendarDate.parse("2026-04-30");

  async function newUser(id: string) {
    const userId = UserId.from(id);
    await db.insert(users).values({
      id: userId.value,
      name: "Test",
      email: `${id}@example.com`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await new SeedChartOfAccounts(accountRepo).execute({ userId });
    await new SeedCategoryRules(accountRepo, ruleRepo).execute({ userId });
    const opened = await openCash.execute({
      userId,
      name: "Test Savings",
      subtype: "BANK",
      openingBalance: Money.fromRupees("100000"),
      openingBalanceOn: CalendarDate.parse("2026-03-31"),
    });
    if (!opened.ok) throw new Error("account setup failed");
    return { userId, accountId: opened.value.accountId };
  }

  const stageCsv = async (userId: UserId, accountId: AccountId, csv: string, name: string) => {
    const staged = await stage.execute({
      userId,
      accountId,
      fileName: name,
      fileHash: `sha256-${name}`,
      statement: toBankingStatement(parseStatementRows(parseDelimitedText(csv))),
    });
    if (!staged.ok) throw new Error(`staging ${name} failed: ${staged.error.message}`);
    return staged.value.batchId;
  };

  /* ── The main path ───────────────────────────────────────────────── */

  section("add all rows posts every unreviewed row");
  const a = await newUser("user_post_all_a");
  const uncategorisedExpense = (await accountRepo.findByCode(a.userId, AccountCode.parse(SystemAccountCodes.uncategorizedExpense)))!;
  const transit = (await accountRepo.findByCode(a.userId, AccountCode.parse(SystemAccountCodes.transfersInTransit)))!;

  // Already in the ledger: the Swiggy row should come back as "Looks familiar".
  await record.execute({
    userId: a.userId,
    fromAccountId: a.accountId,
    toAccountId: uncategorisedExpense.id,
    amount: Money.fromRupees("500"),
    postedOn: CalendarDate.parse("2026-04-03"),
    narration: "UPI-SWIGGY ORDER DINNER",
    source: "MANUAL",
  });

  const batchId = await stageCsv(a.userId, a.accountId, STATEMENT, "post-all-a.csv");
  const staged = await importRepo.listRows(a.userId, batchId);
  check("five rows staged", staged.length, 5);
  check("one row looks familiar", staged.filter((row) => row.status === "MATCHED").length, 1);

  const first = await postAll.execute({ userId: a.userId, batchId, decision: "CONFIRM" });
  checkTrue("add all succeeds", first.ok);
  if (!first.ok) throw new Error(first.error.message);
  check("every PARSED row posted", first.value.posted, 4);
  check("the familiar row is held", first.value.held, 1);
  check("the self transfer is parked", first.value.parked, 1);

  const after = await importRepo.listRows(a.userId, batchId);
  check("the MATCHED row is still MATCHED", after.filter((row) => row.status === "MATCHED").length, 1);
  check("no row is left PARSED", after.filter((row) => row.status === "PARSED").length, 0);
  const selfRow = after.find((row) => row.description.includes("self transfer"))!;
  check("the self transfer went to Transfers in Transit", selfRow.proposedAccountId?.value, transit.id.value);
  check(
    "transit holds exactly the transfer",
    (await balances.balanceOf(a.userId, transit.id, endOfApril)).toDecimalString(),
    "2000.00",
  );
  check(
    "the account equals the printed closing balance",
    (await balances.balanceOf(a.userId, a.accountId, endOfApril)).toDecimalString(),
    "147300.00",
  );

  section("idempotent");
  const second = await postAll.execute({ userId: a.userId, batchId, decision: "CONFIRM" });
  check("a second run posts nothing", second.ok && second.value.posted, 0);
  check(
    "and the balance does not move",
    (await balances.balanceOf(a.userId, a.accountId, endOfApril)).toDecimalString(),
    "147300.00",
  );

  section("refusals");
  const unconfirmed = await postAll.execute({
    userId: a.userId,
    batchId,
    decision: "NOPE" as unknown as "CONFIRM",
  });
  checkTrue("no explicit confirm, no post", !unconfirmed.ok);
  const otherUser = await newUser("user_post_all_other");
  const foreign = await postAll.execute({ userId: otherUser.userId, batchId, decision: "CONFIRM" });
  checkTrue("another user's batch is not found", !foreign.ok);

  const brokenBatch = await stageCsv(otherUser.userId, otherUser.accountId, BROKEN, "post-all-broken.csv");
  const broken = await postAll.execute({ userId: otherUser.userId, batchId: brokenBatch, decision: "CONFIRM" });
  checkTrue("a statement whose balance breaks is refused", !broken.ok);
  checkTrue(
    "with a plain message",
    !broken.ok && broken.error.message.includes("running balance breaks"),
  );
  check(
    "and nothing was posted",
    (await importRepo.listRows(otherUser.userId, brokenBatch, { statuses: ["PARSED"] })).length,
    2,
  );

  /* ── A chart missing its Uncategorised accounts ──────────────────── */

  section("missing Uncategorised accounts are restored and used");
  const b = await newUser("user_post_all_b");
  for (const code of [SystemAccountCodes.uncategorizedExpense, SystemAccountCodes.uncategorizedIncome]) {
    const account = (await accountRepo.findByCode(b.userId, AccountCode.parse(code)))!;
    await accountRepo.softDelete(b.userId, account.id, now);
  }
  const bBatch = await stageCsv(b.userId, b.accountId, STATEMENT, "post-all-b.csv");
  const bResult = await postAll.execute({ userId: b.userId, batchId: bBatch, decision: "CONFIRM" });
  check("every row posts", bResult.ok && bResult.value.posted, 5);
  checkTrue("some went to Uncategorised", bResult.ok && bResult.value.uncategorised >= 1);
  check(
    "and the balance is the printed closing",
    (await balances.balanceOf(b.userId, b.accountId, endOfApril)).toDecimalString(),
    "147300.00",
  );
  const reopened = await accountRepo.findByCode(b.userId, AccountCode.parse(SystemAccountCodes.uncategorizedExpense));
  checkTrue("Uncategorised is back", reopened !== null && !reopened.isClosed);

  /* ── 437 vs 438 ──────────────────────────────────────────────────── */

  section("continuity counts the first row when given the opening");
  const parsed = parseStatementRows(parseDelimitedText(STATEMENT));
  check("without an opening the first row is not checked", checkBalanceContinuity(parsed.rows).checked, 4);
  check(
    "with the opening every row is checked",
    checkBalanceContinuity(parsed.rows, Money.fromRupees("100000")).checked,
    parsed.rows.length,
  );

  /* ── 450 rows: speed, call budget, amounts (12h) ────────────────── */

  section("450 rows post in a bounded number of database calls");
  const big = await newUser("user_post_all_big");
  const words = ["UPI-SWIGGY ORDER", "QQZX VENDOR", "NEFT SALARY ACME", "UPI/P2A/self transfer/Other Bank", "ATM WDL", "POS AMAZON"];
  const bigLines = ["Date,Narration,Withdrawal (Dr),Deposit (Cr),Closing Balance"];
  let paise = 100000n * 100n;
  for (let i = 0; i < 450; i++) {
    const day = new Date(Date.UTC(2026, 3, 1) + Math.floor(i / 3) * 86_400_000);
    const date = `${String(day.getUTCDate()).padStart(2, "0")}/${String(day.getUTCMonth() + 1).padStart(2, "0")}/${day.getUTCFullYear()}`;
    const credit = i % 7 === 0;
    const amount = BigInt(credit ? 90000 + (i % 50) * 101 : 10000 + (i % 37) * 37);
    paise += credit ? amount : -amount;
    const rupees = (value: bigint) => `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;
    bigLines.push(`${date},${words[i % words.length]} ${i},${credit ? "" : rupees(amount)},${credit ? rupees(amount) : ""},${rupees(paise)}`);
  }
  const printedClosing = `${paise / 100n}.${String(paise % 100n).padStart(2, "0")}`;
  const bigBatch = await stageCsv(big.userId, big.accountId, bigLines.join("\n"), "post-all-big.csv");
  const bigStaged = await importRepo.listRows(big.userId, bigBatch);
  check("450 rows staged", bigStaged.length, 450);
  const stagedAmounts = new Map(bigStaged.map((row) => [row.id, `${row.direction} ${row.amount.toDecimalString()}`]));

  const callsBefore = dbCalls;
  const startedAt = performance.now();
  const bigResult = await postAll.execute({ userId: big.userId, batchId: bigBatch, decision: "CONFIRM" });
  const elapsed = performance.now() - startedAt;
  const calls = dbCalls - callsBefore;
  console.log(`  PostAllRows, 450 rows: ${elapsed.toFixed(0)} ms, ${calls} db calls`);
  checkTrue("add all succeeds", bigResult.ok);
  check("all 450 posted", bigResult.ok && bigResult.value.posted, 450);
  checkTrue(`at most 50 database calls (was ~3,600; got ${calls})`, calls <= 50);
  check(
    "the account equals the printed closing balance",
    (await balances.balanceOf(big.userId, big.accountId, CalendarDate.parse("2026-12-31"))).toDecimalString(),
    printedClosing,
  );
  const bigAfter = await importRepo.listRows(big.userId, bigBatch);
  check("every row is linked to its transaction", bigAfter.filter((row) => row.matchedTransactionId).length, 450);
  let amountsKept = 0;
  for (const row of bigAfter) {
    const txn = await txnRepo.findById(big.userId, { value: row.matchedTransactionId! } as never);
    const leg = txn?.postings().find((posting) => posting.accountId.equals(big.accountId));
    const posted = leg ? `${leg.isDebit ? "CREDIT" : "DEBIT"} ${leg.amount.toDecimalString()}` : null;
    if (posted === stagedAmounts.get(row.id) && posted === `${row.direction} ${row.amount.toDecimalString()}`) amountsKept += 1;
  }
  check("every amount and direction is unchanged", amountsKept, 450);
  const bigAgain = await postAll.execute({ userId: big.userId, batchId: bigBatch, decision: "CONFIRM" });
  check("a second run posts nothing", bigAgain.ok && bigAgain.value.posted, 0);

  section("an undone batch is refused");
  const undoneBatch = await stageCsv(big.userId, big.accountId, STATEMENT, "post-all-undone.csv");
  await importRepo.setBatchOutcome(big.userId, undoneBatch, { status: "UNDONE" });
  const undone = await postAll.execute({ userId: big.userId, batchId: undoneBatch, decision: "CONFIRM" });
  checkTrue("refused", !undone.ok && undone.error.message.includes("undone"));
  check(
    "and nothing was posted",
    (await importRepo.listRows(big.userId, undoneBatch, { statuses: ["PARSED", "MATCHED"] })).length,
    (await importRepo.listRows(big.userId, undoneBatch)).length,
  );

  /* ── Duplicates are per account (12h decision) ───────────────────── */

  section("a match in another account never holds a row");
  const c = await newUser("user_post_all_cross");
  const zeta = await openCash.execute({
    userId: c.userId,
    name: "Zeta Bank",
    subtype: "BANK",
    openingBalance: Money.fromRupees("50000"),
    openingBalanceOn: CalendarDate.parse("2026-03-31"),
  });
  if (!zeta.ok) throw new Error("second account setup failed");
  const zetaId = zeta.value.accountId;
  const SENT = `Date,Narration,Withdrawal (Dr),Deposit (Cr),Closing Balance
05/04/2026,NEFT self transfer to Zeta Bank,2000.00,,98000.00`;
  const RECEIVED = `Date,Narration,Withdrawal (Dr),Deposit (Cr),Closing Balance
05/04/2026,NEFT self transfer from Test Savings,,2000.00,52000.00`;
  const sentBatch = await stageCsv(c.userId, c.accountId, SENT, "cross-sent.csv");
  const sent = await postAll.execute({ userId: c.userId, batchId: sentBatch, decision: "CONFIRM" });
  check("the sending side posts", sent.ok && sent.value.posted, 1);
  const sentRow = (await importRepo.listRows(c.userId, sentBatch))[0];
  // Bank accounts are independent (2026-12-12): the other side is the transit
  // holding, never Zeta Bank itself, so Zeta stays empty until its own import.
  const cTransit = (await accountRepo.findByCode(c.userId, AccountCode.parse(SystemAccountCodes.transfersInTransit)))!;
  check("and parks it in Transfers in Transit, not Zeta Bank", sentRow.proposedAccountId?.value, cTransit.id.value);

  const receivedBatch = await stageCsv(c.userId, zetaId, RECEIVED, "cross-received.csv");
  const receivedRows = await importRepo.listRows(c.userId, receivedBatch);
  check("the receiving side is not held as familiar", receivedRows.filter((row) => row.status === "MATCHED").length, 0);
  const received = await postAll.execute({ userId: c.userId, batchId: receivedBatch, decision: "CONFIRM" });
  check("the receiving side posts its own row", received.ok && received.value.posted, 1);
  check("nothing held", received.ok && received.value.held, 0);

  section("a match in the same account still holds a row");
  const again = await stage.execute({
    userId: c.userId,
    accountId: zetaId,
    fileName: "cross-received-again.csv",
    fileHash: "sha256-cross-received-again",
    statement: toBankingStatement(parseStatementRows(parseDelimitedText(RECEIVED))),
  });
  if (!again.ok) throw new Error(again.error.message);
  check(
    "re-importing into the same account holds the row",
    (await importRepo.listRows(c.userId, again.value.batchId)).filter((row) => row.status === "MATCHED").length,
    1,
  );
  const againPosted = await postAll.execute({ userId: c.userId, batchId: again.value.batchId, decision: "CONFIRM" });
  check("and adds nothing", againPosted.ok && againPosted.value.posted, 0);
  const sentAgain = await stage.execute({
    userId: c.userId,
    accountId: c.accountId,
    fileName: "cross-sent-again.csv",
    fileHash: "sha256-cross-sent-again",
    statement: toBankingStatement(parseStatementRows(parseDelimitedText(SENT))),
  });
  if (!sentAgain.ok) throw new Error(sentAgain.error.message);
  const sentAgainPosted = await postAll.execute({ userId: c.userId, batchId: sentAgain.value.batchId, decision: "CONFIRM" });
  check("re-importing the sending side adds nothing either", sentAgainPosted.ok && sentAgainPosted.value.posted, 0);

  client.close();
  done();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

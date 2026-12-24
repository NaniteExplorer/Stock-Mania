/**
 * Wallet sync end to end against a scratch libSQL file (QA, wallet-sync.md step 7).
 *
 * Every migration (0028 included) is applied to ./tmp/wallet-sync-integration.db,
 * a synthetic user and accounts are seeded, and SyncWallet runs through the REAL
 * repositories, StageStatementImport, PostAllRows and PostPullSource with a fake
 * WalletApi (no network, no env token). Synthetic data only.
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import { users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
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
  PostPullSource,
  SeedCategoryRules,
  SmartReviewImport,
  StageStatementImport,
} from "@/app/banking.usecases";
import {
  ConnectWallet,
  SetWalletMapping,
  SyncWallet,
  type WalletApiPort,
  type WalletSyncDeps,
} from "@/app/wallet-sync.usecases";
import { DrizzleWalletLinkStore, PersonalTokenProvider, SecretBoxWalletTokens } from "@/infra/wallet/wallet-link-store";
import { walletSource } from "@/infra/statement-readers/wallet-source";
import { DrizzleWalletTrackedRecords } from "@/infra/wallet/tracked-records";
import type { WalletAccount, WalletRecord } from "@/domain/wallet-sync";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/wallet-sync-integration.db";
const TOKEN = "synthetic-wallet-token-Zz9Yy8Xx7";
const APP_SECRET = "synthetic-app-secret-for-tests-only-0123456789";

const acct = (id: string, name: string, initial: string, current: string): WalletAccount => ({
  id, name, accountType: "CurrentAccount", archived: false, currencyCode: "INR",
  initial, currentBalance: current, creditBalance: null, balanceMode: null,
});
const rec = (id: string, accountId: string, amount: string, note: string, category: string | null, day: string, updatedAt = "2026-05-20T00:00:00Z", transfer: WalletRecord["transfer"] = null): WalletRecord => ({
  id, accountId, note, amount, currencyCode: "INR", recordDate: `${day}T06:00:00Z`,
  recordType: amount.startsWith("-") ? "expense" : "income", categoryName: category, updatedAt, transfer,
});

class FakeWallet implements WalletApiPort {
  accounts: WalletAccount[] = [];
  records: WalletRecord[] = [];
  rev = "r1";
  calls: { from: Date; to: Date }[] = [];
  async listAccounts() { return { accounts: this.accounts, rev: this.rev }; }
  async listRecords(range: { from: Date; to: Date }) {
    this.calls.push(range);
    return { records: this.records, rev: this.rev };
  }
}

const idOf = (value: unknown): string =>
  typeof value === "string" ? value : (value as { value: string }).value;

async function main() {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    try { rmSync(DB_FILE + suffix); } catch { /* not there */ }
  }
  const client = createClient({ url: "file:" + DB_FILE });
  const db = drizzle(client, { schema }) as unknown as Database;
  const dir = "./src/infra/db/migrations";
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    for (const statement of readFileSync(`${dir}/${file}`, "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await client.execute(statement.trim());
    }
  }
  section("migrations");
  checkTrue("0028 is among the applied migrations", files.some((f) => f.startsWith("0028_")));
  const tables = await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'wallet_%' ORDER BY name");
  check("wallet tables exist", tables.rows.map((r) => r.name).join(","), "wallet_account_map,wallet_links");

  const userId = UserId.from("user_wallet_qa_1");
  const now = new Date("2026-06-01T10:00:00Z");
  await db.insert(users).values({ id: userId.value, name: "QA", email: "wallet-qa@example.com", emailVerified: true, createdAt: now, updatedAt: now });
  const clock = new FixedClock(now);

  const accounts = new DrizzleAccountRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  const balances = new DrizzleBalanceQuery(db);
  const imports = new DrizzleImportRepository(db);
  const rules = new DrizzleCategoryRuleRepository(db);
  const selfPayees = new DrizzleSelfPayeeQuery(db);
  const record = new RecordTransaction(accounts, journal);
  await new SeedChartOfAccounts(accounts).execute({ userId });
  await new SeedCategoryRules(accounts, rules).execute({ userId });
  const openCash = new OpenCashAccount(accounts, new OpenAccount(accounts, journal, clock));
  const bank = await openCash.execute({ userId, name: "QA Bank", subtype: "BANK", institution: "QA Bank" });
  const cash = await openCash.execute({ userId, name: "QA Cash", subtype: "CASH" });
  if (!bank.ok || !cash.ok) throw new Error("could not open accounts");
  const bankId = idOf(bank.value.accountId);
  const cashId = idOf(cash.value.accountId);

  const store = new DrizzleWalletLinkStore(db);
  const box = new SecretBoxWalletTokens(APP_SECRET);
  const personalToken = new PersonalTokenProvider(store, box);
  const fake = new FakeWallet();
  const seenTokens: string[] = [];
  const deps: WalletSyncDeps = {
    store,
    credentials: () => personalToken,
    personalToken,
    api: (tokens) => ({
      listAccounts: async () => { seenTokens.push(await tokens()); return fake.listAccounts(); },
      listRecords: async (range) => { seenTokens.push(await tokens()); return fake.listRecords(range); },
    }),
    source: walletSource,
    entries: journal,
    pipeline: new PostPullSource(
      journal,
      new StageStatementImport(accounts, journal, imports, rules, selfPayees, undefined, undefined, balances),
      new PostAllRows(imports, accounts, new SeedChartOfAccounts(accounts), new SmartReviewImport(imports, accounts, rules, selfPayees), new PostImportBatch(imports, accounts, record, clock, balances)),
      clock,
    ),
    ledger: {
      openingAccountId: async (u) => (await accounts.findByCode(u, AccountCode.parse(SystemAccountCodes.openingBalances)))?.id.value ?? null,
      mappableAccounts: async () => [
        { id: bankId, name: "QA Bank", kind: "BANK", currency: "INR", liability: false },
        { id: cashId, name: "QA Cash", kind: "CASH", currency: "INR", liability: false },
      ],
      balanceMinor: async (u, id) => (await balances.balanceOf(u, AccountId.from(id), CalendarDate.parse("2026-06-01"))).minor,
    },
    clock,
  };

  fake.accounts = [acct("wa-bank", "Wallet Bank", "1000.00", "0"), acct("wa-cash", "Wallet Cash", "0", "0"), acct("wa-other", "Unmapped", "0", "0")];
  fake.records = [
    rec("r-swiggy", "wa-bank", "-250.00", "Swiggy dinner", "Food & Drinks", "2026-05-02"),
    rec("r-salary", "wa-bank", "5000.00", "Salary", "Wage, invoices", "2026-05-01"),
    rec("r-mystery", "wa-bank", "-77.00", "zzqx", null, "2026-05-03"),
    // Transfer bank → cash, both mapped.
    rec("t1-out", "wa-bank", "-300.00", "ATM", null, "2026-05-04", undefined, { transferId: "T1", mirrorRecordId: "t1-in", mirrorAccountId: "wa-cash" }),
    rec("t1-in", "wa-cash", "300.00", "ATM", null, "2026-05-04", undefined, { transferId: "T1", mirrorRecordId: "t1-out", mirrorAccountId: "wa-bank" }),
    // Transfer bank → unmapped account.
    rec("t2-out", "wa-bank", "-400.00", "To other", null, "2026-05-05", undefined, { transferId: "T2", mirrorRecordId: "t2-in", mirrorAccountId: "wa-other" }),
    rec("t2-in", "wa-other", "400.00", "To other", null, "2026-05-05", undefined, { transferId: "T2", mirrorRecordId: "t2-out", mirrorAccountId: "wa-bank" }),
    // Card-bill transfer to an unmapped Wallet card: keyword "credit card payment" must not claim it.
    rec("t3-out", "wa-bank", "-900.00", "Credit card payment", null, "2026-05-06", undefined, { transferId: "T3", mirrorRecordId: "t3-in", mirrorAccountId: "wa-other" }),
    rec("t3-in", "wa-other", "900.00", "Credit card payment", null, "2026-05-06", undefined, { transferId: "T3", mirrorRecordId: "t3-out", mirrorAccountId: "wa-bank" }),
  ];

  section("connect + map");
  const connected = await new ConnectWallet(deps).execute({ userId, token: TOKEN });
  check("connect ok", connected.ok, true);
  const raw = await client.execute("SELECT sealed_token, link_id FROM wallet_links");
  checkTrue("token stored sealed, not plain", !String(raw.rows[0].sealed_token).includes(TOKEN));
  check("interval defaults to 24h", Number((await client.execute("SELECT interval_hours FROM wallet_links")).rows[0].interval_hours), 24);
  const setMap = new SetWalletMapping(deps);
  check("map bank", (await setMap.execute({ userId, walletAccountId: "wa-bank", koshAccountId: bankId })).ok, true);
  check("map cash", (await setMap.execute({ userId, walletAccountId: "wa-cash", koshAccountId: cashId })).ok, true);
  check("same Kosh account twice refused", (await setMap.execute({ userId, walletAccountId: "wa-other", koshAccountId: bankId })).ok, false);

  const sync = new SyncWallet(deps);
  const live = async () => (await client.execute(
    "SELECT id, external_id FROM transactions WHERE user_id = ? AND deleted_at IS NULL AND external_id LIKE 'wallet%' ORDER BY external_id",
    [userId.value],
  )).rows.map((r) => ({ id: String(r.id), ext: String(r.external_id) }));

  section("first sync");
  const first = await sync.execute({ userId, force: false });
  check("first sync done", first.status, "done");
  if (first.status === "done") {
    console.log("    result:", JSON.stringify({ ...first.result, accounts: undefined }));
    check("first sync ok", first.result.ok, true);
    check("held 0", first.result.held, 0);
    check("parked counts both unlinked transfers (t2, t3)", first.result.parked, 2);
  }
  checkTrue("explicit date range passed", fake.calls.length === 1 && fake.calls[0].from.getTime() === 0 && fake.calls[0].to > now);
  const afterFirst = await live();
  console.log("    live:", afterFirst.map((r) => r.ext).join(", "));
  check("live wallet transactions", afterFirst.map((r) => r.ext).join(","),
    "wallet-opening:wa-bank,wallet:r-mystery,wallet:r-salary,wallet:r-swiggy,wallet:t1-out,wallet:t2-out,wallet:t3-out");
  const legs = async (ext: string) => (await client.execute(
    `SELECT a.code AS code, p.amount_minor AS amt FROM postings p JOIN transactions t ON t.id = p.transaction_id
       JOIN ledger_accounts a ON a.id = p.account_id WHERE t.external_id = ? AND t.deleted_at IS NULL AND p.deleted_at IS NULL ORDER BY a.code`,
    [ext],
  )).rows.map((r) => `${r.code}`);
  const t1 = await legs("wallet:t1-out");
  console.log("    t1 legs:", t1.join(" | "));
  check("mapped↔mapped transfer has exactly 2 legs", t1.length, 2);
  const t2 = await legs("wallet:t2-out");
  console.log("    t2 legs:", t2.join(" | "));
  checkTrue("unmapped transfer parks in Transfers in Transit", t2.some((c) => c === SystemAccountCodes.transfersInTransit));
  const t3 = await legs("wallet:t3-out");
  console.log("    t3 legs:", t3.join(" | "));
  checkTrue("card-bill transfer to unmapped card parks in transit, not a liability",
    t3.some((c) => c === SystemAccountCodes.transfersInTransit) && !t3.some((c) => c.startsWith("Liabilities:")));
  const sw = await legs("wallet:r-swiggy");
  console.log("    swiggy legs:", sw.join(" | "));
  checkTrue("swiggy categorised by keyword (not Uncategorised)", sw.some((c) => /Food|Dining|Eating/i.test(c)));
  const op = await legs("wallet-opening:wa-bank");
  checkTrue("opening against Equity:Opening Balances", op.includes(SystemAccountCodes.openingBalances));

  section("second sync (no change)");
  const second = await sync.execute({ userId, force: false });
  checkTrue("rev unchanged → skipped", second.status === "done" && second.result.skippedNoChange);
  const forced = await sync.execute({ userId, force: true });
  checkTrue("forced sync creates nothing new", forced.status === "done" && forced.result.created === 0 && forced.result.replaced === 0 && forced.result.removed === 0);
  check("live set unchanged", (await live()).map((r) => r.id).join(","), afterFirst.map((r) => r.id).join(","));

  section("edit");
  fake.records = fake.records.map((r) => (r.id === "r-swiggy" ? { ...r, amount: "-275.00", updatedAt: "2026-05-25T00:00:00Z" } : r));
  fake.rev = "r2";
  const oldSwiggy = afterFirst.find((r) => r.ext === "wallet:r-swiggy")!.id;
  const edited = await sync.execute({ userId, force: false });
  checkTrue("edit → 1 replaced", edited.status === "done" && edited.result.replaced === 1 && edited.result.ok);
  const afterEdit = await live();
  const newSwiggy = afterEdit.find((r) => r.ext === "wallet:r-swiggy");
  checkTrue("new swiggy transaction id", !!newSwiggy && newSwiggy.id !== oldSwiggy);
  const oldRow = (await client.execute("SELECT deleted_at FROM transactions WHERE id = ?", [oldSwiggy])).rows[0];
  checkTrue("old swiggy tombstoned", oldRow.deleted_at !== null);
  const amt = (await client.execute("SELECT MAX(ABS(amount_minor)) AS m FROM postings WHERE transaction_id = ? AND deleted_at IS NULL", [newSwiggy!.id])).rows[0].m;
  check("new amount 27500", Number(amt), 27500);

  section("delete");
  fake.records = fake.records.filter((r) => r.id !== "r-mystery");
  fake.rev = "r3";
  const mysteryId = afterEdit.find((r) => r.ext === "wallet:r-mystery")!.id;
  const deleted = await sync.execute({ userId, force: false });
  checkTrue("delete → 1 removed", deleted.status === "done" && deleted.result.removed === 1);
  checkTrue("mystery no longer live", !(await live()).some((r) => r.ext === "wallet:r-mystery"));
  const livePostings = (await client.execute("SELECT COUNT(*) AS n FROM postings WHERE transaction_id = ? AND deleted_at IS NULL", [mysteryId])).rows[0].n;
  check("its postings tombstoned", Number(livePostings), 0);
  const removedEvents = (await client.execute("SELECT COUNT(*) AS n FROM ledger_events WHERE event_type = 'TransactionRemoved' AND aggregate_id IN (?, ?)", [mysteryId, oldSwiggy])).rows[0].n;
  check("TransactionRemoved events for edit + delete", Number(removedEvents), 2);

  section("partial failure holds the revision; re-runs stay idempotent (wallet-sync-partial-retry)");
  {
    const realTracked = new DrizzleWalletTrackedRecords(db);
    let trackedFails = true;
    deps.tracked = {
      isEmpty: (u) => realTracked.isEmpty(u),
      replace: async (u, ids, records, at) => {
        await realTracked.replace(u, ids, records, at);
        if (trackedFails) throw new Error("synthetic tracked save failure");
      },
    };
    fake.accounts = [...fake.accounts, { ...acct("wa-ins", "Wallet Insurance", "0", "0"), accountType: "Insurance" }];
    fake.records = [...fake.records, rec("ins-1", "wa-ins", "-1200.00", "Premium", null, "2026-05-07")];
    fake.rev = "r4";
    const lastRev = async () => String((await client.execute("SELECT last_rev FROM wallet_links")).rows[0].last_rev);
    const count = async (sqlText: string) => Number((await client.execute(sqlText, [userId.value])).rows[0].n);
    const liveTxns = () => count("SELECT COUNT(*) AS n FROM transactions WHERE user_id = ? AND deleted_at IS NULL");
    const stagedRows = () => count("SELECT COUNT(*) AS n FROM import_rows WHERE user_id = ? AND deleted_at IS NULL");
    const trackedRows = () => count("SELECT COUNT(*) AS n FROM insurance_wallet_records WHERE user_id = ? AND deleted_at IS NULL");

    const held1 = await sync.execute({ userId, force: false });
    checkTrue("tracked failure → retry attempt 1", held1.status === "done" && held1.result.retry?.attempts === 1 && held1.result.retry.gaveUp === false);
    check("lastRev not advanced", await lastRev(), "r3");
    const txns = await liveTxns();
    const staged = await stagedRows();
    const tracked = await trackedRows();
    check("tracked records written once", tracked, 1);

    const held2 = await sync.execute({ userId, force: false });
    checkTrue("same rev is not skipped while held", held2.status === "done" && !held2.result.skippedNoChange && held2.result.retry?.attempts === 2);
    check("no duplicate ledger entries on re-run", await liveTxns(), txns);
    check("no duplicate staged import rows on re-run", await stagedRows(), staged);
    check("no duplicate insurance_wallet_records on re-run", await trackedRows(), tracked);

    trackedFails = false;
    const healed = await sync.execute({ userId, force: false });
    checkTrue("successful retry clears retry state", healed.status === "done" && !healed.result.retry && healed.result.ok);
    check("lastRev advanced after success", await lastRev(), "r4");
    check("still no duplicate ledger entries", await liveTxns(), txns);
    check("still no duplicate insurance_wallet_records", await trackedRows(), tracked);
    deps.tracked = undefined;
  }

  section("token hygiene");
  checkTrue("fake API got the token through the provider", seenTokens.length > 0 && seenTokens.every((t) => t === TOKEN));
  const dumps = [
    "SELECT COALESCE(last_result,'') AS v FROM wallet_links",
    "SELECT COALESCE(before_json,'') || COALESCE(after_json,'') AS v FROM audit_events",
    "SELECT payload_json AS v FROM ledger_events",
    "SELECT COALESCE(parsed_json,'') AS v FROM import_rows",
  ];
  let leaked = false;
  for (const q of dumps) for (const r of (await client.execute(q)).rows) if (String(r.v).includes(TOKEN)) leaked = true;
  check("token absent from results/audit/events/import rows", leaked, false);

  section("rollback 0028");
  const down = readFileSync("./src/infra/db/migrations/rollback/" + readdirSync("./src/infra/db/migrations/rollback").find((f) => f.startsWith("0028_"))!, "utf8");
  for (const s of down.split(";").map((x) => x.trim()).filter(Boolean)) await client.execute(s);
  const left = await client.execute("SELECT name FROM sqlite_master WHERE name LIKE 'wallet_%'");
  check("rollback leaves no wallet tables/indexes", left.rows.length, 0);
  const txCount = (await client.execute("SELECT COUNT(*) AS n FROM transactions")).rows[0].n;
  checkTrue("ledger intact after rollback", Number(txCount) > 0);

  client.close();
  done();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

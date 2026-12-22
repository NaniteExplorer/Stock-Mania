/**
 * Wallet → deposit payments, NPS tier split, dated rate history.
 * Plan: _architecture/requirements/deposit-wallet-sync.md.
 *
 * Wallet transfers are simulated as ledger transfers carrying a `wallet:` external id —
 * exactly what the Wallet sync pipeline posts for a Wallet account linked to a deposit.
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import { users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { Percentage, Rate } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { AccountId } from "@/domain/accounts";
import { PublicProvidentFund } from "@/domain/deposits";
import { planWalletDepositPayments, type BridgeDeposit, type WalletDepositPayment } from "@/domain/deposit-wallet-bridge";
import { rateHistory, financialYearOf } from "@/domain/scheme-rate-history";
import { DrizzleAccountRepository, DrizzleBalanceQuery, DrizzleDepositEventRepository, DrizzleDepositRepository, DrizzleTransactionRepository } from "@/infra/repositories";
import { DrizzleDepositWalletBridgeStore } from "@/infra/deposit-wallet-bridge-store";
import { OpenAccount, RecordTransaction, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { DeleteSchemeContribution, ListDeposits, OpenDeposit, RecordSchemeContributions, SetAccountSchemeRate } from "@/app/lending.usecases";
import { LinkWalletDepositPayments, SetDepositSplit } from "@/app/deposit-wallet-bridge.usecases";
import { check, checkTrue, done, section } from "./harness";

const r = (v: string) => Money.fromRupees(v);
const on = (v: string) => CalendarDate.parse(v);

section("pure planner");
{
  const pay = (id: string, account: string, date: string, amount: string): WalletDepositPayment => ({
    transactionId: id, externalId: `wallet:${id}`, accountId: account, on: on(date), amount: r(amount), fromAccountId: "bank", fromIncome: false,
  });
  const ppf: BridgeDeposit = { accountId: "ppf", name: "PPF", kind: "PPF", ended: false, existing: [{ on: on("2026-03-02"), amount: r("1000"), manual: true, sipDueOn: null }] };
  const rd: BridgeDeposit = { accountId: "rd", name: "RD", kind: "RECURRING_DEPOSIT", ended: false, existing: [], instalment: r("1000"), freeInstalments: [2, 3] };
  const nps: BridgeDeposit = { accountId: "nps", name: "NPS", kind: "NPS", ended: false, existing: [], split: { toAccountId: "nps2", share: Percentage.of("25") } };
  const sipPpf: BridgeDeposit = { accountId: "sip", name: "SIP PPF", kind: "PPF", ended: false, existing: [{ on: on("2026-05-10"), amount: r("1000"), manual: false, sipDueOn: on("2026-05-10") }] };
  const actions = planWalletDepositPayments([ppf, rd, nps, sipPpf], [
    pay("a", "ppf", "2026-03-02", "1000"),
    pay("b", "ppf", "2026-04-28", "1000"),
    pay("c", "rd", "2026-02-27", "1000"),
    pay("d", "rd", "2026-01-28", "1000"),
    pay("e", "rd", "2026-03-30", "1500"),
    pay("f", "nps", "2026-02-17", "1000"),
    pay("g", "sip", "2026-05-12", "1000"),
    pay("h", "ppf", "2026-06-01", "-500"),
  ]);
  const of = (id: string) => actions.filter((a) => a.payment.transactionId === id);
  check("hand-entered twin is skipped, not doubled", of("a")[0]?.type, "SKIP");
  check("new PPF payment becomes a row", of("b")[0]?.type, "SCHEME_ROW");
  check("RD instalments numbered in date order (Jan gets 2)", (() => { const a = of("d")[0]; return a?.type === "RD_INSTALMENT" ? a.instalmentNo : null; })(), 2);
  check("… and Feb gets 3", (() => { const a = of("c")[0]; return a?.type === "RD_INSTALMENT" ? a.instalmentNo : null; })(), 3);
  check("RD amount not equal to the instalment is skipped", of("e")[0]?.type, "SKIP");
  const split = of("f").find((a) => a.type === "SPLIT");
  const row = of("f").find((a) => a.type === "SCHEME_ROW");
  check("NPS split: 25% to Tier II", split?.type === "SPLIT" ? split.amount.toDecimalString() : null, "250.00");
  check("NPS split: 75% stays in Tier I", row?.type === "SCHEME_ROW" ? row.amount.toDecimalString() : null, "750.00");
  check("SIP assumed paid this month is confirmed, not doubled", (() => { const a = of("g")[0]; return a?.type === "SCHEME_ROW" ? a.sipDueOn?.toISO() : null; })(), "2026-05-10");
  check("money taken out is not a payment", of("h")[0]?.type, "SKIP");
  check("a closed deposit takes nothing", planWalletDepositPayments([{ ...ppf, ended: true }], [pay("z", "ppf", "2026-07-01", "1000")])[0]?.type, "SKIP");
}

section("rate history (official > fallback, overrides win)");
{
  const years = rateHistory({ scheme: "PPF", openedOn: "2019-04-10", today: "2026-12-22", shared: new Map(), own: new Map([["2021-22", "7.0"]]), fallback: null });
  check("one row per FY since opening", years.length, 8);
  check("2019-20 official, month-weighted", `${years[0].percent}/${years[0].source}`, "7.925/OFFICIAL");
  check("account override wins", years.find((y) => y.financialYear === "2021-22")?.source, "ACCOUNT");
  const epf = rateHistory({ scheme: "EPF", openedOn: "2026-05-01", today: "2027-05-01", shared: new Map([["2026-27", "8.3"]]), own: new Map(), fallback: null });
  check("your shared rate beats the (missing) official one", `${epf[0].percent}/${epf[0].source}`, "8.3/SHARED");
  // Phase 2 step 2: an undeclared EPF year carries the last declared rate, flagged provisional.
  check("an undeclared year carries the last official rate, provisional", `${epf[1].percent}/${epf[1].source}/${epf[1].provisional}`, "8.25/OFFICIAL/true");
  check("FY of 31 Mar / 1 Apr", `${financialYearOf("2026-03-31")} ${financialYearOf("2026-04-01")}`, "2025-26 2026-27");
}

const DB_FILE = "./tmp/deposit-wallet-bridge.db";
async function main() {
  for (const suffix of ["", "-shm", "-wal"]) {
    try { rmSync(DB_FILE + suffix); } catch { /* none */ }
  }
  const client = createClient({ url: "file:" + DB_FILE });
  const db = drizzle(client, { schema }) as unknown as Database;
  const dir = "./src/infra/db/migrations";
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(`${dir}/${file}`, "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await client.execute(statement.trim());
    }
  }
  const userId = UserId.from("user_bridge");
  const now = new Date("2026-12-22T10:00:00Z");
  await db.insert(users).values({ id: userId.value, name: "T", email: "b@example.com", emailVerified: true, createdAt: now, updatedAt: now });
  const clock = new FixedClock(now);
  const accounts = new DrizzleAccountRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  const balances = new DrizzleBalanceQuery(db);
  const lending = new DrizzleDepositRepository(db);
  const events = new DrizzleDepositEventRepository(db);
  const record = new RecordTransaction(accounts, journal);
  const openAccount = new OpenAccount(accounts, journal, clock);
  const openDeposit = new OpenDeposit(openAccount, lending, record);
  const deps = [accounts, lending, lending, journal, record, clock] as const;
  const add = new RecordSchemeContributions(...deps);
  const store = new DrizzleDepositWalletBridgeStore(db);
  const link = new LinkWalletDepositPayments(accounts, lending, lending, events, store, add, new DeleteSchemeContribution(...deps), clock);
  const setSplit = new SetDepositSplit(accounts, lending, store);
  const setRate = new SetAccountSchemeRate(accounts, lending, clock);
  const list = new ListDeposits(accounts, lending, balances, events, lending);
  await new SeedChartOfAccounts(accounts).execute({ userId });
  const bank = await openAccount.execute({ userId, name: "AXIS", type: "ASSET", subtype: "BANK", openingBalance: r("500000"), openingBalanceOn: on("2020-01-01") });
  if (!bank.ok) throw new Error("bank");
  const bankId = bank.value.accountId;
  const bal = async (id: AccountId) => (await balances.balanceOf(userId, id, on("2026-12-22"))).toDecimalString();
  const position = async (id: AccountId) => {
    const listed = await list.execute({ userId, asOf: on("2026-12-22") });
    return listed.ok ? listed.value.positions.find((p) => p.deposit.account.id.equals(id)) : undefined;
  };
  let n = 0;
  const wallet = async (to: AccountId, date: string, amount: string) => {
    n += 1;
    const posted = await record.execute({ userId, fromAccountId: bankId, toAccountId: to, amount: r(amount), postedOn: on(date), narration: "Wallet transfer", externalId: `wallet:rec${n}`, fingerprint: `wallet-test-${n}` });
    if (!posted.ok) throw new Error(posted.error.message);
    return posted.value.transactionId.value;
  };

  const ppf = await openDeposit.execute({ userId, name: "AXIS PPF", kind: "PPF", openedOn: on("2025-10-01"), rate: Rate.annual("7.1") });
  const rd = await openDeposit.execute({ userId, name: "AXIS RD", kind: "RECURRING_DEPOSIT", openedOn: on("2026-01-01"), instalment: r("1000"), months: 24, rate: Rate.annual("6.7"), autoDebit: false });
  const nps1 = await openDeposit.execute({ userId, name: "NPS Tier I", kind: "NPS", openedOn: on("2026-01-01"), npsTier: "TIER_I" });
  const nps2 = await openDeposit.execute({ userId, name: "NPS Tier II", kind: "NPS", openedOn: on("2026-01-01"), npsTier: "TIER_II" });
  if (!ppf.ok || !rd.ok || !nps1.ok || !nps2.ok) throw new Error("open deposits");
  const ppfId = ppf.value.accountId, rdId = rd.value.accountId, t1 = nps1.value.accountId, t2 = nps2.value.accountId;

  section("sync links PPF, RD and NPS payments");
  checkTrue("Tier II deposit refused as split source", !(await setSplit.execute({ userId, accountId: t2, toAccountId: t1, percent: "20" })).ok);
  checkTrue("split 20% Tier I → Tier II saved", (await setSplit.execute({ userId, accountId: t1, toAccountId: t2, percent: "20" })).ok);
  const ppfTxn = await wallet(ppfId, "2026-01-28", "1000");
  await wallet(ppfId, "2026-03-02", "1000");
  await wallet(rdId, "2026-01-28", "1000");
  await wallet(rdId, "2026-02-27", "1000");
  const npsTxn = await wallet(t1, "2026-02-17", "1000");
  const first = await link.execute({ userId });
  check("linked: 2 PPF + 2 RD + 1 NPS", first.ok ? first.value.linked : null, 5);
  check("one Tier II split", first.ok ? first.value.split : null, 1);
  check("no problems", first.ok ? first.value.problems.join(" | ") : "err", "");
  const ppfPos = await position(ppfId);
  check("PPF invested = Wallet payments", ppfPos?.invested.toDecimalString(), "2000.00");
  checkTrue("PPF value includes interest at the official 7.1%", !!ppfPos && ppfPos.value.isGreaterThan(ppfPos.invested));
  check("RD invested = 2 paid instalments", (await position(rdId))?.invested.toDecimalString(), "2000.00");
  check("Tier I ledger keeps 80%", await bal(t1), "800.00");
  check("Tier II ledger gets 20%", await bal(t2), "200.00");
  check("Tier I invested 800", (await position(t1))?.invested.toDecimalString(), "800.00");
  check("Tier II invested 200", (await position(t2))?.invested.toDecimalString(), "200.00");
  check("bank paid only what Wallet moved", await bal(bankId), "495000.00");

  section("idempotent");
  const second = await link.execute({ userId });
  check("second run links nothing", second.ok ? `${second.value.linked}/${second.value.split}` : null, "0/0");
  check("Tier II not doubled", await bal(t2), "200.00");

  section("Wallet delete / edit");
  await client.execute({ sql: "UPDATE transactions SET deleted_at = ? WHERE id = ?", args: [Date.now(), ppfTxn] });
  check("deleted PPF payment no longer counts", (await position(ppfId))?.invested.toDecimalString(), "1000.00");
  await client.execute({ sql: "UPDATE transactions SET deleted_at = ? WHERE id = ?", args: [Date.now(), npsTxn] });
  const third = await link.execute({ userId });
  check("orphaned Tier II share reversed", third.ok ? third.value.unsplit : null, 1);
  check("Tier II back to zero", (await position(t2))?.invested.toDecimalString(), "0.00");
  check("Tier II ledger back to zero", await bal(t2), "0.00");

  section("hand-entered twin is not doubled");
  await add.execute({ userId, accountId: ppfId, requestKey: "manual-1", fromAccountId: bankId, drafts: [{ kind: "CONTRIBUTION", on: on("2026-04-28"), amount: r("1000"), employee: Money.zero(), employer: Money.zero(), voluntary: Money.zero(), npsScheme: null, units: null, nav: null, sipDueOn: null }] });
  await wallet(ppfId, "2026-04-28", "1000");
  const fourth = await link.execute({ userId });
  checkTrue("reported as entered twice", fourth.ok && fourth.value.problems.some((p) => /entered by hand/.test(p)));
  check("PPF counts it once", (await position(ppfId))?.invested.toDecimalString(), "2000.00");

  section("rates by year");
  const pos = await position(ppfId);
  const ppfDeposit = pos?.deposit as PublicProvidentFund;
  check("2025-26 uses the official 7.1 by default", ppfDeposit.rateFor("2025-26")?.percent.toFixed(2), "7.10");
  checkTrue("set 8% for 2025-26 on this account", (await setRate.execute({ userId, accountId: ppfId, financialYear: "2025-26", rate: Rate.annual("8") })).ok);
  check("override applies", ((await position(ppfId))?.deposit as PublicProvidentFund).rateFor("2025-26")?.percent.toFixed(2), "8.00");
  checkTrue("clear it", (await setRate.execute({ userId, accountId: ppfId, financialYear: "2025-26", rate: null })).ok);
  check("back to official", ((await position(ppfId))?.deposit as PublicProvidentFund).rateFor("2025-26")?.percent.toFixed(2), "7.10");
  checkTrue("year before opening refused", !(await setRate.execute({ userId, accountId: ppfId, financialYear: "2019-20", rate: Rate.annual("8") })).ok);
  checkTrue("RD refused (rate fixed at opening)", !(await setRate.execute({ userId, accountId: rdId, financialYear: "2026-27", rate: Rate.annual("8") })).ok);

  client.close();
  done();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

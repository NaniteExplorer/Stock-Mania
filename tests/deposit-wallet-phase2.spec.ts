/**
 * Deposits Phase 2 step 1 — Wallet as the source + actual interest.
 * Plan: _architecture/requirements/deposit-wallet-sync.md, "Phase 2".
 *
 * Wallet records are simulated as ledger transactions carrying a `wallet:` external id,
 * exactly what the Wallet sync posts: a transfer (bank → deposit) or an income record
 * (Income:Investing:Interest → deposit).
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import { users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { Currency, Money } from "@/core/money";
import { FixedClock, UserId } from "@/core/kernel";
import { Percentage, Rate } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { Account, AccountCode, AccountId, AccountType, SystemAccountCodes } from "@/domain/accounts";
import { EmployeeProvidentFund, PublicProvidentFund } from "@/domain/deposits";
import { planWalletDepositPayments, walletInterestKey, type BridgeDeposit, type WalletDepositPayment } from "@/domain/deposit-wallet-bridge";
import {
  actualInterestByFinancialYear,
  deriveSipRows,
  effectiveRows,
  financialYearOf,
  sipFromJson,
  sipToJson,
  validateDrafts,
  yearTotals,
  type SchemeRow,
  type SipPlan,
} from "@/domain/scheme-contribution";
import { DrizzleAccountRepository, DrizzleBalanceQuery, DrizzleDepositEventRepository, DrizzleDepositRepository, DrizzleTransactionRepository } from "@/infra/repositories";
import { DrizzleDepositWalletBridgeStore } from "@/infra/deposit-wallet-bridge-store";
import { OpenAccount, RecordTransaction, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { DeleteSchemeContribution, ListDeposits, OpenDeposit, RecordSchemeContributions, RecordSchemeInterest } from "@/app/lending.usecases";
import { LinkWalletDepositPayments, ListDepositWalletStatus } from "@/app/deposit-wallet-bridge.usecases";
import { check, checkTrue, done, section } from "./harness";

const r = (v: string) => Money.fromRupees(v);
const on = (v: string) => CalendarDate.parse(v);
const zero = Money.zero();

function row(partial: Partial<SchemeRow> & Pick<SchemeRow, "kind" | "on" | "amount">): SchemeRow {
  return {
    id: "x",
    financialYear: financialYearOf(partial.on),
    employee: zero, employer: zero, voluntary: zero, npsScheme: null, units: null, nav: null,
    source: "MANUAL", sipDueOn: null, transactionId: null, equityTransactionId: null, fromAccountId: null, derived: false,
    ...partial,
  };
}

section("SIP mode WALLET (domain)");
{
  const plan: SipPlan = {
    startOn: on("2026-01-10"), day: 10, amount: r("1000"), employee: zero, employer: zero, voluntary: zero,
    fromAccountId: null, npsScheme: null, endOn: null, mode: "WALLET", frequency: "MONTHLY",
  };
  check("WALLET derives no assumed rows", deriveSipRows("PPF", plan, [], on("2026-12-22")).length, 0);
  check("MANUAL derives none either", deriveSipRows("PPF", { ...plan, mode: "MANUAL" }, [], on("2026-12-22")).length, 0);
  check("AUTO still derives (Jan–Dec = 12)", deriveSipRows("PPF", { ...plan, mode: "AUTO" }, [], on("2026-12-22")).length, 12);
  const old = '{"segments":[{"startOn":"2026-01-10","endOn":null,"day":10,"currency":"INR","amount":"100000","employee":"0","employer":"0","voluntary":"0","fromAccountId":null,"npsScheme":null}]}';
  check("old sip_json (no mode) parses as AUTO", sipFromJson(old, Currency.of)?.segments[0].mode, "AUTO");
  check("old sip_json (no frequency) parses MONTHLY", sipFromJson(old, Currency.of)?.segments[0].frequency, "MONTHLY");
  check("MANUAL sip_json unchanged", sipFromJson(old.replace('"npsScheme":null', '"npsScheme":null,"mode":"MANUAL"'), Currency.of)?.segments[0].mode, "MANUAL");
  check("unknown mode falls back to AUTO", sipFromJson(old.replace('"npsScheme":null', '"npsScheme":null,"mode":"BOGUS"'), Currency.of)?.segments[0].mode, "AUTO");
  check("WALLET round-trips through sip_json", sipFromJson(sipToJson({ segments: [plan] }), Currency.of)?.segments[0].mode, "WALLET");
}

section("INTEREST_CREDIT is never a contribution (domain)");
{
  const rows = [
    row({ kind: "CONTRIBUTION", on: on("2025-05-01"), amount: r("100000") }),
    row({ kind: "INTEREST_CREDIT", on: on("2026-03-31"), amount: r("60000"), source: "WALLET" }),
    row({ kind: "INTEREST_CREDIT", on: on("2026-03-31"), amount: r("500"), source: "MANUAL" }),
    row({ kind: "PASSBOOK_YEAR", on: on("2024-04-01"), amount: r("50000") }),
    row({ kind: "INTEREST_CREDIT", on: on("2025-03-31"), amount: r("3000") }),
  ];
  check("dropped from effective rows", effectiveRows(rows).filter((x) => x.kind === "INTEREST_CREDIT").length, 0);
  check("not in the FY contribution total", yearTotals(effectiveRows(rows)).get("2025-26")?.amount.toDecimalString(), "100000.00");
  check("passbook year keeps its total (interest does not count)", yearTotals(effectiveRows(rows)).get("2024-25")?.amount.toDecimalString(), "50000.00");
  check("actual interest per FY sums Wallet + manual", actualInterestByFinancialYear(rows).get("2025-26")?.toDecimalString(), "60500.00");
  const outcome = validateDrafts(
    [{ kind: "CONTRIBUTION", on: on("2025-06-01"), amount: r("50000"), employee: zero, employer: zero, voluntary: zero, npsScheme: null, units: null, nav: null, sipDueOn: null }],
    { kind: "PPF", today: on("2026-12-22"), openedOn: on("2020-01-01"), existing: rows },
  );
  check("interest does not count toward the ₹1.5L PPF limit", outcome.errors.join(" | "), "");
  const sipPlan: SipPlan = { startOn: on("2026-03-31"), day: 31, amount: r("1000"), employee: zero, employer: zero, voluntary: zero, fromAccountId: null, npsScheme: null, endOn: on("2026-03-31"), mode: "AUTO", frequency: "MONTHLY" };
  check("an interest row never confirms a SIP date", deriveSipRows("PPF", sipPlan, [row({ kind: "INTEREST_CREDIT", on: on("2026-03-31"), amount: r("5"), sipDueOn: on("2026-03-31") })], on("2026-12-22")).length, 1);
}

section("planner: income into a deposit");
{
  const pay = (id: string, account: string, amount: string, fromIncome: boolean, date = "2026-03-31"): WalletDepositPayment => ({
    transactionId: id, externalId: `wallet:${id}`, accountId: account, on: on(date), amount: r(amount), fromAccountId: fromIncome ? "income" : "bank", fromIncome,
  });
  const ppf: BridgeDeposit = { accountId: "ppf", name: "PPF", kind: "PPF", ended: false, existing: [{ on: on("2026-03-31"), amount: r("500"), manual: true, sipDueOn: null }] };
  const epf: BridgeDeposit = { accountId: "epf", name: "EPF", kind: "EPF", ended: false, existing: [{ on: on("2026-03-15"), amount: r("1000"), manual: false, sipDueOn: on("2026-03-15") }] };
  const rd: BridgeDeposit = { accountId: "rd", name: "RD", kind: "RECURRING_DEPOSIT", ended: false, existing: [], instalment: r("500"), freeInstalments: [1] };
  const nps: BridgeDeposit = { accountId: "nps", name: "NPS", kind: "NPS", ended: false, existing: [], split: { toAccountId: "nps2", share: Percentage.of("25") } };
  const actions = planWalletDepositPayments([ppf, epf, rd, nps], [
    pay("a", "ppf", "500", true),
    pay("b", "epf", "800", true),
    pay("c", "rd", "500", true),
    pay("c2", "rd", "499", true),
    pay("d", "nps", "500", true),
    pay("e", "ppf", "500", true, "2026-04-02"),
  ]);
  const of = (id: string) => actions.filter((a) => a.payment.transactionId === id);
  const a = of("a")[0];
  check("PPF income → INTEREST_CREDIT (not a hand-entered twin skip)", a?.type, "INTEREST_CREDIT");
  check("… for its FY", a?.type === "INTEREST_CREDIT" ? a.financialYear : null, "2025-26");
  check("PPF income not on 31 Mar → a payment (owner records payments as income)", of("e").map((x) => x.type).join(","), "SCHEME_ROW");
  check("EPF income → INTEREST_CREDIT, no SIP confirmation", of("b").map((x) => x.type).join(","), "INTEREST_CREDIT");
  check("RD income equal to instalment → RD_INSTALMENT (owner records instalments as income)", of("c")[0]?.type, "RD_INSTALMENT");
  check("RD income of another amount → SKIP", of("c2")[0]?.type, "SKIP");
  checkTrue("… reason names the instalment", of("c2")[0]?.type === "SKIP" && /instalment/.test((of("c2")[0] as { reason: string }).reason));
  check("NPS income → a payment, split as usual", of("d").map((x) => x.type).join(","), "SPLIT,SCHEME_ROW");
  {
    const opened: BridgeDeposit = { ...ppf, accountId: "late", existing: [], openedOn: on("2026-04-01") };
    const early = planWalletDepositPayments([opened], [pay("f", "late", "500", true, "2026-03-15")]);
    check("payment before opening date → SKIP", early[0]?.type, "SKIP");
    checkTrue("… reason says to fix the opening date", early[0]?.type === "SKIP" && /opening date/.test(early[0].reason));
  }
  check("key format", walletInterestKey("ppf", "wallet:a"), "wallet-int:ppf:wallet:a");
}

section("PPF schedule: actual interest replaces the estimate");
{
  const account = Account.open({ userId: UserId.from("user-p2"), code: AccountCode.parse("Assets:PPF"), name: "PPF", type: AccountType.ASSET, subtype: "RETIREMENT" });
  const terms = {
    openedOn: on("2022-04-01"),
    contributions: [],
    dated: [on("2022-04-01"), on("2023-04-01"), on("2024-04-01")].map((d) => ({ on: d, amount: r("100000") })),
    ratesByFinancialYear: new Map([["2022-23", Rate.annual("7.1", "ACT_365F")], ["2023-24", Rate.annual("7.1", "ACT_365F")], ["2024-25", Rate.annual("7.1", "ACT_365F")]]),
  };
  const base = new PublicProvidentFund(account, terms).schedule().rows;
  const regression = new PublicProvidentFund(account, { ...terms, actualInterestByFinancialYear: new Map() }).schedule().rows;
  check("no actual: rows identical", regression.map((x) => x.closing.toDecimalString()).join(","), base.map((x) => x.closing.toDecimalString()).join(","));
  checkTrue("no actual: no estimatedInterest", regression.every((x) => x.estimatedInterest === undefined));
  check("baseline 2022-23 interest (7.1% × 1L × 12/12)", base[0].interest.toDecimalString(), "7100.00");
  const actual = new PublicProvidentFund(account, { ...terms, actualInterestByFinancialYear: new Map([["2023-24", r("15000")]]) }).schedule().rows;
  check("2022-23 unchanged", actual[0].closing.toDecimalString(), base[0].closing.toDecimalString());
  check("2023-24 credited = actual", actual[1].interest.toDecimalString(), "15000.00");
  check("2023-24 estimatedInterest = Kosh's figure", actual[1].estimatedInterest?.toDecimalString(), base[1].interest.toDecimalString());
  check("note states the difference", actual[1].note, `2023-24 at 7.10% — passbook ₹15000.00 (estimate ₹${base[1].interest.toDecimalString()}, diff +₹${r("15000").minus(base[1].interest).toDecimalString()})`);
  check("2024-25 opens from the actual closing", actual[2].opening.toDecimalString(), actual[1].closing.toDecimalString());
  // Deposit on 1 Apr earns all 12 months: interest = (opening + 1L) × 7.1%.
  const expected2425 = actual[2].opening.plus(r("100000")).timesRatio(71n, 1000n, "HALF_UP");
  check("2024-25 compounds on the actual closing", actual[2].interest.toDecimalString(), expected2425.toDecimalString());
  checkTrue("… so it is above the all-estimate 2024-25", actual[2].interest.isGreaterThan(base[2].interest));
  checkTrue("2024-25 has no estimatedInterest", actual[2].estimatedInterest === undefined);
  const lower = new PublicProvidentFund(account, { ...terms, actualInterestByFinancialYear: new Map([["2023-24", r("100")]]) }).schedule().rows;
  checkTrue("a lower actual shows a negative diff", /diff −₹/.test(lower[1].note));
}

section("EPF schedule: actual interest replaces the estimate");
{
  const account = Account.open({ userId: UserId.from("user-p2"), code: AccountCode.parse("Assets:EPF"), name: "EPF", type: AccountType.ASSET, subtype: "RETIREMENT" });
  const terms = {
    openedOn: on("2023-04-01"),
    contributions: [
      { financialYear: "2023-24", employee: r("60000"), employer: r("40000"), voluntary: r("20000") },
      { financialYear: "2024-25", employee: r("60000"), employer: r("40000"), voluntary: r("0") },
    ],
    ratesByFinancialYear: new Map([["2023-24", Rate.annual("8.25", "ACT_365F")], ["2024-25", Rate.annual("8.25", "ACT_365F")]]),
  };
  const base = new EmployeeProvidentFund(account, terms).schedule().rows;
  const regression = new EmployeeProvidentFund(account, { ...terms, actualInterestByFinancialYear: new Map() }).schedule().rows;
  check("no actual: rows identical", regression.map((x) => `${x.interest.toDecimalString()}/${x.note}`).join(","), base.map((x) => `${x.interest.toDecimalString()}/${x.note}`).join(","));
  const fund = new EmployeeProvidentFund(account, { ...terms, actualInterestByFinancialYear: new Map([["2023-24", r("6000")]]) });
  const rows = fund.schedule().rows;
  check("2023-24 credited = actual", rows[0].interest.toDecimalString(), "6000.00");
  check("estimatedInterest kept", rows[0].estimatedInterest?.toDecimalString(), base[0].interest.toDecimalString());
  checkTrue("note shows the difference", /passbook ₹6000\.00 \(estimate/.test(rows[0].note));
  const b = fund.balancesOn(on("2024-03-31"));
  check("buckets sum to contributions + actual", b.total.toDecimalString(), "126000.00");
  check("2024-25 opens from the actual closing", rows[1].opening.toDecimalString(), "126000.00");
  checkTrue("2024-25 unchanged kind (no estimatedInterest)", rows[1].estimatedInterest === undefined);
}

const DB_FILE = "./tmp/deposit-wallet-phase2.db";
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
  const userId = UserId.from("user_phase2");
  const now = new Date("2026-12-22T10:00:00Z");
  await db.insert(users).values({ id: userId.value, name: "T", email: "p2@example.com", emailVerified: true, createdAt: now, updatedAt: now });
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
  const del = new DeleteSchemeContribution(...deps);
  const recordInterest = new RecordSchemeInterest(...deps);
  const store = new DrizzleDepositWalletBridgeStore(db);
  const link = new LinkWalletDepositPayments(accounts, lending, lending, events, store, add, del, clock);
  const status = new ListDepositWalletStatus(accounts, lending, store, link, clock);
  const list = new ListDeposits(accounts, lending, balances, events, lending);
  await new SeedChartOfAccounts(accounts).execute({ userId });
  const bank = await openAccount.execute({ userId, name: "AXIS", type: "ASSET", subtype: "BANK", openingBalance: r("500000"), openingBalanceOn: on("2020-01-01") });
  if (!bank.ok) throw new Error("bank");
  const bankId = bank.value.accountId;
  const income = await accounts.findByCode(userId, AccountCode.parse(SystemAccountCodes.interestIncome));
  if (!income) throw new Error("interest income account");
  const bal = async (id: AccountId) => (await balances.balanceOf(userId, id, on("2026-12-22"))).toDecimalString();
  const position = async (id: AccountId) => {
    const listed = await list.execute({ userId, asOf: on("2026-12-22") });
    return listed.ok ? listed.value.positions.find((p) => p.deposit.account.id.equals(id)) : undefined;
  };
  const schedRow = async (id: AccountId, fy: string) =>
    ((await position(id))?.deposit as PublicProvidentFund).schedule().rows.find((x) => x.note.startsWith(fy));
  let n = 0;
  const wallet = async (from: AccountId, to: AccountId, date: string, amount: string) => {
    n += 1;
    const posted = await record.execute({ userId, fromAccountId: from, toAccountId: to, amount: r(amount), postedOn: on(date), narration: "Wallet record", externalId: `wallet:p2rec${n}`, fingerprint: `wallet-p2-${n}` });
    if (!posted.ok) throw new Error(posted.error.message);
    return posted.value.transactionId.value;
  };

  const ppf = await openDeposit.execute({ userId, name: "AXIS PPF", kind: "PPF", openedOn: on("2025-04-01"), rate: Rate.annual("7.1") });
  const rd = await openDeposit.execute({ userId, name: "AXIS RD", kind: "RECURRING_DEPOSIT", openedOn: on("2026-01-01"), instalment: r("1000"), months: 24, rate: Rate.annual("6.7"), autoDebit: false });
  const nps = await openDeposit.execute({ userId, name: "NPS Tier I", kind: "NPS", openedOn: on("2026-01-01"), npsTier: "TIER_I" });
  if (!ppf.ok || !rd.ok || !nps.ok) throw new Error("open deposits");
  const ppfId = ppf.value.accountId, rdId = rd.value.accountId, npsId = nps.value.accountId;
  await client.execute({ sql: "INSERT INTO wallet_account_map (user_id, wallet_account_id, wallet_account_name, kosh_account_id, created_at) VALUES (?, ?, ?, ?, ?)", args: [userId.value, "w-ppf", "PPF (Wallet)", ppfId.value, Date.now()] });

  section("Wallet income into PPF becomes actual interest");
  await wallet(bankId, ppfId, "2025-04-03", "100000");
  const intTxn = await wallet(income.id, ppfId, "2026-03-31", "7000");
  await wallet(income.id, rdId, "2026-03-31", "50");
  await wallet(bankId, rdId, "2026-01-28", "1000");
  const ledgerBefore = await bal(ppfId);
  const first = await link.execute({ userId });
  check("1 contribution + 1 RD linked", first.ok ? first.value.linked : null, 2);
  check("1 interest credit adopted", first.ok ? first.value.interest : null, 1);
  checkTrue("RD income of a non-instalment amount reported as a problem", first.ok && first.value.problems.some((p) => /AXIS RD/.test(p) && /instalment/.test(p)));
  check("PPF ledger not posted twice", await bal(ppfId), ledgerBefore);
  const stored = await client.execute({ sql: "SELECT kind, source, financial_year, idempotency_key, transaction_id FROM scheme_contributions WHERE account_id = ? AND kind = 'INTEREST_CREDIT' AND deleted_at IS NULL", args: [ppfId.value] });
  check("row kind/source/FY", `${stored.rows[0]?.kind}/${stored.rows[0]?.source}/${stored.rows[0]?.financial_year}`, "INTEREST_CREDIT/WALLET/2025-26");
  check("row key", stored.rows[0]?.idempotency_key, `wallet-int:${ppfId.value}:wallet:p2rec2`);
  check("row links the Wallet transaction", stored.rows[0]?.transaction_id, intTxn);
  check("PPF invested excludes interest", (await position(ppfId))?.invested.toDecimalString(), "100000.00");
  const y = await schedRow(ppfId, "2025-26");
  check("2025-26 credited = Wallet actual", y?.interest.toDecimalString(), "7000.00");
  checkTrue("2025-26 carries the estimate", !!y?.estimatedInterest);

  section("idempotent");
  const second = await link.execute({ userId });
  check("second run adopts nothing", second.ok ? `${second.value.linked}/${second.value.interest}` : null, "0/0");

  section("manual actual interest (RecordSchemeInterest)");
  checkTrue("NPS refused", !(await recordInterest.execute({ userId, accountId: npsId, financialYear: "2025-26", amount: r("10") })).ok);
  checkTrue("future FY refused", !(await recordInterest.execute({ userId, accountId: ppfId, financialYear: "2027-28", amount: r("10") })).ok);
  checkTrue("zero refused", !(await recordInterest.execute({ userId, accountId: ppfId, financialYear: "2025-26", amount: r("0") })).ok);
  checkTrue("bad FY label refused", !(await recordInterest.execute({ userId, accountId: ppfId, financialYear: "2025", amount: r("10") })).ok);
  const incomeBefore = await bal(income.id);
  const manual = await recordInterest.execute({ userId, accountId: ppfId, financialYear: "2025-26", amount: r("150"), requestKey: "form-1" });
  checkTrue("recorded", manual.ok);
  check("dated 31 Mar of the FY", manual.ok ? manual.value.on.toISO() : null, "2026-03-31");
  checkTrue("same request key is not saved twice", !(await recordInterest.execute({ userId, accountId: ppfId, financialYear: "2025-26", amount: r("150"), requestKey: "form-1" })).ok);
  check("Wallet + manual figures sum", (await schedRow(ppfId, "2025-26"))?.interest.toDecimalString(), "7150.00");
  check("PPF ledger +150 (Income → deposit)", await bal(ppfId), r(ledgerBefore).plus(r("150")).toDecimalString());
  checkTrue("interest income credited", incomeBefore !== (await bal(income.id)));
  checkTrue("INTEREST_CREDIT draft refused by RecordSchemeContributions", !(await add.execute({ userId, accountId: ppfId, requestKey: "x", drafts: [{ kind: "INTEREST_CREDIT", on: on("2026-03-31"), amount: r("1"), employee: zero, employer: zero, voluntary: zero, npsScheme: null, units: null, nav: null, sipDueOn: null }] })).ok);
  const manualRow = await client.execute({ sql: "SELECT id FROM scheme_contributions WHERE account_id = ? AND kind = 'INTEREST_CREDIT' AND source = 'MANUAL' AND deleted_at IS NULL", args: [ppfId.value] });
  const removed = await del.execute({ userId, accountId: ppfId, rowId: String(manualRow.rows[0]?.id) });
  check("deleted via DeleteSchemeContribution", removed.ok ? removed.value.removed : null, "INTEREST_CREDIT");
  check("ledger reversed", await bal(ppfId), ledgerBefore);
  check("back to the Wallet figure", (await schedRow(ppfId, "2025-26"))?.interest.toDecimalString(), "7000.00");
  check("no SIP_SKIP left behind", (await client.execute({ sql: "SELECT COUNT(*) AS n FROM scheme_contributions WHERE account_id = ? AND kind = 'SIP_SKIP'", args: [ppfId.value] })).rows[0]?.n, 0);

  section("deposit wallet status");
  const st = await status.execute({ userId });
  const ppfStatus = st.ok ? st.value.find((s) => s.accountId === ppfId.value) : undefined;
  const rdStatus = st.ok ? st.value.find((s) => s.accountId === rdId.value) : undefined;
  check("PPF linked Wallet account name", ppfStatus?.walletAccountName, "PPF (Wallet)");
  check("PPF Wallet payments (interest excluded)", ppfStatus?.walletPayments, 1);
  check("PPF last Wallet date", ppfStatus?.lastWalletOn, "2025-04-03");
  check("PPF problems", ppfStatus?.problems, 0);
  check("RD not linked", rdStatus?.walletAccountName, null);
  check("RD Wallet instalments", rdStatus?.walletPayments, 1);
  check("RD open problem (₹50 income ≠ instalment) counted", rdStatus?.problems, 1);

  section("opening date moves back to the first Wallet payment");
  {
    const late = await openDeposit.execute({ userId, name: "LATE PPF", kind: "PPF", openedOn: on("2026-12-01"), rate: Rate.annual("7.1") });
    if (!late.ok) throw new Error("open late PPF");
    const lateId = late.value.accountId;
    await wallet(income.id, lateId, "2025-09-30", "500");
    await wallet(bankId, lateId, "2025-10-28", "1000");
    const res = await link.execute({ userId });
    checkTrue("no opening-date problem left", res.ok && !res.value.problems.some((p) => /LATE PPF/.test(p)));
    const opened = await client.execute({ sql: "SELECT opened_on FROM deposit_terms WHERE account_id = ?", args: [lateId.value] });
    check("opening date moved to first payment", opened.rows[0]?.opened_on, "2025-09-30");
    check("both payments invested (income one too)", (await position(lateId))?.invested.toDecimalString(), "1500.00");
    const again = await link.execute({ userId });
    check("never moved again / nothing re-linked", again.ok ? again.value.linked : null, 0);
  }

  section("Wallet delete removes actual interest; re-adopt works");
  await client.execute({ sql: "UPDATE transactions SET deleted_at = ? WHERE id = ?", args: [Date.now(), intTxn] });
  check("deleted in Wallet → estimate again", (await schedRow(ppfId, "2025-26"))?.estimatedInterest, undefined);
  await client.execute({ sql: "UPDATE transactions SET deleted_at = NULL WHERE id = ?", args: [intTxn] });
  await client.execute({ sql: "UPDATE scheme_contributions SET deleted_at = ? WHERE transaction_id = ?", args: [Date.now(), intTxn] });
  const readopt = await link.execute({ userId });
  check("re-adopted under the same key", readopt.ok ? readopt.value.interest : null, 1);

  client.close();
  done();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

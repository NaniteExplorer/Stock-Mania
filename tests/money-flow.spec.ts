/**
 * "Where it went" — the principal-flow identity (earnings-money-flow.md D-MF1..D-MF6).
 * Pure domain; made-up figures. The identity must balance exactly, principal only.
 */
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { classifyAccount, moneyFlow, shareOf, type FlowJournalEntry, type FlowLedgerRow, type MoneyFlowInput } from "@/domain/money-flow";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const INR = Currency.INR;
const rs = (n: number) => Money.fromMinor(BigInt(n) * 100n, INR);
const d = CalendarDate.parse;
const asOf = d("2026-12-23");
let seq = 0;
const j = (on: string, direction: "IN" | "OUT", category: string, rupees: number, o: Partial<FlowJournalEntry> = {}): FlowJournalEntry =>
  ({ id: `j${++seq}`, occurredOn: d(on), direction, category, title: category, amount: rs(rupees), physicalAssetId: null, ...o });
const row = (month: string, txnType: string, accountType: FlowLedgerRow["accountType"], rupees: number, o: Partial<FlowLedgerRow> = {}): FlowLedgerRow =>
  ({ month, txnType, accountId: `a-${accountType}-${o.accountSubtype ?? ""}`, accountType, accountSubtype: null, depositKind: null, instrumentKind: null, equityFunded: false, loanTxn: false, signedMinor: BigInt(rupees) * 100n, ...o });
const bank = (month: string, txnType: string, rupees: number) => row(month, txnType, "ASSET", rupees, { accountSubtype: "BANK", accountId: "bank" });
const input = (o: Partial<MoneyFlowInput>): MoneyFlowInput => ({ journal: [], ledger: [], premiums: [], hasLedgerLoans: false, skippedOtherCurrency: 0, ...o });
const balanced = (f: ReturnType<typeof moneyFlow>) =>
  f.received.minor + f.borrowed.minor === f.groups.reduce((s, g) => s + g.amount.minor, 0n) + f.residual.minor;
const group = (f: ReturnType<typeof moneyFlow>, key: string) => f.groups.find((g) => g.key === key)?.amount.minor ?? 0n;

section("no income → refuses, no zero story");
check("status", moneyFlow(input({ journal: [j("2025-06-01", "OUT", "TRAVEL", 100)] }), asOf).status, "NO_INCOME");

section("identity balances exactly");
const base = input({
  journal: [
    j("2025-05-01", "IN", "SALARY", 100000), j("2025-06-01", "IN", "SALARY", 100000),
    j("2025-06-10", "OUT", "GADGET_ELECTRONICS", 30000), j("2025-07-01", "OUT", "FAMILY_SUPPORT", 20000),
    j("2025-07-05", "OUT", "HEALTH_FITNESS", 5000), j("2025-07-06", "OUT", "MEDICAL", 2000),
  ],
  ledger: [
    bank("2025-05", "DEPOSIT", 200000), bank("2025-06", "WITHDRAWAL", -30000), bank("2025-07", "WITHDRAWAL", -27000),
    bank("2025-08", "BUY", -50000), row("2025-08", "BUY", "ASSET", 50000, { accountSubtype: "BROKERAGE", instrumentKind: "MUTUAL_FUND", accountId: "mf" }),
  ],
  premiums: [{ on: d("2025-09-01"), amount: rs(12000) }],
});
const f = moneyFlow(base, asOf);
check("status ok", f.status, "OK");
check("from first salary", f.from?.toISO(), "2025-05-01");
check("received", f.received.minor, 20000000n);
checkTrue("balances", balanced(f));
check("invested = MF principal", group(f, "INVESTED"), 5000000n);
check("saved = bank change", group(f, "SAVED"), 9300000n);
check("family support group", group(f, "FAMILY"), 2000000n);
check("health = gym + medical", group(f, "HEALTH"), 700000n);
check("insurance in obligations", group(f, "OBLIGATIONS"), 1200000n);
check("residual = untracked", f.residual.minor, -1200000n + 0n);
check("residual kind surplus (premium not in ledger here)", f.residualKind, "SURPLUS");
checkDeep("hierarchy: invested child", f.groups.find((g) => g.key === "INVESTED")!.children.map((c) => c.label), ["Mutual funds"]);
checkTrue("spend child carries top entries", f.groups.find((g) => g.key === "GADGETS")!.children[0].topEntries.length === 1);

section("negative residual is never clamped");
const surplus = moneyFlow(input({ journal: [j("2025-05-01", "IN", "SALARY", 1000)], ledger: [bank("2025-05", "DEPOSIT", 5000)] }), asOf);
check("surplus", surplus.residual.minor, -400000n);
check("kind", surplus.residualKind, "SURPLUS");
checkTrue("balances", balanced(surplus));
const untracked = moneyFlow(input({ journal: [j("2025-05-01", "IN", "SALARY", 1000)], ledger: [bank("2025-05", "DEPOSIT", 1000), bank("2025-06", "WITHDRAWAL", -400)] }), asOf);
check("untracked", untracked.residual.minor, 40000n);
check("kind untracked", untracked.residualKind, "UNTRACKED");

section("gains, interest and dividends never change the result");
const gainsFree = input({ journal: [j("2025-05-01", "IN", "SALARY", 1000)], ledger: [bank("2025-05", "DEPOSIT", 1000)] });
const withIncome = input({ ...gainsFree, ledger: [...gainsFree.ledger,
  bank("2025-09", "INTEREST", 50), bank("2025-10", "DIVIDEND", 70),
  row("2025-11", "INTEREST", "ASSET", 30, { depositKind: "FIXED_DEPOSIT", accountSubtype: "DEPOSIT", accountId: "fd" }),
  row("2025-11", "VALUATION_ADJUSTMENT", "ASSET", 9000, { accountSubtype: "REAL_ESTATE", accountId: "land" }),
  row("2025-11", "INTEREST", "INCOME", -150), row("2025-11", "DIVIDEND", "INCOME", -70)] });
const a = moneyFlow(gainsFree, asOf), b = moneyFlow(withIncome, asOf);
check("residual identical", b.residual.minor, a.residual.minor);
checkDeep("groups identical", b.groups.map((g) => [g.key, g.amount.minor]), a.groups.map((g) => [g.key, g.amount.minor]));
checkTrue("income listed as excluded", b.excluded.some((x) => /Interest/.test(x.label)));
const journalInterest = moneyFlow(input({ journal: [j("2025-05-01", "IN", "SALARY", 1000), j("2025-06-01", "IN", "INTEREST_DIVIDEND", 500)] }), asOf);
check("journal interest not received", journalInterest.received.minor, 100000n);

section("sell splits cost from gain");
// Bought 1000, sold for 1500: holding credited at cost 1000, cash +1500, income −500.
const sell = moneyFlow(input({ journal: [j("2025-05-01", "IN", "SALARY", 2000)], ledger: [
  bank("2025-05", "DEPOSIT", 2000), bank("2025-06", "BUY", -1000), row("2025-06", "BUY", "ASSET", 1000, { accountSubtype: "BROKERAGE", instrumentKind: "EQUITY", accountId: "s" }),
  row("2025-09", "SELL", "ASSET", -1000, { accountSubtype: "BROKERAGE", instrumentKind: "EQUITY", accountId: "s" }), bank("2025-09", "SELL", 1500), row("2025-09", "SELL", "INCOME", -500),
] }), asOf);
check("invested back to zero", group(sell, "INVESTED"), 0n);
check("saved = principal only", group(sell, "SAVED"), 200000n);
check("residual zero", sell.residual.minor, 0n);

section("transfers net to zero");
const xfer = moneyFlow(input({ journal: [j("2025-05-01", "IN", "SALARY", 1000)], ledger: [
  bank("2025-05", "DEPOSIT", 1000), bank("2025-06", "TRANSFER", -300), row("2025-06", "TRANSFER", "ASSET", 300, { accountSubtype: "SAVINGS", accountId: "sav" }),
] }), asOf);
check("saved total unchanged by internal transfer", group(xfer, "SAVED"), 100000n);

section("payroll-funded retirement is a memo, not kept");
const epf = moneyFlow(input({ journal: [j("2025-05-01", "IN", "SALARY", 1000)], ledger: [
  bank("2025-05", "DEPOSIT", 1000),
  row("2025-05", "DEPOSIT", "ASSET", 360, { depositKind: "EPF", accountSubtype: "RETIREMENT", equityFunded: true, accountId: "epf" }),
  row("2025-06", "TRANSFER", "ASSET", 200, { depositKind: "PPF", accountSubtype: "RETIREMENT", accountId: "ppf" }), bank("2025-06", "TRANSFER", -200),
] }), asOf);
check("payroll memo", epf.payrollFunded.minor, 36000n);
check("only bank-funded PPF invested", group(epf, "INVESTED"), 20000n);
checkTrue("balances", balanced(epf));

section("loans: disbursal is borrowing, EMI principal is debt repaid, interest is an outflow");
const loan = moneyFlow(input({ hasLedgerLoans: true, journal: [j("2025-05-01", "IN", "SALARY", 1000), j("2025-08-01", "OUT", "LOAN_REPAYMENT_LUMP", 100)], ledger: [
  bank("2025-05", "DEPOSIT", 1000), bank("2025-06", "TRANSFER", 500), row("2025-06", "TRANSFER", "LIABILITY", -500, { accountSubtype: "LOAN", accountId: "loan" }),
  bank("2025-07", "TRANSFER", -60), row("2025-07", "TRANSFER", "LIABILITY", 50, { accountSubtype: "LOAN", accountId: "loan", loanTxn: true }), row("2025-07", "TRANSFER", "EXPENSE", 10, { loanTxn: true }),
] }), asOf);
check("net borrowed", loan.borrowed.minor, 45000n);
check("interest tracked", loan.groups.find((g) => g.key === "OBLIGATIONS")?.children.find((c) => c.key === "LOAN_INTEREST")?.amount.minor, 1000n);
checkTrue("lump not double-counted", loan.excluded.some((x) => /Lump-sum/.test(x.label)));
checkTrue("balances", balanced(loan));

section("journal asset spend excludes its linked asset");
const land = moneyFlow(input({ journal: [j("2025-05-01", "IN", "SALARY", 5000), j("2025-07-01", "OUT", "PROPERTY_HOME", 3000, { physicalAssetId: "plot" })], ledger: [
  bank("2025-05", "DEPOSIT", 5000), bank("2025-07", "TRANSFER", -3000), row("2025-07", "TRANSFER", "ASSET", 3000, { accountSubtype: "REAL_ESTATE", accountId: "plot" }),
] }), asOf);
check("assets = journal spend only", group(land, "ASSETS"), 300000n);
check("residual zero", land.residual.minor, 0n);

section("FY split sums to the total");
const fy = moneyFlow(input({ journal: [j("2025-05-01", "IN", "SALARY", 1000), j("2026-05-01", "IN", "SALARY", 2000), j("2026-06-01", "OUT", "TRAVEL", 500)], ledger: [bank("2025-05", "DEPOSIT", 1000), bank("2026-05", "DEPOSIT", 1500)] }), asOf);
checkDeep("years", fy.years.map((y) => y.label), ["2025-26", "2026-27"]);
check("per-year received sums", fy.years.reduce((s, y) => s + y.received.minor, 0n), fy.received.minor);
check("per-year residual sums", fy.years.reduce((s, y) => s + y.residual.minor, 0n), fy.residual.minor);
checkTrue("each year balances", fy.years.every((y) => y.received.minor + y.borrowed.minor === y.groups.reduce((s, g) => s + g.amount.minor, 0n) + y.residual.minor));
const early = moneyFlow(input({ journal: [j("2025-05-01", "IN", "SALARY", 1000)], ledger: [bank("2024-01", "OPENING_BALANCE", 300)] }), asOf);
checkDeep("pre-salary ledger folds into first year", early.years.map((y) => y.label), ["2025-26"]);

section("classification and shares");
check("instrument beats subtype", classifyAccount({ accountType: "ASSET", accountSubtype: "BROKERAGE", depositKind: null, instrumentKind: "EQUITY" })?.child, "STOCKS");
check("deposit kind", classifyAccount({ accountType: "ASSET", accountSubtype: "DEPOSIT", depositKind: "RECURRING_DEPOSIT", instrumentKind: null })?.child, "RD");
check("income has no class", classifyAccount({ accountType: "INCOME", accountSubtype: null, depositKind: null, instrumentKind: null }), null);
check("share", shareOf(rs(25), rs(100)), 25);
check("share of non-positive whole", shareOf(rs(25), rs(0)), 0);

done();

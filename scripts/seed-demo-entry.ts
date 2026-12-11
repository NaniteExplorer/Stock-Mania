/**
 * Demo QA user seed — see scripts/seed-demo.mjs. Dummy data only; no network.
 */
import { config as loadEnv } from "dotenv";
import type { CalendarDate as Day } from "@/core/time";
import type { AccountId as AcctId } from "@/domain/accounts";
import type { InstrumentId as InstrId } from "@/domain/instruments";

loadEnv({ path: ".env.local", quiet: true });
loadEnv({ path: ".env", quiet: true });

const DEMO_EMAIL = "demo@stockmania.local";
const DEMO_PASSWORD = "Demo@12345";
const DEMO_NAME = "Demo QA User";
const RESET = process.argv.includes("--reset");

const { sql, eq } = await import("drizzle-orm");
const { db } = await import("@/infra/db/client");
const schema = await import("@/infra/db/schema");
const { hashPassword, verifyPassword } = await import("better-auth/crypto");
const { SystemClock, UserId, newUuid } = await import("@/core/kernel");
const { Money, Currency } = await import("@/core/money");
const { Quantity, Percentage, Rate, UnitPrice } = await import("@/core/numeric");
const { CalendarDate, FinancialYear } = await import("@/core/time");
const { Days, Ordinal } = await import("@/core/units");
const { PriceSteps, Recurrence } = await import("@/core/recurrence");
const { AccountId } = await import("@/domain/accounts");
const { AccountCode } = await import("@/domain/accounts");
const { BillingCycleRule } = await import("@/domain/assets");
const { expectedBase } = await import("@/domain/cpi-series");
const { services, ensureSeeded } = await import("@/infra/container");
const { newRequestContext } = await import("@/infra/unit-of-work");
const { CreateCommitment, CreateIncomeStream, CreateInsurancePolicy } = await import("@/app/manual-finance.usecases");
const { DrizzleCommitmentWriter, DrizzleIncomeWriter, DrizzleInsuranceWriter } = await import("@/infra/manual-finance-writes");
const { SaveProjectionAssumptions, SetDateOfBirth } = await import("@/app/projection.usecases");
const { DrizzleOwnerProfileStore, DrizzleProjectionAssumptionStore } = await import("@/infra/projection-store");
const { CreatePhysicalAsset, AssertPhysicalValuation } = await import("@/app/physical-asset.usecases");
const { DrizzlePhysicalAssetWriter } = await import("@/infra/physical-asset-store");
const { RecordTargetAllocation, RecordRebalancingBand } = await import("@/app/target-allocation.usecases");
const { DrizzleTargetAllocationWriter, DrizzleRebalancingBandWriter } = await import("@/infra/target-allocation-store");
const { RecordCpiPoint } = await import("@/app/cpi-series.usecases");
const { DrizzleCpiSeriesWriter } = await import("@/infra/cpi-series-store");
const { RecordCardMinimumDue } = await import("@/app/card-minimum-due.usecases");
const { ViewCard } = await import("@/app/banking.usecases");
const { DrizzleCardMinimumDueWriter } = await import("@/infra/card-minimum-due-store");
const { parseAssumptionsForm } = await import("../app/(root)/projection/assumptions-form");

type R<T> = { ok: true; value: T } | { ok: false; error: { message: string } };
function must<T>(result: R<T>, label: string): T {
  if (!result.ok) throw new Error(`${label}: ${result.error.message}`);
  return result.value;
}
const warnings: string[] = [];
async function soft(label: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    const result = (await fn()) as R<unknown> | undefined;
    if (result && typeof result === "object" && "ok" in result && !result.ok) warnings.push(`${label}: ${result.error.message}`);
  } catch (error) {
    warnings.push(`${label}: ${(error as Error).message}`);
  }
}

/* ── deterministic randomness ── */
let seed = 20261105;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const between = (lo: number, hi: number) => Math.round(lo + rand() * (hi - lo));
const rupees = (n: number) => Money.fromRupees(n.toFixed(2));
const d = (s: string) => CalendarDate.parse(s);
const iso = (y: number, m: number, day: number) => CalendarDate.of(y, m, Math.min(day, CalendarDate.daysInMonth(y, m)));

const clock = new SystemClock();
const TODAY = d(clock.today());
const START = d("2024-11-01"); // 24 months of history

/* ═══ 1. User ═══════════════════════════════════════════════════════════ */
console.log("  · 1. User");

const existing = await db.select().from(schema.users).where(eq(schema.users.email, DEMO_EMAIL));
if (process.argv.includes("--verify-only")) {
  if (!existing[0]) { console.error("No demo user to verify."); process.exit(1); }
  await verify(existing[0].id);
  process.exit(0);
}
if (existing.length > 0) {
  if (!RESET) {
    console.error(`Demo user ${DEMO_EMAIL} already exists. Re-run with --reset to delete its data and seed again:\n  npm run db:seed-demo -- --reset`);
    process.exit(1);
  }
  await wipeUser(existing[0]!.id);
  console.log("  removed previous demo user and its rows");
}
// The wipe drops and recreates guard triggers; seeding continues in a fresh process
// (the runner's second pass) so no connection carries statements from the old schema.
if (process.argv.includes("--wipe-only")) process.exit(0);

const uid = newUuid();
const now = new Date();
await db.insert(schema.users).values({ id: uid, name: DEMO_NAME, email: DEMO_EMAIL, emailVerified: true, createdAt: now, updatedAt: now });
await db.insert(schema.authAccounts).values({
  id: newUuid(), accountId: uid, providerId: "credential", userId: uid,
  password: await hashPassword(DEMO_PASSWORD), createdAt: now, updatedAt: now,
});
const userId = UserId.from(uid);
await ensureSeeded(userId);
const s = services();
const ctx = newRequestContext(uid, clock);

const accountsList = await s.repositories.accounts.list(userId, { includeClosed: true });
const cat = (code: string): AcctId => {
  const found = accountsList.find((a) => a.code.toString() === code);
  if (!found) throw new Error(`Category ${code} missing from the chart.`);
  return found.id;
};

/* ═══ 2. Profile, tax settings ═════════════════════════════════════════ */
console.log("  · 2. Profile, tax settings");

must(await new SetDateOfBirth(new DrizzleOwnerProfileStore(db), clock).execute({ userId, bornOn: d("1990-06-15") }), "date of birth");
for (const fy of ["2024-25", "2025-26", "2026-27"]) {
  await s.repositories.taxSettings.save(userId, {
    financialYear: FinancialYear.parse(fy).label, regimeKey: "india-fy2025", marginalSlabRate: Percentage.of("30"),
    ltcgExemption: Money.fromRupees("125000"), usesNewRegime: true, totalIncome: Money.fromRupees("2400000"), residentStatus: "RESIDENT",
  } as never);
}

/* ═══ 3. Bank accounts ═════════════════════════════════════════════════ */
console.log("  · 3. Bank accounts");

const openCash = async (name: string, subtype: "BANK" | "CASH" | "WALLET", institution: string | null, suffix: string | null, opening: number) =>
  must(await s.banking.openCashAccount.execute({
    userId, name, subtype: subtype as never, institution, accountNumberSuffix: suffix,
    openingBalance: rupees(opening), openingBalanceOn: d("2024-10-31"),
  }), `open ${name}`).accountId;

const salaryAcc = await openCash("HDFC Salary Account", "BANK", "HDFC Bank", "4821", 85000);
const savingsAcc = await openCash("SBI Savings", "BANK", "State Bank of India", "1093", 240000);
const iciciAcc = await openCash("ICICI Savings", "BANK", "ICICI Bank", "7765", 60000);
const cashAcc = await openCash("Cash in hand", "CASH", null, null, 6000);
const walletAcc = await openCash("Paytm Wallet", "WALLET", "Paytm", null, 1500);

/* ═══ 4. Credit cards ══════════════════════════════════════════════════ */
console.log("  · 4. Credit cards");

const cardTerms = (limit: number, statementDay: number, rate: string, fee: number) => ({
  creditLimit: rupees(limit), cycle: new BillingCycleRule(Ordinal(statementDay), Days(18)),
  financeRate: Rate.annual(rate), minimumDuePercent: Percentage.of("5"), minimumDueFloor: rupees(200),
  lateFee: rupees(1000), annualFee: rupees(fee), gstOnCharges: Percentage.of("18"), pointsPerHundred: Quantity.fromString("2"),
});
const hdfcCard = must(await s.cards.open.execute({ userId, name: "HDFC Regalia Gold", institution: "HDFC Bank", accountNumberSuffix: "9012", terms: cardTerms(400000, 20, "43.2", 2500), openingBalance: null }), "open HDFC card").accountId;
const sbiCard = must(await s.cards.open.execute({ userId, name: "SBI SimplyCLICK", institution: "SBI Card", accountNumberSuffix: "3348", terms: cardTerms(150000, 5, "42", 499), openingBalance: null }), "open SBI card").accountId;

/* ═══ 5. Income stream + monthly ledger ════════════════════════════════ */
console.log("  · 5. Income stream + monthly ledger");

const salaryStream = must(await new CreateIncomeStream(new DrizzleIncomeWriter(db, ctx)).execute({
  userId,
  fields: {
    name: "Salary — Acme Technologies", kind: "SALARY", payer: "Acme Technologies Pvt Ltd", currency: Currency.reporting,
    schedule: new Recurrence({ cadence: "MONTHLY", anchor: START, endsOn: null, cancelNotice: null }),
    expected: new PriceSteps([{ from: START, amount: rupees(145000) }, { from: d("2025-04-01"), amount: rupees(162000) }, { from: d("2026-04-01"), amount: rupees(178000) }]),
    grace: Days(5),
  },
}), "income stream").id;
await soft("freelance stream", () => new CreateIncomeStream(new DrizzleIncomeWriter(db, ctx)).execute({
  userId,
  fields: {
    name: "Freelance consulting", kind: "FREELANCE", payer: "Various clients", currency: Currency.reporting,
    schedule: new Recurrence({ cadence: "QUARTERLY", anchor: d("2025-01-15"), endsOn: null, cancelNotice: null }),
    expected: new PriceSteps([{ from: d("2025-01-15"), amount: null }]), grace: Days(15),
  },
}));

const spend = (from: AcctId, category: string, amount: number, on: Day, narration: string) =>
  s.banking.recordSpend.execute({ userId, fromAccountId: from, categoryAccountId: cat(category), amount: rupees(amount), postedOn: on, narration });
const transfer = (from: AcctId, to: AcctId, amount: number, on: Day, narration: string) =>
  s.banking.recordTransfer.execute({ userId, fromAccountId: from, toAccountId: to, amount: rupees(amount), postedOn: on, narration });

const counts = { salary: 0, spends: 0, cardSpends: 0, cardPayments: 0, transfers: 0, receipts: 0 };
const months: Day[] = [];
for (let m = START; !m.isAfter(TODAY); m = m.plusMonths(1)) months.push(m);

const salaryFor = (on: Day) => (on.isBefore(d("2025-04-01")) ? 145000 : on.isBefore(d("2026-04-01")) ? 162000 : 178000);
const GROCERS = ["BigBasket", "DMart", "Blinkit", "Zepto", "Reliance Fresh", "More Supermarket"];
const EATS = ["Swiggy", "Zomato", "Barbeque Nation", "Haldiram's", "Starbucks", "Chaayos"];
const SHOPS = ["Amazon", "Flipkart", "Myntra", "Croma", "Decathlon", "IKEA"];
const card1Cycle = new Map<string, number>();
const card2Cycle = new Map<string, number>();
const cycleKey = (on: Day, statementDay: number) => (on.day > statementDay ? on.plusMonths(1) : on).toMonthKey();

for (const m of months) {
  const y = m.year, mo = m.month;
  const payday = iso(y, mo, 1);
  if (payday.isAfter(TODAY)) break;
  const amount = salaryFor(payday);
  const receipt = must(await s.banking.recordReceipt.execute({ userId, incomeAccountId: cat("Income:Salary"), toAccountId: salaryAcc, amount: rupees(amount), postedOn: payday, narration: "NEFT CR ACME TECHNOLOGIES SALARY" }), "salary");
  counts.salary++;
  const posting = await db.select({ id: schema.postings.id }).from(schema.postings)
    .where(sql`${schema.postings.transactionId} = ${receipt.transactionId} AND ${schema.postings.accountId} = ${salaryAcc.value}`);
  if (posting[0]) {
    await db.insert(schema.incomeReceipts).values({ id: newUuid(), userId: uid, streamId: salaryStream, occurrenceDate: payday.toISO(), postingId: posting[0].id, receivedOn: payday.toISO() } as never);
    counts.receipts++;
  }
  if (mo === 3 && y === 2025 || mo === 3 && y === 2026) {
    await soft("bonus", () => s.banking.recordReceipt.execute({ userId, incomeAccountId: cat("Income:Salary"), toAccountId: salaryAcc, amount: rupees(y === 2025 ? 180000 : 210000), postedOn: iso(y, mo, 28), narration: "ACME ANNUAL PERFORMANCE BONUS" }));
  }
  if ([1, 4, 7, 10].includes(mo) && !iso(y, mo, 15).isAfter(TODAY) && !iso(y, mo, 15).isBefore(d("2025-01-15"))) {
    await soft("freelance", () => s.banking.recordReceipt.execute({ userId, incomeAccountId: cat("Income:Business"), toAccountId: iciciAcc, amount: rupees(between(25000, 60000)), postedOn: iso(y, mo, 16), narration: "IMPS CR CONSULTING INVOICE" }));
  }

  const on = (day: number) => iso(y, mo, day);
  const ok = (dt: Day) => !dt.isAfter(TODAY);
  const tasks: [AcctId, string, number, Day, string][] = [
    [salaryAcc, "Expenses:Housing:Rent", 32000, on(5), "UPI/RENT/Mr Sharma landlord"],
    [salaryAcc, "Expenses:Utilities:Electricity", between(1400, 3800), on(9), "BESCOM electricity bill"],
    [salaryAcc, "Expenses:Utilities:Internet", 999, on(10), "Airtel Xstream Fiber"],
    [salaryAcc, "Expenses:Utilities:Mobile", 399, on(11), "Jio prepaid recharge"],
    [salaryAcc, "Expenses:Household Help", 6000, on(3), "UPI/maid salary"],
    [salaryAcc, "Expenses:Housing:Maintenance", 3500, on(7), "Society maintenance"],
    [savingsAcc, "Expenses:Family", between(8000, 15000), on(12), "UPI/transfer to parents"],
    [cashAcc, "Expenses:Food:Groceries", between(600, 1500), on(18), "Vegetable vendor cash"],
    [walletAcc, "Expenses:Transport:Public", between(300, 900), on(14), "Namma Metro recharge"],
  ];
  for (let i = 0; i < 3; i++) tasks.push([salaryAcc, "Expenses:Food:Groceries", between(1200, 4500), on(between(1, 28)), `UPI/${GROCERS[between(0, 5)]}`]);
  for (let i = 0; i < 2; i++) tasks.push([salaryAcc, "Expenses:Transport:Cabs", between(250, 900), on(between(1, 28)), "UPI/Uber India"]);
  if (mo % 4 === 0) tasks.push([iciciAcc, "Expenses:Health:Medical", between(800, 6000), on(22), "Apollo Pharmacy / clinic"]);
  if (mo % 6 === 0) tasks.push([iciciAcc, "Expenses:Travel", between(12000, 45000), on(19), "MakeMyTrip booking"]);
  for (const [from, category, amt, dt, narration] of tasks) {
    if (!ok(dt)) continue;
    must(await spend(from, category, amt, dt, narration), `spend ${narration}`);
    counts.spends++;
  }

  // Card spends.
  const cardTasks: [AcctId, Map<string, number>, number, string, number, Day, string][] = [];
  for (let i = 0; i < 4; i++) cardTasks.push([hdfcCard, card1Cycle, 20, "Expenses:Food:Eating Out", between(350, 2400), on(between(1, 28)), EATS[between(0, 5)]!]);
  for (let i = 0; i < 2; i++) cardTasks.push([hdfcCard, card1Cycle, 20, "Expenses:Shopping:Clothing", between(900, 6500), on(between(1, 28)), SHOPS[between(0, 5)]!]);
  cardTasks.push([hdfcCard, card1Cycle, 20, "Expenses:Transport:Fuel", between(2500, 4500), on(between(1, 28)), "Indian Oil fuel"]);
  cardTasks.push([sbiCard, card2Cycle, 5, "Expenses:Shopping:Electronics", between(1500, 14000), on(between(1, 28)), "Amazon.in"]);
  cardTasks.push([sbiCard, card2Cycle, 5, "Expenses:Entertainment", between(400, 1800), on(between(1, 28)), "BookMyShow"]);
  cardTasks.push([sbiCard, card2Cycle, 5, "Expenses:Health:Fitness", 2500, on(2), "Cult.fit membership"]);
  for (const [card, cycles, sd, category, amt, dt, narration] of cardTasks) {
    if (!ok(dt)) continue;
    must(await spend(card, category, amt, dt, narration), `card spend ${narration}`);
    const key = cycleKey(dt, sd);
    cycles.set(key, (cycles.get(key) ?? 0) + amt);
    counts.cardSpends++;
  }

  // Card bills: pay last cycle's statement before its due date.
  const monthKey = m.toMonthKey();
  const due1 = on(25);
  const bill1 = card1Cycle.get(m.plusMonths(-1).toMonthKey()) ?? 0;
  if (bill1 > 0 && ok(due1)) {
    must(await s.cards.pay.execute({ userId, fromAccountId: salaryAcc, cardAccountId: hdfcCard, amount: rupees(bill1), postedOn: due1 }), "pay HDFC card");
    counts.cardPayments++;
  }
  const due2 = on(20);
  const bill2 = card2Cycle.get(monthKey) ?? 0;
  if (bill2 > 0 && ok(due2)) {
    // The SBI card revolves part of the balance now and then, so minimum dues matter.
    const pay = mo % 3 === 0 ? Math.round(bill2 * 0.4) : bill2;
    must(await s.cards.pay.execute({ userId, fromAccountId: savingsAcc, cardAccountId: sbiCard, amount: rupees(pay), postedOn: due2 }), "pay SBI card");
    counts.cardPayments++;
  }

  // Sweep: salary to savings.
  const sweep = on(6);
  if (ok(sweep)) {
    must(await transfer(salaryAcc, savingsAcc, 30000, sweep, "Self transfer to SBI savings"), "sweep");
    must(await transfer(salaryAcc, cashAcc, 5000, on(2), "ATM withdrawal"), "atm");
    must(await transfer(savingsAcc, walletAcc, 1000, on(13), "Paytm wallet top-up"), "wallet");
    counts.transfers += 3;
  }
}

/* ═══ 6. Budgets ══════════════════════════════════════════════════════ */
console.log("  · 6. Budgets");

const BUDGETS: [string, number][] = [
  ["Expenses:Food:Groceries", 12000], ["Expenses:Food:Eating Out", 6000], ["Expenses:Shopping", 12000],
  ["Expenses:Transport", 7000], ["Expenses:Entertainment", 2500], ["Expenses:Utilities", 6500], ["Expenses:Travel", 15000],
];
for (const [code, limit] of BUDGETS) {
  await s.repositories.budgets.upsert(userId, { accountId: cat(code), month: null, limit: rupees(limit), warnAtPercent: Percentage.of("80"), carryover: false });
}
await s.repositories.budgets.upsert(userId, { accountId: cat("Expenses:Food:Groceries"), month: TODAY.toMonthKey(), limit: rupees(15000), warnAtPercent: Percentage.of("85"), carryover: false });

/* ═══ 7. Deposits, PPF, EPF, NPS ══════════════════════════════════════ */
console.log("  · 7. Deposits, PPF, EPF, NPS");

const fd1 = must(await s.lending.openDeposit.execute({ userId, name: "SBI FD 2Y", kind: "FIXED_DEPOSIT", institution: "State Bank of India", openedOn: d("2025-01-10"), principal: rupees(200000), maturesOn: d("2027-01-10"), rate: Rate.annual("7.1"), compounding: "QUARTERLY" as never, payout: "CUMULATIVE", fundedFromAccountId: savingsAcc }), "FD 1").accountId;
must(await s.lending.openDeposit.execute({ userId, name: "HDFC Tax Saver FD", kind: "FIXED_DEPOSIT", institution: "HDFC Bank", openedOn: d("2025-03-20"), principal: rupees(150000), maturesOn: d("2030-03-20"), rate: Rate.annual("7.0"), compounding: "QUARTERLY" as never, payout: "CUMULATIVE", fundedFromAccountId: salaryAcc }), "FD 2");
const rd = must(await s.lending.openDeposit.execute({ userId, name: "ICICI RD", kind: "RECURRING_DEPOSIT", institution: "ICICI Bank", openedOn: d("2025-02-05"), instalment: rupees(10000), months: 24, maturesOn: d("2027-02-05"), rate: Rate.annual("6.9"), compounding: "QUARTERLY" as never }), "RD").accountId;
for (let dt = d("2025-02-05"); !dt.isAfter(TODAY); dt = dt.plusMonths(1)) {
  must(await transfer(iciciAcc, rd, 10000, dt, "RD instalment"), "RD instalment");
}
void fd1;
await soft("book FD interest", () => s.lending.bookAccruedInterest.execute({ userId, accountId: fd1, asOf: TODAY }));

const ppf = must(await s.lending.openDeposit.execute({ userId, name: "PPF SBI", kind: "PPF", institution: "State Bank of India", openedOn: d("2019-04-10"), principal: rupees(420000), rate: Rate.annual("7.1") }), "PPF").accountId;
const epf = must(await s.lending.openDeposit.execute({ userId, name: "EPF Acme", kind: "EPF", institution: "EPFO", openedOn: d("2016-07-01"), principal: rupees(980000), rate: Rate.annual("8.25") }), "EPF").accountId;
const nps = must(await s.lending.openDeposit.execute({ userId, name: "NPS Tier I", kind: "NPS", institution: "Protean CRA", openedOn: d("2021-05-01"), principal: rupees(310000), npsTier: "TIER_I" }), "NPS").accountId;
for (const [fyLabel, on] of [["2024-25", "2025-01-20"], ["2025-26", "2025-12-20"], ["2026-27", "2026-07-20"]] as const) {
  const fy = FinancialYear.parse(fyLabel);
  must(await s.lending.recordContribution.execute({ userId, accountId: ppf, financialYear: fy, amount: rupees(150000), fromAccountId: savingsAcc, postedOn: d(on) }), "PPF contribution");
  must(await s.lending.recordContribution.execute({ userId, accountId: epf, financialYear: fy, employee: rupees(fyLabel === "2024-25" ? 86400 : 97200), employer: rupees(fyLabel === "2024-25" ? 86400 : 97200) }), "EPF contribution");
  must(await s.lending.recordContribution.execute({ userId, accountId: nps, financialYear: fy, amount: rupees(50000), fromAccountId: iciciAcc, postedOn: d(on).plusDays(5) }), "NPS contribution");
  await soft("PPF rate", () => s.lending.setSchemeRate.execute({ userId, schemeKey: "PPF", financialYear: fy, rate: Rate.annual("7.1") }));
  await soft("EPF rate", () => s.lending.setSchemeRate.execute({ userId, schemeKey: "EPF", financialYear: fy, rate: Rate.annual("8.25") }));
}
for (const [scheme, units] of [["E", "6120.4512"], ["C", "3810.2201"], ["G", "2954.9087"]] as const) {
  await soft(`NPS units ${scheme}`, () => s.lending.setNpsUnits.execute({ userId, accountId: nps, scheme, units: Quantity.fromString(units) }));
}

/* ═══ 8. Loans ═══════════════════════════════════════════════════════ */
console.log("  · 8. Loans");

const loanCounts = { instalments: 0, prepayments: 0 };
const openLoan = async (name: string, kind: "HOME" | "VEHICLE", institution: string, principal: number, rate: string, periods: number, disbursedOn: string) => {
  const disbursed = d(disbursedOn);
  const loan = must(await s.lending.openLoan.execute({ userId, name, kind, institution, principal: rupees(principal), annualRate: Rate.annual(rate), periods, frequency: "MONTHLY", disbursedOn: disbursed, firstPaymentOn: disbursed.plusMonths(1) }), `loan ${name}`);
  return { ...loan, disbursed };
};
const homeLoan = await openLoan("SBI Home Loan", "HOME", "State Bank of India", 6500000, "8.5", 240, "2024-12-10");
const carLoan = await openLoan("HDFC Car Loan", "VEHICLE", "HDFC Bank", 700000, "9.2", 60, "2025-03-15");
for (const loan of [homeLoan, carLoan]) {
  for (let period = 1; ; period++) {
    const due = loan.disbursed.plusMonths(period);
    if (due.isAfter(TODAY)) break;
    must(await s.lending.recordInstalment.execute({ userId, loanAccountId: loan.accountId, fromAccountId: salaryAcc, period, paidOn: due }), `instalment ${period}`);
    loanCounts.instalments++;
    if (loan === homeLoan && period === 12) {
      must(await s.lending.recordPrepayment.execute({ userId, loanAccountId: loan.accountId, fromAccountId: savingsAcc, amount: rupees(300000), paidOn: due.plusDays(5), reduces: "TERM" }), "prepayment");
      loanCounts.prepayments++;
    }
  }
}

/* ═══ 9. Investments ═════════════════════════════════════════════════ */
console.log("  · 9. Investments");

const platformList = await s.repositories.platforms.list(userId, { includeArchived: true });
const platformId = (needle: RegExp) => platformList.find((p) => needle.test(p.name))?.id ?? null;
const zerodha = platformId(/zerodha/i);
const groww = platformId(/groww/i) ?? platformId(/kuvera|coin/i);
const goldPlatform = platformId(/safegold|mmtc|augmont|tanishq/i);

// Price paths: one price per calendar day, a deterministic random walk ending today.
const pathStart = d("2024-06-01");
function pricePath(base: number, drift: number, vol: number): Map<string, number> {
  const path = new Map<string, number>();
  let price = base;
  for (let day = pathStart; !day.isAfter(TODAY); day = day.plusDays(1)) {
    price = Math.max(price * (1 + drift / 365 + (rand() - 0.5) * vol), base * 0.3);
    path.set(day.toISO(), Number(price.toFixed(2)));
  }
  return path;
}

type Holding = { id: InstrId; path: Map<string, number>; quoteType: "CLOSE" | "NAV"; symbol: string };
const holdings: Holding[] = [];
const invCounts = { instruments: 0, buys: 0, sells: 0, quotes: 0, bars: 0 };

async function addInstrument(symbol: string, name: string, kind: string, isin: string | null, exchange: string | null, institutionId: unknown, path: Map<string, number>, quoteType: "CLOSE" | "NAV") {
  const added = must(await s.investing.addInstrument.execute({ userId, symbol, name, kind: kind as never, isin, exchange, currency: Currency.reporting, institutionId: institutionId as never }), `instrument ${symbol}`);
  invCounts.instruments++;
  const holding = { id: added.instrumentId, path, quoteType, symbol };
  holdings.push(holding);
  return holding;
}
async function buy(h: Holding, qty: string, on: Day, from: AcctId, charges = 0) {
  const price = h.path.get(on.toISO())!;
  must(await s.investing.recordBuy.execute({ userId, instrumentId: h.id, fromAccountId: from, quantity: Quantity.fromString(qty), pricePerUnit: rupees(price), tradedOn: on, charges: charges ? rupees(charges) : undefined }), `buy ${h.symbol}`);
  invCounts.buys++;
}

// Weekday on or after a date, for exchange trades.
const weekday = (dt: Day) => { let x = dt; while ([0, 6].includes(new Date(`${x.toISO()}T00:00:00Z`).getUTCDay())) x = x.plusDays(1); return x; };

const STOCKS: [string, string, string, number, number][] = [
  ["RELIANCE", "Reliance Industries Ltd", "INE002A01018", 1280, 0.12],
  ["HDFCBANK", "HDFC Bank Ltd", "INE040A01034", 1650, 0.14],
  ["INFY", "Infosys Ltd", "INE009A01021", 1780, 0.06],
  ["TCS", "Tata Consultancy Services Ltd", "INE467B01029", 3900, 0.02],
  ["ITC", "ITC Ltd", "INE154A01025", 455, 0.08],
];
for (const [symbol, name, isin, base, drift] of STOCKS) {
  const h = await addInstrument(symbol, name, "LISTED_EQUITY", isin, "NSE", zerodha, pricePath(base, drift, 0.035), "CLOSE");
  const qtyBase = Math.max(2, Math.round(60000 / base));
  for (const [i, on] of ["2024-11-18", "2025-04-07", "2025-10-13", "2026-05-11"].entries()) {
    const day = weekday(d(on));
    await buy(h, String(qtyBase + i * 2), day, savingsAcc, 20);
  }
}
// One sale, so realised-gains / tax screens have data.
{
  const itc = holdings.find((h) => h.symbol === "ITC")!;
  const day = weekday(d("2026-02-16"));
  must(await s.investing.recordSell.execute({ userId, instrumentId: itc.id, toAccountId: savingsAcc, quantity: Quantity.fromString("100"), pricePerUnit: rupees(itc.path.get(day.toISO())!), tradedOn: day, charges: rupees(45) }), "sell ITC");
  invCounts.sells++;
}
const etf = await addInstrument("NIFTYBEES", "Nippon India ETF Nifty 50 BeES", "ETF", "INF204KB14I2", "NSE", zerodha, pricePath(255, 0.11, 0.022), "CLOSE");
await buy(etf, "200", weekday(d("2025-01-06")), savingsAcc, 15);
await buy(etf, "150", weekday(d("2026-01-05")), savingsAcc, 15);

// Mutual fund SIPs (monthly, 5th).
const FUNDS: [string, string, string, string, number, number, number][] = [
  ["PPFAS-FLEXI-DG", "Parag Parikh Flexi Cap Fund - Direct Plan - Growth", "MUTUAL_FUND", "INF879O01027", 78, 0.15, 10000],
  ["UTI-NIFTY50-DG", "UTI Nifty 50 Index Fund - Direct Plan - Growth", "INDEX_FUND", "INF789F1AUV3", 158, 0.12, 7500],
  ["MIRAE-ELSS-DG", "Mirae Asset ELSS Tax Saver Fund - Direct Plan - Growth", "ELSS_FUND", "INF769K01DM9", 48, 0.13, 5000],
  ["HDFC-LIQUID-DG", "HDFC Liquid Fund - Direct Plan - Growth", "LIQUID_FUND", "INF179KB1HP9", 4900, 0.068, 0],
];
for (const [symbol, name, kind, isin, nav, drift, sip] of FUNDS) {
  const h = await addInstrument(symbol, name, kind, isin, null, groww, pricePath(nav, drift, kind === "LIQUID_FUND" ? 0.0004 : 0.018), "NAV");
  if (sip > 0) {
    for (let dt = d("2024-11-05"); !dt.isAfter(TODAY); dt = dt.plusMonths(1)) {
      const price = h.path.get(dt.toISO())!;
      const units = (sip / price).toFixed(3);
      must(await s.investing.recordBuy.execute({ userId, instrumentId: h.id, fromAccountId: salaryAcc, quantity: Quantity.fromString(units), pricePerUnit: rupees(price), consideration: rupees(sip), tradedOn: dt, narration: `SIP ${name}` } as never), `SIP ${symbol}`);
      invCounts.buys++;
    }
  } else {
    await buy(h, "20", d("2025-08-14"), savingsAcc);
  }
}

// Gold: digital gold grams + a Sovereign Gold Bond.
const gold = await addInstrument("GOLD24K-DEMO", "Digital Gold 24K (demo)", "DIGITAL_GOLD", null, null, goldPlatform, pricePath(7400, 0.2, 0.012), "CLOSE");
for (const on of ["2024-11-01", "2025-05-02", "2025-10-20", "2026-08-07"]) {
  const day = d(on);
  const price = gold.path.get(day.toISO())!;
  const grams = "5.0000";
  must(await s.investing.recordBuy.execute({ userId, instrumentId: gold.id, fromAccountId: savingsAcc, quantity: Quantity.fromString(grams), pricePerUnit: rupees(price), tradedOn: day, narration: `Bought ${grams}g digital gold` }), "buy gold");
  invCounts.buys++;
}
const sgb = await addInstrument("SGBDEC2028", "SGB 2020-21 Series IX", "SOVEREIGN_GOLD_BOND", "IN0020200302", "NSE", zerodha, pricePath(7600, 0.2, 0.012), "CLOSE");
await buy(sgb, "10", weekday(d("2025-02-10")), savingsAcc);

// Prices: weekly + latest quotes, daily bars for the analysis screens. Manual source; no network.
const ingestedAt = new Date();
for (const h of holdings) {
  const quotes: unknown[] = [];
  const bars: unknown[] = [];
  let prev: number | null = null;
  for (const [day, close] of h.path) {
    const dt = d(day);
    const weekend = [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
    if (!weekend && h.quoteType === "CLOSE") {
      const open = prev ?? close;
      bars.push({
        instrumentId: h.id.value, asOf: dt, granularity: "DAY" as const,
        open: UnitPrice.of(open.toFixed(2)), high: UnitPrice.of((Math.max(open, close) * 1.006).toFixed(2)),
        low: UnitPrice.of((Math.min(open, close) * 0.994).toFixed(2)), close: UnitPrice.of(close.toFixed(2)),
        volume: BigInt(between(100000, 5000000)), currency: Currency.reporting, providerId: "manual", ingestedAt,
      });
    }
    if (!weekend || h.quoteType === "CLOSE") prev = close;
    const isLatest = day === TODAY.toISO();
    if (!weekend && (dt.day % 7 === 1 || isLatest || dt.plusDays(7).isAfter(TODAY))) {
      quotes.push({ instrumentId: h.id.value, asOf: dt, quoteType: h.quoteType, price: UnitPrice.of(close.toFixed(4)), providerId: "manual", sourceType: "MANUAL" as const, ingestedAt });
      if (h.quoteType === "NAV") quotes.push({ instrumentId: h.id.value, asOf: dt, quoteType: "CLOSE" as const, price: UnitPrice.of(close.toFixed(4)), providerId: "manual", sourceType: "MANUAL" as const, ingestedAt });
    }
  }
  await s.repositories.quotes.append(quotes as never);
  invCounts.quotes += quotes.length;
  if (bars.length) {
    await soft(`bars ${h.symbol}`, () => s.repositories.bars.append(bars as never));
    invCounts.bars += bars.length;
  }
}

/* ═══ 10. Insurance, commitments ═════════════════════════════════════ */
console.log("  · 10. Insurance, commitments");

const insurer = new CreateInsurancePolicy(new DrizzleInsuranceWriter(db, ctx));
const POLICIES: [string, string, string, number, number, string][] = [
  ["HEALTH", "HDFC ERGO Optima Secure", "Self + spouse", 1000000, 18500, "2025-01-15"],
  ["TERM_LIFE", "ICICI Pru iProtect Smart", "Self", 15000000, 16800, "2023-08-01"],
  ["MOTOR", "Tata AIG Motor Secure", "Hyundai Creta", 1050000, 21400, "2025-03-15"],
  ["PERSONAL_ACCIDENT", "Bajaj Allianz PA Shield", "Self", 2500000, 2100, "2024-12-01"],
];
for (const [kind, name, insured, cover, premium, start] of POLICIES) {
  must(await insurer.execute({ userId, fields: { kind: kind as never, insurer: name, insured, sumInsured: rupees(cover), currency: Currency.reporting, premiumSchedule: new Recurrence({ cadence: "ANNUAL", anchor: d(start), endsOn: null, cancelNotice: null }), premium: new PriceSteps([{ from: d(start), amount: rupees(premium) }]), endsOn: null } }), `policy ${name}`);
  for (let dt = d(start); !dt.isAfter(TODAY); dt = dt.plusMonths(12)) {
    if (dt.isBefore(START)) continue;
    must(await spend(iciciAcc, "Expenses:Insurance", premium, dt, `${name} premium`), "premium");
  }
}
const committer = new CreateCommitment(new DrizzleCommitmentWriter(db, ctx));
const COMMITMENTS: [string, string, "MONTHLY" | "ANNUAL", number, string, boolean, string | null][] = [
  ["Netflix Standard", "STREAMING", "MONTHLY", 499, "2024-11-08", true, null],
  ["Spotify Premium", "STREAMING", "MONTHLY", 119, "2024-11-12", true, null],
  ["Amazon Prime", "MEMBERSHIP", "ANNUAL", 1499, "2025-02-01", true, null],
  ["Jio Postpaid", "MOBILE", "MONTHLY", 399, "2024-11-11", true, null],
  ["Airtel Xstream Fiber", "BROADBAND", "MONTHLY", 999, "2024-11-10", true, null],
  ["Coursera Plus", "EDUCATION", "ANNUAL", 33000, "2025-06-01", false, "2026-05-31"],
  ["Google One 200GB", "SOFTWARE", "ANNUAL", 650, "2025-09-03", true, null],
];
for (const [name, kind, cadence, price, start, autoRenews, endsOn] of COMMITMENTS) {
  must(await committer.execute({ userId, fields: { name, kind: kind as never, currency: Currency.reporting, schedule: new Recurrence({ cadence, anchor: d(start), endsOn: endsOn ? d(endsOn) : null, cancelNotice: Days(3) }), price: new PriceSteps([{ from: d(start), amount: rupees(price) }]), autoRenews, endsOn: endsOn ? d(endsOn) : null } }), `commitment ${name}`);
}
for (const m of months) {
  const dt = iso(m.year, m.month, 8);
  if (!dt.isAfter(TODAY)) { must(await spend(hdfcCard, "Expenses:Entertainment:Subscriptions", 499, dt, "NETFLIX.COM"), "netflix"); counts.cardSpends++; }
}

/* ═══ 11. Physical assets ════════════════════════════════════════════ */
console.log("  · 11. Physical assets");

const physWriter = new DrizzlePhysicalAssetWriter(db, ctx);
const createAsset = new CreatePhysicalAsset(s.ledger.openAccount, physWriter);
const flat = must(await createAsset.execute({ userId, name: "2BHK Flat Whitefield", kind: "REAL_ESTATE", purchase: { on: d("2024-12-10"), price: rupees(8500000) }, model: null, firstValuation: { on: d("2024-12-10"), value: rupees(8500000), source: "PURCHASE_PRICE" } }), "flat");
await soft("flat valuation", () => new AssertPhysicalValuation(physWriter).execute({ userId, accountId: flat, on: d("2026-09-30"), value: rupees(9350000), source: "MARKET_COMPARABLE", note: "Similar units in the society" }));
must(await createAsset.execute({ userId, name: "Hyundai Creta SX", kind: "VEHICLE", purchase: { on: d("2025-03-15"), price: rupees(1450000) }, model: { kind: "SCHEDULE", scheduleId: "MOTOR_IDV" } as never }), "car");
await soft("laptop", () => createAsset.execute({ userId, name: "MacBook Pro 14", kind: "OTHER", purchase: { on: d("2025-07-20"), price: rupees(199900) }, model: { kind: "STRAIGHT", rate: Percentage.of("25"), floor: Percentage.of("10"), basis: "Income-tax block rate approximation" } as never, firstValuation: { on: d("2025-07-20"), value: rupees(199900), source: "PURCHASE_PRICE" } }));

/* ═══ 12. Card minimum due, projection, CPI, allocation ═══════════════ */
console.log("  · 12. Card minimum due, projection, CPI, allocation");

{
  // Latest closed SBI statement: statement day 5.
  let through = iso(TODAY.year, TODAY.month, 5);
  if (!through.isBefore(TODAY)) through = through.plusMonths(-1);
  await soft("card minimum due", () => new RecordCardMinimumDue(new ViewCard(s.repositories.accounts, s.repositories.journal, s.repositories.balances, s.repositories.cardTerms), new DrizzleCardMinimumDueWriter(db, ctx)).execute({ userId, accountId: sbiCard, statementThrough: through.toISO(), amount: "1250.00", asOf: TODAY }));
}

const parsed = parseAssumptionsForm({ retirementAge: "55", horizonAge: "85", inflation: "6", withdrawalRate: "3.5", monthlyContribution: "45000", equityShare: "65", blockYears: "5", npsAnnuityShareNonGovt: "40", npsAnnuityShareGovt: "40", npsVerifiedOn: "2026-10-01" });
if (!parsed.ok) throw new Error(`assumptions: ${JSON.stringify(parsed.fieldErrors)}`);
must(await new SaveProjectionAssumptions(new DrizzleProjectionAssumptionStore(db), new DrizzleOwnerProfileStore(db), clock).execute({ userId, changes: parsed.changes }), "projection assumptions");

const cpi = new RecordCpiPoint(new DrizzleCpiSeriesWriter(db, ctx));
for (let i = 0; i < 12; i++) {
  const month = d("2025-09-01").plusMonths(i);
  if (!month.isBefore(TODAY.plusMonths(-1))) break;
  const key = month.toMonthKey();
  const base = expectedBase(key);
  const index = base === "2012" ? (196 + i * 0.6).toFixed(1) : (101 + i * 0.4).toFixed(1);
  await soft(`cpi ${key}`, () => cpi.execute({ userId, month: key, base, index, source: "MoSPI press release (demo figure)" }));
}

{
  const byShare: [string, string][] = [["RELIANCE", "10"], ["HDFCBANK", "12"], ["INFY", "8"], ["TCS", "5"], ["ITC", "5"], ["NIFTYBEES", "15"], ["PPFAS-FLEXI-DG", "20"], ["UTI-NIFTY50-DG", "10"], ["MIRAE-ELSS-DG", "5"], ["GOLD24K-DEMO", "10"]];
  const sleeves = byShare.map(([symbol, share]) => ({ id: holdings.find((h) => h.symbol === symbol)!.id.value, share }));
  await soft("target allocation", () => new RecordTargetAllocation(new DrizzleTargetAllocationWriter(db, ctx)).execute({ userId, sleeves }));
  await soft("rebalancing band", () => new RecordRebalancingBand(new DrizzleRebalancingBandWriter(db, ctx)).execute({ userId, absolute: "6", relative: "30" }));
}

/* ═══ 13. Derived data (left to the app) ═══════════════════════════════ */

// Net-worth snapshots are a cache the balance query fills on first read (the
// dashboard). Computing them here made libSQL's native module crash intermittently
// later in the same process on Windows, so the seed leaves them to the app.
// The standing tier is not seeded: with this data the composite is refused ("no tier
// to remember"), and running it here triggered the same libSQL teardown crash.

/* ═══ 14. Done ═══════════════════════════════════════════════════════ */

console.log("  activity:", JSON.stringify({ ...counts, ...loanCounts, ...invCounts }));
if (warnings.length) console.log(`  skipped/warnings:\n    - ${warnings.join("\n    - ")}`);
// Completion marker for the runner, written once every write has committed. libSQL's
// native module can crash on Windows later in a long process (0xC0000005), so the
// read-only verification runs in its own process.
(await import("node:fs")).writeFileSync("tmp/seed-demo.done", new Date().toISOString());
process.exit(0);

async function verify(id: string): Promise<void> {
  const [cred] = await db.select().from(schema.authAccounts).where(eq(schema.authAccounts.userId, id));
  console.log(`  password verifies: ${await verifyPassword({ hash: cred!.password!, password: DEMO_PASSWORD })}`);
  for (const { name, col } of await ownedTables()) {
    const rows = await db.all<{ n: number }>(sql.raw(`select count(*) as n from "${name}" where "${col}" = '${id}'`));
    if ((rows[0]?.n ?? 0) > 0) console.log(`  ${name}: ${rows[0]!.n}`);
  }
  for (const t of ["price_quotes", "price_bars"]) {
    const rows = await db.all<{ n: number }>(sql.raw(`select count(*) as n from "${t}" where instrument_id in (select id from instruments where user_id = '${id}')`));
    console.log(`  ${t}: ${rows[0]?.n ?? 0}`);
  }
  console.log(`demo seed verified — sign in as ${DEMO_EMAIL} / ${DEMO_PASSWORD}`);
}

/** Every table with a user_id / userId column, in one statement. */
async function ownedTables(): Promise<{ name: string; col: string }[]> {
  return db.all<{ name: string; col: string }>(sql.raw(
    "select m.name as name, p.name as col from sqlite_master m join pragma_table_info(m.name) p " +
    "where m.type = 'table' and m.name not like 'sqlite%' and p.name in ('user_id', 'userId') order by m.name",
  ));
}

/* ── reset ── */
async function wipeUser(id: string): Promise<void> {
  await db.run(sql.raw("PRAGMA foreign_keys = OFF"));
  const owned = await ownedTables();
  // Instruments' quotes/bars carry no user column; remove them through the instrument.
  for (const t of ["price_quotes", "price_bars"]) {
    await db.run(sql.raw(`delete from "${t}" where instrument_id in (select id from instruments where user_id = '${id}')`));
  }
  await db.run(sql.raw(`delete from postings where transaction_id in (select id from transactions where user_id = '${id}')`));
  // Triggers guard some tables against deletes; drop them for the wipe only, by recreating after.
  const triggers = await db.all<{ name: string; sql: string }>(sql.raw("select name, sql from sqlite_master where type='trigger'"));
  for (const t of triggers) await db.run(sql.raw(`drop trigger "${t.name}"`));
  try {
    for (const { name, col } of owned) {
      if (name === "user") continue;
      await db.run(sql.raw(`delete from "${name}" where "${col}" = '${id}'`));
    }
    await db.run(sql.raw(`delete from "user" where id = '${id}'`));
  } finally {
    for (const t of triggers) await db.run(sql.raw(t.sql));
    await db.run(sql.raw("PRAGMA foreign_keys = ON"));
  }
}

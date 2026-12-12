/**
 * Accounts analytics formulas (_architecture/requirements/accounts-analytics.md).
 * Every metric: normal case plus the edge cases no data / single month /
 * negative balance / no minimum balance.
 */
import {
  ACCOUNT_KEYWORDS,
  HEALTH_WEIGHTS,
  bankCharges,
  bucketBalances,
  cashRunwayMonths,
  cashWithdrawals,
  chooseGranularity,
  denseBalances,
  detectRecurring,
  detectSalary,
  divRound,
  healthScore,
  idleCash,
  interestEarned,
  largestMovements,
  lastMonths,
  lowBalanceDays,
  lowestPerMonth,
  monthlyAverageBalance,
  monthlyInOut,
  normaliseDescription,
  spendingPace,
  stabilityScore,
  topCategories,
  averageDailyBalance,
  type Movement,
} from "@/domain/account-analytics";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const mv = (date: string, amount: bigint, description = "x", extra: Partial<Movement> = {}): Movement => ({
  accountId: "a", date, amount, description, categoryCode: null, categoryName: null, external: true, ...extra,
});

section("integer helpers");
check("divRound half away from zero", divRound(5n, 2n), 3n);
check("divRound negative", divRound(-5n, 2n), -3n);
check("divRound by zero is 0", divRound(5n, 0n), 0n);
checkDeep("lastMonths wraps the year", lastMonths("2026-02", 3), ["2025-12", "2026-01", "2026-02"]);

section("dense balances + bucketing");
{
  const dense = denseBalances(["a", "b"], new Map([["a", 100n]]), [
    { accountId: "a", date: "2026-01-02", delta: -150n },
    { accountId: "b", date: "2026-01-03", delta: 40n },
    { accountId: "a", date: "2025-12-31", delta: 999n }, // before window: ignored
  ], "2026-01-01", "2026-01-04");
  checkDeep("carry forward, negative allowed", dense.byAccount.get("a"), [100n, -50n, -50n, -50n]);
  checkDeep("account without opening starts at 0", dense.byAccount.get("b"), [0n, 0n, 40n, 40n]);
  checkDeep("lowest per month (combined)", lowestPerMonth(dense), [{ month: "2026-01", date: "2026-01-02", balance: -50n }]);
  const empty = denseBalances([], new Map(), [], "2026-01-01", "2026-01-04");
  checkDeep("no accounts → no points", bucketBalances(empty, "2026-01-01").map((p) => p.values), [{}, {}, {}, {}]);
  check("granularity day <= 400", chooseGranularity(400), "day");
  check("granularity week", chooseGranularity(1000), "week");
  check("granularity month", chooseGranularity(5000), "month");
  const long = denseBalances(["a"], new Map(), [], "2020-01-01", "2026-12-13");
  const points = bucketBalances(long, "2020-01-01");
  checkTrue("long window stays <= ~400 points", points.length <= 400);
  check("last point is today", points[points.length - 1].date, "2026-12-13");
  const weekly = bucketBalances(denseBalances(["a"], new Map(), [], "2025-01-01", "2026-12-13"), "2025-01-01");
  checkTrue("weekly bucket count", weekly.length <= 110 && weekly.length >= 100);
}

section("monthly in/out excludes transfers");
{
  const flows = monthlyInOut([
    mv("2026-01-05", 1000n),
    mv("2026-01-06", -300n),
    mv("2026-01-07", -500n, "to savings", { external: false }),
    mv("2026-02-01", -200n),
  ], ["2026-01", "2026-02", "2026-03"]);
  checkDeep("per month", flows, [
    { month: "2026-01", in: 1000n, out: 300n, net: 700n },
    { month: "2026-02", in: 0n, out: 200n, net: -200n },
    { month: "2026-03", in: 0n, out: 0n, net: 0n },
  ]);
  checkDeep("no data → zero months", monthlyInOut([], ["2026-01"]), [{ month: "2026-01", in: 0n, out: 0n, net: 0n }]);
}

section("largest movements / categories / interest");
{
  const ms = [
    mv("2026-12-01", 5000n, "salary"), mv("2026-12-02", -100n, "tea", { categoryCode: "Expenses:Food", categoryName: "Food" }),
    mv("2026-12-03", -900n, "rent", { categoryCode: "Expenses:Housing:Rent", categoryName: "Rent" }),
    mv("2026-12-04", -9000n, "self", { external: false }),
    mv("2026-12-05", 42n, "int", { categoryCode: "Income:Investing:Interest", categoryName: "Interest" }),
  ];
  const big = largestMovements(ms, "2026-12-01", "2026-12-31", 1);
  check("largest out ignores transfers", big.out[0].description, "rent");
  check("largest in", big.in[0].description, "salary");
  const cats = topCategories(ms, "2026-12-01", "2026-12-31", 1);
  checkDeep("top 1 + Other", cats.map((c) => [c.name, c.amount]), [["Rent", 900n], ["Other", 100n]]);
  check("share is ratio of total", cats[0].share, 0.9);
  checkDeep("no spending → no categories", topCategories([], "2026-12-01", "2026-12-31"), []);
  check("interest earned", interestEarned(ms, "2026-01-01", "2026-12-31"), 42n);
  check("interest none", interestEarned([], "2026-01-01", "2026-12-31"), 0n);
}

section("1. MAB vs minimum");
{
  const s = monthlyAverageBalance("a", [1000n, 1000n, 0n], 30, 1000n);
  check("mab so far", s.mabSoFar, 667n);
  check("projected = (sum + current × left)/days", s.projected, 67n);
  check("shortfall", s.shortfall, 933n);
  check("top up per remaining day (933 × 30 / 27, rounded)", s.topUpPerDay, 1037n);
  const ok = monthlyAverageBalance("a", [5000n], 31, 1000n);
  check("compliant → no shortfall", ok.shortfall, 0n);
  check("compliant → no top-up", ok.topUpPerDay, null);
  const none = monthlyAverageBalance("a", [-500n, -500n], 30, null);
  check("no minimum → shortfall 0", none.shortfall, 0n);
  check("negative balance projected", none.projected, -500n);
  const empty = monthlyAverageBalance("a", [], 30, 1000n);
  check("no data → projected 0, short by min", empty.shortfall, 1000n);
}

section("2. low-balance days");
check("below minimum", lowBalanceDays([500n, 1500n, 999n], 1000n), 2);
check("no minimum → below zero", lowBalanceDays([-1n, 0n, 10n], null), 1);
check("no data", lowBalanceDays([], 1000n), 0);

section("3. runway + idle cash");
check("runway", cashRunwayMonths(30000n, [10000n, 10000n, 10000n]), 3);
check("runway rounds to 0.1", cashRunwayMonths(10000n, [3000n]), 3.3);
check("runway no outflow → null", cashRunwayMonths(10000n, []), null);
check("runway zero outflows → null", cashRunwayMonths(10000n, [0n, 0n]), null);
check("runway negative balance → 0", cashRunwayMonths(-5n, [100n]), 0);
check("idle cash above 6 months", idleCash(70000n, [10000n], 6), 10000n);
check("idle cash none", idleCash(50000n, [10000n], 6), 0n);
check("idle cash no data", idleCash(50000n, []), 0n);

section("4. recurring detection");
{
  const netflix = ["2026-01-05", "2026-02-05", "2026-03-06", "2026-04-05"].map((d, i) => mv(d, -64900n - BigInt(i), `NETFLIX.COM ${d} REF${i}`));
  const found = detectRecurring(netflix);
  check("found one", found.length, 1);
  check("cadence ~monthly (median of 31,29,30)", found[0].cadenceDays, 30);
  check("typical median", found[0].typical, 64902n);
  check("next expected", found[0].nextExpected, "2026-05-05");
  check("two hits only → none", detectRecurring(netflix.slice(0, 2)).length, 0);
  const jumpy = [mv("2026-01-01", -100n, "gym"), mv("2026-01-08", -100n, "gym"), mv("2026-03-20", -100n, "gym")];
  check("irregular gap → none", detectRecurring(jumpy).length, 0);
  const amounts = [mv("2026-01-01", -100n, "gym"), mv("2026-02-01", -100n, "gym"), mv("2026-03-01", -150n, "gym")];
  check("amount outside 10% → none", detectRecurring(amounts).length, 0);
  check("normalise strips digits/rails", normaliseDescription("UPI/1234/Swiggy Ltd/ok"), "swiggy ltd ok");
  check("no data", detectRecurring([]).length, 0);
}

section("5. bank charges & bounces");
{
  const c = bankCharges([
    mv("2026-03-01", -59000n, "NACH RTN CHG", { external: false }),
    mv("2026-03-02", -1770n, "SMS CHG QTR"),
    mv("2026-03-03", -500n, "Swiggy"),
    mv("2026-03-04", 1770n, "SMS CHG reversal"),
  ], "2026-01-01", "2026-12-31");
  check("bounce counted", c.bounces.count, 1);
  check("charge counted", c.charges.total, 1770n);
  check("credits ignored", c.items.length, 2);
  const own = bankCharges([mv("2026-03-05", -5000n, "AMC transfer to SBI", { external: false })], "2026-01-01", "2026-12-31");
  check("own-account transfer with a charge word is not a charge", own.charges.count, 0);
  check("no data", bankCharges([], "2026-01-01", "2026-12-31").charges.count, 0);
  checkTrue("defaults in one constant", ACCOUNT_KEYWORDS.atm.includes("atm"));
}

section("6. salary detection");
{
  const ms = [
    mv("2026-10-01", 100000n, "ACME PAYROLL OCT", { categoryCode: "Income:Salary", categoryName: "Salary" }),
    mv("2026-11-01", 100000n, "ACME PAYROLL NOV", { categoryCode: "Income:Salary", categoryName: "Salary" }),
    mv("2026-11-03", -20000n, "rent"),
    mv("2026-11-10", -10000n, "shop"),
    mv("2026-11-20", -5000n, "shop"),
    mv("2026-11-05", 500000n, "one-off bonus"),
  ];
  const s = detectSalary(ms, "2026-12-13");
  check("day of month", s?.dayOfMonth, 1);
  check("spent within 7 days", s?.spent7, 0.2);
  check("spent within 15 days", s?.spent15, 0.3);
  check("window not elapsed → null", detectSalary(ms, "2026-11-05")?.spent7, null);
  check("single month → none", detectSalary(ms.slice(1, 2), "2026-12-13"), null);
  check("no data", detectSalary([], "2026-12-13"), null);
  const unlabelled = [mv("2026-10-28", 50000n, "NEFT INFOSYS LTD"), mv("2026-11-28", 51000n, "NEFT INFOSYS LTD")];
  check("uncategorised recurring credit", detectSalary(unlabelled, "2026-12-13")?.dayOfMonth, 28);
}

section("7. spending pace");
{
  const p = spendingPace([mv("2026-12-05", -1000n), mv("2026-11-03", -500n), mv("2026-11-20", -9999n)], "2026-12-10");
  check("MTD", p.monthToDate, 1000n);
  check("last month to same day", p.lastMonthSameDay, 500n);
  check("projection", p.projected, 3100n);
  check("change", p.change, 1);
  check("no last-month data → null change", spendingPace([mv("2026-12-05", -1000n)], "2026-12-10").change, null);
  const mar = spendingPace([mv("2026-02-28", -100n)], "2026-03-31");
  check("clamps to shorter previous month", mar.lastMonthSameDay, 100n);
}

section("8. stability + health");
{
  const steady = [1, 2, 3].map((i) => ({ month: `2026-0${i}`, in: 1000n, out: 800n, net: 200n }));
  check("steady → 100", stabilityScore(steady)?.score, 100);
  check("fewer than 3 months → null", stabilityScore(steady.slice(0, 2)), null);
  const shaky = [
    { month: "2026-01", in: 0n, out: 800n, net: -800n },
    { month: "2026-02", in: 3000n, out: 800n, net: 2200n },
    { month: "2026-03", in: 0n, out: 800n, net: -800n },
  ];
  check("irregular income scores lower", stabilityScore(shaky)?.score, 40);
  check("weights sum to 100", Object.values(HEALTH_WEIGHTS).reduce((a, b) => a + b, 0), 100);
  const full = healthScore({ savingsRate: 0.3, runwayMonths: 6, lowBalanceDays: 0, stability: 100, bounces: 0, charges: 0, minBalance: { compliant: 1, withMinimum: 1 } });
  check("perfect", full.score, 100);
  const sparse = healthScore({ savingsRate: null, runwayMonths: null, lowBalanceDays: null, stability: null, bounces: 1, charges: 0, minBalance: { compliant: 0, withMinimum: 0 } });
  check("only charges known, bounce → 0", sparse.score, 0);
  check("missing part shows null", sparse.parts.find((p) => p.part === "minBalance")?.score, null);
  const negative = healthScore({ savingsRate: -0.5, runwayMonths: 0, lowBalanceDays: 90, stability: 0, bounces: 0, charges: 2, minBalance: { compliant: 0, withMinimum: 2 } });
  check("negative savings clamps to 0; charges 50", negative.score, 5);
}

section("9. cash withdrawals");
{
  const accounts = [
    { id: "bank", name: "HDFC", kind: "BANK" as const, minBalanceMinor: null },
    { id: "cash", name: "Wallet cash", kind: "CASH" as const, minBalanceMinor: null },
  ];
  const rows = cashWithdrawals([
    mv("2026-11-02", -500000n, "ATM WDL MG ROAD", { accountId: "bank", external: false }),
    mv("2026-11-02", 500000n, "ATM WDL MG ROAD", { accountId: "cash", external: false }),
    mv("2026-11-05", -120000n, "vegetables", { accountId: "cash" }),
    mv("2026-11-06", -2000n, "Swiggy", { accountId: "bank" }),
  ], accounts, ["2026-11", "2026-12"]);
  checkDeep("month row", rows[0], { month: "2026-11", withdrawn: 500000n, withdrawals: 1, cashSpent: 120000n, untracked: 380000n });
  checkDeep("empty month", rows[1], { month: "2026-12", withdrawn: 0n, withdrawals: 0, cashSpent: 0n, untracked: 0n });
}

section("average daily balance");
check("avg", averageDailyBalance([100n, 200n, -50n]), 83n);
check("no data", averageDailyBalance([]), 0n);

done();

/**
 * Builds the Accounts-page analytics view model
 * (`_architecture/requirements/accounts-analytics.md`).
 *
 * The page stays thin: it calls {@link buildAccountsAnalytics} with the owner and
 * today, and renders. All money crosses into the view as minor-unit strings, the
 * `SeriesPoint` convention, so nothing downstream does float arithmetic on money.
 */

import type { UserId } from "@/core/kernel";
import {
  ACCOUNT_KEYWORDS,
  HEALTH_WEIGHTS,
  STABILITY_WEIGHTS,
  addDays,
  averageDailyBalance,
  bankCharges,
  bucketBalances,
  cashRunwayMonths,
  cashWithdrawals,
  chooseGranularity,
  daysBetween,
  daysInMonth,
  denseBalances,
  detectRecurring,
  detectSalary,
  healthScore,
  idleCash,
  interestEarned,
  largestMovements,
  lastMonths,
  lowBalanceDays,
  lowestPerMonth,
  monthKey,
  monthlyAverageBalance,
  monthlyInOut,
  ratio,
  shiftMonth,
  spendingPace,
  stabilityScore,
  topCategories,
  totalAt,
  type AnalyticsAccount,
  type DailyDelta,
  type Granularity,
  type HealthPart,
  type Movement,
} from "@/domain/account-analytics";

export const RANGES = ["1M", "3M", "6M", "1Y", "All"] as const;
export type RangeKey = (typeof RANGES)[number];
export const DEFAULT_RANGE: RangeKey = "6M";
export const parseRange = (value: string | undefined): RangeKey =>
  (RANGES as readonly string[]).includes(value ?? "") ? (value as RangeKey) : DEFAULT_RANGE;

export interface AnalyticsQuery {
  accounts(userId: UserId): Promise<(AnalyticsAccount & { code: string; isClosed: boolean })[]>;
  load(
    userId: UserId,
    accountIds: readonly string[],
    window: { seriesStart: string; movementsStart: string; end: string },
  ): Promise<{ openings: Map<string, bigint>; deltas: DailyDelta[]; movements: Movement[]; firstDate: string | null }>;
}

type Minor = string;

export interface MovementView {
  date: string;
  description: string;
  account: string;
  amount: Minor;
  category: string | null;
}

export interface AccountsAnalyticsView {
  today: string;
  range: RangeKey;
  granularity: Granularity;
  /** Days between the first posting and today; 0 when there is none. */
  historyDays: number;
  accounts: { id: string; name: string; kind: string; balance: Minor; share: number; minBalance: Minor | null }[];
  total: Minor;
  /** Chart points: x = ISO date, one key per account id plus `total`. */
  series: Record<string, string>[];
  /** 90 daily balances per account. */
  sparklines: Record<string, Minor[]>;
  /** Last minus first point of each sparkline (the 90-day balance change), exact minor units. */
  sparkChange: Record<string, Minor>;
  cashFlow: { month: string; in: Minor; out: Minor; net: Minor }[];
  /** Totals over the cash-flow window; `keptShare` = (in − |out|) ÷ in, null when nothing came in. */
  cashFlowTotals: { in: Minor; out: Minor; keptShare: number | null };
  thisMonth: { in: Minor; out: Minor; lastMonthNet: Minor; net: Minor };
  categories: { code: string; name: string; amount: Minor; share: number }[];
  largest: { in: MovementView[]; out: MovementView[] };
  insights: { idleCash: Minor; avgDailyBalance: Minor; interest12m: Minor; savingsRate12m: number | null };
  mab: {
    accountId: string;
    name: string;
    mabSoFar: Minor;
    projected: Minor;
    minBalance: Minor | null;
    shortfall: Minor;
    topUpPerDay: Minor | null;
    daysElapsed: number;
    daysInMonth: number;
  }[];
  recurring: { label: string; hits: number; cadenceDays: number; typical: Minor; annualCost: Minor; lastDate: string; nextExpected: string }[];
  runwayMonths: number | null;
  charges: { charges: { count: number; total: Minor }; bounces: { count: number; total: Minor }; combinedTotal: Minor; items: MovementView[] };
  salary: { label: string; dayOfMonth: number; typical: Minor; lastDate: string; spent7: number | null; spent15: number | null } | null;
  pace: { monthToDate: Minor; lastMonthSameDay: Minor; projected: Minor; change: number | null; day: number };
  lowBalance: { accounts: { name: string; days: number; threshold: Minor | null }[]; lowestPerMonth: { month: string; date: string; balance: Minor }[] };
  stability: { score: number; cvIn: number; cvOut: number; positiveMonths: number; months: number } | null;
  stabilityWeights: typeof STABILITY_WEIGHTS;
  health: { score: number | null; parts: { part: HealthPart; label: string; weight: number; score: number | null }[] };
  cash: { month: string; withdrawn: Minor; withdrawals: number; cashSpent: Minor; untracked: Minor }[];
  keywords: typeof ACCOUNT_KEYWORDS;
}

const HEALTH_LABELS: Record<HealthPart, string> = {
  savingsRate: "Savings rate",
  runway: "Cash runway",
  lowBalance: "Low-balance days",
  stability: "Stability",
  charges: "Charges & bounces",
  minBalance: "Minimum balance",
};

function rangeStart(range: RangeKey, today: string, firstDate: string | null): string {
  const month = monthKey(today);
  const sameDay = (months: number) => {
    const target = shiftMonth(month, -months);
    const day = Math.min(Number(today.slice(8, 10)), daysInMonth(target));
    return addDays(`${target}-${String(day).padStart(2, "0")}`, 1);
  };
  switch (range) {
    case "1M": return sameDay(1);
    case "3M": return sameDay(3);
    case "6M": return sameDay(6);
    case "1Y": return sameDay(12);
    case "All": return firstDate && firstDate < today ? firstDate : sameDay(12);
  }
}

export async function buildAccountsAnalytics(
  query: AnalyticsQuery,
  userId: UserId,
  today: string,
  range: RangeKey = DEFAULT_RANGE,
): Promise<AccountsAnalyticsView> {
  const scoped = await query.accounts(userId);
  const months12 = lastMonths(monthKey(today), 12);
  const movementsStart = `${months12[0]}-01`;
  // First pass for `All` needs the first date; the window below covers 12 months regardless.
  const probe = range === "All" ? await query.load(userId, scoped.map((a) => a.id), { seriesStart: today, movementsStart: today, end: today }) : null;
  const chartStart = rangeStart(range, today, probe?.firstDate ?? null);
  const seriesStart = chartStart < movementsStart ? chartStart : movementsStart;
  const source = await query.load(userId, scoped.map((a) => a.id), { seriesStart, movementsStart, end: today });

  // Drop accounts that never held anything (seeded group buckets).
  const touched = new Set([...source.deltas.map((d) => d.accountId), ...[...source.openings].filter(([, v]) => v !== 0n).map(([id]) => id)]);
  const accounts = scoped.filter((a) => touched.has(a.id));
  const ids = accounts.map((a) => a.id);
  const movements = source.movements.filter((m) => touched.has(m.accountId));
  const dense = denseBalances(ids, source.openings, source.deltas, seriesStart, today);
  const lastIndex = dense.days - 1;
  const balanceOf = (id: string) => dense.byAccount.get(id)?.[lastIndex] ?? 0n;
  const total = totalAt(dense, lastIndex);
  const name = new Map(accounts.map((a) => [a.id, a.name]));
  const s = (v: bigint) => v.toString();
  const view = (m: Movement): MovementView => ({
    date: m.date, description: m.description, account: name.get(m.accountId) ?? "", amount: s(m.amount), category: m.categoryName,
  });

  // Chart + sparklines.
  const granularity = chooseGranularity(daysBetween(chartStart, today) + 1);
  const series = bucketBalances(dense, chartStart, granularity).map((p) => {
    const point: Record<string, string> = { x: p.date };
    let sum = 0n;
    for (const id of ids) { point[id] = s(p.values[id] ?? 0n); sum += p.values[id] ?? 0n; }
    point.total = s(sum);
    return point;
  });
  const sparkFrom = Math.max(0, dense.days - 90);
  const sparklines: Record<string, Minor[]> = {};
  const sparkChange: Record<string, Minor> = {};
  for (const id of ids) {
    const window = (dense.byAccount.get(id) ?? []).slice(sparkFrom);
    sparklines[id] = window.map(s);
    sparkChange[id] = window.length > 1 ? s(window[window.length - 1] - window[0]) : "0";
  }

  // Flows.
  const flows = monthlyInOut(movements, months12);
  const complete = flows.slice(0, -1);
  const current = flows[flows.length - 1];
  const previous = flows[flows.length - 2];
  const recent6Out = complete.slice(-6).map((f) => f.out);
  const in12 = flows.reduce((a, f) => a + f.in, 0n);
  const net12 = flows.reduce((a, f) => a + f.net, 0n);
  const savingsRate12m = in12 > 0n ? ratio(net12, in12) : null;
  const yearAgo = addDays(today, -364);

  // MAB per bank account, this month.
  const monthStartIndex = Math.max(0, daysBetween(seriesStart, `${monthKey(today)}-01`));
  const mab = accounts
    .filter((a) => a.kind !== "CASH")
    .map((a) => {
      const status = monthlyAverageBalance(a.id, (dense.byAccount.get(a.id) ?? []).slice(monthStartIndex), daysInMonth(monthKey(today)), a.minBalanceMinor);
      return {
        accountId: a.id, name: a.name, mabSoFar: s(status.mabSoFar), projected: s(status.projected),
        minBalance: status.minBalance === null ? null : s(status.minBalance), shortfall: s(status.shortfall),
        topUpPerDay: status.topUpPerDay === null ? null : s(status.topUpPerDay), daysElapsed: status.daysElapsed, daysInMonth: status.daysInMonth,
      };
    });
  const withMinimum = mab.filter((m) => m.minBalance !== null);

  // Low balance, last 90 days.
  const low = accounts.map((a) => ({
    name: a.name,
    days: lowBalanceDays((dense.byAccount.get(a.id) ?? []).slice(sparkFrom), a.minBalanceMinor),
    threshold: a.minBalanceMinor === null ? null : s(a.minBalanceMinor),
  }));
  const lowest = lowestPerMonth(dense).filter((m) => m.month >= months12[0]);

  const runwayMonths = cashRunwayMonths(total, recent6Out);
  const charges = bankCharges(movements, yearAgo, today);
  const stability = stabilityScore(complete.filter((f) => f.in > 0n || f.out > 0n).slice(-6));
  const health = healthScore({
    savingsRate: savingsRate12m,
    runwayMonths,
    lowBalanceDays: ids.length ? low.reduce((a, l) => a + l.days, 0) : null,
    stability: stability?.score ?? null,
    bounces: charges.bounces.count,
    charges: charges.charges.count,
    minBalance: { compliant: withMinimum.filter((m) => m.shortfall === "0").length, withMinimum: withMinimum.length },
  });
  const salary = detectSalary(movements, today);
  const pace = spendingPace(movements, today);
  const largest = largestMovements(movements, `${monthKey(today)}-01`, today);
  const sparkSeries = dense.days ? [...Array(dense.days - sparkFrom).keys()].map((i) => totalAt(dense, sparkFrom + i)) : [];

  return {
    today,
    range,
    granularity,
    historyDays: source.firstDate ? daysBetween(source.firstDate, today) + 1 : 0,
    accounts: accounts.map((a) => ({
      id: a.id, name: a.name, kind: a.kind, balance: s(balanceOf(a.id)),
      share: total > 0n && balanceOf(a.id) > 0n ? ratio(balanceOf(a.id), total) : 0,
      minBalance: a.minBalanceMinor === null ? null : s(a.minBalanceMinor),
    })),
    total: s(total),
    series,
    sparklines,
    sparkChange,
    cashFlow: flows.map((f) => ({ month: f.month, in: s(f.in), out: s(f.out), net: s(f.net) })),
    cashFlowTotals: (() => {
      const inflow = flows.reduce((a, f) => a + f.in, 0n);
      const outflow = flows.reduce((a, f) => a + (f.out < 0n ? -f.out : f.out), 0n);
      return { in: s(inflow), out: s(outflow), keptShare: inflow > 0n ? Number(((inflow - outflow) * 10000n) / inflow) / 10000 : null };
    })(),
    thisMonth: { in: s(current?.in ?? 0n), out: s(current?.out ?? 0n), net: s(current?.net ?? 0n), lastMonthNet: s(previous?.net ?? 0n) },
    categories: topCategories(movements, `${monthKey(today)}-01`, today).map((c) => ({ ...c, amount: s(c.amount) })),
    largest: { in: largest.in.map(view), out: largest.out.map(view) },
    insights: {
      idleCash: s(idleCash(total, recent6Out, 6)),
      avgDailyBalance: s(averageDailyBalance(sparkSeries)),
      interest12m: s(interestEarned(movements, yearAgo, today)),
      savingsRate12m,
    },
    mab,
    recurring: detectRecurring(movements).slice(0, 8).map((r) => ({
      label: r.label, hits: r.hits, cadenceDays: r.cadenceDays, typical: s(r.typical), annualCost: s(r.annualCost), lastDate: r.lastDate, nextExpected: r.nextExpected,
    })),
    runwayMonths,
    charges: {
      charges: { count: charges.charges.count, total: s(charges.charges.total) },
      bounces: { count: charges.bounces.count, total: s(charges.bounces.total) },
      combinedTotal: s(charges.charges.total + charges.bounces.total),
      items: charges.items.slice(-5).reverse().map(view),
    },
    salary: salary && {
      label: salary.label, dayOfMonth: salary.dayOfMonth, typical: s(salary.typical), lastDate: salary.lastDate, spent7: salary.spent7, spent15: salary.spent15,
    },
    pace: { monthToDate: s(pace.monthToDate), lastMonthSameDay: s(pace.lastMonthSameDay), projected: s(pace.projected), change: pace.change, day: pace.day },
    lowBalance: { accounts: low, lowestPerMonth: lowest.map((m) => ({ ...m, balance: s(m.balance) })) },
    stability,
    stabilityWeights: STABILITY_WEIGHTS,
    // No accounts, no score: the charges part alone would otherwise read 100.
    health: { score: ids.length ? health.score : null, parts: health.parts.map((p) => ({ ...p, label: HEALTH_LABELS[p.part] })) },
    cash: cashWithdrawals(movements, accounts, months12.slice(-6)).map((c) => ({
      month: c.month, withdrawn: s(c.withdrawn), withdrawals: c.withdrawals, cashSpent: s(c.cashSpent), untracked: s(c.untracked),
    })),
    keywords: ACCOUNT_KEYWORDS,
  };
}

export { HEALTH_WEIGHTS };

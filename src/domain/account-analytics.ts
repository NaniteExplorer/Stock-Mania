/**
 * Accounts-page analytics — pure arithmetic over bank and cash postings.
 *
 * Plan: `_architecture/requirements/accounts-analytics.md`. Every money value is
 * an integer count of minor units (`bigint`); the only floats are ratios, scores
 * and month counts, which are never added back into money.
 *
 * Inputs come from `src/infra/account-analytics.ts`, already scoped to the user,
 * to bank/savings/cash accounts that count toward net worth, and to live rows.
 * A *movement* is one posting on such an account. It is `external` only when
 * every other posting of its transaction is on an INCOME or EXPENSE account, so a
 * transfer between own accounts, a hop through Transfers in Transit, a card bill
 * payment or an opening balance is never income or spend.
 */

import { SystemAccountCodes } from "./accounts";

/* ═══ Types ═════════════════════════════════════════════════════════════ */

export type AnalyticsAccountKind = "BANK" | "SAVINGS" | "CASH";

export interface AnalyticsAccount {
  id: string;
  name: string;
  kind: AnalyticsAccountKind;
  /** Bank-required monthly average balance, when the owner entered one. */
  minBalanceMinor: bigint | null;
}

export interface DailyDelta {
  accountId: string;
  /** ISO `YYYY-MM-DD`. */
  date: string;
  delta: bigint;
}

export interface Movement {
  accountId: string;
  date: string;
  /** Signed: positive is money into the account. */
  amount: bigint;
  description: string;
  /** Code of the largest INCOME/EXPENSE counterpart, if any. */
  categoryCode: string | null;
  categoryName: string | null;
  external: boolean;
}

/** Dense end-of-day balances, one entry per day from `start`. */
export interface DenseBalances {
  start: string;
  days: number;
  byAccount: ReadonlyMap<string, readonly bigint[]>;
}

/* ═══ Keyword defaults (editable later in one place) ════════════════════ */

/**
 * Default keyword lists, matched case-insensitively against the description.
 * One constant so a future settings screen can replace it wholesale.
 */
export const ACCOUNT_KEYWORDS = {
  bounces: ["bounce", "ecs rtn", "nach rtn", "chq rtn", "cheque return", "return charge", "insufficient", "rtn chg"],
  charges: [
    "mab chg", "min bal", "non maint", "nonmaint", "sms chg", "sms charge", "atm fee", "atm chg",
    "debit card fee", "dc fee", "annual fee", "amc", "service charge", "chrg", "chgs", "penalty", "gst on",
  ],
  atm: ["atm", "cash wdl", "cash withdrawal", "nwd", "atw", "cwdr"],
} as const;

export type KeywordLists = { readonly [K in keyof typeof ACCOUNT_KEYWORDS]: readonly string[] };

export function matchesAny(description: string, keywords: readonly string[]): boolean {
  const text = description.toLowerCase();
  return keywords.some((keyword) => text.includes(keyword));
}

/* ═══ Dates (ISO strings, UTC arithmetic — no time zone involved) ═══════ */

const DAY_MS = 86_400_000;
const toMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const fromMs = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (iso: string, days: number) => fromMs(toMs(iso) + days * DAY_MS);
export const daysBetween = (from: string, to: string) => Math.round((toMs(to) - toMs(from)) / DAY_MS);
export const monthKey = (iso: string) => iso.slice(0, 7);
export function daysInMonth(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}
/** The last `count` month keys ending at `month`, oldest first. */
export function lastMonths(month: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => shiftMonth(month, i - count + 1));
}

/* ═══ Integer helpers ═══════════════════════════════════════════════════ */

const abs = (v: bigint) => (v < 0n ? -v : v);
/** Round-half-away-from-zero integer division. */
export function divRound(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) return 0n;
  const negative = numerator < 0n !== denominator < 0n;
  const n = abs(numerator);
  const d = abs(denominator);
  const q = (n * 2n + d) / (d * 2n);
  return negative ? -q : q;
}
const sum = (values: readonly bigint[]) => values.reduce((a, b) => a + b, 0n);
function medianBig(values: readonly bigint[]): bigint {
  if (values.length === 0) return 0n;
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : divRound(sorted[mid - 1] + sorted[mid], 2n);
}
function medianNum(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
/** Ratio of two minor-unit amounts as a float, for display only. */
export const ratio = (a: bigint, b: bigint) => (b === 0n ? 0 : Number((a * 1_000_000n) / b) / 1_000_000);
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/* ═══ Balances ══════════════════════════════════════════════════════════ */

/** Expands openings + daily deltas into one end-of-day balance per day. */
export function denseBalances(
  accountIds: readonly string[],
  openings: ReadonlyMap<string, bigint>,
  deltas: readonly DailyDelta[],
  start: string,
  end: string,
): DenseBalances {
  const days = Math.max(0, daysBetween(start, end) + 1);
  const byDay = new Map<string, Map<number, bigint>>();
  for (const d of deltas) {
    const index = daysBetween(start, d.date);
    if (index < 0 || index >= days) continue;
    const forAccount = byDay.get(d.accountId) ?? new Map<number, bigint>();
    forAccount.set(index, (forAccount.get(index) ?? 0n) + d.delta);
    byDay.set(d.accountId, forAccount);
  }
  const byAccount = new Map<string, bigint[]>();
  for (const id of accountIds) {
    const changes = byDay.get(id);
    let running = openings.get(id) ?? 0n;
    const series = new Array<bigint>(days);
    for (let i = 0; i < days; i += 1) {
      running += changes?.get(i) ?? 0n;
      series[i] = running;
    }
    byAccount.set(id, series);
  }
  return { start, days, byAccount };
}

export type Granularity = "day" | "week" | "month";
export const MAX_POINTS = 400;

export function chooseGranularity(days: number): Granularity {
  if (days <= MAX_POINTS) return "day";
  if (days <= MAX_POINTS * 7) return "week";
  return "month";
}

export interface BucketPoint {
  date: string;
  /** Balance by account id at the bucket's last day. */
  values: Record<string, bigint>;
}

/**
 * Samples dense balances at the end of each bucket (day, ISO week of 7 days from
 * the start, or calendar month), always including the final day, so a series
 * never exceeds ~400 points and stacked areas share x positions.
 */
export function bucketBalances(dense: DenseBalances, from: string, granularity?: Granularity): BucketPoint[] {
  const offset = Math.max(0, daysBetween(dense.start, from));
  const span = dense.days - offset;
  if (span <= 0) return [];
  const g = granularity ?? chooseGranularity(span);
  const picks: number[] = [];
  for (let i = offset; i < dense.days; i += 1) {
    const date = addDays(dense.start, i);
    const last = i === dense.days - 1;
    if (g === "day" || last) picks.push(i);
    else if (g === "week" && (i - offset) % 7 === 6) picks.push(i);
    else if (g === "month" && monthKey(addDays(date, 1)) !== monthKey(date)) picks.push(i);
  }
  return picks.map((i) => {
    const values: Record<string, bigint> = {};
    for (const [id, series] of dense.byAccount) values[id] = series[i];
    return { date: addDays(dense.start, i), values };
  });
}

export const totalAt = (dense: DenseBalances, index: number) => {
  let total = 0n;
  for (const series of dense.byAccount.values()) total += series[index] ?? 0n;
  return total;
};

/* ═══ Flows ═════════════════════════════════════════════════════════════ */

export interface MonthFlow {
  month: string;
  in: bigint;
  out: bigint;
  net: bigint;
}

/** External in/out per month (out is positive). Months with nothing are zero. */
export function monthlyInOut(movements: readonly Movement[], months: readonly string[], accountId?: string): MonthFlow[] {
  const map = new Map(months.map((m) => [m, { month: m, in: 0n, out: 0n, net: 0n }]));
  for (const m of movements) {
    if (!m.external || (accountId && m.accountId !== accountId)) continue;
    const row = map.get(monthKey(m.date));
    if (!row) continue;
    if (m.amount >= 0n) row.in += m.amount;
    else row.out += -m.amount;
    row.net = row.in - row.out;
  }
  return [...map.values()];
}

export function largestMovements(movements: readonly Movement[], from: string, to: string, n = 5) {
  const inRange = movements.filter((m) => m.external && m.date >= from && m.date <= to);
  const by = (a: Movement, b: Movement) => (abs(b.amount) > abs(a.amount) ? 1 : abs(b.amount) < abs(a.amount) ? -1 : b.date.localeCompare(a.date));
  return {
    in: inRange.filter((m) => m.amount > 0n).sort(by).slice(0, n),
    out: inRange.filter((m) => m.amount < 0n).sort(by).slice(0, n),
  };
}

export interface CategoryShare {
  code: string;
  name: string;
  amount: bigint;
  share: number;
}

/** Top spending categories in a window; the remainder folds into "Other". */
export function topCategories(movements: readonly Movement[], from: string, to: string, n = 6): CategoryShare[] {
  const totals = new Map<string, { name: string; amount: bigint }>();
  for (const m of movements) {
    if (!m.external || m.amount >= 0n || m.date < from || m.date > to) continue;
    const code = m.categoryCode ?? "Uncategorised";
    const entry = totals.get(code) ?? { name: m.categoryName ?? "Uncategorised", amount: 0n };
    entry.amount += -m.amount;
    totals.set(code, entry);
  }
  const rows = [...totals.entries()]
    .map(([code, v]) => ({ code, name: v.name, amount: v.amount }))
    .sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : a.name.localeCompare(b.name)));
  const total = sum(rows.map((r) => r.amount));
  const kept = rows.slice(0, n);
  const rest = sum(rows.slice(n).map((r) => r.amount));
  if (rest > 0n) kept.push({ code: "__other", name: "Other", amount: rest });
  return kept.map((r) => ({ ...r, share: ratio(r.amount, total) }));
}

/** Interest credited to the scoped accounts in a window. */
export function interestEarned(movements: readonly Movement[], from: string, to: string): bigint {
  return sum(
    movements
      .filter((m) => m.external && m.amount > 0n && m.date >= from && m.date <= to && m.categoryCode === SystemAccountCodes.interestIncome)
      .map((m) => m.amount),
  );
}

/* ═══ 1. Monthly average balance vs bank minimum ════════════════════════ */

export interface MabStatus {
  accountId: string;
  /** Average of end-of-day balances for the days elapsed this month. */
  mabSoFar: bigint;
  /** If today's balance holds for the rest of the month. */
  projected: bigint;
  minBalance: bigint | null;
  /** How much the projected MAB falls short (0 when compliant or no minimum). */
  shortfall: bigint;
  /** Extra balance needed every remaining day to close the shortfall; null when not achievable or not needed. */
  topUpPerDay: bigint | null;
  daysElapsed: number;
  daysInMonth: number;
}

/**
 * MAB = sum(EOD balance per day of month) / days in month (SBI/HDFC/ICICI basis).
 * `elapsed` are this month's EOD balances up to and including today.
 */
export function monthlyAverageBalance(
  accountId: string,
  elapsed: readonly bigint[],
  monthDays: number,
  minBalance: bigint | null,
): MabStatus {
  const daysElapsed = elapsed.length;
  const current = elapsed[daysElapsed - 1] ?? 0n;
  const soFar = sum(elapsed);
  const left = BigInt(Math.max(0, monthDays - daysElapsed));
  const mabSoFar = daysElapsed ? divRound(soFar, BigInt(daysElapsed)) : 0n;
  const projected = divRound(soFar + current * left, BigInt(monthDays));
  const shortfall = minBalance !== null && projected < minBalance ? minBalance - projected : 0n;
  let topUpPerDay: bigint | null = null;
  if (shortfall > 0n && left > 0n) topUpPerDay = divRound(shortfall * BigInt(monthDays), left);
  return { accountId, mabSoFar, projected, minBalance, shortfall, topUpPerDay, daysElapsed, daysInMonth: monthDays };
}

/* ═══ 2. Low-balance days + lowest balance per month ═══════════════════ */

/** Days whose EOD balance is below the threshold (min balance, else zero). */
export function lowBalanceDays(series: readonly bigint[], threshold: bigint | null): number {
  const t = threshold ?? 0n;
  return series.filter((v) => v < t).length;
}

export interface MonthLow {
  month: string;
  date: string;
  balance: bigint;
}

/** Lowest combined (all scoped accounts) EOD balance in each calendar month. */
export function lowestPerMonth(dense: DenseBalances): MonthLow[] {
  const out = new Map<string, MonthLow>();
  for (let i = 0; i < dense.days; i += 1) {
    const date = addDays(dense.start, i);
    const total = totalAt(dense, i);
    const month = monthKey(date);
    const current = out.get(month);
    if (!current || total < current.balance) out.set(month, { month, date, balance: total });
  }
  return [...out.values()];
}

/* ═══ 3. Cash runway ════════════════════════════════════════════════════ */

/** Months the balance would last at the average of the given months' outflow; null if no outflow. */
export function cashRunwayMonths(balance: bigint, monthlyOut: readonly bigint[]): number | null {
  const months = monthlyOut.filter((v) => v > 0n);
  if (months.length === 0) return null;
  const avg = divRound(sum(monthlyOut), BigInt(monthlyOut.length));
  if (avg <= 0n) return null;
  if (balance <= 0n) return 0;
  return Math.round(ratio(balance, avg) * 10) / 10;
}

/** Balance above `months` × average outflow; 0 when none. */
export function idleCash(balance: bigint, monthlyOut: readonly bigint[], months = 6): bigint {
  if (monthlyOut.length === 0) return 0n;
  const avg = divRound(sum(monthlyOut), BigInt(monthlyOut.length));
  const surplus = balance - avg * BigInt(months);
  return surplus > 0n ? surplus : 0n;
}

/* ═══ 4. Recurring / subscriptions ══════════════════════════════════════ */

/** Lower-case, drop digits and punctuation, keep the first three words. */
export function normaliseDescription(description: string): string {
  return description
    .toLowerCase()
    .replace(/[0-9]+/g, " ")
    .replace(/[^a-z]+/g, " ")
    .split(" ")
    .filter((w) => w.length > 1 && !["upi", "neft", "imps", "rtgs", "pos", "ach", "nach", "dr", "cr", "to", "by", "ref", "txn"].includes(w))
    .slice(0, 3)
    .join(" ");
}

export interface Recurring {
  key: string;
  label: string;
  hits: number;
  cadenceDays: number;
  typical: bigint;
  annualCost: bigint;
  lastDate: string;
  nextExpected: string;
}

const stdev = (values: readonly number[]) => {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
};

/**
 * Repeating debits: same normalised description, >= 3 hits, gap stdev <= 5 days,
 * cadence 6..400 days, every amount within 10% of the median.
 */
export function detectRecurring(movements: readonly Movement[]): Recurring[] {
  const groups = new Map<string, Movement[]>();
  for (const m of movements) {
    if (!m.external || m.amount >= 0n) continue;
    const key = normaliseDescription(m.description);
    if (!key) continue;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  const found: Recurring[] = [];
  for (const [key, items] of groups) {
    if (items.length < 3) continue;
    const sorted = [...items].sort((a, b) => a.date.localeCompare(b.date));
    const gaps = sorted.slice(1).map((m, i) => daysBetween(sorted[i].date, m.date));
    if (gaps.some((g) => g <= 0)) continue;
    const cadence = Math.round(medianNum(gaps));
    if (cadence < 6 || cadence > 400 || stdev(gaps) > 5) continue;
    const amounts = sorted.map((m) => -m.amount);
    const typical = medianBig(amounts);
    if (amounts.some((a) => abs(a - typical) * 10n > typical)) continue;
    const last = sorted[sorted.length - 1];
    found.push({
      key,
      label: last.description,
      hits: sorted.length,
      cadenceDays: cadence,
      typical,
      annualCost: divRound(typical * 365n, BigInt(cadence)),
      lastDate: last.date,
      nextExpected: addDays(last.date, cadence),
    });
  }
  return found.sort((a, b) => (b.annualCost > a.annualCost ? 1 : b.annualCost < a.annualCost ? -1 : 0));
}

/* ═══ 5. Bank charges & bounces ═════════════════════════════════════════ */

export interface ChargeSummary {
  charges: { count: number; total: bigint };
  bounces: { count: number; total: bigint };
  items: Movement[];
}

/** Debits whose description matches the charge or bounce keyword lists. Bounce wins over charge. */
export function bankCharges(movements: readonly Movement[], from: string, to: string, keywords: KeywordLists = ACCOUNT_KEYWORDS): ChargeSummary {
  const result: ChargeSummary = { charges: { count: 0, total: 0n }, bounces: { count: 0, total: 0n }, items: [] };
  for (const m of movements) {
    if (m.amount >= 0n || m.date < from || m.date > to) continue;
    // A bounce can sit on a transfer leg (e.g. a returned EMI debit), but an
    // own-account transfer is never a *charge*, even if its text says "amc"/"chgs".
    const bucket = matchesAny(m.description, keywords.bounces)
      ? result.bounces
      : m.external && matchesAny(m.description, keywords.charges)
        ? result.charges
        : null;
    if (!bucket) continue;
    bucket.count += 1;
    bucket.total += -m.amount;
    result.items.push(m);
  }
  return result;
}

/* ═══ 6. Salary-day detection + post-payday burn ═══════════════════════ */

export interface SalaryInfo {
  label: string;
  dayOfMonth: number;
  typical: bigint;
  lastDate: string;
  lastAmount: bigint;
  /** Share of the last salary spent in the 7 / 15 days from its credit; null until the window has passed. */
  spent7: number | null;
  spent15: number | null;
}

/**
 * The salary is the credit categorised `Income:Salary` (preferred) or, failing
 * that, the largest credit group (same normalised description) seen in >= 2
 * distinct months with amounts within 10% of the median.
 */
export function detectSalary(movements: readonly Movement[], today: string): SalaryInfo | null {
  const credits = movements.filter((m) => m.external && m.amount > 0n);
  const groups = new Map<string, Movement[]>();
  for (const m of credits) {
    const key = m.categoryCode?.startsWith("Income:Salary") ? "__salary" : normaliseDescription(m.description);
    if (!key) continue;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  let best: { items: Movement[]; typical: bigint; salary: boolean } | null = null;
  for (const [key, items] of groups) {
    const months = new Set(items.map((m) => monthKey(m.date)));
    if (months.size < 2) continue;
    const typical = medianBig(items.map((m) => m.amount));
    const salary = key === "__salary";
    if (!salary && items.some((m) => abs(m.amount - typical) * 10n > typical)) continue;
    if (!best || (salary && !best.salary) || (salary === best.salary && typical > best.typical)) {
      best = { items, typical, salary };
    }
  }
  if (!best) return null;
  const sorted = [...best.items].sort((a, b) => a.date.localeCompare(b.date));
  const last = sorted[sorted.length - 1];
  const spentWithin = (days: number) => {
    const end = addDays(last.date, days - 1);
    if (end > today) return null;
    const out = sum(movements.filter((m) => m.external && m.amount < 0n && m.date >= last.date && m.date <= end).map((m) => -m.amount));
    return ratio(out, last.amount);
  };
  return {
    label: last.description,
    dayOfMonth: Math.round(medianNum(sorted.map((m) => Number(m.date.slice(8, 10))))),
    typical: best.typical,
    lastDate: last.date,
    lastAmount: last.amount,
    spent7: spentWithin(7),
    spent15: spentWithin(15),
  };
}

/* ═══ 7. Spending pace ══════════════════════════════════════════════════ */

export interface SpendingPace {
  monthToDate: bigint;
  lastMonthSameDay: bigint;
  /** MTD / day × days in month. */
  projected: bigint;
  /** MTD vs last month to the same day; null when last month had nothing. */
  change: number | null;
  day: number;
}

export function spendingPace(movements: readonly Movement[], today: string): SpendingPace {
  const month = monthKey(today);
  const day = Number(today.slice(8, 10));
  const prev = shiftMonth(month, -1);
  const prevDay = Math.min(day, daysInMonth(prev));
  const out = (from: string, to: string) =>
    sum(movements.filter((m) => m.external && m.amount < 0n && m.date >= from && m.date <= to).map((m) => -m.amount));
  const monthToDate = out(`${month}-01`, today);
  const lastMonthSameDay = out(`${prev}-01`, `${prev}-${String(prevDay).padStart(2, "0")}`);
  return {
    monthToDate,
    lastMonthSameDay,
    projected: divRound(monthToDate * BigInt(daysInMonth(month)), BigInt(day)),
    change: lastMonthSameDay === 0n ? null : ratio(monthToDate - lastMonthSameDay, lastMonthSameDay),
    day,
  };
}

/* ═══ 8. Stability + health scores ══════════════════════════════════════ */

const cv = (values: readonly bigint[]) => {
  const nums = values.map((v) => Number(v));
  const mean = nums.reduce((a, b) => a + b, 0) / (nums.length || 1);
  return mean === 0 ? 1 : stdev(nums) / mean;
};

export interface StabilityScore {
  score: number;
  cvIn: number;
  cvOut: number;
  positiveMonths: number;
  months: number;
}

/**
 * 0-100: 40 × (1 − min(1, CV of inflow)) + 30 × (1 − min(1, CV of outflow))
 * + 30 × share of months with net ≥ 0. Needs >= 3 complete months.
 */
export const STABILITY_WEIGHTS = { inflow: 40, outflow: 30, positiveMonths: 30 } as const;

export function stabilityScore(flows: readonly MonthFlow[]): StabilityScore | null {
  if (flows.length < 3) return null;
  const cvIn = cv(flows.map((f) => f.in));
  const cvOut = cv(flows.map((f) => f.out));
  const positiveMonths = flows.filter((f) => f.net >= 0n).length;
  const score = Math.round(
    STABILITY_WEIGHTS.inflow * (1 - clamp01(cvIn)) +
      STABILITY_WEIGHTS.outflow * (1 - clamp01(cvOut)) +
      STABILITY_WEIGHTS.positiveMonths * (positiveMonths / flows.length),
  );
  return { score, cvIn, cvOut, positiveMonths, months: flows.length };
}

/** Visible weights of the overall health score (sum 100). */
export const HEALTH_WEIGHTS = {
  savingsRate: 25,
  runway: 25,
  lowBalance: 15,
  stability: 15,
  charges: 10,
  minBalance: 10,
} as const;

export type HealthPart = keyof typeof HEALTH_WEIGHTS;

export interface HealthInputs {
  /** Net / inflow over the window; null when no inflow. */
  savingsRate: number | null;
  runwayMonths: number | null;
  /** Low-balance days across accounts in the last 90 days; null when no balances. */
  lowBalanceDays: number | null;
  stability: number | null;
  bounces: number;
  charges: number;
  /** Accounts with a minimum set: how many are projected compliant. */
  minBalance: { compliant: number; withMinimum: number };
}

export interface HealthScore {
  score: number | null;
  parts: { part: HealthPart; weight: number; score: number | null }[];
}

/**
 * Weighted mean of 0-100 sub-scores. A part without data is shown as "n/a" and
 * its weight is spread across the others, so the total is never padded.
 *  - savings rate: 30% or better = 100
 *  - runway: 6 months or more = 100
 *  - low balance: 0 days = 100, 30+ days = 0
 *  - charges: no charges = 100, charges only = 50, any bounce = 0
 *  - min balance: share of accounts with a minimum projected to meet it
 */
export function healthScore(input: HealthInputs): HealthScore {
  const parts: HealthScore["parts"] = [
    { part: "savingsRate", weight: HEALTH_WEIGHTS.savingsRate, score: input.savingsRate === null ? null : Math.round(100 * clamp01(input.savingsRate / 0.3)) },
    { part: "runway", weight: HEALTH_WEIGHTS.runway, score: input.runwayMonths === null ? null : Math.round(100 * clamp01(input.runwayMonths / 6)) },
    { part: "lowBalance", weight: HEALTH_WEIGHTS.lowBalance, score: input.lowBalanceDays === null ? null : Math.round(100 * (1 - clamp01(input.lowBalanceDays / 30))) },
    { part: "stability", weight: HEALTH_WEIGHTS.stability, score: input.stability },
    { part: "charges", weight: HEALTH_WEIGHTS.charges, score: input.bounces > 0 ? 0 : input.charges > 0 ? 50 : 100 },
    {
      part: "minBalance",
      weight: HEALTH_WEIGHTS.minBalance,
      score: input.minBalance.withMinimum === 0 ? null : Math.round((100 * input.minBalance.compliant) / input.minBalance.withMinimum),
    },
  ];
  const scored = parts.filter((p) => p.score !== null);
  const weight = scored.reduce((a, p) => a + p.weight, 0);
  const score = weight === 0 ? null : Math.round(scored.reduce((a, p) => a + p.weight * (p.score as number), 0) / weight);
  return { score, parts };
}

/* ═══ 9. Cash withdrawals vs Cash-account spending ═════════════════════ */

export interface CashMonth {
  month: string;
  withdrawn: bigint;
  withdrawals: number;
  cashSpent: bigint;
  /** Withdrawn minus recorded cash spending; never negative. */
  untracked: bigint;
}

/**
 * ATM/cash withdrawals are bank debits matching the ATM keywords (transfer or
 * not); cash spending is external outflow recorded on CASH accounts.
 */
export function cashWithdrawals(
  movements: readonly Movement[],
  accounts: readonly AnalyticsAccount[],
  months: readonly string[],
  keywords: readonly string[] = ACCOUNT_KEYWORDS.atm,
): CashMonth[] {
  const kind = new Map(accounts.map((a) => [a.id, a.kind]));
  const map = new Map(months.map((m) => [m, { month: m, withdrawn: 0n, withdrawals: 0, cashSpent: 0n, untracked: 0n }]));
  for (const m of movements) {
    const row = map.get(monthKey(m.date));
    if (!row || m.amount >= 0n) continue;
    const k = kind.get(m.accountId);
    if (k === "CASH") {
      if (m.external) row.cashSpent += -m.amount;
    } else if (k && matchesAny(m.description, keywords)) {
      row.withdrawn += -m.amount;
      row.withdrawals += 1;
    }
  }
  return [...map.values()].map((r) => ({ ...r, untracked: r.withdrawn > r.cashSpent ? r.withdrawn - r.cashSpent : 0n }));
}

/** Average daily balance over a dense window. */
export function averageDailyBalance(series: readonly bigint[]): bigint {
  return series.length ? divRound(sum(series), BigInt(series.length)) : 0n;
}

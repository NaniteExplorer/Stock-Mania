/**
 * One account's insight figures for the account detail page
 * (money-pages-v3-redesign §6).
 *
 * Reuses the Accounts analytics query and domain helpers, scoped to a single
 * account, so the detail page and the list page cannot disagree. Money leaves as
 * minor-unit strings (the `SeriesPoint` convention); the route only renders.
 */

import type { UserId } from "@/core/kernel";
import {
  addDays,
  denseBalances,
  lastMonths,
  monthKey,
  monthlyInOut,
  topCategories,
} from "@/domain/account-analytics";
import type { AnalyticsQuery } from "./account-analytics.usecases";

type Minor = string;

export interface AccountDetailInsightsView {
  /** The month the flows and categories end on (YYYY-MM). */
  month: string;
  /** Six months ending at `month`, oldest first. */
  flows: { month: string; in: Minor; out: Minor; net: Minor }[];
  /** Totals for `month`; `keptShare` = net ÷ in, null when nothing came in. */
  current: { in: Minor; out: Minor; net: Minor; keptShare: number | null };
  /** Where the money went in `month`, largest first, the rest folded into "Other". */
  categories: { code: string; name: string; amount: Minor; share: number }[];
  /** Change in end-of-day balance over the 90 days ending `asOf`. */
  change90: Minor;
  /** Lowest end-of-day balance over the same 90 days. */
  low90: Minor;
}

const s = (v: bigint): Minor => v.toString();

export class AccountDetailInsights {
  constructor(private readonly query: AnalyticsQuery) {}

  async execute(input: { userId: UserId; accountId: string; asOf: string }): Promise<AccountDetailInsightsView> {
    const { userId, accountId, asOf } = input;
    const month = monthKey(asOf);
    const months = lastMonths(month, 6);
    const flowsStart = `${months[0]}-01`;
    const seriesStart = addDays(asOf, -89);
    const start = seriesStart < flowsStart ? seriesStart : flowsStart;

    const source = await this.query.load(userId, [accountId], { seriesStart, movementsStart: start, end: asOf });
    const movements = source.movements.filter((m) => m.accountId === accountId);

    const flows = monthlyInOut(movements, months, accountId);
    const current = flows[flows.length - 1] ?? { month, in: 0n, out: 0n, net: 0n };
    const keptShare = current.in > 0n ? Number((current.net * 10000n) / current.in) / 10000 : null;

    const dense = denseBalances([accountId], source.openings, source.deltas, seriesStart, asOf);
    const daily = dense.byAccount.get(accountId) ?? [];
    const first = daily[0] ?? 0n;
    const last = daily[daily.length - 1] ?? 0n;
    const low = daily.reduce((min, v) => (v < min ? v : min), daily[0] ?? 0n);

    return {
      month,
      flows: flows.map((f) => ({ month: f.month, in: s(f.in), out: s(f.out), net: s(f.net) })),
      current: { in: s(current.in), out: s(current.out), net: s(current.net), keptShare },
      categories: topCategories(movements, `${month}-01`, asOf, 5).map((c) => ({ ...c, amount: s(c.amount) })),
      change90: s(last - first),
      low90: s(low),
    };
  }
}

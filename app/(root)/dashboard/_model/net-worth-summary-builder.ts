/**
 * The /dashboard headline view model: pure, no I/O, no clock.
 *
 * Progressive disclosure (owner, 2026-12-13: "not everyone is nerdy"): the
 * default view is one headline figure, one chart and one health word; everything
 * else is in the full analytics view, opened by `?view=full`.
 *
 * Nothing here computes a score or a forecast. The health word is the tier the
 * scoring module returned (`scoreCard`), shown as a level; a refused composite
 * stays refused.
 */
import { compact, count, rupee, type Figure } from "@/core/format";
import { Money } from "@/core/money";
import type { Percentage } from "@/core/numeric";
import type { WorthBreakdown } from "@/domain/horizon";
import type { Horizon } from "@/domain/horizon";
import type { ScoreCard } from "@/domain/scoring/score-card";
import { LEVEL_LABEL, PILLAR_LABEL } from "../../standing/standing-model";
import { waitingPillar, type WaitingPillar } from "./financial-health-triage";
import type { PendingReconciliationItem } from "./pending-reconciliation-item";

export type DashboardMode = "simple" | "full";

export const parseMode = (raw: string | string[] | undefined): DashboardMode => (raw === "full" ? "full" : "simple");

/** The toggle is a link: it keeps the basis the owner chose and flips only the view. */
export function toggleHref(mode: DashboardMode, basis: "real" | "nominal"): string {
  const params = new URLSearchParams();
  if (basis === "nominal") params.set("basis", "nominal");
  if (mode === "simple") params.set("view", "full");
  const query = params.toString();
  return query ? `/dashboard?${query}` : "/dashboard";
}

export const TOGGLE_LABEL: Readonly<Record<DashboardMode, string>> = Object.freeze({
  simple: "Show full analytics",
  full: "Hide full analytics",
});

export interface FinancialHealth {
  /** One word for the owner: the level, or "Unscored" when the composite refuses. */
  readonly word: string;
  readonly sub: string;
  /** Pillars still waiting for data, with how far along they are. Empty once all are known. */
  readonly waiting: readonly WaitingPillar[];
}

export interface Insight {
  readonly label: string;
  readonly value: Figure | string;
  readonly note: string;
}

export interface HorizonRow {
  readonly label: string;
  readonly short: Money;
  readonly mid: Money;
  readonly long: Money;
  readonly unset: Money;
}

export interface FlowBar {
  readonly month: string;
  readonly income: Money;
  readonly expense: Money;
}

export interface UnpairedTransferLine {
  readonly date: string;
  readonly account: string;
  readonly description: string;
  /** Signed as transit sees it: + left the account, − reached it. */
  readonly amount: Money;
}

export interface UnpairedTransfers {
  readonly count: number;
  readonly net: Money;
  readonly legs: readonly UnpairedTransferLine[];
}

export interface DashboardInputs {
  readonly breakdown: WorthBreakdown;
  readonly card: ScoreCard;
  /** Net worth, last point − previous point of the trend series (`worthChange`). */
  readonly change: Money | null;
  /** The previous point's month label, e.g. "Nov 2026"; null with no change. */
  readonly changeSince?: string | null;
  readonly savingsRate: Percentage | null;
  readonly runwayMonths: number | null;
  readonly liquid: Money;
  readonly liquidShortfall: Money | null;
  readonly pendingImports: PendingReconciliationItem;
  readonly unmatchedTransfers: Money;
  /**
   * Transit legs Kosh could not pair after resolving (earned-income-and-wallet-reclassification.md,
   * amendment 2026-12-29). Absent: the ledger transit figure is shown instead.
   */
  readonly unpairedTransfers?: UnpairedTransfers;
  readonly assets: Money;
  readonly liabilities: Money;
  readonly peak: Money;
  /** Earned income (allow-listed salary, bonus, business, investing), last 12 months — not every INCOME account. */
  readonly earnedIncome12: Money;
  /** Categorised spending less refunds, last 12 months; excludes `Expenses:Uncategorized`. */
  readonly coreExpense12: Money;
  /** The earned lines, largest first, for the Savings rate panel. */
  readonly earnedByAccount: readonly { readonly name: string; readonly amount: Money }[];
  /** Money in / out not yet categorised; reported as a to-do, never counted. */
  readonly unclassifiedInflows: Money;
  readonly unclassifiedOutflows: Money;
  readonly lines: readonly { readonly side: "ASSET" | "LIABILITY"; readonly group: string; readonly horizon: Horizon | null; readonly value: Money }[];
  readonly flows: readonly FlowBar[];
}

export interface NetWorthSummary {
  readonly net: Figure;
  readonly total: Figure;
  readonly change: Money | null;
  readonly changeSince: string | null;
  readonly health: FinancialHealth;
  readonly moreInsights: readonly Insight[];
  readonly horizons: readonly HorizonRow[];
  readonly flows: readonly FlowBar[];
}

const HORIZON_GROUP: Readonly<Record<string, string>> = Object.freeze({
  BANK: "Bank", SAVINGS: "Bank", CASH: "Cash", WALLET: "Wallets", RECEIVABLE: "Owed to you", DEPOSIT: "Deposits",
  RETIREMENT: "Retirement", REAL_ESTATE: "Property", VEHICLE: "Vehicles", PRECIOUS_METAL: "Gold & metals", INVESTMENT: "Investments",
});

/** Builds the headline, health word, full-analytics insights, horizon table and flows from one set of inputs. */
export class NetWorthSummaryBuilder {
  build(input: DashboardInputs): NetWorthSummary {
    const b = input.breakdown;
    const moreInsights: Insight[] = [
      { label: "Short", value: compact(b.short), note: "Bank, cash, wallets" },
      { label: "Mid", value: compact(b.mid), note: "Deposits, funds, stocks" },
      { label: "Long", value: compact(b.long), note: "Retirement and property — in Total worth only" },
      { label: "Liabilities", value: compact(b.nearLiabilities.plus(b.longLiabilities)), note: "Loans and cards" },
      { label: "Book assets", value: compact(input.assets), note: "From the books" },
      { label: "Book liabilities", value: compact(input.liabilities), note: "From the books" },
      { label: "Total worth", value: compact(b.total), note: "Short + Mid + Long − all debts" },
      { label: "Peak book net worth", value: input.peak.isZero ? "—" : compact(input.peak), note: "Highest month-end on the books, last year" },
      { label: "Saved, 12 months", value: compact(input.earnedIncome12.minus(input.coreExpense12)), note: `${compact(input.earnedIncome12)} earned, ${compact(input.coreExpense12)} spent` },
    ];
    return {
      net: rupee(b.net, 0),
      total: rupee(b.total, 0),
      change: input.change,
      changeSince: input.change === null ? null : input.changeSince ?? null,
      health: this.health(input.card),
      moreInsights,
      horizons: this.horizonRows(input.lines, Money.zero(b.net.currency)),
      flows: input.flows,
    };
  }

  health(card: ScoreCard): FinancialHealth {
    const firmLater = card.provisional.map((p) => waitingPillar(PILLAR_LABEL[p.pillar], [p.note]));
    const waiting = [...card.composite.pillars.filter((p) => p.state === "unknown")
      .map((p) => waitingPillar(PILLAR_LABEL[p.pillar], p.state === "unknown" ? p.missing : [])), ...firmLater];
    if (card.tier === null) {
      const missing = card.composite.pillars.filter((p) => p.state === "unknown").length;
      return { word: "Unscored", sub: missing === 0 ? "Nothing to score yet" : `${count(missing, missing === 1 ? "pillar needs" : "pillars need")} data first`, waiting };
    }
    const capped = card.tier.tier !== card.tier.earned;
    if (card.provisional.length > 0) {
      return { word: LEVEL_LABEL(card.tier.tier), sub: `Provisional · ${count(card.provisional.length, card.provisional.length === 1 ? "pillar uses" : "pillars use")} a short history${capped ? " · held back by a ceiling" : ""}`, waiting };
    }
    return { word: LEVEL_LABEL(card.tier.tier), sub: capped ? "Held back by a ceiling" : "From your own records", waiting };
  }

  /** Asset class × horizon. Assets only; a row with no horizon chosen is shown as unset, never guessed. */
  horizonRows(lines: DashboardInputs["lines"], zero: Money): readonly HorizonRow[] {
    const rows = new Map<string, { short: Money; mid: Money; long: Money; unset: Money }>();
    for (const line of lines) {
      if (line.side !== "ASSET") continue;
      const label = HORIZON_GROUP[line.group] ?? "Other";
      const row = rows.get(label) ?? { short: zero, mid: zero, long: zero, unset: zero };
      const key = line.horizon === "SHORT" ? "short" : line.horizon === "MID" ? "mid" : line.horizon === "LONG" ? "long" : "unset";
      row[key] = row[key].plus(line.value);
      rows.set(label, row);
    }
    return [...rows.entries()].map(([label, r]) => ({ label, ...r }));
  }
}

/**
 * The Dashboard's one series (worth-basis-consistency.md step 5, owner Q1
 * 2026-12-24): headline, change and trend all read Net worth (owner reversed Q1 the same day) from the same
 * `WorthHistory` points. Change = last point − previous point; null with fewer than two.
 */
export function worthChange(points: readonly { readonly asOf: { toISO(): string }; readonly net: Money }[]): { change: Money | null; since: string | null } {
  if (points.length < 2) return { change: null, since: null };
  const last = points[points.length - 1], previous = points[points.length - 2];
  const [y, m] = previous.asOf.toISO().split("-");
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1];
  return { change: last.net.minus(previous.net), since: `${month} ${y}` };
}

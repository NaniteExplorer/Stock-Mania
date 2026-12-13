/**
 * The /dashboard view model: pure, no I/O, no clock.
 *
 * Progressive disclosure (owner, 2026-12-13: "not everyone is nerdy"): the
 * default view is one headline figure, one chart, one health word with its six
 * pillars, three next moves and a short row of insights. Everything else is in
 * the full view, opened by `?view=full`.
 *
 * Nothing here computes a score or a forecast. The health word is the tier the
 * scoring module returned (`scoreCard`), shown as a level; a refused composite
 * stays refused. The next moves are facts about the owner's own records that
 * need an action — never advice about what the market will do.
 */
import { compact, count, rupee, type Figure } from "@/core/format";
import { Money } from "@/core/money";
import type { Percentage } from "@/core/numeric";
import type { WorthBreakdown } from "@/domain/horizon";
import type { Horizon } from "@/domain/horizon";
import { pillarDisplay } from "@/domain/scoring/composite";
import type { ScoreCard } from "@/domain/scoring/score-card";
import { LEVEL_LABEL, PILLAR_LABEL } from "../standing/standing-model";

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

export interface PillarLine {
  readonly name: string;
  /** The pillar score to two places, or the em-dash when unknown. */
  readonly value: string;
  readonly note: string;
  readonly known: boolean;
}

export interface Health {
  /** One word for the owner: the level, or "Unscored" when the composite refuses. */
  readonly word: string;
  readonly sub: string;
  readonly pillars: readonly PillarLine[];
}

export interface Move {
  readonly text: string;
  readonly href: string;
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

export interface DashboardInputs {
  readonly breakdown: WorthBreakdown;
  readonly card: ScoreCard;
  readonly change: Money | null;
  readonly savingsRate: Percentage | null;
  readonly runwayMonths: number | null;
  readonly liquid: Money;
  readonly liquidShortfall: Money | null;
  readonly pendingImportRows: number;
  readonly unmatchedTransfers: Money;
  readonly assets: Money;
  readonly liabilities: Money;
  readonly peak: Money;
  readonly income12: Money;
  readonly expense12: Money;
  readonly lines: readonly { readonly side: "ASSET" | "LIABILITY"; readonly group: string; readonly horizon: Horizon | null; readonly value: Money }[];
  readonly flows: readonly FlowBar[];
}

export interface DashboardView {
  readonly net: Figure;
  readonly total: Figure;
  readonly change: Money | null;
  readonly health: Health;
  readonly moves: readonly Move[];
  readonly insights: readonly Insight[];
  readonly moreInsights: readonly Insight[];
  readonly horizons: readonly HorizonRow[];
  readonly flows: readonly FlowBar[];
}

export const MAX_MOVES = 3;
export const NO_MOVES = "Nothing needs you right now.";

export function health(card: ScoreCard): Health {
  const pillars = card.composite.pillars.map((p): PillarLine => ({
    name: PILLAR_LABEL[p.pillar],
    value: pillarDisplay(p),
    known: p.state !== "unknown",
    note: p.state === "unknown" ? `Needs data: ${p.missing.join(", ")}` : p.state === "not-applicable" ? "Does not apply to you" : "Scored from your records",
  }));
  if (card.tier === null) {
    const missing = pillars.filter((p) => !p.known).length;
    return { word: "Unscored", sub: missing === 0 ? "Nothing to score yet" : `${count(missing, missing === 1 ? "pillar needs" : "pillars need")} data first`, pillars };
  }
  const capped = card.tier.tier !== card.tier.earned;
  return { word: LEVEL_LABEL(card.tier.tier), sub: capped ? "Held back by a ceiling" : "From your own records", pillars };
}

/** Facts about the owner's records that need an action, in a fixed order of urgency. */
export function moves(input: DashboardInputs): readonly Move[] {
  const out: Move[] = [];
  if (input.pendingImportRows > 0) {
    out.push({ text: `Finish reviewing ${count(input.pendingImportRows, input.pendingImportRows === 1 ? "imported row" : "imported rows")}`, href: "/imports" });
  }
  if (input.liquidShortfall !== null) {
    out.push({ text: `Easy-to-reach money is ${rupee(input.liquidShortfall, 0)} short of what you owe`, href: "/accounts" });
  }
  for (const p of input.card.composite.pillars) {
    if (p.state === "unknown") out.push({ text: `Add what ${PILLAR_LABEL[p.pillar]} needs to be scored`, href: "/standing" });
  }
  if (input.breakdown.unclassifiedCount > 0) {
    const n = input.breakdown.unclassifiedCount;
    out.push({ text: `Choose a horizon for ${count(n, n === 1 ? "asset" : "assets")}`, href: "/investments" });
  }
  if (!input.unmatchedTransfers.isZero) {
    out.push({ text: `Match ${rupee(input.unmatchedTransfers, 0)} of transfers to the account that got them`, href: "/transactions" });
  }
  return out.slice(0, MAX_MOVES);
}

const HORIZON_GROUP: Readonly<Record<string, string>> = Object.freeze({
  BANK: "Bank", SAVINGS: "Bank", CASH: "Cash", WALLET: "Wallets", RECEIVABLE: "Owed to you", DEPOSIT: "Deposits",
  RETIREMENT: "Retirement", REAL_ESTATE: "Property", VEHICLE: "Vehicles", PRECIOUS_METAL: "Gold & metals", INVESTMENT: "Investments",
});

/** Asset class × horizon. Assets only; a row with no horizon chosen is shown as unset, never guessed. */
export function horizonRows(lines: DashboardInputs["lines"], zero: Money): readonly HorizonRow[] {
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

export function buildDashboardView(input: DashboardInputs): DashboardView {
  const b = input.breakdown;
  const runway = input.runwayMonths;
  const insights: Insight[] = [
    { label: "This month", value: input.change === null ? "—" : compact(input.change), note: input.change === null ? "Needs two months of history" : "Change in Net worth" },
    { label: "Savings rate", value: input.savingsRate === null ? "—" : `${input.savingsRate.toFixed(1)}%`, note: "Share of income kept, last 12 months" },
    { label: "Runway", value: runway === null ? "—" : `${runway.toFixed(1)} months`, note: "Easy-to-reach money ÷ monthly spend" },
    { label: "Liquid", value: compact(input.liquid), note: "Spendable today" },
  ];
  const moreInsights: Insight[] = [
    { label: "Short", value: compact(b.short), note: "Bank, cash, wallets" },
    { label: "Mid", value: compact(b.mid), note: "Deposits, funds, stocks" },
    { label: "Long", value: compact(b.long), note: "Retirement and property — in Total worth only" },
    { label: "Owed", value: compact(b.nearLiabilities.plus(b.longLiabilities)), note: "Loans and cards" },
    { label: "Assets", value: compact(input.assets), note: "From the books" },
    { label: "Liabilities", value: compact(input.liabilities), note: "From the books" },
    { label: "Peak net worth", value: input.peak.isZero ? "—" : compact(input.peak), note: "Highest month in the last year" },
    { label: "Saved, 12 months", value: compact(input.income12.minus(input.expense12)), note: `${compact(input.income12)} in, ${compact(input.expense12)} out` },
  ];
  return {
    net: rupee(b.net, 0),
    total: rupee(b.total, 0),
    change: input.change,
    health: health(input.card),
    moves: moves(input),
    insights,
    moreInsights,
    horizons: horizonRows(input.lines, Money.zero(b.net.currency)),
    flows: input.flows,
  };
}

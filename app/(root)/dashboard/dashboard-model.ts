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
  /** Pillars still waiting for data, with how far along they are. Empty once all are known. */
  readonly waiting: readonly WaitingPillar[];
}

export interface WaitingPillar {
  readonly name: string;
  /** "19 of 24 months", or the raw reason when it is not a month count. */
  readonly progress: string;
  /** "scores from about May 2027" when months simply need to pass, else null. */
  readonly eta: string | null;
  /** True when the pillar already scores provisionally and is waiting only to become firm. */
  readonly provisional?: boolean;
  /** 0–100 for the progress bar; null when there is no count. */
  readonly percent: number | null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Reads "Needs 24 consecutive months …; 19 recorded up to 2026-11." into progress and an ETA. */
export function waitingPillar(name: string, missing: readonly string[]): WaitingPillar {
  const text = missing.join("; ");
  const firm = /Provisional: (\d+) of (\d+) months recorded up to (\d{4})-(\d{2})/.exec(missing.join("; "));
  if (firm) {
    const have = Number(firm[1]), need = Number(firm[2]);
    const at = Number(firm[3]) * 12 + (Number(firm[4]) - 1) + Math.max(0, need - have) + 1;
    return { name, progress: `Provisional · ${have} of ${need} months`, eta: `firm from about ${MONTHS[at % 12]} ${Math.floor(at / 12)}`, percent: Math.min(100, Math.round((have / need) * 100)), provisional: true };
  }
  const m = /Needs (\d+) consecutive months[^;]*; (\d+) recorded up to (\d{4})-(\d{2})/.exec(text);
  if (!m) return { name, progress: text.replace(/^[^:]+:\s*/, ""), eta: null, percent: null };
  const need = Number(m[1]), have = Number(m[2]);
  // The last missing month must close before it scores, so the score arrives the month after.
  const index = Number(m[3]) * 12 + (Number(m[4]) - 1) + Math.max(0, need - have) + 1;
  return {
    name, progress: `${have} of ${need} months recorded`,
    eta: have >= need ? null : `scores from about ${MONTHS[index % 12]} ${Math.floor(index / 12)}`,
    percent: Math.min(100, Math.round((have / need) * 100)),
  };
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
  /** Net worth, last point − previous point of the trend series (`worthChange`). */
  readonly change: Money | null;
  /** The previous point's month label, e.g. "Nov 2026"; null with no change. */
  readonly changeSince?: string | null;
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
  readonly changeSince: string | null;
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
    note: p.state === "unknown" ? ((w) => `Waiting: ${w.progress}${w.eta ? `, ${w.eta}` : ""}`)(waitingPillar(PILLAR_LABEL[p.pillar], p.missing)) : p.state === "not-applicable" ? "Does not apply to you"
      : card.provisional.some((q) => q.pillar === p.pillar) ? ((w) => `${w.progress}, ${w.eta}`)(waitingPillar(PILLAR_LABEL[p.pillar], card.provisional.filter((q) => q.pillar === p.pillar).map((q) => q.note)))
      : "Scored from your records",
  }));
  const firmLater = card.provisional.map((p) => waitingPillar(PILLAR_LABEL[p.pillar], [p.note]));
  const waiting = [...card.composite.pillars.filter((p) => p.state === "unknown")
    .map((p) => waitingPillar(PILLAR_LABEL[p.pillar], p.state === "unknown" ? p.missing : [])), ...firmLater];
  if (card.tier === null) {
    const missing = pillars.filter((p) => !p.known).length;
    return { word: "Unscored", sub: missing === 0 ? "Nothing to score yet" : `${count(missing, missing === 1 ? "pillar needs" : "pillars need")} data first`, pillars, waiting };
  }
  const capped = card.tier.tier !== card.tier.earned;
  if (card.provisional.length > 0) {
    return { word: LEVEL_LABEL(card.tier.tier), sub: `Provisional · ${count(card.provisional.length, card.provisional.length === 1 ? "pillar uses" : "pillars use")} a short history${capped ? " · held back by a ceiling" : ""}`, pillars, waiting };
  }
  return { word: LEVEL_LABEL(card.tier.tier), sub: capped ? "Held back by a ceiling" : "From your own records", pillars, waiting };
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
    { label: input.changeSince ? `Since ${input.changeSince}` : "Change", value: input.change === null ? "—" : compact(input.change), note: input.change === null ? "Needs two months of history" : "Change in Net worth" },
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
    { label: "Total worth", value: compact(b.total), note: "Short + Mid + Long − all debts" },
    { label: "Peak book net worth", value: input.peak.isZero ? "—" : compact(input.peak), note: "Highest month-end on the books, last year" },
    { label: "Saved, 12 months", value: compact(input.income12.minus(input.expense12)), note: `${compact(input.income12)} in, ${compact(input.expense12)} out` },
  ];
  return {
    net: rupee(b.net, 0),
    total: rupee(b.total, 0),
    change: input.change,
    changeSince: input.change === null ? null : input.changeSince ?? null,
    health: health(input.card),
    moves: moves(input),
    insights,
    moreInsights,
    horizons: horizonRows(input.lines, Money.zero(b.net.currency)),
    flows: input.flows,
  };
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

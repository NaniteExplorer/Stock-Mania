/**
 * The /projection growth chart (mockup: Retirement.dc.html): pure, no I/O, no clock.
 *
 * Solid line = what the retirement funds actually held at past year-ends (read
 * from the books). Dashed line = the same funds carried forward at a stated rate
 * with the owner's monthly contribution. Shaded band = the same sum at the
 * stated conservative and ideal rates. It is arithmetic on stated rates, shown
 * as a range and labelled "a projection, not a promise" — never a probability
 * and never a single number without its range. The scenario fan below it stays
 * the place where uncertainty is replayed from history (PRODUCT-REQUIREMENT §6).
 *
 * Any missing input becomes a named refusal; no default is substituted.
 */
import { compact, type Figure } from "@/core/format";
import { Money } from "@/core/money";

export type FundId = "EPF" | "NPS" | "PPF" | "OTHER";
export type FundPick = "ALL" | Exclude<FundId, "OTHER">;
export type Span = "1" | "5" | "10" | "RETIRE";

export interface StatedRate {
  readonly low: number;
  readonly mid: number;
  readonly high: number;
  /** Where the figure comes from, shown beside it. Not verified against today's notification. */
  readonly basis: string;
}

/**
 * Stated annual rates. EPF and PPF are administered rates reset by the government;
 * NPS follows the market, so its range is wide. The screen shows each basis and
 * tells the owner to check the current notified rate.
 */
export const STATED_RATES: Readonly<Record<FundId, StatedRate>> = Object.freeze({
  EPF: { low: 0.075, mid: 0.0825, high: 0.0825, basis: "EPFO declared rate 8.25%, low case 7.5%" },
  PPF: { low: 0.065, mid: 0.071, high: 0.071, basis: "PPF notified rate 7.1%, low case 6.5%" },
  NPS: { low: 0.08, mid: 0.1, high: 0.12, basis: "Market-linked: 10%, range 8–12%" },
  OTHER: { low: 0.06, mid: 0.075, high: 0.09, basis: "Unlabelled retirement account: 7.5%, range 6–9%" },
});

export const MILESTONES: readonly { readonly rupees: number; readonly label: string }[] = Object.freeze([
  { rupees: 1e7, label: "₹1 Cr" },
  { rupees: 5e7, label: "₹5 Cr" },
]);

export const CAVEAT = "A projection, not a promise: EPF and PPF rates are reset every year and NPS follows the market. Shown in future rupees.";
export const NO_FUNDS = "No EPF, NPS or PPF balance is recorded yet.";
export const NO_AGE = "Your age is not set: add your date of birth so the chart knows where today sits.";
export const NO_RETIREMENT_AGE = "Retirement age is not set.";
export const NO_CONTRIBUTION = "Monthly contribution is not set, so the line cannot be carried forward.";
export const RETIRED = "Retirement age is not after your current age, so there is nothing to project.";

export interface FundBalance {
  readonly id: FundId;
  readonly name: string;
  readonly now: Money;
  /** Year-end balances before today, oldest first. */
  readonly history: readonly { readonly year: number; readonly value: Money }[];
}

export interface RetirementInputs {
  readonly funds: readonly FundBalance[];
  readonly currentAge: number | null;
  readonly retirementAge: number | null;
  readonly monthlyContribution: Money | null;
  readonly thisYear: number;
  readonly pick: FundPick;
  readonly span: Span;
}

export interface Choice<T extends string> { readonly value: T; readonly label: string; readonly now: Figure | null; readonly current: boolean }

export interface RetirementChart {
  readonly width: number;
  readonly height: number;
  readonly actual: string;
  readonly projected: string;
  readonly band: string;
  readonly todayX: number;
  readonly baseY: number;
  readonly grid: readonly number[];
  readonly marks: readonly { readonly x: number; readonly y: number; readonly label: string }[];
  readonly startLabel: string;
  readonly endLabel: string;
}

export type RetirementView =
  | { readonly kind: "refused"; readonly reasons: readonly string[]; readonly funds: readonly Choice<FundPick>[] }
  | {
      readonly kind: "ready";
      readonly funds: readonly Choice<FundPick>[];
      readonly spans: readonly Choice<Span>[];
      readonly eyebrow: string;
      readonly headline: Figure;
      readonly range: string;
      readonly chartLabel: string;
      readonly chart: RetirementChart;
      readonly rows: readonly { readonly label: string; readonly value: string }[];
      readonly putIn: Figure;
      readonly growth: Figure;
      readonly retirementAge: number;
      readonly table: readonly { readonly age: number; readonly low: Figure; readonly mid: Figure; readonly high: Figure }[];
    };

/** Which fund an account is, from its name or code. Unknown names stay OTHER rather than guessed. */
export function fundOf(text: string): FundId {
  const t = text.toUpperCase();
  if (/\bEPF\b|PROVIDENT/.test(t)) return "EPF";
  if (/\bNPS\b|PENSION SYSTEM/.test(t)) return "NPS";
  if (/\bPPF\b/.test(t)) return "PPF";
  return "OTHER";
}

export const parsePick = (raw: string | undefined): FundPick => (raw === "EPF" || raw === "NPS" || raw === "PPF" ? raw : "ALL");
export const parseSpan = (raw: string | undefined): Span => (raw === "1" || raw === "5" || raw === "10" ? raw : "RETIRE");

export function hrefFor(pick: FundPick, span: Span): string {
  const p = new URLSearchParams();
  if (pick !== "ALL") p.set("fund", pick);
  if (span !== "RETIRE") p.set("span", span);
  const q = p.toString();
  return q ? `/projection?${q}` : "/projection";
}

const rupees = (m: Money) => m.toApproximateNumber();
const money = (v: number) => Money.fromRupees(Math.round(v));

/** Year-by-year value of the picked funds at one rate case. Contribution is split by current balance. */
export function simulate(funds: readonly FundBalance[], monthly: number, years: number, rate: keyof Omit<StatedRate, "basis">): number[] {
  const total = funds.reduce((s, f) => s + rupees(f.now), 0);
  const out: number[] = [];
  for (let y = 0; y <= years; y++) {
    let sum = 0;
    for (const f of funds) {
      const r = STATED_RATES[f.id][rate];
      const share = total > 0 ? rupees(f.now) / total : 1 / funds.length;
      let v = rupees(f.now);
      for (let k = 0; k < y; k++) v = v * (1 + r) + monthly * share * 12 * (1 + r / 2);
      sum += v;
    }
    out.push(sum);
  }
  return out;
}

const W = 860;
const H = 300;
const r1 = (v: number) => Math.round(v * 10) / 10;

export function buildRetirementView(input: RetirementInputs): RetirementView {
  const present = new Set(input.funds.map((f) => f.id));
  const named = (["EPF", "NPS", "PPF"] as const).filter((id) => present.has(id));
  const sumNow = (fs: readonly FundBalance[]) => fs.reduce((s, f) => s.plus(f.now), Money.zero());
  // Offer the picker only when it can split something: two or more named funds.
  const pickable = named.length >= 2;
  const pick: FundPick = pickable && input.pick !== "ALL" && present.has(input.pick) ? input.pick : "ALL";
  const funds: Choice<FundPick>[] = !pickable ? [] : [
    { value: "ALL", label: "All retirement", now: compact(sumNow(input.funds)), current: pick === "ALL" },
    ...named.map((id) => ({ value: id, label: id === "NPS" ? "NPS Tier I" : id, now: compact(sumNow(input.funds.filter((f) => f.id === id))), current: pick === id })),
  ];

  const reasons: string[] = [];
  if (input.funds.length === 0) reasons.push(NO_FUNDS);
  if (input.currentAge === null) reasons.push(NO_AGE);
  if (input.retirementAge === null) reasons.push(NO_RETIREMENT_AGE);
  if (input.monthlyContribution === null) reasons.push(NO_CONTRIBUTION);
  if (input.currentAge !== null && input.retirementAge !== null && input.retirementAge <= input.currentAge) reasons.push(RETIRED);
  if (reasons.length > 0) return { kind: "refused", reasons, funds };

  const age = input.currentAge!;
  const retire = input.retirementAge!;
  const chosen = pick === "ALL" ? input.funds : input.funds.filter((f) => f.id === pick);
  const monthlyAll = rupees(input.monthlyContribution!);
  // A single fund gets its share of the monthly contribution by current balance.
  const monthly = monthlyAll * (rupees(sumNow(chosen)) / Math.max(1, rupees(sumNow(input.funds))));
  const toRetire = retire - age;
  const years = input.span === "RETIRE" ? toRetire : Number(input.span);
  const mid = simulate(chosen, monthly, years, "mid");
  const low = simulate(chosen, monthly, years, "low");
  const high = simulate(chosen, monthly, years, "high");

  // History: sum per year across the chosen funds; today is the last point.
  const byYear = new Map<number, number>();
  for (const f of chosen) for (const h of f.history) byYear.set(h.year, (byYear.get(h.year) ?? 0) + rupees(h.value));
  const past = [...byYear.entries()].sort((a, b) => a[0] - b[0]);
  const histW = past.length === 0 ? 0 : input.span === "RETIRE" ? 200 : 300;

  const top = Math.max(1, high[years]!, ...past.map((p) => p[1])) * 1.08;
  const y = (v: number) => r1(H - (Math.max(0, v) / top) * (H - 20));
  const px = (i: number) => r1(histW + ((W - histW - 10) * i) / Math.max(1, years));
  const hx = (i: number) => r1(past.length === 0 ? 0 : (histW * i) / past.length);
  const actualPts = [...past.map((p, i) => `${hx(i)} ${y(p[1])}`), `${histW} ${y(mid[0]!)}`];
  const proj = mid.map((v, i) => `${i ? "L" : "M"}${px(i)} ${y(v)}`).join(" ");
  const bandTop = high.map((v, i) => `${i ? "L" : "M"}${px(i)} ${y(v)}`).join(" ");
  const bandBot = low.map((v, i) => `L${px(i)} ${y(v)}`).reverse().join(" ");
  const marks = MILESTONES.flatMap((m) => {
    const i = mid.findIndex((v) => v >= m.rupees);
    return i > 0 ? [{ x: px(i), y: y(mid[i]!), label: `${m.label} · age ${age + i}` }] : [];
  });

  const endAge = age + years;
  const fundWord = pick === "ALL" ? chosen.map((f) => f.id).filter((v, i, a) => a.indexOf(v) === i).join(" + ") : pick;
  const end = money(mid[years]!);
  // Contributed vs growth, always at retirement (the aside is "At {retire}, of the total").
  const midRetire = simulate(chosen, monthly, toRetire, "mid");
  const putIn = rupees(sumNow(chosen)) + monthly * 12 * toRetire;
  const rateText = pick === "ALL" ? chosen.map((f) => STATED_RATES[f.id].basis).filter((v, i, a) => a.indexOf(v) === i).join(" · ") : STATED_RATES[pick].basis;
  const spanLabel = (s: Span) => (s === "RETIRE" ? `To ${retire}` : `${s}Y`);
  return {
    kind: "ready",
    funds,
    spans: (["1", "5", "10", "RETIRE"] as const).map((s) => ({ value: s, label: spanLabel(s), now: null, current: s === input.span })),
    eyebrow: `${input.span === "RETIRE" ? `At retirement · age ${retire}` : `In ${years} ${years === 1 ? "year" : "years"} · age ${endAge}`} · ${fundWord}`,
    headline: compact(end),
    range: `Between ${compact(money(low[years]!))} and ${compact(money(high[years]!))} · today ${compact(money(mid[0]!))}`,
    chartLabel: `Retirement funds at ${compact(money(mid[0]!))} today, carried forward to ${compact(end)} by age ${endAge}, between ${compact(money(low[years]!))} and ${compact(money(high[years]!))}.`,
    chart: {
      width: W, height: H + 20,
      actual: `M${actualPts.join(" L")}`,
      projected: proj,
      band: `${bandTop} ${bandBot} Z`,
      todayX: histW,
      baseY: H,
      grid: [H - (H - 20) / 3, H - (2 * (H - 20)) / 3].map(r1),
      marks,
      startLabel: past.length > 0 ? String(past[0]![0]) : "Today",
      endLabel: `${input.thisYear + years} · age ${endAge}`,
    },
    rows: [
      { label: "Retire at", value: String(retire) },
      { label: "Your age today", value: String(age) },
      { label: "Rate", value: rateText },
      { label: "Monthly in", value: compact(money(monthly)) },
      { label: "Step-up", value: "None" },
    ],
    putIn: compact(money(putIn)),
    growth: compact(money(midRetire[toRetire]! - putIn)),
    retirementAge: retire,
    table: mid.map((v, i) => ({ age: age + i, low: compact(money(low[i]!)), mid: compact(money(v)), high: compact(money(high[i]!)) })),
  };
}

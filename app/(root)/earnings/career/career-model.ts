/**
 * The /career view model: pure, no I/O, no clock. Every figure is a FigureValue, so an
 * absence reaches the screen as an em-dash with its reason, never a zero. Chart
 * geometry is computed here from exact ratios; amounts never become floats.
 */
import { compact, percentage, rupee, unknown, type FigureValue } from "@/core/format";
import { Money } from "@/core/money";
import { exactRatio } from "@/core/ratio";
import { CalendarDate } from "@/core/time";
import {
  breakdownOf, COMPONENT_LABELS, resolveInHand,
  type CompensationRevision, type Employment, type RevisionKind,
} from "@/domain/compensation";
import {
  calendarYearPeriod, financialYearPeriod, financialYearsSpanned, fixedPayCagr, hikes, inHandRatio, periodCompensation, rateSegments, yearOnYear,
  type CompensationPeriod, type CtcBasis, type Derived, type PeriodCompensation, type StackKey,
} from "@/domain/compensation-metrics";
import type { Percentage } from "@/core/numeric";
import { employerShortLabel } from "@/ui/employers/presets";

export type ChartTab = "ctc" | "inhand" | "yoy" | "hike" | "timeline";
export type Axis = "fy" | "cy";
export interface CareerQuery { readonly chart: ChartTab; readonly basis: CtcBasis; readonly equity: boolean; readonly axis: Axis }

export function parseQuery(params: Record<string, string | string[] | undefined>): CareerQuery {
  const one = (k: string) => (typeof params[k] === "string" ? (params[k] as string) : "");
  const chart = (["ctc", "inhand", "yoy", "hike", "timeline"] as const).find((c) => c === one("chart")) ?? "ctc";
  return { chart, basis: one("basis") === "earned" ? "EARNED" : "ANNUALISED", equity: one("equity") === "1", axis: one("axis") === "cy" ? "cy" : "fy" };
}

export function hrefFor(q: CareerQuery, change: Partial<CareerQuery>): string {
  const n = { ...q, ...change };
  const parts = [`chart=${n.chart}`, `basis=${n.basis === "EARNED" ? "earned" : "annualised"}`, `axis=${n.axis}`];
  if (n.equity) parts.push("equity=1");
  return `/earnings/career?${parts.join("&")}`;
}

const DMY = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const dmy = (d: CalendarDate) => DMY.format(d.toUtcInstant());
const MY = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
export const my = (d: CalendarDate) => MY.format(d.toUtcInstant());
const derived = (v: Derived<Percentage>): FigureValue => (v.ok ? percentage(v.value, 1) : unknown(v.reason));
const formulaOf = (v: Derived<Percentage>): string => (v.ok ? v.formula : v.reason);

export const REVISION_LABELS: Readonly<Record<RevisionKind, string>> = {
  JOINING: "Joining", APPRAISAL: "Appraisal", PROMOTION: "Promotion", COUNTER_OFFER: "Counter-offer", CORRECTION: "Correction",
};

/** Series order and colour slot (1–5 chart tokens, 6 = muted, 7 = unallocated outline). */
export const STACK_ORDER: readonly { key: StackKey; label: string; slot: number }[] = [
  { key: "BASE", label: COMPONENT_LABELS.BASE, slot: 1 },
  { key: "HRA_ALLOWANCES", label: COMPONENT_LABELS.HRA_ALLOWANCES, slot: 2 },
  { key: "VARIABLE_TARGET", label: COMPONENT_LABELS.VARIABLE_TARGET, slot: 3 },
  { key: "JOINING_BONUS", label: COMPONENT_LABELS.JOINING_BONUS, slot: 4 },
  { key: "RETENTION_BONUS", label: COMPONENT_LABELS.RETENTION_BONUS, slot: 4 },
  { key: "EMPLOYER_PF", label: COMPONENT_LABELS.EMPLOYER_PF, slot: 6 },
  { key: "GRATUITY", label: COMPONENT_LABELS.GRATUITY, slot: 6 },
  { key: "BENEFITS", label: COMPONENT_LABELS.BENEFITS, slot: 6 },
  { key: "OTHER", label: COMPONENT_LABELS.OTHER, slot: 6 },
  { key: "UNALLOCATED", label: "Unallocated", slot: 7 },
  { key: "EQUITY_GRANT", label: COMPONENT_LABELS.EQUITY_GRANT, slot: 5 },
];

export const CHART_W = 640, CHART_H = 220;
const PAD_L = 8, PAD_B = 24, PAD_T = 12;

export interface Rect { readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly slot: number; readonly title: string }
export interface Tick { readonly x: number; readonly label: string }

const frac = (part: bigint, whole: bigint): number => (whole === 0n ? 0 : Number(exactRatio(part, whole)));

export interface StackChart { readonly rects: readonly Rect[]; readonly ticks: readonly Tick[]; readonly legend: readonly { label: string; slot: number }[]; readonly summary: string; readonly rows: readonly PeriodRow[] }
export interface PeriodRow { readonly label: string; readonly value: FigureValue; readonly partial: boolean; readonly formula: string }

function stackChart(rows: readonly PeriodCompensation[], equity: boolean): StackChart {
  const pick = (r: PeriodCompensation) => (equity ? r.total : r.cash);
  const max = rows.reduce((m, r) => { const v = pick(r); return v !== null && v.minor > m ? v.minor : m; }, 0n);
  const slotW = (CHART_W - PAD_L) / Math.max(rows.length, 1);
  const barW = Math.min(56, slotW * 0.6);
  const plotH = CHART_H - PAD_B - PAD_T;
  const rects: Rect[] = [];
  const used = new Set<StackKey>();
  rows.forEach((row, i) => {
    if (row.stack === null) return;
    let y = CHART_H - PAD_B;
    for (const s of STACK_ORDER) {
      if (!equity && s.key === "EQUITY_GRANT") continue;
      const v = row.stack.get(s.key);
      if (!v || !v.isPositive) continue;
      used.add(s.key);
      const h = frac(v.minor, max) * plotH;
      y -= h;
      rects.push({ x: PAD_L + i * slotW + (slotW - barW) / 2, y, w: barW, h, slot: s.slot, title: `${row.period.label} · ${s.label}: ${rupee(v, 0)}` });
    }
  });
  const ticks = rows.map((r, i) => ({ x: PAD_L + i * slotW + slotW / 2, label: r.period.label.replace("FY ", "") }));
  const shown = rows.filter((r) => pick(r) !== null);
  const last = shown[shown.length - 1];
  const summary = shown.length === 0
    ? "No CTC to chart yet."
    : `${equity ? "Total" : "Cash"} CTC by year, ${rows[0].basis === "EARNED" ? "earned in the year" : "annualised at year end"}: ${shown.map((r) => `${r.period.label} ${compact(pick(r)!)}${r.partial ? " (partial)" : ""}`).join(", ")}. Latest ${last.period.label} ${rupee(pick(last)!, 0)}.`;
  return {
    rects, ticks, summary,
    legend: STACK_ORDER.filter((s) => used.has(s.key)).map((s) => ({ label: s.label, slot: s.slot })),
    rows: rows.map((r) => ({ label: r.period.label, value: pick(r) === null ? unknown("Not employed — a gap, not zero.") : rupee(pick(r)!, 0), partial: r.partial, formula: r.formula })),
  };
}

export interface StepChart { readonly path: string; readonly dots: readonly { x: number; y: number; title: string }[]; readonly ticks: readonly Tick[]; readonly summary: string }

function inHandChart(revisions: readonly CompensationRevision[], asOf: CalendarDate): StepChart {
  const points = revisions.flatMap((r) => { const net = resolveInHand(r.inHand).net; return net === null ? [] : [{ on: r.effectiveOn, net }]; });
  if (points.length === 0) return { path: "", dots: [], ticks: [], summary: "No in-hand pay entered yet." };
  const start = points[0].on, end = asOf.isAfter(points[points.length - 1].on) ? asOf : points[points.length - 1].on;
  const span = BigInt(Math.max(start.daysUntil(end), 1));
  const max = points.reduce((m, p) => (p.net.minor > m ? p.net.minor : m), 0n);
  const plotW = CHART_W - PAD_L * 2, plotH = CHART_H - PAD_B - PAD_T;
  const x = (d: CalendarDate) => PAD_L + frac(BigInt(start.daysUntil(d)), span) * plotW;
  const y = (m: Money) => CHART_H - PAD_B - frac(m.minor, max) * plotH;
  let path = "";
  points.forEach((p, i) => {
    path += i === 0 ? `M${x(p.on).toFixed(1)},${y(p.net).toFixed(1)}` : `H${x(p.on).toFixed(1)}V${y(p.net).toFixed(1)}`;
  });
  path += `H${x(end).toFixed(1)}`;
  const years = new Set<number>();
  const ticks = points.flatMap((p) => (years.has(p.on.year) ? [] : (years.add(p.on.year), [{ x: x(p.on), label: String(p.on.year) }])));
  return {
    path, ticks,
    dots: points.map((p) => ({ x: x(p.on), y: y(p.net), title: `${dmy(p.on)}: ${rupee(p.net, 0)} a month` })),
    summary: `Monthly in-hand pay: ${points.map((p) => `${rupee(p.net, 0)} from ${dmy(p.on)}`).join("; ")}.`,
  };
}

export interface PercentBar { readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly negative: boolean; readonly marked: boolean; readonly label: string; readonly title: string }
export interface BarChart { readonly bars: readonly PercentBar[]; readonly zeroY: number; readonly summary: string; readonly refused: readonly string[] }

function percentBars(items: readonly { label: string; value: Derived<Percentage>; marked: boolean }[], what: string): BarChart {
  const ok = items.flatMap((i) => (i.value.ok ? [{ ...i, scaled: i.value.value.scaled }] : []));
  const maxAbs = ok.reduce((m, i) => { const a = i.scaled < 0n ? -i.scaled : i.scaled; return a > m ? a : m; }, 1n);
  const hasNeg = ok.some((i) => i.scaled < 0n);
  const plotH = CHART_H - PAD_B - PAD_T;
  const zeroY = hasNeg ? PAD_T + plotH / 2 : CHART_H - PAD_B;
  const scale = hasNeg ? plotH / 2 : plotH;
  const slotW = (CHART_W - PAD_L) / Math.max(items.length, 1);
  const barW = Math.min(40, slotW * 0.6);
  const bars = items.flatMap((i, idx) => {
    if (!i.value.ok) return [];
    const s = i.value.value.scaled;
    const h = frac(s < 0n ? -s : s, maxAbs) * scale;
    return [{ x: PAD_L + idx * slotW + (slotW - barW) / 2, y: s < 0n ? zeroY : zeroY - h, w: barW, h: Math.max(h, 1), negative: s < 0n, marked: i.marked, label: i.label, title: `${i.label}: ${percentage(i.value.value, 1)}` }];
  });
  return {
    bars, zeroY,
    refused: items.flatMap((i) => (i.value.ok ? [] : [`${i.label}: ${i.value.reason}`])),
    summary: ok.length === 0 ? `No ${what} yet — needs two pay changes.` : `${what}: ${items.map((i) => `${i.label} ${i.value.ok ? percentage(i.value.value, 1) : "—"}${i.marked ? " (job switch)" : ""}`).join(", ")}.`,
  };
}

export interface Band { readonly x: number; readonly w: number; readonly row: number; readonly label: string; readonly title: string }
function timeline(employments: readonly Employment[], asOf: CalendarDate): { bands: readonly Band[]; ticks: readonly Tick[]; summary: string } {
  if (employments.length === 0) return { bands: [], ticks: [], summary: "No jobs yet." };
  const start = employments[0].startedOn;
  const end = employments.reduce((m, e) => CalendarDate.max(m, e.endedOn ?? asOf), asOf);
  const span = BigInt(Math.max(start.daysUntil(end), 1));
  const plotW = CHART_W - PAD_L * 2;
  const x = (d: CalendarDate) => PAD_L + frac(BigInt(start.daysUntil(d)), span) * plotW;
  const rows: CalendarDate[] = [];
  const bands = employments.map((e) => {
    let row = rows.findIndex((busyUntil) => busyUntil.isBefore(e.startedOn));
    if (row === -1) { row = rows.length; rows.push(e.endedOn ?? asOf); } else rows[row] = e.endedOn ?? asOf;
    return { x: x(e.startedOn), w: Math.max(x(e.endedOn ?? asOf) - x(e.startedOn), 2), row, label: employerShortLabel(e.employerName), title: `${e.employerName} · ${e.role}: ${dmy(e.startedOn)} – ${e.endedOn ? dmy(e.endedOn) : "now"}` };
  });
  const ticks: Tick[] = [];
  for (let y = start.year; y <= end.year; y++) { const d = CalendarDate.of(y, 1, 1); if (!d.isBefore(start)) ticks.push({ x: x(d), label: String(y) }); }
  return { bands, ticks, summary: `Jobs: ${employments.map((e) => `${e.employerName} as ${e.role}, ${dmy(e.startedOn)} to ${e.endedOn ? dmy(e.endedOn) : "now"}`).join("; ")}.` };
}

export interface RevisionRowView {
  readonly id: string; readonly effectiveOn: string; readonly effectiveIso: string; readonly kind: string; readonly title: string | null;
  readonly total: FigureValue; readonly cash: FigureValue; readonly unallocated: string | null; readonly overAllocated: boolean;
  readonly inHand: FigureValue; readonly inHandGap: string | null; readonly hike: FigureValue | null; readonly isSwitch: boolean; readonly hikeFormula: string | null;
  readonly breakdown: readonly { label: string; value: string; note: string | null }[];
  readonly revision: CompensationRevision;
}
export interface EmploymentView {
  readonly employment: Employment; readonly id: string; readonly title: string; readonly subtitle: string; readonly overlapWarning: boolean;
  /** Latest title: the newest pay change's title if set, else the role. */
  readonly latestTitle: string; readonly current: boolean; readonly dates: string;
  readonly revisions: readonly RevisionRowView[];
}

export interface CareerView {
  readonly query: CareerQuery;
  readonly kpis: {
    readonly currentCtc: FigureValue; readonly currentCtcDetail: string;
    readonly inHand: FigureValue; readonly inHandDetail: string;
    readonly lastHike: FigureValue; readonly lastHikeDetail: string;
    readonly cagr: FigureValue; readonly cagrFormula: string;
  };
  readonly partial: boolean;
  readonly ctc: StackChart;
  readonly inhand: StepChart;
  readonly yoy: BarChart;
  readonly hike: BarChart;
  readonly timeline: ReturnType<typeof timeline>;
  readonly employments: readonly EmploymentView[];
  readonly employmentOptions: readonly { id: string; label: string }[];
}

export function buildCareerView(input: { employments: readonly Employment[]; revisions: readonly CompensationRevision[]; overlaps: readonly (readonly [string, string])[] }, asOf: CalendarDate, query: CareerQuery): CareerView {
  const { employments, revisions } = input;
  const segments = rateSegments(employments, revisions);
  const periods: CompensationPeriod[] = query.axis === "cy"
    ? financialYearsSpanned(employments, asOf).length === 0 ? [] : rangeYears(employments[0].startedOn.year, asOf.year).map((y) => calendarYearPeriod(CalendarDate.of(y, 6, 1)))
    : financialYearsSpanned(employments, asOf).map(financialYearPeriod);
  const rows = periods.map((p) => periodCompensation(segments, p, query.basis, asOf));
  const annualRows = query.basis === "ANNUALISED" ? rows : periods.map((p) => periodCompensation(segments, p, "ANNUALISED", asOf));
  const allHikes = hikes(revisions);
  const hikeById = new Map(allHikes.map((h) => [h.to.id, h]));
  const ordered = [...revisions].sort((a, b) => a.effectiveOn.compareTo(b.effectiveOn));
  const current = [...ordered].reverse().find((r) => !r.effectiveOn.isAfter(asOf)) ?? null;
  const currentNet = current ? resolveInHand(current.inHand) : null;
  const lastHike = allHikes.filter((h) => !h.to.effectiveOn.isAfter(asOf)).at(-1) ?? null;
  const cagr = fixedPayCagr(revisions);
  const overlapIds = new Set(input.overlaps.flat());

  const recurring = (r: CompensationRevision, equity: boolean) => { const b = breakdownOf(r); return (equity ? b.totalCtc : b.cashCtc).minus(b.oneTime); };

  return {
    query,
    kpis: {
      currentCtc: current ? rupee(recurring(current, query.equity), 0) : unknown("No pay change in force yet."),
      currentCtcDetail: current ? `${query.equity ? "Total incl. ESOP (notional)" : "Cash"}, recurring, since ${dmy(current.effectiveOn)}` : "Add a pay change",
      inHand: currentNet?.net ? rupee(currentNet.net, 0) : unknown("No in-hand pay entered."),
      inHandDetail: currentNet?.net && current ? `${derivedText(inHandRatio(currentNet.net, current))} of cash CTC · a month` : "Monthly, after deductions",
      lastHike: lastHike ? derived(query.equity ? lastHike.total : lastHike.cash) : unknown("Needs two pay changes."),
      lastHikeDetail: lastHike ? `${lastHike.isSwitch ? "Job switch" : REVISION_LABELS[lastHike.to.kind]}, ${dmy(lastHike.to.effectiveOn)} · fixed ${derivedText(lastHike.fixed)}` : "Needs two pay changes",
      cagr: derived(cagr),
      cagrFormula: formulaOf(cagr),
    },
    partial: revisions.length < 2,
    ctc: stackChart(rows, query.equity),
    inhand: inHandChart(ordered, asOf),
    yoy: percentBars(yearOnYear(annualRows, query.equity).map((y) => ({ label: y.period.label.replace("FY ", ""), value: y.change, marked: false })), "Year-on-year change (annualised at year end)"),
    hike: percentBars(allHikes.map((h) => ({ label: dmyShort(h.to.effectiveOn), value: query.equity ? h.total : h.cash, marked: h.isSwitch })), "Hike at each pay change"),
    timeline: timeline(employments, asOf),
    employmentOptions: employments.map((e) => ({ id: e.id, label: `${e.employerName} — ${e.role}` })),
    employments: [...employments].reverse().map((e) => ({
      employment: e,
      id: e.id,
      title: e.employerName,
      latestTitle: ordered.filter((r) => r.employmentId === e.id && r.titleAtRevision).at(-1)?.titleAtRevision ?? e.role,
      current: e.endedOn === null,
      dates: `${my(e.startedOn)} – ${e.endedOn ? my(e.endedOn) : "Present"}`,
      subtitle: [e.team, e.location].filter(Boolean).join(" · "),
      overlapWarning: overlapIds.has(e.id),
      revisions: ordered.filter((r) => r.employmentId === e.id).reverse().map((r) => {
        const b = breakdownOf(r);
        const ih = resolveInHand(r.inHand);
        const h = hikeById.get(r.id);
        return {
          id: r.id, effectiveOn: dmy(r.effectiveOn), effectiveIso: r.effectiveOn.toISO(), kind: REVISION_LABELS[r.kind], title: r.titleAtRevision,
          total: rupee(b.totalCtc, 0), cash: rupee(b.cashCtc, 0),
          unallocated: b.unallocated === null || b.unallocated.isZero || r.components.length === 0 ? null : rupee(b.unallocated, 0),
          overAllocated: b.unallocated !== null && b.unallocated.isNegative,
          inHand: ih.net ? rupee(ih.net, 0) : unknown("Not entered."),
          inHandGap: ih.gap ? rupee(ih.gap, 0) : null,
          hike: h ? derived(query.equity ? h.total : h.cash) : null,
          isSwitch: h?.isSwitch ?? false,
          hikeFormula: h ? formulaOf(query.equity ? h.total : h.cash) : null,
          breakdown: r.components.map((c) => ({ label: c.label, value: rupee(c.annual, 0), note: c.equity ? `notional: ${rupee(c.equity.grantValue, 0)} over ${c.equity.vestingYears} yrs, ${c.equity.cliffMonths}-month cliff` : c.isOneTime ? "one-time" : null })),
          revision: r,
        };
      }),
    })),
  };
}

const derivedText = (v: Derived<Percentage>): string => (v.ok ? percentage(v.value, 1) : "—");
const DM = new Intl.DateTimeFormat("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" });
const dmyShort = (d: CalendarDate) => DM.format(d.toUtcInstant());
function rangeYears(from: number, to: number): number[] { const out: number[] = []; for (let y = from; y <= to; y++) out.push(y); return out; }



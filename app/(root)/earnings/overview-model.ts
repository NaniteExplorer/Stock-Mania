/**
 * Earnings Overview view model: pure, no I/O. Every figure is a FigureValue, so an
 * absence reaches the screen as an em-dash with its reason, never a zero. Each figure
 * carries its formula (acceptance criterion, earnings-hub.md).
 */
import { percentage, rupee, unknown, type FigureValue } from "@/core/format";
import type { CalendarDate } from "@/core/time";
import type { CompensationRevision, Employment } from "@/domain/compensation";
import type { CtcBasis, Derived } from "@/domain/compensation-metrics";
import { careerTimeline, earningsKpis, earningsYears, RECEIVED_FORMULA } from "@/domain/earnings-overview";
import type { JournalEntryInput } from "@/domain/money-journal";
import type { Money } from "@/core/money";
import type { Percentage } from "@/core/numeric";

export const REFERENCE_LABEL = "Reference record — not in net worth";

export interface OverviewQuery { readonly basis: CtcBasis; readonly equity: boolean }

export function parseOverviewQuery(params: Record<string, string | string[] | undefined>): OverviewQuery {
  const one = (k: string) => (typeof params[k] === "string" ? (params[k] as string) : "");
  return { basis: one("basis") === "earned" ? "EARNED" : "ANNUALISED", equity: one("equity") === "1" };
}

export function overviewHref(q: OverviewQuery, change: Partial<OverviewQuery>): string {
  const n = { ...q, ...change };
  const parts: string[] = [];
  if (n.basis === "EARNED") parts.push("basis=earned");
  if (n.equity) parts.push("equity=1");
  return parts.length ? `/earnings?${parts.join("&")}` : "/earnings";
}

const DMY = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
const my = (d: CalendarDate) => DMY.format(d.toUtcInstant());

export interface KpiView { readonly value: FigureValue; readonly detail: string; readonly formula: string }
export interface YearRowView {
  readonly key: string; readonly label: string;
  readonly promised: FigureValue; readonly received: FigureValue; readonly realisation: FigureValue;
  readonly partial: boolean; readonly unrecorded: boolean; readonly promisedFormula: string;
  /** Minor units for the chart; a key is absent when that side is unknown (a gap, never a zero bar). */
  readonly chart: { x: string; promised?: number; received?: number };
}
export interface TimelineView { readonly key: string; readonly when: string; readonly employer: string; readonly roles: string; readonly revisions: string }

export interface OverviewView {
  readonly query: OverviewQuery;
  readonly hasCareer: boolean;
  readonly hasJournal: boolean;
  readonly kpis: { readonly ctc: KpiView; readonly inHand: KpiView; readonly lifetime: KpiView; readonly received: KpiView; readonly hike: KpiView };
  readonly years: readonly YearRowView[];
  readonly unrecordedCount: number;
  readonly timeline: readonly TimelineView[];
  readonly chartSummary: string;
  readonly receivedFormula: string;
}

const money = (d: Derived<Money>): FigureValue => (d.ok ? rupee(d.value, 0) : unknown(d.reason));
const pct = (d: Derived<Percentage>): FigureValue => (d.ok ? percentage(d.value, 1) : unknown(d.reason));
const formula = (d: Derived<unknown>) => (d.ok ? d.formula : d.reason);

export function buildOverviewView(
  input: { employments: readonly Employment[]; revisions: readonly CompensationRevision[]; entries: readonly JournalEntryInput[] },
  asOf: CalendarDate,
  query: OverviewQuery,
): OverviewView {
  const base = { ...input, asOf, basis: query.basis, includeEquity: query.equity };
  const k = earningsKpis(base);
  const years = earningsYears(base).map((y): YearRowView => {
    const label = `FY ${y.fy.label}`;
    const chart: YearRowView["chart"] = { x: y.fy.label };
    if (y.promised) chart.promised = Number(y.promised.minor);
    if (y.received) chart.received = Number(y.received.minor);
    return {
      key: String(y.fy.startYear), label, chart,
      promised: y.promised ? rupee(y.promised, 0) : unknown("No pay in force in this year."),
      received: y.received ? rupee(y.received, 0) : unknown("Unrecorded: no journal entry in this year."),
      realisation: y.realisation ? percentage(y.realisation, 0) : unknown("Needs both a promised and a received figure."),
      partial: y.promisedPartial, unrecorded: y.received === null, promisedFormula: y.promisedFormula,
    };
  });
  const recordedBoth = years.filter((y) => y.chart.promised !== undefined && y.chart.received !== undefined).length;
  const what = query.equity ? "total CTC incl. ESOP" : "cash CTC";
  return {
    query,
    hasCareer: input.employments.length > 0,
    hasJournal: input.entries.length > 0,
    kpis: {
      ctc: { value: money(k.currentCtc), detail: query.equity ? "Total incl. ESOP, recurring" : "Cash, recurring", formula: formula(k.currentCtc) },
      inHand: { value: money(k.currentInHand), detail: "A month, after deductions", formula: formula(k.currentInHand) },
      lifetime: { value: money(k.lifetimeReceived), detail: "Salary, bonus, arrears, govt schemes", formula: formula(k.lifetimeReceived) },
      received: { value: money(k.totalReceived), detail: "Every money-in, incl. loans back and family money", formula: formula(k.totalReceived) },
      hike: {
        value: pct(k.lastHike),
        detail: k.lastHikeOn ? `${k.lastHikeIsSwitch ? "Job switch" : "Revision"}, ${my(k.lastHikeOn)}` : "Recurring pay vs the revision before",
        formula: formula(k.lastHike),
      },
    },
    years,
    unrecordedCount: years.filter((y) => y.unrecorded).length,
    timeline: careerTimeline(input.employments, input.revisions).map((t) => ({
      key: t.employment.id,
      when: `${my(t.employment.startedOn)} – ${t.employment.endedOn ? my(t.employment.endedOn) : "present"}`,
      employer: t.employment.employerName,
      roles: t.titles.join(" → "),
      revisions: t.revisions === 1 ? "1 pay change" : `${t.revisions} pay changes`,
    })),
    chartSummary: years.length === 0
      ? "No years to compare yet."
      : `${years.length} financial years from FY ${years[0].label.slice(3)} to FY ${years[years.length - 1].label.slice(3)}; ${recordedBoth} have both promised ${what} and cash received.`,
    receivedFormula: RECEIVED_FORMULA,
  };
}

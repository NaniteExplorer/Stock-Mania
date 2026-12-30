/**
 * Investment analytics builders (investments-v3 phase 6, `requirements/investments-v3/analytics.md`).
 *
 * Pure classes over already-computed facts: phase 1 return statements, stored daily
 * closes, the stored target allocation, the stored CPI series and open lots.
 * No clock, no I/O. Anything without a source returns a reason, never a number.
 */
import type { Result } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import type { Percentage } from "@/core/numeric";
import type { CalendarDate } from "@/core/time";
import { Ratio } from "@/core/units";
import type { CpiPoint } from "./cpi-series";
import type { InvestmentReturnError, InvestmentReturnStatement } from "./investment-returns";
import { allocation, correlation, volatility } from "./portfolio";

export type Unavailable = { readonly ok: false; readonly code: string; readonly reason: string };
export type Available<T> = { readonly ok: true; readonly value: T };
export type Measured<T> = Available<T> | Unavailable;

const available = <T>(value: T): Available<T> => ({ ok: true, value });
const missing = (code: string, reason: string): Unavailable => ({ ok: false, code, reason });

/* ═══ Attribution waterfall ═══════════════════════════════════════════ */

export interface AttributedReturnRow {
  readonly label: string;
  readonly statement: Result<InvestmentReturnStatement, InvestmentReturnError>;
}

export interface WaterfallStep {
  readonly label: string;
  readonly amount: Money;
  /** Running total before and after this step. */
  readonly from: Money;
  readonly to: Money;
}

export interface ReturnWaterfall {
  readonly steps: readonly WaterfallStep[];
  readonly total: Money;
}

/** Steps sum exactly to the total: both fold the same bigint statements. */
export class ReturnWaterfallBuilder {
  build(rows: readonly AttributedReturnRow[]): Measured<ReturnWaterfall> {
    const blocked = rows.filter((row) => !row.statement.ok);
    if (blocked.length > 0) {
      const first = blocked[0]!.statement;
      return missing(first.ok ? "INCOMPLETE_VALUATION" : first.error.code, `Returns are unavailable for ${blocked.map((row) => row.label).join(", ")}.`);
    }
    let running = Money.zero(Currency.reporting);
    const steps: WaterfallStep[] = [];
    for (const row of rows) {
      if (!row.statement.ok) continue;
      const amount = row.statement.value.totalReturn;
      if (amount.isZero) continue;
      const to = running.plus(amount);
      steps.push(Object.freeze({ label: row.label, amount, from: running, to }));
      running = to;
    }
    return available(Object.freeze({ steps: Object.freeze(steps), total: running }));
  }
}

/* ═══ Top movers ══════════════════════════════════════════════════════ */

export interface MoverCandidate {
  readonly instrumentId: string;
  readonly label: string;
  readonly isHeld: boolean;
  readonly statement: Result<InvestmentReturnStatement, InvestmentReturnError>;
}

export interface ReturnMover {
  readonly instrumentId: string;
  readonly label: string;
  readonly isHeld: boolean;
  readonly totalReturn: Money;
  /** |total return| ÷ the largest |total return| among the movers, 0..1, for bar length. */
  readonly magnitude: number;
}

export interface ReturnMovers {
  readonly contributors: readonly ReturnMover[];
  readonly drags: readonly ReturnMover[];
  /** Holdings left out because their returns are unavailable. */
  readonly unavailable: readonly string[];
}

export class ReturnMoverRanker {
  constructor(private readonly perSide: number = 5) {}

  rank(candidates: readonly MoverCandidate[]): ReturnMovers {
    const valued = candidates.flatMap((c) => (c.statement.ok ? [{ c, total: c.statement.value.totalReturn }] : []));
    const contributors = valued.filter((v) => v.total.isPositive).sort((a, b) => compareMoney(b.total, a.total)).slice(0, this.perSide);
    const drags = valued.filter((v) => v.total.isNegative).sort((a, b) => compareMoney(a.total, b.total)).slice(0, this.perSide);
    const largest = Math.max(0, ...[...contributors, ...drags].map((v) => Math.abs(v.total.toApproximateNumber())));
    const toMover = (v: { c: MoverCandidate; total: Money }): ReturnMover => Object.freeze({
      instrumentId: v.c.instrumentId,
      label: v.c.label,
      isHeld: v.c.isHeld,
      totalReturn: v.total,
      magnitude: largest > 0 ? Math.abs(v.total.toApproximateNumber()) / largest : 0,
    });
    return Object.freeze({
      contributors: Object.freeze(contributors.map(toMover)),
      drags: Object.freeze(drags.map(toMover)),
      unavailable: Object.freeze(candidates.filter((c) => !c.statement.ok).map((c) => c.label)),
    });
  }
}

function compareMoney(a: Money, b: Money): number {
  return a.minor === b.minor ? 0 : a.minor < b.minor ? -1 : 1;
}

/* ═══ Long-term lot timeline ══════════════════════════════════════════ */

export interface OpenLotForTerm {
  readonly lotId: string;
  readonly instrumentId: string;
  readonly label: string;
  readonly acquiredOn: CalendarDate;
  readonly openCost: Money;
}

/** Months after which a holding of the instrument is long-term; null when it never is. */
export interface LongTermPeriodResolver {
  monthsFor(instrumentId: string): number | null;
}

export interface TurningLongTermLot {
  readonly lotId: string;
  readonly instrumentId: string;
  readonly label: string;
  readonly acquiredOn: CalendarDate;
  /** First day the lot is long-term (held for more than N months). */
  readonly longTermOn: CalendarDate;
  readonly daysAway: number;
  /** 0..1 along the horizon, for placement on the timeline. */
  readonly position: number;
  readonly openCost: Money;
}

export class LongTermLotTimeline {
  constructor(private readonly periods: LongTermPeriodResolver, private readonly horizonDays: number = 120) {}

  build(lots: readonly OpenLotForTerm[], asOf: CalendarDate): readonly TurningLongTermLot[] {
    const out: TurningLongTermLot[] = [];
    for (const lot of lots) {
      if (!lot.openCost.isPositive) continue;
      const months = this.periods.monthsFor(lot.instrumentId);
      if (months === null) continue;
      // §2(42A): long-term when held for MORE than N months — the day after the anniversary.
      const longTermOn = lot.acquiredOn.plusMonths(months).plusDays(1);
      const daysAway = asOf.daysUntil(longTermOn);
      if (daysAway <= 0 || daysAway > this.horizonDays) continue;
      out.push(Object.freeze({
        lotId: lot.lotId,
        instrumentId: lot.instrumentId,
        label: lot.label,
        acquiredOn: lot.acquiredOn,
        longTermOn,
        daysAway,
        position: daysAway / this.horizonDays,
        openCost: lot.openCost,
      }));
    }
    return Object.freeze(out.sort((a, b) => a.daysAway - b.daysAway));
  }

  get horizon(): number {
    return this.horizonDays;
  }
}

/* ═══ Allocation drift ════════════════════════════════════════════════ */

export interface HeldValue {
  readonly instrumentId: string;
  readonly assetGroup: string;
  readonly value: Money;
}

export interface TargetSleeve {
  readonly id: string;
  readonly share: Percentage;
}

export interface AllocationDriftRow {
  readonly id: string;
  readonly label: string;
  readonly value: Money;
  readonly weightPct: number;
  readonly targetPct: number | null;
  readonly driftPts: number | null;
}

export interface AllocationDrift {
  readonly rows: readonly AllocationDriftRow[];
  readonly maxAbsDriftPts: number | null;
}

export const UNTARGETED_SLEEVE = "__untargeted__";

/**
 * A stored sleeve id names an instrument (as `/settings/allocation` stores it) or an asset
 * group. Each holding goes to its instrument's sleeve first, else its group's sleeve, else
 * "Untargeted" — never split or guessed.
 */
export class AllocationDriftBuilder {
  build(held: readonly HeldValue[], target: readonly TargetSleeve[], labelOf: (id: string) => string): Measured<AllocationDrift> {
    if (target.length === 0) return missing("TARGET_ALLOCATION_NOT_STORED", "No target allocation is stored (Settings → Allocation).");
    const ids = new Set(target.map((t) => t.id));
    const sums = new Map<string, Money>();
    for (const h of held) {
      const sleeve = ids.has(h.instrumentId) ? h.instrumentId : ids.has(h.assetGroup) ? h.assetGroup : UNTARGETED_SLEEVE;
      sums.set(sleeve, (sums.get(sleeve) ?? Money.zero(h.value.currency)).plus(h.value));
    }
    const slices = [
      ...target.map((t) => ({ id: t.id, label: labelOf(t.id), value: sums.get(t.id) ?? Money.zero(Currency.reporting), targetWeight: t.share })),
      ...(sums.has(UNTARGETED_SLEEVE) ? [{ id: UNTARGETED_SLEEVE, label: "Untargeted", value: sums.get(UNTARGETED_SLEEVE)!, targetWeight: undefined }] : []),
    ];
    const rows = allocation(slices).map((row, index) => Object.freeze({
      id: slices[index]!.id,
      label: row.label,
      value: row.value,
      weightPct: row.weight.toApproximateNumber(),
      targetPct: row.targetWeight ? row.targetWeight.toApproximateNumber() : null,
      driftPts: row.drift ? row.drift.toApproximateNumber() : null,
    }));
    const drifts = rows.flatMap((r) => (r.driftPts === null ? [] : [Math.abs(r.driftPts)]));
    return available(Object.freeze({ rows: Object.freeze(rows), maxAbsDriftPts: drifts.length ? Math.max(...drifts) : null }));
  }
}

/* ═══ Per-holding risk from stored closes ═════════════════════════════ */

export interface ClosingSeries {
  readonly instrumentId: string;
  readonly label: string;
  /** Ascending by date; `on` is ISO yyyy-mm-dd. */
  readonly closes: readonly { readonly on: string; readonly close: number }[];
}

/** Fewer aligned daily returns than this and a risk figure is not shown. */
export const MIN_RISK_OBSERVATIONS = 30;

function returnsByDate(series: ClosingSeries): Map<string, number> {
  const out = new Map<string, number>();
  for (let i = 1; i < series.closes.length; i += 1) {
    const prev = series.closes[i - 1]!.close;
    const cur = series.closes[i]!.close;
    if (prev > 0 && Number.isFinite(cur)) out.set(series.closes[i]!.on, cur / prev - 1);
  }
  return out;
}

export class HoldingVolatilityEstimator {
  /** Annualised volatility in percent (σ daily × √252), or a reason. */
  estimate(series: ClosingSeries): Measured<number> {
    const returns = [...returnsByDate(series).values()];
    if (returns.length < MIN_RISK_OBSERVATIONS) {
      return missing("INSUFFICIENT_BARS", `${returns.length} daily returns stored; ${MIN_RISK_OBSERVATIONS} needed.`);
    }
    return available(volatility(returns.map(Ratio)).toApproximateNumber());
  }
}

export interface CorrelationMatrix {
  readonly labels: readonly string[];
  /** Row-major; null where the pair has too few common days. Diagonal is 1. */
  readonly cells: readonly (readonly (number | null)[])[];
}

export class HoldingCorrelationMatrix {
  build(series: readonly ClosingSeries[]): CorrelationMatrix {
    const returns = series.map(returnsByDate);
    const cells = series.map((_, i) => series.map((__, j) => {
      if (i === j) return 1;
      const a: Ratio[] = [];
      const b: Ratio[] = [];
      for (const [on, value] of returns[i]!) {
        const other = returns[j]!.get(on);
        if (other !== undefined) {
          a.push(Ratio(value));
          b.push(Ratio(other));
        }
      }
      if (a.length < MIN_RISK_OBSERVATIONS) return null;
      const r = correlation(a, b);
      return r === null ? null : Number(r);
    }));
    return Object.freeze({ labels: Object.freeze(series.map((s) => s.label)), cells: Object.freeze(cells.map((row) => Object.freeze(row))) });
  }
}

/* ═══ Real return ═════════════════════════════════════════════════════ */

export interface RealReturn {
  /** Fractions, e.g. 0.101 for 10.1%. */
  readonly real: number;
  readonly inflation: number;
  readonly fromMonth: string;
  readonly throughMonth: string;
}

/** Fisher: (1 + nominal) ÷ (1 + annualised CPI change) − 1, over the owner's stored CPI. */
export class RealReturnDeflator {
  deflate(nominal: number, cpi: readonly CpiPoint[], from: CalendarDate, through: CalendarDate): Measured<RealReturn> {
    const fromMonth = from.toISO().slice(0, 7);
    const throughMonth = through.toISO().slice(0, 7);
    const sorted = [...cpi].sort((a, b) => a.month.localeCompare(b.month));
    const end = [...sorted].reverse().find((p) => p.month <= throughMonth);
    if (!end) return missing("CPI_SERIES_UNAVAILABLE", "No CPI point is stored (Settings → CPI).");
    const start = sorted.find((p) => p.month >= fromMonth && p.base === end.base);
    if (!start || start.month >= end.month) return missing("CPI_SERIES_UNAVAILABLE", `No CPI points on base ${end.base} span ${fromMonth} to ${end.month}.`);
    const months = monthsBetween(start.month, end.month);
    if (months < 12) return missing("CPI_SERIES_UNAVAILABLE", "The stored CPI covers less than a year of the investment period.");
    const inflation = (Number(end.indexScaled) / Number(start.indexScaled)) ** (12 / months) - 1;
    return available(Object.freeze({ real: (1 + nominal) / (1 + inflation) - 1, inflation, fromMonth: start.month, throughMonth: end.month }));
  }
}

function monthsBetween(a: string, b: string): number {
  const [ay, am] = a.split("-").map(Number);
  const [by, bm] = b.split("-").map(Number);
  return (by! - ay!) * 12 + (bm! - am!);
}

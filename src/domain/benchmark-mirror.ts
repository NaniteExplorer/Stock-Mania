/**
 * Benchmark mirror (investments-v3 mockup parity, track P-A).
 *
 * "Every rupee you put in, also put in Nifty 50 on the same day": each external cash
 * flow of the portfolio is replayed into index units at that day's close. A buy (money
 * leaving the investor, negative) buys index units; a sale or payout (positive) sells
 * them. A day with no close (holiday, weekend, gap in the series) uses the last close
 * on or before it — never a later one, so the replay cannot look ahead.
 *
 * Exact arithmetic: closes are parsed to paise and index units are held as a bigint
 * scaled by {@link MIRROR_UNIT_SCALE}; every rupee figure is a `Money`. Pure: no clock,
 * no I/O.
 */
import { DomainError, Err, Ok, type Result } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import type { CalendarDate } from "@/core/time";
import { xirr, type Cashflow, type Xirr } from "@/domain/portfolio";

/** Index units are stored × 10^8, so a ₹1 buy at a ₹25,000 close keeps 4,000 units. */
export const MIRROR_UNIT_SCALE = 100_000_000n;

export interface BenchmarkClose {
  readonly on: CalendarDate;
  /** Closing level as decimal text, e.g. "24512.35". */
  readonly close: string;
}

export interface MirrorPoint {
  readonly on: CalendarDate;
  /** Market value of the mirror's index units at the close on or before `on`. */
  readonly mirrorValue: Money;
  /** Net cash put in so far: buys minus sales and payouts (never below zero is not enforced). */
  readonly netInvested: Money;
}

export interface BenchmarkMirror {
  readonly symbol: string;
  readonly points: readonly MirrorPoint[];
  readonly mirrorValue: Money;
  /** The investor's own value today (held units only, P16). */
  readonly yourValue: Money;
  /** yourValue − mirrorValue. */
  readonly alpha: Money;
  readonly yourXirr: Xirr;
  readonly mirrorXirr: Xirr;
  /** yourXirr − mirrorXirr as a fraction; null when either XIRR is undefined. */
  readonly alphaPerYear: number | null;
  /** Sales the mirror could not fully fund because it held fewer index units (clamped at zero). */
  readonly shortfalls: number;
  readonly flowCount: number;
}

export interface MirrorReplayInput {
  readonly symbol: string;
  /** External flows only (no synthetic closing value), any order. */
  readonly flows: readonly Cashflow[];
  readonly closes: readonly BenchmarkClose[];
  readonly yourValue: Money;
  readonly asOf: CalendarDate;
}

/** Replays cash flows into a benchmark index; one instance, many calls. */
export class BenchmarkMirrorReplayer {
  replay(input: MirrorReplayInput): Result<BenchmarkMirror, DomainError> {
    const flows = [...input.flows].filter((flow) => !flow.amount.isZero && flow.on.isOnOrBefore(input.asOf)).sort((a, b) => a.on.compareTo(b.on));
    if (flows.length === 0) return Err(new DomainError("MIRROR_NO_FLOWS", "There are no dated buys or sales to replay."));
    if (flows.some((flow) => flow.amount.currency.code !== Currency.reporting.code)) {
      return Err(new DomainError("MIRROR_CURRENCY", "A cash flow is not in rupees, so it cannot be replayed into the index."));
    }
    const closes = this.parseCloses(input.closes);
    if (closes.length === 0) return Err(new DomainError("MIRROR_NO_CLOSES", `No ${input.symbol} closing prices are available.`));
    if (flows[0]!.on.isBefore(closes[0]!.on)) {
      return Err(new DomainError("MIRROR_HISTORY_TOO_SHORT", `${input.symbol} history starts ${closes[0]!.on.toISO()}, after your first cash flow on ${flows[0]!.on.toISO()}.`));
    }

    let units = 0n;
    let netMinor = 0n;
    let shortfalls = 0;
    let cursor = 0;
    let flowIndex = 0;
    const points: MirrorPoint[] = [];
    const closeOn = (on: CalendarDate): bigint => {
      while (cursor + 1 < closes.length && closes[cursor + 1]!.on.isOnOrBefore(on)) cursor += 1;
      return closes[cursor]!.minor;
    };
    const applyThrough = (on: CalendarDate) => {
      while (flowIndex < flows.length && flows[flowIndex]!.on.isOnOrBefore(on)) {
        const flow = flows[flowIndex]!;
        const price = closeOn(flow.on);
        const delta = (flow.amount.minor < 0n ? -flow.amount.minor : flow.amount.minor) * MIRROR_UNIT_SCALE / price;
        if (flow.amount.isNegative) {
          units += delta;
        } else if (delta > units) {
          units = 0n;
          shortfalls += 1;
        } else {
          units -= delta;
        }
        netMinor -= flow.amount.minor;
        flowIndex += 1;
      }
    };
    const valueAt = (on: CalendarDate) => Money.fromMinor(divideHalfUp(units * closeOn(on), MIRROR_UNIT_SCALE));

    for (const on of this.sampleDates(flows[0]!.on, input.asOf)) {
      applyThrough(on);
      points.push(Object.freeze({ on, mirrorValue: valueAt(on), netInvested: Money.fromMinor(netMinor) }));
    }
    const mirrorValue = points[points.length - 1]!.mirrorValue;
    const yourXirr = xirr([...flows, { on: input.asOf, amount: input.yourValue, note: "Closing market value" }]);
    const mirrorXirr = xirr([...flows, { on: input.asOf, amount: mirrorValue, note: "Mirror closing value" }]);
    return Ok(Object.freeze({
      symbol: input.symbol,
      points: Object.freeze(points),
      mirrorValue,
      yourValue: input.yourValue,
      alpha: input.yourValue.minus(mirrorValue),
      yourXirr,
      mirrorXirr,
      alphaPerYear: yourXirr.ok && mirrorXirr.ok
        ? yourXirr.rate.percent.toApproximateNumber() / 100 - mirrorXirr.rate.percent.toApproximateNumber() / 100
        : null,
      shortfalls,
      flowCount: flows.length,
    }));
  }

  /** First flow day, every month end in between, and `asOf`. */
  private sampleDates(first: CalendarDate, asOf: CalendarDate): CalendarDate[] {
    const dates: CalendarDate[] = [first];
    let month = first.endOfMonth();
    while (month.isBefore(asOf)) {
      if (month.isAfter(first)) dates.push(month);
      month = month.plusDays(1).endOfMonth();
    }
    if (asOf.isAfter(first)) dates.push(asOf);
    return dates;
  }

  private parseCloses(closes: readonly BenchmarkClose[]): { on: CalendarDate; minor: bigint }[] {
    const byDay = new Map<string, { on: CalendarDate; minor: bigint }>();
    for (const close of closes) {
      let minor: bigint;
      try {
        minor = Money.fromRupees(close.close).minor;
      } catch {
        continue;
      }
      if (minor > 0n) byDay.set(close.on.toISO(), { on: close.on, minor });
    }
    return [...byDay.values()].sort((a, b) => a.on.compareTo(b.on));
  }
}

function divideHalfUp(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < 0n;
  const magnitude = negative ? -numerator : numerator;
  const rounded = (magnitude + denominator / 2n) / denominator;
  return negative ? -rounded : rounded;
}

/**
 * "Your value vs invested vs benchmark" for a mutual-fund holding (mockup-parity P-B).
 *
 * Same-cash-flow comparison: every stored buy is replayed as a purchase of benchmark
 * units at the benchmark's close on (or the last close before) the trade date; every
 * sell redeems the same *fraction* of benchmark units as it redeemed fund units. The
 * invested line is open cost: buys add their cash, sells release average cost
 * proportionally. Values are minor-unit integers rounded for display only — the
 * ledger figures elsewhere on the page stay authoritative (P16: held units only).
 */
import { DomainError, Err, Ok, type Result } from "@/core/kernel";
import type { CalendarDate } from "@/core/time";
import type { NavPoint } from "./fund-trailing-returns";

export interface BenchmarkClose {
  readonly on: string; // ISO date
  readonly close: number;
}

/** Index closes for the benchmark; infra implements it over the public market source. */
export interface FundBenchmarkHistoryPort {
  readonly label: string;
  closes(from: CalendarDate, to: CalendarDate): Promise<Result<readonly BenchmarkClose[]>>;
}

export interface FundCashFlow {
  readonly on: string; // ISO date
  readonly side: "BUY" | "SELL";
  /** Split-normalised units. */
  readonly units: number;
  /** Cash paid (buy, incl. charges) or received (sell), minor units. */
  readonly amountMinor: number;
}

export interface FundBenchmarkPoint {
  readonly on: string;
  readonly youMinor: number;
  readonly investedMinor: number;
  readonly benchmarkMinor: number | null;
}

export interface FundBenchmarkSeries {
  readonly benchmarkLabel: string;
  readonly points: readonly FundBenchmarkPoint[];
  readonly latest: FundBenchmarkPoint;
  /** Null when the benchmark line could not be built for every flow. */
  readonly benchmarkReason: string | null;
}

const lastOnOrBefore = <T extends { on: string }>(sorted: readonly T[], iso: string): T | null => {
  let lo = 0;
  let hi = sorted.length - 1;
  let found: T | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const item = sorted[mid]!;
    if (item.on <= iso) {
      found = item;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
};

export class FundBenchmarkComparison {
  build(input: {
    navs: readonly NavPoint[];
    flows: readonly FundCashFlow[];
    benchmark: readonly BenchmarkClose[] | null;
    benchmarkLabel: string;
    benchmarkUnavailable?: string;
  }): Result<FundBenchmarkSeries, DomainError> {
    const flows = [...input.flows].filter((flow) => flow.units > 0).sort((a, b) => a.on.localeCompare(b.on));
    const first = flows[0];
    if (!first) return Err(new DomainError("FUND_BENCHMARK_NO_FLOWS", "No purchases recorded for this fund"));
    const navs = [...input.navs].filter((nav) => nav.closeMinor > 0).sort((a, b) => a.on.localeCompare(b.on));
    const dates = navs.filter((nav) => nav.on >= first.on);
    if (dates.length < 2) return Err(new DomainError("FUND_BENCHMARK_NO_NAV", "Not enough stored NAV history since your first purchase"));

    const bench = input.benchmark ? [...input.benchmark].filter((b) => b.close > 0).sort((a, b) => a.on.localeCompare(b.on)) : [];
    let benchmarkReason: string | null = input.benchmark ? null : (input.benchmarkUnavailable ?? "Benchmark history unavailable");

    let units = 0;
    let invested = 0;
    let benchUnits = 0;
    let next = 0;
    const points: FundBenchmarkPoint[] = [];
    for (const nav of dates) {
      while (next < flows.length && flows[next]!.on <= nav.on) {
        const flow = flows[next++]!;
        if (flow.side === "BUY") {
          units += flow.units;
          invested += flow.amountMinor;
          const close = benchmarkReason ? null : lastOnOrBefore(bench, flow.on);
          if (!benchmarkReason && !close) benchmarkReason = `No ${input.benchmarkLabel} close on or before ${flow.on}`;
          if (close) benchUnits += flow.amountMinor / close.close;
        } else if (units > 0) {
          const fraction = Math.min(1, flow.units / units);
          invested -= invested * fraction;
          benchUnits -= benchUnits * fraction;
          units -= units * fraction;
        }
      }
      const close = benchmarkReason ? null : lastOnOrBefore(bench, nav.on);
      points.push(Object.freeze({
        on: nav.on,
        youMinor: Math.round(units * nav.closeMinor),
        investedMinor: Math.round(invested),
        benchmarkMinor: close ? Math.round(benchUnits * close.close) : null,
      }));
    }
    const series = benchmarkReason ? points.map((point) => Object.freeze({ ...point, benchmarkMinor: null })) : points;
    return Ok(Object.freeze({
      benchmarkLabel: input.benchmarkLabel,
      points: Object.freeze(series),
      latest: series[series.length - 1]!,
      benchmarkReason,
    }));
  }
}

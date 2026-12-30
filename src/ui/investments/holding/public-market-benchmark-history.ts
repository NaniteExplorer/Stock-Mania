import { DomainError, Err, Ok, type Result } from "@/core/kernel";
import type { CalendarDate } from "@/core/time";
import { mapHistory, type PublicMarketSourcePort } from "@/app/public-market.usecases";
import type { BenchmarkClose, FundBenchmarkHistoryPort } from "./fund-benchmark-comparison";

/**
 * Nifty 50 (^NSEI) daily closes over the public market source (Yahoo chart, 10y/1d).
 * Read-only, no user data leaves the server; memoised for six hours per process.
 */
export class PublicMarketBenchmarkHistory implements FundBenchmarkHistoryPort {
  private memo: { at: number; closes: readonly BenchmarkClose[] } | null = null;

  constructor(
    private readonly source: PublicMarketSourcePort,
    readonly symbol = "^NSEI",
    readonly label = "Nifty 50",
    private readonly deadlineMs = 5_000,
    private readonly now: () => number = Date.now,
  ) {}

  async closes(from: CalendarDate, to: CalendarDate): Promise<Result<readonly BenchmarkClose[]>> {
    const all = await this.load();
    if (!all.ok) return all;
    const lo = from.toISO();
    const hi = to.toISO();
    return Ok(all.value.filter((close) => close.on >= lo && close.on <= hi));
  }

  private async load(): Promise<Result<readonly BenchmarkClose[]>> {
    if (this.memo && this.now() - this.memo.at < 6 * 3_600_000) return Ok(this.memo.closes);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const payload = await Promise.race([
        this.source.chart(this.symbol, "10y", "1d"),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("deadline")), this.deadlineMs); }),
      ]);
      const closes = mapHistory(payload).map((point) => ({ on: new Date(point.t).toISOString().slice(0, 10), close: point.c }));
      if (closes.length === 0) return Err(new DomainError("BENCHMARK_EMPTY", `No ${this.label} history returned`));
      this.memo = { at: this.now(), closes: Object.freeze(closes) };
      return Ok(this.memo.closes);
    } catch (cause) {
      return Err(new DomainError("BENCHMARK_UNAVAILABLE", `${this.label} history could not be fetched`, { cause }));
    } finally {
      clearTimeout(timer);
    }
  }
}

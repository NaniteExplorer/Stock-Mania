/**
 * ViewBenchmarkMirror — "You vs the Nifty mirror" (investments-v3 mockup parity, P-A).
 *
 * Reads the portfolio's external cash flows (the same ledger postings lifetime XIRR
 * uses), drops the synthetic closing value, and replays the rest into Nifty 50 closes
 * from the public market source. Your value is held units only (P16); sold units and
 * payouts appear as the cash flows they were, never as worth. Nothing is written.
 */
import { DomainError, Err, Ok, type AppError, type Result, type UseCase, type UserId } from "@/core/kernel";
import type { Money } from "@/core/money";
import type { CalendarDate } from "@/core/time";
import { BenchmarkMirrorReplayer, type BenchmarkClose, type BenchmarkMirror } from "@/domain/benchmark-mirror";
import type { Cashflow } from "@/domain/portfolio";

export const NIFTY_50_SYMBOL = "^NSEI";
/** The note `PortfolioReturns` puts on the synthetic final inflow. */
export const CLOSING_VALUE_NOTE = "Closing market value";

/** Structural: `PortfolioReturns` (container `investing.returns`) satisfies it. */
export interface PortfolioCashflowSource {
  execute(input: { userId: UserId; asOf: CalendarDate }): Promise<Result<{ readonly flows: readonly Cashflow[]; readonly currentValue: Money | null; readonly unconvertedFlows: readonly string[] }, AppError>>;
}

/** Daily closes of an index; an empty list when the source is unreachable. */
export interface BenchmarkCloseSource {
  closes(symbol: string): Promise<readonly BenchmarkClose[]>;
}

export interface BenchmarkMirrorInput {
  readonly userId: UserId;
  readonly asOf: CalendarDate;
  /** Held market value (P16) from the same `asOf`'s returns view. */
  readonly yourValue: Money;
}

export class ViewBenchmarkMirror implements UseCase<BenchmarkMirrorInput, BenchmarkMirror> {
  constructor(
    private readonly cashflows: PortfolioCashflowSource,
    private readonly closes: BenchmarkCloseSource,
    private readonly replayer: BenchmarkMirrorReplayer = new BenchmarkMirrorReplayer(),
    private readonly symbol: string = NIFTY_50_SYMBOL,
  ) {}

  async execute(input: BenchmarkMirrorInput): Promise<Result<BenchmarkMirror, AppError>> {
    const [returns, closes] = await Promise.all([
      this.cashflows.execute({ userId: input.userId, asOf: input.asOf }),
      this.closes.closes(this.symbol).catch(() => [] as readonly BenchmarkClose[]),
    ]);
    if (!returns.ok) return returns;
    if (returns.value.unconvertedFlows.length > 0) {
      return Err(new DomainError("MIRROR_UNCONVERTED_FLOWS", `${returns.value.unconvertedFlows.length} cash flow(s) could not be converted to rupees on their own dates, so the mirror would be wrong.`));
    }
    if (closes.length === 0) return Err(new DomainError("MIRROR_NO_CLOSES", "Nifty 50 prices could not be fetched right now."));
    const flows = returns.value.flows.filter((flow) => !(flow.note === CLOSING_VALUE_NOTE && flow.on.compareTo(input.asOf) === 0));
    const mirror = this.replayer.replay({ symbol: this.symbol, flows, closes, yourValue: input.yourValue, asOf: input.asOf });
    return mirror.ok ? Ok(mirror.value) : mirror;
  }
}

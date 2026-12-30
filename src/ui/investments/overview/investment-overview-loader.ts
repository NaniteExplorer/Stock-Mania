/**
 * Runs `ViewInvestmentReturns` once for one `asOf` (D6) and maps it to a screen state.
 * When the returns load, the score/signals (analytics), the Nifty mirror and the CPI
 * series are read in parallel for the same `asOf`. Each may fail on its own: its panel
 * then shows the reason. An error is a state, not a throw, so the nav stays usable.
 */
import { DomainError, Err, type AppError, type Result, type UseCase, type UserId } from "@/core/kernel";
import type { CalendarDate } from "@/core/time";
import type { CpiPoint } from "@/domain/cpi-series";
import type { BenchmarkMirror } from "@/domain/benchmark-mirror";
import type { ValuePortfolioInput } from "@/app/investing.usecases";
import type { InvestmentReturnsView } from "@/app/investment-returns.usecases";
import type { InvestmentAnalyticsView } from "@/app/investment-analytics.usecases";
import type { BenchmarkMirrorInput } from "@/app/investment-benchmark-mirror.usecases";
import type { InvestmentOverviewModel, InvestmentOverviewPresenter } from "./investment-overview-presenter";
import type { OverviewInsightSources } from "./investment-overview-insight-presenter";

export type InvestmentOverviewState =
  | { readonly kind: "READY"; readonly model: InvestmentOverviewModel }
  | { readonly kind: "EMPTY" }
  | { readonly kind: "ERROR"; readonly message: string };

export interface InvestmentOverviewInsightPorts {
  readonly analytics: UseCase<{ userId: UserId; asOf: CalendarDate }, InvestmentAnalyticsView>;
  readonly mirror: UseCase<BenchmarkMirrorInput, BenchmarkMirror>;
  readonly cpi: UseCase<{ readonly userId: UserId }, readonly CpiPoint[]>;
}

export class InvestmentOverviewLoader {
  constructor(
    private readonly returns: UseCase<ValuePortfolioInput, InvestmentReturnsView>,
    private readonly presenter: InvestmentOverviewPresenter,
    private readonly insights: InvestmentOverviewInsightPorts | null = null,
  ) {}

  async load(userId: UserId, asOf: CalendarDate): Promise<InvestmentOverviewState> {
    const result = await this.returns.execute({ userId, asOf });
    if (!result.ok) return { kind: "ERROR", message: result.error.message };
    if (result.value.byInstrument.length === 0) return { kind: "EMPTY" };
    const sources = this.insights ? await this.readInsights(this.insights, result.value, userId, asOf) : null;
    return { kind: "READY", model: this.presenter.present(result.value, sources) };
  }

  private async readInsights(ports: InvestmentOverviewInsightPorts, view: InvestmentReturnsView, userId: UserId, asOf: CalendarDate): Promise<OverviewInsightSources> {
    const statement = view.statement;
    const mirror: Promise<Result<BenchmarkMirror, AppError>> = statement.ok
      ? this.settle(ports.mirror.execute({ userId, asOf, yourValue: statement.value.heldMarketValue }))
      : Promise.resolve(Err(statement.error));
    const [analytics, mirrorResult, cpi] = await Promise.all([
      this.settle(ports.analytics.execute({ userId, asOf })),
      mirror,
      this.settle(ports.cpi.execute({ userId })),
    ]);
    return { analytics, mirror: mirrorResult, cpi };
  }

  /** A thrown source becomes a failed result, so one panel cannot take down the screen. */
  private async settle<T>(work: Promise<Result<T, AppError>>): Promise<Result<T, AppError>> {
    try {
      return await work;
    } catch (error) {
      return Err(new DomainError("INSIGHT_SOURCE_FAILED", error instanceof Error ? error.message : "This source could not be read."));
    }
  }
}

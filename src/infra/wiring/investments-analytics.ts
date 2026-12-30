/**
 * Composition for `/investments/analysis` (T-analytics). Reuses the container's wired
 * returns, bar analysis, target allocation and CPI use cases and instrument repository;
 * adds only the read-only lifetime lot reader. Not hooked into `container.ts` by this
 * track — the coordinator may replace this with `investing.analytics` (see analytics.md).
 */
import { ViewInvestmentAnalytics } from "@/app/investment-analytics.usecases";
import { services } from "@/infra/container";
import { db } from "@/infra/db/client";
import { DrizzleLifetimeLotCostReader } from "@/infra/lifetime-lot-cost-reader";

type AnalyticsServices = Pick<ReturnType<typeof services>, "investing" | "targetAllocation" | "cpiSeries" | "repositories">;

export class InvestmentsAnalyticsFactory {
  constructor(private readonly container: AnalyticsServices = services()) {}

  view(): ViewInvestmentAnalytics {
    const { investing, targetAllocation, cpiSeries, repositories } = this.container;
    return new ViewInvestmentAnalytics(
      investing.investmentReturns,
      investing.analysis,
      targetAllocation.load,
      cpiSeries.load,
      new DrizzleLifetimeLotCostReader(db),
      repositories.instruments,
    );
  }
}

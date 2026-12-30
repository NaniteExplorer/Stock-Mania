/**
 * Composition for the T-platform screens (investments-v3/platform.md).
 *
 * Takes the container's existing services so `container.ts` need not change; the
 * coordinator may hold one instance there instead:
 *   investmentsPlatform: new InvestmentsPlatformWiring({ investmentReturns, valuePortfolio, lots, platforms, incomes }).build()
 */
import { ReturnAttributionAggregator } from "@/domain/investment-returns";
import { RegimeRegistry } from "@/domain/tax";
import { PlatformChargeLedger } from "@/ui/investments/platform/platform-charge-ledger";
import { PlatformConnectionsReader } from "@/ui/investments/platform/platform-connections-reader";
import { PlatformGradeCalculator } from "@/ui/investments/platform/platform-grade-calculator";
import { PlatformHoldingsReader } from "@/ui/investments/platform/platform-holdings-reader";
import { PlatformLotLadderBuilder } from "@/ui/investments/platform/platform-lot-ladder-builder";
import { PlatformPositionMetrics } from "@/ui/investments/platform/platform-position-metrics";
import { PlatformYearReturnsCalculator } from "@/ui/investments/platform/platform-year-returns";
import {
  RegimeLongTermThreshold,
  type PlatformDirectory,
  type PlatformIncomeSource,
  type PlatformLotSource,
  type PlatformReturnsSource,
  type PlatformValuationSource,
} from "@/ui/investments/platform/platform-ports";

export interface InvestmentsPlatformDependencies {
  readonly investmentReturns: PlatformReturnsSource;
  readonly valuePortfolio: PlatformValuationSource;
  readonly lots: PlatformLotSource;
  readonly platforms: PlatformDirectory;
  /** Linked dividend/interest receipts (route passes `DrizzleInvestmentIncomeReader`). */
  readonly incomes: PlatformIncomeSource;
}

export interface InvestmentsPlatformServices {
  readonly holdings: PlatformHoldingsReader;
  readonly connections: PlatformConnectionsReader;
}

export class InvestmentsPlatformWiring {
  constructor(private readonly deps: InvestmentsPlatformDependencies) {}

  build(): InvestmentsPlatformServices {
    const { investmentReturns, valuePortfolio, lots, platforms, incomes } = this.deps;
    const grader = new PlatformGradeCalculator();
    const charges = new PlatformChargeLedger();
    const metrics = new PlatformPositionMetrics();
    const aggregator = new ReturnAttributionAggregator();
    return {
      holdings: new PlatformHoldingsReader(
        investmentReturns, valuePortfolio, lots, platforms,
        new RegimeLongTermThreshold(new RegimeRegistry()),
        aggregator, grader, charges, new PlatformLotLadderBuilder(), metrics,
        incomes, new PlatformYearReturnsCalculator(),
      ),
      connections: new PlatformConnectionsReader(investmentReturns, valuePortfolio, lots, platforms, grader, charges, metrics),
    };
  }
}

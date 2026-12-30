/**
 * Composition for `/investments/compare` (T-compare, D-C1).
 *
 * Kept out of `container.ts` so parallel tracks do not collide there. It adapts
 * the container's services to the compare workspace ports, which are satisfied
 * structurally, so this file never imports route code. The coordinator may hoist
 * it into the container with one line:
 *   `investing.compare: new InvestmentsCompareWiring(services()).ports()`
 */
import { RegimeRegistry } from "@/domain/tax";
import type { RiskFreeSeries } from "@/domain/portfolio";
import type { services } from "@/infra/container";
import { investmentsHolding } from "@/infra/wiring/investments-holding";

type ContainerServices = ReturnType<typeof services>;

export class InvestmentsCompareWiring {
  constructor(
    private readonly container: ContainerServices,
    /** D-C3: no risk-free rate is configured in the repository yet, so Sharpe is UNAVAILABLE. */
    private readonly riskFree: RiskFreeSeries | null = null,
  ) {}

  ports() {
    const { repositories, investing } = this.container;
    return {
      returns: investing.investmentReturns,
      instruments: repositories.instruments,
      priceHistory: repositories.bars,
      taxRegimes: new RegimeRegistry(),
      riskFree: this.riskFree,
      /** Read only: `openLots` for the holding-period row. */
      lots: repositories.lots,
      /** T-holding's curated logo directory and monogram, reused unchanged. */
      logos: investmentsHolding().logoDirectory,
      monogram: investmentsHolding().monogram,
    };
  }
}

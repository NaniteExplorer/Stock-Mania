import "server-only";

/**
 * investments-v3 T-gains wiring. Builds the gains use cases from services the
 * container already exposes, so `src/infra/container.ts` is not edited.
 * Coordinator option (one shared instance) — inside `investing:` add:
 *   gains: new InvestmentsGainsWiring({ investing: { valuePortfolio, realisedHistory: <the RealisedGainsHistory>, investmentReturns }, pricing: { fx: fxBook }, repositories: { lots, instruments, platforms } }, db).build(),
 */

import {
  ExportCapitalGainsStatement,
  CapitalGainsCsvWriter,
  LedgerEntryFilter,
  ViewGlobalHoldings,
  ViewInvestmentLedger,
  ViewRealisedGainsWorkspace,
  type InvestmentReturnsPort,
  type PortfolioValuationPort,
  type RealisedHistoryPort,
  RealisedGainClassifier,
  StoredFxDisposalConverter,
} from "@/app/investment-gains.usecases";
import { CapitalGainsTaxEstimator, CapitalGainsTaxRegime, LtcgExemptionHarvestPlanner } from "@/domain/capital-gains-tax";
import { CurrencyReturnSplitCalculator } from "@/domain/currency-return-split";
import type { InstitutionRepository } from "@/domain/institutions";
import type { InstrumentRepository } from "@/domain/instruments";
import { ActiveXirrFlowBuilder, BracketedXirrCalculator } from "@/domain/investment-returns";
import type { LotRepository } from "@/domain/lots";
import { OverseasRemittanceTracker } from "@/domain/overseas-remittance";
import type { ReportingCurrencyConverter } from "@/app/investing.usecases";
import { db, type Database } from "@/infra/db/client";
import { services } from "@/infra/container";
import { DrizzleInvestmentIncomeReader } from "@/infra/investment-income-reader";

export interface InvestmentsGainsSources {
  readonly investing: {
    readonly valuePortfolio: PortfolioValuationPort;
    readonly realisedHistory: RealisedHistoryPort;
    readonly investmentReturns: InvestmentReturnsPort;
  };
  readonly pricing: { readonly fx: ReportingCurrencyConverter | null };
  readonly repositories: {
    readonly lots: LotRepository;
    readonly instruments: InstrumentRepository;
    readonly platforms: InstitutionRepository;
  };
}

export interface InvestmentsGainsUseCases {
  readonly realisedWorkspace: ViewRealisedGainsWorkspace;
  readonly ledger: ViewInvestmentLedger;
  readonly capitalGainsStatement: ExportCapitalGainsStatement;
  readonly globalHoldings: ViewGlobalHoldings;
}

export class InvestmentsGainsWiring {
  constructor(
    private readonly sources: InvestmentsGainsSources,
    private readonly db: Database,
  ) {}

  /** Built from the request's container services; container.ts stays untouched. */
  static fromContainer(): InvestmentsGainsUseCases {
    return new InvestmentsGainsWiring(services(), db).build();
  }

  build(): InvestmentsGainsUseCases {
    const { investing, repositories: r } = this.sources;
    const regime = new CapitalGainsTaxRegime();
    const income = new DrizzleInvestmentIncomeReader(this.db);
    return {
      realisedWorkspace: new ViewRealisedGainsWorkspace(
        investing.realisedHistory, investing.valuePortfolio, investing.investmentReturns,
        r.lots, r.instruments, r.platforms, income,
        regime, new CapitalGainsTaxEstimator(), new LtcgExemptionHarvestPlanner(regime),
        new StoredFxDisposalConverter(this.sources.pricing.fx), new RealisedGainClassifier(regime),
      ),
      ledger: new ViewInvestmentLedger(r.lots, r.instruments, r.platforms, income, regime, new LedgerEntryFilter()),
      capitalGainsStatement: new ExportCapitalGainsStatement(r.lots, r.instruments, r.platforms, regime, new CapitalGainsCsvWriter()),
      globalHoldings: new ViewGlobalHoldings(
        investing.valuePortfolio, r.lots, r.instruments, r.platforms,
        new CurrencyReturnSplitCalculator(), new OverseasRemittanceTracker(),
        new ActiveXirrFlowBuilder(), new BracketedXirrCalculator(),
      ),
    };
  }
}

/**
 * Composition for the investments-v3 Holding track (holding.md D-H1).
 *
 * The coordinator may hook this into `services()` with one line:
 *   holding: investmentsHolding(),
 * Until then the holding page and the logo route call the factory directly.
 */
import { InstrumentMonogram } from "@/domain/instrument-logo";
import { createPublicMarketSource } from "@/infra/providers";
import type { FundBenchmarkHistoryPort } from "@/ui/investments/holding/fund-benchmark-comparison";
import { PublicMarketBenchmarkHistory } from "@/ui/investments/holding/public-market-benchmark-history";
import { db } from "@/infra/db/client";
import { DrizzleInvestmentIncomeReader } from "@/infra/investment-income-reader";
import {
  AllowlistedLogoFetcher,
  CachedInstrumentLogoResolver,
  CuratedInstrumentCompanyDirectory,
} from "@/infra/instrument-logo-resolver";

function createInvestmentsHolding() {
  const logoDirectory = new CuratedInstrumentCompanyDirectory();
  return {
    logoDirectory,
    logoResolver: new CachedInstrumentLogoResolver(logoDirectory, new AllowlistedLogoFetcher()),
    monogram: new InstrumentMonogram(),
    incomes: new DrizzleInvestmentIncomeReader(db),
    benchmark: new PublicMarketBenchmarkHistory(createPublicMarketSource()) as FundBenchmarkHistoryPort,
  };
}

/** Module-level singleton: the logo cache must survive across requests, so not React `cache`. */
let instance: ReturnType<typeof createInvestmentsHolding> | null = null;
export const investmentsHolding = (): ReturnType<typeof createInvestmentsHolding> => (instance ??= createInvestmentsHolding());

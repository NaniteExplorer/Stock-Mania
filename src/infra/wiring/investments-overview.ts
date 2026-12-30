/**
 * Composition for the Investments Overview (T-overview + mockup parity P-A). Reuses the
 * container's wired returns, analytics inputs and CPI series; adds the Nifty 50 close
 * reader over the public market source (Yahoo daily closes, memoised 10 minutes).
 */
import { CalendarDate } from "@/core/time";
import { mapHistory, type PublicMarketSourcePort } from "@/app/public-market.usecases";
import { ViewBenchmarkMirror, type BenchmarkCloseSource } from "@/app/investment-benchmark-mirror.usecases";
import type { BenchmarkClose } from "@/domain/benchmark-mirror";
import { InvestmentOverviewFigureFormatter } from "@/ui/investments/overview/investment-overview-figure-formatter";
import { InvestmentOverviewLoader } from "@/ui/investments/overview/investment-overview-loader";
import { InvestmentOverviewPresenter } from "@/ui/investments/overview/investment-overview-presenter";
import { services } from "@/infra/container";
import { createPublicMarketSource } from "@/infra/providers";
import { InvestmentsAnalyticsFactory } from "./investments-analytics";

type OverviewServices = Pick<ReturnType<typeof services>, "investing" | "targetAllocation" | "cpiSeries" | "repositories">;

const CLOSES_TTL_MS = 10 * 60_000;
const CLOSES_DEADLINE_MS = 6_000;
const IST_OFFSET_MS = 5.5 * 60 * 60_000;

/** Daily index closes from the public market source; empty on any failure (never throws). */
export class PublicMarketBenchmarkCloseSource implements BenchmarkCloseSource {
  private static readonly cache = new Map<string, { at: number; closes: readonly BenchmarkClose[] }>();

  constructor(
    private readonly source: () => PublicMarketSourcePort = createPublicMarketSource,
    private readonly now: () => number = Date.now,
  ) {}

  async closes(symbol: string): Promise<readonly BenchmarkClose[]> {
    const hit = PublicMarketBenchmarkCloseSource.cache.get(symbol);
    if (hit && this.now() - hit.at < CLOSES_TTL_MS) return hit.closes;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("deadline")), CLOSES_DEADLINE_MS); });
      const payload = await Promise.race([this.source().chart(symbol, "max", "1d"), deadline]);
      const closes = Object.freeze(mapHistory(payload).map((point) => Object.freeze({
        // Bars are stamped at the exchange open; shifting to IST names the trading day.
        on: CalendarDate.fromUtcInstant(new Date(point.t + IST_OFFSET_MS)),
        close: point.c.toFixed(2),
      })));
      if (closes.length > 0) PublicMarketBenchmarkCloseSource.cache.set(symbol, { at: this.now(), closes });
      return closes;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
}

export class InvestmentsOverviewFactory {
  constructor(private readonly container: OverviewServices = services()) {}

  loader(): InvestmentOverviewLoader {
    const { investing, cpiSeries } = this.container;
    return new InvestmentOverviewLoader(
      investing.investmentReturns,
      new InvestmentOverviewPresenter(new InvestmentOverviewFigureFormatter()),
      {
        analytics: new InvestmentsAnalyticsFactory(this.container).view(),
        mirror: new ViewBenchmarkMirror(investing.returns, new PublicMarketBenchmarkCloseSource()),
        cpi: cpiSeries.load,
      },
    );
  }
}

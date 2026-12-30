/**
 * Ports the compare workspace reads through (D-C2). Declared here, by the
 * consumer; `src/infra/wiring/investments-compare.ts` satisfies them
 * structurally so infrastructure never imports route code.
 */
import type { Result, AppError } from "@/core/kernel";
import type { CalendarDate, DateRange } from "@/core/time";
import type { Days } from "@/core/units";
import type { Quantity } from "@/core/numeric";
import type { UserId } from "@/core/kernel";
import type { Bar } from "@/domain/analysis";
import type { InstrumentId, MarketInstrument } from "@/domain/instruments";
import type { TaxCategory } from "@/domain/tax";
import type { InvestmentReturnsView } from "@/app/investment-returns.usecases";

export interface ComparisonReturnsSource {
  execute(input: { userId: UserId; asOf: CalendarDate }): Promise<Result<InvestmentReturnsView, AppError>>;
}

export interface ComparisonInstrumentSource {
  list(userId: UserId, options: { includeClosed: boolean }): Promise<readonly MarketInstrument[]>;
}

export interface ComparisonPriceHistorySource {
  findRange(instrumentId: string, granularity: "DAY", window: DateRange): Promise<readonly Bar[]>;
}

export interface ComparisonTaxRegimeSource {
  forDate(date: CalendarDate): { longTermDaysFor(category: TaxCategory): Days | null };
}

/** One open lot as the holding-period row needs it: when it was bought, and what is left. */
export interface ComparisonOpenLot {
  readonly acquiredOn: CalendarDate;
  readonly remaining: Quantity;
}

/** Read only: open lots for a position, oldest first (`LotRepository.openLots`). */
export interface ComparisonLotSource {
  openLots(userId: UserId, instrumentId: InstrumentId, asOf?: CalendarDate): Promise<readonly ComparisonOpenLot[]>;
}

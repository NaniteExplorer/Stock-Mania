/**
 * Ports and shared view types of the T-platform read model (investments-v3/platform.md).
 *
 * The readers depend on these shapes, never on the concrete use cases, so specs can
 * pass in-memory fakes. `ViewInvestmentReturns`, `ValuePortfolio`, `LotRepository`
 * and `InstitutionRepository` satisfy them structurally.
 */
import type { AppError, Result, UserId } from "@/core/kernel";
import type { CalendarDate } from "@/core/time";
import type { InstitutionKind } from "@/domain/institutions";
import type { InstrumentId, MarketInstrument } from "@/domain/instruments";
import type { Disposal, Lot } from "@/domain/lots";
import { RegimeRegistry } from "@/domain/tax";
import type { InvestmentReturnsView } from "@/app/investment-returns.usecases";
import type { ValuePortfolioOutput } from "@/app/investing.usecases";
import type { PlatformIncomeReceipt } from "./platform-year-returns";

export interface PlatformReadInput {
  readonly userId: UserId;
  readonly asOf: CalendarDate;
}

export interface PlatformReturnsSource {
  execute(input: PlatformReadInput): Promise<Result<InvestmentReturnsView, AppError>>;
}

export interface PlatformValuationSource {
  execute(input: PlatformReadInput): Promise<Result<ValuePortfolioOutput, AppError>>;
}

export interface PlatformLotSource {
  allLots(userId: UserId, instrumentId: InstrumentId): Promise<readonly Lot[]>;
  disposalsWithin(userId: UserId, from: CalendarDate, to: CalendarDate): Promise<readonly Disposal[]>;
}

/** The subset of an institution the screens read. */
export interface PlatformRecord {
  readonly id: { readonly value: string };
  readonly name: string;
  readonly kind: InstitutionKind;
  readonly isArchived: boolean;
  readonly sellSpread: { toFixed(decimals?: number): string };
}

/** Instrument-linked receipts (dividends, interest). `DrizzleInvestmentIncomeReader` fits. */
export interface PlatformIncomeSource {
  listLinked(userId: UserId, through: CalendarDate): Promise<readonly PlatformIncomeReceipt[]>;
}

export interface PlatformDirectory {
  list(userId: UserId, options?: { includeArchived?: boolean }): Promise<readonly PlatformRecord[]>;
}

/** Days after which a holding is long-term for tax, or null when it never is. */
export interface LongTermThresholdPolicy {
  daysFor(instrument: MarketInstrument, asOf: CalendarDate): number | null;
}

/** The regime table decides; a date no regime covers means "cannot say", never a guess. */
export class RegimeLongTermThreshold implements LongTermThresholdPolicy {
  constructor(private readonly regimes: RegimeRegistry = new RegimeRegistry()) {}

  daysFor(instrument: MarketInstrument, asOf: CalendarDate): number | null {
    try {
      return this.regimes.forDate(asOf).longTermDaysFor(instrument.taxProfile().category);
    } catch {
      return null;
    }
  }
}

/**
 * A derived figure with its source rule (RULES 8.11), or the reason it has none.
 * The UI renders `ok: false` as UNAVAILABLE with the reason — never a zero.
 */
export type Sourced<T> =
  | { readonly ok: true; readonly value: T; readonly rule: string }
  | { readonly ok: false; readonly reason: string };

/** The bucket for holdings with no platform recorded. Not a real id. */
export const UNASSIGNED_PLATFORM = "__unassigned__";

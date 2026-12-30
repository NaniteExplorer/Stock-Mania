/**
 * Financial-year return figures of one platform (mockup Platform.dc: Realised FY,
 * Dividends FY): profit tracking only, never worth (P16).
 *
 * Realised FY = Σ net P/L of disposals dated inside the Indian FY (1 Apr – 31 Mar):
 * `gain` (deductible charges already off) less the non-deductible STT on both sides,
 * the same "net of charges" basis the lifetime realised figure uses.
 * Dividends FY = Σ linked DIVIDEND receipts dated inside the FY, gross of TDS.
 * Native INR only: a foreign item needs its own-date FX rate, so it blanks the figure.
 */
import { Currency, Money } from "@/core/money";
import type { CalendarDate, FinancialYear } from "@/core/time";
import type { Disposal } from "@/domain/lots";
import type { Sourced } from "./platform-ports";

/** The receipt shape the ledger links to an instrument (structural: `LinkedIncome` fits). */
export interface PlatformIncomeReceipt {
  readonly instrumentId: string;
  readonly kind: "DIVIDEND" | "INTEREST";
  readonly on: CalendarDate;
  readonly amount: Money;
}

const FOREIGN_SALE = "A non-INR sale needs its sale-date FX rate, which this view does not apply";
const FOREIGN_INCOME = "A non-INR dividend needs its receipt-date FX rate, which this view does not apply";

export class PlatformYearReturnsCalculator {
  realisedInYear(disposals: readonly Disposal[], year: FinancialYear): Sourced<Money> {
    const inYear = disposals.filter((d) => year.contains(d.disposedOn));
    if (inYear.some((d) => d.proceeds.currency.code !== Currency.reporting.code)) return { ok: false, reason: FOREIGN_SALE };
    const zero = Money.zero(Currency.reporting);
    const net = inYear.map((d) => d.gain.minus(d.nonDeductibleBuyCharges ?? zero).minus(d.nonDeductibleSellCharges ?? zero));
    return { ok: true, value: Money.total(net, Currency.reporting), rule: `fifo-disposals-net-of-charges-in-${year.label}` };
  }

  dividendsInYear(receipts: readonly PlatformIncomeReceipt[], instrumentIds: ReadonlySet<string>, year: FinancialYear): Sourced<Money> {
    const inYear = receipts.filter((r) => r.kind === "DIVIDEND" && instrumentIds.has(r.instrumentId) && year.contains(r.on));
    if (inYear.some((r) => r.amount.currency.code !== Currency.reporting.code)) return { ok: false, reason: FOREIGN_INCOME };
    return { ok: true, value: Money.total(inYear.map((r) => r.amount), Currency.reporting), rule: `linked-dividends-in-${year.label}` };
  }

  /** Latest trade date on record (a buy lot or a sale), or null when there is none. */
  latestTradeOn(acquired: readonly CalendarDate[], disposed: readonly CalendarDate[]): CalendarDate | null {
    return [...acquired, ...disposed].reduce<CalendarDate | null>((latest, d) => (latest === null || d.isAfter(latest) ? d : latest), null);
  }
}

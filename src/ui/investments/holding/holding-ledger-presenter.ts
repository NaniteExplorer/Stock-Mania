/**
 * The FIFO lots & trades ledger of one holding (holding.md, phase 3).
 *
 * A view-model builder: it reads lots, trades, stored lot matches, disposals and
 * linked dividends and lays them out as rows. It computes nothing a domain engine
 * already owns — realised gain is the stored disposal's, never recomputed — and it
 * never touches a repository.
 */
import { Currency, Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import { CalendarDate, FinancialYear } from "@/core/time";
import type { Disposal, Lot, StoredLotMatch, TradeRecord } from "@/domain/lots";
import { realisedViews } from "@/domain/cost-views";
import type { HoldingLongTermPolicy } from "./holding-long-term-policy";

export type HoldingLotStatus = "OPEN" | "PARTLY_SOLD" | "CLOSED";

export interface HoldingDividendInput {
  readonly id: string;
  readonly on: CalendarDate;
  readonly amount: Money;
}

export interface HoldingLedgerInput {
  readonly currency: Currency;
  readonly lots: readonly Lot[];
  readonly trades: readonly TradeRecord[];
  readonly matchesBySell: ReadonlyMap<string, readonly StoredLotMatch[]>;
  /** This instrument's stored disposals. */
  readonly disposals: readonly Disposal[];
  readonly dividends: readonly HoldingDividendInput[];
  /** Market value of the open quantity, or null when unpriced. */
  readonly marketValue: Money | null;
  readonly asOf: CalendarDate;
}

export interface HoldingLotRow {
  readonly kind: "BUY";
  readonly id: string;
  readonly on: CalendarDate;
  readonly lotLabel: string;
  readonly quantity: Quantity;
  readonly remaining: Quantity;
  readonly status: HoldingLotStatus;
  readonly closedOn: CalendarDate | null;
  readonly pricePerUnit: Money;
  /** Cost + buy charges of the original quantity (F27 "invested"). */
  readonly cost: Money;
  readonly charges: Money;
  /** Unrealised gain on what remains; null when closed or unpriced. */
  readonly unrealisedGain: Money | null;
  readonly isLongTerm: boolean;
  readonly longTermFrom: CalendarDate | null;
}

export interface HoldingSellMatch {
  readonly lotLabel: string;
  readonly quantity: Quantity;
}

export interface HoldingSellRow {
  readonly kind: "SELL";
  readonly id: string;
  readonly on: CalendarDate;
  readonly quantity: Quantity;
  readonly pricePerUnit: Money;
  readonly proceeds: Money;
  readonly charges: Money;
  readonly matches: readonly HoldingSellMatch[];
  /** Σ `realisedViews(d).net` of this sale: proceeds − cost − every charge, STT included. Sums to the statement's realised gain. */
  readonly realisedGain: Money | null;
  /** Σ stored taxable gain (STT excluded both sides), labelled "taxable gain". */
  readonly taxableGain: Money | null;
  /** "LTCG", "STCG", "LTCG + STCG" or "Slab". */
  readonly taxClass: string;
  readonly financialYear: string;
}

export interface HoldingDividendRow {
  readonly kind: "DIVIDEND";
  readonly id: string;
  readonly on: CalendarDate;
  readonly amount: Money;
}

export type HoldingLedgerRow = HoldingLotRow | HoldingSellRow | HoldingDividendRow;

export interface HoldingLedgerView {
  readonly rows: readonly HoldingLedgerRow[];
  readonly openLots: number;
  readonly soldQuantity: Quantity;
  /** FIFO open cost ÷ open quantity (P16). */
  readonly averageBuyPrice: Money | null;
  /** The same average just before the latest sale; null when nothing was sold. */
  readonly averageBeforeLatestSell: Money | null;
  readonly latestSellOn: CalendarDate | null;
  readonly dividendCount: number;
}

const kindOrder: Record<HoldingLedgerRow["kind"], number> = { BUY: 0, SELL: 1, DIVIDEND: 2 };

export class HoldingLedgerPresenter {
  constructor(private readonly longTerm: HoldingLongTermPolicy) {}

  present(input: HoldingLedgerInput): HoldingLedgerView {
    const zero = Money.zero(input.currency);
    const lots = [...input.lots].sort((a, b) => a.acquiredOn.compareTo(b.acquiredOn) || a.id.value.localeCompare(b.id.value));
    const labels = new Map(lots.map((lot, index) => [lot.id.value, `Lot ${index + 1}`]));
    const openQuantity = Quantity.sum(lots.map((lot) => lot.remaining));
    const lastDisposal = new Map<string, CalendarDate>();
    for (const disposal of input.disposals) {
      if (!disposal.lotId) continue;
      const prior = lastDisposal.get(disposal.lotId.value);
      if (!prior || disposal.disposedOn.isAfter(prior)) lastDisposal.set(disposal.lotId.value, disposal.disposedOn);
    }

    const lotRows: HoldingLotRow[] = lots.map((lot) => {
      const original = lot.props.originalQuantity;
      const status: HoldingLotStatus = lot.isExhausted ? "CLOSED" : lot.remaining.compareTo(original) < 0 ? "PARTLY_SOLD" : "OPEN";
      const unrealisedGain = !lot.isExhausted && input.marketValue && openQuantity.isPositive
        ? lot.remaining.shareOf(input.marketValue, openQuantity, "HALF_EVEN").minus(lot.remainingCost).minus(lot.remainingCharges)
        : null;
      return Object.freeze({
        kind: "BUY" as const,
        id: lot.id.value,
        on: lot.acquiredOn,
        lotLabel: labels.get(lot.id.value)!,
        quantity: original,
        remaining: lot.remaining,
        status,
        closedOn: lot.isExhausted ? (lastDisposal.get(lot.id.value) ?? null) : null,
        pricePerUnit: original.perUnit(lot.props.cost, "HALF_EVEN"),
        cost: lot.props.cost.plus(lot.props.buyCharges),
        charges: lot.props.buyCharges,
        unrealisedGain,
        isLongTerm: this.longTerm.isLongTerm(lot.acquiredOn, input.asOf),
        longTermFrom: this.longTerm.longTermFrom(lot.acquiredOn),
      });
    });

    const lotById = new Map(lots.map((lot) => [lot.id.value, lot]));
    const sells = input.trades.filter((trade) => trade.side === "SELL");
    const sellRows: HoldingSellRow[] = sells.map((sell) => {
      const matches = input.matchesBySell.get(sell.id) ?? [];
      const matchedLots = new Set(matches.map((match) => match.lotId.value));
      const disposals = input.disposals.filter(
        (disposal) => disposal.lotId !== null && matchedLots.has(disposal.lotId.value) && disposal.disposedOn.compareTo(sell.tradedOn) === 0,
      );
      const terms = new Set(
        matches
          .map((match) => lotById.get(match.lotId.value))
          .filter((lot): lot is Lot => lot !== undefined)
          .map((lot) => (this.longTerm.isLongTerm(lot.acquiredOn, sell.tradedOn) ? "LTCG" : "STCG")),
      );
      const taxClass = this.longTerm.slabTaxedAlways
        ? "Slab"
        : terms.size === 0 ? "—" : [...terms].sort().join(" + ");
      return Object.freeze({
        kind: "SELL" as const,
        id: sell.id,
        on: sell.tradedOn,
        quantity: sell.quantity,
        pricePerUnit: sell.pricePerUnit,
        proceeds: sell.quantity.valueAt(sell.pricePerUnit, "HALF_EVEN"),
        charges: sell.charges,
        matches: matches.map((match) => ({ lotLabel: labels.get(match.lotId.value) ?? "Unknown lot", quantity: match.quantity })),
        realisedGain: disposals.length > 0 ? Money.total(disposals.map((disposal) => realisedViews(disposal).net), input.currency) : null,
        taxableGain: disposals.length > 0 ? Money.total(disposals.map((disposal) => disposal.gain), input.currency) : null,
        taxClass,
        financialYear: FinancialYear.containing(sell.tradedOn).label,
      });
    });

    const dividendRows: HoldingDividendRow[] = input.dividends.map((dividend) =>
      Object.freeze({ kind: "DIVIDEND" as const, id: dividend.id, on: dividend.on, amount: dividend.amount }));

    const rows = [...lotRows, ...sellRows, ...dividendRows].sort(
      (a, b) => a.on.compareTo(b.on) || kindOrder[a.kind] - kindOrder[b.kind],
    );

    const openCost = Money.total(lots.map((lot) => lot.remainingCost.plus(lot.remainingCharges)), input.currency);
    const latestSell = [...sells].sort((a, b) => b.tradedOn.compareTo(a.tradedOn))[0] ?? null;

    return Object.freeze({
      rows: Object.freeze(rows),
      openLots: lots.filter((lot) => !lot.isExhausted).length,
      soldQuantity: Quantity.sum(sells.map((sell) => sell.quantity)),
      averageBuyPrice: openQuantity.isPositive ? openQuantity.perUnit(openCost, "HALF_EVEN") : null,
      averageBeforeLatestSell: latestSell ? this.averageBefore(latestSell, lots, input.matchesBySell, zero) : null,
      latestSellOn: latestSell?.tradedOn ?? null,
      dividendCount: input.dividends.length,
    });
  }

  /** D-H5: lots held the day before the latest sale, at their quantity then. */
  private averageBefore(
    sell: TradeRecord,
    lots: readonly Lot[],
    matchesBySell: ReadonlyMap<string, readonly StoredLotMatch[]>,
    zero: Money,
  ): Money | null {
    const matched = new Map<string, Quantity>();
    for (const match of matchesBySell.get(sell.id) ?? []) {
      matched.set(match.lotId.value, (matched.get(match.lotId.value) ?? Quantity.ZERO).plus(match.quantity));
    }
    let quantity = Quantity.ZERO;
    let cost = zero;
    for (const lot of lots) {
      if (lot.acquiredOn.isAfter(sell.tradedOn)) continue;
      const held = lot.remaining.plus(matched.get(lot.id.value) ?? Quantity.ZERO);
      if (!held.isPositive) continue;
      const original = lot.props.originalQuantity;
      quantity = quantity.plus(held);
      cost = cost.plus(held.shareOf(lot.props.cost.plus(lot.props.buyCharges), original, "HALF_EVEN"));
    }
    return quantity.isPositive ? quantity.perUnit(cost, "HALF_EVEN") : null;
  }
}

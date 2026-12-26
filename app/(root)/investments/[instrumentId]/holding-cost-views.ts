/**
 * Builds the holding page's two-way cost and P/L figures from the rows the page
 * already reads (avg-buy-price-incl-excl-tax.md T6). Composition only: every
 * formula lives in `src/domain/cost-views.ts`.
 */

import { Currency, Money } from "@/core/money";
import { Percentage, type Quantity } from "@/core/numeric";
import { costViews, openLotViews, unrealisedViews } from "@/domain/cost-views";
import type { Lot, TradeRecord } from "@/domain/lots";
import {
  CHARGE_COMPONENTS,
  CHARGE_COMPONENT_LABELS,
  addBreakdowns,
  zeroBreakdown,
} from "@/domain/trade-charges";
import type { HoldingCostViews } from "./cost-views-panel";

export function buildHoldingCostViews(args: {
  readonly lots: readonly Lot[];
  readonly trades: readonly TradeRecord[];
  readonly currency: Currency;
  readonly fxRates?: ReadonlyMap<string, Quantity>;
  /** Native-currency market value of the units held; null when unpriced. */
  readonly marketValue: Money | null;
  readonly realisedNet: Money | null;
  readonly realisedGross: Money | null;
}): HoldingCostViews {
  const statusByTrade = new Map(args.trades.map((trade) => [trade.id, trade.chargesStatus ?? null]));
  const lotViews = openLotViews(
    args.lots,
    (lot) => statusByTrade.get(lot.props.openedByTransactionId) ?? null,
    (lot) => args.fxRates?.get(lot.id.value) ?? null,
  );
  const native = costViews(lotViews, args.currency);
  const isForeign = args.currency.code !== Currency.reporting.code;
  const reporting = isForeign ? costViews(lotViews, args.currency, { reportingCurrency: Currency.reporting }) : native;
  // P/L stays in the market value's currency (native); only the averages are restated in INR.
  const unrealised = unrealisedViews(native, args.marketValue);

  const breakdown = args.trades.reduce(
    (sum, trade) => (trade.chargeBreakdown ? addBreakdowns(sum, trade.chargeBreakdown) : sum),
    zeroBreakdown(args.currency),
  );
  const chargesPaid = CHARGE_COMPONENTS.filter((key) => !breakdown[key].isZero).map((key) => ({
    label: CHARGE_COMPONENT_LABELS[key],
    amount: breakdown[key],
  }));
  const credits = args.trades.flatMap((trade) => (trade.taxCredit ? [trade.taxCredit.amount] : []));
  const taxCredit = credits.length > 0 ? Money.total(credits, Currency.INR) : null;

  return {
    avgAllIn: reporting.avgAllIn,
    avgPrice: reporting.avgPrice,
    native: reporting.native ? { avgAllIn: reporting.native.avgAllIn, avgPrice: reporting.native.avgPrice } : null,
    unrealisedNet: unrealised.net,
    unrealisedGross: unrealised.gross,
    netReturn: unrealised.net && native.costNet.isPositive ? Percentage.ratio(unrealised.net, native.costNet) : null,
    grossReturn: unrealised.gross && native.costGross.isPositive ? Percentage.ratio(unrealised.gross, native.costGross) : null,
    realisedNet: args.realisedNet,
    realisedGross: args.realisedGross,
    unknownChargeLots: native.unknownChargeLots,
    fusedChargeLots: native.fusedChargeLots,
    holdsUnits: native.quantity.isPositive,
    priced: args.marketValue !== null,
    chargesPaid,
    taxCredit,
  };
}

/**
 * F39: the compare chart never draws two currencies on one indexed axis.
 *
 * An index rebased to 100 hides the unit, but not the currency effect: a USD
 * stock's line moves with the stock in dollars, an INR fund's with the fund in
 * rupees, and laying them side by side reads as one return when the rupee
 * holder's return also includes the exchange rate. Until bars can be converted
 * day by day, a holding priced in any currency other than the reporting one is
 * left off the chart and named in a notice, rather than drawn as if comparable.
 */
export interface CurrencyTagged {
  readonly currency: { readonly code: string };
}

export interface CurrencySplit<T> {
  readonly drawn: readonly T[];
  readonly excluded: readonly T[];
}

export function splitByReportingCurrency<T extends CurrencyTagged>(
  chosen: readonly T[],
  reportingCode: string,
): CurrencySplit<T> {
  return {
    drawn: chosen.filter((one) => one.currency.code === reportingCode),
    excluded: chosen.filter((one) => one.currency.code !== reportingCode),
  };
}

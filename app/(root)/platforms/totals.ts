import { Currency, Money } from "@/core/money";

/**
 * Sum reporting-currency amounts for a platform rollup.
 *
 * The investing use case already converts every `reporting*` figure to the
 * reporting currency, or leaves it null when no rate is available. This guard
 * keeps that promise local: a missing figure, or one that somehow arrives in
 * another currency, makes the total unknown (null) instead of throwing on a
 * mixed-currency addition and taking the whole page down.
 */
export function sumReporting(values: readonly (Money | null)[]): Money | null {
  if (values.some((value) => value === null || value.currency.code !== Currency.reporting.code)) {
    return null;
  }
  return Money.total(values as readonly Money[], Currency.reporting);
}

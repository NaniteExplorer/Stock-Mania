import type { Disposal } from "@/domain/lots";

/**
 * Round 4: foreign-currency sales left out of the rupee totals because no
 * exchange rate was available. Pure mapping — exact decimal text, never floats.
 */
export interface UnconvertedSaleRow {
  readonly key: string;
  readonly instrument: string;
  readonly soldOn: string;
  readonly units: string;
  readonly proceeds: string;
  readonly reason: string;
}

export interface UnconvertedSalesView {
  readonly title: string;
  readonly rows: readonly UnconvertedSaleRow[];
}

export function unconvertedSalesView(
  unconverted: readonly Disposal[],
  nameOf: (instrumentId: string) => string | undefined,
): UnconvertedSalesView | null {
  if (unconverted.length === 0) return null;
  const n = unconverted.length;
  return {
    title: `${n} ${n === 1 ? "sale" : "sales"} in other currencies ${n === 1 ? "is" : "are"} not included in these totals — no exchange rate was available`,
    rows: unconverted.map((d, index) => ({
      key: `${d.instrumentId.value}-${d.disposedOn.toISO()}-${index}`,
      instrument: nameOf(d.instrumentId.value) ?? "Unknown holding",
      soldOn: d.disposedOn.toISO(),
      units: d.quantity.toDecimalString(),
      proceeds: d.proceeds.toString(),
      reason: d.lotFxRate && !d.lotFxRate.isZero
        ? `No ${d.proceeds.currency.code} rate for the sale date`
        : "No exchange rate was stamped on the purchase",
    })),
  };
}

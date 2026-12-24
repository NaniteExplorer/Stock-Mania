/**
 * The History screen's Book → Total line (worth-basis-consistency.md step 6, owner Q2
 * 2026-12-24). Past points are book values: dated quotes do not exist for every market
 * kind, so no past point is repriced. Today's line names each difference to Total worth.
 */
import { rupee, signed } from "@/core/format";
import type { WorthReconciliation } from "@/domain/horizon";

export interface ReconciliationRow {
  readonly label: string;
  readonly value: string;
}

export function reconciliationRows(r: WorthReconciliation): readonly ReconciliationRow[] {
  const rows: ReconciliationRow[] = [{ label: "Book net worth today", value: rupee(r.book, 0) }];
  rows.push({ label: "Unrealised gain or loss on holdings (market − cost)", value: signed(r.valuation, { fractionDigits: 0 }) });
  if (r.unclassifiedCount > 0) {
    rows.push({ label: `${r.unclassifiedCount} unclassified ${r.unclassifiedCount === 1 ? "asset" : "assets"}, left out of Total`, value: signed(r.unclassified.negated(), { fractionDigits: 0 }) });
  }
  if (!r.residual.isZero) rows.push({ label: "Other rows not in Total (opening balances, adjustments)", value: signed(r.residual, { fractionDigits: 0 }) });
  rows.push({ label: "Total worth today", value: rupee(r.total, 0) });
  return rows;
}

/** Items inside both figures at the same value, stated so nobody reads them as market-valued. */
export function reconciliationNotes(r: WorthReconciliation): readonly string[] {
  const notes: string[] = [];
  if (r.atCostCount > 0) notes.push(`${r.atCostCount} ${r.atCostCount === 1 ? "holding has" : "holdings have"} no price and ${r.atCostCount === 1 ? "is" : "are"} counted at cost (${rupee(r.atCost, 0)}).`);
  if (r.atBookCount > 0) notes.push(`${r.atBookCount} physical ${r.atBookCount === 1 ? "asset is" : "assets are"} valued at book (${rupee(r.atBook, 0)}), not at an asserted market value.`);
  return notes;
}

import type { GoldBenchmarkComparison } from "@/app/gold-benchmark.usecases";
import { Panel } from "../../../../components/ui/page-shell";
import { Banner } from "../../../../components/ui/banner";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "../../../../components/ui/table";
import { FigureCell, FigureText } from "../../../../components/ui/data-cell";
import { XirrValue } from "./gold-xirr";
import { formatIsoDate } from "../display-format";
import { rupee } from "@/core/format";

/**
 * The same rupees, on the same dates, into each alternative — post-tax.
 *
 * Two strings carry the honesty of this table and are therefore **not**
 * optional:
 *
 *   - `basis` renders under the table, verbatim. The replay excludes sales and
 *     lease credits from every row, ACTUAL included, so each line answers the
 *     same question — which means the ACTUAL row's XIRR is a *different figure*
 *     from the page's headline XIRR. Without `basis` the table misleads.
 *   - every `unavailable` entry renders with its `because` text, prominently.
 *     SGB appears there: no keyless feed exists, and an absent row with no
 *     reason reads as an opinion about SGB rather than a gap in the data.
 */
export default function GoldBenchmarkTable({
  comparison,
}: {
  comparison: GoldBenchmarkComparison;
}) {
  const { rows, unavailable, basis, assumptions } = comparison;

  return (
    <Panel
      title="Was digital gold the right vehicle?"
      description="The same money on the same dates in each alternative, after tax."
      actions={<span className="text-xs text-(--fg-muted)">as of {formatIsoDate(comparison.asOf.toISO())}</span>}
    >
      {unavailable.length > 0 && (
        <Banner tone="warning" title="Not compared, and why">
          <ul className="space-y-2">
            {unavailable.map((entry) => (
              <li key={entry.key} className="text-xs">
                <span className="font-medium">{entry.label}</span> — {entry.because}
              </li>
            ))}
          </ul>
        </Banner>
      )}

      {rows.length === 0 ? (
        <p className="text-sm text-(--fg-muted)">
          Nothing to replay: no dated purchase outflows are recorded for this holding yet.
        </p>
      ) : (
        <Table>
          <TableCaption className="sr-only">
            Post-tax terminal wealth and post-tax money-weighted return of the same dated
            outflows in each vehicle, against this holding
          </TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Vehicle</TableHead>
              <TableHead className="text-right">Invested</TableHead>
              <TableHead className="text-right">Terminal value</TableHead>
              <TableHead className="text-right">Tax due</TableHead>
              <TableHead className="text-right">Post-tax value</TableHead>
              <TableHead className="text-right">Post-tax XIRR</TableHead>
              <TableHead className="text-right">vs this holding</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.key} data-baseline={row.key === "ACTUAL" || undefined}>
                <TableHead scope="row" className="font-normal">
                  <span className={row.key === "ACTUAL" ? "font-semibold text-(--fg)" : "font-medium text-(--fg)"}>
                    {row.label}
                  </span>
                  <span className="mt-1 block text-xs text-(--fg-muted)">{row.entryCostNote}</span>
                </TableHead>
                <FigureCell value={row.invested} />
                {row.terminalValue ? (
                  <FigureCell value={row.terminalValue} />
                ) : (
                  <TableCell className="text-right text-xs text-(--fg-muted)">Not priced</TableCell>
                )}
                <TableCell className="text-right">
                  {row.taxDue ? (
                    <span className="tnum text-(--warn)">−{rupee(row.taxDue)}</span>
                  ) : (
                    <span className="text-xs text-(--fg-muted)">—</span>
                  )}
                  {row.tax && (
                    <span className="mt-1 block text-xs text-(--fg-muted)">{row.tax.note}</span>
                  )}
                </TableCell>
                {row.postTaxTerminalValue ? (
                  <FigureCell value={row.postTaxTerminalValue} />
                ) : (
                  <TableCell className="text-right text-xs text-(--fg-muted)">Not priced</TableCell>
                )}
                <TableCell className="text-right">
                  <XirrValue value={row.postTaxXirr} size="sm" />
                </TableCell>
                <TableCell className="text-right">
                  {row.key === "ACTUAL" ? (
                    <span className="text-xs text-(--fg-muted)">baseline</span>
                  ) : row.versusHolding ? (
                    <FigureText value={row.versusHolding} tone="change" />
                  ) : (
                    <span className="text-xs text-(--fg-muted)">Not comparable</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <details>
        <summary className="cursor-pointer text-sm font-semibold text-(--fg)">Assumptions</summary>
        <p className="mt-2 whitespace-pre-line text-xs text-(--fg-secondary)">{basis}</p>
        <dl className="mt-3 grid gap-x-8 gap-y-2 text-xs sm:grid-cols-2">
          {[
            ["GST on metal", assumptions.metalGstPercent],
            ["Making charge", assumptions.makingChargePercent],
            ["GST on making charge", assumptions.makingGstPercent],
            ["Coin premium", assumptions.coinPremiumPercent],
            ["Jewellery resale discount", assumptions.resalePurityDiscountPercent],
            ["Coin resale discount", assumptions.coinResaleDiscountPercent],
            ["ETF entry cost", assumptions.etfEntryCostPercent],
            ["Index fund entry cost", assumptions.equityEntryCostPercent],
            ["FD rate, per year", assumptions.fdAnnualRatePercent],
            ["Your tax slab (assumed)", assumptions.slabRatePercent],
          ].map(([label, value]) => (
            <div key={String(label)} className="flex items-baseline justify-between gap-3">
              <dt className="text-(--fg-muted)">{String(label)}</dt>
              <dd className="tabular-nums">{(value as typeof assumptions.slabRatePercent).toFixed(2)}%</dd>
            </div>
          ))}
        </dl>
      </details>
    </Panel>
  );
}

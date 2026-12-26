import type { Money } from "@/core/money";
import type { RealisedHistoryRow } from "@/app/reports.usecases";
import { PL_LABELS, PL_TOOLTIPS, STT_NOTE_CITATION } from "@/domain/pl-labels";
import { Table, TableBody, TableCaption, TableHead, TableHeader, TableRow } from "../../../components/ui/table";
import { BadgeCell, FigureCell, FigureText, TextCell } from "../../../components/ui/data-cell";
import { formatIsoDate } from "../investments/display-format";

/**
 * Realised history, Gross and Net beside each other (avg-buy-price-incl-excl-tax.md AC18).
 * The taxable gain stays its own column: Net/Gross P/L is never shown *as* the tax figure.
 * Rows whose charges cannot be split (FUSED/UNKNOWN trades, pre-0051 sales) carry a chip.
 */
export function RealisedHistory({
  rows,
  nameOf,
  sttNotDeducted,
  taxCredits,
}: {
  rows: readonly RealisedHistoryRow[];
  nameOf: (instrumentId: string) => string | undefined;
  sttNotDeducted: Money | null;
  taxCredits: Money | null;
}) {
  return (
    <div className="mt-4 space-y-3">
      <Table aria-label="Realised sales with gross, charges, net and taxable gain" density="compact">
        <TableCaption className="sr-only">Each sale: proceeds, gain before charges, charges, gain after charges and the taxable gain</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Sale</TableHead>
            <TableHead className="text-right">Proceeds</TableHead>
            <TableHead className="text-right" title={PL_TOOLTIPS.gross}>{PL_LABELS.grossShort}</TableHead>
            <TableHead className="text-right">Charges</TableHead>
            <TableHead className="text-right" title={PL_TOOLTIPS.net}>{PL_LABELS.netShort}</TableHead>
            <TableHead className="text-right">Taxable</TableHead>
            <TableHead><span className="sr-only">Charge breakdown</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, index) => (
            <TableRow key={`${row.instrumentId}-${row.disposedOn.toISO()}-${index}`}>
              <TextCell secondary={formatIsoDate(row.disposedOn.toISO())}>{nameOf(row.instrumentId) ?? "Holding"}</TextCell>
              <FigureCell value={row.proceeds} />
              <FigureCell value={row.gross} format="signed" />
              <FigureCell value={row.charges} />
              <FigureCell value={row.net} format="signed" />
              <FigureCell value={row.taxable} format="signed" />
              {row.breakdownUnknown ? (
                <BadgeCell tone="warning">{PL_LABELS.breakdownUnknown}</BadgeCell>
              ) : (
                <TextCell>{""}</TextCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {sttNotDeducted && sttNotDeducted.isPositive && (
        <p className="text-xs text-(--fg-muted)">
          STT paid <FigureText value={sttNotDeducted} className="text-(--fg)" /> is not deductible ({STT_NOTE_CITATION}). It is counted in Net, excluded from Taxable.
        </p>
      )}
      {taxCredits && taxCredits.isPositive && (
        <p className="text-xs text-(--fg-muted)">
          Tax credit (TCS/TDS) recorded this year: <FigureText value={taxCredits} className="text-(--fg)" /> — claimable against your income tax, not a cost.
        </p>
      )}
    </div>
  );
}

import { Banner } from "../../../components/ui/banner";
import { Table, TableBody, TableCaption, TableHead, TableHeader, TableRow } from "../../../components/ui/table";
import { TextCell } from "../../../components/ui/data-cell";
import type { UnconvertedSalesView } from "./unconverted-sales";

/** Renders nothing when every sale converted. */
export function UnconvertedSalesBanner({ view }: { view: UnconvertedSalesView | null }) {
  if (!view) return null;
  return (
    <Banner tone="warning" role="status" title={view.title}>
      <Table aria-label="Sales not converted to rupees" density="compact">
        <TableCaption className="sr-only">Foreign-currency sales left out of the totals</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Holding</TableHead>
            <TableHead>Sold on</TableHead>
            <TableHead className="text-right">Units</TableHead>
            <TableHead className="text-right">Proceeds</TableHead>
            <TableHead>Reason</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {view.rows.map((row) => (
            <TableRow key={row.key}>
              <TextCell>{row.instrument}</TextCell>
              <TextCell>{row.soldOn}</TextCell>
              <TextCell className="text-right tabular-nums">{row.units}</TextCell>
              <TextCell className="text-right tabular-nums">{row.proceeds}</TextCell>
              <TextCell>{row.reason}</TextCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Banner>
  );
}

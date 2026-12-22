"use client";

import { BarSeries, Chart, type SeriesMeta } from "@/ui/charts";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const SERIES: readonly SeriesMeta[] = [
  { id: "promised", label: "Promised (CTC)" },
  { id: "received", label: "Received (in-hand)" },
];

export interface OverviewChartRow { key: string; label: string; promised: string; received: string; chart: { x: string; promised?: number; received?: number } }

/** Promised vs received per FY. A missing side draws no bar (unrecorded, not zero); the table says so in words. */
export function OverviewChart({ rows, subtitle }: { rows: readonly OverviewChartRow[]; subtitle: string }) {
  return <Chart
    title="Promised vs received, by financial year"
    subtitle={subtitle}
    series={SERIES}
    height={260}
    tableView={() => <Table density="compact">
      <TableCaption>Promised CTC and cash received per financial year</TableCaption>
      <TableHeader><TableRow><TableHead>Year</TableHead><TableHead align="right">Promised</TableHead><TableHead align="right">Received</TableHead></TableRow></TableHeader>
      <TableBody>{rows.map((r) => <TableRow key={r.key}><TableCell>{r.label}</TableCell><TableCell data-align="right">{r.promised}</TableCell><TableCell data-align="right">{r.received}</TableCell></TableRow>)}</TableBody>
    </Table>}
  >
    <BarSeries data={rows.map((r) => r.chart)} series={SERIES} currency="INR" />
  </Chart>;
}

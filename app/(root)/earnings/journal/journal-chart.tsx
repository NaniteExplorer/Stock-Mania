"use client";

import { BarSeries, Chart, type SeriesMeta, type SeriesPoint } from "@/ui/charts";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const SERIES: readonly SeriesMeta[] = [
  { id: "earned", label: "Earned money in (in-hand)" },
  { id: "spent", label: "Major spends" },
];

export interface FyChartRow { key: string; label: string; earnedNet: string; spent: string; chart: SeriesPoint }

/** Per-FY bars over recorded years only; the same figures are one toggle away as a table. */
export function JournalFyChart({ rows }: { rows: readonly FyChartRow[] }) {
  return <Chart
    title="Money in vs major spends by financial year"
    subtitle="Recorded years only — a missing year is unrecorded, not zero."
    series={SERIES}
    height={240}
    tableView={() => <Table density="compact">
      <TableCaption>Earned money in and major spends per recorded financial year</TableCaption>
      <TableHeader><TableRow><TableHead>Year</TableHead><TableHead align="right">Earned in-hand</TableHead><TableHead align="right">Major spends</TableHead></TableRow></TableHeader>
      <TableBody>{rows.map((r) => <TableRow key={r.key}><TableCell>{r.label}</TableCell><TableCell data-align="right">{r.earnedNet}</TableCell><TableCell data-align="right">{r.spent}</TableCell></TableRow>)}</TableBody>
    </Table>}
  >
    <BarSeries data={rows.map((r) => r.chart)} series={SERIES} currency="INR" />
  </Chart>;
}

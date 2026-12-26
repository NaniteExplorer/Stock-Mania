"use client";

import { Currency, Money } from "@/core/money";
import type { InvestmentWorkspaceOutput } from "@/app/investing.usecases";
import { BarSeries, Chart, type SeriesMeta, type SeriesPoint } from "@/ui/charts";
import { formatMoney } from "@/ui/format";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableRow } from "../../../../components/ui/table";

const SERIES: readonly SeriesMeta[] = [
  { id: "investedAmount", label: "Cost of units held" },
  { id: "marketValue", label: "Market value" },
  { id: "realisedPnl", label: "Realised P&L" },
  { id: "unrealisedPnl", label: "Unrealised P&L" },
];

export default function PerformanceChart({
  metrics,
  reportingCurrency,
  asOf,
}: {
  metrics: InvestmentWorkspaceOutput["metrics"];
  reportingCurrency: string;
  asOf: string;
}) {
  const series = SERIES.filter((item) => metrics[item.id as keyof typeof metrics].status === "AVAILABLE");
  const point = series.reduce<SeriesPoint>(
    (row, item) => ({
      ...row,
      [item.id]: metricMinor(metrics[item.id as keyof typeof metrics], reportingCurrency),
    }),
    { x: asOf },
  );

  return (
    <div className="mb-6">
      <Chart
        title="Performance components"
        subtitle="Available money metrics only; unavailable income and total gain are left out rather than charted as zero."
        series={series}
        height={280}
        empty={series.length === 0 ? <p className="text-sm text-(--fg-muted)">No available money metrics to chart.</p> : undefined}
        tableView={() => <MetricTable metrics={metrics} reportingCurrency={reportingCurrency} series={series} />}
      >
        <BarSeries data={[point]} series={series} currency={reportingCurrency} />
      </Chart>
    </div>
  );
}

function MetricTable({
  metrics,
  reportingCurrency,
  series,
}: {
  metrics: InvestmentWorkspaceOutput["metrics"];
  reportingCurrency: string;
  series: readonly SeriesMeta[];
}) {
  return (
    <Table>
      <TableCaption className="sr-only">Available performance metrics in reporting currency</TableCaption>
      <TableBody>
        {series.map((item) => {
          const metric = metrics[item.id as keyof typeof metrics];
          return (
            <TableRow key={item.id}>
              <TableHead scope="row" className="text-left">{item.label}</TableHead>
              <TableCell className="tnum text-right">
                {metric.status === "AVAILABLE"
                  ? formatMoney(Money.fromRupees(metric.value, Currency.of(metric.currency ?? reportingCurrency)))
                  : "Unavailable"}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function metricMinor(
  metric: InvestmentWorkspaceOutput["metrics"][keyof InvestmentWorkspaceOutput["metrics"]],
  fallbackCurrency: string,
): number {
  if (metric.status !== "AVAILABLE") return 0;
  return Money.fromRupees(metric.value, Currency.of(metric.currency ?? fallbackCurrency)).toMinorNumber();
}

"use client";

import { rupee } from "@/core/format";
import { Money } from "@/core/money";
import { BarSeries, Chart, type SeriesPoint } from "@/ui/charts";

export interface HistoryFlowChartPoint {
  readonly month: string;
  readonly incomeMinor: number;
  readonly expenseMinor: number;
}

const SERIES = [
  { id: "income", label: "Income" },
  { id: "expense", label: "Expenses" },
] as const;

/** Income against expenses per month, oldest first, with the same numbers as a table. */
export function HistoryFlowChart({ points }: { points: readonly HistoryFlowChartPoint[] }) {
  const data: SeriesPoint[] = points.map((point) => ({ x: point.month, income: point.incomeMinor, expense: point.expenseMinor }));
  return (
    <Chart
      title="Money in and out"
      subtitle="Money entering and leaving your accounts each month"
      series={SERIES}
      tableView={() => (
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th className="px-3 py-2 text-left">Month</th>
              <th className="px-3 py-2 text-right">Income</th>
              <th className="px-3 py-2 text-right">Expenses</th>
            </tr>
          </thead>
          <tbody>
            {points.map((point) => (
              <tr key={point.month}>
                <td className="px-3 py-2">{point.month}</td>
                <td className="tnum px-3 py-2 text-right">{rupee(Money.fromMinor(point.incomeMinor), 0)}</td>
                <td className="tnum px-3 py-2 text-right">{rupee(Money.fromMinor(point.expenseMinor), 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    >
      <BarSeries data={data} series={SERIES} />
    </Chart>
  );
}

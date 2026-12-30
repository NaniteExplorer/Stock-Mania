"use client";

/**
 * Several instruments and a benchmark on one axis, rebased to 100.
 *
 * Rebasing is not decoration, it is the only honest way to put a ₹40 000 share
 * and a 24 000-point index on the same plot: `src/ui/charts.tsx` refuses a second
 * y-scale on purpose, and "indexed to a common base" is the escape it names.
 * Every series here therefore starts at exactly 100 on the same day, and the day
 * is stated rather than assumed — a series that has no bar on the common start
 * date is not silently shifted to whichever day it does have.
 *
 * **Why this file draws its own `LineChart` instead of using `LineSeries`.**
 * `LineSeries` formats every value through `Money`, which is right for a price
 * and wrong for an index: "₹127.40" for "up 27.4%" is a number that means
 * nothing. So the wrapper — legend, empty state, table view, reduced-motion
 * context — is reused as-is, and only the axis and tooltip formatting differ.
 * No charting dependency is added; recharts is the same one `src/ui/charts.tsx`
 * already draws with.
 *
 * The index is carried as an integer in **hundredths of a point**: 100.00 is
 * 10 000. The division happens once, on the server, on scaled integers (C8), and
 * this file only ever divides by 100 to print.
 */

import * as React from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  CHART_AXIS_TICK,
  CHART_GRID,
  CHART_LINE_WIDTH,
  CHART_SERIES,
  CHART_SURFACE,
  Chart,
  chartStyles,
  useChartAnimation,
  type SeriesMeta,
  CURSOR,
} from "@/ui/charts";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../../../components/ui/table";

export interface ComparisonSeries {
  id: string;
  label: string;
  /** True for the index the holdings are being measured against. */
  benchmark: boolean;
  /** The first date this series has a bar for, which may be after the base date. */
  firstPoint: string | null;
  points: number;
  /** Fixed colour so the line matches its slot; defaults to the series order. */
  color?: string;
}

export interface ComparisonPoint {
  x: string;
  /** Index in hundredths of a point, keyed by series id. Absent where no bar. */
  [seriesId: string]: string | number | undefined;
}

const GRID = CHART_GRID;
const SURFACE = CHART_SURFACE;

/*
 * Index values are hundredths of a point (10000 = 100.00 = the base date), a
 * fixed scale chosen by `compare/page.tsx` — **not** currency minor units, so
 * the divisor is the index scale and never a currency exponent (F12).
 */
const INDEX_HUNDREDTHS = 100;
const formatIndex = (value: number): string => (value / INDEX_HUNDREDTHS).toFixed(0);
const indexText = (value: number): string =>
  Number.isSafeInteger(value)
    ? `${value < 0 ? "-" : ""}${Math.trunc(Math.abs(value) / INDEX_HUNDREDTHS)}.${String(Math.abs(value) % INDEX_HUNDREDTHS).padStart(2, "0")}`
    : "—";

function IndexTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: readonly { name?: string; value?: number | string; color?: string; dataKey?: string | number }[];
  label?: string | number;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className={chartStyles.tooltip}>
      {label !== undefined && <p className={chartStyles.tooltipLabel}>{String(label)}</p>}
      <ul className={chartStyles.tooltipList}>
        {payload.map((item) => (
          <li key={String(item.dataKey)} className={chartStyles.tooltipRow}>
            <svg aria-hidden className="h-2 w-2 shrink-0" viewBox="0 0 2 2"><rect width="2" height="2" fill={item.color} /></svg>
            <span className={chartStyles.tooltipName}>{item.name}</span>
            <span className={chartStyles.tooltipValue}>
              {typeof item.value === "number" ? indexText(item.value) : "—"}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function ComparisonChart({
  series,
  data,
  baseDate,
  partial = [],
}: {
  series: readonly ComparisonSeries[];
  data: readonly ComparisonPoint[];
  baseDate: string | null;
  /** Series that could not start on the base date, and why. */
  partial?: readonly string[];
}) {
  const animate = useChartAnimation();
  const legend: readonly SeriesMeta[] = series.map((one) => ({ id: one.id, label: one.label }));

  const empty =
    series.length === 0 ? (
      <p className={chartStyles.empty}>
        Choose at least one holding to compare. A benchmark on its own has nothing to be a benchmark for.
      </p>
    ) : data.length === 0 ? (
      <p className={chartStyles.empty}>
        None of the chosen series has stored daily bars in a shared window, so there is no common start date to rebase
        from. Back-fill their histories and try again — a chart drawn from one series and a guess is worse than none.
      </p>
    ) : undefined;

  return (
    <div>
      {partial.length > 0 && (
        <p role="status" className="mb-3 border border-(--warn)/40 bg-(--warn)/[0.06] p-3 text-xs text-(--warn)">
          Partial coverage: {partial.join(" ")} Those lines begin where their data does, not at the base date, so their
          first visible point is not 100.
        </p>
      )}

      <Chart
        title="Indexed performance"
        subtitle={baseDate ? `Every series rebased to 100 on ${baseDate}` : "No common start date"}
        series={legend}
        height={320}
        empty={empty}
        tableView={() => (
          <div className="max-h-80 overflow-y-auto">
            <Table density="compact">
              <TableHeader>
                <TableRow>
                  <TableHead className="text-left">Date</TableHead>
                  {series.map((one) => (
                    <TableHead key={one.id} className="text-right">
                      {one.label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.map((point) => (
                  <TableRow key={point.x}>
                    <TableCell className="text-(--fg-secondary)">{point.x}</TableCell>
                    {series.map((one) => (
                      <TableCell key={one.id} className="tnum text-right">
                        {typeof point[one.id] === "number" ? indexText(point[one.id] as number) : "—"}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      >
        <LineChart data={data as ComparisonPoint[]} margin={{ top: 4, right: 12, bottom: 0, left: 4 }}>
          <CartesianGrid stroke={GRID} strokeWidth={1} vertical={false} />
          <XAxis dataKey="x" axisLine={false} tickLine={false} tick={CHART_AXIS_TICK} />
          <YAxis
            axisLine={false}
            tickLine={false}
            tick={CHART_AXIS_TICK}
            tickFormatter={formatIndex}
            width={52}
          />
          {/* The base line. Above it the series has gained since the start date. */}
          <ReferenceLine y={10000} stroke="var(--border-strong)" strokeDasharray="4 4" />
          <Tooltip content={<IndexTooltip />} cursor={CURSOR} />
          {series.map((one, index) => (
            <Line
              key={one.id}
              type="linear"
              dataKey={one.id}
              name={one.label}
              stroke={one.color ?? CHART_SERIES[index % CHART_SERIES.length]}
              /* The benchmark is deliberately thinner and dashed: it is the
                 reference, not a holding, and colour alone would not say so. */
              strokeWidth={one.benchmark ? 1 : CHART_LINE_WIDTH}
              strokeDasharray={one.benchmark ? "5 4" : undefined}
              strokeLinecap="square"
              strokeLinejoin="miter"
              dot={false}
              activeDot={{ r: 3, strokeWidth: 2, stroke: SURFACE }}
              isAnimationActive={animate}
              connectNulls={false}
            />
          ))}
        </LineChart>
      </Chart>

      <ul className="mt-3 space-y-1 text-xs tabular-nums text-(--fg-muted)">
        {series.map((one, index) => (
          <li key={one.id} className="flex flex-wrap items-center gap-2">
            <svg aria-hidden className="h-2.5 w-2.5 shrink-0" viewBox="0 0 2 2">
              <rect width="2" height="2" fill={one.color ?? CHART_SERIES[index % CHART_SERIES.length]} />
            </svg>
            <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-(--fg-secondary)">{one.label}</span>
            <span>{one.benchmark ? "benchmark" : "holding"}</span>
            <span>· {one.points} daily bars</span>
            {one.firstPoint && <span>· from {one.firstPoint}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

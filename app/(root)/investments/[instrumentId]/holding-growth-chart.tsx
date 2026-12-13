"use client";

/**
 * Invested after charges (dashed steps), value (solid, stored closes only) and a
 * projection from today (dotted, with a conservative–ideal band). Geometry and
 * maths live in `holding-growth-model.ts`; this file owns the range buttons and
 * the words around the plot.
 */

import * as React from "react";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  EQUITY_ASSUMPTION,
  GROWTH_RANGES,
  buildGrowthSeries,
  chartPaths,
  isThinCoverage,
  latestValue,
  percentLabel,
  projectFrom,
  windowByRange,
  type GrowthPrice,
  type GrowthRange,
  type GrowthTrade,
} from "./holding-growth-model";

export default function HoldingGrowthChart({
  symbol,
  today,
  prices,
  trades,
  live,
  children,
}: {
  symbol: string;
  today: string;
  prices: readonly GrowthPrice[];
  trades: readonly GrowthTrade[];
  live: { on: string; closeMinor: number } | null;
  /** Key facts row, rendered on the server. */
  children?: React.ReactNode;
}) {
  const [range, setRange] = React.useState<GrowthRange>("All");
  const all = React.useMemo(() => buildGrowthSeries(prices, trades, live), [prices, trades, live]);
  const past = React.useMemo(() => windowByRange(all, range, today), [all, range, today]);
  const latest = latestValue(all);
  const projection = React.useMemo(
    () => (latest?.valueMinor ? projectFrom(latest.valueMinor, latest.on, range) : []),
    [latest, range],
  );
  const paths = chartPaths(past, projection);
  const thin = isThinCoverage(all);
  const assumption = EQUITY_ASSUMPTION;
  const projLegend = `Projection · assumed ${percentLabel(assumption.rate)} a year (${percentLabel(assumption.low)}–${percentLabel(assumption.high)} band)`;

  return (
    <section aria-labelledby="growth-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h3 id="growth-heading" className="text-[11px] font-extrabold uppercase tracking-[2px] text-(--fg-muted)">
          Growth of this holding
        </h3>
        <SegmentedControl
          aria-label="Growth chart range"
          size="sm"
          options={GROWTH_RANGES.map((option) => ({ value: option, label: option }))}
          value={range}
          onValueChange={(next) => setRange(next as GrowthRange)}
        />
      </div>

      {past.length < 2 ? (
        <p className="border border-(--border)/70 p-4 text-sm text-(--fg-muted)">
          Not enough stored history for {symbol} in this range to draw growth.
        </p>
      ) : (
        <>
          <svg
            viewBox="0 0 1000 300"
            className="block h-auto w-full"
            role="img"
            aria-label={`${symbol}: invested after charges, value from stored closes, and an assumed-rate projection from ${today}`}
          >
            {paths.band && <path d={paths.band} fill="var(--primary)" fillOpacity={0.09} />}
            <path d={paths.invested} fill="none" stroke="rgba(255,255,255,.45)" strokeWidth={1.8} strokeDasharray="7 6" />
            <path d={paths.value} fill="none" stroke="var(--fg)" strokeWidth={2.6} />
            {paths.projection && (
              <path d={paths.projection} fill="none" stroke="var(--primary)" strokeWidth={2} strokeDasharray="2 5" strokeLinecap="round" />
            )}
            {paths.todayX !== null && (
              <>
                <line x1={paths.todayX} y1={0} x2={paths.todayX} y2={290} stroke="rgba(255,255,255,.25)" strokeWidth={1} />
                <text x={paths.todayX + 6} y={14} fill="rgba(255,255,255,.55)" fontSize={11} fontWeight={700} letterSpacing={1.5}>
                  TODAY
                </text>
              </>
            )}
          </svg>
          <div className="tnum flex justify-between text-xs text-(--fg-muted)">
            <span>{past[0].on}</span>
            <span>{projection.length ? projection[projection.length - 1].on : past[past.length - 1].on}</span>
          </div>
          <div className="flex flex-wrap gap-5 text-[13px] text-(--fg-secondary)">
            <span><span aria-hidden="true" className="mr-1.5 inline-block w-5 border-t-2 border-dashed border-(--fg-muted) align-middle" />Invested, after charges</span>
            <span><span aria-hidden="true" className="mr-1.5 inline-block h-0.5 w-5 bg-(--fg) align-middle" />Market value</span>
            <span><span aria-hidden="true" className="mr-1.5 inline-block w-5 border-t-2 border-dotted border-(--primary) align-middle" />{projLegend}</span>
          </div>
          <p className="text-[13px] text-(--fg-muted)">
            Dashed steps up with each buy, charges included; solid is units held × the stored daily close; dotted
            compounds today&apos;s value at an assumed {percentLabel(assumption.rate)} a year — an assumption, not a prediction.
          </p>
          {thin && (
            <p role="note" className="text-xs text-(--warn)">
              Price coverage is thin for {symbol}: the solid line joins only the closes that are stored, so moves between them are not shown.
            </p>
          )}
        </>
      )}
      {children}
    </section>
  );
}

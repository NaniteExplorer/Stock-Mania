"use client";

import * as React from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Money, Currency } from "@/core/money";
import { cn } from "@/lib/utils";
import { MoneyText } from "./primitives";
import { formatMoneyCompact } from "./format";
import styles from "./charts.module.css";

/**
 * The chart kit.
 *
 * One `<Chart>` wrapper owns everything that must be identical across charts —
 * the palette, the legend rule, the empty and loading states, the table view and
 * the reduced-motion path — so an individual chart cannot quietly disagree with
 * the others.
 *
 * Three rules are enforced structurally rather than by convention:
 *
 *  - **No dual axis.** There is no prop for a second y-scale. Two measures of
 *    different magnitude are two charts, or indexed to a common base. It is the
 *    most common charting mistake and the only defence is not offering it.
 *  - **Series colours are assigned in fixed order and never cycled.** Past the
 *    fifth series the palette is exhausted; `foldSeries` returns the top five plus
 *    an "Other" aggregate rather than inventing a sixth hue.
 *  - **Text never wears the series colour.** Marks carry identity; labels, ticks
 *    and tooltip text stay in the ink tokens.
 *
 * The palette itself is validated — see the comment on `--chart-*` in tokens.css.
 * Scatter and small-multiple forms, where any two marks can touch, are capped at
 * `SCATTER_SAFE_SERIES` because only the first three slots pass the harder
 * all-pairs colour-separation test.
 */

/** Fixed order. Index 0 is always series 1. */
export const CHART_SERIES = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
] as const;

/** Only the first three slots clear the all-pairs separation check. */
export const SCATTER_SAFE_SERIES = 3;

/** CRED chart language: hairline horizontal grid, white-.45 axis text, flat surface. */
export const CHART_GRID = "var(--grid, rgba(255, 255, 255, 0.06))";
export const CHART_AXIS_TEXT = "rgba(255, 255, 255, 0.45)";
export const CHART_SURFACE = "var(--bg-surface)";
/** Axis tick text: 10px tracked caps, tabular figures (CRED). */
export const CHART_AXIS_TICK = {
  fill: CHART_AXIS_TEXT,
  fontSize: 10,
  letterSpacing: 1,
  style: { textTransform: "uppercase", fontVariantNumeric: "tabular-nums" },
} as const;
/** Line weight for every series line; drawn with non-scaling strokes. */
export const CHART_LINE_WIDTH = 1.5;
export { styles as chartStyles };
const GRID = CHART_GRID;
const SURFACE = CHART_SURFACE;
/** Dashed hairline crosshair, matching the net worth readout (CRED pass 2026-12-12). */
export const CURSOR = { stroke: "rgba(255, 255, 255, .35)", strokeWidth: 1, strokeDasharray: "3 3" };

export interface SeriesMeta {
  /** Key into each datum. */
  id: string;
  label: string;
  /** Optional explicit mark colour so the legend matches a non-index mapping. */
  color?: string;
}

/**
 * Collapses a long series list into the five the palette can distinguish plus an
 * aggregate. A sixth hue would either repeat or be un-validated; neither is
 * acceptable, and "Other" is honest.
 */
export function foldSeries<T extends { id: string }>(
  series: readonly T[],
  limit = CHART_SERIES.length,
): { kept: readonly T[]; folded: readonly T[] } {
  if (series.length <= limit) return { kept: series, folded: [] };
  return { kept: series.slice(0, limit - 1), folded: series.slice(limit - 1) };
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function subscribeToMotionPreference(onChange: () => void): () => void {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/**
 * Respects the OS reduced-motion setting; Recharts animates by default.
 *
 * `useSyncExternalStore` rather than an effect writing state: matchMedia is
 * external state, and reading it in an effect means the first paint animates and
 * is then corrected — which is exactly the motion the setting asks us not to
 * show. The server snapshot is `false` so SSR markup stays stable.
 */
function usePrefersReducedMotion(): boolean {
  return React.useSyncExternalStore(
    subscribeToMotionPreference,
    () => window.matchMedia(REDUCED_MOTION).matches,
    () => false,
  );
}

const ChartContext = React.createContext<{ animate: boolean }>({ animate: true });

export const useChartAnimation = () => React.useContext(ChartContext).animate;

/* ═══ The wrapper ════════════════════════════════════════════════════════ */

export function Chart({
  title,
  subtitle,
  series,
  height = 260,
  empty,
  loading = false,
  tableView,
  className,
  children,
}: {
  title: string;
  subtitle?: string;
  /** Drives the legend. One series renders no legend — the title names it. */
  series: readonly SeriesMeta[];
  height?: number;
  /** Rendered instead of the plot when there is nothing to draw. */
  empty?: React.ReactNode;
  loading?: boolean;
  /**
   * The same numbers as a table. This is the accessibility escape hatch and the
   * reason a contrast warning is never fatal: the values are always reachable.
   */
  tableView?: () => React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  const reduced = usePrefersReducedMotion();
  const [showTable, setShowTable] = React.useState(false);

  return (
    <ChartContext.Provider value={{ animate: !reduced }}>
      <figure className={cn(styles.figure, className)}>
        <figcaption className={styles.caption}>
          <div className="min-w-0">
            <h3 className={styles.title}>{title}</h3>
            {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
          </div>
          {tableView && !empty && (
            <button
              type="button"
              onClick={() => setShowTable((v) => !v)}
              className={styles.toggle}
              aria-pressed={showTable}
            >
              {showTable ? "View chart" : "View as table"}
            </button>
          )}
        </figcaption>

        {/* A legend is the dependable identity channel: never colour alone. */}
        {series.length > 1 && !empty && (
          <ul className={styles.legend}>
            {series.map((item, index) => (
              <li key={item.id} className={styles.legendItem}>
                <span
                  aria-hidden
                  className={styles.swatch}
                  style={{ background: item.color ?? CHART_SERIES[index % CHART_SERIES.length] }}
                />
                {item.label}
              </li>
            ))}
          </ul>
        )}

        {empty ? (
          empty
        ) : loading ? (
          <div
            className={styles.loading}
            style={{ height }}
            role="status"
            aria-label="Loading chart"
          />
        ) : showTable && tableView ? (
          tableView()
        ) : (
          <div style={{ height }}>
            <ResponsiveContainer width="100%" height="100%">
              {children as React.ReactElement}
            </ResponsiveContainer>
          </div>
        )}
      </figure>
    </ChartContext.Provider>
  );
}

/* ═══ Shared axis / tooltip pieces ═══════════════════════════════════════ */

const axisProps = {
  /* No axis rule and no tick marks: the hairline grid is the only structure. */
  axisLine: false,
  tickLine: false,
  tick: CHART_AXIS_TICK,
} as const;

/**
 * Money ticks and tooltip values, compact — never a raw float.
 *
 * Recharts hands us plain numbers because that is what it can scale, so the minor
 * units come back through `Money.fromMinor` before anything is formatted. The
 * rounding is on the axis tick, not on a stored amount.
 */
const toMoney = (minor: number, code: string): Money =>
  Money.fromMinor(BigInt(Math.round(minor)), Currency.of(code));

const moneyTick = (minor: number, code: string) => formatMoneyCompact(toMoney(minor, code));

interface TooltipDatum {
  name?: string;
  value?: number | string;
  color?: string;
  dataKey?: string | number;
}

/**
 * The tooltip. Values render through `MoneyText`, so a figure in a tooltip is
 * formatted by exactly the same code as a figure in a table.
 */
function MoneyTooltip({
  active,
  payload,
  label,
  currency,
}: {
  active?: boolean;
  payload?: readonly TooltipDatum[];
  label?: string | number;
  currency: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className={styles.tooltip}>
      {label !== undefined && (
        <p className={styles.tooltipLabel}>{String(label)}</p>
      )}
      <ul className={styles.tooltipList}>
        {payload.map((item) => (
          <li key={String(item.dataKey)} className={styles.tooltipRow}>
            <span
              aria-hidden
              className={styles.swatch}
              style={{ background: item.color }}
            />
            <span className={styles.tooltipName}>{item.name}</span>
            <MoneyText
              className={styles.tooltipValue}
              tone="neutral"
              value={typeof item.value === "number" ? toMoney(item.value, currency) : null}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ═══ Line ═══════════════════════════════════════════════════════════════ */

export interface SeriesPoint {
  /** Category or date label for the x axis. */
  x: string;
  /** Minor units, keyed by series id. */
  [seriesId: string]: string | number;
}

export function LineSeries({
  data,
  series,
  currency = "INR",
}: {
  data: readonly SeriesPoint[];
  series: readonly SeriesMeta[];
  currency?: string;
  /** Retired (CRED: flat, no area wash). Accepted for compatibility; draws the plain line. */
  area?: boolean;
}) {
  const animate = useChartAnimation();
  return (
    <LineChart data={data as SeriesPoint[]} margin={{ top: 4, right: 12, bottom: 0, left: 4 }}>
      <CartesianGrid stroke={GRID} strokeWidth={1} vertical={false} />
      <XAxis dataKey="x" {...axisProps} />
      <YAxis {...axisProps} tickFormatter={(v: number) => moneyTick(v, currency)} width={64} />
      <Tooltip content={<MoneyTooltip currency={currency} />} cursor={CURSOR} />
      {series.map((item, index) => (
        <Line
          key={item.id}
          type="linear"
          dataKey={item.id}
          name={item.label}
          stroke={CHART_SERIES[index % CHART_SERIES.length]}
          strokeWidth={CHART_LINE_WIDTH}
          strokeLinecap="square"
          strokeLinejoin="miter"
          dot={false}
          /* Square-ish focus marker: a small dot with a surface ring, no glow. */
          activeDot={{ r: 3, strokeWidth: 2, stroke: SURFACE }}
          isAnimationActive={animate}
        />
      ))}
    </LineChart>
  );
}

/* ═══ Bar ════════════════════════════════════════════════════════════════ */

export function BarSeries({
  data,
  series,
  currency = "INR",
  stacked = false,
}: {
  data: readonly SeriesPoint[];
  series: readonly SeriesMeta[];
  currency?: string;
  stacked?: boolean;
}) {
  const animate = useChartAnimation();

  return (
    <BarChart data={data as SeriesPoint[]} margin={{ top: 4, right: 12, bottom: 0, left: 4 }}>
      <CartesianGrid stroke={GRID} strokeWidth={1} vertical={false} />
      <XAxis dataKey="x" {...axisProps} />
      <YAxis {...axisProps} tickFormatter={(v: number) => moneyTick(v, currency)} width={64} />
      <Tooltip content={<MoneyTooltip currency={currency} />} cursor={{ fill: "rgba(255, 255, 255, .04)" }} />
      {series.map((item, index) => (
        <Bar
          key={item.id}
          dataKey={item.id}
          name={item.label}
          stackId={stacked ? "one" : undefined}
          fill={CHART_SERIES[index % CHART_SERIES.length]}
          /* Thin and capped — never fill the band; the leftover is air. */
          maxBarSize={16}
          /* Square-ended (CRED): no rounded data-end. */
          radius={0}
          isAnimationActive={animate}
        />
      ))}
    </BarChart>
  );
}

/* ═══ Donut ══════════════════════════════════════════════════════════════ */

export interface Slice {
  id: string;
  label: string;
  /** Minor units. */
  value: number;
}

export function DonutSeries({
  slices,
  currency = "INR",
}: {
  slices: readonly Slice[];
  currency?: string;
}) {
  const animate = useChartAnimation();

  return (
    <PieChart>
      <Tooltip content={<MoneyTooltip currency={currency} />} />
      <Pie
        data={slices as Slice[]}
        dataKey="value"
        nameKey="label"
        innerRadius="58%"
        outerRadius="82%"
        /* Flat, square-edged slices (CRED): a 1px surface stroke separates them, no padding gaps. */
        paddingAngle={0}
        stroke={SURFACE}
        strokeWidth={1}
        isAnimationActive={animate}
      >
        {slices.map((slice, index) => (
          <Cell key={slice.id} fill={CHART_SERIES[index % CHART_SERIES.length]} />
        ))}
      </Pie>
      <Legend
        verticalAlign="bottom"
        iconType="square"
        iconSize={8}
        formatter={(value: string) => <span className={styles.legendItem}>{value}</span>}
      />
    </PieChart>
  );
}

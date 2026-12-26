"use client";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import * as React from "react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Currency, Money } from "@/core/money";
import { formatMoney, formatMoneyCompact } from "@/ui/format";
import {
  CHART_AXIS_TICK,
  CHART_GRID,
  CHART_LINE_WIDTH,
  CHART_SERIES,
  CHART_SURFACE,
  CURSOR,
  Chart,
  useChartAnimation,
} from "@/ui/charts";
import styles from "@/ui/accounts/analytics.module.css";

/**
 * Client charts for the Accounts analytics. Amounts arrive as minor-unit strings
 * and become numbers only here, for Recharts to scale; every label goes back
 * through `Money` so a tick or a readout is never a raw float.
 */

const INR = Currency.of("INR");
const money = (minor: number | string) => Money.fromMinor(BigInt(Math.round(Number(minor))), INR);
const tick = (v: number) => formatMoneyCompact(money(v));
const axis = { axisLine: false, tickLine: false, tick: CHART_AXIS_TICK } as const;
const SWATCH = [styles.sw0, styles.sw1, styles.sw2, styles.sw3, styles.sw4];
const MAX_SELECTED = CHART_SERIES.length;
/** Cash flow, CRED: in = the one lime accent, out = muted, net = a white hairline. */
const IN_FILL = "var(--pop-accent)";
const OUT_FILL = "rgba(255, 255, 255, 0.3)";
const NET_STROKE = "rgba(255, 255, 255, 0.7)";

const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "2-digit", timeZone: "UTC" });
const shortMonth = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" });

interface Datum { name?: string; value?: number | string; dataKey?: string | number; color?: string }

function Readout({ active, payload, label, total }: { active?: boolean; payload?: readonly Datum[]; label?: string | number; total?: boolean }) {
  if (!active || !payload?.length) return null;
  const sum = payload.reduce((a, p) => a + Number(p.value ?? 0), 0);
  return (
    <div className={styles.readout}>
      <p className={styles.readoutLabel}>{String(label ?? "")}</p>
      <ul>
        {payload.map((p) => (
          <li key={String(p.dataKey)}>
            <span>{p.name}</span>
            <span className={styles.num}>{formatMoney(money(p.value ?? 0))}</span>
          </li>
        ))}
        {total && payload.length > 1 && (
          <li className={styles.readoutTotal}>
            <span>Total</span>
            <span className={styles.num}>{formatMoney(money(sum))}</span>
          </li>
        )}
      </ul>
    </div>
  );
}

export interface ChartAccount { id: string; name: string }

/**
 * Balance over time. "All" draws one line per account, never stacked, so each
 * line's height is that account's own balance; picking accounts shows up to five
 * of those lines. Chips are toggle buttons (`aria-pressed`).
 */
export function BalanceOverTime({
  accounts,
  points,
  rangeNav,
}: {
  accounts: readonly ChartAccount[];
  points: readonly Record<string, string>[];
  rangeNav: React.ReactNode;
}) {
  const [selected, setSelected] = React.useState<readonly string[]>([]);
  const all = selected.length === 0;
  const toggle = (id: string) =>
    setSelected((current) =>
      current.includes(id) ? current.filter((v) => v !== id) : current.length >= MAX_SELECTED ? current : [...current, id],
    );

  // "All": one line per account (not stacked, so each line is that account's own
  // balance; user 2026-12-13). Five hues at most — the sixth account onward folds into "Other".
  const kept = accounts.length > MAX_SELECTED ? accounts.slice(0, MAX_SELECTED - 1) : accounts;
  // Memoised so the chart data below is not rebuilt on every render.
  const folded = React.useMemo(() => accounts.slice(kept.length), [accounts, kept.length]);
  const shown = all
    ? [...kept, ...(folded.length ? [{ id: "__other", name: `Other (${folded.length})` }] : [])]
    : accounts.filter((a) => selected.includes(a.id));
  const data = React.useMemo(
    () =>
      points.map((p) => {
        const row: Record<string, number | string> = { x: shortDate(p.x) };
        for (const a of accounts) row[a.id] = Number(p[a.id] ?? 0);
        if (folded.length) row.__other = folded.reduce((s, a) => s + Number(p[a.id] ?? 0), 0);
        return row;
      }),
    [points, accounts, folded],
  );
  // Colours: a chart never shows more than MAX_SELECTED series, so each one gets a
  // distinct hue. An account keeps its "home" hue (its list position) when that is
  // within the palette and free, so up to 5 accounts look the same in every view;
  // the 6th account onward borrows whichever hue is free on that chart.
  const hueOf = new Map<string, number>();
  shown.forEach((a, i) => {
    if (all) return void hueOf.set(a.id, i);
    const home = accounts.findIndex((x) => x.id === a.id);
    if (home < MAX_SELECTED) hueOf.set(a.id, home);
  });
  for (const a of shown) {
    if (hueOf.has(a.id)) continue;
    const taken = new Set(hueOf.values());
    hueOf.set(a.id, [...Array(MAX_SELECTED).keys()].find((h) => !taken.has(h)) ?? 0);
  }
  const series = shown.map((a) => {
    const hue = hueOf.get(a.id) ?? 0;
    return { id: a.id, label: a.name, hue, color: CHART_SERIES[hue % CHART_SERIES.length] };
  });

  return (
    <div className={styles.chartBlock}>
      <div className={styles.chartControls}>
        <div className={styles.chips} role="group" aria-label="Accounts shown">
          <button type="button" className={styles.chip} aria-pressed={all} onClick={() => setSelected([])}>
            All
          </button>
          {accounts.map((a) => {
            const on = selected.includes(a.id);
            const hue = hueOf.get(a.id) ?? 0;
            return (
              <button
                key={a.id}
                type="button"
                className={styles.chip}
                aria-pressed={on}
                disabled={!on && selected.length >= MAX_SELECTED}
                onClick={() => toggle(a.id)}
              >
                {on && <span aria-hidden className={`${styles.swatch} ${SWATCH[hue % SWATCH.length]}`} />}
                {a.name}
              </button>
            );
          })}
        </div>
        {rangeNav}
      </div>
      <Chart
        title={all ? "All accounts" : "Selected accounts"}
        series={series}
        height={260}
        empty={points.length < 2 ? <p className={styles.emptyNote}>Needs more history — import a statement to draw a trend.</p> : undefined}
        tableView={() => (
          <div className={styles.tableWrap} role="region" tabIndex={0} aria-label="Balance trend data">
            <Table className={styles.table}>
              <TableHeader>
                <TableRow><TableHead>Date</TableHead>{series.map((s) => <TableHead key={s.id}>{s.label}</TableHead>)}</TableRow>
              </TableHeader>
              <TableBody>
                {data.map((row) => (
                  <TableRow key={String(row.x)}>
                    <TableHead scope="row">{row.x}</TableHead>
                    {series.map((s) => <TableCell key={s.id} className={styles.num}>{formatMoney(money(row[s.id] ?? 0))}</TableCell>)}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      >
        <BalancePlot data={data} series={series} />
      </Chart>
    </div>
  );
}

type Row = Record<string, number | string>;

/** Inside `Chart`, so `useChartAnimation` sees the reduced-motion preference. */
function BalancePlot({ data, series }: { data: Row[]; series: { id: string; label: string; hue: number }[] }) {
  const animate = useChartAnimation();
  return (
    <LineChart data={data} margin={{ top: 4, right: 12, bottom: 0, left: 4 }}>
      <CartesianGrid stroke={CHART_GRID} vertical={false} />
      <XAxis dataKey="x" {...axis} minTickGap={24} />
      <YAxis {...axis} tickFormatter={tick} width={64} />
      <Tooltip content={<Readout total />} cursor={CURSOR} />
      {series.map((s) => (
        <Line
          key={s.id}
          type="linear"
          dataKey={s.id}
          name={s.label}
          stroke={CHART_SERIES[s.hue % CHART_SERIES.length]}
          strokeWidth={CHART_LINE_WIDTH}
          dot={false}
          activeDot={{ r: 3, strokeWidth: 2, stroke: CHART_SURFACE }}
          isAnimationActive={animate}
        />
      ))}
    </LineChart>
  );
}

function CashFlowPlot({ data }: { data: Row[] }) {
  const animate = useChartAnimation();
  return (
    <ComposedChart data={data} margin={{ top: 4, right: 12, bottom: 0, left: 4 }}>
      <CartesianGrid stroke={CHART_GRID} vertical={false} />
      <XAxis dataKey="x" {...axis} />
      <YAxis {...axis} tickFormatter={tick} width={64} />
      <Tooltip content={<Readout />} cursor={{ fill: "rgba(255, 255, 255, .04)" }} />
      <Bar dataKey="in" name="In" fill={IN_FILL} maxBarSize={12} radius={0} isAnimationActive={animate} />
      <Bar dataKey="out" name="Out" fill={OUT_FILL} maxBarSize={12} radius={0} isAnimationActive={animate} />
      <Line dataKey="net" name="Net" type="linear" stroke={NET_STROKE} strokeWidth={CHART_LINE_WIDTH} dot={false} isAnimationActive={animate} />
    </ComposedChart>
  );
}

/** Twelve months of money in vs out (bars) with the net as a line. */
export function CashFlowChart({ months }: { months: readonly { month: string; in: string; out: string; net: string }[] }) {
  const data = months.map((m) => ({ x: shortMonth(m.month), in: Number(m.in), out: Number(m.out), net: Number(m.net) }));
  const empty = months.every((m) => m.in === "0" && m.out === "0");
  const series = [
    { id: "in", label: "In", color: IN_FILL },
    { id: "out", label: "Out", color: OUT_FILL },
    { id: "net", label: "Net", color: NET_STROKE },
  ];
  return (
    <Chart
      title="Money in vs out"
      subtitle="Transfers between your own accounts are left out."
      series={series}
      height={220}
      empty={empty ? <p className={styles.emptyNote}>No income or spending recorded in the last 12 months.</p> : undefined}
      tableView={() => (
        <div className={styles.tableWrap} role="region" tabIndex={0} aria-label="Money in vs out data">
          <Table className={styles.table}>
            <TableHeader><TableRow><TableHead>Month</TableHead><TableHead>In</TableHead><TableHead>Out</TableHead><TableHead>Net</TableHead></TableRow></TableHeader>
            <TableBody>
              {months.map((m) => (
                <TableRow key={m.month}>
                  <TableHead scope="row">{shortMonth(m.month)}</TableHead>
                  <TableCell className={styles.num}>{formatMoney(money(m.in))}</TableCell>
                  <TableCell className={styles.num}>{formatMoney(money(m.out))}</TableCell>
                  <TableCell className={styles.num}>{formatMoney(money(m.net))}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    >
      <CashFlowPlot data={data} />
    </Chart>
  );
}

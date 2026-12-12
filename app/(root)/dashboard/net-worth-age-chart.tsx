"use client";

import { useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { ChartGeometry } from "./net-worth-age-model";
import styles from "./net-worth-age.module.css";

/** Closes each drawn line down to the baseline so it can carry a soft fill. */
function areaPath(d: string, base: number): string {
  const coords = d.slice(1).split("L");
  const first = coords[0]!.split(",")[0];
  const last = coords[coords.length - 1]!.split(",")[0];
  return `${d}L${last},${base}L${first},${base}Z`;
}

/**
 * Net worth line (DESIGN §8.1), CRED style: hairline grid, lime line over a fading fill,
 * a crosshair readout on hover, and one keyboard focus stop per month (arrow keys move it).
 */
export function NetWorthAgeChart({ chart, label }: { chart: ChartGeometry; label: string }) {
  const { plot } = chart;
  const middle = (plot.left + plot.right) / 2;
  const gradientId = `nwfill${useId().replace(/:/g, "")}`;
  const svgRef = useRef<SVGSVGElement>(null);
  const stops = chart.points.filter((p) => p.stop);
  const [active, setActive] = useState<number | null>(null);
  const base = chart.zeroY ?? plot.bottom;
  const point = active === null ? null : stops[active] ?? null;

  const nearest = (event: PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg || stops.length === 0) return;
    const box = svg.getBoundingClientRect();
    const vx = ((event.clientX - box.left) / box.width) * chart.width;
    let best = 0;
    stops.forEach((p, i) => { if (Math.abs(p.x - vx) < Math.abs(stops[best]!.x - vx)) best = i; });
    setActive(best);
  };
  const onKey = (event: KeyboardEvent<SVGGElement>, i: number) => {
    const next = event.key === "ArrowRight" ? i + 1 : event.key === "ArrowLeft" ? i - 1 : event.key === "Home" ? 0 : event.key === "End" ? stops.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const clamped = Math.max(0, Math.min(stops.length - 1, next));
    (svgRef.current?.querySelectorAll<SVGGElement>("[data-stop]")[clamped])?.focus();
  };

  // Readout text: "Mar 2026 · age 22 · ₹12.22L" → title line + figure.
  const parts = point?.label.split(" · ") ?? [];
  const lastPart = parts[parts.length - 1] ?? "";
  const nominalMatch = /^(.*?) \((nominal [^)]+)\)$/.exec(lastPart);
  const figure = point && point.y !== null ? (nominalMatch ? nominalMatch[1] : lastPart) : null;
  const caption = point
    ? point.y === null
      ? point.label
      : [...parts.slice(0, -1), ...(nominalMatch ? [nominalMatch[2]] : [])].join(" · ")
    : "";
  // Keep the card off the line: drop it to the bottom when the value sits near the top.
  const readoutLow = point !== null && point.y !== null && point.y < plot.top + (plot.bottom - plot.top) * 0.4;

  return (
    <div className={styles.chartWrap}>
      <svg
        ref={svgRef}
        className={styles.chart}
        viewBox={`0 0 ${chart.width} ${chart.height}`}
        role="group"
        aria-label={label}
        onPointerMove={nearest}
        onPointerLeave={() => setActive(null)}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {chart.yTicks.map((t) => (
          <g key={`y${t.y}`} aria-hidden="true">
            <line className={styles.grid} x1={plot.left} x2={plot.right} y1={t.y} y2={t.y} />
            <text className={styles.axis} x={plot.left - 8} y={t.y + 3} textAnchor="end">{t.label}</text>
          </g>
        ))}
        {chart.zeroY !== null && <line className={styles.zero} x1={plot.left} x2={plot.right} y1={chart.zeroY} y2={chart.zeroY} aria-hidden="true" />}
        {chart.milestones.map((m) => (
          <g key={m.label}>
            <line className={m.emphasis === "primary" ? styles.milestone : styles.milestoneQuiet} x1={plot.left} x2={plot.right} y1={m.y} y2={m.y} />
            <text className={styles.milestoneLabel} x={plot.right} y={Math.max(10, m.y - 4)} textAnchor="end">{m.label}</text>
          </g>
        ))}
        {chart.breakMark && (
          <g>
            <line className={styles.breakRule} x1={chart.breakMark.x} x2={chart.breakMark.x} y1={plot.top} y2={plot.bottom} />
            <text className={styles.breakLabel} x={chart.breakMark.x + (chart.breakMark.x > middle ? -6 : 6)} y={plot.bottom - 6} textAnchor={chart.breakMark.x > middle ? "end" : "start"}>
              {chart.breakMark.label}
            </text>
          </g>
        )}
        {chart.segmentLabels.map((s) => <text key={s.text} className={styles.segmentLabel} x={s.x} y={s.y}>{s.text}</text>)}
        {chart.lines.map((d) => <path key={`a${d}`} d={areaPath(d, base)} fill={`url(#${gradientId})`} stroke="none" aria-hidden="true" />)}
        {chart.lines.map((d) => <path key={d} className={styles.line} d={d} aria-hidden="true" />)}
        {chart.points.filter((p) => p.isolated && p.y !== null).map((p) => <circle key={`dot${p.month}`} className={styles.dot} cx={p.x} cy={p.y!} r={3} aria-hidden="true" />)}
        {chart.xTicks.map((t) => <text key={`x${t.x}`} className={styles.axis} x={t.x} y={chart.height - 8} textAnchor="middle" aria-hidden="true">{t.label}</text>)}
        {chart.points.filter((p) => !p.stop && p.y === null).map((p) => <circle key={`gap${p.month}`} className={styles.gapMark} cx={p.x} cy={plot.bottom} r={4} aria-hidden="true" />)}
        {point && (
          <g aria-hidden="true" pointerEvents="none">
            <line className={styles.crosshair} x1={point.x} x2={point.x} y1={plot.top} y2={plot.bottom} />
            {point.y !== null && <rect className={styles.marker} x={point.x - 4} y={point.y - 4} width={8} height={8} />}
          </g>
        )}
        {stops.map((p, i) => (
          <g
            key={p.month}
            data-stop=""
            className={styles.stop}
            tabIndex={0}
            role="img"
            aria-label={p.label}
            onFocus={() => setActive(i)}
            onBlur={() => setActive(null)}
            onKeyDown={(e) => onKey(e, i)}
          >
            <title>{p.label}</title>
            <circle className={styles.hit} cx={p.x} cy={p.y ?? plot.bottom} r={6} />
            {p.y === null && <circle className={styles.gapRing} cx={p.x} cy={plot.bottom} r={4} />}
          </g>
        ))}
      </svg>
      {point && (
        <div
          className={styles.readout}
          style={{ left: `${(point.x / chart.width) * 100}%`, ...(readoutLow ? { top: "auto", bottom: "28px" } : null), transform: point.x > middle ? "translateX(calc(-100% - 12px))" : "translateX(12px)" }}
          aria-hidden="true"
        >
          <span className={styles.readoutEyebrow}>{caption}</span>
          {figure && <span className={styles.readoutFigure}>{figure}</span>}
        </div>
      )}
    </div>
  );
}

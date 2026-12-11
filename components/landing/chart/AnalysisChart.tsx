"use client";

/**
 * The interactive analysis chart, drawn by TradingView Lightweight Charts v5
 * (Apache-2.0; the TradingView attribution logo is kept on). Client-only: it is
 * loaded through `ChartLoader` with `next/dynamic` `{ssr:false}`.
 *
 * Panes: 0 price (+ overlays, 52-week lines) · 1 volume · then RSI and MACD when on.
 * Indicators are computed by our own pure module (src/domain/market-indicators.ts),
 * never by the library. Colours are read from the `.marketing` CSS tokens at runtime.
 * Plan: _architecture/requirements/public-stock-explorer.md ("Analysis chart").
 */

import { useEffect, useRef, useState } from "react";
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type LineWidth,
  type MouseEventParams,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { bollinger, ema, macd, rsi, sma, vwap, type Line } from "@/domain/market-indicators";
import c from "./chart.module.css";
import { formatChartTime, type ChartBar, type ChartKind, type IndicatorId } from "./chart-model";

export interface AnalysisChartProps {
  bars: ChartBar[];
  kind: ChartKind;
  indicators: ReadonlySet<IndicatorId>;
  intraday: boolean;
  week52: { high: number | null; low: number | null };
  formatPrice: (v: number) => string;
  formatVolume: (v: number) => string;
  /** IANA zone of the listing exchange; VWAP resets at that session's midnight. */
  sessionTimeZone: string;
}

/** Lightweight Charts renders UTC; shifting by +5:30 makes every axis label IST. */
const IST_SHIFT = 19_800;
const toTime = (ms: number) => (Math.floor(ms / 1000) + IST_SHIFT) as UTCTimestamp;

function tokens(el: HTMLElement) {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    bg: v("--mk-s1", "transparent"),
    text: v("--mk-t5", "gray"),
    ink: v("--mk-ink", "white"),
    t7: v("--mk-t7", "silver"),
    hair: v("--mk-hair", "gray"),
    line: v("--mk-line", "gray"),
    edge: v("--mk-edge", "gray"),
    accent: v("--mk-accent", "yellow"),
    up: v("--mk-up", "green"),
    dn: v("--mk-dn", "red"),
    font: v("font-family", "sans-serif"),
  };
}

/** `#rrggbb` token → `rgba()`; other colour syntaxes are returned unchanged. */
function alpha(color: string, a: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  if (!m) return color;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

const lineData = (bars: ChartBar[], values: Line) =>
  bars.flatMap((b, i) => (values[i] === null ? [] : [{ time: toTime(b.t), value: values[i] as number }]));

export default function AnalysisChart(props: AnalysisChartProps) {
  const { bars, kind, indicators, intraday, week52, formatPrice, formatVolume, sessionTimeZone } = props;
  const host = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = host.current;
    if (!el || bars.length === 0) return;
    const t = tokens(el);
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const chart: IChartApi = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: t.bg },
        textColor: t.text,
        fontFamily: t.font,
        fontSize: 11,
        attributionLogo: true,
        panes: { separatorColor: t.line, separatorHoverColor: t.hair, enableResize: true },
      },
      grid: { vertLines: { color: t.hair }, horzLines: { color: t.hair } },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: t.edge, labelBackgroundColor: t.line },
        horzLine: { color: t.edge, labelBackgroundColor: t.line },
      },
      rightPriceScale: { borderColor: t.line },
      timeScale: { borderColor: t.line, timeVisible: intraday, secondsVisible: false, rightOffset: 2 },
      localization: { priceFormatter: formatPrice },
      kineticScroll: { mouse: !reduce, touch: !reduce },
    });

    const closes = bars.map((b) => b.c);
    const time = (b: ChartBar) => toTime(b.t);
    let main: ISeriesApi<SeriesType>;
    if (kind === "candles") {
      main = chart.addSeries(CandlestickSeries, {
        upColor: t.up, downColor: t.dn, borderUpColor: t.up, borderDownColor: t.dn, wickUpColor: t.up, wickDownColor: t.dn,
      });
      main.setData(bars.map((b) => ({ time: time(b), open: b.o, high: b.h, low: b.l, close: b.c })));
    } else if (kind === "area") {
      main = chart.addSeries(AreaSeries, {
        lineColor: t.accent, topColor: alpha(t.accent, 0.22), bottomColor: alpha(t.accent, 0), lineWidth: 2,
      });
      main.setData(bars.map((b) => ({ time: time(b), value: b.c })));
    } else {
      main = chart.addSeries(LineSeries, { color: t.accent, lineWidth: 2 });
      main.setData(bars.map((b) => ({ time: time(b), value: b.c })));
    }

    const overlay = (values: Line, color: string, style: LineStyle, width: LineWidth = 1) => {
      const s = chart.addSeries(LineSeries, {
        color, lineWidth: width, lineStyle: style, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
      });
      s.setData(lineData(bars, values));
    };
    const ma: Array<[IndicatorId, (v: number[], p: number) => Line, number, string, LineStyle]> = [
      ["sma20", sma, 20, t.accent, LineStyle.Solid],
      ["sma50", sma, 50, t.ink, LineStyle.Solid],
      ["sma200", sma, 200, t.text, LineStyle.Solid],
      ["ema20", ema, 20, t.accent, LineStyle.Dashed],
      ["ema50", ema, 50, t.ink, LineStyle.Dashed],
      ["ema200", ema, 200, t.text, LineStyle.Dashed],
    ];
    for (const [id, fn, period, color, style] of ma) if (indicators.has(id)) overlay(fn(closes, period), color, style);
    if (indicators.has("bb")) {
      const b = bollinger(closes, 20, 2);
      overlay(b.upper, t.t7, LineStyle.Dotted);
      overlay(b.middle, t.text, LineStyle.Dotted);
      overlay(b.lower, t.t7, LineStyle.Dotted);
    }
    if (indicators.has("vwap") && intraday) overlay(vwap(bars, sessionTimeZone), t.t7, LineStyle.LargeDashed, 2);

    if (week52.high !== null) {
      main.createPriceLine({ price: week52.high, color: t.up, lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: true, title: "52W H" });
    }
    if (week52.low !== null) {
      main.createPriceLine({ price: week52.low, color: t.dn, lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: true, title: "52W L" });
    }

    let pane = 1;
    const hasVolume = bars.some((b) => b.v !== null && b.v > 0);
    if (hasVolume) {
      const vol = chart.addSeries(
        HistogramSeries,
        { priceFormat: { type: "custom", formatter: formatVolume }, priceLineVisible: false, lastValueVisible: false },
        pane,
      );
      vol.setData(
        bars.map((b, i) => ({
          time: time(b),
          value: b.v ?? 0,
          color: b.c >= (i > 0 ? bars[i - 1].c : b.o) ? alpha(t.up, 0.55) : alpha(t.dn, 0.55),
        })),
      );
      pane += 1;
    }
    if (indicators.has("rsi")) {
      const r = chart.addSeries(LineSeries, { color: t.accent, lineWidth: 1, priceLineVisible: false }, pane);
      r.setData(lineData(bars, rsi(closes, 14)));
      r.createPriceLine({ price: 70, color: t.edge, lineStyle: LineStyle.Dotted, lineWidth: 1, axisLabelVisible: false, title: "70" });
      r.createPriceLine({ price: 30, color: t.edge, lineStyle: LineStyle.Dotted, lineWidth: 1, axisLabelVisible: false, title: "30" });
      pane += 1;
    }
    if (indicators.has("macd")) {
      const m = macd(closes, 12, 26, 9);
      const hist = chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, pane);
      hist.setData(
        bars.flatMap((b, i) =>
          m.histogram[i] === null ? [] : [{ time: time(b), value: m.histogram[i] as number, color: (m.histogram[i] as number) >= 0 ? t.up : t.dn }],
        ),
      );
      chart.addSeries(LineSeries, { color: t.accent, lineWidth: 1, priceLineVisible: false, lastValueVisible: false }, pane).setData(lineData(bars, m.macd));
      chart.addSeries(LineSeries, { color: t.ink, lineWidth: 1, lineStyle: LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false }, pane).setData(lineData(bars, m.signal));
      pane += 1;
    }
    const panes = chart.panes();
    panes[0]?.setStretchFactor(4);
    for (let i = 1; i < panes.length; i += 1) panes[i].setStretchFactor(hasVolume && i === 1 ? 1 : 1.4);

    chart.timeScale().fitContent();

    const index = new Map<number, number>(bars.map((b, i) => [time(b) as number, i]));
    const onMove = (param: MouseEventParams<Time>) => {
      const i = typeof param.time === "number" ? index.get(param.time) : undefined;
      setHover(i ?? null);
    };
    chart.subscribeCrosshairMove(onMove);
    return () => {
      chart.unsubscribeCrosshairMove(onMove);
      chart.remove();
    };
  }, [bars, kind, indicators, intraday, week52.high, week52.low, formatPrice, formatVolume, sessionTimeZone]);

  const shown = hover !== null && bars[hover] ? bars[hover] : bars[bars.length - 1];
  const prev = hover !== null && hover > 0 ? bars[hover - 1] : bars.length > 1 && hover === null ? bars[bars.length - 2] : null;
  const delta = shown && prev && prev.c > 0 ? ((shown.c - prev.c) / prev.c) * 100 : null;

  return (
    <div className={c.wrap}>
      <div className={c.readout} aria-hidden="true">
        {shown && (
          <>
            <span className={c.when}>{formatChartTime(shown.t, intraday)}</span>
            <span>O <b>{formatPrice(shown.o)}</b></span>
            <span>H <b>{formatPrice(shown.h)}</b></span>
            <span>L <b>{formatPrice(shown.l)}</b></span>
            <span>C <b>{formatPrice(shown.c)}</b></span>
            {shown.v !== null && <span>Vol <b>{formatVolume(shown.v)}</b></span>}
            {delta !== null && (
              <span className={delta > 0 ? c.up : delta < 0 ? c.dn : undefined}>
                {delta > 0 ? "▲" : delta < 0 ? "▼" : ""} {Math.abs(delta).toFixed(2)}%
              </span>
            )}
          </>
        )}
      </div>
      <div ref={host} className={c.canvas} />
    </div>
  );
}

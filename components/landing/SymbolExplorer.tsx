"use client";

/**
 * Public stock-analysis page: price header, interactive chart (candles/line/area,
 * volume, indicators, 52-week lines), history stats, fundamentals and a USD/₹ toggle.
 * Data: GET /api/public/market/[symbol]?range=… (detail, OHLCV, stats),
 *       GET /api/public/market/[symbol]/fundamentals (optional),
 *       GET /api/public/quotes (fx.usdInr, only for non-INR symbols).
 * States: loading (skeleton), error (retry, last result kept), unknown symbol,
 * empty history, stale, fundamentals unavailable.
 * Plan: _architecture/requirements/public-stock-explorer.md ("Analysis chart").
 */

import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { rangePosition } from "@/domain/market-stats";
import { usdToInr, type FundamentalsOutcome, type SymbolDetail, type SymbolHistory, type SymbolStats } from "@/app/public-market.usecases";
import s from "./landing.module.css";
import x from "./explorer.module.css";
import { Change, Skeleton } from "./Price";
import { asOfLabel, formatIstTime, formatMarketPrice, formatSignedChange, direction } from "./quotes";
import ChartLoader from "./chart/ChartLoader";
import {
  CHART_KINDS, CHART_RANGES, INDICATORS, chartSummary, convertBars, isIntraday,
  type ChartKind, type ChartRange, type IndicatorId,
} from "./chart/chart-model";

interface Payload {
  detail: SymbolDetail;
  history: SymbolHistory;
  stats: SymbolStats;
}
interface Fx {
  rate: number;
  asOf: string | null;
}

type State =
  | { kind: "loading"; data: Payload | null }
  | { kind: "ready"; data: Payload }
  | { kind: "error"; data: Payload | null }
  | { kind: "missing" };

type Display = "native" | "INR";

const compactIn = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const compactUs = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });

/** ₹ in lakh/crore, others in K/M/B/T. Null → "unavailable". */
function formatBig(v: number | null, currency: string | null, money: boolean): string {
  if (v === null || !Number.isFinite(v)) return "unavailable";
  const sym = !money ? "" : currency === "INR" ? "₹" : currency === "USD" ? "$" : "";
  if (currency === "INR") {
    if (Math.abs(v) >= 1e7) return `${sym}${compactIn.format(v / 1e7)} Cr`;
    if (Math.abs(v) >= 1e5) return `${sym}${compactIn.format(v / 1e5)} L`;
    return `${sym}${compactIn.format(v)}`;
  }
  return `${sym}${compactUs.format(v)}${money && !sym && currency ? ` ${currency}` : ""}`;
}

function Pct({ value, signed = true }: { value: number | null; signed?: boolean }) {
  if (value === null || !Number.isFinite(value)) return <span className={s.unavail}>unavailable</span>;
  if (!signed) return <span className={s.num}>{value.toFixed(2)}%</span>;
  return <Change pct={Math.round(value * 100) / 100} />;
}

function RangeBar({ label, low, high, value, fmt }: { label: string; low: number | null; high: number | null; value: number | null; fmt: (v: number | null) => string }) {
  const pos = rangePosition(value, low, high);
  return (
    <div className={x.rangeStat}>
      <dt>{label}</dt>
      <dd>
        <div
          className={x.rangeTrack}
          role="img"
          aria-label={pos === null ? `${label} unavailable` : `${label}: ${fmt(low)} to ${fmt(high)}, current ${fmt(value)}, ${Math.round(pos * 100)}% of the range`}
        >
          {pos !== null && <span className={x.rangeMark} style={{ left: `${pos * 100}%` }} />}
        </div>
        <div className={x.rangeEnds}>
          <span className={s.num}>{fmt(low)}</span>
          <span className={s.num}>{fmt(high)}</span>
        </div>
      </dd>
    </div>
  );
}

export default function SymbolExplorer({ symbol }: { symbol: string }) {
  const [range, setRange] = useState<ChartRange>("1y");
  const [kind, setKind] = useState<ChartKind>("candles");
  const [indicators, setIndicators] = useState<ReadonlySet<IndicatorId>>(() => new Set<IndicatorId>());
  const [state, setState] = useState<State>({ kind: "loading", data: null });
  const [attempt, setAttempt] = useState(0);
  const [fund, setFund] = useState<FundamentalsOutcome | "loading">("loading");
  const [fx, setFx] = useState<Fx | null>(null);
  const [display, setDisplay] = useState<Display>("native");
  const base = useId();

  useEffect(() => {
    const ctrl = new AbortController();
    (async () => {
      try {
        const res = await fetch(`/api/public/market/${encodeURIComponent(symbol)}?range=${range}`, { signal: ctrl.signal });
        if (res.status === 404 || res.status === 400) {
          setState({ kind: "missing" });
          return;
        }
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as Payload;
        if (!body?.detail || !body?.history || !Array.isArray(body.history.points)) throw new Error("bad payload");
        setState({ kind: "ready", data: body });
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setState((prev) => ({ kind: "error", data: "data" in prev ? prev.data : null }));
      }
    })();
    return () => ctrl.abort();
  }, [symbol, range, attempt]);

  useEffect(() => {
    const ctrl = new AbortController();
    fetch(`/api/public/market/${encodeURIComponent(symbol)}/fundamentals`, { signal: ctrl.signal })
      .then((r) => (r.ok ? (r.json() as Promise<FundamentalsOutcome>) : null))
      .then((body) => setFund(body && "available" in body ? body : { fundamentals: null, available: false }))
      .catch((err) => {
        if (!(err instanceof DOMException && err.name === "AbortError")) setFund({ fundamentals: null, available: false });
      });
    return () => ctrl.abort();
  }, [symbol]);

  const native = state.kind !== "missing" ? state.data?.detail.currency ?? null : null;
  const canConvert = native === "USD";

  useEffect(() => {
    if (!canConvert) return;
    const ctrl = new AbortController();
    fetch("/api/public/quotes", { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { fx?: { usdInr: number | null; asOf: string | null } } | null) => {
        const rate = body?.fx?.usdInr;
        if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) setFx({ rate, asOf: body?.fx?.asOf ?? null });
      })
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [canConvert]);

  const markLoading = () => setState((prev) => ({ kind: "loading", data: "data" in prev ? prev.data : null }));
  const selectRange = (id: ChartRange) => {
    if (id === range) return;
    markLoading();
    setRange(id);
  };
  const toggleIndicator = (id: IndicatorId) =>
    setIndicators((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const converting = display === "INR" && canConvert && fx !== null;
  const cur = converting ? "INR" : native;
  const money = useCallback((v: number | null) => (converting ? usdToInr(v, fx!.rate) : v), [converting, fx]);
  const fmt = useCallback((v: number | null) => formatMarketPrice(v, cur), [cur]);
  const fmtNum = useCallback((v: number) => formatMarketPrice(v, cur), [cur]);
  const fmtVol = useCallback((v: number) => formatBig(v, cur, false), [cur]);

  const data = state.kind === "missing" ? null : state.data;
  const rawPoints = data && data.history.range === range ? data.history.points : null;
  const bars = useMemo(
    () => (rawPoints === null ? [] : converting ? convertBars(rawPoints, fx!.rate) : rawPoints),
    [rawPoints, converting, fx],
  );
  const intraday = isIntraday(range);
  const rangeLabel = CHART_RANGES.find((r) => r.id === range)!.label;
  const d = data?.detail;
  const week52 = useMemo(
    () => ({ high: money(d?.week52High ?? null), low: money(d?.week52Low ?? null) }),
    [d?.week52High, d?.week52Low, money],
  );

  if (state.kind === "missing") {
    return (
      <section className={x.page}>
        <div className={s.w}>
          <div className={s.eb}>Markets</div>
          <h1 className={x.title}>{symbol}</h1>
          <p className={x.note}>We couldn&rsquo;t find this symbol. Check the ticker — Indian stocks end in .NS (NSE) or .BO (BSE).</p>
          <Link href="/#markets" className={s.ghost}>
            Back to markets
          </Link>
        </div>
      </section>
    );
  }

  const st = data?.stats;
  const stale = !!(d?.stale || data?.history.stale);
  const f = fund === "loading" ? null : fund.fundamentals;
  const fCur = f?.currency ?? native;
  const fMoney = (v: number | null) => (converting && fCur === "USD" ? usdToInr(v, fx!.rate) : v);
  const fDisplayCur = converting && fCur === "USD" ? "INR" : fCur;
  const fxIst = fx ? formatIstTime(fx.asOf) : null;

  const quickStats: Array<[string, string]> = d
    ? [
        ["Open", fmt(money(d.open))],
        ["Prev close", fmt(money(d.prevClose))],
        ["Volume", formatBig(d.volume, cur, false)],
        ["Avg volume (50D)", formatBig(st?.avgVolume ?? null, cur, false)],
      ]
    : [];

  return (
    <section className={x.page} aria-busy={state.kind === "loading"}>
      <div className={s.w}>
        <nav aria-label="Breadcrumb" className={x.crumb}>
          <Link href="/#markets">Markets</Link> <span aria-hidden="true">/</span> <span>{symbol}</span>
        </nav>

        <header className={x.head}>
          <div>
            <div className={s.ebMuted}>{[d?.exchange, native, f?.sector].filter(Boolean).join(" · ") || " "}</div>
            <h1 className={x.title}>{d?.name ?? symbol}</h1>
            <div className={x.sym}>{symbol}</div>
          </div>
          <div className={x.priceBlock}>
            {!d ? (
              <>
                <Skeleton width="220px" height="56px" />
                <Skeleton width="140px" />
              </>
            ) : (
              <>
                {canConvert && (
                  <div className={x.seg} role="group" aria-label="Display currency">
                    {(["native", "INR"] as const).map((id) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={display === id}
                        className={display === id ? x.segOn : x.segBtn}
                        disabled={id === "INR" && fx === null}
                        onClick={() => setDisplay(id)}
                      >
                        {id === "native" ? "USD $" : "INR ₹"}
                      </button>
                    ))}
                  </div>
                )}
                <div className={`${x.price} ${d.price == null ? s.unavail : ""}`}>{fmt(money(d.price))}</div>
                <div className={x.changeRow}>
                  <span className={`${s.num} ${direction(d.change) === "up" ? s.up : direction(d.change) === "down" ? s.dn : s.muted}`}>
                    {formatSignedChange(money(d.change), cur)}
                  </span>{" "}
                  <Change pct={d.changePct} />
                </div>
                <div className={s.meta}>
                  {d.source} · {asOfLabel(d.asOf)}
                  {stale && <span className={s.staleTag}>· stale</span>}
                </div>
                {converting && (
                  <div className={s.meta}>
                    converted at ₹{fx!.rate.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}/$
                    {fxIst ? ` · as of ${fxIst}` : ""}
                  </div>
                )}
                {canConvert && fx === null && display === "native" && <div className={s.meta}>₹ conversion unavailable</div>}
              </>
            )}
          </div>
        </header>

        {state.kind === "error" && (
          <div className={x.errorBar} role="alert">
            <span>Prices couldn&rsquo;t load{data ? " — showing the last result" : ""}.</span>
            <button
              type="button"
              className={s.ghost}
              onClick={() => {
                markLoading();
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </button>
          </div>
        )}

        <div className={s.panel}>
          <div className={x.toolbar}>
            <div className={x.seg} role="group" aria-label="Chart range">
              {CHART_RANGES.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={range === r.id}
                  className={range === r.id ? x.segOn : x.segBtn}
                  onClick={() => selectRange(r.id)}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <div className={x.seg} role="group" aria-label="Chart type">
              {CHART_KINDS.map((k) => (
                <button
                  key={k.id}
                  type="button"
                  aria-pressed={kind === k.id}
                  className={kind === k.id ? x.segOn : x.segBtn}
                  onClick={() => setKind(k.id)}
                >
                  {k.label}
                </button>
              ))}
            </div>
          </div>
          <div className={x.toolbar}>
            <div className={x.chips} role="group" aria-label="Indicators">
              {INDICATORS.map((ind) => {
                const off = ind.group === "intraday" && !intraday;
                return (
                  <button
                    key={ind.id}
                    type="button"
                    aria-pressed={indicators.has(ind.id) && !off}
                    disabled={off}
                    title={off ? "VWAP needs an intraday range (1D, 5D, 1M)" : undefined}
                    className={indicators.has(ind.id) && !off ? x.chipOn : x.chip}
                    onClick={() => toggleIndicator(ind.id)}
                  >
                    {ind.label}
                  </button>
                );
              })}
            </div>
          </div>

          <figure className={x.chartWrap} aria-labelledby={`${base}-sum`}>
            {rawPoints === null && state.kind !== "error" ? (
              <div className={x.chartEmpty}>
                <Skeleton width="100%" height="420px" />
              </div>
            ) : bars.length < 2 ? (
              <p className={x.chartEmpty}>
                {state.kind === "error" ? "Chart unavailable right now." : "No price history for this range."}
              </p>
            ) : (
              <ChartLoader
                bars={bars}
                kind={kind}
                indicators={indicators}
                intraday={intraday}
                week52={week52}
                formatPrice={fmtNum}
                formatVolume={fmtVol}
                sessionTimeZone={native === "USD" ? "America/New_York" : "Asia/Kolkata"}
              />
            )}
            <figcaption id={`${base}-sum`} className={s.srOnly} aria-live="polite">
              {bars.length >= 2 ? chartSummary(bars, rangeLabel, intraday, fmtNum) : `${rangeLabel} chart: no data.`}
            </figcaption>
          </figure>
          <p className={s.panelFoot}>
            {d ? `Source: ${d.source} · ${asOfLabel(d.asOf)} · ` : ""}
            {data ? `${rangeLabel} · ${data.history.interval} bars · ` : ""}
            Times in IST. Charting by{" "}
            <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer" className={x.inlineLink}>
              TradingView Lightweight Charts
            </a>
            . Prices may be delayed. Informational only, not investment advice.
          </p>
        </div>

        <h2 className={x.h2}>Key statistics</h2>
        <dl className={x.stats}>
          {d ? (
            <>
              {quickStats.map(([k, v]) => (
                <div key={k} className={x.stat}>
                  <dt>{k}</dt>
                  <dd className={`${s.num} ${v === "unavailable" ? s.unavail : ""}`}>{v}</dd>
                </div>
              ))}
              <RangeBar label="Day range" low={money(d.dayLow)} high={money(d.dayHigh)} value={money(d.price)} fmt={fmt} />
              <RangeBar label="52-week range" low={money(d.week52Low)} high={money(d.week52High)} value={money(d.price)} fmt={fmt} />
              <div className={x.stat}>
                <dt>Volatility (1Y, ann.)</dt>
                <dd><Pct value={st?.volatility ?? null} signed={false} /></dd>
              </div>
              <div className={x.stat}>
                <dt>Max drawdown (5Y)</dt>
                <dd><Pct value={st?.maxDrawdown?.pct ?? null} /></dd>
              </div>
            </>
          ) : (
            Array.from({ length: 8 }, (_, i) => (
              <div key={i} className={x.stat}>
                <dt><Skeleton width="50%" /></dt>
                <dd><Skeleton width="70%" /></dd>
              </div>
            ))
          )}
        </dl>

        <h2 className={x.h2}>Returns</h2>
        <dl className={x.returns}>
          {(["1W", "1M", "3M", "YTD", "1Y", "5Y"] as const).map((k) => (
            <div key={k} className={x.stat}>
              <dt>{k}</dt>
              <dd>{st ? <Pct value={st.returns[k]} /> : <Skeleton width="60%" />}</dd>
            </div>
          ))}
        </dl>
        {st?.stale && <p className={s.meta}>Statistics unavailable right now.</p>}

        <h2 className={x.h2}>Fundamentals</h2>
        {fund === "loading" ? (
          <Skeleton width="100%" height="120px" />
        ) : !fund.available || !f ? (
          <p className={`${x.note} ${s.unavail}`}>Fundamentals unavailable right now.</p>
        ) : (
          <>
            <dl className={x.stats}>
              <div className={x.stat}>
                <dt>Market cap</dt>
                <dd className={s.num}>{formatBig(fMoney(f.marketCap), fDisplayCur, true)}</dd>
              </div>
              <div className={x.stat}>
                <dt>P/E (TTM)</dt>
                <dd className={s.num}>{f.pe === null ? <span className={s.unavail}>unavailable</span> : f.pe.toFixed(2)}</dd>
              </div>
              <div className={x.stat}>
                <dt>EPS (TTM)</dt>
                <dd className={s.num}>{formatMarketPrice(fMoney(f.eps), fDisplayCur)}</dd>
              </div>
              <div className={x.stat}>
                <dt>Dividend yield</dt>
                <dd><Pct value={f.dividendYieldPct} signed={false} /></dd>
              </div>
              <div className={x.stat}>
                <dt>Sector</dt>
                <dd>{f.sector ?? <span className={s.unavail}>unavailable</span>}</dd>
              </div>
              <div className={x.stat}>
                <dt>Industry</dt>
                <dd>{f.industry ?? <span className={s.unavail}>unavailable</span>}</dd>
              </div>
            </dl>
            {f.summary && <p className={x.about}>{f.summary}</p>}
          </>
        )}
      </div>
    </section>
  );
}

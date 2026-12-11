/**
 * Public market explorer: search any symbol, read its detail and price history.
 *
 * Public scope (plan: _architecture/requirements/public-stock-explorer.md).
 * Nothing here reads a user, a cookie, a session or the database, and nothing is
 * written anywhere. Every input is untrusted and validated by an allow-list
 * before it reaches the source. Every upstream field may be missing: a missing
 * number is `null`, never `0`, and an upstream failure yields a stale result,
 * never a throw — except "no such symbol", which is `null` (the route's 404).
 */
import { changePercent, round2, toScaled } from "@/app/public-quotes.usecases";
import {
  annualisedVolatility, averageVolume, maxDrawdown, periodReturns, type Drawdown, type ReturnKey,
} from "@/domain/market-stats";

/**
 * The narrow source this use case reads; implemented in `src/infra/providers.ts`
 * (`createPublicMarketSource`). Returns Yahoo's JSON untouched so the mapping is
 * testable here. Each method throws on failure; an error whose `kind` is
 * `UNKNOWN_SYMBOL` means "no such symbol".
 */
export interface PublicMarketSourcePort {
  search(query: string): Promise<unknown>;
  chart(symbol: string, range: string, interval: string): Promise<unknown>;
  /**
   * Yahoo v10 quoteSummary (modules summaryDetail, defaultKeyStatistics,
   * assetProfile, price) behind the cookie+crumb flow. Optional: a source
   * without it simply has no fundamentals.
   */
  quoteSummary?(symbol: string): Promise<unknown>;
}

/* ── Input validation ────────────────────────────────────────────── */

/**
 * Yahoo-style symbols: optional leading `^` (indices), then letters, digits and
 * `. - = &` (RELIANCE.NS, BRK-B, GC=F, INR=X, M&M.NS). Upper-case only, ≤ 20.
 */
const SYMBOL_RE = /^\^?[A-Z0-9][A-Z0-9.\-=&]{0,18}$/;
export const SYMBOL_MAX = 20;

/** Trims, decodes one layer of percent-encoding if present, upper-cases. Null when not a valid symbol. */
export function normaliseSymbol(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (value.length === 0 || value.length > SYMBOL_MAX * 3) return null;
  if (value.includes("%")) {
    try {
      value = decodeURIComponent(value);
    } catch {
      return null;
    }
  }
  value = value.toUpperCase();
  return isValidSymbol(value) ? value : null;
}

export function isValidSymbol(value: unknown): value is string {
  return typeof value === "string" && value.length <= SYMBOL_MAX && SYMBOL_RE.test(value) && !value.includes("..");
}

const QUERY_RE = /^[\p{L}\p{M}\p{N} .&\-^=']{1,40}$/u;

/** A search query: 1–40 chars of letters, digits, space and `. & - ^ = '`. Null otherwise. */
export function normaliseQuery(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().replace(/\s+/g, " ");
  return QUERY_RE.test(value) ? value : null;
}

export const RANGES = ["1d", "5d", "1mo", "3mo", "6mo", "ytd", "1y", "3y", "5y", "max"] as const;
export type HistoryRange = (typeof RANGES)[number];

export const RANGE_INTERVAL: Readonly<Record<HistoryRange, string>> = {
  "1d": "5m",
  "5d": "15m",
  "1mo": "60m",
  "3mo": "1d",
  "6mo": "1d",
  ytd: "1d",
  "1y": "1d",
  "3y": "1wk",
  "5y": "1wk",
  max: "1mo",
};

/**
 * `3y` is not in Yahoo's `validRanges` (research 2026-12-12), so it is fetched
 * as `5y` and trimmed to the last three years here. Every other range is sent as is.
 */
const UPSTREAM_RANGE: Readonly<Partial<Record<HistoryRange, string>>> = { "3y": "5y" };
const TRIM_YEARS: Readonly<Partial<Record<HistoryRange, number>>> = { "3y": 3 };

/** The range+interval the stats block reads (daily bars over five years). */
export const STATS_RANGE = "5y";
export const STATS_INTERVAL = "1d";

export function isRange(value: unknown): value is HistoryRange {
  return typeof value === "string" && (RANGES as readonly string[]).includes(value);
}

/* ── Contract ────────────────────────────────────────────────────── */

export interface SymbolSearchResult {
  symbol: string;
  name: string;
  exchange: string | null;
  type: string | null;
  currency: string | null;
}

export interface SymbolDetail {
  symbol: string;
  name: string;
  exchange: string | null;
  currency: string | null;
  price: number | null;
  change: number | null;
  changePct: number | null;
  prevClose: number | null;
  open: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  week52High: number | null;
  week52Low: number | null;
  volume: number | null;
  marketCap: number | null;
  asOf: string | null;
  source: string;
  stale: boolean;
}

/** One OHLCV bar. Prices rounded to 2 dp; `v` is null when the source reports none. */
export interface HistoryPoint {
  /** Epoch milliseconds. */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number | null;
}

export interface SymbolHistory {
  range: HistoryRange;
  interval: string;
  points: HistoryPoint[];
  stale: boolean;
}

export const MARKET_SOURCE = "Yahoo Finance";

export interface PublicMarketDeps {
  source: PublicMarketSourcePort;
  /** Ceiling per call on top of the provider's own timeout. */
  deadlineMs?: number;
}

/* ── Helpers ─────────────────────────────────────────────────────── */

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("deadline")), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** A finite positive number as a decimal string, else null. */
function positive(v: unknown): string | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v.toFixed(8) : null;
}

const price2 = (v: unknown): number | null => {
  const s = positive(v);
  return s === null ? null : round2(s);
};

function isUnknownSymbol(err: unknown): boolean {
  const kind = obj(err)?.kind;
  return kind === "UNKNOWN_SYMBOL";
}

const US_EXCHANGES = new Set(["NMS", "NYQ", "NGM", "NCM", "ASE", "PCX", "BTS", "NAS", "NYS", "PNK", "OQB", "OQX", "CXI", "SNP", "DJI", "NIM", "WCB"]);
const INDIAN_INDEX = /^\^(NSE|BSE|CNX|NIFTY|CRSL)/;

/** Search results carry no currency, so it is inferred conservatively; unknown stays null. */
export function inferCurrency(symbol: string, exchange: string | null): string | null {
  if (/\.(NS|BO)$/.test(symbol) || INDIAN_INDEX.test(symbol) || exchange === "NSI" || exchange === "BSE") return "INR";
  if (exchange && US_EXCHANGES.has(exchange)) return "USD";
  return null;
}

const ALLOWED_TYPES = new Set(["EQUITY", "ETF", "INDEX", "MUTUALFUND", "FUTURE"]);

/* ── Use cases ───────────────────────────────────────────────────── */

/** Maps Yahoo's search payload. Invalid symbols and unsupported types are dropped. */
export function mapSearch(payload: unknown): SymbolSearchResult[] {
  const quotes = obj(payload)?.quotes;
  if (!Array.isArray(quotes)) return [];
  const seen = new Set<string>();
  const out: SymbolSearchResult[] = [];
  for (const raw of quotes) {
    const q = obj(raw);
    const symbol = str(q?.symbol)?.toUpperCase() ?? null;
    if (!q || !symbol || !isValidSymbol(symbol) || seen.has(symbol)) continue;
    const type = str(q.quoteType)?.toUpperCase() ?? null;
    if (!type || !ALLOWED_TYPES.has(type)) continue;
    seen.add(symbol);
    const exchangeCode = str(q.exchange);
    out.push({
      symbol,
      name: str(q.longname) ?? str(q.shortname) ?? symbol,
      exchange: str(q.exchDisp) ?? exchangeCode,
      type,
      currency: inferCurrency(symbol, exchangeCode),
    });
  }
  return out.slice(0, 10);
}

export interface SymbolSearchOutcome {
  results: SymbolSearchResult[];
  /** True when the upstream failed; the empty list must not be cached. */
  failed: boolean;
}

/** Search; any upstream failure is `{results: [], failed: true}`, never a throw. Throws only for a caller bug (invalid query). */
export async function searchSymbols(deps: PublicMarketDeps, rawQuery: string): Promise<SymbolSearchOutcome> {
  const query = normaliseQuery(rawQuery);
  if (query === null) throw new Error("invalid query");
  try {
    const payload = await withDeadline(Promise.resolve().then(() => deps.source.search(query)), deps.deadlineMs ?? 5_000);
    return { results: mapSearch(payload), failed: false };
  } catch {
    return { results: [], failed: true };
  }
}

function chartResult(payload: unknown): Record<string, unknown> | null {
  const chart = obj(obj(payload)?.chart);
  if (chart && chart.error) return null;
  const result = chart?.result;
  return Array.isArray(result) ? obj(result[0]) : null;
}

function emptyDetail(symbol: string): SymbolDetail {
  return {
    symbol, name: symbol, exchange: null, currency: null, price: null, change: null, changePct: null,
    prevClose: null, open: null, dayHigh: null, dayLow: null, week52High: null, week52Low: null,
    volume: null, marketCap: null, asOf: null, source: MARKET_SOURCE, stale: true,
  };
}

/** Maps a `range=1d` chart payload to a detail; null when the payload says the symbol does not exist. */
export function mapDetail(symbol: string, payload: unknown): SymbolDetail | null {
  const result = chartResult(payload);
  if (!result) return null;
  const meta = obj(result.meta) ?? {};
  const last = positive(meta.regularMarketPrice);
  const prev = positive(meta.previousClose) ?? positive(meta.chartPreviousClose);
  const quote = obj(Array.isArray(obj(result.indicators)?.quote) ? (obj(result.indicators)!.quote as unknown[])[0] : null);
  const opens = Array.isArray(quote?.open) ? (quote!.open as unknown[]) : [];
  const firstOpen = opens.find((o) => positive(o) !== null);
  const time = meta.regularMarketTime;
  const asOf = typeof time === "number" && Number.isFinite(time) && time > 0 ? new Date(time * 1000).toISOString() : null;
  const volume = meta.regularMarketVolume;

  let change: number | null = null;
  if (last !== null && prev !== null) {
    const diff = toScaled(last) - toScaled(prev);
    const negative = diff < 0n;
    const abs = negative ? -diff : diff;
    const digits = abs.toString().padStart(9, "0");
    change = round2(`${negative ? "-" : ""}${digits.slice(0, -8)}.${digits.slice(-8)}`);
  }

  return {
    symbol,
    name: str(meta.longName) ?? str(meta.shortName) ?? symbol,
    exchange: str(meta.fullExchangeName) ?? str(meta.exchangeName),
    currency: str(meta.currency)?.toUpperCase() ?? null,
    price: last === null ? null : round2(last),
    change,
    changePct: last === null ? null : changePercent(last, prev),
    prevClose: prev === null ? null : round2(prev),
    open: price2(firstOpen),
    dayHigh: price2(meta.regularMarketDayHigh),
    dayLow: price2(meta.regularMarketDayLow),
    week52High: price2(meta.fiftyTwoWeekHigh),
    week52Low: price2(meta.fiftyTwoWeekLow),
    volume: typeof volume === "number" && Number.isFinite(volume) && volume >= 0 ? Math.round(volume) : null,
    marketCap: null,
    asOf,
    source: MARKET_SOURCE,
    stale: last === null,
  };
}

/**
 * Detail for a validated symbol. `null` = no such symbol (route 404).
 * Any other failure = a stale detail with every number null.
 */
export async function getSymbolDetail(deps: PublicMarketDeps, symbol: string): Promise<SymbolDetail | null> {
  if (!isValidSymbol(symbol)) throw new Error("invalid symbol");
  try {
    const payload = await withDeadline(
      Promise.resolve().then(() => deps.source.chart(symbol, "1d", "5m")),
      deps.deadlineMs ?? 5_000,
    );
    return mapDetail(symbol, payload);
  } catch (err) {
    return isUnknownSymbol(err) ? null : emptyDetail(symbol);
  }
}

const column = (quote: Record<string, unknown> | null, key: string): unknown[] =>
  Array.isArray(quote?.[key]) ? (quote![key] as unknown[]) : [];

/**
 * Maps a chart payload to ascending OHLCV bars. Columns are read by name (key
 * order varies upstream). A bar with any missing/invalid price is dropped
 * whole; a missing volume keeps the bar with `v: null`. High/low are widened
 * to contain open/close so a bad tick cannot draw an impossible candle.
 */
export function mapHistory(payload: unknown): HistoryPoint[] {
  const result = chartResult(payload);
  if (!result) return [];
  const ts = result.timestamp;
  const quote = obj(Array.isArray(obj(result.indicators)?.quote) ? (obj(result.indicators)!.quote as unknown[])[0] : null);
  if (!Array.isArray(ts) || !quote) return [];
  const [opens, highs, lows, closes, vols] = ["open", "high", "low", "close", "volume"].map((k) => column(quote, k));
  const byT = new Map<number, HistoryPoint>();
  for (let i = 0; i < ts.length; i += 1) {
    const t = ts[i];
    const o = price2(opens[i]);
    const h = price2(highs[i]);
    const l = price2(lows[i]);
    const c = price2(closes[i]);
    if (typeof t !== "number" || !Number.isFinite(t) || o === null || h === null || l === null || c === null) continue;
    const vRaw = vols[i];
    const v = typeof vRaw === "number" && Number.isFinite(vRaw) && vRaw >= 0 ? Math.round(vRaw) : null;
    byT.set(t * 1000, { t: t * 1000, o, h: Math.max(h, o, c), l: Math.min(l, o, c), c, v });
  }
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

/** Drops bars older than `years` before the latest bar. */
export function trimYears(points: HistoryPoint[], years: number): HistoryPoint[] {
  if (points.length === 0) return points;
  const cut = new Date(points[points.length - 1].t);
  cut.setUTCFullYear(cut.getUTCFullYear() - years);
  return points.filter((p) => p.t >= cut.getTime());
}

/** History for a validated symbol and range. Failure → empty, stale; never a throw. */
export async function getSymbolHistory(deps: PublicMarketDeps, symbol: string, range: HistoryRange): Promise<SymbolHistory> {
  if (!isValidSymbol(symbol)) throw new Error("invalid symbol");
  if (!isRange(range)) throw new Error("invalid range");
  const interval = RANGE_INTERVAL[range];
  try {
    const payload = await withDeadline(
      Promise.resolve().then(() => deps.source.chart(symbol, UPSTREAM_RANGE[range] ?? range, interval)),
      deps.deadlineMs ?? 5_000,
    );
    const points = mapHistory(payload);
    const years = TRIM_YEARS[range];
    return { range, interval, points: years ? trimYears(points, years) : points, stale: false };
  } catch {
    return { range, interval, points: [], stale: true };
  }
}

/* ── Stats (from five years of daily bars) ───────────────────────── */

export interface SymbolStats {
  returns: Record<ReturnKey, number | null>;
  /** Mean daily volume over the last 50 sessions. */
  avgVolume: number | null;
  /** Annualised volatility (%) of the last 252 daily log returns. */
  volatility: number | null;
  /** Max drawdown over the five-year window. */
  maxDrawdown: Drawdown | null;
  /** Start of the window the stats cover (epoch ms), null when empty. */
  from: number | null;
  stale: boolean;
}

/** Pure: stats from ascending daily bars. */
export function computeStats(points: HistoryPoint[]): Omit<SymbolStats, "stale"> {
  const bars = points.map((p) => ({ t: p.t, c: p.c, v: p.v }));
  return {
    returns: periodReturns(bars),
    avgVolume: averageVolume(bars, 50),
    volatility: annualisedVolatility(points.map((p) => p.c), 252, 252),
    maxDrawdown: maxDrawdown(bars),
    from: points[0]?.t ?? null,
  };
}

/** Stats for a validated symbol. Failure → every value null, `stale: true`; never a throw. */
export async function getSymbolStats(deps: PublicMarketDeps, symbol: string): Promise<SymbolStats> {
  if (!isValidSymbol(symbol)) throw new Error("invalid symbol");
  try {
    const payload = await withDeadline(
      Promise.resolve().then(() => deps.source.chart(symbol, STATS_RANGE, STATS_INTERVAL)),
      deps.deadlineMs ?? 5_000,
    );
    return { ...computeStats(mapHistory(payload)), stale: false };
  } catch {
    return { ...computeStats([]), stale: true };
  }
}

/* ── Fundamentals (optional; Yahoo quoteSummary) ─────────────────── */

export interface SymbolFundamentals {
  currency: string | null;
  marketCap: number | null;
  /** Trailing P/E. */
  pe: number | null;
  /** Trailing EPS, in `currency`. */
  eps: number | null;
  /** Dividend yield in percent (0.47 means 0.47 %). */
  dividendYieldPct: number | null;
  sector: string | null;
  industry: string | null;
  /** Business summary, first ~600 characters, cut at a sentence when possible. */
  summary: string | null;
}

export interface FundamentalsOutcome {
  fundamentals: SymbolFundamentals | null;
  /** False when the upstream failed or returned nothing usable — the page shows "unavailable". */
  available: boolean;
}

/** Yahoo v10 wraps numbers as `{raw, fmt}`; plain numbers are accepted too. */
function rawNumber(v: unknown): number | null {
  const n = typeof v === "number" ? v : obj(v)?.raw;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function shortSummary(text: string | null, max = 600): string | null {
  if (!text) return null;
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const stop = cut.lastIndexOf(". ");
  return stop > max / 2 ? cut.slice(0, stop + 1) : `${cut.trimEnd()}…`;
}

/**
 * Maps a quoteSummary payload. v10 reports `dividendYield` as a fraction
 * (0.0047); it is normalised to percent. Null when the payload has no result.
 */
export function mapFundamentals(payload: unknown): SymbolFundamentals | null {
  const result = obj(obj(payload)?.quoteSummary)?.result;
  const r = Array.isArray(result) ? obj(result[0]) : null;
  if (!r) return null;
  const detail = obj(r.summaryDetail) ?? {};
  const keys = obj(r.defaultKeyStatistics) ?? {};
  const profile = obj(r.assetProfile) ?? {};
  const price = obj(r.price) ?? {};
  const mcap = rawNumber(price.marketCap) ?? rawNumber(detail.marketCap);
  const pe = rawNumber(detail.trailingPE);
  const yieldFraction = rawNumber(detail.dividendYield) ?? rawNumber(detail.trailingAnnualDividendYield);
  const out: SymbolFundamentals = {
    currency: str(price.currency)?.toUpperCase() ?? str(detail.currency)?.toUpperCase() ?? null,
    marketCap: mcap !== null && mcap > 0 ? Math.round(mcap) : null,
    pe: pe !== null && pe > 0 ? Math.round(pe * 100) / 100 : null,
    eps: (() => {
      const e = rawNumber(keys.trailingEps);
      return e === null ? null : Math.round(e * 100) / 100;
    })(),
    dividendYieldPct: yieldFraction !== null && yieldFraction >= 0 ? Math.round(yieldFraction * 10_000) / 100 : null,
    sector: str(profile.sector),
    industry: str(profile.industry),
    summary: shortSummary(str(profile.longBusinessSummary)),
  };
  const usable = Object.entries(out).some(([k, v]) => k !== "currency" && v !== null);
  return usable ? out : null;
}

/** Fundamentals for a validated symbol. Strictly optional: any failure is `{fundamentals: null, available: false}`. */
export async function getSymbolFundamentals(deps: PublicMarketDeps, symbol: string): Promise<FundamentalsOutcome> {
  if (!isValidSymbol(symbol)) throw new Error("invalid symbol");
  const load = deps.source.quoteSummary;
  if (!load) return { fundamentals: null, available: false };
  try {
    const payload = await withDeadline(
      Promise.resolve().then(() => load.call(deps.source, symbol)),
      deps.deadlineMs ?? 5_000,
    );
    const fundamentals = mapFundamentals(payload);
    return { fundamentals, available: fundamentals !== null };
  } catch {
    return { fundamentals: null, available: false };
  }
}

/* ── USD → INR display conversion ────────────────────────────────── */

/**
 * `usd × rate`, rounded half-up to paise, in integer arithmetic so large values
 * (market caps) do not pick up float noise. Inputs are rounded to 4 dp first.
 * Null when either input is missing.
 */
export function usdToInr(usd: number | null, rate: number | null): number | null {
  if (usd === null || rate === null || !Number.isFinite(usd) || !Number.isFinite(rate) || rate <= 0) return null;
  const negative = usd < 0;
  const a = BigInt(Math.round(Math.abs(usd) * 10_000));
  const b = BigInt(Math.round(rate * 10_000));
  // a·b has 8 dp; to paise = divide by 10^6 with half-up rounding.
  const paise = (a * b + 500_000n) / 1_000_000n;
  const value = Number(paise) / 100;
  return negative ? -value : value;
}

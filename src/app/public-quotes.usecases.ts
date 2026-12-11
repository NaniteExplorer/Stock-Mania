/**
 * Public landing-page quotes: indices, stocks, Nifty sectors and commodities.
 *
 * Display only. Nothing here reads a user, a cookie or the database, and nothing
 * here writes to the ledger or the price store (MEMORY: market data is prices
 * only; these quotes are not even that — they are decoration for `/`).
 *
 * Every source is independent: one failed or timed-out symbol yields
 * `price: null, stale: true` for that row and never a zero, never a thrown
 * response. Arithmetic is fixed-point `bigint`, rounded half-up to 2dp once.
 */
/**
 * The narrow source this use case reads; implemented in `src/infra/providers.ts`
 * (`createPublicQuoteSource`). Prices are decimal strings so nothing passes through
 * a float before the conversion arithmetic. Each method throws on failure.
 */
export interface PublicQuoteSnapshot {
  readonly last: string;
  readonly previousClose: string | null;
  readonly asOf: Date;
  /** Intraday closes, oldest first, as decimal strings. Optional: omitted when the feed has none. */
  readonly spark?: readonly string[];
}

export interface PublicQuoteSourcePort {
  yahoo(symbol: string, currency: "INR" | "USD"): Promise<PublicQuoteSnapshot>;
  ibjaPerGram(): Promise<{ readonly gold: string | null; readonly silver: string | null; readonly asOf: Date }>;
}

export type QuoteCurrency = "INR" | "USD";

export interface PublicQuote {
  code: string;
  name: string;
  price: number | null;
  changePct: number | null;
  currency: QuoteCurrency;
  source: string;
  asOf: string | null;
  stale: boolean;
  /** ≤ SPARK_MAX intraday closes (2dp), oldest first. Absent when unavailable — never zero-filled. */
  spark?: number[];
}

export interface PublicCommodityQuote extends PublicQuote {
  unit: string;
  inr: number | null;
  inrUnit: "10g" | "kg" | null;
  inrBasis: "IBJA" | "converted" | null;
}

export interface PublicQuotesResponse {
  asOf: string;
  fx: { usdInr: number | null; source: string; asOf: string | null; stale: boolean };
  indices: PublicQuote[];
  stocks: { IN: PublicQuote[]; US: PublicQuote[] };
  sectors: PublicQuote[];
  commodities: PublicCommodityQuote[];
}

interface Spec { code: string; name: string; symbol: string; currency: QuoteCurrency }

const YAHOO = "Yahoo Finance";
const IBJA = "IBJA";

export const PUBLIC_INDICES: readonly Spec[] = [
  { code: "NIFTY 50", name: "Nifty 50", symbol: "^NSEI", currency: "INR" },
  { code: "SENSEX", name: "BSE Sensex", symbol: "^BSESN", currency: "INR" },
  { code: "BANK NIFTY", name: "Nifty Bank", symbol: "^NSEBANK", currency: "INR" },
  { code: "NASDAQ 100", name: "Nasdaq 100", symbol: "^NDX", currency: "USD" },
  { code: "S&P 500", name: "S&P 500", symbol: "^GSPC", currency: "USD" },
];

export const PUBLIC_STOCKS_IN: readonly Spec[] = [
  { code: "RELIANCE", name: "Reliance Industries", symbol: "RELIANCE.NS", currency: "INR" },
  { code: "TCS", name: "Tata Consultancy Services", symbol: "TCS.NS", currency: "INR" },
  { code: "HDFCBANK", name: "HDFC Bank", symbol: "HDFCBANK.NS", currency: "INR" },
  { code: "INFY", name: "Infosys", symbol: "INFY.NS", currency: "INR" },
  { code: "ICICIBANK", name: "ICICI Bank", symbol: "ICICIBANK.NS", currency: "INR" },
  { code: "BHARTIARTL", name: "Bharti Airtel", symbol: "BHARTIARTL.NS", currency: "INR" },
];

export const PUBLIC_STOCKS_US: readonly Spec[] = [
  { code: "AAPL", name: "Apple", symbol: "AAPL", currency: "USD" },
  { code: "NVDA", name: "NVIDIA", symbol: "NVDA", currency: "USD" },
  { code: "MSFT", name: "Microsoft", symbol: "MSFT", currency: "USD" },
  { code: "AMZN", name: "Amazon", symbol: "AMZN", currency: "USD" },
  { code: "GOOGL", name: "Alphabet", symbol: "GOOGL", currency: "USD" },
  { code: "TSLA", name: "Tesla", symbol: "TSLA", currency: "USD" },
];

export const PUBLIC_SECTORS: readonly Spec[] = [
  { code: "IT", name: "Nifty IT", symbol: "^CNXIT", currency: "INR" },
  { code: "BANK", name: "Nifty Bank", symbol: "^NSEBANK", currency: "INR" },
  { code: "AUTO", name: "Nifty Auto", symbol: "^CNXAUTO", currency: "INR" },
  { code: "PHARMA", name: "Nifty Pharma", symbol: "^CNXPHARMA", currency: "INR" },
  { code: "FMCG", name: "Nifty FMCG", symbol: "^CNXFMCG", currency: "INR" },
  { code: "METAL", name: "Nifty Metal", symbol: "^CNXMETAL", currency: "INR" },
  { code: "ENERGY", name: "Nifty Energy", symbol: "^CNXENERGY", currency: "INR" },
  { code: "REALTY", name: "Nifty Realty", symbol: "^CNXREALTY", currency: "INR" },
  { code: "MEDIA", name: "Nifty Media", symbol: "^CNXMEDIA", currency: "INR" },
  { code: "PSU BANK", name: "Nifty PSU Bank", symbol: "^CNXPSUBANK", currency: "INR" },
  { code: "INFRA", name: "Nifty Infrastructure", symbol: "^CNXINFRA", currency: "INR" },
  { code: "FIN SVC", name: "Nifty Financial Services", symbol: "NIFTY_FIN_SERVICE.NS", currency: "INR" },
];

export const PUBLIC_COMMODITIES: readonly (Spec & { unit: string; inrUnit: "10g" | "kg" | null })[] = [
  { code: "GOLD", name: "Gold", symbol: "GC=F", currency: "USD", unit: "oz", inrUnit: "10g" },
  { code: "SILVER", name: "Silver", symbol: "SI=F", currency: "USD", unit: "oz", inrUnit: "kg" },
  { code: "WTI", name: "WTI crude", symbol: "CL=F", currency: "USD", unit: "bbl", inrUnit: null },
  { code: "BRENT", name: "Brent crude", symbol: "BZ=F", currency: "USD", unit: "bbl", inrUnit: null },
  { code: "NATGAS", name: "Natural gas", symbol: "NG=F", currency: "USD", unit: "MMBtu", inrUnit: null },
  { code: "COPPER", name: "Copper", symbol: "HG=F", currency: "USD", unit: "lb", inrUnit: null },
];

export const USD_INR_SYMBOL = "INR=X";

/* ── Fixed-point decimal (scale 1e8) ─────────────────────────────── */

const SCALE = 8;
const ONE = 10n ** BigInt(SCALE);

/** Parses a plain decimal string ("2650.5", "83.12345678") to scale-8 bigint. */
export function toScaled(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) throw new Error(`Not a decimal: ${value}`);
  const frac = (match[3] ?? "").padEnd(SCALE + 1, "0");
  let scaled = BigInt(match[2]) * ONE + BigInt(frac.slice(0, SCALE));
  if (Number(frac[SCALE]) >= 5) scaled += 1n; // half-up on the 9th digit
  return match[1] === "-" ? -scaled : scaled;
}

/** Rounds `numerator / denominator` half-up (away from zero) to an integer. */
function divRound(numerator: bigint, denominator: bigint): bigint {
  const negative = (numerator < 0n) !== (denominator < 0n);
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const q = (n * 2n + d) / (2n * d);
  return negative ? -q : q;
}

/** A scale-8 value as a number rounded to 2dp. */
function scaledTo2dp(scaled: bigint): number {
  return Number(divRound(scaled, 10n ** BigInt(SCALE - 2))) / 100;
}

/** Display price at 2dp. */
export function round2(value: string): number {
  return scaledTo2dp(toScaled(value));
}

/** ((last − prev) / prev) × 100, at 2dp. */
export function changePercent(last: string, previous: string | null): number | null {
  if (previous === null) return null;
  const prev = toScaled(previous);
  if (prev <= 0n) return null;
  // percent × 100 (i.e. 2dp) = (last − prev) × 10000 / prev
  return Number(divRound((toScaled(last) - prev) * 10_000n, prev)) / 100;
}

const TROY_OUNCE_GRAMS = 311_035n; // 31.1035 at scale 4
const OUNCES_PER_KG = 321_507n; // 32.1507 at scale 4

/** ₹ per 10g = USD/oz × USD/INR ÷ 31.1035 × 10, at 2dp. */
export function goldInrPer10g(usdPerOz: string, usdInr: string): number {
  // scale-8 × scale-8 = scale-16; × 10 × 1e4 / 311035 keeps scale-16.
  const scaled16 = divRound(toScaled(usdPerOz) * toScaled(usdInr) * 10n * 10_000n, TROY_OUNCE_GRAMS);
  return Number(divRound(scaled16, 10n ** 14n)) / 100;
}

/** ₹ per kg = USD/oz × USD/INR × 32.1507, at 2dp. */
export function silverInrPerKg(usdPerOz: string, usdInr: string): number {
  // scale-16 × scale-4 = scale-20 → 2dp divides by 1e18.
  return Number(divRound(toScaled(usdPerOz) * toScaled(usdInr) * OUNCES_PER_KG, 10n ** 18n)) / 100;
}

/** IBJA's per-gram rate times grams, at 2dp. */
export function perGramTimes(perGram: string, grams: bigint): number {
  return scaledTo2dp(toScaled(perGram) * grams);
}

/* ── Use case ────────────────────────────────────────────────────── */

export interface PublicQuotesDeps {
  source: PublicQuoteSourcePort;
  now?: () => number;
  /** Per-source ceiling on top of the provider's own timeout. */
  deadlineMs?: number;
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("deadline")), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export const SPARK_MAX = 40;

/**
 * Intraday closes → at most SPARK_MAX display points (even stride, last point kept).
 * Any malformed or non-positive point is dropped; fewer than two usable points means
 * no sparkline at all (undefined), so the UI never draws a flat fake line.
 */
export function toSpark(raw: readonly string[] | undefined): number[] | undefined {
  if (!raw) return undefined;
  const points: number[] = [];
  for (const value of raw) {
    try {
      const scaled = toScaled(value);
      if (scaled > 0n) points.push(scaledTo2dp(scaled));
    } catch {
      /* skip malformed point */
    }
  }
  if (points.length < 2) return undefined;
  if (points.length <= SPARK_MAX) return points;
  const out: number[] = [];
  const step = (points.length - 1) / (SPARK_MAX - 1);
  for (let i = 0; i < SPARK_MAX; i++) out.push(points[Math.round(i * step)]);
  return out;
}

function toQuote(spec: Spec, snap: PublicQuoteSnapshot | null): PublicQuote {
  if (!snap) {
    return { code: spec.code, name: spec.name, price: null, changePct: null, currency: spec.currency, source: YAHOO, asOf: null, stale: true };
  }
  const quote: PublicQuote = {
    code: spec.code,
    name: spec.name,
    price: round2(snap.last),
    changePct: changePercent(snap.last, snap.previousClose),
    currency: spec.currency,
    source: YAHOO,
    asOf: snap.asOf.toISOString(),
    stale: false,
  };
  const spark = toSpark(snap.spark);
  if (spark) quote.spark = spark;
  return quote;
}

export async function getPublicQuotes(deps: PublicQuotesDeps): Promise<PublicQuotesResponse> {
  const now = deps.now ?? Date.now;
  const deadline = deps.deadlineMs ?? 6_000;

  // One request per distinct symbol (^NSEBANK is both an index and a sector).
  const yahooCache = new Map<string, Promise<PublicQuoteSnapshot | null>>();
  const snap = (symbol: string, currency: QuoteCurrency) => {
    let pending = yahooCache.get(symbol);
    if (!pending) {
      pending = withDeadline(Promise.resolve().then(() => deps.source.yahoo(symbol, currency)), deadline).catch(() => null);
      yahooCache.set(symbol, pending);
    }
    return pending;
  };
  const ibjaPending = withDeadline(Promise.resolve().then(() => deps.source.ibjaPerGram()), deadline).catch(() => null);

  const quotesFor = (specs: readonly Spec[]) =>
    Promise.all(specs.map(async (spec) => toQuote(spec, await snap(spec.symbol, spec.currency))));

  const [fxSnap, indices, stocksIn, stocksUs, sectors, commoditySnaps, ibja] = await Promise.all([
    snap(USD_INR_SYMBOL, "INR"),
    quotesFor(PUBLIC_INDICES),
    quotesFor(PUBLIC_STOCKS_IN),
    quotesFor(PUBLIC_STOCKS_US),
    quotesFor(PUBLIC_SECTORS),
    Promise.all(PUBLIC_COMMODITIES.map((spec) => snap(spec.symbol, spec.currency))),
    ibjaPending,
  ]);

  const commodities = PUBLIC_COMMODITIES.map((spec, i): PublicCommodityQuote => {
    const usd = commoditySnaps[i];
    const base = { ...toQuote(spec, usd), unit: spec.unit };
    if (spec.inrUnit === null) return { ...base, inr: null, inrUnit: null, inrBasis: null };

    const perGram = spec.code === "GOLD" ? ibja?.gold : ibja?.silver;
    if (perGram) {
      return { ...base, inr: perGramTimes(perGram, spec.inrUnit === "10g" ? 10n : 1000n), inrUnit: spec.inrUnit, inrBasis: "IBJA" };
    }
    if (usd && fxSnap) {
      const inr = spec.inrUnit === "10g" ? goldInrPer10g(usd.last, fxSnap.last) : silverInrPerKg(usd.last, fxSnap.last);
      return { ...base, inr, inrUnit: spec.inrUnit, inrBasis: "converted" };
    }
    return { ...base, inr: null, inrUnit: spec.inrUnit, inrBasis: null };
  });

  return {
    asOf: new Date(now()).toISOString(),
    fx: {
      usdInr: fxSnap ? round2(fxSnap.last) : null,
      source: YAHOO,
      asOf: fxSnap ? fxSnap.asOf.toISOString() : null,
      stale: fxSnap === null,
    },
    indices,
    stocks: { IN: stocksIn, US: stocksUs },
    sectors,
    commodities,
  };
}

/** Exported for the IBJA source label in the UI, if it wants one. */
export const PUBLIC_QUOTE_SOURCES = { yahoo: YAHOO, ibja: IBJA } as const;

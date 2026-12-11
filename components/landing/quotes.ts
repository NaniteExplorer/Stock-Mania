/**
 * Public quotes contract (GET /api/public/quotes) and the pure formatters the
 * landing page uses to show it. No React, no CSS — kept pure so it is testable
 * by the plain-node spec runner (tests/landing-quotes.spec.ts).
 *
 * Rules (plan: _architecture/requirements/landing-cred-markets.md):
 * - a missing price is "unavailable", never 0;
 * - ₹ uses Indian grouping (en-IN), $ uses en-US;
 * - every time is shown in Asia/Kolkata as "HH:MM IST";
 * - direction is carried by ▲/▼ text as well as colour.
 */

import {
  PUBLIC_COMMODITIES,
  PUBLIC_INDICES,
  PUBLIC_SECTORS,
  PUBLIC_STOCKS_IN,
  PUBLIC_STOCKS_US,
} from "@/app/public-quotes.usecases";

export type Currency = "INR" | "USD";

export interface Quote {
  code: string;
  name: string;
  price: number | null;
  changePct: number | null;
  currency: Currency;
  source: string;
  asOf: string | null;
  stale: boolean;
  /** Intraday closes, oldest first; absent when the feed had none. */
  spark?: number[];
}

export interface CommodityQuote extends Quote {
  unit: string;
  inr: number | null;
  inrUnit: "10g" | "kg" | null;
  inrBasis: "IBJA" | "converted" | null;
}

export interface PublicQuotes {
  asOf: string;
  fx: { usdInr: number | null; source: string; asOf: string | null; stale: boolean };
  indices: Quote[];
  stocks: { IN: Quote[]; US: Quote[] };
  sectors: Quote[];
  commodities: CommodityQuote[];
}

export const UNAVAILABLE = "unavailable";

const inrFmt = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usdFmt = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const timeFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const usable = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n);

/** Plain grouped number, no symbol. Null/NaN → "unavailable". */
export function formatNumber(value: number | null, currency: Currency): string {
  if (!usable(value)) return UNAVAILABLE;
  return (currency === "INR" ? inrFmt : usdFmt).format(value);
}

/** Number with its currency symbol: ₹1,23,456.00 or $1,234.00. */
export function formatPrice(value: number | null, currency: Currency): string {
  if (!usable(value)) return UNAVAILABLE;
  return `${currency === "INR" ? "₹" : "$"}${formatNumber(value, currency)}`;
}

export type Direction = "up" | "down" | "flat" | "none";

export function direction(changePct: number | null): Direction {
  if (!usable(changePct)) return "none";
  if (changePct > 0) return "up";
  if (changePct < 0) return "down";
  return "flat";
}

/** "▲ 0.62%", "▼ 0.34%", "0.00%", or "unavailable". */
export function formatChange(changePct: number | null): string {
  const dir = direction(changePct);
  if (dir === "none") return UNAVAILABLE;
  const abs = Math.abs(changePct as number).toFixed(2);
  if (dir === "up") return `▲ ${abs}%`;
  if (dir === "down") return `▼ ${abs}%`;
  return `${abs}%`;
}

/** Spoken form for screen readers: "up 0.62 percent". */
export function changeLabel(changePct: number | null): string {
  const dir = direction(changePct);
  if (dir === "none") return "change unavailable";
  const abs = Math.abs(changePct as number).toFixed(2);
  return dir === "flat" ? "unchanged" : `${dir} ${abs} percent`;
}

/** "14:05 IST" in Asia/Kolkata; null/invalid → null. */
export function formatIstTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${timeFmt.format(d)} IST`;
}

/** "as of 14:05 IST" or "time unavailable". */
export function asOfLabel(iso: string | null | undefined): string {
  const t = formatIstTime(iso);
  return t ? `as of ${t}` : "time unavailable";
}

/** Rupee line under a commodity: "≈ ₹1,11,234.00 /10g · IBJA" — null when not shown. */
export function commodityInrLine(q: CommodityQuote): string | null {
  if (!usable(q.inr) || !q.inrUnit) return null;
  const basis = q.inrBasis === "IBJA" ? "IBJA" : "converted, not MCX";
  return `≈ ${formatPrice(q.inr, "INR")} /${q.inrUnit} · ${basis}`;
}

/** Sector heat tile background alpha (0.08 … 0.63), from the mockup's scale. */
export function heatAlpha(changePct: number | null): number {
  if (!usable(changePct)) return 0;
  return Math.min(Math.abs(changePct) / 2.5, 1) * 0.55 + 0.08;
}

/** Distinct sources across a list, for the "Source: …" line. */
export function sourcesOf(quotes: readonly Quote[]): string {
  const set = Array.from(new Set(quotes.map((q) => q.source).filter(Boolean)));
  return set.length ? set.join(", ") : UNAVAILABLE;
}

/** The four index cards, in display order. */
export const INDEX_CODES = ["NIFTY 50", "SENSEX", "BANK NIFTY", "NASDAQ 100"] as const;

export function pickIndices(indices: readonly Quote[]): Array<Quote | { code: string; missing: true }> {
  return INDEX_CODES.map(
    (code) => indices.find((q) => q.code.toUpperCase() === code) ?? { code, missing: true as const },
  );
}

/* ── Public explorer links and formatters (plan: public-stock-explorer.md) ── */

/** Landing display code → Yahoo symbol, from the same spec arrays the quotes route uses. */
const CODE_TO_SYMBOL: ReadonlyMap<string, string> = new Map(
  [...PUBLIC_INDICES, ...PUBLIC_STOCKS_IN, ...PUBLIC_STOCKS_US, ...PUBLIC_SECTORS, ...PUBLIC_COMMODITIES].map(
    (spec) => [spec.code.toUpperCase(), spec.symbol] as const,
  ),
);

export function symbolForCode(code: string): string | null {
  return CODE_TO_SYMBOL.get(code.toUpperCase()) ?? null;
}

/** `/markets/RELIANCE.NS`, `/markets/%5ENSEI`. */
export function marketHref(symbol: string): string {
  return `/markets/${encodeURIComponent(symbol)}`;
}

/** Link for a landing quote, or null when the code has no known symbol. */
export function hrefForCode(code: string): string | null {
  const symbol = symbolForCode(code);
  return symbol ? marketHref(symbol) : null;
}

const fmtCache = new Map<string, Intl.NumberFormat>();
function fmt(locale: string, opts: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}|${JSON.stringify(opts)}`;
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.NumberFormat(locale, opts);
    fmtCache.set(key, f);
  }
  return f;
}

/** en-IN for INR, en-US for everything else. */
export const localeFor = (currency: string | null): string => (currency === "INR" ? "en-IN" : "en-US");

const SYMBOLS: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£", JPY: "¥" };

/** Any-currency price at 2dp: ₹1,23,456.00, $1,234.00, "1,234.00 CHF", or "unavailable". */
export function formatMarketPrice(value: number | null, currency: string | null): string {
  if (!usable(value)) return UNAVAILABLE;
  const n = fmt(localeFor(currency), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
  if (!currency) return n;
  const sym = SYMBOLS[currency];
  return sym ? `${sym}${n}` : `${n} ${currency}`;
}

/** Signed absolute change: "+12.30", "−4.10", or "unavailable". */
export function formatSignedChange(value: number | null, currency: string | null): string {
  if (!usable(value)) return UNAVAILABLE;
  const n = fmt(localeFor(currency), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(value));
  return `${value > 0 ? "+" : value < 0 ? "−" : ""}${n}`;
}

/** Grouped integer (volume) in the currency's locale, or "unavailable". */
export function formatCount(value: number | null, currency: string | null): string {
  if (!usable(value)) return UNAVAILABLE;
  return fmt(localeFor(currency), { maximumFractionDigits: 0 }).format(value);
}

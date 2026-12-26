/**
 * Display-only formatters for the investments area.
 *
 * A trade date is a calendar date, not an instant, so it is formatted in UTC —
 * formatting it in a local zone can shift it a day. Nothing here does arithmetic.
 */
import { Currency, Money } from "@/core/money";

const DATE = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** `"2026-01-05"` → `"5 Jan 2026"`. Anything unparseable is returned as given. */
export function formatIsoDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  return DATE.format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))));
}

const MONTH = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });

/** `"2026-10"` → `"Oct 2026"`. Parsed from its parts, so no zone can shift it. Anything unparseable is returned as given. */
export function formatIsoMonth(key: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(key);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) return key;
  return MONTH.format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1)));
}

/** A decimal gram string with its unit: `"5.2500"` → `"5.25 g"`. Trims trailing zeros only. */
export function formatGrams(decimal: string): string {
  const trimmed = decimal.includes(".") ? decimal.replace(/0+$/, "").replace(/\.$/, "") : decimal;
  return `${trimmed} g`;
}

/*
 * Money display (F12). Amounts arrive as minor units or exact decimal strings;
 * they are turned into text without passing through a float and without
 * assuming two decimals — JPY has none and BHD/KWD have three.
 */

/**
 * Decimal places of a currency's minor unit. The app's `Currency` registry is
 * authoritative; a code it does not list falls back to ICU's ISO 4217 data
 * rather than to a hardcoded 2.
 */
export function currencyExponent(code: string): number {
  try {
    return Currency.of(code).exponent;
  } catch {
    try {
      return new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits ?? 2;
    } catch {
      return 2;
    }
  }
}

/** Minor units → exact major-unit text: `(123456, "INR")` → `"1234.56"`, `(1234, "JPY")` → `"1234"`. */
export function minorToDecimalText(minor: number | bigint, code: string): string {
  if (typeof minor === "number" && !Number.isSafeInteger(minor)) return "—";
  const value = BigInt(minor);
  try {
    return Money.fromMinor(value, Currency.of(code)).toDecimalString();
  } catch {
    const exponent = currencyExponent(code);
    const sign = value < 0n ? "-" : "";
    const absolute = value < 0n ? -value : value;
    if (exponent === 0) return `${sign}${absolute}`;
    const divisor = 10n ** BigInt(exponent);
    return `${sign}${absolute / divisor}.${(absolute % divisor).toString().padStart(exponent, "0")}`;
  }
}

/**
 * An exact decimal string as currency text. `Intl.NumberFormat` formats the
 * *string* exactly (no `Number()` round-trip), with at least the currency's own
 * decimals and up to `maxFractionDigits` for unit prices finer than that.
 */
export function formatDecimalCurrency(value: string, code: string, maxFractionDigits = 4): string {
  const exponent = currencyExponent(code);
  const format = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: code,
    minimumFractionDigits: exponent,
    maximumFractionDigits: Math.max(exponent, maxFractionDigits),
  });
  // ES2023 Intl accepts a numeric string and formats it without float rounding.
  return format.format(value as `${number}`);
}

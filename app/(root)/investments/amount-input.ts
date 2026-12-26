/**
 * Turning what a person typed into an exact decimal string (F33).
 *
 * People copy figures off receipts: "₹1,234.50", "1,23,456", " 12.5 ". Those
 * are all fine. "1,2,3", "12.345" for rupees, or "abc" are not, and they are
 * refused with a message rather than quietly treated as zero. No floats: the
 * result is a plain decimal string that `Money.fromRupees` / `Quantity.fromString`
 * parse exactly.
 */

export type AmountParse = { ok: true; value: string } | { ok: false; message: string };

/** Indian grouping (1,23,45,678) or Western grouping (12,345,678), whole part only. */
const GROUPED = /^(\d{1,3}(,\d{3})+|\d{1,2}(,\d{2})*,\d{3})$/;

export function parseAmountText(
  text: string,
  options: { decimals: number; label?: string } = { decimals: 2 },
): AmountParse {
  const label = options.label ?? "the amount";
  const cleaned = text.replace(/[\s\u00a0₹]/g, "").replace(/^INR/i, "");
  if (cleaned === "") return { ok: false, message: `Enter ${label}.` };

  const [whole, fraction, extra] = cleaned.split(".");
  if (extra !== undefined || whole === undefined || whole === "") {
    return { ok: false, message: `Enter ${label} as a number, like 1,234.50.` };
  }
  if (whole.includes(",") && !GROUPED.test(whole)) {
    return { ok: false, message: `The commas in ${label} are in the wrong place. Try 1,23,456.50 or 123456.50.` };
  }
  const digits = whole.replace(/,/g, "");
  if (!/^\d+$/.test(digits)) return { ok: false, message: `Enter ${label} as a number, like 1,234.50.` };
  if (fraction !== undefined) {
    if (!/^\d+$/.test(fraction)) return { ok: false, message: `Enter ${label} as a number, like 1,234.50.` };
    if (fraction.length > options.decimals) {
      return {
        ok: false,
        message:
          options.decimals === 0
            ? `Enter ${label} as a whole number.`
            : `Use at most ${options.decimals} decimal places for ${label}.`,
      };
    }
  }
  const normalisedWhole = digits.replace(/^0+(?=\d)/, "");
  return { ok: true, value: fraction ? `${normalisedWhole}.${fraction}` : normalisedWhole };
}

/** True when the decimal string is strictly greater than zero. */
export function isPositiveDecimal(value: string): boolean {
  return /[1-9]/.test(value);
}

/** Today's date in India as YYYY-MM-DD: the `max` for every trade date picker. */
export function indiaToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** A fresh client nonce for one form submission (F4). */
export function newIdempotencyKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

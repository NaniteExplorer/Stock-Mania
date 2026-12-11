/**
 * Pure calendar math for the date picker. Every date is a `YYYY-MM-DD` string;
 * arithmetic goes through `Date.UTC` / `getUTC*` only, so the local timezone of
 * the browser can never shift a day.
 */

export type Ymd = { y: number; m: number; d: number }; // m: 1..12

export const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;
export const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;
export const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] as const;

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function toIso({ y, m, d }: Ymd): string {
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
}

/** Strict `YYYY-MM-DD`; null for anything else or an impossible day. */
export function parseIso(value: string | null | undefined): Ymd | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? "");
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return { y, m, d };
}

function fromSerial(serial: number): string {
  const date = new Date(serial * 86_400_000);
  return toIso({ y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() });
}
function toSerial({ y, m, d }: Ymd): number {
  return Date.UTC(y, m - 1, d) / 86_400_000;
}

export function addDays(iso: string, n: number): string {
  const ymd = parseIso(iso);
  return ymd ? fromSerial(toSerial(ymd) + n) : iso;
}

/** Month step that clamps the day (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(iso: string, n: number): string {
  const ymd = parseIso(iso);
  if (!ymd) return iso;
  const index = ymd.y * 12 + (ymd.m - 1) + n;
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  return toIso({ y, m, d: Math.min(ymd.d, daysInMonth(y, m)) });
}

/** 0 = Sunday. */
export function weekday(iso: string): number {
  const ymd = parseIso(iso);
  return ymd ? new Date(Date.UTC(ymd.y, ymd.m - 1, ymd.d)).getUTCDay() : 0;
}

export type GridCell = { iso: string; day: number; inMonth: boolean };

/** Six Sunday-first weeks covering the month (42 cells). */
export function monthGrid(y: number, m: number): GridCell[] {
  const first = toIso({ y, m, d: 1 });
  const start = addDays(first, -weekday(first));
  return Array.from({ length: 42 }, (_, i) => {
    const iso = addDays(start, i);
    const ymd = parseIso(iso)!;
    return { iso, day: ymd.d, inMonth: ymd.m === m && ymd.y === y };
  });
}

export function isOutOfRange(iso: string, min?: string, max?: string): boolean {
  return Boolean((min && parseIso(min) && iso < min) || (max && parseIso(max) && iso > max));
}

export function clampToRange(iso: string, min?: string, max?: string): string {
  if (min && parseIso(min) && iso < min) return min;
  if (max && parseIso(max) && iso > max) return max;
  return iso;
}

/** "11 Dec 2026"; empty string for an empty/invalid value. */
export function formatDisplay(iso: string | null | undefined): string {
  const ymd = parseIso(iso);
  return ymd ? `${ymd.d} ${MONTHS[ymd.m - 1]} ${ymd.y}` : "";
}

/**
 * Typed input to ISO. Accepts dd-mm-yyyy, dd/mm/yyyy, dd.mm.yyyy (day first,
 * as in India), yyyy-mm-dd, and "11 Dec 2026" / "11 December 2026".
 * Returns "" for blank input and null for something unparseable.
 */
export function parseTyped(text: string): string | null {
  const s = text.trim();
  if (!s) return "";
  const iso = parseIso(s);
  if (iso) return toIso(iso);
  let match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (match) {
    const ymd = parseIso(toIso({ y: Number(match[3]), m: Number(match[2]), d: Number(match[1]) }));
    return ymd ? toIso(ymd) : null;
  }
  match = /^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})$/.exec(s);
  if (match) {
    const word = match[2].toLowerCase();
    const index = MONTHS_LONG.findIndex((name) => name.toLowerCase().startsWith(word) && word.length >= 3);
    if (index < 0) return null;
    const ymd = parseIso(toIso({ y: Number(match[3]), m: index + 1, d: Number(match[1]) }));
    return ymd ? toIso(ymd) : null;
  }
  return null;
}

/** New focused date for a grid key, or null when the key is not a move. */
export function keyTarget(iso: string, key: string, shiftKey = false): string | null {
  switch (key) {
    case "ArrowLeft": return addDays(iso, -1);
    case "ArrowRight": return addDays(iso, 1);
    case "ArrowUp": return addDays(iso, -7);
    case "ArrowDown": return addDays(iso, 7);
    case "PageUp": return addMonths(iso, shiftKey ? -12 : -1);
    case "PageDown": return addMonths(iso, shiftKey ? 12 : 1);
    case "Home": return addDays(iso, -weekday(iso));
    case "End": return addDays(iso, 6 - weekday(iso));
    default: return null;
  }
}

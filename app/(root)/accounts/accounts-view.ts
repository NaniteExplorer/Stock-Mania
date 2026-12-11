import type { Money } from "@/core/money";
import { formatMoney } from "@/ui/format";
import { ACCOUNT_KINDS, kindLabel, totalsByCurrency } from "./kinds";

/**
 * Pure view logic for the accounts list: grouping, subtotals, the suggested
 * account name and the human entry date. No React, so it is testable as-is.
 */

export interface KindGroup<T> {
  kind: string;
  label: string;
  rows: T[];
  /** INR subtotal first, other currencies beside it, never converted. */
  subtotal: string;
}

/** Groups rows by stored subtype in ACCOUNT_KINDS order, unknown kinds last as "Other". Row order inside a group is kept. */
export function groupByKind<T extends { subtype: string | null; balanceMoney: Money }>(
  rows: readonly T[],
): KindGroup<T>[] {
  const order: string[] = ACCOUNT_KINDS.map((kind) => kind.value);
  const buckets = new Map<string, T[]>();
  for (const row of rows) {
    const key = row.subtype && order.includes(row.subtype) ? row.subtype : "OTHER";
    const bucket = buckets.get(key) ?? [];
    bucket.push(row);
    buckets.set(key, bucket);
  }
  return [...order, "OTHER"]
    .filter((key) => buckets.has(key))
    .map((key) => {
      const groupRows = buckets.get(key)!;
      const totals = totalsByCurrency(groupRows.map((row) => row.balanceMoney));
      const hasInr = groupRows.some((row) => row.balanceMoney.currency.code === "INR");
      const parts = [...(hasInr || totals.others.length === 0 ? [totals.primary] : []), ...totals.others];
      return {
        kind: key,
        label: key === "OTHER" ? "Other" : kindLabel(key),
        rows: groupRows,
        subtotal: parts.map((money) => formatMoney(money)).join(" · "),
      };
    });
}

const KIND_WORD: Record<string, string> = {
  BANK: "Bank",
  SAVINGS: "Savings",
  WALLET: "Wallet",
  CASH: "Cash",
};

/** "HDFC" + SAVINGS → "HDFC Savings". No bank → the kind word alone. */
export function suggestAccountName(bankShortName: string | null | undefined, kind: string): string {
  const word = KIND_WORD[kind] ?? "Account";
  const bank = (bankShortName ?? "").trim();
  return bank ? `${bank} ${word}` : word;
}

const ENTRY_DATE = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  // The ISO string is already the calendar date in India; UTC only stops the
  // formatter shifting it by the machine's zone (same as loans/actions.ts).
  timeZone: "UTC",
});

/** "2026-08-29" → "29 Aug 2026"; null → null. */
export function formatEntryDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : ENTRY_DATE.format(date);
}

/** "Bank · ••1234 · 3 entries" — the parts that exist, joined. */
export function accountMeta(input: { institution: string | null; suffix: string | null; entries: number }): string {
  const parts: string[] = [];
  if (input.institution) parts.push(input.institution);
  if (input.suffix) parts.push(`••${input.suffix}`);
  parts.push(`${input.entries.toLocaleString("en-IN")} ${input.entries === 1 ? "entry" : "entries"}`);
  return parts.join(" · ");
}

/** Whether any list filter is set (drives the Clear button and the empty state). */
export function hasActiveFilters(filters: { q?: string; kind?: string; status?: string; sort?: string }): boolean {
  return Boolean((filters.q ?? "").trim() || filters.kind || filters.status || filters.sort);
}

/** First letter for the fallback tile. */
export function letterFor(name: string): string {
  return (name.trim().match(/[A-Za-z0-9]/)?.[0] ?? "•").toUpperCase();
}

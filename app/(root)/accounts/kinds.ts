import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";

/**
 * The one place the accounts surface names an account kind.
 *
 * Keyed by the stored `AccountSubtype` values, which are unchanged; only the
 * labels live here. The filter, the table and the open-account form all read
 * this map, so a kind cannot be called three different things on one page.
 */
export const ACCOUNT_KINDS = [
  { value: "BANK", label: "Bank account" },
  { value: "SAVINGS", label: "Savings account" },
  { value: "WALLET", label: "Wallet" },
  { value: "CASH", label: "Cash in hand" },
] as const;

export type AccountKindValue = (typeof ACCOUNT_KINDS)[number]["value"];

export function kindLabel(subtype: string | null | undefined): string {
  return ACCOUNT_KINDS.find((kind) => kind.value === subtype)?.label ?? "Other";
}

export function isAccountKind(value: string | undefined): value is AccountKindValue {
  return ACCOUNT_KINDS.some((kind) => kind.value === value);
}

/**
 * Balances summed per currency, the reporting currency (INR) first.
 *
 * `Money.total` refuses to mix currencies, and it should: there is no FX rate
 * here. So one open USD account must not crash the page — it gets its own line.
 */
export function totalsByCurrency(balances: readonly Money[]): { primary: Money; others: Money[] } {
  const byCode = new Map<string, Money>();
  for (const balance of balances) {
    const code = balance.currency.code;
    const current = byCode.get(code);
    byCode.set(code, current ? current.plus(balance) : balance);
  }
  const primary = byCode.get("INR") ?? Money.zero();
  byCode.delete("INR");
  const others = [...byCode.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, money]) => money);
  return { primary, others };
}

/**
 * Why an account may not be closed, or `null` when it may.
 *
 * A closed account leaves every picker, so money still sitting in it would
 * vanish from view while still counting. Move it out (or record the withdrawal)
 * first.
 */
export function closeRefusal(name: string, balance: Money): string | null {
  return balance.minor === 0n
    ? null
    : `${name} still holds a balance. Move or withdraw it so the balance is zero, then close the account.`;
}

/**
 * The "As on" date of an opening balance: optional, but when given it must be a
 * real date and not after today (India). `null` means acceptable.
 */
export function openingDateError(value: string | undefined, today: CalendarDate): string | null {
  if (!value) return null;
  let date: CalendarDate;
  try {
    date = CalendarDate.parse(value);
  } catch {
    return "Enter a real date, like 2026-04-01.";
  }
  return date.isAfter(today) ? "The date cannot be in the future." : null;
}

import { Money } from "@/core/money";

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

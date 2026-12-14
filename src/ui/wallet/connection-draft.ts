import { Currency, Money } from "@/core/money";
import { formatMoney } from "@/ui/format";

export type ConnectionDraft = Record<string, string | null>;
export type ConnectionSource = { walletAccountId: string; koshAccountId: string | null; walletBalanceExactMinor: string; currency: string };

export function initialConnections(accounts: readonly ConnectionSource[]): ConnectionDraft {
  return Object.fromEntries(accounts.map((a) => [a.walletAccountId, a.koshAccountId]));
}

/** Full replacement payload: hidden/filtered sources are never dropped. */
export function connectionPayload(accounts: readonly ConnectionSource[], draft: ConnectionDraft) {
  return accounts.map((a) => ({ walletAccountId: a.walletAccountId, koshAccountId: draft[a.walletAccountId] ?? null }));
}

/** Sum signed minor units; never offset currencies or add absolute balances. */
export function connectionTotal(accounts: readonly ConnectionSource[], draft: ConnectionDraft, destination: string, currency: string): string | null {
  const members = accounts.filter((a) => draft[a.walletAccountId] === destination);
  if (members.some((a) => a.currency !== currency)) return null;
  return members.reduce((total, a) => total + BigInt(a.walletBalanceExactMinor), 0n).toString();
}

export function exactWalletMoney(minor: string, currency: string): string {
  if (!supportedWalletCurrency(currency)) return `Unavailable (${currency}: unsupported currency)`;
  return formatMoney(Money.fromMinor(BigInt(minor), Currency.of(currency)));
}

export function supportedWalletCurrency(currency: string): boolean {
  return Currency.all().some((item) => item.code === currency);
}

export function connectionIneligibility(source: ConnectionSource & { type: string; archived: boolean }, target: { id: string; currency: string; liability: boolean; kind: string; hasTerms?: boolean }, selected: readonly (ConnectionSource & { type: string })[]): string | null {
  if (!supportedWalletCurrency(source.currency)) return "unsupported currency";
  if (source.currency !== target.currency) return "different currency";
  if (source.archived) return "archived account";
  const debtSource = /credit.?card|loan|liability|overdraft/i.test(source.type);
  // Card/loan-kind accounts may group too; only stored terms (one physical card/loan) refuse a group.
  const generalDebt = target.liability && !target.hasTerms;
  if (target.liability && !debtSource) return "choose a bank or asset destination";
  if (selected.length > 0 && (!generalDebt || !debtSource || selected.some((a) => !/credit.?card|loan|liability|overdraft/i.test(a.type)))) return "this destination accepts one account";
  return null;
}

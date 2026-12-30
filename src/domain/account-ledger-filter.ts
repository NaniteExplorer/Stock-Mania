/**
 * Filters and sorts one account's transactions for the account detail list
 * (money-pages-v3-redesign §7). Pure: the page loads the period's transactions,
 * this narrows and orders them, and the page renders. Works for any account.
 */
import { Money, type Currency } from "@/core/money";
import type { Account, AccountId } from "@/domain/accounts";
import { AccountType } from "@/domain/accounts";
import type { Transaction } from "@/domain/transactions";

export const LEDGER_DIRECTIONS = ["all", "in", "out", "transfer"] as const;
export type LedgerDirection = (typeof LEDGER_DIRECTIONS)[number];
export const LEDGER_SORTS = ["newest", "oldest", "largest", "smallest"] as const;
export type LedgerSort = (typeof LEDGER_SORTS)[number];
export const LEDGER_SOURCES = ["all", "statement", "manual"] as const;
export type LedgerSource = (typeof LEDGER_SOURCES)[number];

export interface LedgerCriteria {
  direction: LedgerDirection;
  sort: LedgerSort;
  source: LedgerSource;
  /** Counterpart category name, as shown on the rows; null for any. */
  category: string | null;
  /** Inclusive bounds on the unsigned amount, in minor units. */
  minMinor: bigint | null;
  maxMinor: bigint | null;
}

export interface LedgerFilterResult {
  transactions: Transaction[];
  /** Categories present in the period before the category filter, A–Z. */
  categories: string[];
  moneyIn: Money;
  moneyOut: Money;
}

const pick = <T extends string>(allowed: readonly T[], value: string | undefined, fallback: T): T =>
  (allowed as readonly string[]).includes(value ?? "") ? (value as T) : fallback;

/** Parses a rupee amount typed by a person into minor units; null when blank or invalid. */
function rupeesToMinor(value: string | undefined): bigint | null {
  const text = (value ?? "").replace(/[,\s₹]/gu, "");
  if (!/^\d+(\.\d{1,2})?$/u.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  return BigInt(whole) * 100n + BigInt((frac + "00").slice(0, 2));
}

export class AccountLedgerFilter {
  /** Reads criteria from query-string values; anything unknown falls back to the default. */
  criteria(query: { dir?: string; sort?: string; src?: string; cat?: string; min?: string; max?: string }): LedgerCriteria {
    return {
      direction: pick(LEDGER_DIRECTIONS, query.dir, "all"),
      sort: pick(LEDGER_SORTS, query.sort, "newest"),
      source: pick(LEDGER_SOURCES, query.src, "all"),
      category: query.cat && query.cat.trim() ? query.cat.trim() : null,
      minMinor: rupeesToMinor(query.min),
      maxMinor: rupeesToMinor(query.max),
    };
  }

  apply(
    transactions: readonly Transaction[],
    accountId: AccountId,
    currency: Currency,
    byId: ReadonlyMap<string, Account>,
    criteria: LedgerCriteria,
    categoryOf: (account: Account | undefined) => string,
  ): LedgerFilterResult {
    const rows = transactions.flatMap((txn) => {
      const postings = txn.postings();
      const mine = postings.find((p) => p.accountId.equals(accountId));
      if (!mine) return [];
      const other = postings.find((p) => !p.accountId.equals(accountId));
      const otherAccount = other ? byId.get(other.accountId.value) : undefined;
      const transfer =
        otherAccount !== undefined &&
        (otherAccount.type === AccountType.ASSET || otherAccount.type === AccountType.LIABILITY);
      const statement =
        txn.context.txnSource === "IMPORT" || Boolean(txn.context.importBatchId || txn.context.fingerprint || txn.context.externalId);
      return [{ txn, amount: mine.amount.abs(), incoming: mine.isDebit, transfer, statement, category: categoryOf(otherAccount) }];
    });

    const base = rows.filter((r) => {
      if (criteria.direction === "in" && (!r.incoming || r.transfer)) return false;
      if (criteria.direction === "out" && (r.incoming || r.transfer)) return false;
      if (criteria.direction === "transfer" && !r.transfer) return false;
      if (criteria.source === "statement" && !r.statement) return false;
      if (criteria.source === "manual" && r.statement) return false;
      if (criteria.minMinor !== null && r.amount.minor < criteria.minMinor) return false;
      if (criteria.maxMinor !== null && r.amount.minor > criteria.maxMinor) return false;
      return true;
    });
    const categories = [...new Set(base.map((r) => r.category))].sort((a, b) => a.localeCompare(b));
    const kept = criteria.category ? base.filter((r) => r.category === criteria.category) : base;

    const byDate = (a: (typeof kept)[number], b: (typeof kept)[number]) => a.txn.txnDate.toISO().localeCompare(b.txn.txnDate.toISO());
    const byAmount = (a: (typeof kept)[number], b: (typeof kept)[number]) =>
      a.amount.minor < b.amount.minor ? -1 : a.amount.minor > b.amount.minor ? 1 : 0;
    const sorted = [...kept];
    if (criteria.sort === "oldest") sorted.sort(byDate);
    else if (criteria.sort === "largest") sorted.sort((a, b) => byAmount(b, a) || byDate(b, a));
    else if (criteria.sort === "smallest") sorted.sort((a, b) => byAmount(a, b) || byDate(b, a));
    else sorted.sort((a, b) => byDate(b, a));

    let moneyIn = Money.zero(currency);
    let moneyOut = Money.zero(currency);
    for (const r of kept) {
      if (r.amount.currency.code !== currency.code) continue;
      if (r.incoming) moneyIn = moneyIn.plus(r.amount);
      else moneyOut = moneyOut.plus(r.amount);
    }
    return { transactions: sorted.map((r) => r.txn), categories, moneyIn, moneyOut };
  }
}

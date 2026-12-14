/**
 * Premiums already paid, read from the ledger — the Wallet link.
 *
 * The owner logs premium payments in the Wallet app; Wallet sync posts them as
 * ordinary expense transactions. A policy *links* to those by expense account and
 * an optional keyword. This module only attributes existing expense legs to
 * policies. It posts nothing, creates no asset, and never feeds net worth:
 * **a premium is spending, and cover is not something you own** (owner, 2026-12-14).
 *
 * Attribution is deterministic and exclusive — one leg counts for one policy:
 *  1. only links on the leg's own account are candidates;
 *  2. a link whose keyword appears in the description beats a keyword-less link,
 *     and a longer keyword beats a shorter one ("star health family" over "star");
 *  3. otherwise the earlier link (`order`) wins.
 * A link whose keyword is set but absent from the description never claims the leg.
 */
import { Money, type Currency } from "@/core/money";
import type { UserId } from "@/core/kernel";
import type { CalendarDate } from "@/core/time";

/** Read-only port over the ledger. Owner-scoped; live rows only. */
export interface PremiumLedgerReader {
  /** The owner's expense accounts a premium can be linked to. */
  expenseAccounts(userId: UserId): Promise<readonly { readonly id: string; readonly name: string }[]>;
  /** Live legs on the given expense accounts: DEBIT as spend (+), CREDIT as refund (−). */
  expenseLegs(userId: UserId, accountIds: readonly string[]): Promise<readonly ExpenseLeg[]>;
}

export interface PremiumLink {
  readonly policyId: string;
  readonly accountId: string;
  /** Matched case-insensitively inside the transaction description. Null claims every leg on the account. */
  readonly keyword: string | null;
  readonly currency: Currency;
  /** Tie-break: lower wins (list order: cover start, then id). */
  readonly order: number;
}

/** One live leg on an expense account. Spend is positive; a refund is negative. */
export interface ExpenseLeg {
  readonly postingId: string;
  readonly accountId: string;
  readonly on: CalendarDate;
  readonly description: string;
  readonly amount: Money;
}

export interface PremiumsPaid {
  readonly policyId: string;
  /** Net of refunds. Zero only when there are payments that net to zero; see `count`. */
  readonly total: Money;
  readonly count: number;
  readonly lastPaidOn: CalendarDate | null;
  /** Legs on the linked account in another currency: shown as a note, never converted. */
  readonly skippedOtherCurrency: number;
  readonly payments: readonly ExpenseLeg[];
}

function keywordOf(link: PremiumLink): string | null {
  const k = link.keyword?.trim().toLowerCase();
  return k ? k : null;
}

function claimant(leg: ExpenseLeg, links: readonly PremiumLink[]): PremiumLink | null {
  const text = leg.description.toLowerCase();
  let best: { link: PremiumLink; score: number } | null = null;
  for (const link of links) {
    if (link.accountId !== leg.accountId) continue;
    const keyword = keywordOf(link);
    if (keyword !== null && !text.includes(keyword)) continue;
    const score = keyword === null ? 0 : 1 + keyword.length;
    if (best === null || score > best.score || (score === best.score && link.order < best.link.order)) best = { link, score };
  }
  return best?.link ?? null;
}

export function premiumsPaid(links: readonly PremiumLink[], legs: readonly ExpenseLeg[]): Map<string, PremiumsPaid> {
  const out = new Map<string, { total: Money; payments: ExpenseLeg[]; skipped: number; last: CalendarDate | null }>();
  for (const link of links) {
    if (!out.has(link.policyId)) out.set(link.policyId, { total: Money.zero(link.currency), payments: [], skipped: 0, last: null });
  }
  for (const leg of legs) {
    const link = claimant(leg, links);
    if (link === null) continue;
    const acc = out.get(link.policyId)!;
    if (!leg.amount.currency.equals(link.currency)) { acc.skipped += 1; continue; }
    acc.total = acc.total.plus(leg.amount);
    acc.payments.push(leg);
    if (leg.amount.isPositive && (acc.last === null || leg.on.isAfter(acc.last))) acc.last = leg.on;
  }
  const result = new Map<string, PremiumsPaid>();
  for (const [policyId, acc] of out) {
    const payments = [...acc.payments].sort((a, b) => b.on.compareTo(a.on) || a.postingId.localeCompare(b.postingId));
    result.set(policyId, { policyId, total: acc.total, count: payments.filter((leg) => leg.amount.isPositive).length, lastPaidOn: acc.last, skippedOtherCurrency: acc.skipped, payments });
  }
  return result;
}

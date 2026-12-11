import { Currency, Money } from "@/core/money";
import type { AccountId } from "@/domain/accounts";
import type { Transaction } from "@/domain/transactions";

/**
 * Money in and money out of one account over the transactions given.
 *
 * Only this account's own postings count, so activity on any other account
 * cannot move these figures. A debit to the account is money arriving (for a
 * liability, debt being paid down); a credit is money leaving. Postings in a
 * currency other than the account's are skipped rather than mixed.
 */
export function accountMonthFlows(
  transactions: readonly Transaction[],
  accountId: AccountId,
  currency: Currency,
): { moneyIn: Money; moneyOut: Money } {
  let moneyIn = Money.zero(currency);
  let moneyOut = Money.zero(currency);
  for (const txn of transactions) {
    for (const posting of txn.postings()) {
      if (!posting.accountId.equals(accountId)) continue;
      if (posting.currency.code !== currency.code) continue;
      if (posting.isDebit) moneyIn = moneyIn.plus(posting.amount);
      else moneyOut = moneyOut.plus(posting.amount);
    }
  }
  return { moneyIn, moneyOut };
}


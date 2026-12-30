/**
 * F.7d — the account detail page's "Money in / Money out" are this account's
 * own postings, never the ledger-wide income/expense flows.
 */
import { Currency, Money } from "@/core/money";
import { AccountId } from "@/domain/accounts";
import { Posting, type Transaction } from "@/domain/transactions";
import { accountMonthFlows } from "../app/(root)/accounts/[accountId]/month-flows";
import { kindLabel } from "../app/(root)/accounts/kinds";
import { AccountClosurePolicy } from "../src/domain/account-closure";
const closurePolicy = new AccountClosurePolicy();
const closeRefusal = (name: string, balance: Money) => closurePolicy.closeRefusal(name, balance);
import { check, done, section } from "./harness";

const inr = Currency.of("INR");
const rupees = (n: number) => Money.fromMinor(BigInt(n * 100), inr);
const txn = (...postings: Posting[]) => ({ postings: () => postings }) as unknown as Transaction;

const mine = AccountId.create();
const other = AccountId.create();
const income = AccountId.create();
const expense = AccountId.create();

section("flows are scoped to the one account");
const base = [
  txn(Posting.debit(mine, rupees(1000)), Posting.credit(income, rupees(1000))),
  txn(Posting.debit(expense, rupees(250)), Posting.credit(mine, rupees(250))),
];
const before = accountMonthFlows(base, mine, inr);
check("money in is this account's debits", before.moneyIn.toDecimalString(), rupees(1000).toDecimalString());
check("money out is this account's credits", before.moneyOut.toDecimalString(), rupees(250).toDecimalString());

const withOther = [
  ...base,
  txn(Posting.debit(other, rupees(9000)), Posting.credit(income, rupees(9000))),
  txn(Posting.debit(expense, rupees(700)), Posting.credit(other, rupees(700))),
];
const after = accountMonthFlows(withOther, mine, inr);
check("a second account's income does not move money in", after.moneyIn.toDecimalString(), before.moneyIn.toDecimalString());
check("a second account's spending does not move money out", after.moneyOut.toDecimalString(), before.moneyOut.toDecimalString());
const otherFlows = accountMonthFlows(withOther, other, inr);
check("the second account sees its own activity", otherFlows.moneyIn.toDecimalString(), rupees(9000).toDecimalString());

const transfer = [txn(Posting.debit(other, rupees(300)), Posting.credit(mine, rupees(300)))];
check("a transfer out counts as money out here", accountMonthFlows(transfer, mine, inr).moneyOut.toDecimalString(), rupees(300).toDecimalString());
check("empty month is zero", accountMonthFlows([], mine, inr).moneyIn.minor, 0n);

section("close refusal and shared kind labels");
check("zero balance may close", closeRefusal("HDFC", Money.zero(inr)), null);
check("nonzero balance is refused", closeRefusal("HDFC", rupees(1)) !== null, true);
check("shared label for BANK", kindLabel("BANK"), "Bank account");
check("shared label for CASH", kindLabel("CASH"), "Cash in hand");
check("unknown kind is Other", kindLabel("BANK_ACCOUNT"), "Other");

done();

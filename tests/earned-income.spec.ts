/**
 * EarnedIncomePolicy and WalletCategoryMapper (earned-income-and-wallet-reclassification.md).
 * Pure; synthetic figures only.
 */
import { Money } from "@/core/money";
import { EarnedIncomePolicy, type CategoryFlow } from "@/domain/earned-income";
import { WalletCategoryMapper } from "@/domain/wallet-category-mapper";
import { check, checkTrue, done, section } from "./harness";

const rs = (rupees: string) => Money.fromRupees(rupees);
const flow = (code: string, type: CategoryFlow["type"], rupees: string): CategoryFlow => ({ code, type, amount: rs(rupees) });

section("EarnedIncomePolicy — allow-list");
{
  const policy = new EarnedIncomePolicy();
  check("salary earned", policy.treatmentOf("Income:Salary", "INCOME"), "EARNED_INCOME");
  check("salary child earned", policy.treatmentOf("Income:Salary:Bonus", "INCOME"), "EARNED_INCOME");
  check("bonus earned", policy.treatmentOf("Income:Bonus", "INCOME"), "EARNED_INCOME");
  check("business earned", policy.treatmentOf("Income:Business", "INCOME"), "EARNED_INCOME");
  check("dividends earned", policy.treatmentOf("Income:Investing:Dividends", "INCOME"), "EARNED_INCOME");
  check("prefix is not a root (Income:SalaryX)", policy.treatmentOf("Income:SalaryX", "INCOME"), "OTHER_INCOME");
  check("rent is other income", policy.treatmentOf("Income:Rent", "INCOME"), "OTHER_INCOME");
  check("unknown income is never earned", policy.treatmentOf("Income:Lottery", "INCOME"), "OTHER_INCOME");
  check("refunds are contra-expense", policy.treatmentOf("Income:Refunds", "INCOME"), "CONTRA_EXPENSE");
  check("uncategorised in", policy.treatmentOf("Income:Uncategorized", "INCOME"), "UNCLASSIFIED_INFLOW");
  check("uncategorised out", policy.treatmentOf("Expenses:Uncategorized", "EXPENSE"), "UNCLASSIFIED_OUTFLOW");
  check("food is core", policy.treatmentOf("Expenses:Food", "EXPENSE"), "CORE_EXPENSE");
  check("asset is not a flow", policy.treatmentOf("Assets:Bank", "ASSET"), "NOT_A_FLOW");
}

section("EarnedIncomePolicy — summary");
{
  const summary = new EarnedIncomePolicy().summarise([
    flow("Income:Salary", "INCOME", "908048.00"),
    flow("Income:Investing:Dividends", "INCOME", "3635.50"),
    flow("Income:Rent", "INCOME", "1000.00"),
    flow("Income:Refunds", "INCOME", "45908.26"),
    flow("Income:Uncategorized", "INCOME", "1847489.60"),
    flow("Expenses:Food", "EXPENSE", "715189.18"),
    flow("Expenses:Uncategorized", "EXPENSE", "1909363.79"),
  ]);
  check("earned", summary.earnedIncome.toDecimalString(), "911683.50");
  check("other income", summary.otherIncome.toDecimalString(), "1000.00");
  check("refunds", summary.refunds.toDecimalString(), "45908.26");
  check("gross expenses exclude uncategorised", summary.grossExpenses.toDecimalString(), "715189.18");
  check("core = gross − refunds", summary.coreExpenses.toDecimalString(), "669280.92");
  check("unclassified in", summary.unclassifiedInflows.toDecimalString(), "1847489.60");
  check("unclassified out", summary.unclassifiedOutflows.toDecimalString(), "1909363.79");
  check("net savings", summary.netSavings.toDecimalString(), "242402.58");
  check("savings rate", summary.savingsRate?.toFixed(1), "26.6");
  check("earned lines, largest first", summary.earnedByAccount.map((l) => l.code).join(","), "Income:Salary,Income:Investing:Dividends");
  const totalIn = summary.earnedIncome.plus(summary.otherIncome).plus(summary.refunds).plus(summary.unclassifiedInflows);
  check("every income rupee lands in exactly one bucket", totalIn.toDecimalString(), "2806081.36");
}

section("EarnedIncomePolicy — nothing earned");
{
  const summary = new EarnedIncomePolicy().summarise([flow("Income:Uncategorized", "INCOME", "500.00")]);
  check("savings rate null, not 0%", summary.savingsRate, null);
  checkTrue("earned zero", summary.earnedIncome.isZero);
}

section("WalletCategoryMapper — tags");
{
  const mapper = new WalletCategoryMapper();
  const t = (narration: string) => mapper.mapNarration(narration);
  check("self move → transit", t("IMPS to self · Move within my account").targetCodes.join(), "Assets:Transfers in Transit");
  check("card payment → transit", t("Credit Card payment").treatment, "OWN_ACCOUNT_TRANSFER");
  check("savings → transit", t("RD · Savings").treatment, "OWN_ACCOUNT_TRANSFER");
  check("friend split → receivable", t("Dinner · Split/Share with friends").targetCodes.join(), "Assets:Receivables");
  check("loan → receivable", t("To Ravi · Loan").treatment, "FRIEND_RECEIVABLE");
  check("collections → receivable", t("Collections").treatment, "FRIEND_RECEIVABLE");
  check("family share → receivable", t("Rent · Share within Family").treatment, "FAMILY_PASS_THROUGH");
  check("share with papa", t("x · Share With papa").treatment, "FAMILY_PASS_THROUGH");
  check("household", t("HouseHold").treatment, "FAMILY_PASS_THROUGH");
  check("case-insensitive", t("x · move WITHIN my account").treatment, "OWN_ACCOUNT_TRANSFER");
  check("bare Income → salary", t("Income").targetCodes.join(), "Income:Salary");
  check("bonus note → bonus then salary", t("EVA Bonus FY 2025 · Income").targetCodes.join(), "Income:Bonus,Income:Salary");
  check("payout note → salary", t("EVA Arrier/Leave payouts · Income").targetCodes.join(), "Income:Salary");
  check("card payment tagged Income stays unmapped", t("MB PAYMENT #H7Z2 · Income").treatment, "UNMAPPED");
  check("refunds → Income:Refunds", t("Amazon · Refunds").targetCodes.join(), "Income:Refunds");
  checkTrue("refund is not balance-sheet", !t("Amazon · Refunds").balanceSheet);
  check("unknown tag unmapped", t("x · Others").treatment, "UNMAPPED");
  check("Dues, grants unmapped", t("Dues, grants").treatment, "UNMAPPED");
  check("plain note unmapped", t("Swiggy order").treatment, "UNMAPPED");
  check("note text after separator is the tag", mapper.parseNarration("a · b · Savings").note, "a · b");
}

done();

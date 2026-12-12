/**
 * HDFC PDF wiring: bank readers are tried before the generic text recovery, and
 * the generic path refuses a reading that dropped most of its rows.
 *
 * Every line below is invented — no real names, accounts or narrations.
 */
import { Currency } from "@/core/money";
import { __test__, readBankPdf } from "@/infra/pdf-statements";
import { StatementParseError, parseStatementRows } from "@/infra/statements";
import { check, checkTrue, done, section, throws } from "./harness";

const { toRecords, toRow, refuseIfMostlyDropped } = __test__;

const HDFC = [
  "HDFC BANK Ltd. Page No .: 1 Statement of account",
  "MR TEST CUSTOMER",
  "Account No : 00000000001234",
  "Statement From : 01/05/2026 To : 31/05/2026",
  "Date Narration Chq./Ref.No. Value Dt Withdrawal Amt. Deposit Amt. Closing Balance",
  "03/05/26 NEFT CR-TESTBANK-ALPHA 0000123456789012 03/05/26 10,000.00 10,000.00",
  "TRADERS-SALARY MAY",
  "05/05/26 UPI-SAMPLE STORE-PAY 0000512345678901 06/05/26 1,250.50 8,749.50",
  "08/05/26 UPI-SAMPLE CAFE 0000512345678902 08/05/26 249.50 8,500.00",
  "HDFC BANK LIMITED",
  "*Closing balance includes funds earmarked for hold",
  "Page No .: 2",
  "MR TEST CUSTOMER",
  "Date Narration Chq./Ref.No. Value Dt Withdrawal Amt. Deposit Amt. Closing Balance",
  "20/05/26 IMPS-TEST REFUND 0000612345678903 20/05/26 500.00 9,000.00",
  "31/05/26 INTEREST PAID TILL 31-MAY-2026 0000000000000000 31/05/26 12.34 9,012.34",
  "STATEMENT SUMMARY :-",
  "Opening Balance Dr Count Cr Count Debits Credits Closing Bal",
  "0.00 2 3 1,500.00 10,512.34 9,012.34",
  "HDFC BANK LIMITED",
];

section("bank reader wiring");
{
  const parsed = readBankPdf(HDFC, Currency.reporting);
  checkTrue("HDFC claimed by its reader", parsed !== null);
  const rows = parsed!.rows;
  check("every row read", rows.length, 5);
  check("first is a credit", rows[0]!.direction, "CREDIT");
  check("first amount", rows[0]!.amount.toDecimalString(), "10000.00");
  check("second is a debit", rows[1]!.direction, "DEBIT");
  check("second amount", rows[1]!.amount.toDecimalString(), "1250.50");
  check("refund is a credit", rows[3]!.direction, "CREDIT");
  check("last balance", rows[4]!.balanceAfter?.toDecimalString(), "9012.34");
  check("dates are day-first", rows[1]!.date.toISO(), "2026-05-05");
  check("verdict reconciled", parsed!.verdict.trust, "RECONCILED");
  check("chain checked every row", parsed!.verdict.checked, 5);
  check("closing matched", parsed!.verdict.controls.status, "MATCHED");
  check("period from", parsed!.header?.periodFrom, "2026-05-01");
  check("period to", parsed!.header?.periodTo, "2026-05-31");
  check("no machine ids", rows.every((r) => r.externalId === null), true);
  checkTrue("fingerprint set", typeof parsed!.fingerprint === "string");
  check("no problems", parsed!.problems.length, 0);
}

section("reader refusal surfaces");
throws(
  "a summary that disagrees is shown, not bypassed",
  () => readBankPdf(HDFC.map((l) => l.replace("0.00 2 3", "0.00 3 3"))),
  "debit count",
);
{
  let error: unknown = null;
  try {
    readBankPdf(HDFC.map((l) => l.replace("0.00 2 3", "0.00 3 3")));
  } catch (e) {
    error = e;
  }
  checkTrue("refusal is a StatementParseError", error instanceof StatementParseError);
}
check("unknown layout is left to the generic path", readBankPdf(["Some Other Bank", "01/01/26 X 1.00 2.00 3.00"]), null);

section("generic path drop guard");
{
  // The old failure: two-amount rows, then a summary block the last record swallows.
  const records = toRecords(HDFC);
  const rows = records.map(toRow).filter((r) => r !== null);
  checkTrue("generic recovery keeps almost nothing", rows.length <= 1);
  throws("guard refuses that reading", () => refuseIfMostlyDropped(records.length, rows.length), "only");
  refuseIfMostlyDropped(10, 10);
  refuseIfMostlyDropped(10, 5);
  refuseIfMostlyDropped(3, 0);
  checkTrue("guard is quiet for complete or tiny readings", true);
  // Sanity: the 3-amount layout the generic path does understand is untouched.
  const three = ["01/05/2026 ALPHA 0.00 100.00 100.00", "02/05/2026 BETA 40.00 0.00 60.00"];
  const kept = toRecords(three).map(toRow).filter((r) => r !== null);
  check("three-amount rows still read", kept.length, 2);
  check("and parse", parseStatementRows([["Date", "Description", "Reference", "Debit", "Credit", "Balance"], ...kept]).rows.length, 2);
}

done();

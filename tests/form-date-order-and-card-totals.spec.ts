import { Currency, Money } from "@/core/money";
import { openLoanSchema } from "../app/(root)/loans/loan-schema";
import { commitmentSchema } from "../app/(root)/commitments/commitment-schema";
import { cardTotals } from "../app/(root)/cards/card-totals";
import { check, checkTrue, done, section } from "./harness";

section("LOAN-009: first payment cannot precede disbursal");
const loan = {
  name: "Home", kind: "HOME", principal: "5000000.00", annualRate: "8.5", periods: "240",
  frequency: "MONTHLY", accrualBasis: "REDUCING_BALANCE", disbursedOn: "2026-05-10",
};
const early = openLoanSchema.safeParse({ ...loan, firstPaymentOn: "2026-05-09" });
checkTrue("refused when before disbursal", !early.success);
check("error is on firstPaymentOn", early.success ? null : early.error.issues[0]?.path.join("."), "firstPaymentOn");
checkTrue("same day accepted", openLoanSchema.safeParse({ ...loan, firstPaymentOn: "2026-05-10" }).success);
checkTrue("later accepted", openLoanSchema.safeParse({ ...loan, firstPaymentOn: "2026-06-10" }).success);
checkTrue("blank accepted", openLoanSchema.safeParse({ ...loan, firstPaymentOn: "" }).success);

section("COM-001: a commitment cannot end before it starts");
const commitment = { name: "Netflix", kind: "STREAMING", cadence: "MONTHLY", startsOn: "2026-01-15", price: "649", cancelNoticeDays: "" };
const backwards = commitmentSchema.safeParse({ ...commitment, endsOn: "2026-01-14" });
checkTrue("refused when ending first", !backwards.success);
check("error is on endsOn", backwards.success ? null : backwards.error.issues[0]?.path.join("."), "endsOn");
checkTrue("same day accepted", commitmentSchema.safeParse({ ...commitment, endsOn: "2026-01-15" }).success);
checkTrue("blank accepted", commitmentSchema.safeParse({ ...commitment, endsOn: "" }).success);

section("CARD-004/005: billed sums every card; mixed currencies give no total");
const inr = (v: string) => Money.fromRupees(v, Currency.INR);
const card = (owed: Money, due: Money, days: number) => ({ owed, statement: { totalDue: due }, daysToDue: days });
const two = cardTotals([card(inr("1000"), inr("800"), 5), card(inr("500"), inr("200"), 12)]);
checkTrue("billed is the sum of both cards", typeof two.billed === "string" && two.billed.includes("1,000"));
checkTrue("owed is the sum of both cards", typeof two.owed === "string" && two.owed.includes("1,500"));
check("soonest in days", two.dueSoonest, "5 days");
const late = cardTotals([card(inr("1"), inr("1"), -3), card(inr("1"), inr("1"), 4)]);
check("negative days read as days overdue", late.dueSoonest, "3 days overdue");
check("due today reads 0 days", cardTotals([card(inr("1"), inr("1"), 0)]).dueSoonest, "0 days");
check("overdue count", late.overdue, 1);
const usd = Money.fromRupees("10", Currency.of("USD"));
const mixed = cardTotals([card(inr("1"), inr("1"), 1), card(usd, usd, 1)]);
check("mixed currency owed is unknown", (mixed.owed as { kind?: string }).kind, "unknown");
check("mixed currency billed is unknown", (mixed.billed as { kind?: string }).kind, "unknown");

done();

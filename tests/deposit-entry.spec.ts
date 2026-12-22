/**
 * Deposit entry: tenure ↔ maturity derivation, the live preview, and the
 * add-deposit form schema (blank optional numbers, per-kind field rules,
 * funding only for a deposit opened now).
 */
import { z } from "zod";
import { CalendarDate } from "@/core/time";
import {
  describeTenure,
  maturityFromTenure,
  parseMonths,
  parseTenure,
  previewFixedDeposit,
  previewRecurringDeposit,
  tenureBetween,
} from "@/domain/deposit-entry";
import { parseDepositForm } from "../app/(root)/deposits/deposit-schema";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const on = (value: string) => CalendarDate.parse(value);
const ACCOUNT = "0b5c8a52-4f0e-4c7b-9d3a-1e2f3a4b5c6d";

section("tenure parsing");
checkDeep("3y 6m", parseTenure("3", "6", ""), { years: 3, months: 6, days: 0 });
checkDeep("days only", parseTenure("", "", "45"), { years: 0, months: 0, days: 45 });
check("all blank is not a tenure", parseTenure("", " ", ""), null);
check("zero tenure is not a tenure", parseTenure("0", "0", "0"), null);
check("negative rejected", parseTenure("-1", "", ""), null);
check("fraction rejected", parseTenure("1.5", "", ""), null);

section("tenure → maturity date");
check("3y 6m from 2026-04-01", maturityFromTenure(on("2026-04-01"), { years: 3, months: 6, days: 0 }).toISO(), "2029-10-01");
check("months then days", maturityFromTenure(on("2026-01-31"), { years: 0, months: 1, days: 10 }).toISO(), "2026-03-10");
check("444 days", maturityFromTenure(on("2026-04-01"), { years: 0, months: 0, days: 444 }).toISO(), "2027-06-19");

section("maturity date → tenure");
checkDeep("round trip 3y 6m", tenureBetween(on("2026-04-01"), on("2029-10-01")), { years: 3, months: 6, days: 0 });
checkDeep("leftover days", tenureBetween(on("2026-04-01"), on("2027-06-19")), { years: 1, months: 2, days: 18 });
checkDeep("day before month end", tenureBetween(on("2026-04-15"), on("2026-05-14")), { years: 0, months: 0, days: 29 });
check("not after opening", tenureBetween(on("2026-04-01"), on("2026-04-01")), null);
check("describe", describeTenure({ years: 1, months: 2, days: 1 }), "1 year 2 months 1 day");
for (const [opened, y, m, d] of [["2026-01-31", 0, 1, 0], ["2024-02-29", 1, 0, 0], ["2026-03-15", 2, 11, 20]] as const) {
  const start = on(opened);
  const maturity = maturityFromTenure(start, { years: y, months: m, days: d });
  const back = tenureBetween(start, maturity)!;
  check(`round trip lands on the same date from ${opened}`, maturityFromTenure(start, back).toISO(), maturity.toISO());
}

section("RD months");
check("24", parseMonths("24"), 24);
check("blank", parseMonths(""), null);
check("zero", parseMonths("0"), null);
check("over 600", parseMonths("601"), null);

section("preview uses the domain classes");
const fd = previewFixedDeposit({
  principal: "100000",
  rate: "7.1",
  openedOn: on("2026-04-01"),
  maturesOn: on("2031-04-01"),
  interestType: "COMPOUND",
  compounding: "QUARTERLY",
  payout: "CUMULATIVE",
})!;
check("FD maturity equals the deposits.spec certificate figure", fd.maturityValue.toDecimalString(), "142174.67");
check("FD interest", fd.interest.toDecimalString(), "42174.67");
const payout = previewFixedDeposit({
  principal: "100000", rate: "7.1", openedOn: on("2026-04-01"), maturesOn: on("2031-04-01"),
  interestType: "COMPOUND", compounding: "QUARTERLY", payout: "PERIODIC_PAYOUT",
})!;
check("payout FD never grows", payout.maturityValue.toDecimalString(), "100000.00");
checkTrue("payout flagged", payout.paysOut);
check("half-typed FD has no preview", previewFixedDeposit({
  principal: "1000.", rate: "7", openedOn: on("2026-04-01"), maturesOn: on("2027-04-01"),
  interestType: "COMPOUND", compounding: "QUARTERLY", payout: "CUMULATIVE",
}), null);
check("FD maturing before opening has no preview", previewFixedDeposit({
  principal: "1000", rate: "7", openedOn: on("2026-04-01"), maturesOn: on("2026-03-01"),
  interestType: "COMPOUND", compounding: "QUARTERLY", payout: "CUMULATIVE",
}), null);
const rd = previewRecurringDeposit({ instalment: "5000", rate: "6.8", months: "24", openedOn: on("2026-04-01"), compounding: "QUARTERLY" })!;
check("RD maturity date derived", rd.maturesOn.toISO(), "2028-04-01");
check("RD invested", rd.invested.toDecimalString(), "120000.00");
checkTrue("RD earns interest", rd.interest.isPositive);
check("RD without months has no preview", previewRecurringDeposit({ instalment: "5000", rate: "6.8", months: "", openedOn: on("2026-04-01"), compounding: "QUARTERLY" }), null);

section("the old coercion bug, pinned");
// What the previous schema did with an empty "months" box: "" → 0 → fails min(1).
const old = z.coerce.number().int().min(1).max(600).optional().safeParse("");
checkTrue("z.coerce.number turns '' into 0 and rejects it", !old.success);

section("form schema — fixed deposit");
const fdForm = {
  kind: "FIXED_DEPOSIT", mode: "NEW", name: "", institution: "HDFC Bank", openedOn: "2026-04-01",
  principal: "100000", rate: "7.25", term: "TENURE", tenureYears: "3", tenureMonths: "6", tenureDays: "",
  payout: "CUMULATIVE", compounding: "QUARTERLY", accrualBasis: "COMPOUND", prematurePenalty: "1",
  months: "", maturesOn: "", instalment: "", npsTier: "", fundedFromAccountId: ACCOUNT,
};
const parsedFd = parseDepositForm(fdForm);
checkTrue("FD with blank months and npsTier is accepted", parsedFd.ok);
if (parsedFd.ok) {
  check("maturity derived from tenure", parsedFd.value.maturesOn, "2029-10-01");
  check("months dropped", parsedFd.value.months, undefined);
  check("default name from bank and kind", parsedFd.value.name, "HDFC Bank FD");
  check("funding kept for a new deposit", parsedFd.value.fundedFromAccountId, ACCOUNT);
}
const existing = parseDepositForm({ ...fdForm, mode: "EXISTING" });
check("funding dropped for an existing deposit", existing.ok && existing.value.fundedFromAccountId, undefined);
const blankFunding = parseDepositForm({ ...fdForm, fundedFromAccountId: "" });
checkTrue("blank funding accepted", blankFunding.ok);
check("blank funding is undefined", blankFunding.ok && blankFunding.value.fundedFromAccountId, undefined);
const byDate = parseDepositForm({ ...fdForm, term: "DATE", tenureYears: "", tenureMonths: "", maturesOn: "2028-01-15" });
check("maturity date used as typed", byDate.ok && byDate.value.maturesOn, "2028-01-15");
const noTenure = parseDepositForm({ ...fdForm, tenureYears: "", tenureMonths: "" });
checkTrue("FD without tenure rejected", !noTenure.ok && Boolean(noTenure.fieldErrors.tenureYears));
const backwards = parseDepositForm({ ...fdForm, term: "DATE", maturesOn: "2026-03-01" });
checkTrue("FD maturing before it opens rejected", !backwards.ok && Boolean(backwards.fieldErrors.maturesOn));
const noPrincipal = parseDepositForm({ ...fdForm, principal: "" });
checkTrue("FD without principal rejected on principal", !noPrincipal.ok && Boolean(noPrincipal.fieldErrors.principal));
const badFunding = parseDepositForm({ ...fdForm, fundedFromAccountId: "not-a-uuid" });
checkTrue("bad funding id rejected", !badFunding.ok && Boolean(badFunding.fieldErrors.fundedFromAccountId));

section("form schema — other kinds");
const rdForm = parseDepositForm({ kind: "RECURRING_DEPOSIT", mode: "NEW", openedOn: "2026-04-01", instalment: "5000", months: "24", rate: "6.8", principal: "", maturesOn: "", fundedFromAccountId: ACCOUNT });
checkTrue("RD accepted", rdForm.ok);
if (rdForm.ok) {
  check("RD months is a number", rdForm.value.months, 24);
  check("RD has no maturity input", rdForm.value.maturesOn, undefined);
  check("RD payout forced cumulative", rdForm.value.payout, "CUMULATIVE");
  check("RD never carries funding (no principal to move)", rdForm.value.fundedFromAccountId, undefined);
}
const rdBlankMonths = parseDepositForm({ kind: "RECURRING_DEPOSIT", openedOn: "2026-04-01", instalment: "5000", months: "", rate: "6.8" });
checkTrue("RD blank months rejected on months, not coerced to 0", !rdBlankMonths.ok && rdBlankMonths.fieldErrors.months?.[0] === "For how many months?");
const ppf = parseDepositForm({ kind: "PPF", mode: "EXISTING", openedOn: "2020-04-01", principal: "50000", rate: "7.1", maturesOn: "2035-04-01", months: "" });
checkTrue("PPF accepted", ppf.ok);
if (ppf.ok) {
  check("PPF ignores principal", ppf.value.principal, undefined);
  // 2026-12-22: PPF takes a rate like an RD.
  check("PPF keeps its rate", ppf.value.rate, "7.1");
  check("PPF ignores maturity", ppf.value.maturesOn, undefined);
  check("PPF default name", ppf.value.name, "PPF");
}
const ppfNoRate = parseDepositForm({ kind: "PPF", mode: "EXISTING", openedOn: "2020-04-01", rate: "" });
checkTrue("PPF without a rate is refused", !ppfNoRate.ok && !!ppfNoRate.fieldErrors.rate);
const nps = parseDepositForm({ kind: "NPS", openedOn: "2022-01-10", npsTier: "TIER_II" });
check("NPS tier kept", nps.ok && nps.value.npsTier, "TIER_II");
const npsBlank = parseDepositForm({ kind: "NPS", openedOn: "2022-01-10", npsTier: "" });
check("NPS blank tier defaults to Tier I", npsBlank.ok && npsBlank.value.npsTier, "TIER_I");
const epfTier = parseDepositForm({ kind: "EPF", openedOn: "2018-07-01", npsTier: "TIER_I" });
check("EPF drops an NPS tier", epfTier.ok && epfTier.value.npsTier, undefined);
const noDate = parseDepositForm({ kind: "EPF", openedOn: "" });
checkTrue("opening date required", !noDate.ok && Boolean(noDate.fieldErrors.openedOn));

section("DUI.5 — Sync from Wallet without a SIP (PPF/EPF/NPS)");
const schemeBase = { kind: "NPS", openedOn: "2026-12-22", npsTier: "TIER_I", walletAccountId: "w-123" };
const npsSync = parseDepositForm({ ...schemeBase, schemeWalletSync: "on" });
checkTrue("NPS with the box ticked asks to link", npsSync.ok && npsSync.value.schemeWalletSync === true && npsSync.value.walletAccountId === "w-123");
const npsNoSync = parseDepositForm(schemeBase);
checkTrue("NPS without the box: no link requested", npsNoSync.ok && npsNoSync.value.schemeWalletSync === false);
const ppfSync = parseDepositForm({ kind: "PPF", mode: "EXISTING", openedOn: "2020-04-01", rate: "7.1", schemeWalletSync: "on" });
checkTrue("PPF accepts it too", ppfSync.ok && ppfSync.value.schemeWalletSync === true);
const fdSync = parseDepositForm({ ...fdForm, schemeWalletSync: "on" });
checkTrue("an FD ignores it (RD/FD keep their own rules)", fdSync.ok && fdSync.value.schemeWalletSync === false);

done();

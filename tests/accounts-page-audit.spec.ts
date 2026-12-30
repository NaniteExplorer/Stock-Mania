/**
 * Accounts page audit: shared kind labels, mixed-currency totals, the
 * nonzero-balance close guard, opening-date validation and the IST "today".
 */
import { readFileSync } from "node:fs";
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { SystemClock } from "@/core/kernel";
import {
  ACCOUNT_KINDS, isAccountKind, kindLabel, totalsByCurrency,
} from "../app/(root)/accounts/kinds";
import { AccountClosurePolicy, OpeningBalanceDatePolicy } from "../src/domain/account-closure";
const closurePolicy = new AccountClosurePolicy();
const datePolicy = new OpeningBalanceDatePolicy();
const closeRefusal = (name: string, balance: Money) => closurePolicy.closeRefusal(name, balance);
const openingDateError = (value: string, today: CalendarDate) => datePolicy.error(value, today);
import { check, checkDeep, checkTrue, done, section } from "./harness";

section("one kind map, stored values unchanged");
checkDeep("values are the stored subtypes", ACCOUNT_KINDS.map((k) => k.value), ["BANK", "SAVINGS", "WALLET", "CASH"]);
check("savings has a label", kindLabel("SAVINGS"), "Savings account");
check("unknown kind", kindLabel("BROKERAGE"), "Other");
check("isAccountKind rejects legacy filter value", isAccountKind("BANK_ACCOUNT"), false);
const page = readFileSync("app/(root)/accounts/page.tsx", "utf8");
const form = readFileSync("app/(root)/accounts/open-account-form.tsx", "utf8");
checkTrue("filter uses ACCOUNT_KINDS", page.includes("...ACCOUNT_KINDS"));
checkTrue("form uses ACCOUNT_KINDS", form.includes("options={ACCOUNT_KINDS}"));
checkTrue("no UTC today in the accounts files", !/toISOString\(\)\.slice\(0, 10\)/.test(page + readFileSync("app/(root)/accounts/actions.ts", "utf8")));
checkTrue("no per-row countPostings on the page", !page.includes("countPostings(userId"));
checkTrue("no ledger jargon on the page", !/journal postings|Equity:Opening|Phase 2/.test(page + form));

section("mixed-currency totals do not throw");
const usd = Currency.of("USD");
const totals = totalsByCurrency([Money.fromRupees("100.50"), Money.fromRupees("10", usd), Money.fromRupees("200")]);
check("INR summed", totals.primary.minor, 30050n);
check("USD kept separately", totals.others.length, 1);
check("USD amount", totals.others[0]?.minor, 1000n);
check("empty is zero INR", totalsByCurrency([]).primary.minor, 0n);

section("close guard refuses a nonzero balance");
check("zero closes", closeRefusal("HDFC", Money.zero()), null);
checkTrue("positive refused", (closeRefusal("HDFC", Money.fromRupees("1")) ?? "").includes("HDFC still holds a balance"));
checkTrue("negative refused", closeRefusal("HDFC", Money.fromRupees("-1")) !== null);
const actions = readFileSync("app/(root)/accounts/actions.ts", "utf8");
check("close and bulk close both go through the transactional lifecycle use cases", ["accountLifecycle.closure.close(", "accountLifecycle.bulkClosure.execute("].every((needle) => actions.includes(needle)), true);

section("opening balance date");
const today = CalendarDate.parse("2026-12-11");
check("blank is fine", openingDateError("", today), null);
check("today is fine", openingDateError("2026-12-11", today), null);
check("past is fine", openingDateError("2026-04-01", today), null);
check("future refused", openingDateError("2026-12-12", today), "The date cannot be in the future.");
check("garbage refused", openingDateError("not-a-date", today), "Enter a real date, like 2026-04-01.");
checkTrue("impossible date refused", openingDateError("2026-02-30", today) !== null);

section("SystemClock reporting date is IST, not UTC");
check("19:00 UTC is the next day in India", SystemClock.toReportingDate(new Date("2026-12-10T19:00:00Z")), "2026-12-11");
check("18:00 UTC is still the same day", SystemClock.toReportingDate(new Date("2026-12-10T18:00:00Z")), "2026-12-10");
check("23:59 IST", SystemClock.toReportingDate(new Date("2026-12-11T18:29:00Z")), "2026-12-11");

done();

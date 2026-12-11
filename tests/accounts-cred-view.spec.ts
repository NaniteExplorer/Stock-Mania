/**
 * Accounts redesign: grouping and subtotals, the suggested name, the human entry
 * date, the row meta line, the filter flag, and the source contracts the sheet
 * and form must keep (same action, same field names, IST default date).
 */
import { readFileSync } from "node:fs";
import { Currency, Money } from "@/core/money";
import {
  accountMeta, formatEntryDate, groupByKind, hasActiveFilters, letterFor, suggestAccountName,
} from "../app/(root)/accounts/accounts-view";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const row = (id: string, subtype: string | null, rupees: string, currency = Currency.INR) => ({
  id, subtype, balanceMoney: Money.fromRupees(rupees, currency),
});

section("grouped by kind, in ACCOUNT_KINDS order, unknown last");
const groups = groupByKind([
  row("w", "WALLET", "500"),
  row("b1", "BANK", "1000.50"),
  row("x", "BROKERAGE", "1"),
  row("b2", "BANK", "-200"),
  row("c", "CASH", "0"),
]);
checkDeep("group order", groups.map((g) => g.kind), ["BANK", "WALLET", "CASH", "OTHER"]);
checkDeep("row order kept inside a group", groups[0].rows.map((r) => r.id), ["b1", "b2"]);
check("bank subtotal", groups[0].subtotal, "₹800.50");
check("label", groups[0].label, "Bank account");
check("unknown label", groups[3].label, "Other");
check("empty input", groupByKind([]).length, 0);

section("subtotals never convert currencies");
const mixed = groupByKind([row("a", "BANK", "100"), row("u", "BANK", "10", Currency.USD)]);
checkTrue("INR and USD both shown", mixed[0].subtotal.includes("₹100.00") && mixed[0].subtotal.includes(" · "));
const usdOnly = groupByKind([row("u", "WALLET", "10", Currency.USD)]);
checkTrue("USD-only group shows no ₹0", !usdOnly[0].subtotal.includes("₹"));

section("suggested name");
check("bank + savings", suggestAccountName("HDFC", "SAVINGS"), "HDFC Savings");
check("bank + bank", suggestAccountName("SBI", "BANK"), "SBI Bank");
check("no bank", suggestAccountName("", "CASH"), "Cash");
check("whitespace bank", suggestAccountName("  ", "WALLET"), "Wallet");
check("unknown kind", suggestAccountName("Paytm", "ZZZ"), "Paytm Account");

section("entry date is the calendar date, not shifted");
check("29 Aug 2026", formatEntryDate("2026-08-29"), "29 Aug 2026");
check("1 Jan", formatEntryDate("2026-01-01"), "1 Jan 2026");
check("null", formatEntryDate(null), null);
check("garbage", formatEntryDate("nope"), null);

section("row meta");
check("full", accountMeta({ institution: "HDFC Bank", suffix: "1234", entries: 3 }), "HDFC Bank · ••1234 · 3 entries");
check("one entry", accountMeta({ institution: null, suffix: null, entries: 1 }), "1 entry");
check("grouped count", accountMeta({ institution: null, suffix: null, entries: 123456 }), "1,23,456 entries");
check("letter", letterFor(" hdfc"), "H");
check("letter fallback", letterFor("  "), "•");

section("filters");
check("none", hasActiveFilters({}), false);
check("blank search", hasActiveFilters({ q: "  " }), false);
check("status", hasActiveFilters({ status: "open" }), true);
check("sort", hasActiveFilters({ sort: "name" }), true);

section("source contracts");
const form = readFileSync("app/(root)/accounts/open-account-form.tsx", "utf8");
const sheet = readFileSync("app/(root)/accounts/add-account-sheet.tsx", "utf8");
const page = readFileSync("app/(root)/accounts/page.tsx", "utf8");
checkTrue("form posts the same action", form.includes("await openCashAccountAction(previous, formData)"));
for (const field of ["institution", "name", "subtype", "openingBalance", "openingBalanceOn", "currency", "accountNumberSuffix"]) {
  checkTrue(`field name="${field}" kept`, form.includes(`name="${field}"`));
}
checkTrue("last four pattern", form.includes('pattern="\\d{4}"'));
checkTrue("no float parse of money in the form", !/parseFloat|Number\(/.test(form));
checkTrue("sheet is a native modal dialog", sheet.includes("<dialog") && sheet.includes("showModal()"));
checkTrue("default date from IST helper", page.includes("todayInIST().toISO()"));
checkTrue("no 'postings' in visible copy", !/>\s*[A-Za-z][^<>{}=;]*\bpostings\b/i.test(page + form + sheet));

done();

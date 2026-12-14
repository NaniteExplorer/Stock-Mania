import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import {
  CATEGORIES, INSURERS, categorySpec, describeDetail, formatRegistration, insurersFor, normaliseRegistration, parseDetails,
} from "@/domain/insurance-catalog";
import { premiumsPaid, type ExpenseLeg, type PremiumLink } from "@/domain/insurance-premiums";
import { FINANCIAL_PROVIDERS } from "@/ui/providers";
import { spendSummary } from "../app/(root)/insurance/insurance-view";
import type { InsurancePolicy } from "@/domain/insurance";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const INR = Currency.of("INR");
const USD = Currency.of("USD");
const on = (iso: string) => CalendarDate.parse(iso);

section("catalogue integrity");
check("eight categories", CATEGORIES.length, 8);
checkTrue("category ids unique", new Set(CATEGORIES.map((c) => c.id)).size === CATEGORIES.length);
checkTrue("insurer ids unique", new Set(INSURERS.map((i) => i.id)).size === INSURERS.length);
checkTrue("at least 20 insurers", INSURERS.length >= 20);
for (const c of CATEGORIES) {
  checkTrue(`${c.id} field keys unique`, new Set(c.fields.map((f) => f.key)).size === c.fields.length);
  checkTrue(`${c.id} has sellers`, insurersFor(c.id).length > 0);
}
for (const insurer of INSURERS) {
  const provider = FINANCIAL_PROVIDERS.find((p) => p.id === insurer.id);
  checkTrue(`${insurer.id} has a registry mark of kind INSURER`, provider?.kind === "INSURER");
}
check("motor categories map to MOTOR", ["MOTOR_CAR", "MOTOR_BIKE", "MOTOR_SCOOTER"].map((id) => categorySpec(id as "MOTOR_CAR").kind).join(), "MOTOR,MOTOR,MOTOR");
checkTrue("term offers only life insurers", insurersFor("TERM_LIFE").every((i) => i.class === "LIFE"));
checkTrue("motor offers no life or standalone health insurer", insurersFor("MOTOR_BIKE").every((i) => i.class === "GENERAL"));
checkTrue("health offers Star Health and HDFC ERGO", ["ins-star-health", "ins-hdfc-ergo"].every((id) => insurersFor("HEALTH").some((i) => i.id === id)));

section("registration numbers");
check("state series normalised", normaliseRegistration("mh 12-ab 1234"), "MH12AB1234");
check("BH series normalised", normaliseRegistration("22 BH 1234 AA"), "22BH1234AA");
check("garbage refused", normaliseRegistration("HELLO"), null);
check("display grouping", formatRegistration("MH12AB1234"), "MH 12 AB 1234");
check("BH display grouping", formatRegistration("22BH1234AA"), "22 BH 1234 AA");

section("detail parsing");
const motor = parseDetails("MOTOR_SCOOTER", { registration: "ka05 mn 77", make: "Honda", year: "2022", ncb: "20", addOns: ["RSA", "ZERO_DEP", "RSA"], fuel: "" });
checkTrue("valid motor parses", motor.ok);
if (motor.ok) {
  checkDeep("motor details", motor.details, { registration: "KA05MN77", make: "Honda", year: 2022, ncb: "20", addOns: ["ZERO_DEP", "RSA"] });
}
const blanks = parseDetails("HEALTH", { coPay: "", members: "" });
checkTrue("blank stays absent, never zero", blanks.ok && Object.keys(blanks.details).length === 0);
const bad = parseDetails("HEALTH", { coPay: "120", members: "1.5", roomRent: "PALACE", registration: "MH12AB1234" });
checkTrue("bad health refused", !bad.ok);
if (!bad.ok) {
  checkDeep("each bad field named", Object.keys(bad.errors).sort(), ["coPay", "members", "registration", "roomRent"]);
}
checkTrue("unknown add-on refused", !parseDetails("MOTOR_CAR", { addOns: ["FREE_CAR"] }).ok);
checkTrue("duplicate scalar refused", !parseDetails("HOME", { city: ["Pune", "Goa"] }).ok);
checkTrue("overlong text refused", !parseDetails("TERM_LIFE", { nominee: "x".repeat(81) }).ok);
const ncbField = categorySpec("MOTOR_CAR").fields.find((f) => f.key === "addOns")!;
check("multi described in order", describeDetail(ncbField, ["ZERO_DEP", "RSA"]), "Zero depreciation, Roadside assistance");
const coPay = categorySpec("HEALTH").fields.find((f) => f.key === "coPay")!;
check("percent described", describeDetail(coPay, 10), "10%");

section("premium attribution from Wallet expense legs");
const leg = (id: string, account: string, date: string, description: string, rupees: string, currency = INR): ExpenseLeg =>
  ({ postingId: id, accountId: account, on: on(date), description, amount: Money.fromRupees(rupees, currency) });
const links: PremiumLink[] = [
  { policyId: "health", accountId: "exp-ins", keyword: "star", currency: INR, order: 0 },
  { policyId: "family", accountId: "exp-ins", keyword: "star health family", currency: INR, order: 1 },
  { policyId: "bike", accountId: "exp-ins", keyword: null, currency: INR, order: 2 },
  { policyId: "term", accountId: "exp-life", keyword: "lic", currency: INR, order: 3 },
];
const legs = [
  leg("1", "exp-ins", "2026-01-10", "STAR HEALTH premium", "18500"),
  leg("2", "exp-ins", "2026-02-10", "Star Health Family renewal", "24000"),
  leg("3", "exp-ins", "2026-03-01", "Digit two-wheeler", "1800"),
  leg("4", "exp-ins", "2026-03-05", "Star refund", "-500"),
  leg("5", "exp-life", "2026-04-01", "Swiggy", "300"),
  leg("6", "exp-life", "2026-04-02", "LIC premium", "12000"),
  leg("7", "exp-food", "2026-04-02", "star bazaar", "900"),
  leg("8", "exp-ins", "2026-05-02", "star usd", "10", USD),
];
const paid = premiumsPaid(links, legs);
check("longer keyword wins", paid.get("family")!.total, Money.fromRupees("24000"));
check("refund nets off the policy", paid.get("health")!.total, Money.fromRupees("18000"));
check("refund does not move last paid", paid.get("health")!.lastPaidOn, "2026-01-10");
check("keyword-less link takes only unclaimed legs", paid.get("bike")!.total, Money.fromRupees("1800"));
check("keyword link ignores non-matching legs on its account", paid.get("term")!.total, Money.fromRupees("12000"));
check("other currency is skipped, not converted", paid.get("health")!.skippedOtherCurrency, 1);
const attributed = [...paid.values()].reduce((n, p) => n + p.payments.length, 0);
check("each leg counted at most once; other accounts never claimed", attributed, 5);
check("refunds are not counted as payments", paid.get("health")!.count, paid.get("health")!.payments.length - 1);
check("policy with no payments reads zero count", premiumsPaid([{ ...links[0], accountId: "none" }], legs).get("health")!.count, 0);

section("spent on premiums: by kind, this year, FY and all time — spending only");
const fake = (id: string, kind: string, linked = true) => ({ id, kind, premiumLink: linked ? { accountId: "x", keyword: null } : null }) as unknown as InsurancePolicy;
const pols = [fake("health", "HEALTH"), fake("family", "HEALTH"), fake("bike", "MOTOR"), fake("term", "TERM_LIFE")];
const sum = spendSummary(pols, paid, on("2026-12-14"))!;
check("kinds in fixed order", sum.rows.map((r) => r.label).join(","), "Health,Term life,Motor");
checkTrue("health all time is 42,000", JSON.stringify(sum.rows[0].allTime).includes("42,000"));
checkTrue("FY 2026-27 excludes Jan–Mar", JSON.stringify(sum.rows[0].financialYear).includes("0") && !JSON.stringify(sum.rows[0].financialYear).includes("42,000"));
checkTrue("total all time is 55,800", JSON.stringify(sum.total.allTime).includes("55,800"));
check("FY label", sum.fyLabel, "FY 2026-27");
check("no linked policy → no summary", spendSummary([fake("a", "HEALTH", false)], paid, on("2026-12-14")), null);
checkTrue("unread ledger → unknown, never zero", JSON.stringify(spendSummary(pols, undefined, on("2026-12-14"))!.total.allTime).includes("could not be read"));

done();

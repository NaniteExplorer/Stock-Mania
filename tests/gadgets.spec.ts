/** Gadget lifecycle (lent-money-and-gadgets.md D-LG2/3): integer maths, bands, fund. */
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { gadgetFund, gadgetHealth, inflate, validateGadget, type Gadget } from "@/domain/gadgets";
import { check, checkTrue, done, section } from "./harness";

const rs = (r: number) => Money.fromMinor(BigInt(r) * 100n, Currency.INR);
const on = CalendarDate.parse;
const asOf = on("2026-12-27");
const g = (o: Partial<Gadget> = {}): Gadget => ({
  id: "g1", name: "Phone", category: "PHONE", purchasedOn: on("2025-12-27"), price: rs(20000), lifeMonths: 48,
  warrantyUntil: on("2026-12-31"), status: "ACTIVE", retiredOn: null, resale: null, note: null, costs: [], ...o,
});

section("Inflation");
check("12 months at 5 % = +5 %", inflate(rs(20000), 12).minor, rs(21000).minor);
check("18 months = 5 % compounded then 2.5 % linear", inflate(rs(20000), 18).minor, rs(21525).minor);
check("0 months unchanged", inflate(rs(20000), 0).minor, rs(20000).minor);

section("Health");
const h = gadgetHealth(g({ costs: [{ id: "c1", kind: "ACCESSORY", on: on("2026-01-05"), amount: rs(1000), note: null }, { id: "c2", kind: "REPAIR", on: on("2026-06-01"), amount: rs(2000), note: null }] }), asOf);
check("total cost = price + accessories + repairs", h.totalCost.minor, rs(23000).minor);
check("12 months owned", h.monthsOwned, 12);
check("cost per month", h.costPerMonth.minor, rs(23000).dividedBy(12n).minor);
check("replace-by = purchase + life", h.replaceBy.toISO(), "2029-12-27");
check("life used 25 %", h.lifeUsedPct, 25);
check("band OK", h.band, "OK");
check("replacement cost = price grown 4 years", h.replacementCost.minor, inflate(rs(20000), 48).minor);
check("set-aside = replacement ÷ 36 months left", h.setAsidePerMonth.minor, h.replacementCost.dividedBy(36n).minor);
checkTrue("in warranty", h.inWarranty);
const old = gadgetHealth(g({ purchasedOn: on("2022-01-01"), costs: [{ id: "c", kind: "REPAIR", on: on("2025-01-01"), amount: rs(15000), note: null }] }), asOf);
checkTrue("past life → DUE, due now, nothing to set aside", old.band === "DUE" && old.dueNow && old.setAsidePerMonth.isZero);
checkTrue("big repairs past half life → consider replacing", old.considerReplacing);
const sold = gadgetHealth(g({ status: "SOLD", retiredOn: on("2026-06-27"), resale: rs(8000) }), asOf);
checkTrue("sold: band OUT, no set-aside, resale reduces cost", sold.band === "OUT" && sold.setAsidePerMonth.isZero && sold.totalCost.minor === rs(12000).minor);
check("sold: months owned stop at retirement", sold.monthsOwned, 6);

section("Fund");
const f = gadgetFund([g(), g({ id: "g2", purchasedOn: on("2022-01-01") }), g({ id: "g3", status: "RETIRED", retiredOn: on("2026-01-01") }), g({ id: "g4", purchasedOn: on("2023-06-27") })], asOf);
check("only active gadgets count", f.activeCount, 3);
check("per month sums active set-asides", f.perMonth.minor, gadgetHealth(g(), asOf).setAsidePerMonth.plus(gadgetHealth(g({ purchasedOn: on("2023-06-27") }), asOf).setAsidePerMonth).minor);
check("due now holds the past-life gadget", f.dueNow.minor, inflate(rs(20000), 48).minor);
check("next 12 months holds the gadget due in 6 months", f.next12Months.minor, inflate(rs(20000), 48).minor);

section("Validation");
const bad = (o: Partial<Gadget>) => { try { validateGadget({ ...g(), ...o }, asOf); return false; } catch { return true; } };
checkTrue("future purchase refused", bad({ purchasedOn: on("2027-01-01") }));
checkTrue("zero price refused", bad({ price: rs(0) }));
checkTrue("life 0 refused", bad({ lifeMonths: 0 }));
checkTrue("retired without date refused", bad({ status: "RETIRED", retiredOn: null }));
const ok = validateGadget({ ...g(), status: "ACTIVE", retiredOn: on("2026-01-01"), resale: rs(5) }, asOf);
checkTrue("active clears retired date and resale", ok.retiredOn === null && ok.resale === null);
done();

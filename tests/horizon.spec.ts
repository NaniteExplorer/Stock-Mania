import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { defaultHorizon, worth, HorizonReallocationCalculator, type WorthItem } from "@/domain/horizon";
import { check, done, section, throws } from "./harness";

const r = (v: string) => Money.fromRupees(v);
const on = CalendarDate.parse;

section("default horizon proposals");
check("bank is SHORT", defaultHorizon({ kind: "BANK" }), "SHORT");
check("FD maturing in 6 months is SHORT", defaultHorizon({ kind: "FD", maturesOn: on("2027-06-13"), asOf: on("2026-12-13") }), "SHORT");
check("FD maturing in exactly a year is MID", defaultHorizon({ kind: "FD", maturesOn: on("2027-12-13"), asOf: on("2026-12-13") }), "MID");
check("RD with no maturity is MID", defaultHorizon({ kind: "RD", maturesOn: null, asOf: on("2026-12-13") }), "MID");
check("a market holding is MID", defaultHorizon({ kind: "MARKET" }), "MID");
check("EPF is LONG", defaultHorizon({ kind: "EPF" }), "LONG");
check("home loan marked long-term is LONG", defaultHorizon({ kind: "LIABILITY", longTerm: true }), "LONG");

section("worth = Short + Mid − near liabilities; Total = Net + Long − long liabilities (mockup figures)");
const items: WorthItem[] = [
  { side: "ASSET", horizon: "SHORT", value: r("618200") },
  { side: "ASSET", horizon: "MID", value: r("1250100") },
  { side: "ASSET", horizon: "LONG", value: r("2373200") },
  { side: "LIABILITY", horizon: "MID", value: r("120000") },
];
const w = worth(items);
check("net", w.net.minor, r("1748300").minor);
check("total", w.total.minor, r("4121500").minor);

section("liability and unclassified handling");
const w2 = worth([
  { side: "ASSET", horizon: "SHORT", value: r("1000") },
  { side: "ASSET", horizon: null, value: r("500") },
  { side: "LIABILITY", horizon: null, value: r("200") },
  { side: "LIABILITY", horizon: "LONG", value: r("300") },
  { side: "ASSET", horizon: "LONG", value: r("2000") },
]);
check("unset liability counts against Net", w2.net.minor, r("800").minor);
check("long liability only against Total", w2.total.minor, r("2500").minor);
check("unset asset excluded, reported", w2.unclassified.minor, r("500").minor);
check("unset count", w2.unclassifiedCount, 1);
check("empty list is zero", worth([]).total.isZero, true);
throws("negative value refused", () => worth([{ side: "ASSET", horizon: "SHORT", value: r("-1") }]), "negative");
const calc = new HorizonReallocationCalculator();
section("HorizonReallocationCalculator: Net and Total before/after, Money only");
{
  const base = worth(items); // net 1748300, total 4121500
  const p1 = calc.preview(base, { side: "ASSET", value: r("250000"), from: "MID", to: "LONG" });
  check("MID→LONG: net before", p1.net.before.minor, r("1748300").minor);
  check("MID→LONG: net after drops by value", p1.net.after.minor, r("1498300").minor);
  check("MID→LONG: total unchanged", p1.total.after.minor, p1.total.before.minor);
  const p2 = calc.preview(base, { side: "ASSET", value: r("250000"), from: "SHORT", to: "MID" });
  check("SHORT→MID: net unchanged", p2.net.after.minor, p2.net.before.minor);
  check("SHORT→MID: total unchanged", p2.total.after.minor, p2.total.before.minor);
  const p3 = calc.preview(base, { side: "ASSET", value: r("250000"), from: "MID", to: "SHORT" });
  check("MID→SHORT: no change", p3.net.after.minor, base.net.minor);
  const p4 = calc.preview(base, { side: "LIABILITY", value: r("120000"), from: "MID", to: "LONG" });
  check("loan MID→LONG: net rises", p4.net.after.minor, r("1868300").minor);
  check("loan MID→LONG: total unchanged", p4.total.after.minor, base.total.minor);
  const p5 = calc.preview(base, { side: "LIABILITY", value: r("120000"), from: null, to: "SHORT" });
  check("unset liability→SHORT: no change", p5.net.after.minor, base.net.minor);
  const p6 = calc.preview(base, { side: "ASSET", value: r("1000"), from: null, to: "SHORT" });
  check("unclassified asset→SHORT: net +1000", p6.net.after.minor, r("1749300").minor);
  check("unclassified asset→SHORT: total +1000", p6.total.after.minor, r("4122500").minor);
  throws("negative value refused", () => calc.preview(base, { side: "ASSET", value: r("-1"), from: "SHORT", to: "MID" }), "negative");
}

done();

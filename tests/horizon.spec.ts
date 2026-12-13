import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { defaultHorizon, worth, type WorthItem } from "@/domain/horizon";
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
done();

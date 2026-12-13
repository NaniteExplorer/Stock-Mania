import { readFileSync } from "node:fs";
import { autocalc, derivedField, touch, type AutocalcInput } from "../app/(root)/investments/new/entry-autocalc";
import { check, done, section } from "./harness";

const blank: AutocalcInput = { total: "", units: "", price: "", brokerage: "", exchangeFees: "", statutoryCharges: "", taxWithheld: "", currency: "INR" };
const at = (over: Partial<AutocalcInput>) => ({ ...blank, ...over });

section("edit order decides the derived field");
check("nothing typed → charges", derivedField([]), "charges");
check("touch moves to end", touch(["total", "units", "price"], "total").join(","), "units,price,total");
check("least recently edited is derived", derivedField(["total", "units", "price", "charges"]), "total");

section("fills the fourth (mockup: 20 units, 25,040.50 total, 40.50 charges → 1,250)");
const price = autocalc(at({ total: "25,040.50", units: "20", brokerage: "40.50" }), ["total", "units", "charges"]);
check("price derived", price.derived, "price");
check("price value", price.value, "1250");
const total = autocalc(at({ units: "20", price: "1250", brokerage: "40.50" }), ["units", "price", "charges"]);
check("total value", total.value, "25040.50");
const units = autocalc(at({ total: "5000", price: "84.5612", brokerage: "0" }), ["total", "price", "charges"]);
check("fractional MF units", units.value, "59.12877301");

section("charges derived: brokerage balances the other sub-fields");
const ch = autocalc(at({ total: "25040.50", units: "20", price: "1250", exchangeFees: "10.25", brokerage: "999" }), ["total", "units", "price"]);
check("brokerage = 40.50 − 10.25", ch.value, "30.25");
const over = autocalc(at({ total: "25040.50", units: "20", price: "1250", statutoryCharges: "50" }), ["total", "units", "price"]);
check("sub-fields exceed derived charges → warning, no figure", [over.value, over.warning !== null].join(), ",true");

section("refusals are warnings, never figures");
const bad = autocalc(at({ total: "100", units: "2", price: "60" }), ["total", "units", "price"]);
check("dont add up", bad.value, null);
check("dont add up message", bad.warning?.startsWith("Those don’t add up") ?? false, true);
const two = autocalc(at({ total: "100", units: "2" }), ["total", "units"]);
check("need three: silent", [two.value, two.warning].join(), ",");
check("zero units warns", autocalc(at({ total: "100", units: "0", brokerage: "0" }), ["total", "units", "charges"]).warning, "Units can’t be zero.");
check("garbage input not parsed", autocalc(at({ total: "abc", units: "2", price: "10" }), ["total", "units", "price"]).value, null);

section("source: form wiring");
const src = readFileSync("app/(root)/investments/new/record-investment-form.tsx", "utf8");
check("uses the model", src.includes('from "./entry-autocalc"'), true);
check("marks calculated", src.includes("· Calculated"), true);
check("server contract names kept", ["name=\"quantity\"", "name=\"unitPrice\"", "name=\"brokerage\"", "recordInvestmentEntryAction"].every((s) => src.includes(s)), true);
check("total not posted", /name="totalInvested"[^>]*\/>/.test(src), false);
check("no float math", /parseFloat|Number\(/.test(readFileSync("app/(root)/investments/new/entry-autocalc.ts", "utf8")), false);

done();

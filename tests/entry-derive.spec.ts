import { Currency, Money } from "@/core/money";
import { Quantity, UnitPrice } from "@/core/numeric";
import { deriveEntry, fieldToDerive, requiredFields, usesUnits } from "@/domain/entry-derive";
import { check, done, section } from "./harness";

const r = (v: string) => Money.fromRupees(v);
const q = Quantity.fromString;
const p = (v: string) => UnitPrice.of(v);

section("derive each field (mockup: 20 units, ₹25,040.50 total, ₹40.50 charges → ₹1,250 price)");
const price = deriveEntry({ total: r("25040.50"), units: q("20"), price: null, charges: r("40.50") }, "price");
check("price ok", price.ok, true);
if (price.ok) check("price 1250", price.fields.price.toDecimalString(), p("1250").toDecimalString());
const total = deriveEntry({ total: null, units: q("20"), price: p("1250"), charges: r("40.50") }, "total");
if (total.ok) check("total", total.fields.total.minor, r("25040.50").minor);
const charges = deriveEntry({ total: r("25040.50"), units: q("20"), price: p("1250"), charges: null }, "charges");
if (charges.ok) check("charges", charges.fields.charges.minor, r("40.50").minor);
const units = deriveEntry({ total: r("25040.50"), units: null, price: p("1250"), charges: r("40.50") }, "units");
if (units.ok) check("units", units.fields.units.toDecimalString(), q("20").toDecimalString());

section("fractional MF units at a 4-decimal NAV");
const mf = deriveEntry({ total: r("5000"), units: null, price: p("84.5612"), charges: r("0") }, "units");
if (mf.ok) {
  check("units to 8 dp", mf.fields.units.toDecimalString(), "59.12877301");
  const back = deriveEntry({ total: null, units: mf.fields.units, price: p("84.5612"), charges: r("0") }, "total");
  if (back.ok) check("round-trips to the paisa", back.fields.total.minor, r("5000").minor);
}

section("refusals");
check("needs three", deriveEntry({ total: r("1"), units: null, price: null, charges: r("0") }, "price").ok, false);
const bad = deriveEntry({ total: r("100"), units: q("2"), price: p("60"), charges: null }, "charges");
check("negative charges → DONT_ADD_UP", bad.ok ? "" : bad.reason, "DONT_ADD_UP");
const zero = deriveEntry({ total: r("100"), units: q("0"), price: null, charges: r("0") }, "price");
check("zero units", zero.ok ? "" : zero.reason, "ZERO_UNITS");
const zp = deriveEntry({ total: r("100"), units: null, price: p("0"), charges: r("0") }, "units");
check("zero price", zp.ok ? "" : zp.reason, "ZERO_PRICE");

const why = (x: ReturnType<typeof deriveEntry>) => (x.ok ? "ok" : x.reason);
check("zero units refused when deriving total", why(deriveEntry({ total: null, units: q("0"), price: p("10"), charges: r("0") }, "total")), "ZERO_UNITS");
check("zero price refused when deriving charges", why(deriveEntry({ total: r("10"), units: q("1"), price: p("0"), charges: null }, "charges")), "ZERO_PRICE");
check("negative charges refused", why(deriveEntry({ total: null, units: q("1"), price: p("10"), charges: r("-5") }, "total")), "NEGATIVE");
check("negative units refused", why(deriveEntry({ total: r("10"), units: q("-1"), price: p("10"), charges: null }, "charges")), "NEGATIVE");
check("mixed currency refused", why(deriveEntry({ total: r("100"), units: null, price: UnitPrice.of("10", Currency.of("USD")), charges: r("0") }, "units")), "CURRENCY_MISMATCH");
check("a stale value in the target field is ignored", why(deriveEntry({ total: r("-1"), units: q("2"), price: p("5"), charges: r("0") }, "total")), "ok");

section("which field to derive");
check("nothing typed → charges", fieldToDerive([]), "charges");
check("charges, units, total typed → price", fieldToDerive(["charges", "units", "total"]), "price");
check("re-editing price makes the oldest derived", fieldToDerive(["charges", "units", "total", "price"]), "charges");
check("repeated edits count once", fieldToDerive(["units", "units", "price", "total"]), "charges");

section("mandatory fields by kind");
check("stock needs total + units", requiredFields("STOCK").join(), "total,units");
check("FD needs only total", requiredFields("FD").join(), "total");
check("EPF uses no units", usesUnits("EPF"), false);
check("digital gold uses units", usesUnits("DIGITAL_GOLD"), true);
section("calculated price is rounded to the paisa (owner decision)");
const odd = deriveEntry({ total: r("5000"), units: q("59.128773"), price: null, charges: r("0") }, "price");
check("ok", odd.ok, true);
if (odd.ok) check("84.56, not 84.5612", odd.fields.price.toDecimalString(), p("84.56").toDecimalString());

section("sell: proceeds = units × price − charges (20 × ₹1,250 − ₹40.50 = ₹24,959.50)");
const sT = deriveEntry({ total: null, units: q("20"), price: p("1250"), charges: r("40.50") }, "total", "SELL");
check("sell total ok", sT.ok, true);
if (sT.ok) check("sell total", sT.fields.total.minor, r("24959.50").minor);
const sC = deriveEntry({ total: r("24959.50"), units: q("20"), price: p("1250"), charges: null }, "charges", "SELL");
if (sC.ok) check("sell charges", sC.fields.charges.minor, r("40.50").minor);
const sP = deriveEntry({ total: r("24959.50"), units: q("20"), price: null, charges: r("40.50") }, "price", "SELL");
if (sP.ok) check("sell price", sP.fields.price.toDecimalString(), p("1250").toDecimalString());
const sU = deriveEntry({ total: r("24959.50"), units: null, price: p("1250"), charges: r("40.50") }, "units", "SELL");
if (sU.ok) check("sell units", sU.fields.units.toDecimalString(), q("20").toDecimalString());
check("sell proceeds above gross refused", deriveEntry({ total: r("26000"), units: q("20"), price: p("1250"), charges: null }, "charges", "SELL").ok, false);
check("sell charges above gross refused", deriveEntry({ total: null, units: q("1"), price: p("10"), charges: r("20") }, "total", "SELL").ok, false);

done();

/**
 * T-platform model classes (investments-v3/platform.md, AC-P3, AC-P4, AC-P10).
 * Pure: grade bands, lot ladder tax status and lot P&L, charge ledger FY split.
 */
import { Currency, Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import { CalendarDate, FinancialYear } from "@/core/time";
import { InstrumentId } from "@/domain/instruments";
import { Fifo, Lot, LotBook } from "@/domain/lots";
import { PlatformGradeCalculator } from "@/ui/investments/platform/platform-grade-calculator";
import { PlatformLotLadderBuilder } from "@/ui/investments/platform/platform-lot-ladder-builder";
import { PlatformChargeLedger } from "@/ui/investments/platform/platform-charge-ledger";
import { check, checkTrue, done, section } from "./harness";

const on = (iso: string) => CalendarDate.parse(iso);
const inr = (v: string) => Money.fromRupees(v, Currency.INR);
const usd = (v: string) => Money.fromRupees(v, Currency.of("USD"));
const units = (v: string) => Quantity.fromString(v);
const ok = (value: number) => ({ ok: true as const, value, rule: "test" });
const instrumentId = InstrumentId.from("instrument-hdfc");

function lot(acquired: string, qty: string, price: string, charges = "0", currency: "INR" | "USD" = "INR") {
  const money = currency === "INR" ? inr : usd;
  return Lot.open({
    instrumentId,
    acquiredOn: on(acquired),
    originalQuantity: units(qty),
    cost: units(qty).valueAt(money(price), "HALF_EVEN"),
    buyCharges: money(charges),
    openedByTransactionId: `buy-${acquired}`,
  });
}

function grades() {
  section("Platform grade");
  const grader = new PlatformGradeCalculator();
  // fresh 100, charges 0.1% → 100, share 25% → 100 → A+
  const best = grader.grade({ freshShare: ok(1), chargesPercent: ok(0.1), sharePercent: ok(25) });
  check("all factors at their best grade A+", best.ok ? best.letter : best.reason, "A+");
  // fresh 0.9 → 90; charges 0.55% → 100 − (0.45/0.9)·100 = 50; share 42.5% → 100 − (17.5/35)·100 = 50 → mean 63.3 → 63 → B
  const mid = grader.grade({ freshShare: ok(0.9), chargesPercent: ok(0.55), sharePercent: ok(42.5) });
  check("mixed factors average to 63", mid.ok ? mid.score : -1, 63);
  check("63 is a B", mid.ok ? mid.letter : "", "B");
  // fresh 0, charges 2% → 0, share 80% → 0 → E
  const worst = grader.grade({ freshShare: ok(0), chargesPercent: ok(2), sharePercent: ok(80) });
  check("worst factors grade E", worst.ok ? worst.letter : "", "E");
  const gap = grader.grade({ freshShare: ok(1), chargesPercent: { ok: false, reason: "no FX" }, sharePercent: ok(10) });
  checkTrue("a missing factor makes the grade unavailable", !gap.ok);
  checkTrue("and names the factor and reason", !gap.ok && gap.reason.includes("cost") && gap.reason.includes("no FX"));
  check("bands: 90 A+, 80 A, 70 B+, 50 C, 35 D, 34 E",
    [90, 80, 70, 50, 35, 34].map((score) => grader.letterFor(score)).join(","), "A+,A,B+,C,D,E");
  check("every factor carries its rule", (best.ok ? best.factors : []).map((f) => f.rule).join(","),
    "value-weighted-price-freshness,lifetime-charges-over-cost-in,platform-share-of-investments");
}

function ladder() {
  section("Lot ladder");
  const builder = new PlatformLotLadderBuilder();
  // Equity: 365 days → 12 months; LT from acquisition + 12 months + 1 day.
  const lots = [lot("2025-06-08", "15", "1620"), lot("2023-11-10", "15", "1505", "15")];
  const result = builder.build({
    lots,
    positionQuantity: units("30"),
    positionMarketValue: inr("52269"), // 30 × 1,742.30
    longTermDays: 365,
    asOf: on("2026-06-08"),
  });
  check("oldest first", result.rows.map((row) => row.acquiredOn.toISO()).join(","), "2023-11-10,2025-06-08");
  check("old lot is long term", result.rows[0]?.term, "LONG_TERM");
  check("exactly 12 months is not yet long term (more than 12 months)", result.rows[1]?.term, "SHORT_TERM");
  check("it turns long term the next day", result.rows[1]?.longTermOn?.toISO(), "2026-06-09");
  // lot value = 15/30 × 52,269 = 26,134.50; old lot cost 22,575 + 15 charges → 3,544.50
  check("lot P&L is value share − cost − charges", result.rows[0]?.unrealised?.toDecimalString(), "3544.50");
  check("LT quantity", result.longTermQuantity.toDecimalString(), units("15").toDecimalString());
  check("ST quantity", result.shortTermQuantity.toDecimalString(), units("15").toDecimalString());
  check("held 30 completed months (10 Nov 2023 → 8 Jun 2026)", result.rows[0]?.heldMonths, 30);

  const sold = new LotBook(new Fifo(), Currency.INR).apply(lots, { instrumentId, quantity: units("15"), disposedOn: on("2026-06-08"), proceeds: inr("26000"), sellCharges: inr("10") });
  const after = builder.build({ lots: sold.lots, positionQuantity: units("15"), positionMarketValue: null, longTermDays: 365, asOf: on("2026-06-08") });
  check("an exhausted lot leaves the ladder", after.rows.length, 1);
  checkTrue("unpriced position: lot P&L unknown, never zero", after.rows[0]?.unrealised === null);

  const slab = builder.build({ lots, positionQuantity: units("30"), positionMarketValue: null, longTermDays: null, asOf: on("2026-06-08") });
  checkTrue("no long-term treatment is flagged slab", slab.slabOnly && slab.rows.every((row) => row.term === "NO_LONG_TERM"));
  check("slab lots count as short term", slab.longTermQuantity.toDecimalString(), Quantity.ZERO.toDecimalString());
}

function charges() {
  section("Charge ledger");
  const ledger = new PlatformChargeLedger();
  const fy = FinancialYear.containing(on("2026-06-08")); // FY 2026-27
  const lots = [lot("2025-06-08", "10", "100", "20"), lot("2026-05-01", "10", "110", "11")];
  const sale = new LotBook(new Fifo(), Currency.INR).apply(lots, { instrumentId, quantity: units("5"), disposedOn: on("2026-06-01"), proceeds: inr("600"), sellCharges: inr("4") });
  const summary = ledger.summarise(lots, sale.disposals, fy);
  // lifetime: 20 + 11 + 4 = 35; cost-in 1,000 + 20 + 1,100 + 11 = 2,131
  check("lifetime charges", summary.lifetimeCharges.ok ? summary.lifetimeCharges.value.toDecimalString() : "n/a", "35.00");
  check("lifetime cost-in", summary.lifetimeCostIn.ok ? summary.lifetimeCostIn.value.toDecimalString() : "n/a", "2131.00");
  // FY: lot bought 2026-05-01 (11) + sale (4) = 15; traded 1,100 + 600 = 1,700
  check("FY charges count only FY buys and sales", summary.chargesInYear.ok ? summary.chargesInYear.value.toDecimalString() : "n/a", "15.00");
  check("FY traded value", summary.tradedInYear.ok ? summary.tradedInYear.value.toDecimalString() : "n/a", "1700.00");
  const pct = ledger.percentOf(summary.lifetimeCharges, summary.lifetimeCostIn);
  check("35 ÷ 2,131 = 1.6424%", pct.ok ? pct.value : -1, 1.6424);
  const foreign = ledger.summarise([lot("2026-05-01", "1", "100", "1", "USD")], [], fy);
  checkTrue("a USD lot makes charges unavailable, not partial", !foreign.chargesInYear.ok && !foreign.lifetimeCharges.ok);
  const none = ledger.percentOf({ ok: true, value: inr("0"), rule: "t" }, { ok: true, value: inr("0"), rule: "t" });
  checkTrue("no cost base → unavailable", !none.ok);
}

grades();
ladder();
charges();
done();

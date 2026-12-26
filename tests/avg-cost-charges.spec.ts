/**
 * avg-buy-price-incl-excl-tax.md — pure domain checks (T4): trade charge breakdowns,
 * cost views (Net vs Gross averages and P/L), realised views, the STT split through
 * the lot engine, returnFigures backwards compatibility, and the entry-form parser.
 * Made-up figures; every expected value is worked by hand in paise.
 */
import { DomainError } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { InstrumentId } from "@/domain/instruments";
import { Lot, LotBook, strategyFor } from "@/domain/lots";
import {
  assertValidTaxCredit,
  chargeBreakdown,
  deductible,
  fusedBreakdown,
  nonDeductible,
  statusForNewWrite,
  totalCharges,
} from "@/domain/trade-charges";
import { costViews, openLotViews, realisedViews, totalRealised, unrealisedViews } from "@/domain/cost-views";
import { PL_LABELS, chargesNotRecordedTag, sttStatuteCitation } from "@/domain/pl-labels";
import { returnFigures } from "@/app/investing.usecases";
import { parseChargeFields } from "../app/(root)/investments/charge-fields";
import { assertProperty, check, checkDeep, checkTrue, done, genInt, section, throws } from "./harness";

const INR = Currency.INR;
const r = (v: string) => Money.fromRupees(v);
const q = (v: string) => Quantity.fromString(v);
const d = (v: string) => CalendarDate.parse(v);
const inst = InstrumentId.from("inst-1");

section("trade charge breakdown (AC14 buy)");
const buyB = chargeBreakdown(INR, { stt: r("10"), stampDuty: r("1.50"), exchangeTxn: r("0.31"), sebiFee: r("0.01"), gst: r("0.06") });
check("total = 11.88", totalCharges(buyB).toDecimalString(), "11.88");
check("non-deductible = STT 10", nonDeductible(buyB).toDecimalString(), "10.00");
check("deductible = 1.88", deductible(buyB).toDecimalString(), "1.88");
throws("negative component refused", () => chargeBreakdown(INR, { gst: r("-1") }), "negative");
throws("mixed currency refused", () => chargeBreakdown(INR, { gst: Money.fromRupees("1", Currency.USD) }), "one currency");
check("fused total → other", fusedBreakdown(r("5")).other.toDecimalString(), "5.00");
check("a new write with a breakdown is ENTERED", statusForNewWrite(buyB, false), "ENTERED");
check("a declared fused total is FUSED", statusForNewWrite(fusedBreakdown(r("5")), true), "FUSED");
throws("TCS on an Indian instrument refused", () => assertValidTaxCredit({ amount: r("100"), kind: "TCS_LRS" }, INR), "abroad");
assertValidTaxCredit({ amount: r("40000"), kind: "TCS_LRS" }, Currency.USD);
checkTrue("TCS on a foreign instrument accepted", true);

section("AC14 Indian stock: buy 10 @ 1000, sell 10 @ 1100 (STT 11, DP 15.34)");
const lot = Lot.open({
  instrumentId: inst, acquiredOn: d("2025-04-01"), originalQuantity: q("10"),
  cost: r("10000"), buyCharges: totalCharges(buyB), nonDeductibleBuyCharges: nonDeductible(buyB), openedByTransactionId: "t1",
});
const views = costViews(openLotViews([lot], () => "ENTERED"), INR);
check("AC1 avg price ₹1,000.00", views.avgPrice?.toDecimalString(), "1000.00");
check("AC1 avg all-in ₹1,001.19 (HALF_EVEN of 1001.188)", views.avgAllIn?.toDecimalString(), "1001.19");
check("costNet − costGross = Σ B", views.costNet.minus(views.costGross).toDecimalString(), "11.88");
const sellB = chargeBreakdown(INR, { stt: r("11"), dp: r("15.34") });
const sale = new LotBook(strategyFor("FIFO")).apply([lot], {
  instrumentId: inst, quantity: q("10"), disposedOn: d("2026-05-01"), proceeds: r("11000"),
  sellCharges: totalCharges(sellB), deductibleSellCharges: deductible(sellB),
});
const disposal = sale.disposals[0];
const rv = realisedViews(disposal);
check("AC14 realised Gross = 1,000.00", rv.gross.toDecimalString(), "1000.00");
check("AC14 realised Net = 961.78", rv.net.toDecimalString(), "961.78");
check("AC14 taxable excludes both STTs = 982.78", rv.taxable.toDecimalString(), "982.78");
check("STT paid both sides = 21", rv.sttPaid.toDecimalString(), "21.00");
check("match stores the deductible sell part only", disposal.sellCharges.toDecimalString(), "15.34");
check("match stores the sell STT apart", disposal.nonDeductibleSellCharges?.toDecimalString(), "11.00");
check("match stores the buy STT apart", disposal.nonDeductibleBuyCharges?.toDecimalString(), "10.00");
check("AC4 a FUSED match is flagged", realisedViews(disposal, true).breakdownUnknown, true);

section("legacy lots (no STT split) keep the old gain exactly");
const legacy = Lot.open({ instrumentId: inst, acquiredOn: d("2025-04-01"), originalQuantity: q("10"), cost: r("10000"), buyCharges: r("11.88"), openedByTransactionId: "t0" });
const legacySale = new LotBook(strategyFor("FIFO")).apply([legacy], {
  instrumentId: inst, quantity: q("10"), disposedOn: d("2026-05-01"), proceeds: r("11000"), sellCharges: r("26.34"),
});
check("gain = proceeds − cost − all charges (pre-0051 meaning)", legacySale.totalGain.toDecimalString(), "961.78");

section("AC6 partial sell: remaining C and B shrink pro-rata, no paise lost");
const partial = new LotBook(strategyFor("FIFO")).apply([lot], {
  instrumentId: inst, quantity: q("3"), disposedOn: d("2026-05-01"), proceeds: r("3300"), sellCharges: Money.zero(INR),
});
const left = partial.lots[0];
check("remaining cost 7000", left.remainingCost.toDecimalString(), "7000.00");
check("taken + remaining charges = original", partial.disposals[0].buyCharges.plus(left.remainingCharges).toDecimalString(), "11.88");
check("taken + remaining STT = original", partial.disposals[0].nonDeductibleBuyCharges!.plus(left.remainingNonDeductibleCharges).toDecimalString(), "10.00");
const afterPartial = costViews(openLotViews(partial.lots, () => "ENTERED"), INR);
check("AC7 single-lot averages unchanged after a sell (price)", afterPartial.avgPrice?.toDecimalString(), "1000.00");
checkTrue("AC7 all-in within ±1 paisa", afterPartial.avgAllIn!.minus(views.avgAllIn!).abs().minor <= 1n);

section("AC7 FIFO: averages reflect the later lot after the first is sold");
const lot2 = Lot.open({ instrumentId: inst, acquiredOn: d("2025-06-01"), originalQuantity: q("10"), cost: r("12000"), buyCharges: r("20"), openedByTransactionId: "t2" });
const fifo = new LotBook(strategyFor("FIFO")).apply([lot, lot2], {
  instrumentId: inst, quantity: q("10"), disposedOn: d("2026-05-01"), proceeds: r("13000"), sellCharges: Money.zero(INR),
});
const fifoViews = costViews(openLotViews(fifo.lots, () => "ENTERED"), INR);
check("avg price = later lot's 1,200", fifoViews.avgPrice?.toDecimalString(), "1200.00");
check("avg all-in = 1,202", fifoViews.avgAllIn?.toDecimalString(), "1202.00");

section("AC8 bonus/split: Q changes, C and B do not");
const split = lot.rescale({ from: q("1"), to: q("2") });
const splitViews = costViews(openLotViews([split], () => "ENTERED"), INR);
check("cost unchanged", splitViews.costGross.toDecimalString(), "10000.00");
check("charges unchanged", splitViews.charges.toDecimalString(), "11.88");
check("avg price halves", splitViews.avgPrice?.toDecimalString(), "500.00");
check("STT split survives a rescale", split.nonDeductibleBuyCharges.toDecimalString(), "10.00");

section("AC2 unrealised from totals; AC4 unknown / fused counts");
const ur = unrealisedViews(views, r("10500"));
check("Net = MV − costNet", ur.net?.toDecimalString(), "488.12");
check("Gross = MV − costGross", ur.gross?.toDecimalString(), "500.00");
check("Gross − Net = Σ remaining B", ur.gross!.minus(ur.net!).toDecimalString(), "11.88");
check("unpriced → null, never zero", unrealisedViews(views, null).net, null);
const statusViews = costViews(openLotViews([lot, lot2, legacy], (l) => (l === lot ? "UNKNOWN" : l === lot2 ? "FUSED" : "ENTERED")), INR);
check("unknown lots counted", statusViews.unknownChargeLots, 1);
check("fused lots counted", statusViews.fusedChargeLots, 1);
check("tag wording", chargesNotRecordedTag(2), "Charges not recorded for 2 buys");
check("empty position: no average", costViews([], INR).avgAllIn, null);

section("AC11 digital gold: ₹10,300 all-in for 1 g, GST ₹300 on its own line");
const gold = chargeBreakdown(INR, { gst: r("300") });
const goldLot = Lot.open({ instrumentId: inst, acquiredOn: d("2025-04-01"), originalQuantity: q("1"), cost: r("10300").minus(totalCharges(gold)), buyCharges: totalCharges(gold), nonDeductibleBuyCharges: nonDeductible(gold), openedByTransactionId: "g1" });
const goldViews = costViews(openLotViews([goldLot], () => "ENTERED"), INR);
check("avg price ₹10,000/g", goldViews.avgPrice?.toDecimalString(), "10000.00");
check("avg all-in ₹10,300/g", goldViews.avgAllIn?.toDecimalString(), "10300.00");
check("gst minor 30000", gold.gst.minor, 30000n);
check("GST is deductible (not STT)", deductible(gold).toDecimalString(), "300.00");

section("AC12 physical gold: GST on metal and on making, making as other — all in all-in");
const physical = chargeBreakdown(INR, { gst: r("1500").plus(r("250")), other: r("5000") });
check("all-in charges 6,750", totalCharges(physical).toDecimalString(), "6750.00");

section("AC16 MF SIP: C = units × NAV, B = amount − C, three instalments");
const sip = [
  { amount: "5000", units: "49.751", nav: "100.49" },
  { amount: "5000", units: "48.287", nav: "103.53" },
  { amount: "5000", units: "50.120", nav: "99.75" },
].map((i, n) => {
  const c = q(i.units).valueAt(r(i.nav), "HALF_EVEN");
  return Lot.open({ instrumentId: inst, acquiredOn: d(`2025-0${n + 4}-05`), originalQuantity: q(i.units), cost: c, buyCharges: r(i.amount).minus(c), openedByTransactionId: `s${n}` });
});
const sipViews = costViews(openLotViews(sip, () => "ENTERED"), INR);
check("costNet = Σ amounts = 15,000", sipViews.costNet.toDecimalString(), "15000.00");
checkTrue("stamp duty derived ≥ 0 on each instalment", sip.every((l) => !l.props.buyCharges.isNegative));
check("avg all-in = 15000 / 148.158", sipViews.avgAllIn?.toDecimalString(), q("148.158").perUnit(r("15000"), "HALF_EVEN").toDecimalString());

section("AC15 foreign: INR averages at each lot's own stamped rate");
const usd = Currency.USD;
const f1 = Lot.open({ instrumentId: inst, acquiredOn: d("2025-04-01"), originalQuantity: q("2"), cost: Money.fromRupees("200", usd), buyCharges: Money.fromRupees("1", usd), openedByTransactionId: "f1" });
const f2 = Lot.open({ instrumentId: inst, acquiredOn: d("2025-05-01"), originalQuantity: q("2"), cost: Money.fromRupees("220", usd), buyCharges: Money.fromRupees("1", usd), openedByTransactionId: "f2" });
const rates = new Map([[f1.id.value, q("83")], [f2.id.value, q("85")]]);
const fx = costViews(openLotViews([f1, f2], () => "ENTERED", (l) => rates.get(l.id.value) ?? null), usd, { reportingCurrency: INR });
check("INR costGross = 200×83 + 220×85 = 35,300", fx.costGross.toDecimalString(), "35300.00");
check("INR costNet adds 1×83 + 1×85", fx.costNet.toDecimalString(), "35468.00");
check("native avg price $105", fx.native?.avgPrice?.toDecimalString(), "105.00");
const noRate = costViews(openLotViews([f1, f2], () => "ENTERED", (l) => (l === f1 ? q("83") : null)), usd, { reportingCurrency: INR });
check("a lot without a stamped rate refuses the conversion (stays USD)", noRate.currency.code, "USD");

section("HALF_EVEN ties on the average");
const tieLot = Lot.open({ instrumentId: inst, acquiredOn: d("2025-04-01"), originalQuantity: q("2"), cost: Money.fromMinor(5n), buyCharges: Money.fromMinor(0n), openedByTransactionId: "tie" });
check("2.5 paise → 2 (even)", costViews(openLotViews([tieLot], () => null), INR).avgPrice?.minor, 2n);
const tieLot2 = Lot.open({ instrumentId: inst, acquiredOn: d("2025-04-01"), originalQuantity: q("2"), cost: Money.fromMinor(7n), buyCharges: Money.fromMinor(0n), openedByTransactionId: "tie2" });
check("3.5 paise → 4 (even)", costViews(openLotViews([tieLot2], () => null), INR).avgPrice?.minor, 4n);

section("invariants (seeded property)");
assertProperty("costNet − costGross = ΣB; consumed + remaining = original", (rng) => ({
  lots: Array.from({ length: genInt(1, 5)(rng) }, (_, i) => ({ qty: genInt(1, 500)(rng), cost: genInt(100, 10_000_000)(rng), charges: genInt(0, 50_000)(rng), stt: 0, i })).map((x) => ({ ...x, stt: Math.floor(x.charges / 2) })),
  sell: genInt(1, 400)(rng),
}), ({ lots: specs, sell }) => {
  const lots = specs.map((s) => Lot.open({ instrumentId: inst, acquiredOn: d(`2025-01-${String(s.i + 1).padStart(2, "0")}`), originalQuantity: q(String(s.qty)), cost: Money.fromMinor(s.cost), buyCharges: Money.fromMinor(s.charges), nonDeductibleBuyCharges: Money.fromMinor(s.stt), openedByTransactionId: `p${s.i}` }));
  const before = costViews(openLotViews(lots, () => "ENTERED"), INR);
  if (!before.costNet.minus(before.costGross).equals(before.charges)) return false;
  const total = specs.reduce((n, s) => n + s.qty, 0);
  const take = Math.min(sell, total);
  const res = new LotBook(strategyFor("FIFO")).apply(lots, { instrumentId: inst, quantity: q(String(take)), disposedOn: d("2026-01-01"), proceeds: Money.fromMinor(123456), sellCharges: Money.fromMinor(999), deductibleSellCharges: Money.fromMinor(500) });
  const after = costViews(openLotViews(res.lots, () => "ENTERED"), INR);
  const taken = (pick: (x: typeof res.disposals[number]) => Money) => Money.total(res.disposals.map(pick), INR);
  const consumedCost = taken((x) => x.costBasis).plus(after.costGross);
  const consumedCharges = taken((x) => x.buyCharges).plus(after.charges);
  const nd = taken((x) => x.nonDeductibleBuyCharges!).plus(Money.total(res.lots.map((l) => l.remainingNonDeductibleCharges), INR));
  const ndSell = taken((x) => x.nonDeductibleSellCharges!).plus(taken((x) => x.sellCharges));
  return consumedCost.equals(before.costGross) && consumedCharges.equals(before.charges)
    && nd.equals(Money.fromMinor(specs.reduce((n, s) => n + s.stt, 0))) && ndSell.minor === 999n
    && res.disposals.every((x) => realisedViews(x).gross.minus(realisedViews(x).net).equals(realisedViews(x).charges));
}, 200);

section("realised totals");
const tot = totalRealised([rv, realisedViews(disposal, true)], INR);
check("sum of Net", tot.net.toDecimalString(), "1923.56");
check("any unknown flags the total", tot.breakdownUnknown, true);

section("AC19 returnFigures without gross inputs is unchanged");
const plain = returnFigures({ costOfHoldings: r("100"), marketValue: r("120"), realisedGain: r("5") });
checkDeep("same keys as before", Object.keys(plain), ["invested", "marketValue", "unrealisedGain", "realisedGain", "absoluteReturn"]);
check("unrealised 20", plain.unrealisedGain?.toDecimalString(), "20.00");
const withGross = returnFigures({ costOfHoldings: r("100"), marketValue: r("120"), costGross: r("98"), realisedGross: r("7") });
check("gross unrealised = MV − costGross", withGross.gross?.unrealisedGain?.toDecimalString(), "22.00");
check("gross realised carried", withGross.gross?.realisedGain?.toDecimalString(), "7.00");
check("net view untouched", withGross.unrealisedGain?.toDecimalString(), "20.00");

section("D1 labels and the STT citation");
check("Gross label never says Total", PL_LABELS.grossPl, "Gross P/L · before charges");
checkTrue("no label is 'Total'", Object.values(PL_LABELS).every((label) => !/\bTotal\b/.test(label)));
check("citation after 1-Apr-2026", sttStatuteCitation("2026-05-01"), "Income-tax Act 2025 s.72 (formerly s.48)");
check("citation before", sttStatuteCitation("2026-03-31"), "Income-tax Act 1961 s.48");

section("T5 entry-form charge parsing");
const parsed = parseChargeFields({ brokerage: "20", stt: "10", stampDuty: "1.50", gst: "3.60", taxCredit: "", taxCreditKind: "" }, INR, { requireExplicitZero: true });
checkTrue("components parse", parsed.ok);
if (parsed.ok) {
  check("total excludes nothing but credits", parsed.total.toDecimalString(), "35.10");
  check("STT kept apart", parsed.breakdown.stt.toDecimalString(), "10.00");
  check("status ENTERED", parsed.status, "ENTERED");
}
const empty = parseChargeFields({}, INR, { requireExplicitZero: true });
check("empty without 'No charges' is refused", empty.ok ? "ok" : empty.field, "noCharges");
const zero = parseChargeFields({ noCharges: "yes" }, INR, { requireExplicitZero: true });
check("explicit zero → ENTERED 0", zero.ok ? `${zero.status} ${zero.total.toDecimalString()}` : "refused", "ENTERED 0.00");
const metalEmpty = parseChargeFields({}, INR, { requireExplicitZero: false });
check("metal lane: empty is zero", metalEmpty.ok ? metalEmpty.total.toDecimalString() : "refused", "0.00");
const fused = parseChargeFields({ chargesFused: "yes", fusedCharges: "25" }, INR, { requireExplicitZero: true });
check("fused total → FUSED other", fused.ok ? `${fused.status} ${fused.breakdown.other.toDecimalString()}` : "refused", "FUSED 25.00");
const credit = parseChargeFields({ noCharges: "yes", taxCredit: "40000", taxCreditKind: "TCS_LRS" }, Currency.USD, { requireExplicitZero: true });
check("AC5 TCS is returned apart and is not in the total", credit.ok ? `${credit.taxCredit?.amount.toDecimalString()} ${credit.total.toDecimalString()}` : "refused", "40000.00 0.00");
const badCredit = parseChargeFields({ noCharges: "yes", taxCredit: "100", taxCreditKind: "TCS_LRS" }, INR, { requireExplicitZero: true });
check("TCS on INR refused", badCredit.ok ? "ok" : badCredit.field, "taxCreditKind");
const noKind = parseChargeFields({ noCharges: "yes", taxCredit: "100" }, INR, { requireExplicitZero: true });
check("credit needs a kind", noKind.ok ? "ok" : noKind.field, "taxCreditKind");
const badAmount = parseChargeFields({ stt: "abc" }, INR, { requireExplicitZero: true });
check("bad amount names the field", badAmount.ok ? "ok" : badAmount.field, "stt");
checkTrue("DomainError type is used for domain refusals", new DomainError("X", "y") instanceof Error);

done();

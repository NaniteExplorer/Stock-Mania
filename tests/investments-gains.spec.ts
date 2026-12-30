/**
 * investments-v3 T-gains — currency split, tax estimate, harvest planner, LRS, ledger filter, CSV.
 * Pure: no database. Figures worked by hand beside each assertion (mockup sample numbers
 * are used as fixtures only; nothing in production hardcodes them).
 */
import { Currency, Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import { Count, DaySpan } from "@/core/units";
import { CalendarDate } from "@/core/time";
import {
  CapitalGainsTaxEstimator,
  CapitalGainsTaxRegime,
  LtcgExemptionHarvestPlanner,
  type PlannableLot,
} from "@/domain/capital-gains-tax";
import { CurrencyReturnSplitCalculator, ExactRatio, type ForeignOpenLot } from "@/domain/currency-return-split";
import { OverseasRemittanceTracker } from "@/domain/overseas-remittance";
import { CapitalGainsCsvWriter, LedgerEntryFilter, RealisedGainClassifier, StoredFxDisposalConverter, type LedgerEntry } from "@/app/investment-gains.usecases";
import type { ReportingCurrencyConverter } from "@/app/investing.usecases";
import { Ok, UserId } from "@/core/kernel";
import { AccountId } from "@/domain/accounts";
import { DigitalGold, InstrumentId, ListedEquity, type MarketInstrument } from "@/domain/instruments";
import type { Disposal } from "@/domain/lots";
import { check, checkTrue, done, section } from "./harness";

const usd = (v: string) => Money.fromRupees(v, Currency.USD);
const inr = (v: string) => Money.fromRupees(v);
const on = (d: string) => CalendarDate.parse(d);
const lot = (id: string, cost: string, rate: string | null): ForeignOpenLot => ({
  lotId: id, openCost: usd(cost), fxStamp: rate === null ? null : Quantity.fromString(rate),
});

function currencySplit() {
  section("currency split — identity and mockup figures");
  const calc = new CurrencyReturnSplitCalculator();
  // VOO: $2,400 bought at 81.60 = ₹1,95,840; now $2,952 at 85.40 = ₹2,52,100.80
  const voo = calc.forHolding({ instrumentId: "voo", lots: [lot("a", "2400", "81.60")], valueNative: usd("2952"), valueReporting: inr("252100.80") });
  checkTrue("VOO split available", voo.ok);
  if (!voo.ok) return;
  const s = voo.split;
  check("cost in ₹ from the stored stamp", s.costReporting.toDecimalString(), "195840.00");
  check("asset growth in $ = 23%", s.assetReturn.toPercentage().toFixed(2), "23.00");
  check("currency move = 85.40/81.60 − 1", s.currencyReturn.toPercentage().toFixed(2), "4.66");
  check("combined INR", s.combinedReturn.toPercentage().toFixed(2), "28.73");
  checkTrue("identity (1+a)(1+c) = 1+combined, exact", s.assetFactor.times(s.currencyFactor).equals(s.combinedFactor));
  check("buy rate", s.buyRate.toFixed(Count(2)), "81.60");

  // Two lots at different stamps: weighted buy rate. AAPL $1,000 @ 82 + $600 @ 83 = ₹1,31,800
  const aapl = calc.forHolding({ instrumentId: "aapl", lots: [lot("b", "1000", "82"), lot("c", "600", "83")], valueNative: usd("2048"), valueReporting: inr("174899.20") });
  checkTrue("AAPL available", aapl.ok);
  if (!aapl.ok) return;
  check("weighted ₹ cost", aapl.split.costReporting.toDecimalString(), "131800.00");
  check("weighted buy rate 131800/1600", aapl.split.buyRate.toFixed(Count(4)), "82.3750");
  checkTrue("identity holds on a multi-lot holding", aapl.split.assetFactor.times(aapl.split.currencyFactor).equals(aapl.split.combinedFactor));

  section("currency split — portfolio total (mockup hero)");
  const a = calc.forHolding({ instrumentId: "x", lots: [lot("x", "5000", "82.036")], valueNative: usd("6150"), valueReporting: inr("525210") });
  if (!a.ok) throw new Error("expected split");
  check("₹ cost 5000 × 82.036", a.split.costReporting.toDecimalString(), "410180.00");
  check("asset gain at today's rate = $1,150 × 85.40", a.split.assetGainReporting.toDecimalString(), "98210.00");
  check("currency gain = rest", a.split.currencyGainReporting.toDecimalString(), "16820.00");
  check("gain ₹", a.split.gainReporting.toDecimalString(), "115030.00");
  check("₹/$ −5% stress = −5% of value", a.split.stressedChange(new ExactRatio(-5n, 100n)).toDecimalString(), "-26260.50");
  const tie = calc.forHolding({ instrumentId: "t", lots: [lot("t", "1", "80")], valueNative: usd("0.01"), valueReporting: inr("0.30") });
  if (tie.ok) check("stress rounds half-up: −5% × ₹0.30 = −0.015 → −0.02", tie.split.stressedChange(new ExactRatio(-5n, 100n)).toDecimalString(), "-0.02");
  const total = calc.total([s, aapl.split]);
  checkTrue("total of two splits keeps the identity", !!total && total.assetFactor.times(total.currencyFactor).equals(total.combinedFactor));
  check("total ₹ cost sums", total?.costReporting.toDecimalString(), "327640.00");

  section("currency split — UNAVAILABLE, never guessed");
  const missing = calc.forHolding({ instrumentId: "m", lots: [lot("d", "100", "83"), lot("e", "50", null)], valueNative: usd("200"), valueReporting: inr("17000") });
  check("unstamped lot → FX_STAMP_MISSING", missing.ok ? "ok" : missing.reason, "FX_STAMP_MISSING");
  const unpriced = calc.forHolding({ instrumentId: "u", lots: [lot("f", "100", "83")], valueNative: null, valueReporting: null });
  check("no price → UNPRICED", unpriced.ok ? "ok" : unpriced.reason, "UNPRICED");
  const norate = calc.forHolding({ instrumentId: "r", lots: [lot("g", "100", "83")], valueNative: usd("110"), valueReporting: null });
  check("no rate → NO_CURRENT_RATE", norate.ok ? "ok" : norate.reason, "NO_CURRENT_RATE");
}

function identityProperty() {
  section("identity — property over random holdings");
  const calc = new CurrencyReturnSplitCalculator();
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  let held = 0;
  for (let i = 0; i < 200; i++) {
    const cost = (100 + Math.floor(rnd() * 100000)).toString();
    const rate = (60 + rnd() * 40).toFixed(4);
    const vUsd = (1 + Math.floor(rnd() * 200000)) / 100;
    const vInr = (vUsd * (60 + rnd() * 40)).toFixed(2);
    const r = calc.forHolding({ instrumentId: "p", lots: [lot("p", cost, rate)], valueNative: usd(vUsd.toFixed(2)), valueReporting: inr(vInr) });
    if (r.ok && r.split.assetFactor.times(r.split.currencyFactor).equals(r.split.combinedFactor)
      && r.split.assetGainReporting.plus(r.split.currencyGainReporting).equals(r.split.gainReporting)) held++;
  }
  check("200/200 random holdings satisfy both identities", held, 200);
}

function taxEstimate() {
  section("tax estimate — dated rules");
  const regime = new CapitalGainsTaxRegime();
  const est = new CapitalGainsTaxEstimator();
  check("equity long term only when held MORE than 12 months (366 days)", regime.termOf("EQUITY", DaySpan(366)), "LONG");
  check("exactly 365 days is still short term", regime.termOf("EQUITY", DaySpan(365)), "SHORT");
  check("exactly 730 days gold is still short term", regime.termOf("OTHER_CAPITAL", DaySpan(730)), "SHORT");
  check("equity 364 days is short", regime.termOf("EQUITY", DaySpan(364)), "SHORT");
  check("gold needs 24 months", regime.termOf(regime.treatmentOf("DIGITAL_METALS", false), DaySpan(400)), "SHORT");
  check("foreign shares need 24 months", regime.termOf(regime.treatmentOf("EQUITY", true), DaySpan(731)), "LONG");
  check("fixed income is slab", regime.treatmentOf("FIXED_INCOME", false), "SLAB");

  // Mockup: LT 38,400 (inside ₹1.25 L) + ST 13,780 → tax 20% × 13,780 = 2,756; headroom 86,600
  const e = est.estimate([
    { treatment: "EQUITY", term: "LONG", gain: inr("38400") },
    { treatment: "EQUITY", term: "SHORT", gain: inr("17120") },
    { treatment: "EQUITY", term: "SHORT", gain: inr("-3340") },
  ]);
  check("estimated tax", e.estimatedTax.toDecimalString(), "2756.00");
  check("exemption left", e.exemptionLeft.toDecimalString(), "86600.00");
  check("tax efficiency (52,180 − 2,756) ÷ 52,180", e.taxEfficiency?.toFixed(1), "94.7");

  // Above the exemption: LT 2,00,000 → 12.5% × 75,000 = 9,375
  check("LTCG above ₹1.25 L", est.estimate([{ treatment: "EQUITY", term: "LONG", gain: inr("200000") }]).estimatedTax.toDecimalString(), "9375.00");
  // ST loss offsets LT: ST −50,000, LT 2,00,000 → LT 1,50,000 → 12.5% × 25,000 = 3,125
  check("ST loss sets off LT gain", est.estimate([
    { treatment: "EQUITY", term: "LONG", gain: inr("200000") },
    { treatment: "EQUITY", term: "SHORT", gain: inr("-50000") },
  ]).estimatedTax.toDecimalString(), "3125.00");
  // LT loss never offsets ST: LT −10,000, ST 10,000 → 2,000
  check("LT loss does not set off ST", est.estimate([
    { treatment: "EQUITY", term: "LONG", gain: inr("-10000") },
    { treatment: "EQUITY", term: "SHORT", gain: inr("10000") },
  ]).estimatedTax.toDecimalString(), "2000.00");
  check("slab gains are not estimated", est.estimate([{ treatment: "SLAB", term: "SHORT", gain: inr("5000") }]).estimatedTax.toDecimalString(), "0.00");
}

function harvestPlanner() {
  section("harvest planner — lot suggestions");
  const regime = new CapitalGainsTaxRegime();
  const today = on("2026-12-30");
  const mk = (id: string, acquired: string, cost: string, value: string, qty = "10"): PlannableLot => ({
    instrumentId: id, label: id, platform: "Groww", treatment: "EQUITY", acquiredOn: on(acquired),
    quantity: Quantity.fromString(qty), openCost: inr(cost), marketValue: inr(value),
  });
  const estimate = new CapitalGainsTaxEstimator().estimate([
    { treatment: "EQUITY", term: "LONG", gain: inr("38400") },
    { treatment: "EQUITY", term: "SHORT", gain: inr("13780") },
  ]);
  const plan = new LtcgExemptionHarvestPlanner(regime).plan([
    mk("hdfc", "2024-03-12", "40000", "46750", "25"),
    mk("tata", "2026-06-01", "57420", "46860", "60"),
    mk("axis", "2026-02-05", "20000", "24200"),
  ], estimate, today);
  check("days to 31 March", plan.daysToYearEnd, 91);
  check("first suggestion harvests the long-term gain", plan.suggestions[0]?.kind, "HARVEST_LONG_TERM_GAIN");
  check("harvest saves 12.5% × 6,750", plan.suggestions[0]?.taxSaved.toDecimalString(), "843.75");
  check("loss suggestion saves 20% × 10,560", plan.suggestions.find((s) => s.kind === "BOOK_LOSS")?.taxSaved.toDecimalString(), "2112.00");
  const wait = plan.suggestions.find((s) => s.kind === "WAIT_FOR_LONG_TERM");
  check("wait turns long term on 6 Feb", wait?.longTermOn?.toISO(), "2027-02-06");
  check("wait saves (20% − 12.5%) × 4,200", wait?.taxSaved.toDecimalString(), "315.00");
  check("planned = harvested gain", plan.planned.toDecimalString(), "6750.00");
  check("save up to = sum", plan.saveUpTo.toDecimalString(), "3270.75");

  // Headroom smaller than the gain: only part of the lot, rounded down.
  const full = new CapitalGainsTaxEstimator().estimate([{ treatment: "EQUITY", term: "LONG", gain: inr("120000") }]);
  const partial = new LtcgExemptionHarvestPlanner(regime).plan([mk("big", "2023-01-01", "10000", "20000", "10")], full, today);
  check("harvest capped at the 5,000 headroom", partial.suggestions[0]?.gain.toDecimalString(), "5000.00");
  check("units pro-rated 10 × 5,000/10,000", partial.suggestions[0]?.quantity.toDecimalString(), "5");
}

function remittance() {
  section("LRS / TCS");
  const t = new OverseasRemittanceTracker();
  const u = t.usage([
    { acquiredOn: on("2026-12-22"), cost: usd("1016.40"), fxStamp: Quantity.fromString("85.38") },
    { acquiredOn: on("2026-05-02"), cost: usd("783.60"), fxStamp: Quantity.fromString("83") },
    { acquiredOn: on("2025-12-01"), cost: usd("5000"), fxStamp: Quantity.fromString("84") },
  ], on("2026-12-30"));
  check("LRS used this FY only", u.usedUsd.toDecimalString(), "1800.00");
  check("TCS zero under ₹10 L", u.estimatedTcs?.toDecimalString(), "0.00");
  const big = t.usage([{ acquiredOn: on("2026-06-01"), cost: usd("20000"), fxStamp: Quantity.fromString("85") }], on("2026-12-30"));
  check("TCS 20% above ₹10 L: (17,00,000 − 10,00,000) × 20%", big.estimatedTcs?.toDecimalString(), "140000.00");
  const unstamped = t.usage([{ acquiredOn: on("2026-06-01"), cost: usd("100"), fxStamp: null }], on("2026-12-30"));
  check("unstamped buy → INR and TCS unavailable", unstamped.estimatedTcs, null);
}

function ledgerAndCsv() {
  section("ledger filter and CSV");
  const entry = (kind: LedgerEntry["kind"], label: string): LedgerEntry => ({
    key: label + kind, on: on("2026-12-01"), instrumentId: label, label, symbol: label.toUpperCase(), platform: "Groww",
    assetGroup: "EQUITY", domainLabel: "Equity", kind, quantity: null, amount: inr("1"), realised: null, term: null, fxStamp: null,
  });
  const f = new LedgerEntryFilter();
  checkTrue("income filter keeps a dividend", f.matches(entry("DIVIDEND", "hdfc"), { kind: "INCOME" }));
  checkTrue("trades filter drops interest", !f.matches(entry("INTEREST", "fd"), { kind: "TRADES" }));
  checkTrue("search is case-insensitive", f.matches(entry("BUY", "Infosys"), { search: "infy".slice(0, 3) }));
  checkTrue("platform filter", !f.matches(entry("BUY", "x"), { platform: "Zerodha" }));

  const csv = new CapitalGainsCsvWriter().write([{
    instrument: '=HYPERLINK("x")', symbol: "A,B", acquiredOn: "2024-01-01", disposedOn: "2026-01-01", quantity: "1",
    currency: "INR", costBasis: "10.00", charges: "0.00", proceeds: "12.00", taxableGain: "-2.00", term: "LONG", treatment: "EQUITY",
  }]);
  checkTrue("formula cell is neutralised", csv.includes(`"'=HYPERLINK(""x"")"`));
  checkTrue("comma cell is quoted", csv.includes('"A,B"'));
  checkTrue("a leading minus is neutralised too", csv.includes(",'-2.00,"));
  const evil = new CapitalGainsCsvWriter().write([{
    instrument: "-1+HYPERLINK(\"http://x\")", symbol: "+1", acquiredOn: "@SUM(A1)", disposedOn: "", quantity: "", currency: "", costBasis: "",
    charges: "", proceeds: "", taxableGain: "", term: "", treatment: "",
  }]);
  checkTrue("-1+HYPERLINK is neutralised", evil.includes(`"'-1+HYPERLINK(""http://x"")"`));
  checkTrue("+ and @ are neutralised", evil.includes(",'+1,'@SUM(A1),"));
  checkTrue("header names the taxable figure", csv.startsWith("instrument,symbol,acquiredOn,disposedOn,quantity,currency,costBasis,charges,proceeds,taxableGain"));
}

function sameRuleEverywhere() {
  section("D1/D2 — bars, split and estimate use one per-asset rule and sum to the total");
  const regime = new CapitalGainsTaxRegime();
  const classifier = new RealisedGainClassifier(regime);
  const user = UserId.from("user-gains");
  const mk = (cls: "gold" | "equity" | "foreign", sym: string): MarketInstrument => {
    const props = { id: InstrumentId.from(`i-${sym}`), userId: user, symbol: sym, name: sym,
      currency: cls === "foreign" ? Currency.USD : Currency.INR, exchange: null, assetAccountId: AccountId.create(), institutionId: null };
    return cls === "gold" ? new DigitalGold(props) : new ListedEquity(props);
  };
  const gold = mk("gold", "GOLD"), infy = mk("equity", "INFY"), aapl = mk("foreign", "AAPL");
  const byId = new Map([gold, infy, aapl].map((i) => [i.id.value, i]));
  const sale = (i: MarketInstrument, days: number, gain: string, on2 = "2026-12-10"): Disposal => ({
    lotId: null, instrumentId: i.id, quantity: Quantity.fromString("1"), acquiredOn: on(on2).plusDays(-days), disposedOn: on(on2),
    proceeds: inr("100"), costBasis: inr("50"), buyCharges: inr("0"), sellCharges: inr("0"), gain: inr(gain), holdingDays: DaySpan(days),
  });
  // Foreign sale already converted to ₹ (as StoredFxDisposalConverter returns it).
  const sales = [sale(gold, 400, "5920"), sale(infy, 400, "6510"), sale(aapl, 800, "3000"), sale(infy, 100, "-3340")];
  const bars = classifier.years(sales, (id) => byId.get(id));
  check("400-day gold is SHORT in the bars (24-month rule)", bars[0]?.shortTerm.toDecimalString(), "2580.00");
  check("bars long term = equity 400d + foreign 800d", bars[0]?.longTerm.toDecimalString(), "9510.00");
  const est = new CapitalGainsTaxEstimator().estimate(sales.map((d) => classifier.classify(d, byId.get(d.instrumentId.value))));
  check("400-day gold is SHORT in the estimate too", est.otherShortTerm.toDecimalString(), "5920.00");
  check("foreign gain counted, long term", est.otherLongTerm.toDecimalString(), "3000.00");
  const total = Money.total(sales.map((d) => d.gain));
  check("long + short + slab = hero total", est.longTermTotal.plus(est.shortTermTotal).plus(est.slab).toDecimalString(), total.toDecimalString());
  check("bars total = hero total", bars[0]?.total.toDecimalString(), total.toDecimalString());
  check("ledger/CSV term for the gold sale agrees", regime.termOf(regime.treatmentOf("DIGITAL_METALS", false), DaySpan(400)), "SHORT");
}

async function storedFxConversion() {
  section("D2 — foreign sale converted with its stored lot FX, else named as unconverted");
  const fx: ReportingCurrencyConverter = {
    async convert(amount, into) {
      const rate = Quantity.fromString("85");
      return Ok({ amount: rate.valueAt(Money.fromMinor(amount.minor, into)), resolution: { isStale: false, ratedOn: null, rate, userAsserted: true } });
    },
  } as ReportingCurrencyConverter;
  const base = {
    lotId: null, instrumentId: InstrumentId.from("i-aapl"), quantity: Quantity.fromString("1"), acquiredOn: on("2024-01-01"), disposedOn: on("2026-12-01"),
    proceeds: usd("200"), costBasis: usd("100"), buyCharges: usd("0"), sellCharges: usd("0"), gain: usd("100"), holdingDays: DaySpan(1065),
  };
  const r = await new StoredFxDisposalConverter(fx).toReporting([
    { ...base, lotFxRate: Quantity.fromString("80") } as Disposal,
    { ...base, lotFxRate: null } as Disposal,
  ], UserId.from("u"));
  check("stamped sale converted", r.converted.length, 1);
  check("₹ gain = 200×85 − 100×80", r.converted[0]?.gain.toDecimalString(), "9000.00");
  check("unstamped sale is reported, not dropped", r.unconverted.length, 1);
}

currencySplit();
identityProperty();
sameRuleEverywhere();
taxEstimate();
harvestPlanner();
remittance();
ledgerAndCsv();
void storedFxConversion().then(() => done());

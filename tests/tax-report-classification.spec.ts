/**
 * The tax report and the realised-gains screen classify disposals the same way:
 * both go through `classifyDisposal` (robustness review, round 2).
 *
 * Pure fakes, no database.
 */
import { UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Percentage, Quantity } from "@/core/numeric";
import { CalendarDate, FinancialYear } from "@/core/time";
import { AccountId } from "@/domain/accounts";
import { Etf, InstrumentId, SovereignGoldBond, type InstrumentProps, type MarketInstrument } from "@/domain/instruments";
import { LotId, type Disposal } from "@/domain/lots";
import { RealisedGains, classifyDisposal } from "@/app/investing.usecases";
import { TaxReport } from "@/app/reports.usecases";
import { check, checkTrue, done, section } from "./harness";

const on = (iso: string) => CalendarDate.parse(iso);
const inr = (v: string) => Money.fromRupees(v, Currency.INR);
const userId = UserId.from("user-tax-agree");
const holdingAccount = AccountId.create();

const props = (symbol: string): InstrumentProps => ({
  id: InstrumentId.from(`instrument-${symbol.toLowerCase()}`),
  userId,
  symbol,
  name: symbol,
  currency: Currency.INR,
  exchange: null,
  assetAccountId: holdingAccount,
});

const disposal = (instrument: MarketInstrument, acquired: string, sold: string, gain: string): Disposal => ({
  lotId: LotId.create(),
  instrumentId: instrument.id,
  quantity: Quantity.fromString("1"),
  acquiredOn: on(acquired),
  disposedOn: on(sold),
  proceeds: inr("100000").plus(inr(gain)),
  costBasis: inr("100000"),
  buyCharges: inr("0"),
  sellCharges: inr("0"),
  gain: inr(gain),
  holdingDays: on(acquired).daysUntil(on(sold)) as Disposal["holdingDays"],
});

// An SGB issued Aug-2018, eight-year tenor: held from issue and redeemed by RBI at maturity.
const sgb = new SovereignGoldBond(props("SGBAUG26"), { issuedOn: on("2018-08-01"), maturesOn: on("2026-08-01") });
// A gold ETF bought after 23-Jul-2024 and sold more than 12 months later (GOLD_LISTED, long-term).
const goldEtf = new Etf(props("GOLDBEES"), "GOLD");
// The same ETF, a lot sold inside 12 months: short-term.
const fy = FinancialYear.parse("2026-27");

const all = [
  disposal(sgb, "2018-08-01", "2026-08-01", "50000"),
  disposal(goldEtf, "2024-08-01", "2026-09-01", "20000"),
  disposal(goldEtf, "2026-01-05", "2026-10-01", "3000"),
];
const lots = { disposalsWithin: async () => all } as never;
const instruments = { list: async () => [sgb, goldEtf] } as never;
const rbiRedemption = (d: Disposal) => d.instrumentId.equals(sgb.id);

async function main() {
  section("TaxReport agrees with RealisedGains (classifyDisposal)");

  const gains = await new RealisedGains(lots, instruments).execute({ userId, financialYear: fy, rbiRedemption });
  if (!gains.ok) throw new Error("realised gains failed");
  const tax = await new TaxReport(lots, instruments).execute({
    userId,
    financialYear: fy,
    settings: { slabRate: Percentage.of("30"), totalIncome: inr("1500000"), residentStatus: "RESIDENT" },
    rbiRedemption,
  });
  if (!tax.ok) throw new Error(tax.error.message);

  const expected = all.map((d) => classifyDisposal(d.instrumentId.equals(sgb.id) ? sgb : goldEtf, d, { redeemedByRbi: rbiRedemption(d) }));
  check("SGB at maturity, held since issue: realised-gains says exempt", gains.value.classified[0].term, "EXEMPT");
  check("gold ETF post-Jul-2024 > 12 months: long-term", gains.value.classified[1].term, "LONG_TERM");
  check("gold ETF < 12 months: short-term", gains.value.classified[2].term, "SHORT_TERM");

  tax.value.events.forEach((event, index) => {
    check(`event ${index} category matches classifyDisposal`, event.taxCategory, expected[index].category);
    check(`event ${index} exemption matches classifyDisposal`, event.exemptReason ?? null, expected[index].exemptReason);
  });

  const termOf = (eventId: string) => tax.value.assessment.lines.find((line) => line.eventId === eventId)?.term;
  const ids = tax.value.events.map((e) => e.id);
  check("tax screen: SGB redemption is exempt", termOf(ids[0]), "EXEMPT");
  check("tax screen: gold ETF > 12 months is long-term", termOf(ids[1]), "LONG_TERM");
  // Short-term gold is taxed at slab; RealisedGains buckets SHORT_TERM and SLAB together, so this agrees.
  checkTrue("tax screen: gold ETF < 12 months is short-term (slab)", ["SHORT_TERM", "SLAB"].includes(termOf(ids[2]) ?? ""));
  checkTrue(
    "the exempt SGB gain carries no tax",
    tax.value.assessment.lines.filter((line) => line.eventId === ids[0]).every((line) => line.tax.isZero),
  );

  section("an SGB sold on the exchange is taxed on both screens");
  const sold = [disposal(sgb, "2018-08-01", "2026-08-01", "50000")];
  const soldLots = { disposalsWithin: async () => sold } as never;
  const soldTax = await new TaxReport(soldLots, instruments).execute({
    userId,
    financialYear: fy,
    settings: { slabRate: Percentage.of("30"), totalIncome: inr("1500000"), residentStatus: "RESIDENT" },
  });
  if (!soldTax.ok) throw new Error(soldTax.error.message);
  check("no exemption without an RBI redemption", soldTax.value.events[0].exemptReason ?? null, null);
  check("long-term on the tax screen", soldTax.value.assessment.lines[0]?.term, "LONG_TERM");

  done();
}

void main();

/**
 * D-R4-1: `RealisedGainsHistory` totals in INR. A USD sale with both rates is
 * converted and counted; a USD sale with no lot FX stamp is returned in
 * `unconverted` and left out of every bucket — and nothing throws.
 *
 * Pure fakes, no database.
 */
import { Ok, UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import { CalendarDate, FinancialYear } from "@/core/time";
import { InstrumentId, type InstrumentRepository } from "@/domain/instruments";
import type { InstitutionRepository } from "@/domain/institutions";
import type { Disposal, LotRepository } from "@/domain/lots";
import type { ReportingCurrencyConverter } from "@/app/investing.usecases";
import { RealisedGainsHistory } from "@/app/realised-history.usecases";
import { check, checkTrue, done, section } from "./harness";

const userId = UserId.from("user-d-r4-1");
const usd = (minor: bigint) => Money.fromMinor(minor, Currency.USD);
const inr = (minor: bigint) => Money.fromMinor(minor, Currency.INR);

const base = {
  lotId: null,
  quantity: Quantity.fromString("1"),
  acquiredOn: CalendarDate.of(2025, 5, 1),
  disposedOn: CalendarDate.of(2025, 8, 1),
  buyCharges: usd(0n),
  sellCharges: usd(0n),
  holdingDays: 92 as unknown as Disposal["holdingDays"],
};
// $100 bought at lot rate 85, sold for $120 at sale-date rate 86.
const converted: Disposal = {
  ...base,
  instrumentId: InstrumentId.from("instrument-aapl"),
  proceeds: usd(12_000n),
  costBasis: usd(10_000n),
  gain: usd(2_000n),
  lotFxRate: Quantity.fromString("85"),
};
const missing: Disposal = {
  ...base,
  instrumentId: InstrumentId.from("instrument-msft"),
  proceeds: usd(50_000n),
  costBasis: usd(40_000n),
  gain: usd(10_000n),
  lotFxRate: null,
};
// ₹1,000 INR sale, gain ₹200.
const rupeeSale: Disposal = {
  ...base,
  instrumentId: InstrumentId.from("instrument-tcs"),
  proceeds: inr(100_000n),
  costBasis: inr(80_000n),
  buyCharges: inr(0n),
  sellCharges: inr(0n),
  gain: inr(20_000n),
};

const lots = { disposalsWithin: async () => [converted, missing, rupeeSale] } as unknown as LotRepository;
const instruments = { list: async () => [] } as unknown as InstrumentRepository;
const institutions = { list: async () => [] } as unknown as InstitutionRepository;
const fx86: ReportingCurrencyConverter = {
  convert: async (amount) =>
    Ok({
      amount: Money.fromMinor(amount.minor * 86n, Currency.INR),
      resolution: { isStale: false, ratedOn: CalendarDate.of(2025, 8, 1), rate: Quantity.fromString("86") },
    }),
};

async function main() {
  section("D-R4-1: mixed INR + USD history totals in INR without throwing");
  const history = new RealisedGainsHistory(lots, instruments, institutions, fx86);
  for (const financialYear of [undefined, FinancialYear.startingIn(2025)]) {
    const label = financialYear ? financialYear.label : "all time";
    let out: Awaited<ReturnType<RealisedGainsHistory["execute"]>> | null = null;
    let threw = false;
    try {
      out = await history.execute({ userId, financialYear, asOf: CalendarDate.of(2026, 1, 1) });
    } catch {
      threw = true;
    }
    check(`${label}: no throw`, threw, false);
    checkTrue(`${label}: ok`, out?.ok === true);
    if (!out?.ok) continue;
    const t = out.value.total;
    check(`${label}: total currency INR`, t.total.currency.code, "INR");
    // Proceeds: $120 × 86 = ₹10,320 + ₹1,000 = ₹11,320.
    check(`${label}: proceeds include converted sale only`, t.proceeds.toDecimalString(), "11320.00");
    // Cost: $100 × 85 = ₹8,500 + ₹800 = ₹9,300.
    check(`${label}: cost`, t.costBasis.toDecimalString(), "9300.00");
    // Gain: 10,320 − 8,500 = ₹1,820 + ₹200 = ₹2,020.
    check(`${label}: total gain`, t.total.toDecimalString(), "2020.00");
    check(`${label}: two disposals counted`, t.disposals, 2);
    check(`${label}: one unconverted`, out.value.unconverted.length, 1);
    check(`${label}: it is the missing-rate sale`, out.value.unconverted[0]?.instrumentId.value, "instrument-msft");
    check(`${label}: year bucket excludes it`, out.value.years[0]?.disposals, 2);
  }

  section("D-R4-1: no fx port — every foreign sale unconverted, INR still totals");
  const noFx = await new RealisedGainsHistory(lots, instruments, institutions).execute({ userId, asOf: CalendarDate.of(2026, 1, 1) });
  checkTrue("ok", noFx.ok);
  if (noFx.ok) {
    check("total is INR sale only", noFx.value.total.total.toDecimalString(), "200.00");
    check("both USD sales unconverted", noFx.value.unconverted.length, 2);
  }
  done();
}

void main();

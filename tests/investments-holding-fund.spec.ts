/** investments-v3 T-holding — fund presenter (holding.md phase 4). */
import { Currency, Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { Days } from "@/core/units";
import { InstrumentId } from "@/domain/instruments";
import { Lot } from "@/domain/lots";
import type { StoredSchedule } from "@/app/investment-plans.usecases";
import { FundHoldingPresenter } from "@/ui/investments/holding/fund-holding-presenter";
import { HoldingLongTermPolicy } from "@/ui/investments/holding/holding-long-term-policy";
import { FundTrailingReturnCalculator } from "@/ui/investments/holding/fund-trailing-returns";
import { HoldingPriceChartScaler } from "@/ui/investments/holding/holding-price-chart-scaler";
import { check, checkTrue, done, section } from "./harness";

const on = (iso: string) => CalendarDate.parse(iso);
const inr = (v: string) => Money.fromRupees(v, Currency.INR);
const instrumentId = InstrumentId.from("instrument-ppfas");
const lot = (date: string, units: string) =>
  Lot.open({ instrumentId, acquiredOn: on(date), originalQuantity: Quantity.fromString(units), cost: inr("1000"), buyCharges: inr("0"), openedByTransactionId: `b-${date}` });

section("long-term units and next units to turn LT");
{
  const view = new FundHoldingPresenter(new HoldingLongTermPolicy(Days(365), false)).present({
    openLots: [lot("2024-01-05", "100"), lot("2026-03-05", "20"), lot("2026-03-05", "5.5"), lot("2026-06-05", "10")],
    schedules: [],
    asOf: on("2026-12-30"),
  });
  check("LT units = 100", view.longTermUnits?.toDecimalString(), "100");
  check("next LT units = 25.5", view.nextLongTerm?.units.toDecimalString(), "25.5");
  check("next LT date = 2027-03-06", view.nextLongTerm?.on.toISO(), "2027-03-06");
  check("no SIP → empty", view.sips.length, 0);
}

section("debt fund: no LT figure invented");
{
  const view = new FundHoldingPresenter(new HoldingLongTermPolicy(null, true)).present({ openLots: [lot("2020-01-01", "10")], schedules: [], asOf: on("2026-12-30") });
  check("longTermUnits null", view.longTermUnits, null);
  check("nextLongTerm null", view.nextLongTerm, null);
}

section("SIP strip from contribution schedule instalments");
{
  const schedule = {
    id: "s1", label: "PPFAS SIP", accountId: "a", instrumentId: instrumentId.value, institutionId: null, fundingAccountId: null, autoConfirm: false,
    terms: { target: "INSTRUMENT", startsOn: on("2026-09-05"), cadence: "MONTHLY", amount: inr("5000"), stepUp: null, endsOn: null, graceDays: 3 },
    actions: [
      { type: "PAID", dueOn: on("2026-09-05"), paidOn: on("2026-09-05"), amount: inr("5000") },
      { type: "PAID", dueOn: on("2026-11-05"), paidOn: on("2026-11-05"), amount: inr("5000") },
      { type: "PAID", dueOn: on("2026-12-05"), paidOn: on("2026-12-05"), amount: inr("5000") },
    ],
    createdOn: on("2026-09-01"),
  } as unknown as StoredSchedule;
  const view = new FundHoldingPresenter(new HoldingLongTermPolicy(Days(365), false)).present({ openLots: [], schedules: [schedule], asOf: on("2026-12-30") });
  const sip = view.sips[0]!;
  check("4 cells (Sep–Dec)", sip.cells.length, 4);
  check("3 paid of 4", `${sip.paid}/${sip.due}`, "3/4");
  check("missed Oct", sip.missedOn.map((d) => d.toISO()).join(), "2026-10-05");
  check("next due 2027-01-05", sip.nextDueOn?.toISO(), "2027-01-05");
  check("amount 5,000", sip.amount.toDecimalString(), "5000.00");
}

section("price chart scaler");
{
  const scaler = new HoldingPriceChartScaler(640, 220);
  check("needs two points", scaler.scale([{ on: "2026-01-01", closeMinor: 100 }], [], null), null);
  const g = scaler.scale(
    [{ on: "2026-01-01", closeMinor: 10000 }, { on: "2026-06-01", closeMinor: 20000 }],
    [{ on: "2026-03-01", side: "BUY", label: "b" }, { on: "2027-01-01", side: "SELL", label: "out of range" }],
    15000,
  )!;
  check("only in-range markers", g.markers.length, 1);
  checkTrue("average line inside the plot", g.averageY !== null && g.averageY > 0 && g.averageY < 220);
  checkTrue("path starts with M", g.path.startsWith("M"));
}

section("trailing returns from stored NAV");
{
  const calc = new FundTrailingReturnCalculator();
  // NAV 100 on 2023-12-29 → 121 on 2025-12-29 → 133.1 on 2026-12-29: 1Y 10%, 3Y CAGR (1.331)^(1/3) − 1 = 10%.
  const points = [
    { on: "2023-12-29", closeMinor: 10000 },
    { on: "2025-12-29", closeMinor: 12100 },
    { on: "2026-12-29", closeMinor: 13310 },
  ];
  const rows = calc.compute(points, on("2026-12-30"));
  check("labels", rows.map((row) => row.label).join(), "1Y,3Y,5Y,Since start");
  check("1Y = 10.0%", rows[0]!.ok && rows[0]!.rate.toFixed(1), "10.0");
  check("3Y CAGR = 10.0%", rows[1]!.ok && rows[1]!.rate.toFixed(1), "10.0");
  checkTrue("5Y unavailable (history too short)", !rows[2]!.ok);
  check("5Y reason names the start", !rows[2]!.ok && rows[2]!.because.includes("2023-12-29"), true);
  check("since start annualised 10.0%", rows[3]!.ok && rows[3]!.rate.toFixed(1), "10.0");
  // A gap: nearest NAV before the 1Y target is 40 days off → unavailable, not measured from a wrong date.
  const gappy = calc.compute([{ on: "2025-11-19", closeMinor: 10000 }, { on: "2026-12-29", closeMinor: 11000 }], on("2026-12-30"));
  checkTrue("1Y unavailable across a 40-day gap", !gappy[0]!.ok);
  const empty = calc.compute([], on("2026-12-30"));
  checkTrue("no history: all unavailable", empty.every((row) => !row.ok));
  const young = calc.compute([{ on: "2026-06-30", closeMinor: 10000 }, { on: "2026-12-29", closeMinor: 10500 }], on("2026-12-30"));
  check("under a year: since start absolute 5%", young[3]!.ok && !young[3]!.annualised && young[3]!.rate.toFixed(1), "5.0");
}

done();

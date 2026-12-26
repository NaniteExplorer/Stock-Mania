import { Currency, Money } from "@/core/money";
import { Days } from "@/core/units";
import { Percentage } from "@/core/numeric";
import { CalendarDate, FinancialYear } from "@/core/time";
import { UserId } from "@/core/kernel";
import { AccountId } from "@/domain/accounts";
import {
  TaxEngine,
  isLongTermHolding,
  type TaxableEvent,
  type TaxSettings,
} from "@/domain/tax";
import {
  InstrumentId,
  ListedEquity,
  SovereignGoldBond,
  isForeignListing,
  type InstrumentProps,
} from "@/domain/instruments";
import { check, section, done } from "./harness";

/**
 * Second-pass tax findings F16–F22, each pinned to the rule that settles it.
 *
 * Sources (retrieved 2026-12-25; full list in
 * _architecture/requirements/investments-robustness-review.md "Tax verification"):
 *   [MEMO]  Memorandum explaining the Finance (No. 2) Bill 2024,
 *           https://indiabudget.gov.in/budget2024-25/doc/memo.pdf — "Simplification
 *           and rationalisation of capital gains" and the Part III rate table.
 *   [S2]    §2(42A) as amended: "more than twelve / twenty-four months" — months.
 *   [47]    §47(viic), SGB redemption by RBI is not a transfer (secondary sources).
 */

const engine = new TaxEngine();
const rupees = (m: Money) => m.toDecimalString();
const on = CalendarDate.parse;
const SETTINGS: TaxSettings = {
  slabRate: Percentage.of("30"),
  totalIncome: Money.fromRupees("1500000"),
  residentStatus: "RESIDENT",
};

let seq = 0;
const sale = (over: Partial<TaxableEvent> & { onDate: CalendarDate; acquiredOn: CalendarDate }): TaxableEvent => {
  seq += 1;
  const proceeds = over.proceeds ?? Money.fromRupees("300000");
  const cost = over.costBasis ?? Money.fromRupees("200000");
  return {
    id: `v-${seq}`,
    kind: "CAPITAL_GAIN",
    taxCategory: "LISTED_EQUITY",
    instrumentId: "X",
    holdingDays: Days(over.acquiredOn.daysUntil(over.onDate)),
    proceeds,
    costBasis: cost,
    gain: proceeds.minus(cost),
    deductibleCharges: Money.zero(),
    fmvOnGrandfatherDate: null,
    sourceTransactionId: `t-${seq}`,
    sourceLotId: `l-${seq}`,
    ...over,
  };
};
const rateLine = (a: ReturnType<TaxEngine["assess"]>) => a.lines.filter((l) => l.rule === "IN.APPLY_RATE")[0];
const fy = FinancialYear.parse;

section("F16 — foreign equity: 24-month line, slab STCG, no §112A exemption [MEMO][S2]");

const usShort = engine.assess(fy("2025-26"), [
  sale({ taxCategory: "FOREIGN_EQUITY", acquiredOn: on("2024-07-01"), onDate: on("2025-09-01") }),
], SETTINGS);
check("14 months is short-term at slab", rateLine(usShort).term, "SLAB");
check("slab rate applies", rateLine(usShort).rate.toFixed(2), "30.00");
check("tax 30% of 1,00,000", rupees(rateLine(usShort).tax), "30000.00");

const usLong = engine.assess(fy("2025-26"), [
  sale({ taxCategory: "FOREIGN_EQUITY", acquiredOn: on("2023-06-01"), onDate: on("2025-09-01") }),
], SETTINGS);
check("27 months is long-term", rateLine(usLong).term, "LONG_TERM");
check("12.5% under §112", rateLine(usLong).rate.toFixed(2), "12.50");
check("no §112A exemption consumed", rupees(usLong.exemptionUsed), "0.00");
check("tax 12.5% of 1,00,000", rupees(rateLine(usLong).tax), "12500.00");

const userId = UserId.from("user-1");
const props = (over: Partial<InstrumentProps>): InstrumentProps => ({
  id: InstrumentId.from("i-1"),
  userId,
  symbol: "AAPL",
  name: "Apple",
  currency: Currency.INR,
  assetAccountId: AccountId.create(),
  ...over,
});
check("USD share is foreign", new ListedEquity(props({ currency: Currency.USD })).taxProfile().category, "FOREIGN_EQUITY");
check("NASDAQ listing is foreign", new ListedEquity(props({ exchange: "NASDAQ" })).taxProfile().category, "FOREIGN_EQUITY");
check("and pays no STT", new ListedEquity(props({ currency: Currency.USD })).taxProfile().securitiesTransactionTax, false);
check("NSE share stays Indian", new ListedEquity(props({ exchange: "NSE" })).taxProfile().category, "LISTED_EQUITY");
check("INR with no exchange stays Indian", isForeignListing("INR", null), false);

section("F17 — pre-Apr-2023 debt sold from 23 Jul 2024: 24 months, 12.5%, no indexation [MEMO]");

const debt = engine.assess(fy("2024-25"), [
  sale({ taxCategory: "DEBT_LEGACY", acquiredOn: on("2022-06-01"), onDate: on("2024-12-10") }),
], SETTINGS);
check("30 months is long-term", rateLine(debt).term, "LONG_TERM");
check("12.5%", rateLine(debt).rate.toFixed(2), "12.50");
check("no indexation line", debt.lines.some((l) => l.rule === "IN.INDEXATION_CII"), false);
check("tax 12.5% of 1,00,000", rupees(rateLine(debt).tax), "12500.00");

section("F18 — gold before 23 Jul 2024: 36 months, 20% with indexation [MEMO]");

// CII 2018-19 = 280, 2023-24 = 348. Indexed cost 2,00,000 × 348/280 = 2,48,571.43.
// Taxable 3,00,000 − 2,48,571.43 = 51,428.57 at 20% = 10,285.71.
const gold24 = engine.assess(fy("2023-24"), [
  sale({ taxCategory: "GOLD", acquiredOn: on("2019-03-01"), onDate: on("2024-03-15") }),
], SETTINGS);
check("5 years is long-term", rateLine(gold24).term, "LONG_TERM");
check("20%", rateLine(gold24).rate.toFixed(2), "20.00");
check("indexed", gold24.lines.some((l) => l.rule === "IN.INDEXATION_CII"), true);
check("taxable after indexation", rupees(rateLine(gold24).taxableAmount), "51428.57");

section("F19 — SGB redeemed by RBI is exempt; an exchange sale is not [47]");

const sgb = new SovereignGoldBond(
  props({ symbol: "SGB", name: "SGB 2016 I", exchange: "NSE" }),
  { issuedOn: on("2016-08-05"), maturesOn: on("2024-08-05") },
);
const reason = sgb.redemptionExemptReason({ disposedOn: on("2024-08-05"), redeemedByRbi: true, heldSinceIssue: true });
check("RBI redemption carries the reason", reason, "SGB_RBI_REDEMPTION");
check("an exchange sale carries none", sgb.redemptionExemptReason({ disposedOn: on("2024-08-05"), redeemedByRbi: false, heldSinceIssue: true }), null);
check(
  "from 1 Apr 2026 a secondary buyer's redemption is not exempt (UNVERIFIED rule)",
  sgb.redemptionExemptReason({ disposedOn: on("2026-06-01"), redeemedByRbi: true, heldSinceIssue: false }),
  null,
);
const redeemed = engine.assess(fy("2024-25"), [
  sale({ taxCategory: "GOLD_LISTED", acquiredOn: on("2016-08-05"), onDate: on("2024-08-05"), exemptReason: reason }),
], SETTINGS);
check("no tax on RBI redemption", rupees(redeemed.totalTax), "0.00");
check("states §47(viic)", redeemed.lines.some((l) => l.inputs.reason?.includes("47(viic)")), true);

section("F20 — listed gold (SGB on exchange, gold ETF): 12-month line from 23 Jul 2024 [MEMO]");

const listedGold = engine.assess(fy("2025-26"), [
  sale({ taxCategory: "GOLD_LISTED", acquiredOn: on("2024-03-01"), onDate: on("2025-09-01") }),
], SETTINGS);
check("18 months is long-term", rateLine(listedGold).term, "LONG_TERM");
check("12.5%", rateLine(listedGold).rate.toFixed(2), "12.50");
const physical = engine.assess(fy("2025-26"), [
  sale({ taxCategory: "GOLD", acquiredOn: on("2024-03-01"), onDate: on("2025-09-01") }),
], SETTINGS);
check("other gold at 18 months is still slab", rateLine(physical).term, "SLAB");

section("F21 — FY2024-25 §112A limit is ₹1.25L even for a May 2024 sale [MEMO Part III]");

const may = engine.assess(fy("2024-25"), [
  sale({ acquiredOn: on("2022-01-10"), onDate: on("2024-05-10"), proceeds: Money.fromRupees("400000"), costBasis: Money.fromRupees("100000") }),
], SETTINGS);
check("limit consumed is ₹1,25,000", rupees(may.exemptionUsed), "125000.00");
check("rate stays 10% (pre-23-Jul)", rateLine(may).rate.toFixed(2), "10.00");
check("tax 10% of 1,75,000", rupees(rateLine(may).tax), "17500.00");

section("F22 — holding counted in calendar months, leap-day safe [S2]");

check("2023-03-01 → 2024-03-01 (366 days) is exactly 12 months: not long-term",
  isLongTermHolding(on("2023-03-01"), on("2024-03-01"), Days(366), Days(365)), false);
check("one more day is long-term",
  isLongTermHolding(on("2023-03-01"), on("2024-03-02"), Days(367), Days(365)), true);
check("2024-02-29 + 12 months clamps to 2025-02-28: that day is not long-term",
  isLongTermHolding(on("2024-02-29"), on("2025-02-28"), Days(365), Days(365)), false);
check("2025-03-01 is",
  isLongTermHolding(on("2024-02-29"), on("2025-03-01"), Days(366), Days(365)), true);
check("24 months: 2023-01-15 → 2025-01-15 is not more than 24",
  isLongTermHolding(on("2023-01-15"), on("2025-01-15"), Days(731), Days(730)), false);
const leap = engine.assess(fy("2023-24"), [
  sale({ acquiredOn: on("2023-03-01"), onDate: on("2024-03-01") }),
], SETTINGS);
check("engine: the leap-year hold is short-term at 15%", rateLine(leap).rate.toFixed(2), "15.00");

done();

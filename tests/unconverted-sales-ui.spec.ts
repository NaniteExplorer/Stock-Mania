/**
 * Round 4: foreign sales with no FX rate are listed on the tax and realised-gains
 * screens, and nothing is shown when every sale converted.
 */
import { readFileSync } from "node:fs";
import { Currency, Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { InstrumentId } from "@/domain/instruments";
import type { Disposal } from "@/domain/lots";
import { unconvertedSalesView } from "../app/(root)/history/unconverted-sales";
import { check, section, done } from "./harness";

const usd = (minor: bigint) => Money.fromMinor(minor, Currency.USD);
const disposal = (lotFxRate: Quantity | null): Disposal => ({
  lotId: null,
  instrumentId: InstrumentId.from("instrument-aapl"),
  quantity: Quantity.fromString("2.5"),
  acquiredOn: CalendarDate.of(2024, 1, 10),
  disposedOn: CalendarDate.of(2025, 6, 3),
  proceeds: usd(50_012n),
  costBasis: usd(40_000n),
  buyCharges: usd(0n),
  sellCharges: usd(0n),
  gain: usd(10_012n),
  holdingDays: undefined as unknown as Disposal["holdingDays"],
  lotFxRate,
});

section("unconverted sales view");
check("empty list shows nothing", unconvertedSalesView([], () => "x") === null, true);
const one = unconvertedSalesView([disposal(null)], () => "Apple Inc");
check("singular title", one?.title === "1 sale in other currencies is not included in these totals — no exchange rate was available", true);
check("row is exact text", one?.rows[0].instrument === "Apple Inc" && one.rows[0].soldOn === "2025-06-03"
  && one.rows[0].units === "2.5" && one.rows[0].proceeds === "USD 500.12", true);
check("missing lot stamp reason", one?.rows[0].reason === "No exchange rate was stamped on the purchase", true);
const two = unconvertedSalesView([disposal(null), disposal(Quantity.fromString("83.1"))], () => undefined);
check("plural title", two?.title.startsWith("2 sales in other currencies are not included") === true, true);
check("sale-date reason", two?.rows[1].reason === "No USD rate for the sale date", true);
check("unknown name fallback", two?.rows[0].instrument === "Unknown holding", true);

section("both screens render the banner");
for (const page of ["app/(root)/history/page.tsx", "app/(root)/investments/history/page.tsx"]) {
  const src = readFileSync(page, "utf8");
  check(`${page} renders UnconvertedSalesBanner`, src.includes("<UnconvertedSalesBanner view={unconvertedSales} />"), true);
  check(`${page} reads unconverted`, src.includes(".unconverted"), true);
}
done();

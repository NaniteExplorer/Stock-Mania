/**
 * PLAT-001: the platforms rollup must never throw on a mixed-currency sum.
 * A missing or non-reporting-currency figure makes the total unknown (null).
 */
import { Currency, Money } from "@/core/money";
import { sumReporting } from "../app/(root)/platforms/totals";
import { check, done, section } from "./harness";

section("Platform totals");

const inr = (rupees: string) => Money.fromRupees(rupees, Currency.reporting);

check("sums reporting-currency values", sumReporting([inr("100.50"), inr("200.25")])?.toDecimalString(), inr("300.75").toDecimalString());
check("empty list is zero", sumReporting([])?.isZero, true);
check("a null value makes the total unknown", sumReporting([inr("1"), null]), null);

{
  const other = Currency.of("USD");
  let threw = false;
  let result: Money | null = inr("0");
  try {
    result = sumReporting([inr("1"), Money.fromRupees("1", other)]);
  } catch {
    threw = true;
  }
  check("a foreign-currency value does not throw", threw, false);
  check("a foreign-currency value makes the total unknown", result, null);
}

done();

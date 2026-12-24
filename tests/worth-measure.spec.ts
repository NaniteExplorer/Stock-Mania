/**
 * ViewWorth is the shared worth measure (worth-basis-consistency.md step 4): one call
 * returns the horizon breakdown, book net worth and the Book → Total reconciliation.
 * Worked example: cash 100 SHORT, pension 50 LONG, gold 80 market / 100 cost MID,
 * card 10 near → Net 170, Total 220, Book 240, valuation −20.
 */
import { Ok, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { AccountId } from "@/domain/accounts";
import { ViewWorth } from "@/app/investment-plans.usecases";
import { check, done, section } from "./harness";

const user = UserId.from("u1");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = (n: number, name: string, type: "ASSET" | "LIABILITY", subtype: string, rupees: string, code = `Assets:${name}`) => ({
  accountId: AccountId.from(id(n)), code, name, type, subtype, institution: null, isClosed: false, balance: Money.fromRupees(rupees), postingCount: 1,
});
const rs = (n: string) => Money.fromRupees(n);

/* eslint-disable @typescript-eslint/no-explicit-any */
function view(sheet: unknown[], valued: unknown[], holdingAccounts: number[]) {
  return new ViewWorth(
    { balanceSheet: async () => sheet } as any,
    { execute: async () => Ok({ valued }) } as any,
    { accountHorizons: async () => new Map(), holdingHorizons: async () => new Map() },
    { list: async () => holdingAccounts.map((n) => ({ assetAccountId: { value: id(n) } })) },
  );
}
const gold = (market: string | null) => ({ instrumentId: { value: "gold" }, label: "GOLD", reportingMarketValue: market === null ? null : rs(market), reportingCostBasis: rs("100") });
/* eslint-enable @typescript-eslint/no-explicit-any */

const base = [
  row(1, "Bank", "ASSET", "BANK", "100"),
  row(2, "EPF", "ASSET", "RETIREMENT", "50"),
  row(3, "Gold", "ASSET", "BROKERAGE", "100"),
  row(4, "Card", "LIABILITY", "CREDIT_CARD", "10", "Liabilities:Card"),
];
const asOf = CalendarDate.parse("2026-12-24");

section("worked example through ViewWorth");
{
  const out = await view(base, [gold("80")], [3]).execute({ userId: user, asOf });
  if (!out.ok) throw new Error(out.error.message);
  const { breakdown, book, reconciliation: r } = out.value;
  check("Net 170", breakdown.net.minor, 17000n);
  check("Total 220", breakdown.total.minor, 22000n);
  check("Book 240", book.minor, 24000n);
  check("valuation −20", r.valuation.minor, -2000n);
  check("residual 0", r.residual.minor, 0n);
}

section("unpriced holding: at cost, flagged, no valuation gap");
{
  const out = await view(base, [gold(null)], [3]).execute({ userId: user, asOf });
  if (!out.ok) throw new Error(out.error.message);
  check("Total = Book", out.value.breakdown.total.minor, out.value.book.minor);
  check("at-cost count", out.value.reconciliation.atCostCount, 1);
  check("at-cost amount", out.value.reconciliation.atCost.minor, 10000n);
}

section("unclassified + physical at book + transit excluded");
{
  const sheet = [...base, row(5, "Loan to friend", "ASSET", "OTHER_ASSET", "30"), row(6, "Flat", "ASSET", "REAL_ESTATE", "500"),
    row(7, "Transfers in Transit", "ASSET", "OTHER", "999", "Assets:Transfers in Transit")];
  const out = await view(sheet, [gold("80")], [3]).execute({ userId: user, asOf });
  if (!out.ok) throw new Error(out.error.message);
  const r = out.value.reconciliation;
  check("book leaves transit out: 240 + 30 + 500", out.value.book.minor, 77000n);
  check("unclassified named", r.unclassifiedCount, 1);
  check("unclassified amount", r.unclassified.minor, 3000n);
  check("flat listed at book", r.atBookCount, 1);
  check("identity", r.book.plus(r.valuation).minus(r.unclassified).plus(r.residual).minor, r.total.minor);
  check("residual 0", r.residual.minor, 0n);
}
done();

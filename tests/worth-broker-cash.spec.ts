/** ViewWorth: brokerage balances not tied to a holding count as Short broker cash; holding accounts never double count. */
import { Ok, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { AccountId } from "@/domain/accounts";
import { accountDefault, ViewWorth } from "@/app/investment-plans.usecases";
import { check, done, section } from "./harness";

const user = UserId.from("u1");
const CASH = "00000000-0000-4000-8000-0000000000c1";
const HOLD = "00000000-0000-4000-8000-0000000000a1";
const row = (id: string, name: string, rupees: string) => ({
  accountId: AccountId.from(id), code: `Assets:Investments:${name}`, name, type: "ASSET" as const, subtype: "BROKERAGE",
  institution: "Zerodha", isClosed: false, balance: Money.fromRupees(rupees), postingCount: 1,
});
/* eslint-disable @typescript-eslint/no-explicit-any */
const view = new ViewWorth(
  { balanceSheet: async () => [row(CASH, "Zerodha funds", "12000"), row(HOLD, "INFY", "50000")] } as any,
  { execute: async () => Ok({ valued: [] }) } as any,
  { accountHorizons: async () => new Map(), holdingHorizons: async () => new Map() },
  { list: async () => [{ assetAccountId: { value: HOLD } }] },
);
/* eslint-enable @typescript-eslint/no-explicit-any */

section("broker cash");
{
  const out = await view.execute({ userId: user, asOf: CalendarDate.parse("2026-12-13") });
  if (!out.ok) throw new Error(out.error.message);
  const lines = out.value.lines;
  check("only the cash account is a line", lines.map((l) => l.id).join(","), CASH);
  check("labelled as broker cash", lines[0]?.group, "BROKER CASH");
  check("defaults to Short", lines[0]?.horizon, "SHORT");
  check("name says cash", lines[0]?.name, "Zerodha funds · cash");
}
section("defaults");
check("TDS / receivables default to Mid", accountDefault("RECEIVABLE", "ASSET"), "MID");
check("broker cash defaults to Short", accountDefault("BROKERAGE", "ASSET"), "SHORT");
done();

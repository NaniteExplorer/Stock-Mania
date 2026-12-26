/**
 * Batch J2 (investments robustness review): F34 metal BUY consideration wiring,
 * F36 holding-account guard inside the schedule use cases, and P10-4 instrument-bound
 * SIP instalments recorded as RecordBuy purchases with exact Money/Quantity.
 */
import { readFileSync } from "node:fs";
import { Err, Ok, UserId, ValidationError } from "@/core/kernel";
import { Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import type { ScheduleAction } from "@/domain/contribution-schedule";
import type { RecordBuyInput } from "@/app/investing.usecases";
import {
  AutoPostDueInstalments, ConfirmInstalment, HOLDING_ACCOUNT_REFUSAL, PURCHASE_NEEDED, type StoredSchedule,
} from "@/app/investment-plans.usecases";
import { metalPricing } from "../app/(root)/investments/new/metal-identity";
import { sipFundOptions } from "../app/(root)/investments/schedules/schedule-targets";
import { check, checkDeep, done, section } from "./harness";

const on = CalendarDate.parse;
const user = UserId.from("u1");
const BANK = "00000000-0000-4000-8000-00000000ba4c";
const HOLDING = "00000000-0000-4000-8000-00000000f00d";
const FUND = "00000000-0000-4000-8000-0000000000f1";

function schedule(over: Partial<StoredSchedule> = {}): StoredSchedule {
  return {
    id: "s1", label: "Flexi cap SIP", accountId: HOLDING, instrumentId: null, institutionId: null,
    fundingAccountId: BANK, autoConfirm: true,
    terms: { target: "SIP", startsOn: on("2026-12-05"), cadence: "MONTHLY", amount: Money.fromRupees("5000.37"), stepUp: null, endsOn: null, graceDays: 3 },
    actions: [], createdOn: on("2026-01-01"),
    ...over,
  };
}

function world(schedules: StoredSchedule[], holdings: string[]) {
  const appended: { action: ScheduleAction; txn: string | null }[] = [];
  const transfers: unknown[] = [];
  const buys: RecordBuyInput[] = [];
  let buyFails = false;
  const reader = { list: async () => schedules.map((s) => ({ ...s, actions: [...s.actions, ...appended.map((a) => a.action)] })) };
  const writer = {
    append: async (_u: UserId, _id: string, action: ScheduleAction, txn: string | null = null) => { appended.push({ action, txn }); },
    postedTransactionFor: async () => null,
  };
  const record = { execute: async (i: unknown) => { transfers.push(i); return Ok({ transactionId: { value: `t${transfers.length}` }, kind: "TRANSFER", warnings: [] }); } };
  const buyer = {
    execute: async (i: RecordBuyInput) => {
      if (buyFails) return Err(new ValidationError("Not enough cash in the account.", { fromAccountId: ["Insufficient"] }));
      buys.push(i);
      return Ok({ transactionId: `b${buys.length}`, lotId: "l1", costBasis: i.consideration!, cashPaid: i.consideration! });
    },
  };
  const holdingPort = { holdingAccountIds: async () => new Set(holdings) as ReadonlySet<string> };
  const clock = { now: () => new Date("2026-12-13T06:00:00Z"), today: () => "2026-12-13" };
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const confirm = new ConfirmInstalment(reader as any, writer as any, record as any, buyer, holdingPort);
  const auto = new AutoPostDueInstalments({ listUserIds: async () => [user] }, reader as any, () => writer as any, record as any, clock, holdingPort);
  /* eslint-enable @typescript-eslint/no-explicit-any */
  return { appended, transfers, buys, confirm, auto, failBuys: () => { buyFails = true; } };
}

const ask = { userId: user, scheduleId: "s1", dueOn: on("2026-12-05"), asOf: on("2026-12-13") };

section("F36: a cash schedule into a holding account is refused by the use cases");
{
  const w = world([schedule()], [HOLDING]);
  const confirmed = await w.confirm.execute(ask);
  checkDeep("confirm is SKIPPED with the refusal", confirmed.ok && confirmed.value, { status: "SKIPPED", reason: HOLDING_ACCOUNT_REFUSAL });
  const report = await w.auto.execute();
  check("daily job posts nothing", `${report.posted}/${report.skipped}`, "0/1");
  check("no transfer reached the ledger", w.transfers.length, 0);
  check("nothing marked paid", w.appended.length, 0);
}

section("F36: a cash schedule into a bank/RD account still posts");
{
  const w = world([schedule({ accountId: "00000000-0000-4000-8000-0000000000dd" })], [HOLDING]);
  const report = await w.auto.execute();
  check("posted", report.posted, 1);
}

section("P10-4: the daily job never auto-posts an instrument-bound SIP");
{
  const w = world([schedule({ instrumentId: FUND })], [HOLDING]);
  const report = await w.auto.execute();
  check("skipped, not posted", `${report.posted}/${report.skipped}`, "0/1");
  check("no buy and no transfer", w.buys.length + w.transfers.length, 0);
}

section("P10-4: confirm without NAV/units asks for them");
{
  const w = world([schedule({ instrumentId: FUND })], [HOLDING]);
  const r = await w.confirm.execute(ask);
  checkDeep("SKIPPED with the prompt", r.ok && r.value, { status: "SKIPPED", reason: PURCHASE_NEEDED });
}

section("P10-4: confirm records a RecordBuy with exact Money/Quantity");
{
  const w = world([schedule({ instrumentId: FUND })], [HOLDING]);
  const units = Quantity.fromString("58.532");
  const nav = Money.fromRupees("85.43");
  const r = await w.confirm.execute({ ...ask, purchase: { units, nav } });
  checkDeep("POSTED with the buy's transaction id", r.ok && r.value, { status: "POSTED", transactionId: "b1" });
  const buy = w.buys[0]!;
  check("instrument", buy.instrumentId.value, FUND);
  check("cash from the funding account", buy.fromAccountId.value, BANK);
  check("quantity is the exact units", buy.quantity.equals(units), true);
  check("price is the NAV", buy.pricePerUnit.equals(nav), true);
  check("consideration is the instalment, to the paisa", buy.consideration?.minor, 500037n);
  check("traded on the due date", buy.tradedOn.toISO(), "2026-12-05");
  check("round 2: deterministic idempotency key (schedule + due date)", buy.idempotencyKey, "sip:s1:2026-12-05");
  check("no cash transfer posted", w.transfers.length, 0);
  check("PAID carries the buy id", `${w.appended[0]?.action.type}:${w.appended[0]?.txn}`, "PAID:b1");
  const again = await w.confirm.execute({ ...ask, purchase: { units, nav } });
  checkDeep("second confirm is ALREADY_POSTED", again.ok && again.value, { status: "ALREADY_POSTED" });
  check("still one buy", w.buys.length, 1);
}

section("P10-4: a RecordBuy refusal is surfaced and nothing is marked paid");
{
  const w = world([schedule({ instrumentId: FUND })], [HOLDING]);
  w.failBuys();
  const r = await w.confirm.execute({ ...ask, purchase: { units: Quantity.fromString("1"), nav: Money.fromRupees("10") } });
  checkDeep("SKIPPED with the use-case message", r.ok && r.value, { status: "SKIPPED", reason: "Not enough cash in the account." });
  check("not marked paid", w.appended.length, 0);
}

section("SIP fund options are funds and ETFs only");
{
  checkDeep("filters kinds", sipFundOptions([
    { id: "a", name: "Flexi", kind: "MUTUAL_FUND" }, { id: "b", name: "Nifty BeES", kind: "ETF" },
    { id: "c", name: "INFY", kind: "LISTED_EQUITY" }, { id: "d", name: "Gold", kind: "PRECIOUS_METAL" },
  ]).map((f) => f.id), ["a", "b"]);
}

section("F34: the metal BUY passes the receipt's exact consideration");
{
  const priced = metalPricing({ side: "BUY", grams: "3", total: "100", charges: [] });
  check("pricing ok", priced.ok, true);
  if (priced.ok) {
    const consideration = Money.fromMinor(priced.value.considerationMinor);
    check("consideration is exactly ₹100.00", consideration.minor, 10000n);
    check("grams × rounded rate is ₹99.99 (the F34 bug)", priced.value.ratePerGramMinor * 3n, 9999n);
  }
  const source = readFileSync("app/(root)/investments/catalog-actions.ts", "utf8");
  check("consideration from the bigint, no Number()", source.includes("consideration: Money.fromMinor(priced.value.considerationMinor, currency)"), true);
  check("consideration passed to recordBuy", /recordBuy\.execute\(\{[\s\S]*?consideration,[\s\S]*?\}\)/.test(source), true);
  check("idempotencyKey accepted", source.includes("idempotencyKey: z.string().trim().max(64).optional()"), true);
  check("refusals mapped via refusalState", source.includes("return refusalState(result.error"), true);
}

done();

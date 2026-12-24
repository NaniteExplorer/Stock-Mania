/**
 * Retirement funding reads Total worth from the shared worth measure
 * (worth-basis-consistency.md step 7; MEMORY 2026-12-13). Made-up figures.
 */
import { Err, Ok, UserId, ValidationError } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { CalendarDate, DateRange } from "@/core/time";
import { Count } from "@/core/units";
import { AccountId } from "@/domain/accounts";
import { reconcile, worth, type WorthItem } from "@/domain/horizon";
import type { Measurement } from "@/domain/scoring/composite";
import { INDICATORS } from "@/domain/scoring/indicators";
import { scoreCard } from "@/domain/scoring/score-card";
import type { AccountBalance, MonthlyFlow } from "@/domain/transactions";
import { METHOD_CHANGES, StandingMeasurements, type StandingSources } from "@/app/standing.usecases";
import { buildStandingView } from "../app/(root)/standing/standing-model";
import { check, checkTrue, done, section } from "./harness";

const INR = Currency.of("INR");
const on = (iso: string) => CalendarDate.parse(iso);
const rs = (n: number) => Money.fromRupees(String(n));
const me = UserId.from("u-independence");
const today = on("2026-12-24");

const flows = new Map<string, MonthlyFlow>();
for (let c = on("2025-12-01"), i = 0; i < 12; i += 1, c = c.plusMonths(1)) flows.set(c.toMonthKey(), { month: c.toMonthKey(), income: rs(100000), expense: rs(50000) });

let n = 0;
const row = (name: string, type: "ASSET" | "LIABILITY", subtype: string, balance: Money): AccountBalance => ({
  accountId: AccountId.from(`00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`), code: `X:${name}`, name, type, subtype, institution: null, isClosed: false, balance, postingCount: Count(1),
});

type WorthSource = NonNullable<StandingSources["worth"]>;
function sources(sheet: AccountBalance[], worthSource?: WorthSource): StandingSources {
  return {
    balances: {
      async monthlyFlows(_u: UserId, range: DateRange) { return range.months().map((m) => flows.get(m.start.toMonthKey()) ?? { month: m.start.toMonthKey(), income: Money.zero(INR), expense: Money.zero(INR) }); },
      async balanceSheet() { return sheet; },
    } as unknown as StandingSources["balances"],
    async liquidAssets() { return rs(0); },
    async monthlyService() { return new Map(); },
    insurance: { async list() { return []; }, async declarations() { return []; } },
    commitments: { async list() { return []; } },
    ...(worthSource ? { worth: worthSource } : {}),
  };
}
const measureOf = (items: WorthItem[], book: Money, holdingsAtBook: Money, holdingsAtMarket: Money, atCostCount = 0): WorthSource => async () => {
  const breakdown = worth(items, INR);
  return Ok({ breakdown, reconciliation: reconcile(breakdown, { book, holdingsAtBook, holdingsAtMarket, atCostCount }) });
};
async function run(s: StandingSources) {
  const r = await new StandingMeasurements(s).execute({ userId: me, today });
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}
const value = (m: Measurement | undefined) => (m?.state === "measured" ? Number(m.value) : m?.state);
const reason = (m: Measurement | undefined) => (m?.state === "unknown" ? m.reason : "");

// Book: bank 3L + broker (cost) 3L = 6L. Total: bank 3L + holdings at market 9L = 12L. 6L of yearly outgo.
const sheet = [row("Bank", "ASSET", "BANK", rs(300000)), row("Broker", "ASSET", "BROKERAGE", rs(300000))];
const items: WorthItem[] = [{ side: "ASSET", horizon: "SHORT", value: rs(300000) }, { side: "ASSET", horizon: "MID", value: rs(900000) }];

section("book ≠ Total: the multiple is Total-based");
{
  const out = await run(sources(sheet, measureOf(items, rs(600000), rs(300000), rs(900000))));
  check("12L ÷ 6L = 2 (book would give 1)", value(out.measurements.get("independence-multiple")), 2);
}

section("unclassified asset: left out of Total and reported, never guessed");
{
  const withUnset: WorthItem[] = [...items, { side: "ASSET", horizon: null, value: rs(600000) }];
  const out = await run(sources(sheet, measureOf(withUnset, rs(1200000), rs(300000), rs(900000))));
  check("still 12L ÷ 6L", value(out.measurements.get("independence-multiple")), 2);
  checkTrue("limitation names the unclassified asset", out.limitations.some((t) => t.includes("1 asset with no horizon")));
}

section("unpriced holding counted at cost is flagged");
{
  const out = await run(sources(sheet, measureOf(items, rs(600000), rs(300000), rs(900000), 1)));
  checkTrue("limitation says at cost", out.limitations.some((t) => t.includes("counted at cost")));
}

section("foreign-currency balance: unknown, as before, and the worth source is not asked");
{
  let asked = 0;
  const usd = row("US brokerage", "ASSET", "BROKERAGE", Money.fromRupees("1000", Currency.of("USD")));
  const out = await run(sources([...sheet, usd], async (u, d) => { asked += 1; return measureOf(items, rs(0), rs(0), rs(0))(u, d); }));
  check("unknown", out.measurements.get("independence-multiple")?.state, "unknown");
  checkTrue("names the account, no conversion", reason(out.measurements.get("independence-multiple")).includes("US brokerage") && reason(out.measurements.get("independence-multiple")).includes("no conversion"));
  check("worth source not called", asked, 0);
}

section("worth measure fails: unknown with the reason, never a zero");
{
  const out = await run(sources(sheet, async () => Err(new ValidationError("price book offline"))));
  check("unknown", out.measurements.get("independence-multiple")?.state, "unknown");
  checkTrue("reason", reason(out.measurements.get("independence-multiple")).includes("price book offline"));
}

section("no worth source (specs): Total from account rows with default horizons");
{
  const out = await run(sources([row("Bank", "ASSET", "BANK", rs(600000)), row("Odd", "ASSET", "OTHER_ASSET", rs(600000))]));
  check("6L ÷ 6L, the unclassified row left out", value(out.measurements.get("independence-multiple")), 1);
}

section("indicator text cites the settled basis");
{
  const indicator = INDICATORS.find((i) => i.id === "independence-multiple")!;
  checkTrue("formula says Total worth at market", indicator.formula.includes("Total worth") && indicator.formula.includes("at market"));
}

section("method marker (Q5): dated note shown as text; level move explained");
{
  check("switch dated 2026-12-24", METHOD_CHANGES[0]?.on.toISO(), "2026-12-24");
  const out = await run(sources(sheet, measureOf(items, rs(600000), rs(300000), rs(900000))));
  check("one method change announced today", out.methodChanges?.length, 1);
  const view = buildStandingView({ card: scoreCard(out.measurements, out.facts, "UPPER"), measurements: out.measurements, previous: "UPPER", oldestInput: out.oldestInput, today, limitations: out.limitations, methodChanges: out.methodChanges });
  checkTrue("note is a sentence of text", view.methodNotes[0]?.includes("Total worth") ?? false);
  const later = await new StandingMeasurements(sources(sheet, measureOf(items, rs(600000), rs(300000), rs(900000)))).execute({ userId: me, today: on("2027-06-01") });
  check("not announced after the window", later.ok ? later.value.methodChanges?.length : -1, 0);
}
done();

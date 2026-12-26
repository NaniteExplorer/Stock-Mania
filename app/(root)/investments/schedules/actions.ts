"use server";

import { revalidatePath } from "next/cache";
import { Money } from "@/core/money";
import { Percentage, Quantity } from "@/core/numeric";
import type { Cadence } from "@/core/recurrence";
import { CalendarDate } from "@/core/time";
import { todayInIST } from "@/core/time/today";
import type { ScheduleAction, ScheduleTarget, StepUp } from "@/domain/contribution-schedule";
import { UserId } from "@/core/kernel";
import { services } from "@/infra/container";
import { HOLDING_ACCOUNT_REFUSAL, isHoldingAccount, SIP_FUND_KINDS } from "./schedule-targets";

export type ScheduleFormState = { ok: boolean; message: string | null; error: string | null };

const TARGETS: readonly ScheduleTarget[] = ["SIP", "RD", "NPS", "PPF", "EPF"];
const CADENCES: readonly Cadence[] = ["MONTHLY", "QUARTERLY", "HALF_YEARLY", "ANNUAL"];
const INTENTS = ["OVERRIDE", "SKIP", "PAID", "CHANGE_AMOUNT", "PAUSE", "STOP", "RESUME"] as const;
type Intent = (typeof INTENTS)[number];

class InputError extends Error {}

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

function date(form: FormData, name: string, label: string): CalendarDate {
  const value = text(form, name);
  try { return CalendarDate.parse(value); } catch { throw new InputError(`${label} must be a date.`); }
}

function amount(form: FormData, name: string, label: string): Money {
  const value = text(form, name).replace(/[₹,\s]/g, "");
  let money: Money;
  try { money = Money.fromRupees(value); } catch { throw new InputError(`${label} must be an amount in rupees.`); }
  if (!money.isPositive) throw new InputError(`${label} must be more than zero.`);
  return money;
}

function fail(error: unknown): ScheduleFormState {
  if (error instanceof InputError) return { ok: false, message: null, error: error.message };
  if (error instanceof RangeError || error instanceof TypeError) return { ok: false, message: null, error: error.message };
  throw error;
}

/** Asset accounts that belong to an instrument (F36). */
async function holdingAccountIds(userId: UserId): Promise<ReadonlySet<string>> {
  const instruments = await services().repositories.instruments.list(userId, { includeClosed: true });
  return new Set(instruments.map((i) => i.assetAccountId.value));
}

/** P10-4: the fund a SIP buys, and the holding account its units land in. */
async function sipFund(userId: UserId, instrumentId: string): Promise<{ instrumentId: string; accountId: string }> {
  const instruments = await services().repositories.instruments.list(userId, { includeClosed: false });
  const fund = instruments.find((i) => i.id.value === instrumentId && SIP_FUND_KINDS.has(i.kind));
  if (!fund) throw new InputError("Choose a mutual fund or ETF you hold.");
  return { instrumentId: fund.id.value, accountId: fund.assetAccountId.value };
}

/** NAV and units from the statement; both or neither (P10-4). */
function purchase(form: FormData): { units: Quantity; nav: Money } | undefined {
  const navText = text(form, "nav").replace(/[₹,\s]/g, "");
  const unitsText = text(form, "units").replace(/[,\s]/g, "");
  if (!navText && !unitsText) return undefined;
  if (!navText) throw new InputError("Enter the NAV the units were allotted at.");
  if (!unitsText) throw new InputError("Enter the units allotted.");
  let units: Quantity;
  try { units = Quantity.fromString(unitsText); } catch { throw new InputError("Units must be a number, like 12.345."); }
  if (!units.isPositive) throw new InputError("Units allotted must be more than zero.");
  let nav: Money;
  try { nav = Money.fromRupees(navText); } catch { throw new InputError("NAV must be an amount in rupees, like 85.42."); }
  if (!nav.isPositive) throw new InputError("NAV must be more than zero.");
  return { units, nav };
}

function done(message: string): ScheduleFormState {
  revalidatePath("/investments/schedules");
  return { ok: true, message, error: null };
}

/** Parses one owner action from the manage panel. */
async function parseScheduleAction(form: FormData, today: CalendarDate): Promise<{ intent: Intent; action: ScheduleAction }> {
  const intent = text(form, "intent") as Intent;
  if (!INTENTS.includes(intent)) throw new InputError("Unknown change.");
  switch (intent) {
    case "OVERRIDE": return { intent, action: { type: "OVERRIDE", dueOn: date(form, "dueOn", "Due date"), amount: amount(form, "amount", "Amount") } };
    case "SKIP": return { intent, action: { type: "SKIP", dueOn: date(form, "dueOn", "Due date") } };
    case "PAID": return { intent, action: { type: "PAID", dueOn: date(form, "dueOn", "Due date"), paidOn: date(form, "paidOn", "Paid on"), amount: amount(form, "amount", "Amount paid") } };
    case "CHANGE_AMOUNT": return { intent, action: { type: "CHANGE_AMOUNT", from: date(form, "from", "From"), amount: amount(form, "amount", "New amount") } };
    case "PAUSE": {
      const months = Number(text(form, "months"));
      if (!Number.isInteger(months) || months < 1 || months > 6) throw new InputError("Pause for 1 to 6 months.");
      const from = date(form, "from", "Pause from");
      return { intent, action: { type: "PAUSE", from, until: from.plusMonths(months).plusDays(-1) } };
    }
    case "STOP": return { intent, action: { type: "STOP", on: text(form, "on") ? date(form, "on", "Stop on") : today } };
    case "RESUME": return { intent, action: { type: "RESUME", on: text(form, "on") ? date(form, "on", "Resume on") : today } };
  }
}

export async function actOnScheduleAction(_previous: ScheduleFormState | null, form: FormData): Promise<ScheduleFormState> {
  try {
    const scheduleId = text(form, "scheduleId");
    if (!scheduleId) throw new InputError("Choose a schedule.");
    const { action } = await parseScheduleAction(form, todayInIST());
    const w = await services().plans.writes();
    const result = await w.actOnSchedule.execute({ userId: w.userId, scheduleId, action });
    if (!result.ok) return { ok: false, message: null, error: result.error.message };
    return done("Saved.");
  } catch (error) {
    return fail(error);
  }
}

export async function createScheduleAction(_previous: ScheduleFormState | null, form: FormData): Promise<ScheduleFormState> {
  try {
    const label = text(form, "label");
    if (!label) throw new InputError("Give the schedule a name.");
    const target = text(form, "target") as ScheduleTarget;
    if (!TARGETS.includes(target)) throw new InputError("Choose what this schedule pays into.");
    const cadence = text(form, "cadence") as Cadence;
    if (!CADENCES.includes(cadence)) throw new InputError("Choose how often it falls due.");
    const chosenFund = text(form, "instrumentId");
    if (chosenFund && target !== "SIP") throw new InputError("Only a SIP can buy units of a fund.");
    const fundingAccountId = text(form, "fundingAccountId") || null;
    if (chosenFund && !fundingAccountId) throw new InputError("Choose the bank account the SIP is paid from.");
    const typedAccount = text(form, "accountId");
    if (!chosenFund && !typedAccount) throw new InputError("Choose the account it pays into, or the fund a SIP buys.");
    const startsOn = date(form, "startsOn", "First due date");
    const endsOn = text(form, "endsOn") ? date(form, "endsOn", "Ends on") : null;
    if (endsOn && endsOn.isBefore(startsOn)) throw new InputError("A schedule cannot end before it starts.");
    const graceText = text(form, "graceDays") || "3";
    const graceDays = Number(graceText);
    if (!Number.isInteger(graceDays) || graceDays < 0 || graceDays > 31) throw new InputError("Grace days must be a whole number from 0 to 31.");
    const stepText = text(form, "stepUpPercent");
    let stepUp: StepUp | null = null;
    if (stepText) {
      let percent: Percentage;
      try { percent = Percentage.of(stepText); } catch { throw new InputError("Step-up must be a percentage, like 10."); }
      if (percent.isNegative || percent.isZero) throw new InputError("Step-up must be more than zero.");
      stepUp = { kind: "PERCENT", percent };
    }
    const w = await services().plans.writes();
    const fund = chosenFund ? await sipFund(w.userId, chosenFund) : null;
    const accountId = fund?.accountId ?? typedAccount;
    if (!fund && isHoldingAccount(accountId, await holdingAccountIds(w.userId))) throw new InputError(HOLDING_ACCOUNT_REFUSAL);
    const result = await w.createSchedule.execute({
      userId: w.userId,
      schedule: {
        label, accountId, instrumentId: fund?.instrumentId ?? null, institutionId: null, fundingAccountId,
        // A fund SIP needs NAV and units on each confirm, so it is never auto-posted.
        autoConfirm: !fund && form.get("autoConfirm") === "on",
        terms: { target, startsOn, cadence, amount: amount(form, "amount", "Amount"), stepUp, endsOn, graceDays },
      },
    });
    if (!result.ok) return { ok: false, message: null, error: result.error.message };
    return done(`${label} scheduled.`);
  } catch (error) {
    return fail(error);
  }
}

/**
 * One tap: posts a due instalment, then marks it paid. A cash schedule posts a
 * transfer; a fund SIP records a buy of the NAV/units typed here (P10-4). The use
 * case refuses a cash posting into a holding account (F36).
 */
export async function confirmInstalmentAction(_previous: ScheduleFormState | null, form: FormData): Promise<ScheduleFormState> {
  try {
    const scheduleId = text(form, "scheduleId");
    if (!scheduleId) throw new InputError("Choose a schedule.");
    const dueOn = date(form, "dueOn", "Due date");
    const bought = purchase(form);
    const w = await services().plans.writes();
    const result = await w.confirmInstalment.execute({ userId: w.userId, scheduleId, dueOn, asOf: todayInIST(), purchase: bought });
    if (!result.ok) return { ok: false, message: null, error: result.error.message };
    const outcome = result.value;
    if (outcome.status === "SKIPPED") return { ok: false, message: null, error: outcome.reason };
    if (outcome.status === "POSTED" && bought) revalidatePath("/investments");
    return done(outcome.status === "POSTED" ? (bought ? "Units recorded and posted to your ledger." : "Posted to your ledger.") : "Already posted.");
  } catch (error) {
    return fail(error);
  }
}

/**
 * Auto-posting of schedule instalments into the ledger (investments redesign,
 * step 7b): posts a transfer per due instalment, records PAID with the
 * transaction id, never posts twice, and leaves non-auto schedules alone.
 */
import { Ok, Err, ValidationError, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import type { ScheduleAction } from "@/domain/contribution-schedule";
import {
  AutoPostDueInstalments, ConfirmInstalment, instalmentFingerprint,
} from "@/app/investment-plans.usecases";
import type { StoredSchedule } from "@/infra/investment-plans";
import { check, checkDeep, done, section } from "./harness";

const on = CalendarDate.parse;
const user = UserId.from("u1");

function schedule(over: Partial<StoredSchedule> & { startsOn?: CalendarDate } = {}): StoredSchedule {
  const { startsOn, ...rest } = over;
  const base: StoredSchedule = {
    id: "s1", label: "Flexi cap SIP", accountId: "00000000-0000-4000-8000-00000000f00d", instrumentId: null, institutionId: null,
    fundingAccountId: "00000000-0000-4000-8000-00000000ba4c", autoConfirm: true,
    terms: { target: "SIP", startsOn: on("2026-10-05"), cadence: "MONTHLY", amount: Money.fromRupees("5000"), stepUp: null, endsOn: null, graceDays: 3 },
    actions: [],
    createdOn: on("2026-01-01"),
    ...rest,
  };
  return startsOn ? { ...base, terms: { ...base.terms, startsOn } } : base;
}

/** In-memory stand-ins: the ledger dedupes on fingerprint like RecordTransaction does. */
function world(schedules: StoredSchedule[]) {
  const ledger = new Map<string, { id?: string; from: string; to: string; amount: string; postedOn: string }>();
  const appended: { scheduleId: string; action: ScheduleAction; txn: string | null }[] = [];
  let n = 0;
  const reader = { list: async () => schedules.map((s) => ({ ...s, actions: [...s.actions, ...appended.filter((a) => a.scheduleId === s.id).map((a) => a.action)] })) };
  const writer = {
    append: async (_u: UserId, scheduleId: string, action: ScheduleAction, txn: string | null = null) => { appended.push({ scheduleId, action, txn }); },
    postedTransactionFor: async (_u: UserId, fingerprint: string) => ledger.get(fingerprint)?.id ?? null,
  };
  const record = {
    execute: async (i: { fromAccountId: { value: string }; toAccountId: { value: string }; amount: Money; postedOn: CalendarDate; fingerprint: string }) => {
      if (ledger.has(i.fingerprint)) return Err(new ValidationError("This transaction is already recorded.", { fingerprint: ["Duplicate"] }));
      n += 1;
      ledger.set(i.fingerprint, { id: `t${n}`, from: i.fromAccountId.value, to: i.toAccountId.value, amount: i.amount.toString(), postedOn: i.postedOn.toISO() });
      return Ok({ transactionId: { value: `t${n}` }, kind: "TRANSFER", warnings: [] });
    },
  };
  const clock = { now: () => new Date("2026-12-13T06:00:00Z"), today: () => "2026-12-13" };
  const owners = { listUserIds: async () => [user] };
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const auto = new AutoPostDueInstalments(owners, reader as any, () => writer as any, record as any, clock);
  const confirm = new ConfirmInstalment(reader as any, writer as any, record as any);
  /* eslint-enable @typescript-eslint/no-explicit-any */
  return { ledger, appended, auto, confirm };
}

section("daily job posts every unpaid due instalment, catching up missed days");
{
  const w = world([schedule()]);
  const report = await w.auto.execute();
  checkDeep("three instalments (Oct 5, Nov 5, Dec 5) posted", [...w.ledger.values()].map((t) => t.postedOn), ["2026-10-05", "2026-11-05", "2026-12-05"]);
  check("posted as bank → fund transfer", [...w.ledger.values()].every((t) => t.from === "00000000-0000-4000-8000-00000000ba4c" && t.to === "00000000-0000-4000-8000-00000000f00d"), true);
  check("each PAID carries its transaction id", w.appended.every((a) => a.action.type === "PAID" && a.txn !== null), true);
  check("report counts", `${report.posted}/${report.alreadyPosted}/${report.failed}`, "3/0/0");
  check("fingerprint shape", instalmentFingerprint("s1", on("2026-12-05")), "schedule:s1:2026-12-05");

  const again = await w.auto.execute();
  check("rerun posts nothing new", again.posted, 0);
  check("ledger still has 3", w.ledger.size, 3);
}

section("crash between posting and PAID completes without a second posting");
{
  const w = world([schedule({ startsOn: on("2026-12-05") })]);
  w.ledger.set("schedule:s1:2026-12-05", { id: "t-crashed", from: "00000000-0000-4000-8000-00000000ba4c", to: "00000000-0000-4000-8000-00000000f00d", amount: "5000", postedOn: "2026-12-05" });
  const report = await w.auto.execute();
  check("reported as already posted", report.alreadyPosted, 1);
  check("ledger unchanged", w.ledger.size, 1);
  check("PAID keeps the original ledger link", w.appended.length === 1 && w.appended[0].txn === "t-crashed", true);
}

section("non-auto, unfunded, skipped, paused and stopped schedules are left alone");
{
  const w = world([
    schedule({ id: "manual", autoConfirm: false }),
    schedule({ id: "nofund", fundingAccountId: null }),
    schedule({ id: "stopped", actions: [{ type: "STOP", on: on("2026-09-01") }] }),
    schedule({ id: "skipped", startsOn: on("2026-12-05"), actions: [{ type: "SKIP", dueOn: on("2026-12-05") }] }),
    schedule({ id: "paused", startsOn: on("2026-11-05"), actions: [{ type: "PAUSE", from: on("2026-11-01"), until: on("2026-12-31") }] }),
  ]);
  const report = await w.auto.execute();
  check("nothing posted", w.ledger.size, 0);
  check("nothing appended", w.appended.length, 0);
  check("report clean", `${report.posted}/${report.failed}`, "0/0");
}

section("back-dated schedule: only instalments since it was added auto-post");
{
  const w = world([schedule({ startsOn: on("2026-09-05"), createdOn: on("2026-11-20") })]);
  const report = await w.auto.execute();
  check("only the 5 Dec instalment posts", [...w.ledger.keys()].join(","), "schedule:s1:2026-12-05");
  check("posted count", report.posted, 1);
}

section("one tap posts a single due instalment; future or paid ones are refused");
{
  const w = world([schedule({ autoConfirm: false, startsOn: on("2026-12-05") })]);
  const asOf = on("2026-12-13");
  const first = await w.confirm.execute({ userId: user, scheduleId: "s1", dueOn: on("2026-12-05"), asOf });
  check("posted", first.ok && first.value.status, "POSTED");
  const second = await w.confirm.execute({ userId: user, scheduleId: "s1", dueOn: on("2026-12-05"), asOf });
  check("second tap is already posted", second.ok && second.value.status, "ALREADY_POSTED");
  check("ledger has one", w.ledger.size, 1);
  const future = await w.confirm.execute({ userId: user, scheduleId: "s1", dueOn: on("2027-01-05"), asOf });
  check("future instalment not posted", future.ok && future.value.status, "SKIPPED");
  const missing = await w.confirm.execute({ userId: user, scheduleId: "nope", dueOn: on("2026-12-05"), asOf });
  check("unknown schedule is an error", missing.ok, false);
}

section("one tap without a funding account explains itself");
{
  const w = world([schedule({ autoConfirm: false, fundingAccountId: null, startsOn: on("2026-12-05") })]);
  const r = await w.confirm.execute({ userId: user, scheduleId: "s1", dueOn: on("2026-12-05"), asOf: on("2026-12-13") });
  check("skipped with reason", r.ok && r.value.status === "SKIPPED" && /paid from/i.test(r.value.reason), true);
}

done();

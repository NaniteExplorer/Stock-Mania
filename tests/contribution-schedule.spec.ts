import { Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import {
  contributed, instalments, nextInstalment, scheduleState, scheduledAmount, steppedAmount,
  type ScheduleAction, type ScheduleTerms,
} from "@/domain/contribution-schedule";
import { check, checkDeep, done, section, throws } from "./harness";

const r = (v: string) => Money.fromRupees(v);
const on = CalendarDate.parse;
const sip: ScheduleTerms = {
  target: "SIP", startsOn: on("2026-01-31"), cadence: "MONTHLY", amount: r("5000"),
  stepUp: { kind: "PERCENT", percent: Percentage.of("10") }, endsOn: null, graceDays: 3,
};
const dates = (list: { dueOn: CalendarDate }[]) => list.map((i) => i.dueOn.toString());

section("cadence counts from the start, clamping month ends");
checkDeep("31 Jan → 28 Feb → 31 Mar", dates(instalments(sip, [], on("2026-03-31"), on("2026-03-31"))), ["2026-01-31", "2026-02-28", "2026-03-31"]);
const q = instalments({ ...sip, cadence: "QUARTERLY", stepUp: null }, [], on("2026-12-31"), on("2026-12-31"));
check("quarterly gives 4 in a year", q.length, 4);

section("annual step-up, compounding, rounded per step");
check("year 0", scheduledAmount(on("2026-12-31"), sip, []).minor, r("5000").minor);
check("year 1 on the anniversary", scheduledAmount(on("2027-01-31"), sip, []).minor, r("5500").minor);
check("year 2", scheduledAmount(on("2028-01-31"), sip, []).minor, r("6050").minor);
check("flat step-up", steppedAmount(r("1000"), { kind: "AMOUNT", amount: r("500") }, 3).minor, r("2500").minor);

section("status as of a date");
const asOf = on("2026-04-02");
const actions: ScheduleAction[] = [
  { type: "PAID", dueOn: on("2026-01-31"), paidOn: on("2026-01-31"), amount: r("5000") },
  { type: "PAID", dueOn: on("2026-02-28"), paidOn: on("2026-03-10"), amount: r("5000") },
];
const list = instalments(sip, actions, asOf, on("2026-05-31"));
checkDeep("PAID, LATE, DUE (in grace), UPCOMING, UPCOMING", list.map((i) => i.status), ["PAID", "LATE", "DUE", "UPCOMING", "UPCOMING"]);
check("past grace is MISSED", instalments(sip, [], on("2026-02-04"), on("2026-01-31"))[0].status, "MISSED");

section("owner actions");
const owner: ScheduleAction[] = [
  { type: "OVERRIDE", dueOn: on("2026-02-28"), amount: r("8000") },
  { type: "SKIP", dueOn: on("2026-03-31") },
  { type: "CHANGE_AMOUNT", from: on("2026-04-30"), amount: r("7000") },
  { type: "PAUSE", from: on("2026-06-01"), until: on("2026-07-31") },
];
const o = instalments(sip, owner, on("2026-01-01"), on("2026-08-31"));
check("override applies to one instalment", o[1].expected.minor, r("8000").minor);
check("skip", o[2].status, "SKIPPED");
check("change amount from a date", o[3].expected.minor, r("7000").minor);
checkDeep("pause removes Jun and Jul", dates(o).slice(4), ["2026-05-31", "2026-08-31"]);
check("step-up restarts from the change", scheduledAmount(on("2027-04-30"), sip, owner).minor, r("7700").minor);
check("paused state", scheduleState(sip, owner, on("2026-06-15")), "PAUSED");

section("stop, resume, end");
const stop: ScheduleAction[] = [{ type: "STOP", on: on("2026-03-01") }];
check("nothing after stop", instalments(sip, stop, on("2026-12-31"), on("2026-12-31")).length, 2);
check("stopped state", scheduleState(sip, stop, on("2026-05-01")), "STOPPED");
const resumed = [...stop, { type: "RESUME", on: on("2026-05-01") } as ScheduleAction];
checkDeep("resume brings it back", dates(instalments(sip, resumed, on("2026-06-30"), on("2026-06-30"))), ["2026-01-31", "2026-02-28", "2026-05-31", "2026-06-30"]);
const rd: ScheduleTerms = { ...sip, target: "RD", stepUp: null, endsOn: on("2026-06-30") };
check("RD ends at tenure", instalments(rd, [], on("2027-01-01"), on("2027-12-31")).length, 6);
check("ended state", scheduleState(rd, [], on("2026-07-01")), "ENDED");

const sameDay: ScheduleAction[] = [{ type: "RESUME", on: on("2026-05-01") }, { type: "STOP", on: on("2026-05-01") }];
check("same-day STOP after RESUME: the later-appended wins", scheduleState(sip, sameDay, on("2026-05-02")), "STOPPED");

section("next instalment and totals");
check("next is the DUE one", nextInstalment(sip, actions, asOf)?.dueOn.toString(), "2026-03-31");
const t = contributed(list, Money.zero());
check("expected to date excludes upcoming", t.expectedToDate.minor, r("15000").minor);
check("paid", t.paid.minor, r("10000").minor);

section("validation");
throws("non-positive amount", () => instalments({ ...sip, amount: r("0") }, [], asOf, asOf), "positive");
throws("ends before start", () => instalments({ ...sip, endsOn: on("2025-01-01") }, [], asOf, asOf), "before it starts");
done();

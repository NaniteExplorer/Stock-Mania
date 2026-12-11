/**
 * "Today" is the IST tenant date, never the UTC date (30-CALCULATIONS §10).
 * 02:00 IST on 1 April is still 31 March in UTC — the classic FY-boundary trap.
 */
import { FixedClock, SystemClock } from "@/core/kernel";
import { todayInIST } from "@/core/time/today";
import { check, done, section } from "./harness";

section("IST today");

const earlyMorningIST = new Date("2026-04-01T02:00:00+05:30");

check("the UTC date is still the previous day", earlyMorningIST.toISOString().slice(0, 10), "2026-03-31");
check("SystemClock.toReportingDate gives the IST date", SystemClock.toReportingDate(earlyMorningIST), "2026-04-01");
check("todayInIST with an injected instant gives the IST date", todayInIST(earlyMorningIST).toString(), "2026-04-01");
check("a FixedClock at that instant reports the IST date", new FixedClock(earlyMorningIST).today(), "2026-04-01");
check(
  "late evening IST stays on the same day",
  SystemClock.toReportingDate(new Date("2026-03-31T23:59:00+05:30")),
  "2026-03-31",
);

done();

import { SystemClock } from "../kernel";
import { CalendarDate } from "../time";

/**
 * Today's calendar date in India (Asia/Kolkata), not UTC.
 *
 * `new Date().toISOString().slice(0, 10)` is the UTC date, which is yesterday
 * for the first five and a half hours of every Indian day. Takes an instant so
 * tests can pin it.
 */
export function todayInIST(now: Date = new Date()): CalendarDate {
  return CalendarDate.parse(SystemClock.toReportingDate(now));
}

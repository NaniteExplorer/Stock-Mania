import type { ActivityRow } from "@/app/activity.usecases";

/** Where a change came from, as the source tabs name it. `other` shows under All only. */
export type ActivitySource = "all" | "you" | "wallet" | "settings";
export type ActivityRowSource = Exclude<ActivitySource, "all"> | "other";
export type ActivityRangePreset = "today" | "7d" | "30d";

export const ACTIVITY_SOURCES: readonly ActivitySource[] = ["all", "you", "wallet", "settings"];
export const ACTIVITY_RANGES: readonly ActivityRangePreset[] = ["today", "7d", "30d"];

/** The search-param contract of `/activity`, parsed and clamped. Dates are owner-local `YYYY-MM-DD`. */
export interface ActivityFeedQuery {
  readonly range: ActivityRangePreset | "custom";
  readonly source: ActivitySource;
  readonly from: string;
  readonly to: string;
  /** The oldest day the 30-day undo window allows. */
  readonly windowStart: string;
  readonly today: string;
  /** A custom date fell outside the window and was moved into it. */
  readonly clamped: boolean;
}

export interface ActivityFeedSummary {
  readonly changes: number;
  readonly undoable: number;
  readonly locked: number;
  /** "Today 10:42", "Yesterday 18:15", "28 Dec 09:00"; null when the range is empty. */
  readonly lastChange: string | null;
}

/** The narrow row shape the client-side search reads. */
export interface ActivitySearchableRow {
  readonly what: string;
  readonly who: string;
  readonly time: string;
  readonly sourceLabel?: string;
}

const DAY_MS = 86_400_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");

/** Owner-local calendar arithmetic at a fixed offset (minutes east of UTC; IST = 330). */
export class ActivityLocalCalendar {
  constructor(private readonly offsetMinutes = 330) {}

  shifted(at: Date): Date {
    return new Date(at.getTime() + this.offsetMinutes * 60_000);
  }

  dayOf(at: Date): string {
    const d = this.shifted(at);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }

  addDays(day: string, days: number): string {
    const d = new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }

  isValidDay(value: string): boolean {
    return ISO_DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && this.addDays(value, 0) === value;
  }

  /** "29 Dec". */
  shortDay(day: string): string {
    const d = new Date(`${day}T00:00:00Z`);
    return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  }

  clock(at: Date): string {
    const d = this.shifted(at);
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  }
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

/**
 * Reads `?range=today|7d|30d` (default 30d), `?from=&to=` (custom, clamped to the undo
 * window) and `?source=all|you|wallet|settings` (default all). Unknown values fall back.
 */
export class ActivityFeedQueryParser {
  constructor(
    private readonly calendar: ActivityLocalCalendar = new ActivityLocalCalendar(),
    private readonly windowDays = 30,
  ) {}

  parse(params: Readonly<Record<string, string | string[] | undefined>>, now: Date): ActivityFeedQuery {
    const today = this.calendar.dayOf(now);
    const windowStart = this.calendar.addDays(today, -(this.windowDays - 1));
    const rawSource = first(params.source);
    const source = (ACTIVITY_SOURCES as readonly string[]).includes(rawSource) ? (rawSource as ActivitySource) : "all";
    const rawFrom = first(params.from);
    const rawTo = first(params.to);
    const base = { source, windowStart, today };

    if (this.calendar.isValidDay(rawFrom) || this.calendar.isValidDay(rawTo)) {
      let from = this.calendar.isValidDay(rawFrom) ? rawFrom : windowStart;
      let to = this.calendar.isValidDay(rawTo) ? rawTo : today;
      if (from > to) [from, to] = [to, from];
      const clampedFrom = from < windowStart ? windowStart : from > today ? today : from;
      const clampedTo = to > today ? today : to < windowStart ? windowStart : to;
      return { ...base, range: "custom", from: clampedFrom, to: clampedTo, clamped: clampedFrom !== from || clampedTo !== to };
    }

    const rawRange = first(params.range);
    const range = (ACTIVITY_RANGES as readonly string[]).includes(rawRange) ? (rawRange as ActivityRangePreset) : "30d";
    const span = range === "today" ? 1 : range === "7d" ? 7 : this.windowDays;
    return { ...base, range, from: this.calendar.addDays(today, -(span - 1)), to: today, clamped: false };
  }

  /** A link to the same feed with some params changed. Custom dates survive a source change only. */
  href(query: ActivityFeedQuery, patch: { range?: ActivityRangePreset; source?: ActivitySource }): string {
    const params = new URLSearchParams();
    const range = patch.range ?? query.range;
    if (range === "custom" && !patch.range) {
      params.set("from", query.from);
      params.set("to", query.to);
    } else if (range !== "30d") {
      params.set("range", range);
    }
    const source = patch.source ?? query.source;
    if (source !== "all") params.set("source", source);
    const text = params.toString();
    return text ? `/activity?${text}` : "/activity";
  }
}

/** Range, source and search over Activity rows. Pure, so it runs on the server and in the grid. */
export class ActivityFeedFilter {
  constructor(private readonly calendar: ActivityLocalCalendar = new ActivityLocalCalendar()) {}

  /** wallet = a Wallet-synced (source-owned) change; settings = class B; you = the owner's other changes. */
  sourceOf(row: Pick<ActivityRow, "sourceOwned" | "mutationClass" | "actor">): ActivityRowSource {
    if (row.sourceOwned) return "wallet";
    if (row.mutationClass === "B") return "settings";
    return row.actor === "YOU" ? "you" : "other";
  }

  sourceLabel(source: ActivityRowSource): string {
    return source === "wallet" ? "Wallet" : source === "settings" ? "Settings" : source === "you" ? "You" : "Other";
  }

  within(rows: readonly ActivityRow[], query: ActivityFeedQuery): ActivityRow[] {
    return rows.filter((row) => {
      const day = this.calendar.dayOf(row.at);
      return day >= query.from && day <= query.to;
    });
  }

  bySource(rows: readonly ActivityRow[], source: ActivitySource): ActivityRow[] {
    return source === "all" ? [...rows] : rows.filter((row) => this.sourceOf(row) === source);
  }

  counts(rows: readonly ActivityRow[]): Readonly<Record<ActivitySource, number>> {
    const counts: Record<ActivitySource, number> = { all: rows.length, you: 0, wallet: 0, settings: 0 };
    for (const row of rows) {
      const source = this.sourceOf(row);
      if (source !== "other") counts[source] += 1;
    }
    return counts;
  }

  summary(rows: readonly ActivityRow[], now: Date): ActivityFeedSummary {
    const newest = rows.reduce<ActivityRow | null>((best, row) => (!best || row.at > best.at ? row : best), null);
    return {
      changes: rows.length,
      undoable: rows.filter((row) => row.undo.available).length,
      locked: rows.filter((row) => row.sourceOwned).length,
      lastChange: newest ? this.whenLabel(newest.at, now) : null,
    };
  }

  /** Case-insensitive match over the visible text of a row; an empty query keeps everything. */
  search<Row extends ActivitySearchableRow, Day extends { readonly heading: string; readonly rows: readonly Row[] }>(
    days: readonly Day[],
    text: string,
  ): Day[] {
    const needle = text.trim().toLowerCase();
    if (!needle) return [...days];
    return days
      .map((day) => ({ ...day, rows: day.rows.filter((row) => [row.what, row.who, row.time, row.sourceLabel ?? ""].some((part) => part.toLowerCase().includes(needle))) }))
      .filter((day) => day.rows.length > 0);
  }

  private whenLabel(at: Date, now: Date): string {
    const day = this.calendar.dayOf(at);
    const today = this.calendar.dayOf(now);
    const label = day === today ? "Today" : day === this.calendar.addDays(today, -1) ? "Yesterday" : this.calendar.shortDay(day);
    return `${label} ${this.calendar.clock(at)}`;
  }
}

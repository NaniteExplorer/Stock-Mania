import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { FixedClock, Ok, UserId, newUuid } from "@/core/kernel";
import { CalendarDate } from "@/core/time";
import { Ratio } from "@/core/units";
import { RunDailyStandingSnapshots } from "@/app/daily-standing.usecases";
import { RecordDailyStandingTier } from "@/app/standing-tier.usecases";
import type { StandingMeasurementsOutput } from "@/app/standing.usecases";
import type { Measurement } from "@/domain/scoring/composite";
import { INDICATORS } from "@/domain/scoring/indicators";
import { tierRecord } from "@/domain/scoring/tier-history";
import { tierFor } from "@/domain/scoring/tiers";
import * as schema from "@/infra/db/schema";
import { DrizzleStandingSnapshotOwners } from "@/infra/standing-snapshot-users";
import { DrizzleTierHistoryReader, DrizzleTierHistoryWriter } from "@/infra/tier-history-store";
import { newRequestContext } from "@/infra/unit-of-work";
import { check, checkDeep, checkTrue, done, section, throwsAsync } from "./harness";

const file = `tmp/daily-standing-${newUuid()}.db`;
const client = createClient({ url: `file:${file}` });
const db = drizzle(client, { schema });
const owner = UserId.from("daily-owner"), other = UserId.from("daily-no-instruments");
const clock = new FixedClock(new Date("2026-11-05T18:35:00Z"));
const on = CalendarDate.parse;
const facts = { healthCover: "covered", foir: null } as const;
const makeRecord = (day: string, score = 0.85) => tierRecord(on(day), tierFor(Ratio(score), facts, null), Ratio(score));
const count = async (query: string) => Number((await client.execute(query)).rows[0].n);
const writer = (user: UserId = owner) => new DrizzleTierHistoryWriter(db, newRequestContext(user.value, clock));

try {
  await client.execute("PRAGMA foreign_keys=ON");
  const directory = "src/infra/db/migrations";
  for (const name of readdirSync(directory).filter((name) => name.endsWith(".sql")).sort()) {
    for (const query of readFileSync(`${directory}/${name}`, "utf8").split("--> statement-breakpoint")) if (query.trim()) await client.execute(query);
  }
  for (const user of [owner, other]) await client.execute({ sql: "INSERT INTO user(id,name,email) VALUES(?,?,?)", args: [user.value, user.value, `${user.value}@example.test`] });

  section("first daily insert wins with one audit/event");
  check("first record inserts", await writer().recordIfAbsent(owner, makeRecord("2026-11-06")), true);
  check("retry does not replace", await writer().recordIfAbsent(owner, makeRecord("2026-11-06", 0.55)), false);
  check("one row", await count("SELECT count(*) AS n FROM tier_history"), 1);
  check("one audit", await count("SELECT count(*) AS n FROM audit_events WHERE entity_type='tier_history'"), 1);
  check("one event", await count("SELECT count(*) AS n FROM ledger_events WHERE aggregate_type='tier_history'"), 1);
  check("first tier retained", (await new DrizzleTierHistoryReader(db).latestBefore(owner, on("2026-11-07")))?.score, 0.85);
  await client.execute("UPDATE tier_history SET deleted_at=1 WHERE recorded_on='2026-11-06'");
  check("scheduler does not revive a system tombstone", await writer().recordIfAbsent(owner, makeRecord("2026-11-06")), false);
  check("repair path remains explicitly available", await writer().record(owner, makeRecord("2026-11-06", 0.75)), undefined);
  check("explicit repair updates the row", (await new DrizzleTierHistoryReader(db).latestBefore(owner, on("2026-11-07")))?.score, 0.75);
  await throwsAsync("foreign owner rejected", () => writer().recordIfAbsent(other, makeRecord("2026-11-06")), "owner");

  section("concurrent attempts cannot duplicate effective daily snapshot");
  const outcomes = await Promise.allSettled(Array.from({ length: 4 }, () => writer(other).recordIfAbsent(other, makeRecord("2026-11-06"))));
  check("all concurrent attempts complete", outcomes.every((outcome) => outcome.status === "fulfilled"), true);
  check("one first insert succeeds", outcomes.filter((outcome) => outcome.status === "fulfilled" && outcome.value).length, 1);
  check("one concurrent row", await count("SELECT count(*) AS n FROM tier_history WHERE user_id='daily-no-instruments'"), 1);
  check("one concurrent audit", await count("SELECT count(*) AS n FROM audit_events WHERE user_id='daily-no-instruments' AND entity_type='tier_history'"), 1);
  check("one concurrent event", await count("SELECT count(*) AS n FROM ledger_events WHERE user_id='daily-no-instruments' AND aggregate_type='tier_history'"), 1);
  check("later retry is a no-op", await writer(other).recordIfAbsent(other, makeRecord("2026-11-06")), false);

  section("audit failure rolls back snapshot so retry can complete");
  await client.execute("CREATE TRIGGER qa_daily_audit_failure BEFORE INSERT ON audit_events WHEN NEW.entity_type='tier_history' BEGIN SELECT RAISE(ABORT,'qa audit failure'); END");
  await throwsAsync("audit failure propagates", () => writer().recordIfAbsent(owner, makeRecord("2026-11-07")), "Failed query");
  check("failed record absent", await count("SELECT count(*) AS n FROM tier_history WHERE recorded_on='2026-11-07'"), 0);
  await client.execute("DROP TRIGGER qa_daily_audit_failure");
  check("retry after failure inserts", await writer().recordIfAbsent(owner, makeRecord("2026-11-07")), true);

  section("all-owner enumeration includes owners with no instruments");
  const owners = await new DrizzleStandingSnapshotOwners(db).listUserIds();
  checkDeep("all auth owners, stable order", owners.map((user) => user.value), [other.value, owner.value]);

  section("scored/refused use case and stable reporting-day batch");
  const measured = new Map(INDICATORS.map((indicator) => [indicator.id, { state: "measured", value: 1 as never } as Measurement]));
  const measurements = (values: ReadonlyMap<string, Measurement>) => ({ async execute() { return Ok({ measurements: values, facts, previous: null, oldestInput: null, limitations: [] } satisfies StandingMeasurementsOutput); } });
  const history = new DrizzleTierHistoryReader(db);
  const daily = new RecordDailyStandingTier(measurements(measured), writer(), history);
  const first = await daily.execute({ userId: owner, today: on("2026-11-08") });
  check("scored snapshot recorded", first.ok && first.value.state, "recorded");
  const second = await daily.execute({ userId: owner, today: on("2026-11-08") });
  check("daily use case identifies duplicate", second.ok && second.value.state, "already-recorded");
  const refused = await new RecordDailyStandingTier(measurements(new Map()), writer(), history).execute({ userId: owner, today: on("2026-11-09") });
  check("missing composite refuses", refused.ok && refused.value.state, "not-recorded");
  check("refused day absent", await count("SELECT count(*) AS n FROM tier_history WHERE recorded_on='2026-11-09'"), 0);
  const skipRead = await new RecordDailyStandingTier({ async execute() { throw new Error("Completed owners must not be measured again"); } }, writer(), history).execute({ userId: owner, today: on("2026-11-08") });
  check("retry skips completed owners before measuring", skipRead.ok && skipRead.value.state, "already-recorded");

  const asked: string[] = [];
  const batch = new RunDailyStandingSnapshots({ async listUserIds() { return [owner, other, UserId.from("throws"), UserId.from("after-failure")]; } }, (userId) => ({ async execute(input) {
    asked.push(`${userId.value}:${input.today.toISO()}`);
    clock.advanceTo(new Date("2026-11-06T20:00:00Z"));
    if (userId.value === "throws") throw new Error("synthetic-private-error");
    return Ok(userId.value === "after-failure" ? { state: "not-recorded" as const, reason: "Unknown inputs" } : { state: "already-recorded" as const });
  } }), clock);
  const report = await batch.execute();
  check("report uses IST calendar day", report.day, "2026-11-06");
  checkDeep("date frozen across midnight and failure", asked, ["daily-owner:2026-11-06", "daily-no-instruments:2026-11-06", "throws:2026-11-06", "after-failure:2026-11-06"]);
  checkDeep("safe aggregate counts", report, { day: "2026-11-06", recorded: 0, alreadyRecorded: 2, refused: 1, failed: 1 });
  checkTrue("no backend error detail in report", !JSON.stringify(report).includes("synthetic-private-error"));
} finally {
  client.close();
  for (const suffix of ["", "-shm", "-wal"]) { try { rmSync(file + suffix, { force: true }); } catch { /* Native SQLite handles may close after an outstanding rejection. */ } }
}
done();

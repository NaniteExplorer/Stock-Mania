/**
 * CC-3/CC-4 acceptance: migration 0044 applies and rolls back, CHECKs reject bad
 * values, the store is per-user, tombstone/restore round-trips, a revision and its
 * components are written atomically, and every write is audited.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { FixedClock, UserId, newUuid } from "@/core/kernel";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { compensationComponent, NO_IN_HAND } from "@/domain/compensation";
import { ChangeCareerRecordState, GetCareerTimeline, SaveEmployment, SaveRevision } from "@/app/compensation.usecases";
import * as schema from "@/infra/db/schema";
import { DrizzleCompensationRepository, DrizzleCompensationWriter } from "@/infra/compensation-store";
import { newRequestContext } from "@/infra/unit-of-work";
import { check, checkTrue, done, section } from "./harness";

const d = (s: string) => CalendarDate.parse(s);
const inr = (r: string) => Money.fromRupees(r);

async function main() {
  const file = `tmp/compensation-${newUuid()}.db`;
  const client = createClient({ url: `file:${file}` });
  const db = drizzle(client, { schema });
  await client.execute("PRAGMA foreign_keys=ON");
  const dir = "src/infra/db/migrations";
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const sql of readFileSync(`${dir}/${name}`, "utf8").split("--> statement-breakpoint")) if (sql.trim()) await client.execute(sql);
  }
  const owner = UserId.from("cc-owner"), other = UserId.from("cc-other");
  for (const u of [owner, other]) await client.execute({ sql: "INSERT INTO user(id,name,email) VALUES(?,?,?)", args: [u.value, u.value, `${u.value}@example.test`] });
  const clock = new FixedClock(new Date("2026-12-23T06:00:00Z"));
  const writerFor = (u: UserId) => new DrizzleCompensationWriter(db, newRequestContext(u.value, clock, { requestId: `cc-${u.value}` }));
  const w = writerFor(owner), wOther = writerFor(other);
  const timeline = new GetCareerTimeline(new DrizzleCompensationRepository(db));

  section("employments");
  const job = { employerName: "Acme", institutionId: null, role: "Engineer", team: "Payments", location: null, startedOn: d("2025-04-01"), endedOn: null, endReason: null, notes: null };
  const created = await new SaveEmployment(w).execute({ userId: owner, id: null, fields: job });
  checkTrue("an employment is created", created.ok);
  const empId = created.ok ? created.value.id : "";
  const bad = await new SaveEmployment(w).execute({ userId: owner, id: null, fields: { ...job, endedOn: d("2025-01-01") } });
  checkTrue("end before start is a validation value", !bad.ok);

  section("revision + components, atomic");
  const fields = {
    employmentId: empId, effectiveOn: d("2025-04-01"), kind: "JOINING" as const, titleAtRevision: null, ctcTotal: inr("1500000"), inHand: { ...NO_IN_HAND, net: inr("95000") },
    components: [compensationComponent({ kind: "BASE", annual: inr("1000000") }), compensationComponent({ kind: "JOINING_BONUS", annual: inr("100000"), isOneTime: true })], notes: null,
  };
  const rev = await new SaveRevision(w).execute({ userId: owner, id: null, fields });
  checkTrue("a revision with components is saved", rev.ok);
  const revId = rev.ok ? rev.value.id : "";
  let t = await timeline.execute({ userId: owner });
  check("components read back", t.ok ? t.value.revisions[0].components.length : -1, 2);
  check("money round-trips as bigint", t.ok ? t.value.revisions[0].ctcTotal?.minor : "", 150000000n);
  const dup = await new SaveRevision(w).execute({ userId: owner, id: null, fields: { ...fields, components: [compensationComponent({ kind: "BASE", annual: inr("1") })] } });
  checkTrue("a second live revision on the same date is refused", !dup.ok);
  const outside = await new SaveRevision(w).execute({ userId: owner, id: null, fields: { ...fields, effectiveOn: d("2024-01-01") } });
  checkTrue("a revision before the job started is refused", !outside.ok);
  const revCount = Number((await client.execute("SELECT count(*) AS n FROM compensation_revisions")).rows[0].n);
  // Force a component insert failure past the domain (a negative amount the CHECK rejects).
  const failing = await w.createRevision(owner, { ...(t.ok ? t.value.revisions[0] : ({} as never)), id: newUuid(), effectiveOn: d("2025-10-01"), components: [{ kind: "BASE", label: "Base", annual: Money.fromMinor(-1n), isOneTime: false, equity: null }] } as never).then(() => true, () => false);
  checkTrue("a component CHECK failure aborts the write", !failing);
  check("…and leaves no orphan revision", Number((await client.execute("SELECT count(*) AS n FROM compensation_revisions")).rows[0].n), revCount);

  section("per-user access");
  t = await timeline.execute({ userId: other });
  check("another user sees nothing", t.ok ? t.value.employments.length + t.value.revisions.length : -1, 0);
  const steal = await new ChangeCareerRecordState(wOther).execute({ userId: other, target: "revision", id: revId, restore: false });
  check("another user's id is not found", steal.ok ? "ok" : steal.error.code, "NOT_FOUND");
  const edit = await new SaveEmployment(wOther).execute({ userId: other, id: empId, fields: job });
  check("another user cannot edit it", edit.ok ? "ok" : edit.error.code, "NOT_FOUND");

  section("tombstone and restore");
  const snapshot = async () => { const r = await timeline.execute({ userId: owner }); return r.ok ? JSON.stringify({ e: r.value.employments, r: r.value.revisions }) : "err"; };
  const original = await snapshot();
  checkTrue("removing the employment succeeds", (await new ChangeCareerRecordState(w).execute({ userId: owner, target: "employment", id: empId, restore: false })).ok);
  t = await timeline.execute({ userId: owner });
  check("it and its revisions are hidden", t.ok ? t.value.employments.length + t.value.revisions.length : -1, 0);
  checkTrue("restore succeeds", (await new ChangeCareerRecordState(w).execute({ userId: owner, target: "employment", id: empId, restore: true })).ok);
  check("restore returns the original rows", await snapshot(), original);
  checkTrue("revision remove + restore round-trips", (await new ChangeCareerRecordState(w).execute({ userId: owner, target: "revision", id: revId, restore: false })).ok
    && (await new ChangeCareerRecordState(w).execute({ userId: owner, target: "revision", id: revId, restore: true })).ok && (await snapshot()) === original);

  section("update replaces components");
  const upd = await new SaveRevision(w).execute({ userId: owner, id: revId, fields: { ...fields, components: [compensationComponent({ kind: "BASE", annual: inr("1100000") })] } });
  checkTrue("update succeeds", upd.ok);
  t = await timeline.execute({ userId: owner });
  check("one live component after replace", t.ok ? t.value.revisions[0].components.length : -1, 1);
  check("old lines are kept as tombstones", Number((await client.execute("SELECT count(*) AS n FROM compensation_components WHERE deleted_at IS NOT NULL")).rows[0].n) >= 2, true);

  section("audit, no postings");
  check("every write is audited", Number((await client.execute("SELECT count(*) AS n FROM audit_events WHERE entity_type IN ('employments','compensation_revisions')")).rows[0].n) >= 7, true);
  check("nothing posted", Number((await client.execute("SELECT count(*) AS n FROM postings")).rows[0].n), 0);

  section("CHECK constraints");
  const rejects = async (sql: string, args: (string | number | null)[]) => client.execute({ sql, args }).then(() => false, () => true);
  checkTrue("non-INR currency rejected", await rejects("INSERT INTO compensation_revisions(id,user_id,employment_id,effective_on,kind,currency) VALUES(?,?,?,?,?,?)", [newUuid(), owner.value, empId, "2026-01-01", "APPRAISAL", "USD"]));
  checkTrue("negative CTC rejected", await rejects("INSERT INTO compensation_revisions(id,user_id,employment_id,effective_on,kind,ctc_total_minor) VALUES(?,?,?,?,?,?)", [newUuid(), owner.value, empId, "2026-01-02", "APPRAISAL", -5]));
  checkTrue("unknown kind rejected", await rejects("INSERT INTO compensation_revisions(id,user_id,employment_id,effective_on,kind) VALUES(?,?,?,?,?)", [newUuid(), owner.value, empId, "2026-01-03", "BONUS"]));
  checkTrue("end before start rejected", await rejects("INSERT INTO employments(id,user_id,employer_name,role,started_on,ended_on) VALUES(?,?,?,?,?,?)", [newUuid(), owner.value, "X", "Y", "2025-01-02", "2025-01-01"]));
  checkTrue("vesting years 11 rejected", await rejects("INSERT INTO compensation_components(id,user_id,revision_id,kind,label,annual_minor,grant_value_minor,vesting_years,cliff_months,vesting_start_on) VALUES(?,?,?,?,?,?,?,?,?,?)", [newUuid(), owner.value, revId, "EQUITY_GRANT", "RSU", 1, 10, 11, 12, "2025-04-01"]));
  checkTrue("grant columns on a non-equity line rejected", await rejects("INSERT INTO compensation_components(id,user_id,revision_id,kind,label,annual_minor,grant_value_minor) VALUES(?,?,?,?,?,?,?)", [newUuid(), owner.value, revId, "BASE", "B2", 1, 10]));

  section("rollback 0044");
  for (const sql of readFileSync(`${dir}/rollback/0044_career_compensation.down.sql`, "utf8").split("--> statement-breakpoint")) if (sql.trim()) await client.execute(sql);
  check("all three tables are gone", (await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('employments','compensation_revisions','compensation_components')")).rows.length, 0);
  check("0042's table is untouched", (await client.execute("SELECT name FROM sqlite_master WHERE name='official_scheme_rates'")).rows.length, 1);
  client.close();
  done();
}

main();

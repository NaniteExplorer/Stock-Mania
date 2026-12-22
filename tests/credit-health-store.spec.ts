/**
 * CH.3: migration 0046 applies and rolls back, CHECKs reject bad values, the store is
 * per-user, tombstones hide rows, duplicates are refused, every write is audited.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { FixedClock, UserId, newUuid } from "@/core/kernel";
import { CalendarDate } from "@/core/time";
import * as schema from "@/infra/db/schema";
import { DrizzleCreditHealthReader, DrizzleCreditHealthWriter } from "@/infra/credit-health-store";
import { newRequestContext } from "@/infra/unit-of-work";
import { check, checkTrue, done, section } from "./harness";

const d = (s: string) => CalendarDate.parse(s);
const rejects = async (p: Promise<unknown>) => { try { await p; return false; } catch { return true; } };

async function main() {
  const client = createClient({ url: `file:tmp/credit-health-${newUuid()}.db` });
  const db = drizzle(client, { schema });
  await client.execute("PRAGMA foreign_keys=ON");
  const dir = "src/infra/db/migrations";
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const sql of readFileSync(`${dir}/${name}`, "utf8").split("--> statement-breakpoint")) if (sql.trim()) await client.execute(sql);
  }
  const owner = UserId.from("ch-owner"), other = UserId.from("ch-other");
  for (const u of [owner, other]) await client.execute({ sql: "INSERT INTO user(id,name,email) VALUES(?,?,?)", args: [u.value, u.value, `${u.value}@example.test`] });
  const clock = new FixedClock(new Date("2026-12-23T06:00:00Z"));
  const w = new DrizzleCreditHealthWriter(db, newRequestContext(owner.value, clock, { requestId: "ch" }));
  const reader = new DrizzleCreditHealthReader(db);

  section("CHECK constraints");
  const raw = (score: number, note = "x") => client.execute({ sql: "INSERT INTO credit_score_snapshots(id,user_id,bureau,score,as_of,source_note) VALUES(?,?,?,?,?,?)", args: [newUuid(), owner.value, "CIBIL", score, "2026-01-01", note] });
  checkTrue("score 299 rejected", await rejects(raw(299)));
  checkTrue("score 901 rejected", await rejects(raw(901)));
  checkTrue("source note over 120 rejected", await rejects(raw(700, "a".repeat(121))));
  checkTrue("unknown bureau rejected", await rejects(client.execute({ sql: "INSERT INTO credit_score_snapshots(id,user_id,bureau,score,as_of,source_note) VALUES(?,?,?,?,?,?)", args: [newUuid(), owner.value, "FOO", 700, "2026-01-01", "x"] })));
  checkTrue("window 5 rejected", await rejects(client.execute({ sql: "INSERT INTO credit_attestations(id,user_id,kind,attested_on,window_months) VALUES(?,?,?,?,?)", args: [newUuid(), owner.value, "HARD_ENQUIRY", "2026-01-01", 5] })));
  checkTrue("bad date rejected", await rejects(client.execute({ sql: "INSERT INTO credit_events(id,user_id,kind,occurred_on) VALUES(?,?,?,?)", args: [newUuid(), owner.value, "HARD_ENQUIRY", "2026-02-30"] })));

  section("store");
  const sid = await w.addScore(owner, { bureau: "CIBIL", score: 760, asOf: d("2026-12-01"), sourceNote: "bank app" });
  checkTrue("duplicate live score refused", await rejects(w.addScore(owner, { bureau: "CIBIL", score: 770, asOf: d("2026-12-01"), sourceNote: "y" })));
  await w.addEvent(owner, { kind: "HARD_ENQUIRY", occurredOn: d("2026-09-01"), accountId: null, lender: "Bank", note: null });
  await w.addEvent(owner, { kind: "LATE_PAYMENT", occurredOn: d("2026-05-01"), accountId: null, lender: null, note: null });
  await w.attest(owner, { kind: "HARD_ENQUIRY", attestedOn: d("2026-12-20"), windowMonths: 12 });
  let r = await reader.records(owner);
  check("score reads back", r.snapshots[0]?.score, 760);
  check("events read back", r.events.length, 2);
  check("attestation reads back", r.attestations[0]?.windowMonths, 12);
  check("another user sees nothing", (await reader.records(other)).snapshots.length, 0);
  checkTrue("writer refuses another user", await rejects(w.addScore(other, { bureau: "CIBIL", score: 700, asOf: d("2026-12-02"), sourceNote: "x" })));
  const otherWriter = new DrizzleCreditHealthWriter(db, newRequestContext(other.value, clock, { requestId: "ch2" }));
  checkTrue("other user cannot tombstone mine", await rejects(otherWriter.remove(other, "credit_score_snapshots", sid)));
  await w.remove(owner, "credit_score_snapshots", sid);
  r = await reader.records(owner);
  check("tombstoned score hidden", r.snapshots.length, 0);
  await w.addScore(owner, { bureau: "CIBIL", score: 770, asOf: d("2026-12-01"), sourceNote: "re-entered" });
  check("same date re-entered after tombstone", (await reader.records(owner)).snapshots[0]?.score, 770);
  check("every write is audited", Number((await client.execute("SELECT count(*) AS n FROM audit_events WHERE entity_type LIKE 'credit_%'")).rows[0].n) >= 6, true);

  section("rollback");
  for (const sql of readFileSync(`${dir}/rollback/0046_credit_health.down.sql`, "utf8").split("--> statement-breakpoint")) if (sql.trim()) await client.execute(sql);
  check("tables gone", Number((await client.execute("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('credit_score_snapshots','credit_events','credit_attestations')")).rows[0].n), 0);
  done();
}
main();

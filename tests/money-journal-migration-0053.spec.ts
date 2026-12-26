/**
 * Migration 0053 (lifetime-money-journal.md P12-AC1): adds for_whom, beneficiary_name and
 * beneficiary_relation by ALTER TABLE (no rebuild). Run on a throwaway DB in the OS temp
 * dir (override with KOSH_SCRATCH_DIR): existing rows read back SELF, count and gross sum
 * unchanged, column CHECKs hold, rollback restores the prior schema, reapply works.
 */
import { readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { newUuid } from "@/core/kernel";
import { check, checkTrue, done, section, throwsAsync } from "./harness";

const dir = "src/infra/db/migrations";
const file = join(process.env.KOSH_SCRATCH_DIR ?? tmpdir(), `journal-0053-${newUuid()}.db`).split("\\").join("/");
const client = createClient({ url: `file:${file}` });
const run = async (path: string) => {
  for (const s of readFileSync(path, "utf8").split("--> statement-breakpoint")) if (s.trim()) await client.execute(s);
};
const one = async (sql: string) => (await client.execute(sql)).rows[0];
const cols = async () => (await client.execute("PRAGMA table_info(money_journal_entries)")).rows.map((r) => String(r.name));
const insert = (id: string, extra = "", values = "") => client.execute(
  `INSERT INTO money_journal_entries(id,user_id,occurred_on,direction,category,title,gross_minor,deleted_at${extra}) VALUES('${id}','u1','2026-06-01','OUT','OTHER_OUT','t',100000,NULL${values})`);

async function main() {
  await client.execute("PRAGMA foreign_keys=ON");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql") && n < "0053").sort()) await run(`${dir}/${f}`);
  await client.execute("INSERT INTO user(id,name,email) VALUES('u1','u1','u1@example.test')");
  await insert("a"); await insert("b");
  await client.execute("UPDATE money_journal_entries SET deleted_at=1 WHERE id='b'");
  const pre = await one("SELECT count(*) AS n, sum(gross_minor) AS s FROM money_journal_entries");
  const preCols = await cols();

  section("apply 0053");
  await run(`${dir}/0053_journal_for_whom.sql`);
  const post = await one("SELECT count(*) AS n, sum(gross_minor) AS s FROM money_journal_entries");
  check("row count unchanged", Number(post.n), Number(pre.n));
  check("gross sum unchanged", Number(post.s), Number(pre.s));
  check("existing rows read SELF", Number((await one("SELECT count(*) AS n FROM money_journal_entries WHERE for_whom='SELF' AND beneficiary_name IS NULL AND beneficiary_relation IS NULL")).n), 2);
  await insert("c", ",for_whom,beneficiary_name,beneficiary_relation", ",'FAMILY','Maa','PARENT'");
  await throwsAsync("bad for_whom refused", () => insert("d", ",for_whom", ",'OTHER'"), "CHECK constraint");
  await throwsAsync("bad relation refused", () => insert("e", ",for_whom,beneficiary_name,beneficiary_relation", ",'FAMILY','Maa','AUNT'"), "CHECK constraint");
  await throwsAsync("blank name refused", () => insert("f", ",for_whom,beneficiary_name,beneficiary_relation", ",'FAMILY','  ','PARENT'"), "CHECK constraint");
  await throwsAsync("61-char name refused", () => insert("g", ",for_whom,beneficiary_name,beneficiary_relation", `,'FAMILY','${"x".repeat(61)}','PARENT'`), "CHECK constraint");
  check("validation query: SELF with name = 0", Number((await one("SELECT count(*) AS n FROM money_journal_entries WHERE for_whom='SELF' AND (beneficiary_name IS NOT NULL OR beneficiary_relation IS NOT NULL)")).n), 0);
  checkTrue("index still present", Boolean(await one("SELECT name FROM sqlite_master WHERE type='index' AND name='money_journal_entries_user_live_idx'")));

  section("rollback");
  await run(`${dir}/rollback/0053_journal_for_whom.down.sql`);
  check("columns back to the prior schema", (await cols()).join(","), preCols.join(","));
  check("rows kept", Number((await one("SELECT count(*) AS n FROM money_journal_entries")).n), 3);

  section("reapply");
  await run(`${dir}/0053_journal_for_whom.sql`);
  check("reapplied rows read SELF", Number((await one("SELECT count(*) AS n FROM money_journal_entries WHERE for_whom='SELF'")).n), 3);
  check("journal registers 0053 as idx 53", JSON.parse(readFileSync(`${dir}/meta/_journal.json`, "utf8")).entries.find((x: { tag: string }) => x.tag === "0053_journal_for_whom")?.idx, 53);
  client.close();
  done();
}
void main();

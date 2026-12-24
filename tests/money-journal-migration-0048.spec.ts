/**
 * Migration 0048 (earnings-money-flow.md D-MF4): the money journal table rebuild
 * that adds FAMILY_SUPPORT to the direction CHECK. Run against a throwaway file
 * DB: rows (tombstones included) survive, the new category is accepted only as
 * OUT, and the rollback restores the old CHECK. Made-up figures.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createClient } from "@libsql/client";
import { newUuid } from "@/core/kernel";
import { check, checkTrue, done, section, throwsAsync } from "./harness";

const client = createClient({ url: `file:tmp/journal-0048-${newUuid()}.db` });
const dir = "src/infra/db/migrations";
const run = async (path: string) => {
  for (const s of readFileSync(path, "utf8").split("--> statement-breakpoint")) if (s.trim()) await client.execute(s);
};
const one = async (sql: string) => (await client.execute(sql)).rows[0];
const insert = (id: string, direction: string, category: string, deleted: number | null = null) => client.execute({
  sql: "INSERT INTO money_journal_entries(id,user_id,occurred_on,direction,category,title,gross_minor,deleted_at) VALUES(?,?,?,?,?,?,?,?)",
  args: [id, "u1", "2025-06-01", direction, category, "t", 100000, deleted],
});

async function main() {
  await client.execute("PRAGMA foreign_keys=ON");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const before = files.filter((f) => f < "0048");
  for (const f of before) await run(`${dir}/${f}`);
  await client.execute("INSERT INTO user(id,name,email) VALUES('u1','u1','u1@example.test')");

  section("before 0048");
  await insert("a", "IN", "SALARY");
  await insert("b", "OUT", "OTHER_OUT", 1);
  await throwsAsync("FAMILY_SUPPORT refused by the old CHECK", () => insert("x", "OUT", "FAMILY_SUPPORT"), "CHECK constraint");
  const pre = await one("SELECT count(*) AS n, sum(gross_minor) AS s FROM money_journal_entries");

  section("apply 0048");
  await run(`${dir}/0048_journal_family_support.sql`);
  const post = await one("SELECT count(*) AS n, sum(gross_minor) AS s FROM money_journal_entries");
  check("row count unchanged", Number(post.n), Number(pre.n));
  check("gross total unchanged", Number(post.s), Number(pre.s));
  check("tombstone kept", Number((await one("SELECT deleted_at AS d FROM money_journal_entries WHERE id='b'")).d), 1);
  await insert("c", "OUT", "FAMILY_SUPPORT");
  await throwsAsync("FAMILY_SUPPORT as IN refused", () => insert("d", "IN", "FAMILY_SUPPORT"), "CHECK constraint");
  await throwsAsync("bad direction still refused", () => insert("e", "OUT", "SALARY"), "CHECK constraint");
  checkTrue("index recreated", Boolean(await one("SELECT name FROM sqlite_master WHERE type='index' AND name='money_journal_entries_user_live_idx'")));
  check("foreign keys hold", (await client.execute("PRAGMA foreign_key_check(money_journal_entries)")).rows.length, 0);
  check("no leftover temp table", (await client.execute("SELECT name FROM sqlite_master WHERE name LIKE 'money_journal_entries_%' AND type='table'")).rows.length, 0);

  section("rollback");
  await run(`${dir}/rollback/0048_journal_family_support.down.sql`);
  check("rows kept on rollback", Number((await one("SELECT count(*) AS n FROM money_journal_entries")).n), 3);
  check("family re-filed as OTHER_OUT", String((await one("SELECT category AS c FROM money_journal_entries WHERE id='c'")).c), "OTHER_OUT");
  await throwsAsync("old CHECK back", () => insert("f", "OUT", "FAMILY_SUPPORT"), "CHECK constraint");
  done();
}
void main();

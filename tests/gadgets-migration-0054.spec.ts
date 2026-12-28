/**
 * Migration 0054 (lent-money-and-gadgets.md): two new island tables. Throwaway DB in the
 * OS temp dir: CHECKs hold, cascade from gadget to cost, rollback drops both, reapply works,
 * and no existing table changes shape.
 */
import { readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { newUuid } from "@/core/kernel";
import { check, checkTrue, done, section, throwsAsync } from "./harness";

const dir = "src/infra/db/migrations";
const file = join(process.env.KOSH_SCRATCH_DIR ?? tmpdir(), `gadgets-0054-${newUuid()}.db`).split("\\").join("/");
const client = createClient({ url: `file:${file}` });
const run = async (path: string) => {
  for (const s of readFileSync(path, "utf8").split("--> statement-breakpoint")) if (s.trim()) await client.execute(s);
};
const one = async (sql: string) => (await client.execute(sql)).rows[0];
const schema = async () => (await client.execute("SELECT name, sql FROM sqlite_master WHERE tbl_name NOT IN ('gadgets','gadget_costs') ORDER BY name")).rows.map((r) => `${r.name}:${r.sql}`).join("\n");
const gadget = (id: string, cols = "", vals = "") => client.execute(
  `INSERT INTO gadgets(id,user_id,name,category,purchased_on,price_minor,life_months${cols}) VALUES('${id}','u1','Phone','PHONE','2026-01-01',1599900,48${vals})`);

async function main() {
  await client.execute("PRAGMA foreign_keys=ON");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql") && n < "0054").sort()) await run(`${dir}/${f}`);
  await client.execute("INSERT INTO user(id,name,email) VALUES('u1','u1','u1@example.test')");
  const before = await schema();

  section("apply 0054");
  await run(`${dir}/0054_gadgets.sql`);
  check("no existing table or index changed", await schema(), before);
  await gadget("a");
  await gadget("s", ",status,retired_on,resale_minor", ",'SOLD','2026-06-01',500000");
  await throwsAsync("bad category refused", () => client.execute("INSERT INTO gadgets(id,user_id,name,category,purchased_on,price_minor,life_months) VALUES('b','u1','x','CAR','2026-01-01',100,12)"), "CHECK constraint");
  await throwsAsync("zero price refused", () => client.execute("INSERT INTO gadgets(id,user_id,name,category,purchased_on,price_minor,life_months) VALUES('c','u1','x','PHONE','2026-01-01',0,48)"), "CHECK constraint");
  await throwsAsync("life 0 refused", () => client.execute("INSERT INTO gadgets(id,user_id,name,category,purchased_on,price_minor,life_months) VALUES('d','u1','x','PHONE','2026-01-01',100,0)"), "CHECK constraint");
  await throwsAsync("active with retired date refused", () => client.execute("INSERT INTO gadgets(id,user_id,name,category,purchased_on,price_minor,life_months,retired_on) VALUES('e','u1','x','PHONE','2026-01-01',100,12,'2026-02-01')"), "CHECK constraint");
  await throwsAsync("retired with resale refused", () => client.execute("INSERT INTO gadgets(id,user_id,name,category,purchased_on,price_minor,life_months,status,retired_on,resale_minor) VALUES('f','u1','x','PHONE','2026-01-01',100,12,'RETIRED','2026-02-01',5)"), "CHECK constraint");
  await client.execute("INSERT INTO gadget_costs(id,user_id,gadget_id,kind,occurred_on,amount_minor) VALUES('k1','u1','a','REPAIR','2026-03-01',200000)");
  await throwsAsync("bad cost kind refused", () => client.execute("INSERT INTO gadget_costs(id,user_id,gadget_id,kind,occurred_on,amount_minor) VALUES('k2','u1','a','FUEL','2026-03-01',1)"), "CHECK constraint");
  await throwsAsync("cost for missing gadget refused", () => client.execute("INSERT INTO gadget_costs(id,user_id,gadget_id,kind,occurred_on,amount_minor) VALUES('k3','u1','zz','REPAIR','2026-03-01',1)"), "FOREIGN KEY");
  await client.execute("DELETE FROM gadgets WHERE id='a'");
  check("costs cascade with their gadget", Number((await one("SELECT count(*) AS n FROM gadget_costs")).n), 0);

  section("rollback");
  await run(`${dir}/rollback/0054_gadgets.down.sql`);
  checkTrue("both tables dropped", !(await one("SELECT name FROM sqlite_master WHERE name IN ('gadgets','gadget_costs')")));
  check("everything else as before", await schema(), before);

  section("reapply");
  await run(`${dir}/0054_gadgets.sql`);
  checkTrue("tables back", Boolean(await one("SELECT name FROM sqlite_master WHERE name='gadget_costs'")));
  check("journal registers 0054 as idx 54", JSON.parse(readFileSync(`${dir}/meta/_journal.json`, "utf8")).entries.find((x: { tag: string }) => x.tag === "0054_gadgets")?.idx, 54);
  client.close();
  done();
}
void main();

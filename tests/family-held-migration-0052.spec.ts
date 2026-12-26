/**
 * Migration 0052 (family-held-assets-feasibility.md §4.3/§4.4): the Family register.
 * Throwaway file DB: apply 0000–0051, then 0052, run validation queries 1–3, prove
 * the CHECKs refuse bad rows, roll back, re-apply. Made-up figures.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createClient } from "@libsql/client";
import { newUuid } from "@/core/kernel";
import { check, checkTrue, done, section, throwsAsync } from "./harness";

const client = createClient({ url: `file:tmp/family-0052-${newUuid()}.db` });
const dir = "src/infra/db/migrations";
const run = async (path: string) => {
  for (const s of readFileSync(path, "utf8").split("--> statement-breakpoint")) if (s.trim()) await client.execute(s);
};
const rows = async (sql: string) => (await client.execute(sql)).rows;
const base = { record_type: "ASSET", beneficiary_name: "Ma", relation: "PARENT", kind: "GOLD", description: "Chain", purchase_date: "2026-11-01", cost_minor: 5000000, charges_minor: 0, treatment: "GIFT", expense_account_code: "Expenses:Family", funding_txn_id: "t1", idempotency_key: "k1", valuation_mode: "NONE" };
let n = 0;
const insert = (o: Record<string, unknown> = {}) => {
  const r = { ...base, idempotency_key: `k${++n}`, ...o };
  const cols = Object.keys(r);
  return client.execute({ sql: `INSERT INTO family_held_items(id,user_id,${cols.join(",")}) VALUES(?,?,${cols.map(() => "?").join(",")})`, args: [`f${n}`, "u1", ...Object.values(r) as (string | number | null)[]] });
};
const validation = async () => ({
  objects: (await rows("SELECT name FROM sqlite_master WHERE name LIKE 'family_held_items%' ORDER BY name")).map((r) => String(r.name)),
  fk: (await rows("PRAGMA foreign_key_check('family_held_items')")).length,
  drift: (await rows("SELECT f.id FROM family_held_items f LEFT JOIN transactions t ON t.id=f.funding_txn_id AND t.user_id=f.user_id WHERE f.deleted_at IS NULL AND (t.id IS NULL OR t.deleted_at IS NOT NULL)")).length,
});

async function main() {
  await client.execute("PRAGMA foreign_keys=ON");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  checkTrue("0051 precedes 0052 on disk", files.indexOf("0051_charge_breakdown_tax_credit.sql") >= 0 && files.indexOf("0051_charge_breakdown_tax_credit.sql") < files.indexOf("0052_family_held_items.sql"));
  for (const f of files.filter((x) => x < "0052")) await run(`${dir}/${f}`);
  await client.execute("INSERT INTO user(id,name,email) VALUES('u1','u1','u1@example.test')");
  for (const id of ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9", "t10", "t11", "t12"]) {
    await client.execute({ sql: "INSERT INTO transactions(id,user_id,txn_type,txn_date,description,is_forecast) VALUES(?,?,?,?,?,0)", args: [id, "u1", "WITHDRAWAL", "2026-11-01", "x"] });
  }
  const journal = JSON.parse(readFileSync(`${dir}/meta/_journal.json`, "utf8")) as { entries: { idx: number; tag: string }[] };
  // Later migrations (0053+) may follow; assert 0052's own slot, not that it is last.
  check("journal idx 52 is the family-held migration", journal.entries.find((e) => e.idx === 52)?.tag, "0052_family_held_items");
  check("journal idx 51 is the avg-buy-price migration", journal.entries.find((e) => e.idx === 51)?.tag, "0051_charge_breakdown_tax_credit");

  section("apply 0052");
  await run(`${dir}/0052_family_held_items.sql`);
  let v = await validation();
  checkTrue("V1 table + 3 indexes", ["family_held_items", "family_held_items_funding_uq", "family_held_items_user_idem_uq", "family_held_items_user_live_idx"].every((x) => v.objects.includes(x)));
  await insert({ funding_txn_id: "t1" });
  await insert({ funding_txn_id: "t2", record_type: "SPEND", kind: "MEDICAL", treatment: "GIFT", expense_account_code: "Expenses:Gifts" });
  await insert({ funding_txn_id: "t3", treatment: "LOAN", expense_account_code: null, quantity_milli: 10000, unit: "GRAM", purity_permille: 916, valuation_mode: "METAL_FEED" });
  await insert({ funding_txn_id: "t4", record_type: "LIABILITY", kind: "LOAN_EMI" });
  v = await validation();
  check("V2 no FK violations", v.fk, 0);
  check("V3 no drift", v.drift, 0);

  section("constraints");
  await throwsAsync("cost must be positive", () => insert({ funding_txn_id: "t5", cost_minor: 0 }), "CHECK constraint");
  await throwsAsync("MANUAL needs a value", () => insert({ funding_txn_id: "t5", valuation_mode: "MANUAL" }), "CHECK constraint");
  await throwsAsync("currency is INR only", () => insert({ funding_txn_id: "t5", currency: "USD" }), "CHECK constraint");
  await throwsAsync("loan cannot be a liability record", () => insert({ funding_txn_id: "t5", record_type: "LIABILITY", treatment: "LOAN", expense_account_code: null }), "CHECK constraint");
  await throwsAsync("quantity only on assets", () => insert({ funding_txn_id: "t5", record_type: "SPEND", kind: "OTHER", quantity_milli: 1000, unit: "UNIT" }), "CHECK constraint");
  await throwsAsync("minor only for child/grandchild/sibling", () => insert({ funding_txn_id: "t5", beneficiary_is_minor: 1 }), "CHECK constraint");
  await throwsAsync("purity only on metals", () => insert({ funding_txn_id: "t5", kind: "LAND", purity_permille: 999 }), "CHECK constraint");
  await throwsAsync("one live item per funding transaction", () => insert({ funding_txn_id: "t1" }), "UNIQUE");
  await throwsAsync("idempotency key unique per user", () => client.execute("INSERT INTO family_held_items(id,user_id,record_type,beneficiary_name,relation,kind,description,purchase_date,cost_minor,treatment,expense_account_code,funding_txn_id,idempotency_key) VALUES('dup','u1','SPEND','Ma','PARENT','OTHER','x','2026-11-01',1,'GIFT','Expenses:Family','t6','k1')"), "UNIQUE");
  await throwsAsync("funding txn must exist", () => insert({ funding_txn_id: "nope" }), "FOREIGN KEY");
  await client.execute("UPDATE family_held_items SET deleted_at = 1 WHERE funding_txn_id = 't1'");
  await insert({ funding_txn_id: "t1" });
  checkTrue("a tombstoned item frees its funding txn", true);

  section("rollback");
  await run(`${dir}/rollback/0052_family_held_items.down.sql`);
  check("table and indexes gone", (await rows("SELECT name FROM sqlite_master WHERE name LIKE 'family_held_items%'")).length, 0);
  check("ledger untouched by rollback", Number((await rows("SELECT count(*) AS n FROM transactions"))[0].n), 12);

  section("re-apply");
  await run(`${dir}/0052_family_held_items.sql`);
  v = await validation();
  check("V1 again: 4 objects", v.objects.length, 4);
  await insert({ funding_txn_id: "t7" });
  check("insert works after re-apply", Number((await rows("SELECT count(*) AS n FROM family_held_items"))[0].n), 1);

  section("user delete cascades");
  await client.execute("DELETE FROM user WHERE id='u1'");
  check("rows removed with the user", Number((await rows("SELECT count(*) AS n FROM family_held_items"))[0].n), 0);
  done();
}
void main();

/**
 * Migration 0051 (avg-buy-price-incl-excl-tax.md T2): charge status, tax credits and
 * the STT split. Against a throwaway file DB: legacy-shaped rows (contract note, fused,
 * zero) get the right status, the per-lot STT backfill is pro-rata and bounded, the
 * backfill is idempotent (0 changes on a re-run), ledger balances are untouched, the
 * validation queries return 0, and the rollback then a re-apply both work. Made-up figures.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createClient } from "@libsql/client";
import { newUuid } from "@/core/kernel";
import { check, checkTrue, done, section } from "./harness";

const client = createClient({ url: `file:tmp/migration-0051-${newUuid()}.db` });
const dir = "src/infra/db/migrations";
const statements = (path: string) =>
  readFileSync(path, "utf8").split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
const run = async (path: string) => {
  for (const s of statements(path)) await client.execute(s);
};
const one = async (sql: string) => (await client.execute(sql)).rows[0];
const n = async (sql: string) => Number(Object.values((await one(sql)) ?? { v: -1 })[0]);

async function main() {
  await client.execute("PRAGMA foreign_keys=ON");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files.filter((f) => f < "0051")) await run(`${dir}/${f}`);

  await client.execute("INSERT INTO user(id,name,email) VALUES('u1','u1','u1@example.test')");
  await client.execute(
    "INSERT INTO ledger_accounts(id,user_id,code,name,type,currency) VALUES('acc1','u1','Assets:Investments:X','X','ASSET','INR')",
  ).catch(() => undefined);
  const inst = (await client.execute("PRAGMA table_info(instruments)")).rows.map((r) => String(r.name));
  const required = (await client.execute("PRAGMA table_info(instruments)")).rows.filter((r) => Number(r.notnull) === 1 && r.dflt_value === null).map((r) => String(r.name));
  const values: Record<string, string> = { id: "'i1'", user_id: "'u1'", symbol: "'X'", name: "'X'", kind: "'LISTED_EQUITY'", currency: "'INR'", asset_account_id: "'acc1'", unit: "'SHARE'" };
  const cols = required.filter((c) => inst.includes(c));
  await client.execute(`INSERT INTO instruments(${cols.join(",")}) VALUES(${cols.map((c) => values[c] ?? "'x'").join(",")})`);

  const trade = (id: string, side: string, charges: Record<string, number>, capitalisation: string | null = null) => {
    const keys = Object.keys(charges);
    return client.execute({
      sql: `INSERT INTO trades(id,user_id,instrument_id,side,traded_on,quantity,price_per_unit_minor,capitalisation${keys.map((k) => "," + k).join("")}) VALUES(?,?,?,?,?,?,?,?${keys.map(() => ",?").join("")})`,
      args: [id, "u1", "i1", side, "2025-04-01", 1000000000, 100000, capitalisation, ...keys.map((k) => charges[k])],
    });
  };
  const lot = (id: string, tradeId: string, buyCharges: number) =>
    client.execute({
      sql: "INSERT INTO lots(id,user_id,instrument_id,buy_trade_id,acquired_on,original_quantity,remaining_quantity,cost_per_unit_minor,cost_minor,buy_charges_minor,currency) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      args: [id, "u1", "i1", tradeId, "2025-04-01", 1000000000, 1000000000, 100000, 1000000, buyCharges, "INR"],
    });

  section("legacy-shaped rows before 0051");
  await trade("t-note", "BUY", { stt_minor: 1000, stamp_duty_minor: 150, exchange_txn_charge_minor: 31, sebi_turnover_fee_minor: 1, gst_minor: 6 });
  await trade("t-fused", "BUY", { other_charges_minor: 2500 });
  await trade("t-zero", "BUY", {});
  await trade("t-expensed", "BUY", { stt_minor: 500 }, "EXPENSE");
  await trade("t-split", "BUY", { stt_minor: 1000, brokerage_minor: 1000 });
  await lot("l-note", "t-note", 1188);
  await lot("l-fused", "t-fused", 2500);
  await lot("l-zero", "t-zero", 0);
  await lot("l-expensed", "t-expensed", 0);
  // A corporate action split one buy into two lots, each with half the charges.
  await lot("l-split-a", "t-split", 1000);
  await lot("l-split-b", "t-split", 1000);
  await client.execute("CREATE TABLE _pre_0051_counts AS SELECT (SELECT COUNT(*) FROM trades) t, (SELECT COUNT(*) FROM lots) l, (SELECT COALESCE(SUM(buy_charges_minor),0) FROM lots) c");

  section("apply 0051");
  const started = Date.now();
  await run(`${dir}/0051_charge_breakdown_tax_credit.sql`);
  console.log(`      (applied in ${Date.now() - started} ms)`);
  const status = async (id: string) => String((await one(`SELECT breakdown_status s FROM trades WHERE id='${id}'`)).s);
  check("per-component charges → CONTRACT_NOTE", await status("t-note"), "CONTRACT_NOTE");
  check("one fused total → FUSED (D3)", await status("t-fused"), "FUSED");
  check("no charges recorded → UNKNOWN (D3)", await status("t-zero"), "UNKNOWN");
  const nd = async (id: string) => n(`SELECT non_deductible_buy_charges_minor v FROM lots WHERE id='${id}'`);
  check("contract-note lot: STT 10.00 split out", await nd("l-note"), 1000);
  check("fused lot: nothing to split", await nd("l-fused"), 0);
  check("expensed lot: nothing capitalised, nothing split", await nd("l-expensed"), 0);
  check("split lot A gets its pro-rata STT share", await nd("l-split-a"), 500);
  check("split lot B gets its pro-rata STT share", await nd("l-split-b"), 500);
  check("tax credit defaults to 0", await n("SELECT SUM(tax_credit_minor) v FROM trades"), 0);
  check("lot_match columns exist with default 0", await n("SELECT COUNT(*) v FROM pragma_table_info('lot_matches') WHERE name LIKE 'non_deductible_%'"), 2);

  section("validation queries (each 0)");
  check("no NULL status", await n("SELECT COUNT(*) v FROM trades WHERE breakdown_status IS NULL"), 0);
  check("no bad status", await n("SELECT COUNT(*) v FROM trades WHERE breakdown_status NOT IN ('ENTERED','CONTRACT_NOTE','FUSED','UNKNOWN')"), 0);
  check("STT within buy charges", await n("SELECT COUNT(*) v FROM lots WHERE non_deductible_buy_charges_minor > buy_charges_minor OR non_deductible_buy_charges_minor < 0"), 0);
  check("credit has a kind", await n("SELECT COUNT(*) v FROM trades WHERE tax_credit_minor < 0 OR (tax_credit_minor > 0 AND tax_credit_kind IS NULL)"), 0);
  const counts = await one("SELECT (SELECT COUNT(*) FROM trades) t, (SELECT COUNT(*) FROM lots) l, (SELECT COALESCE(SUM(buy_charges_minor),0) FROM lots) c");
  const pre = await one("SELECT * FROM _pre_0051_counts");
  check("row counts and buy charges unchanged", `${counts.t}/${counts.l}/${counts.c}`, `${pre.t}/${pre.l}/${pre.c}`);

  section("backfill is idempotent");
  const backfill = statements(`${dir}/0051_charge_breakdown_tax_credit.sql`).filter((s) => /^(--[^\n]*\n)*\s*UPDATE/m.test(s) && !s.includes("ALTER"));
  checkTrue("four backfill statements found", backfill.length === 4);
  let changed = 0;
  for (const s of backfill) changed += (await client.execute(s)).rowsAffected;
  check("a second run changes 0 rows", changed, 0);

  section("rollback, then re-apply");
  await run(`${dir}/rollback/0051_charge_breakdown_tax_credit.down.sql`);
  check("trades columns gone", await n("SELECT COUNT(*) v FROM pragma_table_info('trades') WHERE name IN ('breakdown_status','tax_credit_minor','tax_credit_kind')"), 0);
  check("lots column gone", await n("SELECT COUNT(*) v FROM pragma_table_info('lots') WHERE name='non_deductible_buy_charges_minor'"), 0);
  check("rows kept on rollback", await n("SELECT COUNT(*) v FROM trades"), 5);
  check("foreign keys hold", (await client.execute("PRAGMA foreign_key_check")).rows.length, 0);
  await run(`${dir}/0051_charge_breakdown_tax_credit.sql`);
  check("re-apply restores the statuses", await status("t-fused"), "FUSED");
  check("re-apply restores the STT split", await nd("l-note"), 1000);
  done();
}
void main();

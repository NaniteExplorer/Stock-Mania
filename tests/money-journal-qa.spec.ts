/**
 * Independent QA (P9) for the money journal + salary cycles (P12). Written by the QA agent,
 * not the implementer. Covers: per-user isolation of cycles, beneficiaries and the export
 * read path; ledger tables untouched by journal writes; a tricky cycle boundary; the
 * register memo never entering spent; masking. Made-up figures, temp SQLite only.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { FixedClock, UserId, newUuid } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import type { JournalEntryInput, MoneyJournalEntry } from "@/domain/money-journal";
import { buildSalaryCycles, registerDuplicateIds } from "@/domain/salary-cycles";
import * as schema from "@/infra/db/schema";
import { MONEY_JOURNAL_DDL } from "@/infra/money-journal-table";
import { DrizzleMoneyJournalRepository, DrizzleMoneyJournalWriter } from "@/infra/money-journal-store";
import {
  BeneficiarySuggestionsQuery, JournalOverviewQuery, SalaryCyclesQuery,
  type CycleNetWorthReader, type FamilyRegisterReader, type RegisterRecord,
} from "@/app/money-journal.usecases";
import { newRequestContext } from "@/infra/unit-of-work";
import { journalCsv } from "../app/(root)/earnings/journal/journal-export";
import { buildCycleDetail, buildCyclesList } from "../app/(root)/earnings/journal/cycles/cycles-model";
import { check, checkTrue, done, section } from "./harness";

const file = `tmp/money-journal-qa-${newUuid()}.db`;
const client = createClient({ url: `file:${file}` });
const db = drizzle(client, { schema });
const alice = UserId.from("qa-alice"), bob = UserId.from("qa-bob");
const clock = new FixedClock(new Date("2026-12-23T06:00:00Z"));
const INR = Currency.INR;
const rs = (r: number) => Money.fromMinor(BigInt(r) * 100n, INR);
const d = CalendarDate.parse;
const n = async (sql: string) => Number((await client.execute(sql)).rows[0].n);
const input = (o: Partial<JournalEntryInput> = {}): JournalEntryInput => ({
  occurredOn: d("2025-01-31"), direction: "IN", category: "SALARY", title: "Salary", counterparty: "Acme", note: null,
  gross: rs(100000), tds: rs(10000), otherDeductions: null, net: null, tags: [], postingId: null, incomeStreamId: null, physicalAssetId: null, ...o,
});
const out = (on: string, amount: number, o: Partial<JournalEntryInput> = {}) =>
  input({ occurredOn: d(on), direction: "OUT", category: "GADGET_ELECTRONICS", title: `Spend ${on}`, gross: rs(amount), tds: null, counterparty: null, ...o });

async function main() {
  await client.execute("PRAGMA foreign_keys=ON");
  const dir = "src/infra/db/migrations";
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const s of readFileSync(`${dir}/${name}`, "utf8").split("--> statement-breakpoint")) if (s.trim()) await client.execute(s);
  }
  for (const s of MONEY_JOURNAL_DDL) await client.execute(s);
  for (const u of [alice, bob]) await client.execute({ sql: "INSERT INTO user(id,name,email) VALUES(?,?,?)", args: [u.value, u.value, `${u.value}@example.test`] });

  const repo = new DrizzleMoneyJournalRepository(db);
  const aw = new DrizzleMoneyJournalWriter(db, newRequestContext(alice.value, clock));
  const bw = new DrizzleMoneyJournalWriter(db, newRequestContext(bob.value, clock));

  const ledgerSql = ["transactions", "postings", "ledger_accounts", "lots"].map((t) => `(SELECT count(*) FROM ${t})`).join("+");
  const ledgerBefore = await n(`SELECT ${ledgerSql} AS n`);

  // Alice: salaries 31 Jan, 28 Feb (non-leap), two on 1 Mar (one cycle), arrears 15 Mar, salary 2 May.
  await aw.create(alice, input());
  await aw.create(alice, input({ occurredOn: d("2025-02-28") }));
  await aw.create(alice, input({ occurredOn: d("2025-03-01"), counterparty: "Acme" }));
  await aw.create(alice, input({ occurredOn: d("2025-03-01"), counterparty: "Side Gig", gross: rs(20000), tds: null }));
  await aw.create(alice, input({ occurredOn: d("2025-03-15"), category: "ARREARS", title: "Arrears", gross: rs(5000), tds: null }));
  await aw.create(alice, input({ occurredOn: d("2025-05-02"), counterparty: "Acme" }));
  await aw.create(alice, out("2025-01-10", 999));                              // before first salary
  await aw.create(alice, out("2025-02-27", 700));                              // last day of cycle 31 Jan
  await aw.create(alice, out("2025-02-28", 300, { forWhom: "FAMILY", beneficiaryName: "Maa", beneficiaryRelation: "PARENT" }));
  await aw.create(alice, out("2025-03-02", 400, { forWhom: "FAMILY", beneficiaryName: " maa ", beneficiaryRelation: "PARENT" }));
  await aw.create(alice, out("2025-03-03", 250, { forWhom: "FAMILY", beneficiaryName: "Maa", beneficiaryRelation: "SIBLING" }));
  // A FAMILY-tagged IN must not enter splits.
  await aw.create(alice, input({ occurredOn: d("2025-03-04"), category: "GIFT", title: "Gift", gross: rs(1000), tds: null, forWhom: "FAMILY", beneficiaryName: "Kid", beneficiaryRelation: "CHILD" }));
  // Bob: one salary and one family spend.
  await bw.create(bob, input({ occurredOn: d("2025-03-01"), counterparty: "Bob Corp" }));
  await bw.create(bob, out("2025-03-05", 123, { forWhom: "FAMILY", beneficiaryName: "Bobs Dad", beneficiaryRelation: "PARENT" }));

  section("ledger untouched by journal writes");
  check("transactions+postings+accounts+lots unchanged", await n(`SELECT ${ledgerSql} AS n`), ledgerBefore);
  const first = (await repo.list(alice))[0];
  await aw.update(alice, first.id, { ...first, title: "Edited" });
  await aw.tombstone(alice, first.id);
  await aw.restore(alice, first.id);
  check("still unchanged after update/tombstone/restore", await n(`SELECT ${ledgerSql} AS n`), ledgerBefore);

  section("tricky cycle boundaries");
  const book = buildSalaryCycles(await repo.list(alice), d("2025-06-10"));
  check("4 cycles (same-day 1 Mar salaries share one)", book.cycles.map((c) => c.key).join(","), "2025-01-31,2025-02-28,2025-03-01,2025-05-02");
  check("31 Jan cycle ends 27 Feb", book.cycles[0].end.toISO(), "2025-02-27");
  check("27 Feb spend is in the 31 Jan cycle", book.cycles[0].spent.minor, rs(700).minor);
  check("28 Feb cycle is one day", book.cycles[1].days, 1);
  check("28 Feb family spend in the one-day cycle", book.cycles[1].spent.minor, rs(300).minor);
  check("1 Mar cycle income sums both salaries + arrears", book.cycles[2].income.minor, rs(90000 + 20000 + 5000 + 1000).minor);
  check("arrears + gift are other earnings (D-MJ4), not salary", book.cycles[2].otherEarnings.minor, rs(6000).minor);
  check("1 Mar cycle runs 62 days → LONG", [book.cycles[2].days, book.cycles[2].long].join(), "62,true");
  checkDeepEmployers(book.cycles[2].employers);
  check("last cycle open to today", [book.cycles[3].open, book.cycles[3].end.toISO()].join(), "true,2025-06-10");
  check("before-first-salary bucket", book.beforeFirstSalary?.spent.minor, rs(999).minor);
  check("before bucket ends day before first salary", book.beforeFirstSalary?.end.toISO(), "2025-01-30");
  const c3 = book.cycles[2];
  check("Maa/maa PARENT one person, Maa SIBLING another", c3.byWhom.map((w) => w.label.toLowerCase()).join("|"), "maa (parent)|maa (sibling)");
  checkTrue("FAMILY-tagged IN (Kid) not in splits", !c3.byWhom.some((w) => w.label.includes("Kid")));
  check("split by whom sums to spent", c3.byWhom.reduce((t, w) => t + w.total.minor, 0n), c3.spent.minor);
  check("split by category sums to spent", c3.byCategory.reduce((t, w) => t + w.total.minor, 0n), c3.spent.minor);
  check("saved is signed, never clamped", book.cycles[1].saved.minor, rs(90000 - 300).minor);
  const neg = buildSalaryCycles([...(await repo.list(alice)), { ...out("2025-05-03", 500000), id: "zz" } as MoneyJournalEntry], d("2025-06-10"));
  checkTrue("negative saved shows as negative", neg.cycles[3].saved.isNegative);
  const backdated = buildSalaryCycles([...(await repo.list(alice)), { ...input({ occurredOn: d("2025-04-01") }), id: "bd" } as MoneyJournalEntry], d("2025-06-10"));
  check("back-dated salary splits the long cycle", backdated.cycles[2].end.toISO(), "2025-03-31");

  section("register memo never in spent; duplicate hint advisory");
  const register: RegisterRecord[] = [{ id: "r1", on: d("2025-03-05"), cost: rs(400), charges: rs(0), name: "Maa", relation: "PARENT" }];
  const famOut = (await repo.list(alice)).find((e) => e.occurredOn.toISO() === "2025-03-02")!;
  check("±3 days same amount → hint", registerDuplicateIds(famOut, register).join(), "r1");
  check("4 days away → no hint", registerDuplicateIds(famOut, [{ ...register[0], on: d("2025-03-06") }]).length, 0);
  const seen: string[] = [];
  const nw: CycleNetWorthReader = {
    firstActivityOn: async (u) => { seen.push(`first:${u.value}`); return d("2025-02-01"); },
    netWorthAsOf: async (u, on) => { seen.push(`nw:${u.value}`); if (on.toISO() === "2025-05-02") throw new Error("boom"); return rs(1000000); },
  };
  const reg: FamilyRegisterReader = { live: async (u) => { seen.push(`reg:${u.value}`); return u.value === alice.value ? register : []; } };
  const q = new SalaryCyclesQuery(repo, nw, reg);
  const view = await q.execute({ userId: alice, asOf: d("2025-06-10") });
  const row1Mar = view.rows.find((r) => r.cycle.key === "2025-03-01")!;
  check("memo carries register amount", row1Mar.register?.total.minor, rs(400).minor);
  check("spent unchanged by memo", row1Mar.cycle.spent.minor, rs(400 + 250).minor);
  check("31 Jan start is before first activity → unknown", view.rows.at(-1)!.nwStart.kind, "unknown");
  check("ledger read failure → unknown, page survives", view.rows[0].nwStart.kind, "unknown");
  const detail = await q.detail({ userId: alice, asOf: d("2025-06-10"), key: "2025-03-01" });
  check("detail hint on the duplicate", detail?.registerHints.get(famOut.id)?.join(), "r1");
  checkTrue("every reader call scoped to alice", seen.every((s) => s.endsWith(alice.value)));

  section("user isolation: cycles, beneficiaries, export");
  check("bob cannot open alice's cycle key", await q.detail({ userId: bob, asOf: d("2025-06-10"), key: "2025-01-31" }), null);
  check("bob sees only his cycle", (await q.execute({ userId: bob, asOf: d("2025-06-10") })).rows.map((r) => r.cycle.key).join(), "2025-03-01");
  check("bob's same-key cycle has only his spend", (await q.detail({ userId: bob, asOf: d("2025-06-10"), key: "2025-03-01" }))?.row.cycle.spent.minor, rs(123).minor);
  const sugg = new BeneficiarySuggestionsQuery(repo, reg);
  const bobNames = (await sugg.execute({ userId: bob })).map((s) => s.name);
  check("bob's suggestions are only his", bobNames.join(), "Bobs Dad");
  checkTrue("alice's suggestions exclude bob's", !(await sugg.execute({ userId: alice })).some((s) => s.name === "Bobs Dad"));
  check("alice suggestions dedupe Maa/maa PARENT", (await sugg.execute({ userId: alice })).filter((s) => s.name.toLowerCase() === "maa").length, 2);
  const overview = new JournalOverviewQuery(repo);
  const bobCsv = journalCsv((await overview.execute({ userId: bob, filter: {}, asOf: d("2026-12-23"), withHints: false })).rows.map((r) => r.entry));
  checkTrue("bob's export has his rows only", bobCsv.includes("Bobs Dad") && !bobCsv.includes("Maa") && !bobCsv.includes("Side Gig"));
  checkTrue("export carries for-whom columns", bobCsv.split("\r\n")[0].includes("for_whom,beneficiary_name,beneficiary_relation"));

  section("masking");
  const masked = buildCyclesList(view, true);
  const json = JSON.stringify(masked);
  checkTrue("masked list hides rupee figures", !/₹\s?[0-9]/.test(json));
  const md = JSON.stringify(buildCycleDetail(detail!, true));
  checkTrue("masked detail hides rupees, keeps names", !/₹\s?[0-9]/.test(md) && md.includes("Maa"));
}

function checkDeepEmployers(e: readonly string[]) {
  // Same-day order is display-only (entries have no created_at; ids are random), so compare as a set.
  check("1 Mar cycle lists both employers", [...e].sort().join("|"), "Acme|Side Gig");
}

main().then(() => { client.close(); done(); }, (error) => { console.error(error); client.close(); process.exit(1); });

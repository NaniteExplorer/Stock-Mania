/**
 * Money journal persistence: owner scoping (another user's id is not-found),
 * atomic audited class-B writes, tombstone/restore with no hard delete, link
 * ownership, DB CHECKs, and the advisory ledger reads. Never posts. Made-up figures.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { FixedClock, UserId, newUuid } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import type { JournalEntryInput } from "@/domain/money-journal";
import * as schema from "@/infra/db/schema";
import { MONEY_JOURNAL_DDL } from "@/infra/money-journal-table";
import { DrizzleMoneyJournalRepository, DrizzleMoneyJournalWriter } from "@/infra/money-journal-store";
import { CreateJournalEntry, JournalOverviewQuery, RemoveJournalEntry } from "@/app/money-journal.usecases";
import { newRequestContext } from "@/infra/unit-of-work";
import { check, checkTrue, done, section, throwsAsync } from "./harness";

const file = `tmp/money-journal-${newUuid()}.db`;
const client = createClient({ url: `file:${file}` });
const db = drizzle(client, { schema });
const owner = UserId.from("journal-owner"), other = UserId.from("journal-other");
const clock = new FixedClock(new Date("2026-12-23T06:00:00Z"));
const INR = Currency.INR;
const rs = (rupees: number) => Money.fromMinor(BigInt(rupees) * 100n, INR);
const n = async (sql: string) => Number((await client.execute(sql)).rows[0].n);
const input = (o: Partial<JournalEntryInput> = {}): JournalEntryInput => ({
  occurredOn: CalendarDate.parse("2025-06-10"), direction: "IN", category: "SALARY", title: "Salary", counterparty: "Acme", note: null,
  gross: rs(100000), tds: rs(10000), otherDeductions: null, net: null, tags: ["work"], postingId: null, incomeStreamId: null, physicalAssetId: null, ...o,
});

async function main() {
  await client.execute("PRAGMA foreign_keys=ON");
  const dir = "src/infra/db/migrations";
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(`${dir}/${name}`, "utf8").split("--> statement-breakpoint")) if (statement.trim()) await client.execute(statement);
  }
  // Until the Phase B migration lands, the draft DDL creates the table (IF NOT EXISTS: a no-op afterwards).
  for (const statement of MONEY_JOURNAL_DDL) await client.execute(statement);
  for (const user of [owner, other]) await client.execute({ sql: "INSERT INTO user(id,name,email) VALUES(?,?,?)", args: [user.value, user.value, `${user.value}@example.test`] });

  const bank = newUuid(), income = newUuid(), otherBank = newUuid();
  for (const [id, user, code, type] of [[bank, owner, "Assets:Bank", "ASSET"], [income, owner, "Income:Salary", "INCOME"], [otherBank, other, "Assets:Bank", "ASSET"]] as const) {
    await client.execute({ sql: "INSERT INTO ledger_accounts(id,user_id,code,name,type,currency,is_system) VALUES(?,?,?,?,?,?,0)", args: [id, user.value, code, code, type, "INR"] });
  }
  const txn = async (user: UserId, date: string, debit: string, credit: string, minor: bigint, reverses: string | null = null) => {
    const t = newUuid(), d = newUuid(), c = newUuid();
    await client.execute({ sql: "INSERT INTO transactions(id,user_id,txn_type,txn_date,description,is_forecast,reverses_transaction_id) VALUES(?,?,?,?,?,0,?)", args: [t, user.value, "DEPOSIT", date, "Pay", reverses] });
    await client.execute({ sql: "INSERT INTO postings(id,transaction_id,account_id,direction,amount_minor,currency,seq) VALUES(?,?,?,?,CAST(? AS INTEGER),'INR',0)", args: [d, t, debit, "DEBIT", minor.toString()] });
    await client.execute({ sql: "INSERT INTO postings(id,transaction_id,account_id,direction,amount_minor,currency,seq) VALUES(?,?,?,?,CAST(? AS INTEGER),'INR',1)", args: [c, t, credit, "CREDIT", minor.toString()] });
    return { t, d, c };
  };
  const pay = await txn(owner, "2025-06-12", bank, income, 9000000n);   // same in-hand amount, 2 days later
  const otherPay = await txn(other, "2025-06-10", otherBank, otherBank, 9000000n);

  const repo = new DrizzleMoneyJournalRepository(db);
  const writer = new DrizzleMoneyJournalWriter(db, newRequestContext(owner.value, clock));
  const otherWriter = new DrizzleMoneyJournalWriter(db, newRequestContext(other.value, clock));
  const ledgerBefore = await n("SELECT count(*) AS n FROM postings");

  section("create, read, owner scoping");
  const created = await writer.create(owner, input());
  check("round-trips", (await repo.find(owner, created.id))?.title, "Salary");
  check("tds exact", (await repo.find(owner, created.id))?.tds?.minor, 1000000n);
  check("another user's id is not found", await repo.find(other, created.id), null);
  check("other user's list is empty", (await repo.list(other)).length, 0);
  await throwsAsync("other user cannot update it", () => otherWriter.update(other, created.id, input()), "not found");
  await throwsAsync("other user cannot remove it", () => otherWriter.tombstone(other, created.id), "not found");
  await throwsAsync("writer refuses a mismatched owner", () => writer.create(other, input()), "does not match");
  const big = await writer.create(owner, input({ gross: Money.fromMinor(9007199254740993n, INR), tds: null, title: "Big" }));
  check("bigint beyond 2^53 exact through the DB", (await repo.find(owner, big.id))?.gross.minor, 9007199254740993n);

  section("audit, no ledger effect");
  check("audited as money_journal_entry", await n("SELECT count(*) AS n FROM audit_events WHERE entity_type='money_journal_entry'"), 2);
  check("never posts", await n("SELECT count(*) AS n FROM postings"), ledgerBefore);

  section("links are owner-checked");
  await throwsAsync("someone else's posting is not found", () => writer.create(owner, input({ postingId: otherPay.d })), "not found");
  const linked = await writer.create(owner, input({ postingId: pay.d, title: "Linked" }));
  check("own posting links", linked.postingId, pay.d);
  await throwsAsync("unknown income stream not found", () => writer.create(owner, input({ incomeStreamId: "nope" })), "not found");

  section("hints");
  const overview = await new JournalOverviewQuery(repo).execute({ userId: owner, filter: {}, asOf: CalendarDate.parse("2026-12-23") });
  const kinds = Object.fromEntries(overview.rows.map((r) => [r.entry.title, r.hint.kind]));
  check("same amount ±3 days → possible duplicate", kinds.Salary, "possible-duplicate");
  check("linked → also in ledger", kinds.Linked, "also-in-ledger");
  await txn(owner, "2025-06-13", income, bank, 9000000n, pay.t);
  const after = await new JournalOverviewQuery(repo).execute({ userId: owner, filter: {}, asOf: CalendarDate.parse("2026-12-23") });
  check("reversed linked posting → warning", after.rows.find((r) => r.entry.title === "Linked")?.hint.kind, "linked-reversed");
  check("reversed movement no longer a duplicate", after.rows.find((r) => r.entry.title === "Salary")?.hint.kind, "none");

  section("update, tombstone, restore — never hard-deleted");
  const updated = await writer.update(owner, created.id, input({ title: "Salary June", net: rs(89000) }));
  check("update stored", (await repo.find(owner, created.id))?.net?.minor, 8900000n);
  check("update result", updated.title, "Salary June");
  const remove = await new RemoveJournalEntry(writer).execute({ userId: owner, id: created.id });
  checkTrue("remove ok", remove.ok);
  check("removed hidden from list", (await repo.list(owner)).some((e) => e.id === created.id), false);
  check("row still exists", await n(`SELECT count(*) AS n FROM money_journal_entries WHERE id='${created.id}'`), 1);
  check("in removed list", (await repo.removed(owner))[0]?.id, created.id);
  check("other user sees no removed entries", (await repo.removed(other)).length, 0);
  await throwsAsync("other user cannot restore", () => otherWriter.restore(other, created.id), "not found");
  await writer.restore(owner, created.id);
  check("restored", (await repo.find(owner, created.id))?.title, "Salary June");
  const removeAgain = await new RemoveJournalEntry(writer).execute({ userId: owner, id: "missing" });
  checkTrue("removing a missing id is a not-found value", !removeAgain.ok && removeAgain.error.code === "NOT_FOUND");

  section("use case returns refusals as values");
  const refused = await new CreateJournalEntry(writer).execute({ userId: owner, input: input({ direction: "OUT" }) });
  checkTrue("category mismatch → value, not throw", !refused.ok);

  section("P12 for whom: persisted, audited, owner-scoped, kept through tombstone");
  const fam = await writer.create(owner, input({ direction: "OUT", category: "MEDICAL", tds: null, title: "Maa medicine", forWhom: "FAMILY", beneficiaryName: "  Maa ", beneficiaryRelation: "PARENT" }));
  const famRead = await repo.find(owner, fam.id);
  check("FAMILY round-trips trimmed", `${famRead?.forWhom}|${famRead?.beneficiaryName}|${famRead?.beneficiaryRelation}`, "FAMILY|Maa|PARENT");
  check("old-style input reads SELF", (await repo.find(owner, created.id))?.forWhom, "SELF");
  await throwsAsync("SELF with a name refused by the writer", () => writer.create(owner, input({ forWhom: "SELF", beneficiaryName: "Maa", beneficiaryRelation: null })), "Self entry");
  await throwsAsync("FAMILY without relation refused by the writer", () => writer.create(owner, input({ direction: "OUT", category: "MEDICAL", tds: null, forWhom: "FAMILY", beneficiaryName: "Maa", beneficiaryRelation: null })), "Relation");
  check("audit snapshot carries for whom", await n(`SELECT count(*) AS n FROM audit_events WHERE entity_id='${fam.id}' AND after_json LIKE '%"forWhom":"FAMILY"%'`), 1);
  check("journal names for suggestions", (await repo.beneficiaries(owner)).map((b) => `${b.name}|${b.relation}`).join(","), "Maa|PARENT");
  check("other user sees no names", (await repo.beneficiaries(other)).length, 0);
  await writer.tombstone(owner, fam.id);
  check("tombstoned row keeps its for-whom", (await repo.removed(owner)).find((e) => e.id === fam.id)?.beneficiaryName, "Maa");
  check("tombstoned row is not hard-deleted", await n(`SELECT count(*) AS n FROM money_journal_entries WHERE id='${fam.id}' AND for_whom='FAMILY'`), 1);
  await throwsAsync("raw CHECK: relation outside the list", () => client.execute(`INSERT INTO money_journal_entries(id,user_id,occurred_on,direction,category,title,gross_minor,for_whom,beneficiary_name,beneficiary_relation) VALUES('${newUuid()}','${owner.value}','2025-01-01','OUT','MEDICAL','x',1,'FAMILY','Maa','AUNT')`), "CHECK");

  section("database CHECKs back the domain");
  const raw = (cols: string, vals: string) => client.execute(`INSERT INTO money_journal_entries(id,user_id,occurred_on,direction,category,title,gross_minor${cols}) VALUES('${newUuid()}','${owner.value}','2025-01-01',${vals})`);
  await throwsAsync("direction/category mismatch", () => raw("", "'OUT','SALARY','x',1"), "CHECK");
  await throwsAsync("negative gross", () => raw("", "'IN','SALARY','x',-1"), "CHECK");
  await throwsAsync("deductions above gross", () => raw(",tds_minor", "'IN','SALARY','x',1,2"), "CHECK");
  await throwsAsync("non-INR", () => raw(",currency", "'IN','SALARY','x',1,'USD'"), "CHECK");
  await throwsAsync("tags not an array", () => raw(",tags", "'IN','SALARY','x',1,'{}'"), "CHECK");
  await throwsAsync("both links", () => raw(",posting_id,income_stream_id", `'IN','SALARY','x',1,'${pay.d}','s'`), "CHECK");
  await throwsAsync("bad date", () => client.execute(`INSERT INTO money_journal_entries(id,user_id,occurred_on,direction,category,title,gross_minor) VALUES('${newUuid()}','${owner.value}','2025-02-30','IN','SALARY','x',1)`), "CHECK");
}

main().then(() => { client.close(); done(); }, (error) => { console.error(error); client.close(); process.exit(1); });

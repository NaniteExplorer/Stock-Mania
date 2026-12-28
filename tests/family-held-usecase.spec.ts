/**
 * Family register — integration on a throwaway DB (all migrations incl. 0052):
 * atomic gift/loan/liability posting, injected row-insert failure leaves no posting
 * (AC1), idempotency (AC2), loan is worth-neutral (AC3), D3 repost, void/restore,
 * cross-user NOT_FOUND, and the worth regression (AC5): register rows with
 * valuations never move net worth. Made-up figures.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { FixedClock, UserId, newUuid } from "@/core/kernel";
import { CalendarDate } from "@/core/time";
import { Account, AccountCode, AccountType } from "@/domain/accounts";
import { draftOf, validateDraft, type FamilyHeldDraft } from "@/domain/family-held";
import { TransactionId } from "@/domain/transactions";
import * as schema from "@/infra/db/schema";
import { DrizzleAccountRepository, DrizzleBalanceQuery, DrizzleTransactionRepository } from "@/infra/repositories";
import { DrizzleFamilyHeldRepository, DrizzleFamilyHeldWriter } from "@/infra/family-held-store";
import type { familyHeldItems } from "@/infra/family-held-table";
import { FamilyHeldRefusal, FamilyHeldService } from "@/app/family-held.usecases";
import { SeedChartOfAccounts } from "@/app/ledger.usecases";
import { newRequestContext, type TransactionExecutor } from "@/infra/unit-of-work";
import { check, checkTrue, done, section } from "./harness";

const client = createClient({ url: `file:tmp/family-usecase-${newUuid()}.db` });
const db = drizzle(client, { schema });
const owner = UserId.from("fam-owner"), other = UserId.from("fam-other");
const clock = new FixedClock(new Date("2026-12-25T06:00:00Z"));
const count = async (sql: string) => Number((await client.execute(sql)).rows[0].n);
const asOf = CalendarDate.parse("2026-12-25");

class FailingWriter extends DrizzleFamilyHeldWriter {
  protected override async insertRow(...args: [TransactionExecutor, typeof familyHeldItems.$inferInsert]): Promise<void> {
    void args;
    throw new Error("injected row failure");
  }
}

async function main() {
  await client.execute("PRAGMA foreign_keys=ON");
  const dir = "src/infra/db/migrations";
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
    for (const s of readFileSync(`${dir}/${f}`, "utf8").split("--> statement-breakpoint")) if (s.trim()) await client.execute(s);
  }
  for (const u of [owner, other]) await client.execute({ sql: "INSERT INTO user(id,name,email) VALUES(?,?,?)", args: [u.value, u.value, `${u.value}@example.test`] });
  const accounts = new DrizzleAccountRepository(db);
  const seed = new SeedChartOfAccounts(accounts);
  await seed.execute({ userId: owner });
  await seed.execute({ userId: other });
  const bank = Account.open({ userId: owner, code: AccountCode.parse("Assets:Bank:FamTest"), name: "Test bank", type: AccountType.ASSET, subtype: "BANK" });
  const card = Account.open({ userId: owner, code: AccountCode.parse("Liabilities:Card:FamTest"), name: "Test card", type: AccountType.LIABILITY, subtype: "CREDIT_CARD" });
  const otherBank = Account.open({ userId: other, code: AccountCode.parse("Assets:Bank:FamTest"), name: "Other bank", type: AccountType.ASSET, subtype: "BANK" });
  await accounts.saveMany([bank, card, otherBank]);

  const repo = new DrizzleFamilyHeldRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  const svc = (failing = false) => new FamilyHeldService(repo, accounts, journal, clock, (u) => (failing ? new FailingWriter(db, newRequestContext(u.value, clock)) : new DrizzleFamilyHeldWriter(db, newRequestContext(u.value, clock))));
  const service = svc();
  const balances = new DrizzleBalanceQuery(db);
  const worth = async () => (await balances.totals(owner, asOf));
  const nw = async () => (await worth()).netWorth.minor;

  const draft = (o: Partial<FamilyHeldDraft> = {}): FamilyHeldDraft => ({
    recordType: "ASSET", beneficiaryName: "Ma", relation: "PARENT", beneficiaryIsMinor: false, kind: "GOLD", description: "Chain 22K",
    quantityMilli: 10_000n, unit: "GRAM", purityPermille: 916, purchaseDate: "2026-11-01", costMinor: 6_000_000n, chargesMinor: 50_000n,
    treatment: "GIFT", fundingAccountId: bank.id.value, valuation: { mode: "MANUAL", valueMinor: 9_999_999_00n, valuedOn: "2026-12-01" }, ...o,
  });

  section("AC1 injected failure leaves nothing behind");
  const txBefore = await count("SELECT count(*) AS n FROM transactions");
  let threw = false;
  try { await svc(true).record(owner, draft(), "k-fail"); } catch { threw = true; }
  checkTrue("failure surfaced", threw);
  check("no transaction left", await count("SELECT count(*) AS n FROM transactions"), txBefore);
  check("no postings left", await count("SELECT count(*) AS n FROM postings"), 0);
  check("no row left", await count("SELECT count(*) AS n FROM family_held_items"), 0);

  section("gift");
  const nw0 = await nw();
  const gift = await service.record(owner, draft(), "k1");
  checkTrue("gift recorded", gift.ok);
  if (!gift.ok) throw gift.error;
  const legs = (await client.execute({ sql: "SELECT p.direction d, a.code c, CAST(p.amount_minor AS TEXT) m FROM postings p JOIN ledger_accounts a ON a.id=p.account_id WHERE p.transaction_id=? ORDER BY p.direction DESC", args: [gift.value.fundingTxnId] })).rows.map((r) => `${r.d}:${r.c}:${r.m}`);
  check("exactly two balanced legs", legs.join(" | "), "DEBIT:Expenses:Family:6050000 | CREDIT:Assets:Bank:FamTest:6050000");
  check("fingerprint family-held:<id>:1", String((await client.execute({ sql: "SELECT fingerprint f FROM transactions WHERE id=?", args: [gift.value.fundingTxnId] })).rows[0].f), `family-held:${gift.value.id}:1`);
  check("AC5 gift moves net worth by exactly −(cost+charges); estimate ignored", (await nw()) - nw0, -6_050_000n);
  check("audit written", await count(`SELECT count(*) AS n FROM audit_events WHERE entity_type='family_held_item' AND entity_id='${gift.value.id}'`), 1);

  section("AC2 idempotency");
  const again = await service.record(owner, draft(), "k1");
  check("same key returns same row", again.ok ? again.value.id : "x", gift.value.id);
  check("no extra row", await count("SELECT count(*) AS n FROM family_held_items"), 1);
  const conflict = await service.record(owner, draft({ costMinor: 1n }), "k1");
  checkTrue("different payload refused", !conflict.ok && conflict.error instanceof FamilyHeldRefusal && conflict.error.reasons.includes("IDEMPOTENCY_CONFLICT"));

  section("AC3 loan leaves held balances");
  // Owner decision 2026-12-29: Receivables (money owed to me) are excluded from net worth (src/domain/accounts.ts
  // NET_WORTH_EXCLUDED_CODES). A loan moves cash out of a held account, so it lowers net worth like a gift does.
  const nw1 = await nw();
  const loan = await service.record(owner, draft({ treatment: "LOAN", beneficiaryName: "Bhai", relation: "SIBLING" }), "k2");
  if (!loan.ok) throw loan.error;
  check("loan debits Money Owed to Me", String((await client.execute({ sql: "SELECT a.code c FROM postings p JOIN ledger_accounts a ON a.id=p.account_id WHERE p.transaction_id=? AND p.direction='DEBIT'", args: [loan.value.fundingTxnId] })).rows[0].c), "Assets:Receivables");
  check("net worth drops by the loan", (await nw()) - nw1, -6_050_000n);

  section("liability taken for family stays a real liability");
  const before = await worth();
  const liab = await service.record(owner, draft({ recordType: "LIABILITY", kind: "LOAN_EMI", description: "Surgery EMI", quantityMilli: null, unit: null, purityPermille: null, valuation: { mode: "NONE" }, fundingAccountId: card.id.value, costMinor: 2_000_000n, chargesMinor: 0n }), "k3");
  if (!liab.ok) throw liab.error;
  const after = await worth();
  check("liabilities up by the amount", after.liabilities.minor - before.liabilities.minor, 2_000_000n);
  check("net worth down by the amount", after.netWorth.minor - before.netWorth.minor, -2_000_000n);
  const badLiab = await service.record(owner, draft({ recordType: "LIABILITY", kind: "LOAN_EMI", quantityMilli: null, unit: null, purityPermille: null, valuation: { mode: "NONE" } }), "k4");
  checkTrue("liability must come from a card/loan account", !badLiab.ok);

  section("AC5 register-only insert changes nothing");
  const snap = await worth();
  await client.execute({ sql: "INSERT INTO transactions(id,user_id,txn_type,txn_date,description,is_forecast) VALUES('raw-t',?,'WITHDRAWAL','2026-01-01','unrelated, no postings',0)", args: [owner.value] });
  await client.execute({ sql: "INSERT INTO family_held_items(id,user_id,record_type,beneficiary_name,relation,kind,description,purchase_date,cost_minor,treatment,expense_account_code,funding_txn_id,idempotency_key,valuation_mode,manual_value_minor,manual_as_of) VALUES('raw1',?,'ASSET','X','PARENT','LAND','Plot','2026-01-01',100000000,'GIFT','Expenses:Family','raw-t','raw-k','MANUAL',900000000000,'2026-12-01')", args: [owner.value] });
  const snap2 = await worth();
  check("net worth identical", snap2.netWorth.minor, snap.netWorth.minor);
  check("assets identical", snap2.assets.minor, snap.assets.minor);
  check("liabilities identical", snap2.liabilities.minor, snap.liabilities.minor);

  section("AC7 edit / repost / void / restore");
  const fresh = (await repo.get(owner, gift.value.id))!;
  const edited = await service.update(owner, gift.value.id, { description: "Chain 22K (hallmarked)", documentRef: "INV-778812" }, fresh.updatedAt);
  checkTrue("register-only edit ok", edited.ok);
  check("edit touched no ledger", (await nw()) - snap2.netWorth.minor, 0n);
  const stale = await service.update(owner, gift.value.id, { note: "x" }, fresh.updatedAt - 1);
  checkTrue("stale version refused", !stale.ok);
  const cur = (await repo.get(owner, gift.value.id))!;
  const nw2 = await nw();
  const switched = await service.repost(owner, gift.value.id, { treatment: "LOAN" }, cur.updatedAt);
  if (!switched.ok) throw switched.error;
  check("D3 keeps the row id", switched.value.id, gift.value.id);
  checkTrue("funding txn moved", switched.value.fundingTxnId !== gift.value.fundingTxnId);
  check("seq incremented", switched.value.fundingSeq, 2);
  check("old txn reversed", await count(`SELECT count(*) AS n FROM transactions WHERE reverses_transaction_id='${gift.value.fundingTxnId}'`), 1);
  check("gift→loan leaves net worth unchanged", (await nw()) - nw2, 0n);
  const nw3 = await nw();
  const voided = await service.void(owner, gift.value.id);
  checkTrue("void ok", voided.ok);
  check("loan void returns the money to net worth", (await nw()) - nw3, 6_050_000n);
  checkTrue("row tombstoned", (await repo.get(owner, gift.value.id))!.deleted);
  const restored = await service.restore(owner, gift.value.id);
  checkTrue("restore ok", restored.ok);
  check("restore seq 3", restored.ok ? restored.value.fundingSeq : 0, 3);
  check("V3 drift query clean", await count("SELECT count(*) AS n FROM family_held_items f LEFT JOIN transactions t ON t.id=f.funding_txn_id AND t.user_id=f.user_id WHERE f.deleted_at IS NULL AND (t.id IS NULL OR t.deleted_at IS NOT NULL)"), 0);

  section("QA fix: stale repost refused inside the SQL transaction");
  const conc = await service.record(owner, draft({ description: "Bangle", beneficiaryName: "Didi", relation: "SIBLING" }), "k-conc");
  if (!conc.ok) throw conc.error;
  // An in-process Promise.all race is not reproducible on one libsql file client (SQLITE_BUSY
  // surfaces as an unhandled commit error), so the race is replayed deterministically: the
  // loser read the item before the winner committed, so it reverses the OLD funding txn.
  const loserView = (await repo.get(owner, conc.value.id))!;
  const loserReversal = (await journal.findById(owner, TransactionId.from(loserView.fundingTxnId)))!.reverse();
  const first = await service.repost(owner, conc.value.id, { costMinor: 7_100_000n }, loserView.updatedAt);
  checkTrue("the winner's repost succeeds", first.ok);
  const txMid = await count("SELECT count(*) AS n FROM transactions");
  const loserDraft = validateDraft(draftOf(loserView, bank.id.value, { costMinor: 7_200_000n }), "2026-12-25");
  if (!loserDraft.ok) throw new Error("draft");
  const loser = await new DrizzleFamilyHeldWriter(db, newRequestContext(owner.value, clock)).repost(owner, conc.value.id, loserDraft.value, loserReversal, loserReversal.reverse(), loserView.fundingSeq + 1, loserView.updatedAt);
  check("the loser is refused inside the SQL transaction", loser, "STALE");
  check("the loser posted nothing", await count("SELECT count(*) AS n FROM transactions"), txMid);
  check("never two reversals of the original", await count(`SELECT count(*) AS n FROM transactions WHERE reverses_transaction_id='${loserView.fundingTxnId}'`), 1);

  section("owner scoping");
  check("other user sees nothing", (await svc().list(other)).rows.length, 0);
  const steal = await service.void(other, gift.value.id);
  checkTrue("other user's void is NOT_FOUND", !steal.ok && steal.error instanceof FamilyHeldRefusal && steal.error.reasons.includes("NOT_FOUND"));
  const foreign = await service.record(owner, draft({ fundingAccountId: otherBank.id.value }), "k5");
  checkTrue("another user's account cannot fund", !foreign.ok);

  section("view");
  const view = await service.list(owner);
  check("given = live GIFT cost+charges (liability EMI + raw plot + reposted bangle; the switched loan excluded; estimates excluded)", view.givenMinor, 2_000_000n + 100_000_000n + 7_150_000n);
  check("lent = live LOAN rows", view.lentMinor, 6_050_000n * 2n);
  checkTrue("names suggested", view.names.includes("Ma"));
  check("count is a number of items", await service.count(owner), view.rows.length);
  done();
}
void main();

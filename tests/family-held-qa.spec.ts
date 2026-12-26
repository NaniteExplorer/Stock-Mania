/**
 * Independent QA spec (Testing/QA Agent, 2026-12-26) for the Family register.
 * Written without reference to the implementer's tests' assertions: user isolation
 * across every read/write path, and net-worth invariance (estimates/valuation edits
 * never move worth; money edits move it by exactly the ledger delta; every posting
 * balances). Made-up figures, throwaway DB.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { FixedClock, UserId, newUuid } from "@/core/kernel";
import { CalendarDate } from "@/core/time";
import { Account, AccountCode, AccountType } from "@/domain/accounts";
import type { FamilyHeldDraft } from "@/domain/family-held";
import * as schema from "@/infra/db/schema";
import { DrizzleAccountRepository, DrizzleBalanceQuery, DrizzleTransactionRepository } from "@/infra/repositories";
import { DrizzleFamilyHeldRepository, DrizzleFamilyHeldWriter } from "@/infra/family-held-store";
import { FamilyHeldService } from "@/app/family-held.usecases";
import { SeedChartOfAccounts } from "@/app/ledger.usecases";
import { newRequestContext } from "@/infra/unit-of-work";
import { check, checkTrue, done, section } from "./harness";

const client = createClient({ url: `file:tmp/family-qa-${newUuid()}.db` });
const db = drizzle(client, { schema });
const alice = UserId.from("qa-alice"), bob = UserId.from("qa-bob");
const clock = new FixedClock(new Date("2026-12-26T06:00:00Z"));
const asOf = CalendarDate.parse("2026-12-26");
const n = async (sql: string, args: (string | number)[] = []) => Number((await client.execute({ sql, args })).rows[0].n);

async function main() {
  await client.execute("PRAGMA foreign_keys=ON");
  const dir = "src/infra/db/migrations";
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort())
    for (const s of readFileSync(`${dir}/${f}`, "utf8").split("--> statement-breakpoint")) if (s.trim()) await client.execute(s);
  for (const u of [alice, bob]) await client.execute({ sql: "INSERT INTO user(id,name,email) VALUES(?,?,?)", args: [u.value, u.value, `${u.value}@example.test`] });
  const accounts = new DrizzleAccountRepository(db);
  const seed = new SeedChartOfAccounts(accounts);
  await seed.execute({ userId: alice });
  await seed.execute({ userId: bob });
  const aBank = Account.open({ userId: alice, code: AccountCode.parse("Assets:Bank:QA"), name: "A bank", type: AccountType.ASSET, subtype: "BANK" });
  const aCard = Account.open({ userId: alice, code: AccountCode.parse("Liabilities:Card:QA"), name: "A card", type: AccountType.LIABILITY, subtype: "CREDIT_CARD" });
  const bBank = Account.open({ userId: bob, code: AccountCode.parse("Assets:Bank:QA"), name: "B bank", type: AccountType.ASSET, subtype: "BANK" });
  await accounts.saveMany([aBank, aCard, bBank]);

  const repo = new DrizzleFamilyHeldRepository(db);
  const service = new FamilyHeldService(repo, accounts, new DrizzleTransactionRepository(db), clock, (u) => new DrizzleFamilyHeldWriter(db, newRequestContext(u.value, clock)));
  const balances = new DrizzleBalanceQuery(db);
  const totals = (u: UserId) => balances.totals(u, asOf);
  const draft = (o: Partial<FamilyHeldDraft> = {}): FamilyHeldDraft => ({
    recordType: "ASSET", beneficiaryName: "Nani", relation: "GRANDPARENT", beneficiaryIsMinor: false, kind: "GOLD", description: "Bangle",
    quantityMilli: 20_000n, unit: "GRAM", purityPermille: 916, purchaseDate: "2026-10-01", costMinor: 12_000_000n, chargesMinor: 30_000n,
    treatment: "GIFT", fundingAccountId: aBank.id.value, valuation: { mode: "MANUAL", valueMinor: 50_000_000_00n, valuedOn: "2026-12-01" }, ...o,
  });
  const d = draft;

  section("QA net-worth invariance");
  const t0 = await totals(alice);
  const g = await service.record(alice, d(), "g1");
  if (!g.ok) throw g.error;
  const t1 = await totals(alice);
  check("gift: net worth −(cost+charges), estimate ₹50L ignored", t1.netWorth.minor - t0.netWorth.minor, -12_030_000n);
  check("gift: liabilities unchanged", t1.liabilities.minor, t0.liabilities.minor);
  const cur = (await repo.get(alice, g.value.id))!;
  const up = await service.update(alice, g.value.id, { valuation: { mode: "MANUAL", valueMinor: 9_000_000_000_00n, valuedOn: "2026-12-20" }, quantityMilli: 999_000n }, cur.updatedAt);
  checkTrue("valuation/quantity edit ok", up.ok);
  const t2 = await totals(alice);
  check("valuation edit: net worth identical", t2.netWorth.minor, t1.netWorth.minor);
  check("valuation edit: assets identical", t2.assets.minor, t1.assets.minor);
  const c2 = (await repo.get(alice, g.value.id))!;
  const rp = await service.repost(alice, g.value.id, { costMinor: 10_000_000n }, c2.updatedAt);
  if (!rp.ok) throw rp.error;
  check("amount repost: net worth moves by exactly the delta", (await totals(alice)).netWorth.minor - t2.netWorth.minor, 2_000_000n);
  const spendCard = await service.record(alice, d({ recordType: "SPEND", kind: "MEDICAL", description: "Hospital", quantityMilli: null, unit: null, purityPermille: null, valuation: { mode: "NONE" }, fundingAccountId: aCard.id.value, costMinor: 500_000n, chargesMinor: 0n }), "s1");
  if (!spendCard.ok) throw spendCard.error;
  const t3 = await totals(alice);
  const v = await service.void(alice, spendCard.value.id);
  checkTrue("void card spend ok", v.ok);
  const t4 = await totals(alice);
  check("void card spend: liabilities back down", t4.liabilities.minor - t3.liabilities.minor, -500_000n);
  check("void card spend: net worth back up", t4.netWorth.minor - t3.netWorth.minor, 500_000n);
  check("every family transaction balances (Σdebit = Σcredit)", await n(`SELECT count(*) AS n FROM (SELECT p.transaction_id, SUM(CASE p.direction WHEN 'DEBIT' THEN p.amount_minor ELSE -p.amount_minor END) s FROM postings p JOIN transactions t ON t.id=p.transaction_id WHERE t.user_id=? GROUP BY p.transaction_id HAVING s<>0)`, [alice.value]), 0);
  const bad = await service.record(alice, d({ recordType: "LIABILITY", kind: "OTHER", description: "x", quantityMilli: null, unit: null, purityPermille: null, valuation: { mode: "NONE" }, treatment: "LOAN", fundingAccountId: aCard.id.value }), "bad-loan");
  checkTrue("A2: LOAN on LIABILITY refused", !bad.ok);

  section("QA user isolation");
  const bobT0 = await totals(bob);
  check("bob get → null", await repo.get(bob, g.value.id), null);
  check("bob detail → null", await service.detail(bob, g.value.id), null);
  check("bob findByKey(alice key) → null", await repo.findByKey(bob, "g1"), null);
  check("bob list empty", (await service.list(bob)).rows.length, 0);
  check("bob count 0", await service.count(bob), 0);
  check("bob names empty", (await service.list(bob)).names.length, 0);
  const c3 = (await repo.get(alice, g.value.id))!;
  checkTrue("bob update refused", !(await service.update(bob, g.value.id, { note: "pwn" }, c3.updatedAt)).ok);
  checkTrue("bob repost refused", !(await service.repost(bob, g.value.id, { costMinor: 1n }, c3.updatedAt)).ok);
  checkTrue("bob void refused", !(await service.void(bob, g.value.id)).ok);
  checkTrue("bob restore of alice's voided row refused", !(await service.restore(bob, spendCard.value.id)).ok);
  check("alice row untouched", (await repo.get(alice, g.value.id))!.updatedAt, c3.updatedAt);
  checkTrue("alice voided row still voided", (await repo.get(alice, spendCard.value.id))!.deleted);
  const same = await service.record(bob, d({ fundingAccountId: bBank.id.value }), "g1");
  checkTrue("bob may reuse alice's idempotency key independently", same.ok && same.value.id !== g.value.id);
  checkTrue("bob cannot fund from alice's bank", !(await service.record(bob, d(), "steal")).ok);
  checkTrue("bob funding history of alice row empty", (await repo.fundingHistory(bob, g.value.id)).length === 0);
  check("bob's fundingAccounts can't see alice txns", (await repo.fundingAccounts(bob, [g.value.fundingTxnId])).size, 0);
  let threw = false;
  try { await new DrizzleFamilyHeldWriter(db, newRequestContext(alice.value, clock)).void(bob, g.value.id, null as never); } catch { threw = true; }
  checkTrue("writer refuses an actor ≠ owner", threw);
  check("alice's ops never moved bob's worth (except bob's own gift)", (await totals(bob)).netWorth.minor - bobT0.netWorth.minor, -12_030_000n);
  done();
}
void main();

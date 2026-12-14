/** Editing a policy's Wallet premium link: owner-only, expense-only, audited, posts nothing. */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { FixedClock, UserId, newUuid } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { PriceSteps, Recurrence } from "@/core/recurrence";
import { CalendarDate } from "@/core/time";
import { InsurancePolicy } from "@/domain/insurance";
import * as schema from "@/infra/db/schema";
import { DrizzleInsuranceRepository } from "@/infra/manual-finance";
import { DrizzleInsurancePremiumLinkWriter, DrizzleInsuranceWriter } from "@/infra/manual-finance-writes";
import { newRequestContext } from "@/infra/unit-of-work";
import { DrizzleWalletTrackedRecords } from "@/infra/wallet/tracked-records";
import { trackedInsuranceAccounts } from "@/app/wallet-sync.usecases";
import type { WalletAccount, WalletRecord } from "@/domain/wallet-sync";
import { check, done, section, throwsAsync } from "./harness";

const file = `tmp/insurance-premium-link-${newUuid()}.db`;
const client = createClient({ url: `file:${file}` });
const db = drizzle(client, { schema });
const owner = UserId.from("link-owner"), other = UserId.from("link-other");
const context = newRequestContext(owner.value, new FixedClock(new Date("2026-12-14T12:00:00Z")), { requestId: "link-request" });
const INR = Currency.of("INR"), on = CalendarDate.parse;
const policy = new InsurancePolicy({ id: "p1", kind: "HEALTH", insurer: "Star Health", insured: "Self", currency: INR,
  premiumSchedule: new Recurrence({ cadence: "ANNUAL", anchor: on("2025-01-10"), endsOn: null, cancelNotice: null }),
  premium: new PriceSteps([{ from: on("2025-01-10"), amount: null }]), sumInsured: null, endsOn: null });
const account = (id: string, user: UserId, type: string) => client.execute({
  sql: "INSERT INTO ledger_accounts(id,user_id,code,name,type,subtype,currency,is_system) VALUES(?,?,?,?,?,?,?,?)",
  args: [id, user.value, `${type}:${id}`, id, type, type === "EXPENSE" ? "GENERAL" : "BANK", "INR", 0] });
const count = async (table: string) => Number((await client.execute(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);

async function main() {
  await client.execute("PRAGMA foreign_keys=ON");
  const dir = "src/infra/db/migrations";
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(`${dir}/${f}`, "utf8").split("--> statement-breakpoint")) if (statement.trim()) await client.execute(statement);
  }
  for (const user of [owner, other]) await client.execute({ sql: "INSERT INTO user(id,name,email) VALUES(?,?,?)", args: [user.value, user.value, `${user.value}@example.test`] });
  await account("insurance-exp", owner, "EXPENSE");
  await account("bank", owner, "ASSET");
  await account("others-exp", other, "EXPENSE");
  await new DrizzleInsuranceWriter(db, context).create(owner, policy);
  const writer = new DrizzleInsurancePremiumLinkWriter(db, context), repo = new DrizzleInsuranceRepository(db);
  const postings = await count("postings");

  section("an existing policy can be linked, re-linked and unlinked");
  await writer.linkPremiums(owner, "p1", { accountId: "insurance-exp", keyword: "  Star  " });
  check("linked with trimmed keyword", JSON.stringify((await repo.find(owner, "p1"))!.premiumLink), JSON.stringify({ accountId: "insurance-exp", keyword: "Star" }));
  await writer.linkPremiums(owner, "p1", { accountId: "insurance-exp", keyword: "" });
  check("blank keyword stored as none", (await repo.find(owner, "p1"))!.premiumLink?.keyword ?? null, null);
  await writer.linkPremiums(owner, "p1", null);
  check("unlinked", (await repo.find(owner, "p1"))!.premiumLink, null);

  section("refusals");
  await throwsAsync("an asset account is not a premium category", () => writer.linkPremiums(owner, "p1", { accountId: "bank", keyword: null }), "expense");
  await throwsAsync("another user's category is refused", () => writer.linkPremiums(owner, "p1", { accountId: "others-exp", keyword: null }), "expense");
  await throwsAsync("unknown policy refused", () => writer.linkPremiums(owner, "nope", null), "not found");
  await throwsAsync("acting for another user refused", () => writer.linkPremiums(other, "p1", null), "owner");

  section("a Wallet insurance account can be linked; its records stay outside the ledger");
  const snapshot = { accounts: [
    { walletAccountId: "w-max", name: "Axis Max Life Insurance", type: "Insurance", archived: false, balanceMinor: "-2420128", currency: "INR" },
    { walletAccountId: "w-bank", name: "AXIS Bank", type: "General", archived: false, balanceMinor: "0", currency: "INR" },
  ] };
  await client.execute({ sql: "INSERT INTO wallet_links(user_id,link_id,last_result,created_at,updated_at) VALUES(?,?,?,?,?)", args: [owner.value, "l1", JSON.stringify(snapshot), 0, 0] });
  check("only insurance-type Wallet accounts are offered", JSON.stringify(await repo.walletAccounts(owner)), JSON.stringify([{ id: "wallet:w-max", name: "Axis Max Life Insurance" }]));
  check("another user sees none", (await repo.walletAccounts(other)).length, 0);
  await client.execute({ sql: "UPDATE wallet_links SET last_result=? WHERE user_id=?", args: [JSON.stringify({ accounts: [...snapshot.accounts,
    { walletAccountId: "w-conn", name: "Connected Insurance", type: "Insurance", archived: false, balanceMinor: "0", currency: "INR" }] }), owner.value] });
  await client.execute({ sql: "INSERT INTO wallet_account_map(user_id,wallet_account_id,wallet_account_name,kosh_account_id,created_at) VALUES(?,?,?,?,?)", args: [owner.value, "w-conn", "Connected Insurance", "bank", 0] });
  check("an insurance account already connected to Kosh is not offered", JSON.stringify((await repo.walletAccounts(owner)).map((a) => a.id)), JSON.stringify(["wallet:w-max"]));
  await writer.linkPremiums(owner, "p1", { accountId: "wallet:w-max", keyword: null });
  check("wallet link hydrates", (await repo.find(owner, "p1"))!.premiumLink?.accountId, "wallet:w-max");
  await throwsAsync("a non-insurance Wallet account is refused", () => writer.linkPremiums(owner, "p1", { accountId: "wallet:w-bank", keyword: null }), "Wallet insurance");
  await throwsAsync("an unknown Wallet account is refused", () => writer.linkPremiums(owner, "p1", { accountId: "wallet:nope", keyword: null }), "Wallet insurance");

  const accounts = [{ id: "w-max", accountType: "Insurance" }, { id: "w-bank", accountType: "General" }, { id: "w-mapped", accountType: "Insurance" }] as unknown as WalletAccount[];
  check("tracked: insurance type, not connected", trackedInsuranceAccounts(accounts, new Set(["w-mapped"])).join(","), "w-max");
  const rec = (id: string, accountId: string, amount: string, date: string): WalletRecord => ({ id, accountId, note: "Axis Max life premium", amount, currencyCode: "INR",
    recordDate: `${date}T06:00:00Z`, recordType: "EXPENSE", categoryName: "Insurances", updatedAt: date, transfer: null });
  const store = new DrizzleWalletTrackedRecords(db);
  check("store starts empty, so a no-change sync still fills it", await store.isEmpty(owner), true);
  await store.replace(owner, ["w-max"], [rec("r1", "w-max", "-2009.44", "2026-11-05"), rec("r2", "w-max", "-2009.44", "2026-12-05"), rec("r3", "w-bank", "-50", "2026-12-05"), rec("r4", "w-max", "100.00", "2026-12-06")], new Date(0));
  check("store no longer empty", await store.isEmpty(owner), false);
  check("another user's store is still empty", await store.isEmpty(other), true);
  const legs = await repo.walletLegs(owner, ["wallet:w-max", "insurance-exp"]);
  check("only the tracked account's records are kept", legs.length, 3);
  check("signs: out +, in −", legs.map((l) => l.amount.isPositive).join(","), "true,true,false");
  await store.replace(owner, [], [], new Date(0));
  check("replace clears accounts no longer tracked", (await repo.walletLegs(owner, ["wallet:w-max"])).length, 0);
  check("other user's records untouched/none", (await repo.walletLegs(other, ["wallet:w-max"])).length, 0);

  section("spending only");
  check("no postings were made", await count("postings"), postings);
  const audits = await client.execute("SELECT count(*) AS n FROM audit_events WHERE entity_type='insurance_policy' AND action='UPDATE'");
  check("each change is audited", Number(audits.rows[0].n), 4);

  section("edit and delete a policy");
  const policies = new DrizzleInsuranceWriter(db, context);
  const edited = new InsurancePolicy({ ...policy, insurer: "Star Health & Allied", insured: "Self + spouse",
    premiumSchedule: new Recurrence({ cadence: "ANNUAL", anchor: on("2025-02-01"), endsOn: null, cancelNotice: null }),
    premium: new PriceSteps([{ from: on("2025-02-01"), amount: Money.fromRupees("18500", INR) }]) });
  await policies.update(owner, edited);
  const saved = (await repo.find(owner, "p1"))!;
  check("insurer edited", saved.insurer, "Star Health & Allied");
  check("whom it covers edited", saved.insured, "Self + spouse");
  check("premium replaced by the new one", saved.premium.entries().map((e) => `${e.from.toISO()}=${e.amount?.toDecimalString()}`).join(","), "2025-02-01=18500.00");
  check("Wallet link kept through an edit", saved.premiumLink?.accountId, "wallet:w-max");
  await throwsAsync("editing an unknown policy refused", () => policies.update(owner, new InsurancePolicy({ ...edited, id: "nope" })), "not found");
  await throwsAsync("editing as another user refused", () => policies.update(other, edited), "owner");
  await throwsAsync("deleting as another user refused", () => policies.remove(other, "p1"), "owner");
  await policies.remove(owner, "p1");
  check("deleted policy is gone from the list", (await repo.list(owner)).length, 0);
  await throwsAsync("deleting twice refused", () => policies.remove(owner, "p1"), "not found");
  check("edit and delete post nothing", await count("postings"), postings);
  const removed = await client.execute("SELECT count(*) AS n FROM audit_events WHERE entity_type='insurance_policy' AND action='SOFT_DELETE'");
  check("delete is audited", Number(removed.rows[0].n), 1);
}

main().then(done).catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => {
  client.close();
  for (const suffix of ["", "-shm", "-wal"]) {
    try { rmSync(file + suffix, { force: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error; }
  }
});

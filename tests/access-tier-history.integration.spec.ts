/**
 * Access-tier history, end to end on a temp SQLite file (access-tier-history.md steps 2, 4, 5):
 * migrate → backfill propose → accept (one batch) → timeline → undo; card_product_links kept
 * in sync; foreign ids answer NOT_FOUND; ordering refused; export; FK cascade; validation
 * queries from the migration header return no rows.
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { eq } from "drizzle-orm";
import * as schema from "@/infra/db/schema";
import { cardLifecycleEvents, cardProductLinks, ledgerAccounts, users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { Percentage, Quantity, Rate } from "@/core/numeric";
import { Days, Ordinal } from "@/core/units";
import { CalendarDate } from "@/core/time";
import { BillingCycleRule, type CardTerms } from "@/domain/assets";
import { DrizzleAccountRepository, DrizzleCardTermsRepository, DrizzleTransactionRepository } from "@/infra/repositories";
import { OpenAccount, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { OpenCreditCard, RecordSpend } from "@/app/banking.usecases";
import { RecordTransaction } from "@/app/ledger.usecases";
import { AccountCode } from "@/domain/accounts";
import { newRequestContext } from "@/infra/unit-of-work";
import { DrizzleCardLifecycleReader, DrizzleCardLifecycleWriter } from "@/infra/db/card-lifecycle.repo";
import { DrizzleCardBenefitWriter } from "@/infra/card-benefit-store";
import { catalogAt } from "@/infra/card-catalog/editions";
import {
  AcceptLifecycleBackfill,
  EditCardLifecycleEvent,
  ExportCardLifecycle,
  ProposeLifecycleBackfill,
  RecordCardLifecycleEvent,
  RemoveCardLifecycleEvent,
  RestoreCardLifecycleEvent,
  UndoLifecycleBatch,
  ViewAccessTierHistory,
} from "@/app/access-tier-history.usecases";
import { check, checkTrue, done, section } from "./harness";

const DB_FILE = "./tmp/access-tier-history-integration.db";
const on = CalendarDate.parse;
const ASOF = on("2026-12-25");
const TERMS: CardTerms = {
  creditLimit: Money.fromRupees("200000"), cycle: new BillingCycleRule(Ordinal(18), Days(20)), financeRate: Rate.annual("42"),
  minimumDuePercent: Percentage.of("5"), minimumDueFloor: Money.fromRupees("500"), lateFee: Money.fromRupees("500"),
  annualFee: Money.fromRupees("2500"), gstOnCharges: Percentage.of("18"), pointsPerHundred: Quantity.fromString("4"),
};

async function main() {
  for (const suffix of ["", "-shm", "-wal"]) { try { rmSync(DB_FILE + suffix); } catch { /* not there */ } }
  const client = createClient({ url: "file:" + DB_FILE });
  await client.execute("PRAGMA foreign_keys = ON");
  const db = drizzle(client, { schema }) as unknown as Database;
  const dir = "./src/infra/db/migrations";
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(`${dir}/${file}`, "utf8").split("--> statement-breakpoint")) {
      const trimmed = statement.trim();
      if (trimmed) await client.execute(trimmed);
    }
  }

  const now = new Date("2026-12-25T10:00:00Z");
  const clock = new FixedClock(now);
  const me = UserId.from("user_ath_1");
  const other = UserId.from("user_ath_2");
  for (const u of [me, other]) await db.insert(users).values({ id: u.value, name: u.value, email: `${u.value}@example.com`, emailVerified: true, createdAt: now, updatedAt: now });

  const accountRepo = new DrizzleAccountRepository(db);
  const openAccount = new OpenAccount(accountRepo, new DrizzleTransactionRepository(db), clock);
  const openCard = new OpenCreditCard(openAccount, new DrizzleCardTermsRepository(db));
  const cardFor = async (userId: UserId, name: string, openedOn: string) => {
    await new SeedChartOfAccounts(accountRepo).execute({ userId }).catch(() => undefined);
    const r = await openCard.execute({ userId, name, institution: "HDFC Bank", accountNumberSuffix: "1111", terms: TERMS, openingBalance: Money.fromRupees("1000"), openingBalanceOn: on(openedOn) });
    if (!r.ok) throw new Error(`card setup failed: ${r.error.message}`);
    return r.value.accountId.value;
  };
  const regalia = await cardFor(me, "HDFC Regalia", "2023-03-14");
  const millennia = await cardFor(me, "HDFC Millennia", "2022-01-10");
  const foreign = await cardFor(other, "Their card", "2022-01-10");
  // Regalia is in use: a spend this month keeps it inside the 12-month activity window.
  const groceries = (await accountRepo.findByCode(me, AccountCode.parse("Expenses:Food:Groceries")))!;
  const spend = new RecordSpend(accountRepo, new RecordTransaction(accountRepo, new DrizzleTransactionRepository(db)));
  const regaliaId = (await accountRepo.list(me, { includeClosed: true })).find((a) => a.id.value === regalia)!.id;
  for (let m = on("2023-04-05"); m.isOnOrBefore(on("2026-12-05")); m = m.plusMonths(2)) {
    const spent = await spend.execute({ userId: me, fromAccountId: regaliaId, categoryAccountId: groceries.id, amount: Money.fromRupees("500"), postedOn: m, narration: "Groceries" });
    if (!spent.ok) throw new Error(`spend failed: ${spent.error.message}`);
  }
  await db.update(ledgerAccounts).set({ isClosed: true }).where(eq(ledgerAccounts.id, millennia));

  // Today's links, as the existing benefits flow writes them.
  await new DrizzleCardBenefitWriter(db, newRequestContext(me.value, clock)).link(me, regalia, "hdfc-regalia");
  await new DrizzleCardBenefitWriter(db, newRequestContext(me.value, clock)).link(me, millennia, "hdfc-millennia");

  const reader = new DrizzleCardLifecycleReader(db);
  const writerFor = (u: UserId) => new DrizzleCardLifecycleWriter(db, newRequestContext(u.value, clock));
  const exists = (id: string) => catalogAt(ASOF).product(id) !== null;
  const view = new ViewAccessTierHistory(reader, catalogAt);
  const linkOf = async (accountId: string) => (await db.select().from(cardProductLinks).where(eq(cardProductLinks.accountId, accountId)))[0]?.productId;

  section("empty history");
  const empty = await view.execute({ userId: me, asOf: ASOF });
  check("no intervals before any event", empty.ok && empty.value.intervals.length, 0);
  check("proposals pending", empty.ok && empty.value.pendingProposals, 3);

  section("backfill: propose → accept in one batch → idempotent");
  const proposals = await new ProposeLifecycleBackfill(reader).execute({ userId: me });
  if (!proposals.ok) throw new Error("propose failed");
  check("proposal keys", proposals.value.map((p) => `${p.kind}@${p.effectiveOn}`).sort().join(","), "CLOSED@2022-01-11,OPENED@2022-01-10,OPENED@2023-03-14");
  checkTrue("no foreign card proposed", proposals.value.every((p) => p.accountId !== foreign));
  checkTrue("nothing proposed EXACT", proposals.value.every((p) => p.precision !== "EXACT"));
  const accept = new AcceptLifecycleBackfill(reader, writerFor(me), exists);
  const refusedForeign = await accept.execute({ userId: me, asOf: ASOF, rows: [{ accountId: foreign, kind: "OPENED", effectiveOn: "2022-01-10", precision: "ASSUMED", productId: "hdfc-millennia", source: "BACKFILL" }] });
  check("foreign card in a review → NOT_FOUND", !refusedForeign.ok && refusedForeign.error.code, "NOT_FOUND");
  const accepted = await accept.execute({ userId: me, asOf: ASOF, rows: proposals.value.map((p) => ({ accountId: p.accountId, kind: p.kind, effectiveOn: p.effectiveOn, precision: p.precision, productId: p.productId, source: p.source })) });
  if (!accepted.ok) throw new Error(`accept failed: ${accepted.error.message}`);
  check("three events written", accepted.value.ids.length, 3);
  const again = await new ProposeLifecycleBackfill(reader).execute({ userId: me });
  check("re-proposing is a no-op", again.ok && again.value.length, 0);

  section("timeline read");
  const t1 = await view.execute({ userId: me, asOf: ASOF });
  if (!t1.ok) throw new Error("view failed");
  check("first interval: Millennia mid", `${t1.value.intervals[0].from}:${t1.value.intervals[0].tier}`, "2022-01-10:MID");
  check("current: Regalia premium", t1.value.current?.tier, "PREMIUM");
  checkTrue("backfilled spans are low confidence (hatched)", t1.value.intervals.every((i) => i.lowConfidence));
  check("no peak from assumed history", t1.value.peak, null);
  check("catalog version stamped", t1.value.current?.catalogVersion, "2026-12-14");

  section("owner edits upgrade confidence; product change keeps link in sync");
  const regaliaOpen = t1.value.events.find((e) => e.accountId === regalia && e.kind === "OPENED")!;
  const edit = new EditCardLifecycleEvent(reader, writerFor(me), exists);
  check("owner confirms the open date as EXACT", (await edit.execute({ userId: me, asOf: ASOF, eventId: regaliaOpen.id, patch: { effectiveOn: "2023-03-01", precision: "EXACT" } })).ok, true);
  const record = new RecordCardLifecycleEvent(writerFor(me), exists);
  const changed = await record.execute({ userId: me, asOf: ASOF, event: { accountId: regalia, kind: "PRODUCT_CHANGED", effectiveOn: "2025-06-01", precision: "EXACT", productId: "hdfc-infinia" } });
  check("product change recorded", changed.ok, true);
  check("link follows the latest product event", await linkOf(regalia), "hdfc-infinia");
  const t2 = await view.execute({ userId: me, asOf: ASOF });
  check("tier rises from the change date", t2.ok && t2.value.intervals.find((i) => i.from === "2025-06-01")?.tier, "SUPER_PREMIUM");
  check("before the first edition the catalog is ASSUMED", t2.ok && t2.value.intervals.find((i) => i.from === "2025-06-01")?.confidence, "ASSUMED");
  check("from the first edition (2026-12-14) the current span is EXACT", t2.ok && `${t2.value.current?.from}:${t2.value.current?.tier}:${t2.value.current?.confidence}`, "2026-12-14:SUPER_PREMIUM:EXACT");
  check("peak lifetime from EXACT history", t2.ok && `${t2.value.peak?.tier}@${t2.value.peak?.since}`, "SUPER_PREMIUM@2026-12-14");
  const pit = t2.ok ? t2.value.intervals.find((i) => i.from === "2023-03-01") : null;
  check("2023 still judged premium (point-in-time)", pit?.tier, "PREMIUM");

  section("refusals");
  const before = await record.execute({ userId: me, asOf: ASOF, event: { accountId: regalia, kind: "CLOSED", effectiveOn: "2020-01-01", precision: "EXACT" } });
  check("event before the card opened refused", !before.ok && before.error.code, "VALIDATION_FAILED");
  const dup = await record.execute({ userId: me, asOf: ASOF, event: { accountId: regalia, kind: "OPENED", effectiveOn: "2023-03-01", precision: "EXACT", productId: "hdfc-regalia" } });
  check("second opening refused", !dup.ok && dup.error.code, "VALIDATION_FAILED");
  const future = await record.execute({ userId: me, asOf: ASOF, event: { accountId: regalia, kind: "MARKED_INACTIVE", effectiveOn: "2027-01-01", precision: "EXACT" } });
  check("future date refused", !future.ok && future.error.code, "VALIDATION_FAILED");
  const badProduct = await record.execute({ userId: me, asOf: ASOF, event: { accountId: regalia, kind: "PRODUCT_CHANGED", effectiveOn: "2025-07-01", precision: "EXACT", productId: "not-a-card" } });
  check("unknown catalog product refused", !badProduct.ok && badProduct.error.code, "VALIDATION_FAILED");
  const foreignRecord = await new RecordCardLifecycleEvent(writerFor(me), exists).execute({ userId: me, asOf: ASOF, event: { accountId: foreign, kind: "OPENED", effectiveOn: "2022-01-10", precision: "EXACT", productId: "hdfc-millennia" } });
  check("foreign card → NOT_FOUND", !foreignRecord.ok && foreignRecord.error.code, "NOT_FOUND");
  const changeId = changed.ok ? changed.value.id : "";
  const theirRemove = await new RemoveCardLifecycleEvent(writerFor(other)).execute({ userId: other, eventId: changeId });
  check("another user's event id → NOT_FOUND", !theirRemove.ok && theirRemove.error.code, "NOT_FOUND");
  const theirEdit = await new EditCardLifecycleEvent(reader, writerFor(other), exists).execute({ userId: other, asOf: ASOF, eventId: changeId, patch: { precision: "ASSUMED" } });
  check("another user's edit → NOT_FOUND", !theirEdit.ok && theirEdit.error.code, "NOT_FOUND");
  const theirView = await view.execute({ userId: other, asOf: ASOF });
  check("another user sees none of my events", theirView.ok && theirView.value.events.length, 0);

  section("tombstone / restore keep the link in sync");
  check("remove product change", (await new RemoveCardLifecycleEvent(writerFor(me)).execute({ userId: me, eventId: changeId })).ok, true);
  check("link falls back to the opening product", await linkOf(regalia), "hdfc-regalia");
  check("restore product change", (await new RestoreCardLifecycleEvent(writerFor(me)).execute({ userId: me, eventId: changeId })).ok, true);
  check("link follows again", await linkOf(regalia), "hdfc-infinia");

  section("undo of the backfill batch");
  const undo = await new UndoLifecycleBatch(writerFor(me)).execute({ userId: me, batchId: accepted.value.batchId });
  check("undo tombstones the batch rows still live", undo.ok && undo.value.tombstoned, 3);
  const theirUndo = await new UndoLifecycleBatch(writerFor(other)).execute({ userId: other, batchId: accepted.value.batchId });
  check("another user cannot undo my batch", !theirUndo.ok && theirUndo.error.code, "NOT_FOUND");
  const afterUndo = await reader.events(me);
  check("only the owner's product change remains live", afterUndo.map((e) => e.kind).join(","), "PRODUCT_CHANGED");
  // Regalia keeps its live product change, so only Millennia's open + close come back.
  check("proposals come back after undo", await new ProposeLifecycleBackfill(reader).execute({ userId: me }).then((r) => (r.ok ? r.value.length : -1)), 2);

  section("validation queries (migration 0049 header) return no rows");
  const queries = readFileSync(`${dir}/0049_card_lifecycle.sql`, "utf8").split("\n").filter((l) => /^--\s+SELECT/.test(l)).map((l) => l.replace(/^--\s+/, ""));
  check("four validation queries present", queries.length, 4);
  for (const [i, q] of queries.entries()) check(`validation query ${i + 1}`, (await client.execute(q)).rows.length, 0);

  section("export");
  const exported = await new ExportCardLifecycle(reader).execute({ userId: me });
  check("export names the table", exported.ok && exported.value.table, "card_lifecycle_events");
  check("export carries live events", exported.ok && exported.value.rows.length, 1);
  checkTrue("export has no card number or limit fields", exported.ok && !JSON.stringify(exported.value).match(/suffix|limit|pan\b/i));
  const theirExport = await new ExportCardLifecycle(reader).execute({ userId: other });
  check("export is user-scoped", theirExport.ok && theirExport.value.rows.length, 0);

  section("deleting a card account cascades its events");
  const total = async () => (await db.select().from(cardLifecycleEvents).where(eq(cardLifecycleEvents.accountId, regalia))).length;
  checkTrue("events exist before (tombstones included)", (await total()) > 0);
  const fk = (await client.execute("SELECT * FROM pragma_foreign_key_list('card_lifecycle_events')")).rows.map((r) => `${r.table}:${r.on_delete}`).sort().join(",");
  check("FKs cascade from ledger_accounts and user", fk, "ledger_accounts:CASCADE,user:CASCADE");
  // A bare account with no postings can be deleted outright: prove the cascade on one.
  const bare = await cardFor(me, "Bare card", "2024-01-01");
  await writerFor(me).record(me, { accountId: bare, kind: "OPENED", effectiveOn: on("2024-01-01"), precision: "EXACT", productId: "hdfc-millennia", isAddOn: null, source: "OWNER", note: null });
  // Test-only purge of the bare account's own rows (the opening transaction's postings
  // restrict deletion); production never hard-deletes ledger rows.
  await client.execute("PRAGMA foreign_keys = OFF");
  await client.execute({ sql: "DELETE FROM postings WHERE account_id = ?", args: [bare] });
  await client.execute("PRAGMA foreign_keys = ON");
  await client.execute({ sql: "DELETE FROM credit_card_terms WHERE account_id = ?", args: [bare] });
  await client.execute({ sql: "DELETE FROM card_product_links WHERE account_id = ?", args: [bare] });
  await client.execute({ sql: "DELETE FROM ledger_accounts WHERE id = ?", args: [bare] });
  const left = (await client.execute({ sql: "SELECT count(*) AS n FROM card_lifecycle_events WHERE account_id = ?", args: [bare] })).rows[0].n;
  check("account delete cascaded its lifecycle events", Number(left), 0);

  client.close();
  done();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

/**
 * Drizzle adapters for card lifecycle events (class B; access-tier-history.md step 4).
 *
 * Reads are user-scoped and skip tombstones. Writes re-check card ownership inside the
 * transaction, commit with their audit event (UnitOfWork.mutateAtomic), and keep
 * `card_product_links` equal to the latest live OPENED/PRODUCT_CHANGED event in the same
 * transaction — the plan's single owner of both writes. If an account has no live product
 * event the link is left as it is (it predates the history).
 *
 * Nothing here is ledger evidence: no posting is written or read for writing.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { newUuid } from "@/core/kernel";
import { CalendarDate } from "@/core/time";
import type {
  CardFacts,
  CardLifecycleReader,
  CardLifecycleRecord,
  CardLifecycleRefusalCode,
  CardLifecycleWriter,
  LifecyclePatch,
  NewLifecycleEvent,
} from "@/app/access-tier-history.usecases";
import type { Database } from "./client";
import { auditEvents, cardLifecycleEvents, cardProductLinks, ledgerAccounts, postings, transactions, walletAccountMap } from "./schema";
import { UnitOfWork, type RequestContext, type TransactionExecutor } from "../unit-of-work";

type Owner = { value: string };
type Row = typeof cardLifecycleEvents.$inferSelect;

export class CardLifecycleRefusedError extends Error {
  constructor(readonly code: CardLifecycleRefusalCode, message: string) {
    super(message);
    this.name = "CardLifecycleRefusedError";
  }
}

const toRecord = (r: Row): CardLifecycleRecord =>
  Object.freeze({
    id: r.id,
    accountId: r.accountId,
    kind: r.kind,
    effectiveOn: CalendarDate.parse(r.effectiveOn),
    precision: r.precision,
    productId: r.productId,
    isAddOn: r.isAddOn,
    source: r.source,
    note: r.note,
  });

const image = (r: Pick<Row, "accountId" | "kind" | "effectiveOn" | "precision" | "productId" | "isAddOn" | "source" | "note">) => ({
  accountId: r.accountId, kind: r.kind, effectiveOn: r.effectiveOn, precision: r.precision, productId: r.productId, isAddOn: r.isAddOn, source: r.source, note: r.note,
});

async function assertCard(tx: TransactionExecutor, userId: string, accountId: string): Promise<void> {
  const [account] = await tx
    .select({ userId: ledgerAccounts.userId, type: ledgerAccounts.type, subtype: ledgerAccounts.subtype, deletedAt: ledgerAccounts.deletedAt })
    .from(ledgerAccounts).where(eq(ledgerAccounts.id, accountId)).limit(1);
  if (!account || account.userId !== userId || account.deletedAt !== null) throw new CardLifecycleRefusedError("NOT_FOUND", "That card was not found.");
  if (account.type !== "LIABILITY" || account.subtype !== "CREDIT_CARD") throw new CardLifecycleRefusedError("NOT_A_CARD", "Lifecycle events belong to credit cards only.");
}

async function liveFor(tx: TransactionExecutor, accountId: string): Promise<Row[]> {
  return tx.select().from(cardLifecycleEvents).where(and(eq(cardLifecycleEvents.accountId, accountId), isNull(cardLifecycleEvents.deletedAt)));
}

/** Ordering rules a schema cannot express: one opening; nothing dated before the card exists. */
function assertOrder(others: readonly Row[], candidate: Pick<Row, "kind" | "effectiveOn">): void {
  if (candidate.kind === "OPENED") {
    if (others.some((o) => o.kind === "OPENED")) throw new CardLifecycleRefusedError("DUPLICATE_OPEN", "This card already has an opening date. Edit that one instead.");
    const earlier = others.find((o) => o.effectiveOn < candidate.effectiveOn);
    if (earlier) throw new CardLifecycleRefusedError("BEFORE_OPENED", `The card cannot open after its ${earlier.kind.toLowerCase().replace("_", " ")} event on ${earlier.effectiveOn}.`);
    return;
  }
  const births = others.filter((o) => o.kind === "OPENED" || o.kind === "PRODUCT_CHANGED").map((o) => o.effectiveOn).sort();
  const opened = others.find((o) => o.kind === "OPENED")?.effectiveOn ?? births[0];
  if (candidate.kind === "PRODUCT_CHANGED" && opened === undefined) return; // the card exists from this event
  if (opened === undefined) throw new CardLifecycleRefusedError("BEFORE_OPENED", "Record when the card was opened first.");
  if (candidate.effectiveOn < opened) throw new CardLifecycleRefusedError("BEFORE_OPENED", `That date is before the card opened (${opened}).`);
}

/** Latest live product event wins: date, then PRODUCT_CHANGED over OPENED, then id — the fold's order. */
async function syncLink(tx: TransactionExecutor, userId: string, accountId: string, now: Date): Promise<void> {
  const live = (await liveFor(tx, accountId)).filter((r) => r.kind === "OPENED" || r.kind === "PRODUCT_CHANGED");
  if (live.length === 0) return;
  live.sort((a, b) => (a.effectiveOn < b.effectiveOn ? -1 : a.effectiveOn > b.effectiveOn ? 1 : a.kind === b.kind ? (a.id < b.id ? -1 : 1) : a.kind === "OPENED" ? -1 : 1));
  const productId = live[live.length - 1].productId!;
  await tx
    .insert(cardProductLinks)
    .values({ id: newUuid(), userId, accountId, productId, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: [cardProductLinks.accountId], set: { productId, deletedAt: null, updatedAt: now } });
}

export class DrizzleCardLifecycleReader implements CardLifecycleReader {
  constructor(private readonly db: Database) {}

  async events(userId: Owner): Promise<readonly CardLifecycleRecord[]> {
    const rows = await this.db
      .select()
      .from(cardLifecycleEvents)
      .where(and(eq(cardLifecycleEvents.userId, userId.value), isNull(cardLifecycleEvents.deletedAt)))
      .orderBy(asc(cardLifecycleEvents.effectiveOn), asc(cardLifecycleEvents.id));
    return rows.map(toRecord);
  }

  async cards(userId: Owner): Promise<readonly CardFacts[]> {
    const accounts = await this.db
      .select({ id: ledgerAccounts.id, name: ledgerAccounts.name, isClosed: ledgerAccounts.isClosed })
      .from(ledgerAccounts)
      .where(and(eq(ledgerAccounts.userId, userId.value), eq(ledgerAccounts.type, "LIABILITY"), eq(ledgerAccounts.subtype, "CREDIT_CARD"), isNull(ledgerAccounts.deletedAt)));
    if (accounts.length === 0) return [];
    const ids = accounts.map((a) => a.id);
    const [links, wallet, spans] = await Promise.all([
      this.db.select({ accountId: cardProductLinks.accountId, productId: cardProductLinks.productId }).from(cardProductLinks)
        .where(and(eq(cardProductLinks.userId, userId.value), inArray(cardProductLinks.accountId, ids), isNull(cardProductLinks.deletedAt))),
      this.db.select({ accountId: walletAccountMap.koshAccountId }).from(walletAccountMap)
        .where(and(eq(walletAccountMap.userId, userId.value), inArray(walletAccountMap.koshAccountId, ids), isNull(walletAccountMap.deletedAt))),
      this.db
        .select({ accountId: postings.accountId, first: sql<string>`min(${transactions.txnDate})`, last: sql<string>`max(${transactions.txnDate})` })
        .from(postings)
        .innerJoin(transactions, eq(transactions.id, postings.transactionId))
        .where(and(eq(transactions.userId, userId.value), isNull(transactions.deletedAt), inArray(postings.accountId, ids)))
        .groupBy(postings.accountId),
    ]);
    const link = new Map(links.map((l) => [l.accountId, l.productId]));
    const mapped = new Set(wallet.map((w) => w.accountId));
    const span = new Map(spans.map((s) => [s.accountId, s]));
    return accounts
      .map((a): CardFacts => {
        const s = span.get(a.id);
        return Object.freeze({
          accountId: a.id,
          name: a.name,
          isClosed: a.isClosed,
          walletImported: mapped.has(a.id),
          firstPosting: s?.first ? CalendarDate.parse(s.first) : null,
          lastPosting: s?.last ? CalendarDate.parse(s.last) : null,
          currentProductId: link.get(a.id) ?? null,
        });
      })
      .sort((a, b) => a.name.localeCompare(b.name) || (a.accountId < b.accountId ? -1 : 1));
  }

  async postingMonths(userId: Owner): Promise<readonly { accountId: string; month: string; postings: number }[]> {
    const month = sql<string>`substr(${transactions.txnDate}, 1, 7)`;
    const rows = await this.db
      .select({ accountId: postings.accountId, month, postings: sql<number>`count(*)` })
      .from(postings)
      .innerJoin(transactions, eq(transactions.id, postings.transactionId))
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, postings.accountId))
      .where(and(eq(transactions.userId, userId.value), isNull(transactions.deletedAt), eq(ledgerAccounts.userId, userId.value), eq(ledgerAccounts.subtype, "CREDIT_CARD")))
      .groupBy(postings.accountId, month);
    return rows.map((r) => ({ accountId: r.accountId, month: r.month, postings: Number(r.postings) }));
  }
}

export class DrizzleCardLifecycleWriter implements CardLifecycleWriter {
  constructor(
    private readonly db: Database,
    private readonly context: RequestContext,
  ) {}

  private assertOwner(userId: Owner): void {
    if (this.context.userId !== userId.value) throw new Error("Card lifecycle owner does not match the request context.");
  }

  private uow() {
    return new UnitOfWork(this.db, this.context);
  }

  private async insert(tx: TransactionExecutor, userId: string, e: NewLifecycleEvent, now: Date): Promise<{ id: string; after: ReturnType<typeof image> }> {
    await assertCard(tx, userId, e.accountId);
    const row = { accountId: e.accountId, kind: e.kind, effectiveOn: e.effectiveOn.toISO(), precision: e.precision, productId: e.productId, isAddOn: e.isAddOn, source: e.source, note: e.note };
    assertOrder(await liveFor(tx, e.accountId), row);
    const id = newUuid();
    await tx.insert(cardLifecycleEvents).values({ id, userId, ...row, createdAt: now, updatedAt: now });
    if (e.kind === "OPENED" || e.kind === "PRODUCT_CHANGED") await syncLink(tx, userId, e.accountId, now);
    return { id, after: image(row) };
  }

  async record(userId: Owner, e: NewLifecycleEvent): Promise<string> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    return this.uow().mutateAtomic({
      action: "CREATE",
      entityType: "card_lifecycle_events",
      entityId: e.accountId,
      before: null,
      touchedAccountIds: [],
      event: { type: "card_lifecycle.recorded", aggregateType: "card_lifecycle_events", aggregateId: e.accountId, payload: { kind: e.kind, effectiveOn: e.effectiveOn.toISO() }, effectiveOn: null },
      apply: async (tx) => {
        const { id, after } = await this.insert(tx, userId.value, e, now);
        return { result: id, after: { id, ...after } };
      },
    });
  }

  private async owned(tx: TransactionExecutor, userId: string, eventId: string): Promise<Row> {
    const [row] = await tx.select().from(cardLifecycleEvents).where(eq(cardLifecycleEvents.id, eventId)).limit(1);
    if (!row || row.userId !== userId) throw new CardLifecycleRefusedError("NOT_FOUND", "That card event was not found.");
    return row;
  }

  async update(userId: Owner, eventId: string, patch: LifecyclePatch): Promise<void> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    await this.uow().mutateAtomic({
      action: "UPDATE",
      entityType: "card_lifecycle_events",
      entityId: eventId,
      before: null,
      touchedAccountIds: [],
      event: { type: "card_lifecycle.updated", aggregateType: "card_lifecycle_events", aggregateId: eventId, payload: {}, effectiveOn: null },
      apply: async (tx) => {
        const row = await this.owned(tx, userId.value, eventId);
        if (row.deletedAt !== null) throw new CardLifecycleRefusedError("NOT_FOUND", "That card event was removed.");
        const next = {
          effectiveOn: patch.effectiveOn ? patch.effectiveOn.toISO() : row.effectiveOn,
          precision: patch.precision ?? row.precision,
          productId: row.kind === "OPENED" || row.kind === "PRODUCT_CHANGED" ? (patch.productId !== undefined ? patch.productId : row.productId) : null,
          isAddOn: patch.isAddOn !== undefined ? patch.isAddOn : row.isAddOn,
          note: patch.note !== undefined ? patch.note : row.note,
        };
        assertOrder((await liveFor(tx, row.accountId)).filter((o) => o.id !== eventId), { kind: row.kind, effectiveOn: next.effectiveOn });
        await tx.update(cardLifecycleEvents).set({ ...next, updatedAt: now }).where(eq(cardLifecycleEvents.id, eventId));
        await syncLink(tx, userId.value, row.accountId, now);
        return { result: undefined, before: image(row), after: image({ ...row, ...next }) };
      },
    });
  }

  async tombstone(userId: Owner, eventId: string): Promise<void> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    await this.uow().mutateAtomic({
      action: "SOFT_DELETE",
      entityType: "card_lifecycle_events",
      entityId: eventId,
      before: null,
      touchedAccountIds: [],
      event: { type: "card_lifecycle.tombstoned", aggregateType: "card_lifecycle_events", aggregateId: eventId, payload: {}, effectiveOn: null },
      apply: async (tx) => {
        const row = await this.owned(tx, userId.value, eventId);
        if (row.deletedAt !== null) throw new CardLifecycleRefusedError("NOT_FOUND", "That card event was already removed.");
        await tx.update(cardLifecycleEvents).set({ deletedAt: now, updatedAt: now }).where(eq(cardLifecycleEvents.id, eventId));
        await syncLink(tx, userId.value, row.accountId, now);
        return { result: undefined, before: image(row), after: null };
      },
    });
  }

  async restore(userId: Owner, eventId: string): Promise<void> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    await this.uow().mutateAtomic({
      action: "RESTORE",
      entityType: "card_lifecycle_events",
      entityId: eventId,
      before: null,
      touchedAccountIds: [],
      event: { type: "card_lifecycle.restored", aggregateType: "card_lifecycle_events", aggregateId: eventId, payload: {}, effectiveOn: null },
      apply: async (tx) => {
        const row = await this.owned(tx, userId.value, eventId);
        if (row.deletedAt === null) throw new CardLifecycleRefusedError("NOT_FOUND", "That card event is not removed.");
        await assertCard(tx, userId.value, row.accountId);
        assertOrder(await liveFor(tx, row.accountId), row);
        await tx.update(cardLifecycleEvents).set({ deletedAt: null, updatedAt: now }).where(eq(cardLifecycleEvents.id, eventId));
        await syncLink(tx, userId.value, row.accountId, now);
        return { result: undefined, before: null, after: image(row) };
      },
    });
  }

  async recordBatch(userId: Owner, events: readonly NewLifecycleEvent[]): Promise<{ batchId: string; ids: readonly string[] }> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    const batchId = this.context.requestId;
    return this.uow().mutateAtomic({
      action: "CREATE",
      entityType: "card_lifecycle_events",
      entityId: batchId,
      before: null,
      touchedAccountIds: [],
      event: { type: "card_lifecycle.backfill_accepted", aggregateType: "card_lifecycle_events", aggregateId: batchId, payload: { count: events.length }, effectiveOn: null },
      apply: async (tx) => {
        const ids: string[] = [];
        for (const e of events) ids.push((await this.insert(tx, userId.value, e, now)).id);
        return { result: { batchId, ids }, after: { batch: true, ids } };
      },
    });
  }

  async undoBatch(userId: Owner, batchId: string): Promise<number> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    return this.uow().mutateAtomic({
      action: "SOFT_DELETE",
      entityType: "card_lifecycle_events",
      entityId: batchId,
      before: null,
      touchedAccountIds: [],
      event: { type: "card_lifecycle.backfill_undone", aggregateType: "card_lifecycle_events", aggregateId: batchId, payload: {}, effectiveOn: null },
      apply: async (tx) => {
        const [audit] = await tx
          .select({ afterJson: auditEvents.afterJson })
          .from(auditEvents)
          .where(and(eq(auditEvents.userId, userId.value), eq(auditEvents.requestId, batchId), eq(auditEvents.entityType, "card_lifecycle_events"), eq(auditEvents.entityId, batchId), eq(auditEvents.action, "CREATE")))
          .limit(1);
        const ids = audit?.afterJson ? ((JSON.parse(audit.afterJson) as { ids?: unknown }).ids ?? null) : null;
        if (!Array.isArray(ids)) throw new CardLifecycleRefusedError("NOT_FOUND", "That review was not found.");
        const rows = ids.length === 0 ? [] : await tx.select().from(cardLifecycleEvents)
          .where(and(eq(cardLifecycleEvents.userId, userId.value), inArray(cardLifecycleEvents.id, ids as string[]), isNull(cardLifecycleEvents.deletedAt)));
        for (const r of rows) await tx.update(cardLifecycleEvents).set({ deletedAt: now, updatedAt: now }).where(eq(cardLifecycleEvents.id, r.id));
        for (const accountId of new Set(rows.map((r) => r.accountId))) await syncLink(tx, userId.value, accountId, now);
        return { result: rows.length, before: { ids: rows.map((r) => r.id) }, after: null };
      },
    });
  }
}

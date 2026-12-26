/**
 * Drizzle adapters for the Family register (`family_held_items`, class B, 0052).
 *
 * Every read and write is scoped to the owner; another owner's id reads exactly like
 * an absent one. Writes that move money (record, repost, void, restore) post their
 * ledger transaction and change the register row inside ONE `UnitOfWork.mutateAtomic`
 * SQL transaction, so a failure leaves neither behind (AC1). Nothing here sums
 * postings or computes any worth figure: the register is an island (AC4).
 */
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { NotFoundError, type UserId } from "@/core/kernel";
import type { Transaction } from "@/domain/transactions";
import type { FamilyHeldItem, MetalQuote, ValidDraft, Valuation } from "@/domain/family-held";
import type { Database } from "./db/client";
import { instruments, ledgerAccounts, postings, priceQuotes, transactions } from "./db/schema";
import { familyHeldItems } from "./family-held-table";
import { TransactionMapper } from "./repositories";
import { UnitOfWork, type RequestContext, type TransactionExecutor } from "./unit-of-work";

type Executor = Database | TransactionExecutor;
const t = familyHeldItems;

const columns = {
  id: t.id, recordType: t.recordType, beneficiaryName: t.beneficiaryName, relation: t.relation, beneficiaryIsMinor: t.beneficiaryIsMinor,
  kind: t.kind, description: t.description, quantity: sql<string | null>`CAST(${t.quantityMilli} AS TEXT)`, unit: t.unit,
  purityPermille: t.purityPermille, purchaseDate: t.purchaseDate,
  cost: sql<string>`CAST(${t.costMinor} AS TEXT)`, charges: sql<string>`CAST(${t.chargesMinor} AS TEXT)`,
  treatment: t.treatment, expenseAccountCode: t.expenseAccountCode, fundingTxnId: t.fundingTxnId, fundingSeq: t.fundingSeq,
  idempotencyKey: t.idempotencyKey, documentRef: t.documentRef, valuationMode: t.valuationMode,
  manualValue: sql<string | null>`CAST(${t.manualValueMinor} AS TEXT)`, manualValuedOn: t.manualValuedOn, note: t.note,
  updatedAt: t.updatedAt, deletedAt: t.deletedAt,
};
type Row = { [K in keyof typeof columns]: unknown };

function toItem(r: Row): FamilyHeldItem {
  const mode = r.valuationMode as Valuation["mode"];
  const valuation: Valuation = mode === "MANUAL"
    ? { mode, valueMinor: BigInt(r.manualValue as string), valuedOn: r.manualValuedOn as string }
    : { mode } as Valuation;
  return Object.freeze({
    id: r.id as string, recordType: r.recordType as FamilyHeldItem["recordType"], beneficiaryName: r.beneficiaryName as string,
    relation: r.relation as FamilyHeldItem["relation"], beneficiaryIsMinor: Boolean(r.beneficiaryIsMinor), kind: r.kind as FamilyHeldItem["kind"],
    description: r.description as string, quantityMilli: r.quantity === null ? null : BigInt(r.quantity as string),
    unit: (r.unit ?? null) as FamilyHeldItem["unit"], purityPermille: (r.purityPermille ?? null) as number | null,
    purchaseDate: r.purchaseDate as string, costMinor: BigInt(r.cost as string), chargesMinor: BigInt(r.charges as string),
    treatment: r.treatment as FamilyHeldItem["treatment"], expenseAccountCode: (r.expenseAccountCode ?? null) as FamilyHeldItem["expenseAccountCode"],
    fundingTxnId: r.fundingTxnId as string, fundingSeq: Number(r.fundingSeq), documentRef: (r.documentRef ?? null) as string | null,
    valuation, note: (r.note ?? null) as string | null,
    updatedAt: r.updatedAt instanceof Date ? r.updatedAt.getTime() : Number(r.updatedAt), deleted: r.deletedAt !== null,
  });
}

/** Safe-integer conversion for the INTEGER columns; exact, never a float. */
function int(v: bigint): number {
  if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < BigInt(Number.MIN_SAFE_INTEGER)) throw new RangeError("amount out of range");
  return Number(v);
}

function registerValues(d: Pick<ValidDraft, "recordType" | "beneficiaryName" | "relation" | "beneficiaryIsMinor" | "kind" | "description" | "quantityMilli" | "unit" | "purityPermille" | "documentRef" | "valuation" | "note">) {
  return {
    beneficiaryName: d.beneficiaryName, relation: d.relation, beneficiaryIsMinor: d.beneficiaryIsMinor, kind: d.kind, description: d.description,
    quantityMilli: d.quantityMilli === null ? null : int(d.quantityMilli), unit: d.unit, purityPermille: d.purityPermille,
    documentRef: d.documentRef, note: d.note, valuationMode: d.valuation.mode,
    manualValueMinor: d.valuation.mode === "MANUAL" ? int(d.valuation.valueMinor) : null,
    manualValuedOn: d.valuation.mode === "MANUAL" ? d.valuation.valuedOn : null,
  };
}

const snapshot = (i: FamilyHeldItem | null) => (i ? JSON.parse(JSON.stringify(i, (_k, v) => (typeof v === "bigint" ? v.toString() : v))) : null);

async function readOne(q: Executor, userId: UserId, id: string): Promise<FamilyHeldItem | null> {
  const [row] = await q.select(columns).from(t).where(and(eq(t.userId, userId.value), eq(t.id, id)));
  return row ? toItem(row) : null;
}

/** Owner-scoped reads. */
export class DrizzleFamilyHeldRepository {
  constructor(private readonly db: Database) {}

  async list(userId: UserId, options: { includeDeleted?: boolean } = {}): Promise<FamilyHeldItem[]> {
    const where = options.includeDeleted ? eq(t.userId, userId.value) : and(eq(t.userId, userId.value), isNull(t.deletedAt));
    const rows = await this.db.select(columns).from(t).where(where).orderBy(desc(t.purchaseDate), desc(t.createdAt));
    return rows.map(toItem);
  }

  get(userId: UserId, id: string): Promise<FamilyHeldItem | null> {
    return readOne(this.db, userId, id);
  }

  async findByKey(userId: UserId, key: string): Promise<FamilyHeldItem | null> {
    const [row] = await this.db.select(columns).from(t).where(and(eq(t.userId, userId.value), eq(t.idempotencyKey, key)));
    return row ? toItem(row) : null;
  }

  /** Count of live rows — a number of items, never money (Worth-screen link, D1). */
  async countLive(userId: UserId): Promise<number> {
    const [row] = await this.db.select({ n: sql<number>`count(*)` }).from(t).where(and(eq(t.userId, userId.value), isNull(t.deletedAt)));
    return Number(row?.n ?? 0);
  }

  async beneficiaryNames(userId: UserId): Promise<string[]> {
    const rows = await this.db.selectDistinct({ name: t.beneficiaryName }).from(t).where(eq(t.userId, userId.value)).orderBy(t.beneficiaryName);
    return rows.map((r) => r.name);
  }

  /** The account the funding transaction credits (where the money came from), per funding txn. */
  async fundingAccounts(userId: UserId, txnIds: readonly string[]): Promise<Map<string, { accountId: string; accountName: string }>> {
    if (txnIds.length === 0) return new Map();
    const rows = await this.db.select({ txnId: postings.transactionId, accountId: postings.accountId, name: ledgerAccounts.name })
      .from(postings).innerJoin(transactions, eq(transactions.id, postings.transactionId)).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, postings.accountId))
      .where(and(eq(transactions.userId, userId.value), inArray(postings.transactionId, [...txnIds]), eq(postings.direction, "CREDIT")));
    return new Map(rows.map((r) => [r.txnId, { accountId: r.accountId, accountName: r.name }]));
  }

  /** Funding transactions an item has had, oldest first (audit drawer): `family-held:<id>:<n>` fingerprints and their reversals. */
  async fundingHistory(userId: UserId, id: string): Promise<{ id: string; date: string; description: string; fingerprint: string | null; reverses: string | null }[]> {
    const own = await this.db.select({ id: transactions.id }).from(transactions)
      .where(and(eq(transactions.userId, userId.value), sql`${transactions.fingerprint} LIKE ${`family-held:${id}:%`}`));
    const ids = own.map((r) => r.id);
    if (ids.length === 0) return [];
    const rows = await this.db.select({ id: transactions.id, date: transactions.txnDate, description: transactions.description, fingerprint: transactions.fingerprint, reverses: transactions.reversesTransactionId })
      .from(transactions).where(and(eq(transactions.userId, userId.value), sql`(${inArray(transactions.id, ids)} OR ${inArray(transactions.reversesTransactionId, ids)})`))
      .orderBy(transactions.createdAt);
    return rows.map((r) => ({ id: r.id, date: String(r.date), description: r.description, fingerprint: r.fingerprint, reverses: r.reverses }));
  }

  /** Latest fine-metal benchmark per gram from the owner's own metal instruments (CLOSE, not superseded). Null when none: never ₹0. */
  async latestMetalQuote(userId: UserId, metal: "GOLD" | "SILVER"): Promise<MetalQuote | null> {
    const kind = metal === "GOLD" ? "DIGITAL_GOLD" : "DIGITAL_SILVER";
    const [row] = await this.db.select({ price: sql<string>`CAST(${priceQuotes.priceScaled} AS TEXT)`, asOf: priceQuotes.asOf })
      .from(priceQuotes).innerJoin(instruments, eq(instruments.id, priceQuotes.instrumentId))
      .where(and(eq(instruments.userId, userId.value), eq(instruments.kind, kind), eq(priceQuotes.quoteType, "CLOSE"), isNull(priceQuotes.supersededBy), eq(priceQuotes.currency, "INR")))
      .orderBy(desc(priceQuotes.asOf)).limit(1);
    if (!row) return null;
    const asOf = row.asOf as unknown;
    return { priceScaled: BigInt(row.price), asOf: typeof asOf === "string" ? asOf : (asOf as { toISO(): string }).toISO() };
  }
}

/** Atomic, audited writes. Context comes from the authenticated composition root. */
export class DrizzleFamilyHeldWriter {
  constructor(protected readonly db: Database, protected readonly context: RequestContext) {}

  private owner(userId: UserId): void {
    if (this.context.userId !== userId.value || this.context.actorId !== userId.value) throw new Error("Family register owner does not match the authenticated actor.");
  }

  /** Insert the row. Protected so a test can inject a failure here (AC1). */
  protected async insertRow(tx: TransactionExecutor, values: typeof familyHeldItems.$inferInsert): Promise<void> {
    await tx.insert(familyHeldItems).values(values);
  }

  private static async post(tx: TransactionExecutor, txn: Transaction): Promise<void> {
    await tx.insert(transactions).values(TransactionMapper.toTransactionRow(txn));
    await tx.insert(postings).values(TransactionMapper.toPostingRows(txn));
  }

  private static touched(...txns: (Transaction | null)[]): string[] {
    return [...new Set(txns.flatMap((x) => (x ? x.postings().map((p) => p.accountId.value) : [])))];
  }

  async record(userId: UserId, id: string, draft: ValidDraft, key: string, funding: Transaction): Promise<FamilyHeldItem> {
    this.owner(userId);
    const now = this.context.clock.now();
    return new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "CREATE", entityType: "family_held_item", entityId: id, before: null,
      touchedAccountIds: DrizzleFamilyHeldWriter.touched(funding),
      event: { type: "family_held_item.recorded", aggregateType: "family_held_item", aggregateId: id, payload: { id, fundingTxnId: funding.id.value }, effectiveOn: funding.txnDate },
      apply: async (tx) => {
        await DrizzleFamilyHeldWriter.post(tx, funding);
        await this.insertRow(tx, {
          id, userId: userId.value, recordType: draft.recordType, ...registerValues(draft), purchaseDate: draft.purchaseDate,
          costMinor: int(draft.costMinor), chargesMinor: int(draft.chargesMinor), currency: "INR", treatment: draft.treatment,
          expenseAccountCode: draft.expenseAccountCode, fundingTxnId: funding.id.value, fundingSeq: 1, idempotencyKey: key, createdAt: now, updatedAt: now,
        });
        const item = await readOne(tx, userId, id);
        if (!item) throw new NotFoundError("Family record", id);
        return { result: item, after: snapshot(item) };
      },
    });
  }

  /** Register-only edit: no ledger effect (AC7). Optimistic: refuses a stale `expectedUpdatedAt`. */
  async update(userId: UserId, id: string, next: ValidDraft, expectedUpdatedAt: number): Promise<FamilyHeldItem | "STALE" | "NOT_FOUND"> {
    this.owner(userId);
    const now = this.context.clock.now();
    return new UnitOfWork(this.db, this.context).mutateAtomic<FamilyHeldItem | "STALE" | "NOT_FOUND">({
      action: "UPDATE", entityType: "family_held_item", entityId: id, before: null, touchedAccountIds: [],
      event: { type: "family_held_item.updated", aggregateType: "family_held_item", aggregateId: id, payload: { id }, effectiveOn: null },
      apply: async (tx) => {
        const current = await readOne(tx, userId, id);
        if (!current || current.deleted) return { result: "NOT_FOUND", after: null };
        if (current.updatedAt !== expectedUpdatedAt) return { result: "STALE", after: null };
        await tx.update(t).set({ ...registerValues(next), updatedAt: now }).where(and(eq(t.userId, userId.value), eq(t.id, id)));
        const item = (await readOne(tx, userId, id))!;
        return { result: item, after: snapshot(item), before: snapshot(current) };
      },
    });
  }

  /**
   * D3: reverse the current funding transaction and post a new one, in one unit of
   * work. The row keeps its id; `funding_txn_id` moves; the old id stays in the audit
   * before-image and in the `family-held:<id>:<n>` fingerprint chain.
   */
  async repost(userId: UserId, id: string, next: ValidDraft, reversal: Transaction, funding: Transaction, seq: number, expectedUpdatedAt: number): Promise<FamilyHeldItem | "STALE"> {
    this.owner(userId);
    const now = this.context.clock.now();
    return new UnitOfWork(this.db, this.context).mutateAtomic<FamilyHeldItem | "STALE">({
      action: "UPDATE", entityType: "family_held_item", entityId: id, before: null,
      touchedAccountIds: DrizzleFamilyHeldWriter.touched(reversal, funding),
      event: { type: "family_held_item.reposted", aggregateType: "family_held_item", aggregateId: id, payload: { id, reversed: reversal.reversesTransactionId?.value ?? null, fundingTxnId: funding.id.value }, effectiveOn: funding.txnDate },
      apply: async (tx) => {
        const current = await readOne(tx, userId, id);
        if (!current || current.deleted) throw new NotFoundError("Family record", id);
        // Checked inside the SQL transaction (QA fix): of two concurrent reposts only one posts.
        if (current.updatedAt !== expectedUpdatedAt || current.fundingTxnId !== reversal.reversesTransactionId?.value) return { result: "STALE", after: null };
        await DrizzleFamilyHeldWriter.post(tx, reversal);
        await DrizzleFamilyHeldWriter.post(tx, funding);
        await tx.update(t).set({
          ...registerValues(next), purchaseDate: next.purchaseDate, costMinor: int(next.costMinor), chargesMinor: int(next.chargesMinor),
          treatment: next.treatment, expenseAccountCode: next.expenseAccountCode, fundingTxnId: funding.id.value, fundingSeq: seq, updatedAt: now,
        }).where(and(eq(t.userId, userId.value), eq(t.id, id)));
        const item = (await readOne(tx, userId, id))!;
        return { result: item, after: snapshot(item), before: snapshot(current) };
      },
    });
  }

  /** Tombstone the row and reverse its funding transaction (AC7). */
  async void(userId: UserId, id: string, reversal: Transaction): Promise<void> {
    this.owner(userId);
    const now = this.context.clock.now();
    await new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "SOFT_DELETE", entityType: "family_held_item", entityId: id, before: null,
      touchedAccountIds: DrizzleFamilyHeldWriter.touched(reversal),
      event: { type: "family_held_item.voided", aggregateType: "family_held_item", aggregateId: id, payload: { id, reversal: reversal.id.value }, effectiveOn: reversal.txnDate },
      apply: async (tx) => {
        const current = await readOne(tx, userId, id);
        if (!current || current.deleted) throw new NotFoundError("Family record", id);
        await DrizzleFamilyHeldWriter.post(tx, reversal);
        await tx.update(t).set({ deletedAt: now, updatedAt: now }).where(and(eq(t.userId, userId.value), eq(t.id, id)));
        return { result: undefined, after: null, before: snapshot(current) };
      },
    });
  }

  /** Un-tombstone and re-post (new fingerprint n+1). */
  async restore(userId: UserId, id: string, funding: Transaction, seq: number): Promise<FamilyHeldItem> {
    this.owner(userId);
    const now = this.context.clock.now();
    return new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "RESTORE", entityType: "family_held_item", entityId: id, before: null,
      touchedAccountIds: DrizzleFamilyHeldWriter.touched(funding),
      event: { type: "family_held_item.restored", aggregateType: "family_held_item", aggregateId: id, payload: { id, fundingTxnId: funding.id.value }, effectiveOn: funding.txnDate },
      apply: async (tx) => {
        const current = await readOne(tx, userId, id);
        if (!current || !current.deleted) throw new NotFoundError("Removed family record", id);
        await DrizzleFamilyHeldWriter.post(tx, funding);
        await tx.update(t).set({ deletedAt: null, fundingTxnId: funding.id.value, fundingSeq: seq, updatedAt: now }).where(and(eq(t.userId, userId.value), eq(t.id, id)));
        const item = (await readOne(tx, userId, id))!;
        return { result: item, after: snapshot(item), before: snapshot(current) };
      },
    });
  }
}


/**
 * Drizzle adapters for credit health (CH.3; class B). Pattern: card-minimum-due-store.
 * Reads are user-scoped and skip tombstones; every write is audited through the
 * UnitOfWork and commits with its ledger event. No PAN or report number exists here.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import { newUuid, type UserId } from "@/core/kernel";
import { CalendarDate } from "@/core/time";
import type { Attestation, Bureau, CreditEvent, CreditEventKind, ScoreSnapshot } from "@/domain/scoring/credit-health";
import type { Database } from "./db/client";
import { creditAttestations, creditEvents, creditScoreSnapshots } from "./credit-health-table";
import { ledgerAccounts } from "./db/schema";
import { UnitOfWork, type RequestContext, type TransactionExecutor } from "./unit-of-work";

export class CreditHealthRefusedError extends Error {
  constructor(readonly code: "NOT_OWNER" | "NOT_FOUND" | "DUPLICATE", message: string) {
    super(message);
    this.name = "CreditHealthRefusedError";
  }
}

export interface StoredSnapshot extends ScoreSnapshot { readonly id: string }
export interface StoredEvent extends CreditEvent { readonly id: string; readonly lender: string | null; readonly note: string | null; readonly accountId: string | null }
export interface StoredAttestation extends Attestation { readonly id: string }
export interface CreditRecords {
  readonly snapshots: readonly StoredSnapshot[];
  readonly events: readonly StoredEvent[];
  readonly attestations: readonly StoredAttestation[];
}

export interface CreditHealthReader {
  records(userId: Pick<UserId, "value">): Promise<CreditRecords>;
}

export type CreditTable = "credit_score_snapshots" | "credit_events" | "credit_attestations";

export class DrizzleCreditHealthReader implements CreditHealthReader {
  constructor(private readonly db: Database) {}

  async records(userId: Pick<UserId, "value">): Promise<CreditRecords> {
    const u = userId.value;
    const [snaps, events, atts] = await Promise.all([
      this.db.select().from(creditScoreSnapshots).where(and(eq(creditScoreSnapshots.userId, u), isNull(creditScoreSnapshots.deletedAt))).orderBy(desc(creditScoreSnapshots.asOf)),
      this.db.select().from(creditEvents).where(and(eq(creditEvents.userId, u), isNull(creditEvents.deletedAt))).orderBy(desc(creditEvents.occurredOn)),
      this.db.select().from(creditAttestations).where(and(eq(creditAttestations.userId, u), isNull(creditAttestations.deletedAt))).orderBy(desc(creditAttestations.attestedOn)),
    ]);
    return Object.freeze({
      snapshots: snaps.map((r) => Object.freeze({ id: r.id, bureau: r.bureau as Bureau, score: r.score, asOf: CalendarDate.parse(r.asOf), sourceNote: r.sourceNote })),
      events: events.map((r) => Object.freeze({ id: r.id, kind: r.kind as CreditEventKind, occurredOn: CalendarDate.parse(r.occurredOn), lender: r.lender, note: r.note, accountId: r.accountId })),
      attestations: atts.map((r) => Object.freeze({ id: r.id, kind: r.kind as CreditEventKind, attestedOn: CalendarDate.parse(r.attestedOn), windowMonths: r.windowMonths })),
    });
  }
}

export class DrizzleCreditHealthWriter {
  constructor(
    private readonly db: Database,
    private readonly context: RequestContext,
  ) {}

  private assertOwner(userId: Pick<UserId, "value">): void {
    if (this.context.userId !== userId.value) throw new Error("Credit health owner does not match the request context.");
  }

  private create(entityType: CreditTable, payload: Record<string, unknown>, insert: (tx: TransactionExecutor, id: string) => Promise<void>): Promise<string> {
    const id = newUuid();
    return new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "CREATE",
      entityType,
      entityId: id,
      before: null,
      touchedAccountIds: [],
      event: { type: `${entityType}.recorded`, aggregateType: entityType, aggregateId: id, payload, effectiveOn: null },
      apply: async (tx) => {
        await insert(tx, id);
        return { result: id, after: payload };
      },
    });
  }

  async addScore(userId: Pick<UserId, "value">, s: ScoreSnapshot): Promise<string> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    const payload = { bureau: s.bureau, score: s.score, asOf: s.asOf.toISO(), sourceNote: s.sourceNote };
    return this.create("credit_score_snapshots", payload, async (tx, id) => {
      const [dup] = await tx.select({ id: creditScoreSnapshots.id }).from(creditScoreSnapshots)
        .where(and(eq(creditScoreSnapshots.userId, userId.value), eq(creditScoreSnapshots.bureau, s.bureau), eq(creditScoreSnapshots.asOf, payload.asOf), isNull(creditScoreSnapshots.deletedAt))).limit(1);
      if (dup) throw new CreditHealthRefusedError("DUPLICATE", `A ${s.bureau} score for ${payload.asOf} is already recorded.`);
      await tx.insert(creditScoreSnapshots).values({ id, userId: userId.value, ...payload, createdAt: now, updatedAt: now });
    });
  }

  async addEvent(userId: Pick<UserId, "value">, e: { kind: CreditEventKind; occurredOn: CalendarDate; accountId: string | null; lender: string | null; note: string | null }): Promise<string> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    const payload = { kind: e.kind, occurredOn: e.occurredOn.toISO(), accountId: e.accountId, lender: e.lender, note: e.note };
    return this.create("credit_events", payload, async (tx, id) => {
      if (e.accountId !== null) {
        const [account] = await tx.select({ userId: ledgerAccounts.userId }).from(ledgerAccounts).where(eq(ledgerAccounts.id, e.accountId)).limit(1);
        if (!account || account.userId !== userId.value) throw new CreditHealthRefusedError("NOT_OWNER", "That account is not one of yours.");
      }
      await tx.insert(creditEvents).values({ id, userId: userId.value, ...payload, createdAt: now, updatedAt: now });
    });
  }

  async attest(userId: Pick<UserId, "value">, a: Attestation): Promise<string> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    const payload = { kind: a.kind, attestedOn: a.attestedOn.toISO(), windowMonths: a.windowMonths };
    return this.create("credit_attestations", payload, async (tx, id) => {
      await tx.insert(creditAttestations).values({ id, userId: userId.value, ...payload, createdAt: now, updatedAt: now });
    });
  }

  async remove(userId: Pick<UserId, "value">, table: CreditTable, id: string): Promise<void> {
    this.assertOwner(userId);
    const target = { credit_score_snapshots: creditScoreSnapshots, credit_events: creditEvents, credit_attestations: creditAttestations }[table];
    const now = this.context.clock.now();
    await new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "SOFT_DELETE",
      entityType: table,
      entityId: id,
      before: null,
      touchedAccountIds: [],
      event: { type: `${table}.tombstoned`, aggregateType: table, aggregateId: id, payload: {}, effectiveOn: null },
      apply: async (tx) => {
        const [row] = await tx.select({ userId: target.userId, deletedAt: target.deletedAt }).from(target).where(eq(target.id, id)).limit(1);
        if (!row || row.userId !== userId.value || row.deletedAt !== null) throw new CreditHealthRefusedError("NOT_FOUND", "That record does not exist.");
        await tx.update(target).set({ deletedAt: now, updatedAt: now }).where(eq(target.id, id));
        return { result: undefined, before: { id }, after: null };
      },
    });
  }
}

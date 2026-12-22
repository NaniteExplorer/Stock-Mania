/**
 * Drizzle adapters for the career compensation record (class B; CC-4,
 * career-compensation-growth.md). Reads are user-scoped and skip tombstones. Writes
 * re-check ownership inside the transaction and commit with their audit event, like
 * card-benefit-store.ts. A row that is not the caller's reads as not found.
 *
 * Amounts are never logged: audit images carry them (the owner's own audit trail),
 * but nothing here calls a logger.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { newUuid, NotFoundError, ValidationError, type UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { Count, Months, Years } from "@/core/units";
import {
  COMPENSATION_CURRENCY, compensationComponent, CompensationRevision, Employment,
  type CompensationComponent, type CompensationRepository, type CompensationWriter, type ComponentKind, type EndReason, type RevisionKind,
} from "@/domain/compensation";
import type { Database } from "./db/client";
import { compensationComponents, compensationRevisions, employments } from "./db/schema";
import { UnitOfWork, type RequestContext, type TransactionExecutor } from "./unit-of-work";

type EmploymentRow = typeof employments.$inferSelect;
type RevisionRow = typeof compensationRevisions.$inferSelect;
type ComponentRow = typeof compensationComponents.$inferSelect;

const money = (minor: number | null): Money | null => (minor === null ? null : Money.fromMinor(minor, COMPENSATION_CURRENCY));
const minor = (value: Money | null): number | null => (value === null ? null : value.toMinorNumber());

function toEmployment(row: EmploymentRow): Employment {
  return new Employment({
    id: row.id, employerName: row.employerName, institutionId: row.institutionId, role: row.role, team: row.team, location: row.location,
    startedOn: CalendarDate.parse(row.startedOn), endedOn: row.endedOn ? CalendarDate.parse(row.endedOn) : null,
    endReason: (row.endReason as EndReason | null) ?? null, notes: row.notes,
  });
}

function toComponent(row: ComponentRow): CompensationComponent {
  const equity = row.grantValueMinor === null || row.vestingYears === null || row.cliffMonths === null || row.vestingStartOn === null
    ? null
    : { grantValue: Money.fromMinor(row.grantValueMinor, COMPENSATION_CURRENCY), units: row.units === null ? null : Count(row.units), vestingYears: Years(row.vestingYears), cliffMonths: Months(row.cliffMonths), vestingStartOn: CalendarDate.parse(row.vestingStartOn) };
  return compensationComponent({ kind: row.kind as ComponentKind, label: row.label, annual: Money.fromMinor(row.annualMinor, COMPENSATION_CURRENCY), isOneTime: row.isOneTime, equity });
}

function toRevision(row: RevisionRow, components: readonly ComponentRow[]): CompensationRevision {
  return new CompensationRevision({
    id: row.id, employmentId: row.employmentId, effectiveOn: CalendarDate.parse(row.effectiveOn), kind: row.kind as RevisionKind,
    titleAtRevision: row.titleAtRevision, ctcTotal: money(row.ctcTotalMinor),
    inHand: { gross: money(row.grossMonthlyMinor), employeePf: money(row.employeePfMinor), professionalTax: money(row.professionalTaxMinor), tds: money(row.tdsMinor), otherDeductions: money(row.otherDeductionsMinor), net: money(row.netMonthlyMinor) },
    components: components.map(toComponent), notes: row.notes,
  });
}

function employmentImage(e: Employment) {
  return { employerName: e.employerName, institutionId: e.institutionId, role: e.role, team: e.team, location: e.location, startedOn: e.startedOn.toISO(), endedOn: e.endedOn?.toISO() ?? null, endReason: e.endReason, notes: e.notes };
}

function revisionImage(r: CompensationRevision) {
  return {
    employmentId: r.employmentId, effectiveOn: r.effectiveOn.toISO(), kind: r.kind, titleAtRevision: r.titleAtRevision, ctcTotalMinor: minor(r.ctcTotal), currency: COMPENSATION_CURRENCY.code,
    grossMonthlyMinor: minor(r.inHand.gross), employeePfMinor: minor(r.inHand.employeePf), professionalTaxMinor: minor(r.inHand.professionalTax), tdsMinor: minor(r.inHand.tds),
    otherDeductionsMinor: minor(r.inHand.otherDeductions), netMonthlyMinor: minor(r.inHand.net), notes: r.notes,
  };
}

function componentValues(c: CompensationComponent) {
  return {
    kind: c.kind, label: c.label, annualMinor: c.annual.toMinorNumber(), isOneTime: c.isOneTime,
    units: c.equity?.units ?? null, grantValueMinor: c.equity ? c.equity.grantValue.toMinorNumber() : null,
    vestingYears: c.equity?.vestingYears ?? null, cliffMonths: c.equity?.cliffMonths ?? null, vestingStartOn: c.equity?.vestingStartOn.toISO() ?? null,
  };
}

export class DrizzleCompensationRepository implements CompensationRepository {
  constructor(private readonly db: Database) {}

  async employments(userId: UserId): Promise<readonly Employment[]> {
    const rows = await this.db.select().from(employments).where(and(eq(employments.userId, userId.value), isNull(employments.deletedAt)));
    return rows.map(toEmployment).sort((a, b) => a.startedOn.compareTo(b.startedOn));
  }

  async revisions(userId: UserId): Promise<readonly CompensationRevision[]> {
    const rows = await this.db.select().from(compensationRevisions).where(and(eq(compensationRevisions.userId, userId.value), isNull(compensationRevisions.deletedAt)));
    if (rows.length === 0) return [];
    const parts = await this.db.select().from(compensationComponents)
      .where(and(eq(compensationComponents.userId, userId.value), isNull(compensationComponents.deletedAt), inArray(compensationComponents.revisionId, rows.map((r) => r.id))));
    return rows.map((row) => toRevision(row, parts.filter((p) => p.revisionId === row.id))).sort((a, b) => a.effectiveOn.compareTo(b.effectiveOn));
  }
}

export class DrizzleCompensationWriter implements CompensationWriter {
  constructor(private readonly db: Database, private readonly context: RequestContext) {}

  private assertOwner(userId: UserId): void {
    if (this.context.userId !== userId.value) throw new Error("Compensation owner does not match the request context.");
  }

  private uow() {
    return new UnitOfWork(this.db, this.context);
  }

  private async employmentRow(tx: TransactionExecutor, userId: UserId, id: string, live: boolean): Promise<EmploymentRow> {
    const [row] = await tx.select().from(employments).where(eq(employments.id, id)).limit(1);
    if (!row || row.userId !== userId.value || (row.deletedAt === null) !== live) throw new NotFoundError("Employment");
    return row;
  }

  private async revisionRow(tx: TransactionExecutor, userId: UserId, id: string, live: boolean): Promise<RevisionRow> {
    const [row] = await tx.select().from(compensationRevisions).where(eq(compensationRevisions.id, id)).limit(1);
    if (!row || row.userId !== userId.value || (row.deletedAt === null) !== live) throw new NotFoundError("Revision");
    return row;
  }

  /** Effective dates must stay inside the employment, and one live revision per date (D-CC10). */
  private async assertRevisionFits(tx: TransactionExecutor, userId: UserId, revision: CompensationRevision): Promise<void> {
    const employment = toEmployment(await this.employmentRow(tx, userId, revision.employmentId, true));
    revision.assertWithin(employment);
    const clash = await tx.select({ id: compensationRevisions.id }).from(compensationRevisions)
      .where(and(eq(compensationRevisions.employmentId, revision.employmentId), eq(compensationRevisions.effectiveOn, revision.effectiveOn.toISO()), isNull(compensationRevisions.deletedAt)));
    if (clash.some((c) => c.id !== revision.id)) throw new ValidationError("This job already has a revision on that date. Edit it instead.");
  }

  async createEmployment(userId: UserId, employment: Employment): Promise<void> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    const image = employmentImage(employment);
    await this.uow().mutateAtomic({
      action: "CREATE", entityType: "employments", entityId: employment.id, before: null, touchedAccountIds: [],
      event: { type: "employment.created", aggregateType: "employments", aggregateId: employment.id, payload: {}, effectiveOn: null },
      apply: async (tx) => {
        await tx.insert(employments).values({ id: employment.id, userId: userId.value, ...image, createdAt: now, updatedAt: now });
        return { result: undefined, after: image };
      },
    });
  }

  async updateEmployment(userId: UserId, employment: Employment): Promise<void> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    const image = employmentImage(employment);
    await this.uow().mutateAtomic({
      action: "UPDATE", entityType: "employments", entityId: employment.id, before: null, touchedAccountIds: [],
      event: { type: "employment.updated", aggregateType: "employments", aggregateId: employment.id, payload: {}, effectiveOn: null },
      apply: async (tx) => {
        const before = await this.employmentRow(tx, userId, employment.id, true);
        const revs = await tx.select({ effectiveOn: compensationRevisions.effectiveOn }).from(compensationRevisions)
          .where(and(eq(compensationRevisions.employmentId, employment.id), isNull(compensationRevisions.deletedAt)));
        if (revs.some((r) => !employment.covers(CalendarDate.parse(r.effectiveOn)))) throw new ValidationError("A revision would fall outside the new dates. Move or remove it first.");
        await tx.update(employments).set({ ...image, updatedAt: now }).where(eq(employments.id, employment.id));
        return { result: undefined, before: employmentImage(toEmployment(before)), after: image };
      },
    });
  }

  async tombstoneEmployment(userId: UserId, id: string): Promise<void> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    await this.uow().mutateAtomic({
      action: "SOFT_DELETE", entityType: "employments", entityId: id, before: null, touchedAccountIds: [],
      event: { type: "employment.removed", aggregateType: "employments", aggregateId: id, payload: {}, effectiveOn: null },
      apply: async (tx) => {
        const before = await this.employmentRow(tx, userId, id, true);
        // Its live revisions and their components go with it, stamped with the same instant so restore can bring back exactly those.
        const revs = await tx.select({ id: compensationRevisions.id }).from(compensationRevisions).where(and(eq(compensationRevisions.employmentId, id), isNull(compensationRevisions.deletedAt)));
        if (revs.length > 0) {
          const ids = revs.map((r) => r.id);
          await tx.update(compensationComponents).set({ deletedAt: now, updatedAt: now }).where(and(inArray(compensationComponents.revisionId, ids), isNull(compensationComponents.deletedAt)));
          await tx.update(compensationRevisions).set({ deletedAt: now, updatedAt: now }).where(inArray(compensationRevisions.id, ids));
        }
        await tx.update(employments).set({ deletedAt: now, updatedAt: now }).where(eq(employments.id, id));
        return { result: undefined, before: employmentImage(toEmployment(before)), after: null };
      },
    });
  }

  async restoreEmployment(userId: UserId, id: string): Promise<void> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    await this.uow().mutateAtomic({
      action: "RESTORE", entityType: "employments", entityId: id, before: null, touchedAccountIds: [],
      event: { type: "employment.restored", aggregateType: "employments", aggregateId: id, payload: {}, effectiveOn: null },
      apply: async (tx) => {
        const row = await this.employmentRow(tx, userId, id, false);
        const stamp = row.deletedAt!;
        const revs = await tx.select({ id: compensationRevisions.id }).from(compensationRevisions).where(and(eq(compensationRevisions.employmentId, id), eq(compensationRevisions.deletedAt, stamp)));
        if (revs.length > 0) {
          const ids = revs.map((r) => r.id);
          await tx.update(compensationRevisions).set({ deletedAt: null, updatedAt: now }).where(inArray(compensationRevisions.id, ids));
          await tx.update(compensationComponents).set({ deletedAt: null, updatedAt: now }).where(and(inArray(compensationComponents.revisionId, ids), eq(compensationComponents.deletedAt, stamp)));
        }
        await tx.update(employments).set({ deletedAt: null, updatedAt: now }).where(eq(employments.id, id));
        return { result: undefined, before: null, after: employmentImage(toEmployment(row)) };
      },
    });
  }

  async createRevision(userId: UserId, revision: CompensationRevision): Promise<void> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    const image = revisionImage(revision);
    await this.uow().mutateAtomic({
      action: "CREATE", entityType: "compensation_revisions", entityId: revision.id, before: null, touchedAccountIds: [],
      event: { type: "compensation_revision.created", aggregateType: "compensation_revisions", aggregateId: revision.id, payload: {}, effectiveOn: null },
      apply: async (tx) => {
        await this.assertRevisionFits(tx, userId, revision);
        await tx.insert(compensationRevisions).values({ id: revision.id, userId: userId.value, ...image, createdAt: now, updatedAt: now });
        await this.insertComponents(tx, userId, revision, now);
        return { result: undefined, after: { ...image, components: revision.components.map(componentValues) } };
      },
    });
  }

  async updateRevision(userId: UserId, revision: CompensationRevision): Promise<void> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    const image = revisionImage(revision);
    await this.uow().mutateAtomic({
      action: "UPDATE", entityType: "compensation_revisions", entityId: revision.id, before: null, touchedAccountIds: [],
      event: { type: "compensation_revision.updated", aggregateType: "compensation_revisions", aggregateId: revision.id, payload: {}, effectiveOn: null },
      apply: async (tx) => {
        const before = await this.revisionRow(tx, userId, revision.id, true);
        if (before.employmentId !== revision.employmentId) throw new ValidationError("A revision cannot move to another job.");
        await this.assertRevisionFits(tx, userId, revision);
        const oldParts = await tx.select().from(compensationComponents).where(and(eq(compensationComponents.revisionId, revision.id), isNull(compensationComponents.deletedAt)));
        // Components are replaced: old lines tombstoned, new ones inserted (history kept).
        await tx.update(compensationComponents).set({ deletedAt: now, updatedAt: now }).where(and(eq(compensationComponents.revisionId, revision.id), isNull(compensationComponents.deletedAt)));
        await tx.update(compensationRevisions).set({ ...image, updatedAt: now }).where(eq(compensationRevisions.id, revision.id));
        await this.insertComponents(tx, userId, revision, now);
        return { result: undefined, before: { ...revisionImage(toRevision(before, oldParts)), components: oldParts.map((p) => componentValues(toComponent(p))) }, after: { ...image, components: revision.components.map(componentValues) } };
      },
    });
  }

  async tombstoneRevision(userId: UserId, id: string): Promise<void> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    await this.uow().mutateAtomic({
      action: "SOFT_DELETE", entityType: "compensation_revisions", entityId: id, before: null, touchedAccountIds: [],
      event: { type: "compensation_revision.removed", aggregateType: "compensation_revisions", aggregateId: id, payload: {}, effectiveOn: null },
      apply: async (tx) => {
        const before = await this.revisionRow(tx, userId, id, true);
        await tx.update(compensationComponents).set({ deletedAt: now, updatedAt: now }).where(and(eq(compensationComponents.revisionId, id), isNull(compensationComponents.deletedAt)));
        await tx.update(compensationRevisions).set({ deletedAt: now, updatedAt: now }).where(eq(compensationRevisions.id, id));
        return { result: undefined, before: { effectiveOn: before.effectiveOn, kind: before.kind }, after: null };
      },
    });
  }

  async restoreRevision(userId: UserId, id: string): Promise<void> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    await this.uow().mutateAtomic({
      action: "RESTORE", entityType: "compensation_revisions", entityId: id, before: null, touchedAccountIds: [],
      event: { type: "compensation_revision.restored", aggregateType: "compensation_revisions", aggregateId: id, payload: {}, effectiveOn: null },
      apply: async (tx) => {
        const row = await this.revisionRow(tx, userId, id, false);
        await this.employmentRow(tx, userId, row.employmentId, true);
        const clash = await tx.select({ id: compensationRevisions.id }).from(compensationRevisions)
          .where(and(eq(compensationRevisions.employmentId, row.employmentId), eq(compensationRevisions.effectiveOn, row.effectiveOn), isNull(compensationRevisions.deletedAt)));
        if (clash.length > 0) throw new ValidationError("Another revision now holds that date; remove it before restoring this one.");
        await tx.update(compensationRevisions).set({ deletedAt: null, updatedAt: now }).where(eq(compensationRevisions.id, id));
        await tx.update(compensationComponents).set({ deletedAt: null, updatedAt: now }).where(and(eq(compensationComponents.revisionId, id), eq(compensationComponents.deletedAt, row.deletedAt!)));
        return { result: undefined, before: null, after: { effectiveOn: row.effectiveOn, kind: row.kind } };
      },
    });
  }

  private async insertComponents(tx: TransactionExecutor, userId: UserId, revision: CompensationRevision, now: Date): Promise<void> {
    if (revision.components.length === 0) return;
    await tx.insert(compensationComponents).values(revision.components.map((c) => ({
      id: newUuid(), userId: userId.value, revisionId: revision.id, ...componentValues(c), createdAt: now, updatedAt: now,
    })));
  }
}

/**
 * Drizzle adapters for the gadget register (`gadgets`, `gadget_costs`; class B, 0054).
 * Every read and write is scoped to the owner. Island: touches no ledger account, no
 * posting, no journal row; `touchedAccountIds` is always empty.
 */
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { NotFoundError, newUuid, type UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { GADGET_CURRENCY, validateGadget, validateGadgetCost, type Gadget, type GadgetCost, type GadgetCostInput, type GadgetInput, type GadgetRepository, type GadgetWriter } from "@/domain/gadgets";
import type { Database } from "./db/client";
import { gadgetCosts, gadgets } from "./gadgets-table";
import { UnitOfWork, type RequestContext, type TransactionExecutor } from "./unit-of-work";

type Executor = Database | TransactionExecutor;
const g = gadgets;
const c = gadgetCosts;
const money = (minor: string) => Money.fromMinor(BigInt(minor), GADGET_CURRENCY);
const int = (m: Money): number => {
  const v = m.minor;
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("amount out of range");
  return Number(v);
};

const gadgetCols = {
  id: g.id, name: g.name, category: g.category, purchasedOn: g.purchasedOn, price: sql<string>`CAST(${g.priceMinor} AS TEXT)`,
  lifeMonths: g.lifeMonths, warrantyUntil: g.warrantyUntil, status: g.status, retiredOn: g.retiredOn,
  resale: sql<string | null>`CAST(${g.resaleMinor} AS TEXT)`, note: g.note,
};
const costCols = { id: c.id, gadgetId: c.gadgetId, kind: c.kind, on: c.occurredOn, amount: sql<string>`CAST(${c.amountMinor} AS TEXT)`, note: c.note };

async function readAll(db: Executor, userId: string, ids?: string[]): Promise<Gadget[]> {
  const where = ids ? and(eq(g.userId, userId), isNull(g.deletedAt), inArray(g.id, ids)) : and(eq(g.userId, userId), isNull(g.deletedAt));
  const rows = await db.select(gadgetCols).from(g).where(where).orderBy(desc(g.purchasedOn));
  if (rows.length === 0) return [];
  const costs = await db.select(costCols).from(c).where(and(eq(c.userId, userId), isNull(c.deletedAt), inArray(c.gadgetId, rows.map((r) => r.id)))).orderBy(asc(c.occurredOn));
  const byGadget = new Map<string, GadgetCost[]>();
  for (const k of costs) {
    const cost: GadgetCost = Object.freeze({ id: k.id, kind: k.kind, on: CalendarDate.parse(k.on), amount: money(k.amount), note: k.note });
    const list = byGadget.get(k.gadgetId);
    if (list) list.push(cost); else byGadget.set(k.gadgetId, [cost]);
  }
  return rows.map((r) => Object.freeze({
    id: r.id, name: r.name, category: r.category, purchasedOn: CalendarDate.parse(r.purchasedOn), price: money(r.price),
    lifeMonths: Number(r.lifeMonths), warrantyUntil: r.warrantyUntil ? CalendarDate.parse(r.warrantyUntil) : null,
    status: r.status, retiredOn: r.retiredOn ? CalendarDate.parse(r.retiredOn) : null,
    resale: r.resale === null ? null : money(r.resale), note: r.note, costs: Object.freeze(byGadget.get(r.id) ?? []),
  }));
}

const values = (v: GadgetInput) => ({
  name: v.name, category: v.category, purchasedOn: v.purchasedOn.toISO(), priceMinor: int(v.price), lifeMonths: v.lifeMonths,
  warrantyUntil: v.warrantyUntil?.toISO() ?? null, status: v.status, retiredOn: v.retiredOn?.toISO() ?? null,
  resaleMinor: v.resale ? int(v.resale) : null, note: v.note,
});
const snap = (x: unknown) => JSON.parse(JSON.stringify(x, (_k, val) => (typeof val === "bigint" ? `${val}n` : val)));

export class DrizzleGadgetRepository implements GadgetRepository {
  constructor(private readonly db: Database) {}
  list(userId: UserId): Promise<readonly Gadget[]> {
    return readAll(this.db, userId.value);
  }
}

export class DrizzleGadgetWriter implements GadgetWriter {
  constructor(private readonly db: Database, private readonly context: RequestContext) {}

  private owner(userId: UserId): void {
    if (this.context.userId !== userId.value || this.context.actorId !== userId.value) throw new Error("Gadget owner does not match the authenticated actor.");
  }
  private today = () => CalendarDate.parse(this.context.clock.today());
  private async one(db: Executor, userId: UserId, id: string): Promise<Gadget> {
    const [found] = await readAll(db, userId.value, [id]);
    if (!found) throw new NotFoundError("gadget", id);
    return found;
  }

  async create(userId: UserId, input: GadgetInput): Promise<Gadget> {
    this.owner(userId);
    const valid = validateGadget(input, this.today());
    const id = newUuid();
    const now = this.context.clock.now();
    const gadget: Gadget = Object.freeze({ ...valid, id, costs: [] });
    return new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "CREATE", entityType: "gadget", entityId: id, before: null, touchedAccountIds: [],
      event: { type: "gadget.created", aggregateType: "gadget", aggregateId: id, payload: snap(gadget), effectiveOn: null },
      apply: async (tx) => {
        await tx.insert(g).values({ id, userId: userId.value, ...values(valid), createdAt: now, updatedAt: now });
        return { result: gadget, after: snap(gadget) };
      },
    });
  }

  async update(userId: UserId, id: string, input: GadgetInput): Promise<Gadget> {
    this.owner(userId);
    const valid = validateGadget(input, this.today());
    const now = this.context.clock.now();
    return new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "UPDATE", entityType: "gadget", entityId: id, before: null, touchedAccountIds: [],
      event: { type: "gadget.updated", aggregateType: "gadget", aggregateId: id, payload: snap(valid), effectiveOn: null },
      apply: async (tx) => {
        const before = await this.one(tx, userId, id);
        const early = before.costs.find((k) => k.on.isBefore(valid.purchasedOn));
        if (early) validateGadgetCost(early, valid.purchasedOn, this.today());
        await tx.update(g).set({ ...values(valid), updatedAt: now }).where(and(eq(g.id, id), eq(g.userId, userId.value), isNull(g.deletedAt)));
        const result: Gadget = Object.freeze({ ...valid, id, costs: before.costs });
        return { result, after: snap(result), before: snap(before) };
      },
    });
  }

  async remove(userId: UserId, id: string): Promise<void> {
    this.owner(userId);
    const now = this.context.clock.now();
    await new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "SOFT_DELETE", entityType: "gadget", entityId: id, before: null, touchedAccountIds: [],
      event: { type: "gadget.removed", aggregateType: "gadget", aggregateId: id, payload: { id }, effectiveOn: null },
      apply: async (tx) => {
        const before = await this.one(tx, userId, id);
        await tx.update(g).set({ deletedAt: now, updatedAt: now }).where(and(eq(g.id, id), eq(g.userId, userId.value)));
        return { result: undefined, after: null, before: snap(before) };
      },
    });
  }

  async addCost(userId: UserId, gadgetId: string, input: GadgetCostInput): Promise<void> {
    this.owner(userId);
    const id = newUuid();
    const now = this.context.clock.now();
    await new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "CREATE", entityType: "gadget_cost", entityId: id, before: null, touchedAccountIds: [],
      event: { type: "gadget_cost.created", aggregateType: "gadget", aggregateId: gadgetId, payload: snap({ ...input, id, gadgetId }), effectiveOn: null },
      apply: async (tx) => {
        const parent = await this.one(tx, userId, gadgetId);
        const valid = validateGadgetCost(input, parent.purchasedOn, this.today());
        await tx.insert(c).values({ id, userId: userId.value, gadgetId, kind: valid.kind, occurredOn: valid.on.toISO(), amountMinor: int(valid.amount), note: valid.note, createdAt: now, updatedAt: now });
        return { result: undefined, after: snap({ ...valid, id, gadgetId }) };
      },
    });
  }

  async removeCost(userId: UserId, costId: string): Promise<void> {
    this.owner(userId);
    const now = this.context.clock.now();
    await new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "SOFT_DELETE", entityType: "gadget_cost", entityId: costId, before: null, touchedAccountIds: [],
      event: { type: "gadget_cost.removed", aggregateType: "gadget_cost", aggregateId: costId, payload: { id: costId }, effectiveOn: null },
      apply: async (tx) => {
        const r = await tx.update(c).set({ deletedAt: now, updatedAt: now }).where(and(eq(c.id, costId), eq(c.userId, userId.value), isNull(c.deletedAt)));
        if (r.rowsAffected === 0) throw new NotFoundError("gadget cost", costId);
        return { result: undefined, after: null };
      },
    });
  }
}

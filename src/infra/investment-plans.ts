/**
 * Persistence for the investments redesign: owner-chosen worth horizons and
 * SIP / RD / NPS / PPF / EPF contribution schedules (migrations 0032–0033).
 *
 * Every table here is mutation class B (`src/domain/mutation-classes.ts`): owner
 * statements, never postings. Writes go through `UnitOfWork.mutateAtomic`, so each
 * one is audited and bound to the authenticated owner in `RequestContext`; reads
 * are plain, scoped by `user_id`, and skip tombstones.
 */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { newUuid, type UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import type { Cadence } from "@/core/recurrence";
import { CalendarDate } from "@/core/time";
import { todayInIST } from "@/core/time/today";
import type { ScheduleAction, ScheduleTarget, ScheduleTerms } from "@/domain/contribution-schedule";
import { isHorizon, type Horizon } from "@/domain/horizon";
import type { Database } from "./db/client";
import { contributionScheduleActions, contributionSchedules, holdingHorizons, ledgerAccounts, transactions } from "./db/schema";
import { UnitOfWork, type RequestContext } from "./unit-of-work";
import type { NewSchedule, StoredSchedule } from "@/app/investment-plans.usecases";
export type { NewSchedule, StoredSchedule };

/* ═══ Horizons ════════════════════════════════════════════════════════ */

export class DrizzleHorizonReader {
  constructor(private readonly db: Database) {}

  /** Account id → chosen horizon; accounts with none are absent. */
  async accountHorizons(userId: UserId): Promise<Map<string, Horizon>> {
    const rows = await this.db
      .select({ id: ledgerAccounts.id, horizon: ledgerAccounts.horizon })
      .from(ledgerAccounts)
      .where(and(eq(ledgerAccounts.userId, userId.value), isNull(ledgerAccounts.deletedAt)));
    return new Map(rows.flatMap((r) => (isHorizon(r.horizon) ? [[r.id, r.horizon] as const] : [])));
  }

  /** Instrument id → chosen horizon for that holding (overrides the account's). */
  async holdingHorizons(userId: UserId): Promise<Map<string, Horizon>> {
    const rows = await this.db
      .select({ instrumentId: holdingHorizons.instrumentId, horizon: holdingHorizons.horizon })
      .from(holdingHorizons)
      .where(and(eq(holdingHorizons.userId, userId.value), isNull(holdingHorizons.deletedAt)));
    return new Map(rows.map((r) => [r.instrumentId, r.horizon]));
  }
}

export class DrizzleHorizonWriter {
  constructor(private readonly db: Database, private readonly context: RequestContext) {}

  private owner(userId: UserId): void {
    if (this.context.userId !== userId.value || this.context.actorId !== userId.value) {
      throw new Error("Horizon owner does not match authenticated actor.");
    }
  }

  /** Null clears the choice, so the default applies again. */
  async setAccountHorizon(userId: UserId, accountId: string, horizon: Horizon | null): Promise<void> {
    this.owner(userId);
    const now = this.context.clock.now();
    await new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "UPDATE", entityType: "ledger_account_horizon", entityId: accountId, before: null, touchedAccountIds: [],
      event: { type: "ledger_account.horizon_set", aggregateType: "ledger_account", aggregateId: accountId, payload: { horizon }, effectiveOn: null },
      apply: async (tx) => {
        const done = await tx
          .update(ledgerAccounts)
          .set({ horizon, updatedAt: now })
          .where(and(eq(ledgerAccounts.id, accountId), eq(ledgerAccounts.userId, userId.value), isNull(ledgerAccounts.deletedAt)))
          .returning({ id: ledgerAccounts.id });
        if (done.length !== 1) throw new RangeError("No such account for this owner.");
        return { result: undefined, after: { horizon } };
      },
    });
  }

  /** Replaces the live choice for one holding (tombstone + insert); null only clears it. */
  async setHoldingHorizon(userId: UserId, instrumentId: string, horizon: Horizon | null): Promise<void> {
    this.owner(userId);
    const now = this.context.clock.now();
    await new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "UPDATE", entityType: "holding_horizon", entityId: instrumentId, before: null, touchedAccountIds: [],
      event: { type: "holding_horizon.set", aggregateType: "holding_horizon", aggregateId: instrumentId, payload: { horizon }, effectiveOn: null },
      apply: async (tx) => {
        await tx
          .update(holdingHorizons)
          .set({ deletedAt: now, updatedAt: now })
          .where(and(eq(holdingHorizons.userId, userId.value), eq(holdingHorizons.instrumentId, instrumentId), isNull(holdingHorizons.deletedAt)));
        if (horizon !== null) {
          await tx.insert(holdingHorizons).values({
            id: newUuid(), userId: userId.value, instrumentId, horizon, createdAt: now, updatedAt: now,
          });
        }
        return { result: undefined, after: { horizon } };
      },
    });
  }
}

/* ═══ Schedules ═══════════════════════════════════════════════════════ */

type ScheduleRow = typeof contributionSchedules.$inferSelect;
type ActionRow = typeof contributionScheduleActions.$inferSelect;

const date = (iso: string | null) => (iso === null ? null : CalendarDate.parse(iso));
const must = (iso: string | null) => {
  if (iso === null) throw new Error("Stored schedule action is missing a required date.");
  return CalendarDate.parse(iso);
};

function toTerms(row: ScheduleRow): ScheduleTerms {
  const currency = Currency.of(row.currency);
  const stepUp =
    row.stepUpKind === "PERCENT" && row.stepUpPercentScaled !== null
      ? { kind: "PERCENT" as const, percent: Percentage.fromScaled(row.stepUpPercentScaled) }
      : row.stepUpKind === "AMOUNT" && row.stepUpMinor !== null
        ? { kind: "AMOUNT" as const, amount: Money.fromMinor(BigInt(row.stepUpMinor), currency) }
        : null;
  return {
    target: row.target as ScheduleTarget,
    startsOn: CalendarDate.parse(row.startsOn),
    cadence: row.cadence as Cadence,
    amount: Money.fromMinor(BigInt(row.amountMinor), currency),
    stepUp,
    endsOn: date(row.endsOn),
    graceDays: row.graceDays,
  };
}

function toAction(row: ActionRow): ScheduleAction {
  const money = () => {
    if (row.amountMinor === null) throw new Error("Stored schedule action is missing its amount.");
    return Money.fromMinor(BigInt(row.amountMinor), Currency.of(row.currency));
  };
  switch (row.type) {
    case "OVERRIDE": return { type: "OVERRIDE", dueOn: must(row.dueOn), amount: money() };
    case "SKIP": return { type: "SKIP", dueOn: must(row.dueOn) };
    case "PAID": return { type: "PAID", dueOn: must(row.dueOn), paidOn: must(row.paidOn), amount: money() };
    case "CHANGE_AMOUNT": return { type: "CHANGE_AMOUNT", from: must(row.fromOn), amount: money() };
    case "PAUSE": return { type: "PAUSE", from: must(row.fromOn), until: must(row.untilOn) };
    case "STOP": return { type: "STOP", on: must(row.fromOn) };
    case "RESUME": return { type: "RESUME", on: must(row.fromOn) };
  }
}

function actionColumns(action: ScheduleAction) {
  const none = { dueOn: null, paidOn: null, fromOn: null, untilOn: null, amountMinor: null } as const;
  const amount = (m: Money) => ({ amountMinor: m.toMinorNumber(), currency: m.currency.code });
  switch (action.type) {
    case "OVERRIDE": return { ...none, dueOn: action.dueOn.toISO(), ...amount(action.amount) };
    case "SKIP": return { ...none, dueOn: action.dueOn.toISO() };
    case "PAID": return { ...none, dueOn: action.dueOn.toISO(), paidOn: action.paidOn.toISO(), ...amount(action.amount) };
    case "CHANGE_AMOUNT": return { ...none, fromOn: action.from.toISO(), ...amount(action.amount) };
    case "PAUSE": return { ...none, fromOn: action.from.toISO(), untilOn: action.until.toISO() };
    case "STOP": return { ...none, fromOn: action.on.toISO() };
    case "RESUME": return { ...none, fromOn: action.on.toISO() };
  }
}

export class DrizzleScheduleReader {
  constructor(private readonly db: Database) {}

  async list(userId: UserId): Promise<StoredSchedule[]> {
    const [schedules, actions] = await Promise.all([
      this.db
        .select()
        .from(contributionSchedules)
        .where(and(eq(contributionSchedules.userId, userId.value), isNull(contributionSchedules.deletedAt)))
        .orderBy(asc(contributionSchedules.startsOn), asc(contributionSchedules.label)),
      this.db
        .select()
        .from(contributionScheduleActions)
        .where(and(eq(contributionScheduleActions.userId, userId.value), isNull(contributionScheduleActions.deletedAt)))
        .orderBy(asc(contributionScheduleActions.createdAt), sql`rowid`),
    ]);
    const byId = new Map<string, ScheduleAction[]>();
    for (const row of actions) {
      const list = byId.get(row.scheduleId) ?? [];
      list.push(toAction(row));
      byId.set(row.scheduleId, list);
    }
    return schedules.map((row) => ({
      id: row.id,
      label: row.label,
      accountId: row.accountId,
      instrumentId: row.instrumentId,
      institutionId: row.institutionId,
      fundingAccountId: row.fundingAccountId,
      autoConfirm: row.autoConfirm,
      terms: toTerms(row),
      actions: byId.get(row.id) ?? [],
      createdOn: todayInIST(row.createdAt),
    }));
  }
}

export class DrizzleScheduleWriter {
  constructor(private readonly db: Database, private readonly context: RequestContext) {}

  private owner(userId: UserId): void {
    if (this.context.userId !== userId.value || this.context.actorId !== userId.value) {
      throw new Error("Schedule owner does not match authenticated actor.");
    }
  }

  async create(userId: UserId, input: NewSchedule): Promise<string> {
    this.owner(userId);
    const id = newUuid();
    const now = this.context.clock.now();
    const t = input.terms;
    const fields = {
      id, userId: userId.value, target: t.target, accountId: input.accountId, instrumentId: input.instrumentId,
      institutionId: input.institutionId, fundingAccountId: input.fundingAccountId, label: input.label,
      startsOn: t.startsOn.toISO(), cadence: t.cadence, amountMinor: t.amount.toMinorNumber(), currency: t.amount.currency.code,
      stepUpKind: t.stepUp?.kind ?? null,
      stepUpPercentScaled: t.stepUp?.kind === "PERCENT" ? t.stepUp.percent.toScaledNumber() : null,
      stepUpMinor: t.stepUp?.kind === "AMOUNT" ? t.stepUp.amount.toMinorNumber() : null,
      endsOn: t.endsOn?.toISO() ?? null, graceDays: t.graceDays, autoConfirm: input.autoConfirm,
    };
    await new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "CREATE", entityType: "contribution_schedule", entityId: id, before: null, touchedAccountIds: [],
      event: { type: "contribution_schedule.created", aggregateType: "contribution_schedule", aggregateId: id, payload: fields, effectiveOn: null },
      apply: async (tx) => {
        const account = await tx
          .select({ id: ledgerAccounts.id })
          .from(ledgerAccounts)
          .where(and(eq(ledgerAccounts.id, input.accountId), eq(ledgerAccounts.userId, userId.value), isNull(ledgerAccounts.deletedAt)));
        if (account.length !== 1) throw new RangeError("No such account for this owner.");
        await tx.insert(contributionSchedules).values({ ...fields, createdAt: now, updatedAt: now });
        return { result: undefined, after: fields };
      },
    });
    return id;
  }

  /** Appends one owner action. Actions are never edited; a later one supersedes. */
  async append(userId: UserId, scheduleId: string, action: ScheduleAction, postedTransactionId: string | null = null): Promise<void> {
    this.owner(userId);
    const now = this.context.clock.now();
    const columns = actionColumns(action);
    await new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "CREATE", entityType: "contribution_schedule_action", entityId: scheduleId, before: null, touchedAccountIds: [],
      event: { type: `contribution_schedule.${action.type.toLowerCase()}`, aggregateType: "contribution_schedule", aggregateId: scheduleId, payload: columns, effectiveOn: null },
      apply: async (tx) => {
        const owned = await tx
          .select({ id: contributionSchedules.id })
          .from(contributionSchedules)
          .where(and(eq(contributionSchedules.id, scheduleId), eq(contributionSchedules.userId, userId.value), isNull(contributionSchedules.deletedAt)));
        if (owned.length !== 1) throw new RangeError("No such schedule for this owner.");
        await tx.insert(contributionScheduleActions).values({
          id: newUuid(), userId: userId.value, scheduleId, type: action.type, ...columns,
          ...(postedTransactionId === null ? {} : { postedTransactionId }), createdAt: now,
        });
        return { result: undefined, after: columns };
      },
    });
  }

  /** The live ledger transaction an instalment fingerprint posted, if any. */
  async postedTransactionFor(userId: UserId, fingerprint: string): Promise<string | null> {
    this.owner(userId);
    const [row] = await this.db
      .select({ id: transactions.id })
      .from(transactions)
      .where(and(eq(transactions.userId, userId.value), eq(transactions.fingerprint, fingerprint), isNull(transactions.deletedAt)))
      .limit(1);
    return row?.id ?? null;
  }

  /** Tombstones a schedule and its actions; history in the ledger is untouched. */
  async remove(userId: UserId, scheduleId: string): Promise<void> {
    this.owner(userId);
    const now = this.context.clock.now();
    await new UnitOfWork(this.db, this.context).mutateAtomic({
      action: "SOFT_DELETE", entityType: "contribution_schedule", entityId: scheduleId, before: null, touchedAccountIds: [],
      event: { type: "contribution_schedule.removed", aggregateType: "contribution_schedule", aggregateId: scheduleId, payload: null, effectiveOn: null },
      apply: async (tx) => {
        const done = await tx
          .update(contributionSchedules)
          .set({ deletedAt: now, updatedAt: now })
          .where(and(eq(contributionSchedules.id, scheduleId), eq(contributionSchedules.userId, userId.value), isNull(contributionSchedules.deletedAt)))
          .returning({ id: contributionSchedules.id });
        if (done.length !== 1) throw new RangeError("No such schedule for this owner.");
        return { result: undefined, after: null };
      },
    });
  }
}

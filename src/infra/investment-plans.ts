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
import { auditEvents, contributionScheduleActions, contributionSchedules, holdingHorizons, instruments, ledgerAccounts, transactions } from "./db/schema";
import { UnitOfWork, type RequestContext, type TransactionExecutor } from "./unit-of-work";
import type { HorizonState, HorizonStateReader, HorizonWriteOptions, HorizonWriteOutcome, NewSchedule, StoredSchedule } from "@/app/investment-plans.usecases";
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

type Executor = Database | TransactionExecutor;
type StateRead = HorizonState | "NOT_FOUND" | "NOT_OWNED";

/**
 * Reads one line's stored horizon and its compare-and-set version, on whatever
 * executor it is given — the plain db for a preview, the open transaction for a write.
 */
export class HorizonStateStore {
  async account(db: Executor, userId: UserId, accountId: string): Promise<StateRead> {
    const [row] = await db
      .select({ userId: ledgerAccounts.userId, horizon: ledgerAccounts.horizon, updatedAt: ledgerAccounts.updatedAt })
      .from(ledgerAccounts)
      .where(and(eq(ledgerAccounts.id, accountId), isNull(ledgerAccounts.deletedAt)));
    if (!row) return "NOT_FOUND";
    if (row.userId !== userId.value) return "NOT_OWNED";
    return { horizon: isHorizon(row.horizon) ? row.horizon : null, version: String(row.updatedAt.getTime()) };
  }

  /** Ownership: the instrument row must belong to this owner. */
  async holding(db: Executor, userId: UserId, instrumentId: string): Promise<StateRead> {
    const [instrument] = await db.select({ userId: instruments.userId }).from(instruments).where(eq(instruments.id, instrumentId));
    if (!instrument) return "NOT_FOUND";
    if (instrument.userId !== userId.value) return "NOT_OWNED";
    const [live] = await db
      .select({ id: holdingHorizons.id, horizon: holdingHorizons.horizon })
      .from(holdingHorizons)
      .where(and(eq(holdingHorizons.userId, userId.value), eq(holdingHorizons.instrumentId, instrumentId), isNull(holdingHorizons.deletedAt)));
    return live ? { horizon: live.horizon, version: live.id } : { horizon: null, version: "none" };
  }
}

/** `HorizonStateReader` port for the preview query. */
export class DrizzleHorizonStateReader implements HorizonStateReader {
  constructor(private readonly db: Database, private readonly store: HorizonStateStore = new HorizonStateStore()) {}
  state(userId: UserId, kind: "ACCOUNT" | "HOLDING", id: string): Promise<StateRead> {
    return kind === "ACCOUNT" ? this.store.account(this.db, userId, id) : this.store.holding(this.db, userId, id);
  }
}

const HorizonRetry = { attempts: 8, delayMs: 25 } as const;

/**
 * Serialises horizon writes on one database within this process. libSQL's file
 * client has no busy timeout, and a second connection's failed BEGIN can leave the
 * winner unable to COMMIT; queuing in-process avoids that. Across processes the
 * BEGIN IMMEDIATE lock plus compare-and-set still decide the winner.
 */
class HorizonWriteSerializer {
  private static readonly tails = new WeakMap<object, Promise<unknown>>();

  static run<T>(db: object, work: () => Promise<T>): Promise<T> {
    const prior = HorizonWriteSerializer.tails.get(db) ?? Promise.resolve();
    const next = prior.then(work, work);
    HorizonWriteSerializer.tails.set(db, next.catch(() => undefined));
    return next;
  }
}

/** Thrown inside `apply` to roll back with no write and no audit row, then returned as the outcome. */
class HorizonAbort {
  constructor(readonly outcome: HorizonWriteOutcome) {}
}

/**
 * Owner horizon writes. Each call is one `mutateAtomic` transaction (libSQL opens
 * write transactions with BEGIN IMMEDIATE, so the read below cannot go stale before
 * the write). Inside it, in order: idempotency replay → before-read + ownership →
 * compare-and-set on `expected` → no-op guard → guarded write with the real before
 * value in the audit row. Every non-write outcome rolls back and leaves no audit row.
 * Idempotency keys live in the audit row's `after_json` (no extra table/migration).
 */
export class DrizzleHorizonWriter {
  constructor(
    private readonly db: Database,
    private readonly context: RequestContext,
    private readonly states: HorizonStateStore = new HorizonStateStore(),
  ) {}

  private owner(userId: UserId): void {
    if (this.context.userId !== userId.value || this.context.actorId !== userId.value) {
      throw new Error("Horizon owner does not match authenticated actor.");
    }
  }

  /** Null clears the choice, so the default applies again. */
  async setAccountHorizon(userId: UserId, accountId: string, horizon: Horizon | null, options: HorizonWriteOptions = {}): Promise<HorizonWriteOutcome> {
    return this.run(userId, "ledger_account_horizon", accountId, "ledger_account.horizon_set", "ledger_account", horizon, options,
      (tx) => this.states.account(tx, userId, accountId),
      async (tx, before) => {
        const was = new Date(Number(before.version));
        // Strictly later than the version read, so a same-millisecond write still moves the version.
        const now = new Date(Math.max(this.context.clock.now().getTime(), was.getTime() + 1));
        const done = await tx
          .update(ledgerAccounts)
          .set({ horizon, updatedAt: now })
          .where(and(
            eq(ledgerAccounts.id, accountId), eq(ledgerAccounts.userId, userId.value), isNull(ledgerAccounts.deletedAt),
            eq(ledgerAccounts.updatedAt, was),
          ))
          .returning({ id: ledgerAccounts.id });
        if (done.length !== 1) throw new HorizonAbort({ kind: "STALE", current: before });
      });
  }

  /** Replaces the live choice for one holding (tombstone + insert); null only clears it. */
  async setHoldingHorizon(userId: UserId, instrumentId: string, horizon: Horizon | null, options: HorizonWriteOptions = {}): Promise<HorizonWriteOutcome> {
    return this.run(userId, "holding_horizon", instrumentId, "holding_horizon.set", "holding_horizon", horizon, options,
      (tx) => this.states.holding(tx, userId, instrumentId),
      async (tx, before) => {
        const now = this.context.clock.now();
        if (before.version !== "none") {
          const done = await tx
            .update(holdingHorizons)
            .set({ deletedAt: now, updatedAt: now })
            .where(and(eq(holdingHorizons.id, before.version), eq(holdingHorizons.userId, userId.value), isNull(holdingHorizons.deletedAt)))
            .returning({ id: holdingHorizons.id });
          if (done.length !== 1) throw new HorizonAbort({ kind: "STALE", current: before });
        }
        if (horizon !== null) {
          await tx.insert(holdingHorizons).values({
            id: newUuid(), userId: userId.value, instrumentId, horizon, createdAt: now, updatedAt: now,
          });
        }
      });
  }

  private async run(
    userId: UserId, entityType: string, entityId: string, eventType: string, aggregateType: string,
    horizon: Horizon | null, options: HorizonWriteOptions,
    read: (tx: TransactionExecutor) => Promise<StateRead>,
    write: (tx: TransactionExecutor, before: HorizonState) => Promise<void>,
  ): Promise<HorizonWriteOutcome> {
    this.owner(userId);
    // A concurrent writer holds the write lock (BEGIN IMMEDIATE → SQLITE_BUSY, no busy
    // timeout on the client): wait briefly and retry, so the loser re-reads committed
    // state and becomes STALE / REPLAYED / UNCHANGED instead of an error page.
    for (let attempt = 1; ; attempt++) {
      try {
        return await HorizonWriteSerializer.run(this.db, () =>
          this.attempt(userId, entityType, entityId, eventType, aggregateType, horizon, options, read, write));
      } catch (error) {
        if (attempt >= HorizonRetry.attempts || !this.isBusy(error)) throw error;
        await new Promise((resolve) => setTimeout(resolve, HorizonRetry.delayMs * attempt));
      }
    }
  }

  private async attempt(
    userId: UserId, entityType: string, entityId: string, eventType: string, aggregateType: string,
    horizon: Horizon | null, options: HorizonWriteOptions,
    read: (tx: TransactionExecutor) => Promise<StateRead>,
    write: (tx: TransactionExecutor, before: HorizonState) => Promise<void>,
  ): Promise<HorizonWriteOutcome> {
    const key = options.idempotencyKey;
    const stamp = key ? { idempotencyKey: key } : {};
    try {
      return await new UnitOfWork(this.db, this.context).mutateAtomic<HorizonWriteOutcome>({
        action: "UPDATE", entityType, entityId, before: null, touchedAccountIds: [],
        event: { type: eventType, aggregateType, aggregateId: entityId, payload: { horizon, ...stamp }, effectiveOn: null },
        apply: async (tx) => {
          if (await this.replayed(tx, userId, entityType, entityId, key)) throw new HorizonAbort({ kind: "REPLAYED" });
          const current = await read(tx);
          if (current === "NOT_FOUND" || current === "NOT_OWNED") throw new HorizonAbort({ kind: current });
          if (options.expected && !this.same(options.expected, current)) throw new HorizonAbort({ kind: "STALE", current });
          if (current.horizon === horizon) throw new HorizonAbort({ kind: "UNCHANGED" });
          try {
            await write(tx, current);
          } catch (error) {
            if (this.isUniqueViolation(error)) throw new HorizonAbort({ kind: "STALE", current });
            throw error;
          }
          return {
            result: { kind: "WRITTEN", before: current.horizon, after: horizon },
            before: { horizon: current.horizon },
            after: { horizon, ...stamp },
          };
        },
      });
    } catch (error) {
      if (error instanceof HorizonAbort) return error.outcome;
      throw error;
    }
  }

  private async replayed(tx: TransactionExecutor, userId: UserId, entityType: string, entityId: string, key: string | undefined): Promise<boolean> {
    if (!key) return false;
    const [hit] = await tx
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(and(
        eq(auditEvents.userId, userId.value), eq(auditEvents.entityType, entityType), eq(auditEvents.entityId, entityId),
        sql`json_extract(${auditEvents.afterJson}, '$.idempotencyKey') = ${key}`,
      ))
      .limit(1);
    return hit !== undefined;
  }

  private same(a: HorizonState, b: HorizonState): boolean {
    return a.horizon === b.horizon && a.version === b.version;
  }

  private isBusy(error: unknown): boolean {
    for (let e = error; e instanceof Error; e = e.cause) {
      if ((e as { code?: unknown }).code === "SQLITE_BUSY" || /database is locked/i.test(e.message)) return true;
    }
    return false;
  }

  private isUniqueViolation(error: unknown): boolean {
    for (let e = error; e instanceof Error; e = e.cause) if (/UNIQUE constraint failed/i.test(e.message)) return true;
    return false;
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

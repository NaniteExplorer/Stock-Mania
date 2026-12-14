/**
 * Worth by horizon and the schedules list (investments redesign, plan step 7).
 *
 * Worth: every balance-sheet account becomes one {@link WorthItem} with the owner's
 * horizon or the default rule. Brokerage accounts are the exception: their ledger
 * balance is cost, so they are replaced by each holding's market value, each with
 * its own horizon (holding choice → default MID). An unpriced holding counts at
 * cost and is reported, never silently dropped.
 *
 * Net = Short + Mid − near liabilities; Total = Net + Long − long liabilities
 * (MEMORY.md 2026-12-13). Credit cards are already liabilities here, so linking
 * one later changes no formula.
 */
import { AppError, Err, NotFoundError, Ok, ValidationError, Result, UseCase, UserId, type Clock } from "@/core/kernel";
import { AccountId, countsTowardNetWorth } from "@/domain/accounts";
import type { RecordTransaction } from "@/app/ledger.usecases";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import {
  contributed, instalments, nextInstalment, scheduleState,
  type Instalment, type ScheduleState,
} from "@/domain/contribution-schedule";
import { defaultHorizon, worth, type Horizon, type WorthBreakdown, type WorthItem } from "@/domain/horizon";
import type { BalanceQuery } from "@/domain/transactions";
import type { ValuePortfolio } from "@/app/investing.usecases";
import type { ScheduleAction, ScheduleTerms } from "@/domain/contribution-schedule";

/* ═══ Ports (implemented in src/infra/investment-plans.ts) ═════════════ */

export interface StoredSchedule {
  readonly id: string;
  readonly label: string;
  readonly accountId: string;
  readonly instrumentId: string | null;
  readonly institutionId: string | null;
  readonly fundingAccountId: string | null;
  readonly autoConfirm: boolean;
  readonly terms: ScheduleTerms;
  /** Live actions in the order they were appended — order matters (same-day STOP/RESUME). */
  readonly actions: readonly ScheduleAction[];
  /** The day the owner added the schedule (IST). Instalments before it are backfill for review, never auto-posted. */
  readonly createdOn: CalendarDate;
}

export interface NewSchedule {
  readonly label: string;
  readonly accountId: string;
  readonly instrumentId: string | null;
  readonly institutionId: string | null;
  readonly fundingAccountId: string | null;
  readonly autoConfirm: boolean;
  readonly terms: ScheduleTerms;
}

export interface HorizonReader {
  accountHorizons(userId: UserId): Promise<Map<string, Horizon>>;
  holdingHorizons(userId: UserId): Promise<Map<string, Horizon>>;
}
export interface HorizonWriter {
  setAccountHorizon(userId: UserId, accountId: string, horizon: Horizon | null): Promise<void>;
  setHoldingHorizon(userId: UserId, instrumentId: string, horizon: Horizon | null): Promise<void>;
}
export interface ScheduleReader {
  list(userId: UserId): Promise<StoredSchedule[]>;
}
export interface ScheduleWriter {
  create(userId: UserId, input: NewSchedule): Promise<string>;
  append(userId: UserId, scheduleId: string, action: ScheduleAction, postedTransactionId?: string | null): Promise<void>;
  /** The live ledger transaction an instalment fingerprint already posted, if any (crash recovery). */
  postedTransactionFor(userId: UserId, fingerprint: string): Promise<string | null>;
}

/* ═══ Worth ═══════════════════════════════════════════════════════════ */

export type HorizonSource = "OWNER" | "DEFAULT" | "NONE";

export interface WorthLine {
  readonly id: string;
  /** "ACCOUNT" rows can be re-horizoned on the account; "HOLDING" rows on the instrument. */
  readonly kind: "ACCOUNT" | "HOLDING";
  readonly name: string;
  readonly side: "ASSET" | "LIABILITY";
  readonly group: string;
  readonly value: Money;
  readonly horizon: Horizon | null;
  readonly source: HorizonSource;
  /** Holding valued at cost because no price was found. */
  readonly atCost: boolean;
}

export interface WorthOutput {
  readonly asOf: CalendarDate;
  readonly breakdown: WorthBreakdown;
  readonly lines: readonly WorthLine[];
  readonly atCostCount: number;
}

const SKIP = new Set(["OPENING", "ADJUSTMENT"]);

/** The default for an account row, or null when no rule applies (left unclassified). */
export function accountDefault(subtype: string | null, side: "ASSET" | "LIABILITY"): Horizon | null {
  if (side === "LIABILITY") return defaultHorizon({ kind: "LIABILITY", longTerm: subtype === "MORTGAGE" });
  switch (subtype) {
    case "BANK": case "SAVINGS": return defaultHorizon({ kind: "BANK" });
    case "CASH": return defaultHorizon({ kind: "CASH" });
    // An overpaid card is money the issuer owes back on the next bill: as near as cash.
    case "CREDIT_CARD": return "SHORT";
    case "WALLET": return defaultHorizon({ kind: "WALLET" });
    // Cash parked at a broker can be withdrawn in a day or two.
    case "BROKERAGE": return "SHORT";
    // TDS and other receivables come back only when the return is filed: not cash you can reach now.
    case "RECEIVABLE": return "MID";
    // Maturity is not on the balance row; MID is the no-maturity default (horizon.ts).
    case "DEPOSIT": return "MID";
    // EPF / PPF / NPS are retirement money: LONG, so they sit in Total worth.
    case "RETIREMENT": return "LONG";
    // Physical assets belong to Total worth only (owner, 2026-12-13).
    case "REAL_ESTATE": case "VEHICLE": case "PRECIOUS_METAL": return "LONG";
    default: return null;
  }
}

export interface WorthInput { readonly userId: UserId; readonly asOf: CalendarDate }

export class ViewWorth implements UseCase<WorthInput, WorthOutput> {
  constructor(
    private readonly balances: BalanceQuery,
    private readonly portfolio: ValuePortfolio,
    private readonly horizons: HorizonReader,
    private readonly instruments: { list(userId: UserId, options?: { includeClosed?: boolean }): Promise<readonly { readonly assetAccountId: { readonly value: string } }[]> },
  ) {}

  async execute(input: WorthInput): Promise<Result<WorthOutput, AppError>> {
    const [rows, valued, accountChoice, holdingChoice, owned] = await Promise.all([
      this.balances.balanceSheet(input.userId, input.asOf),
      this.portfolio.execute({ userId: input.userId, asOf: input.asOf }),
      this.horizons.accountHorizons(input.userId),
      this.horizons.holdingHorizons(input.userId),
      this.instruments.list(input.userId, { includeClosed: true }),
    ]);
    // A holding's own account is replaced by its market value below; any other
    // brokerage account with a balance is cash parked at the broker.
    const holdingAccounts = new Set(owned.map((i) => i.assetAccountId.value));
    if (!valued.ok) return valued;

    const lines: WorthLine[] = [];
    for (const row of rows) {
      if (row.type !== "ASSET" && row.type !== "LIABILITY") continue;
      // A paid-off card stays listed at zero so every card shows in one place.
      if (SKIP.has(row.subtype ?? "") || !countsTowardNetWorth(row.code)) continue;
      if (row.balance.isZero && row.subtype !== "CREDIT_CARD") continue;
      const brokerCash = row.subtype === "BROKERAGE";
      if (brokerCash && holdingAccounts.has(row.accountId.value)) continue;
      // A negative asset (overdrawn) is owed; a negative liability is money back.
      const flipped = row.balance.isNegative;
      const side = (row.type === "ASSET") !== flipped ? "ASSET" : "LIABILITY";
      const chosen = accountChoice.get(row.accountId.value) ?? null;
      const fallback = accountDefault(row.subtype, side);
      lines.push({
        id: row.accountId.value, kind: "ACCOUNT", name: brokerCash ? `${row.name} · cash` : row.name, side,
        group: brokerCash ? "BROKER CASH" : row.subtype ?? "OTHER", value: row.balance.abs(),
        horizon: chosen ?? fallback, source: chosen ? "OWNER" : fallback ? "DEFAULT" : "NONE", atCost: false,
      });
    }
    for (const p of valued.value.valued) {
      const value = p.reportingMarketValue ?? p.reportingCostBasis;
      if (value === null || value.isZero) continue;
      const chosen = holdingChoice.get(p.instrumentId.value) ?? null;
      lines.push({
        id: p.instrumentId.value, kind: "HOLDING", name: p.label, side: "ASSET", group: "INVESTMENT",
        value: value.abs(), horizon: chosen ?? defaultHorizon({ kind: "MARKET" }),
        source: chosen ? "OWNER" : "DEFAULT", atCost: p.reportingMarketValue === null,
      });
    }

    const items: WorthItem[] = lines.map((l) => ({ side: l.side, horizon: l.horizon, value: l.value }));
    return Ok({
      asOf: input.asOf,
      breakdown: worth(items, lines[0]?.value.currency ?? Money.zero().currency),
      lines: lines.sort((a, b) => b.value.compareTo(a.value)),
      atCostCount: lines.filter((l) => l.atCost).length,
    });
  }
}

export interface SetHorizonInput {
  readonly userId: UserId;
  readonly kind: "ACCOUNT" | "HOLDING";
  readonly id: string;
  readonly horizon: Horizon | null;
}

export class SetHorizon implements UseCase<SetHorizonInput, void> {
  constructor(private readonly writer: HorizonWriter) {}
  async execute(input: SetHorizonInput): Promise<Result<void, AppError>> {
    if (input.kind === "ACCOUNT") await this.writer.setAccountHorizon(input.userId, input.id, input.horizon);
    else await this.writer.setHoldingHorizon(input.userId, input.id, input.horizon);
    return Ok(undefined);
  }
}

/* ═══ Schedules ═══════════════════════════════════════════════════════ */

export interface ScheduleView {
  readonly schedule: StoredSchedule;
  readonly state: ScheduleState;
  readonly currentAmount: Money;
  readonly next: Instalment | null;
  /** The last six instalments due on or before today, oldest first. */
  readonly recent: readonly Instalment[];
  readonly expectedToDate: Money;
  readonly paid: Money;
  /** Instalments due or missed, which want the owner's attention. */
  readonly needsAttention: readonly Instalment[];
}

export interface SchedulesOutput {
  readonly asOf: CalendarDate;
  readonly schedules: readonly ScheduleView[];
  readonly monthlyCommitted: Money;
  readonly dueNext30: readonly { readonly label: string; readonly instalment: Instalment }[];
}

export class ViewSchedules implements UseCase<{ userId: UserId; asOf: CalendarDate }, SchedulesOutput> {
  constructor(private readonly reader: ScheduleReader) {}

  async execute(input: { userId: UserId; asOf: CalendarDate }): Promise<Result<SchedulesOutput, AppError>> {
    const stored = await this.reader.list(input.userId);
    const horizonEnd = input.asOf.plusDays(31);
    const views: ScheduleView[] = stored.map((schedule) => {
      const all = instalments(schedule.terms, schedule.actions, input.asOf, horizonEnd);
      const past = all.filter((i) => !i.dueOn.isAfter(input.asOf));
      const next = nextInstalment(schedule.terms, schedule.actions, input.asOf);
      const totals = contributed(past, Money.zero(schedule.terms.amount.currency));
      return {
        schedule,
        state: scheduleState(schedule.terms, schedule.actions, input.asOf),
        currentAmount: next?.expected ?? schedule.terms.amount,
        next,
        recent: past.slice(-6),
        expectedToDate: totals.expectedToDate,
        paid: totals.paid,
        needsAttention: past.filter((i) => i.status === "DUE" || i.status === "MISSED"),
      };
    });
    const perMonth: Record<string, number> = { MONTHLY: 1, QUARTERLY: 3, HALF_YEARLY: 6, ANNUAL: 12 };
    const active = views.filter((v) => v.state === "ACTIVE");
    const monthlyCommitted = active.reduce(
      (sum, v) => sum.plus(v.currentAmount.dividedBy(perMonth[v.schedule.terms.cadence])),
      Money.zero(),
    );
    const dueNext30 = views
      .flatMap((v) =>
        instalments(v.schedule.terms, v.schedule.actions, input.asOf, horizonEnd)
          .filter((i) => i.dueOn.isAfter(input.asOf) && i.status === "UPCOMING")
          .map((instalment) => ({ label: v.schedule.label, instalment })),
      )
      .sort((a, b) => a.instalment.dueOn.compareTo(b.instalment.dueOn));
    return Ok({ asOf: input.asOf, schedules: views, monthlyCommitted, dueNext30 });
  }
}

export class CreateSchedule implements UseCase<{ userId: UserId; schedule: NewSchedule }, string> {
  constructor(private readonly writer: ScheduleWriter) {}
  async execute(input: { userId: UserId; schedule: NewSchedule }): Promise<Result<string, AppError>> {
    // Validates the terms (amount > 0, grace, end after start) before anything is stored.
    instalments(input.schedule.terms, [], input.schedule.terms.startsOn, input.schedule.terms.startsOn);
    return Ok(await this.writer.create(input.userId, input.schedule));
  }
}

export class ActOnSchedule implements UseCase<{ userId: UserId; scheduleId: string; action: ScheduleAction }, void> {
  constructor(private readonly writer: ScheduleWriter) {}
  async execute(input: { userId: UserId; scheduleId: string; action: ScheduleAction }): Promise<Result<void, AppError>> {
    await this.writer.append(input.userId, input.scheduleId, input.action);
    return Ok(undefined);
  }
}

/* ═══ Posting instalments into the ledger ═════════════════════════════ */

/**
 * Posts an instalment as a transfer from the schedule's funding account into its
 * account (class A, through `RecordTransaction`), then records PAID with the
 * transaction id. Idempotent: the fingerprint `schedule:<id>:<dueOn>` is unique,
 * so a rerun — or a crash between the two writes — finds the posting already there
 * and only completes the PAID record. A SIP posts the cash; units are confirmed
 * against the statement later, never guessed here.
 */
export type PostOutcome =
  | { readonly status: "POSTED"; readonly transactionId: string }
  | { readonly status: "ALREADY_POSTED" }
  | { readonly status: "SKIPPED"; readonly reason: string };

export const instalmentFingerprint = (scheduleId: string, dueOn: CalendarDate) => `schedule:${scheduleId}:${dueOn.toISO()}`;

async function postInstalment(
  record: RecordTransaction,
  writer: ScheduleWriter,
  userId: UserId,
  schedule: StoredSchedule,
  instalment: Instalment,
): Promise<PostOutcome> {
  if (schedule.fundingAccountId === null) {
    return { status: "SKIPPED", reason: "Choose the account it is paid from to post it automatically." };
  }
  const fingerprint = instalmentFingerprint(schedule.id, instalment.dueOn);
  const result = await record.execute({
    userId,
    fromAccountId: AccountId.from(schedule.fundingAccountId),
    toAccountId: AccountId.from(schedule.accountId),
    amount: instalment.expected,
    postedOn: instalment.dueOn,
    narration: `${schedule.label} · ${schedule.terms.target} instalment due ${instalment.dueOn.toISO()}`,
    source: "MANUAL",
    fingerprint,
  });
  const paid: ScheduleAction = { type: "PAID", dueOn: instalment.dueOn, paidOn: instalment.dueOn, amount: instalment.expected };
  if (result.ok) {
    await writer.append(userId, schedule.id, paid, result.value.transactionId.value);
    return { status: "POSTED", transactionId: result.value.transactionId.value };
  }
  if (result.error instanceof ValidationError && result.error.fieldErrors.fingerprint?.includes("Duplicate")) {
    // A run that crashed after posting but before marking PAID: keep the ledger link.
    await writer.append(userId, schedule.id, paid, await writer.postedTransactionFor(userId, fingerprint));
    return { status: "ALREADY_POSTED" };
  }
  return { status: "SKIPPED", reason: result.error.message };
}

/** One tap: post one due instalment now. */
export class ConfirmInstalment implements UseCase<{ userId: UserId; scheduleId: string; dueOn: CalendarDate; asOf: CalendarDate }, PostOutcome> {
  constructor(
    private readonly reader: ScheduleReader,
    private readonly writer: ScheduleWriter,
    private readonly record: RecordTransaction,
  ) {}

  async execute(input: { userId: UserId; scheduleId: string; dueOn: CalendarDate; asOf: CalendarDate }): Promise<Result<PostOutcome, AppError>> {
    const schedule = (await this.reader.list(input.userId)).find((s) => s.id === input.scheduleId);
    if (!schedule) return Err(new NotFoundError("Schedule", input.scheduleId));
    const target = instalments(schedule.terms, schedule.actions, input.asOf, input.dueOn).find((i) => i.dueOn.equals(input.dueOn));
    if (!target) return Ok({ status: "SKIPPED", reason: "No instalment is due on that date." });
    if (target.status === "PAID" || target.status === "LATE") return Ok({ status: "ALREADY_POSTED" });
    if (target.status === "SKIPPED") return Ok({ status: "SKIPPED", reason: "That instalment was skipped." });
    if (target.dueOn.isAfter(input.asOf)) return Ok({ status: "SKIPPED", reason: "That instalment is not due yet." });
    return Ok(await postInstalment(this.record, this.writer, input.userId, schedule, target));
  }
}

export interface AutoPostReport { readonly users: number; readonly posted: number; readonly alreadyPosted: number; readonly skipped: number; readonly failed: number }

/**
 * The daily job: for every owner, every ACTIVE schedule with auto-confirm on and a
 * funding account, posts each unpaid instalment due on or before today (DUE or
 * MISSED — a missed day of the job catches up) from the day the schedule was
 * added; older back-dated instalments wait for review. Schedules without auto-confirm
 * wait for the owner's one tap.
 */
export class AutoPostDueInstalments {
  constructor(
    private readonly owners: { listUserIds(): Promise<readonly UserId[]> },
    private readonly reader: ScheduleReader,
    private readonly writerFor: (userId: UserId) => ScheduleWriter,
    private readonly record: RecordTransaction,
    private readonly clock: Clock,
  ) {}

  async execute(): Promise<AutoPostReport> {
    const asOf = CalendarDate.parse(this.clock.today());
    const users = await this.owners.listUserIds();
    let posted = 0, alreadyPosted = 0, skipped = 0, failed = 0;
    for (const userId of users) {
      try {
        const outcomes = await this.forUser(userId, asOf);
        for (const o of outcomes) {
          if (o.status === "POSTED") posted += 1;
          else if (o.status === "ALREADY_POSTED") alreadyPosted += 1;
          else skipped += 1;
        }
      } catch {
        failed += 1;
      }
    }
    return { users: users.length, posted, alreadyPosted, skipped, failed };
  }

  async forUser(userId: UserId, asOf: CalendarDate): Promise<PostOutcome[]> {
    const writer = this.writerFor(userId);
    const out: PostOutcome[] = [];
    for (const schedule of await this.reader.list(userId)) {
      if (!schedule.autoConfirm || schedule.fundingAccountId === null) continue;
      if (scheduleState(schedule.terms, schedule.actions, asOf) !== "ACTIVE") continue;
      const due = instalments(schedule.terms, schedule.actions, asOf, asOf)
        // Back-dated schedules: instalments due before the schedule was added are
        // shown for review and confirmed one tap at a time, not posted in bulk.
        .filter((i) => (i.status === "DUE" || i.status === "MISSED") && !i.dueOn.isAfter(asOf) && !i.dueOn.isBefore(schedule.createdOn));
      for (const instalment of due) out.push(await postInstalment(this.record, writer, userId, schedule, instalment));
    }
    return out;
  }
}

/* ═══ Worth history (dashboard chart) ══════════════════════════════════ */

export interface WorthPoint {
  readonly asOf: CalendarDate;
  readonly short: Money;
  readonly mid: Money;
  readonly long: Money;
  readonly nearLiabilities: Money;
  readonly longLiabilities: Money;
  readonly net: Money;
  readonly total: Money;
}

/**
 * Worth by horizon at month ends, with today as the last point. Today's horizon
 * choices are applied to every past balance (a choice describes the item, not the
 * date). Past holdings are valued as `ValuePortfolio` values them on that date.
 * Points thin to every `step` months so a long range stays cheap.
 */
export class WorthHistory {
  constructor(private readonly worth: ViewWorth) {}

  static dates(asOf: CalendarDate, months: number, step: number): CalendarDate[] {
    const out: CalendarDate[] = [asOf];
    for (let back = step; back <= months; back += step) out.unshift(asOf.startOfMonth().plusMonths(-back).endOfMonth());
    return out;
  }

  async execute(input: { userId: UserId; asOf: CalendarDate; months: number; step: number }): Promise<Result<readonly WorthPoint[], AppError>> {
    const points: WorthPoint[] = [];
    for (const asOf of WorthHistory.dates(input.asOf, input.months, input.step)) {
      const result = await this.worth.execute({ userId: input.userId, asOf });
      if (!result.ok) return result;
      const b = result.value.breakdown;
      points.push({ asOf, short: b.short, mid: b.mid, long: b.long, nearLiabilities: b.nearLiabilities, longLiabilities: b.longLiabilities, net: b.net, total: b.total });
    }
    return Ok(points);
  }
}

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
import { defaultHorizon, reconcile, HorizonReallocationCalculator, worth, type Horizon, type HorizonChoice, type ReallocationImpact, type WorthBreakdown, type WorthReconciliation } from "@/domain/horizon";
import type { AccountBalance } from "@/domain/transactions";
import type { BalanceQuery } from "@/domain/transactions";
import type { RecordBuyInput, RecordBuyOutput, ValuePortfolio } from "@/app/investing.usecases";
import type { Quantity } from "@/core/numeric";
import { InstrumentId } from "@/domain/instruments";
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
/**
 * The owner's stored choice for one line and an opaque version for compare-and-set.
 * `horizon` is null when no choice is stored (the default applies). `version` is the
 * account row's `updatedAt` (epoch ms) or the live holding override id (`"none"`).
 */
export interface HorizonState {
  readonly horizon: Horizon | null;
  readonly version: string;
}
export interface HorizonWriteOptions {
  /** The state the owner previewed; a mismatch is STALE and nothing is written. */
  readonly expected?: HorizonState;
  /** One key per modal open: a repeat returns REPLAYED with no second write or audit row. */
  readonly idempotencyKey?: string;
}
export type HorizonWriteOutcome =
  | { readonly kind: "WRITTEN"; readonly before: Horizon | null; readonly after: Horizon | null }
  | { readonly kind: "UNCHANGED" }
  | { readonly kind: "REPLAYED" }
  | { readonly kind: "STALE"; readonly current: HorizonState }
  | { readonly kind: "NOT_FOUND" }
  | { readonly kind: "NOT_OWNED" };
export interface HorizonWriter {
  setAccountHorizon(userId: UserId, accountId: string, horizon: Horizon | null, options?: HorizonWriteOptions): Promise<HorizonWriteOutcome>;
  setHoldingHorizon(userId: UserId, instrumentId: string, horizon: Horizon | null, options?: HorizonWriteOptions): Promise<HorizonWriteOutcome>;
}
/** Current stored state of one line, or NOT_FOUND / NOT_OWNED. */
export interface HorizonStateReader {
  state(userId: UserId, kind: "ACCOUNT" | "HOLDING", id: string): Promise<HorizonState | "NOT_FOUND" | "NOT_OWNED">;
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
  /**
   * Book net worth: ledger assets − liabilities, holdings at cost, Transfers in
   * Transit left out (`countsTowardNetWorth`). The only figure Total is compared with.
   */
  readonly book: Money;
  /** Book → Total: valuation gap, unclassified, at-cost and at-book items, residual. */
  readonly reconciliation: WorthReconciliation;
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

    const accounts = accountWorthLines(rows, accountChoice, holdingAccounts);
    const lines: WorthLine[] = [...accounts.lines];
    let holdingsAtMarket = Money.zero(accounts.book.currency);
    for (const p of valued.value.valued) {
      const value = p.reportingMarketValue ?? p.reportingCostBasis;
      if (value === null || value.isZero) continue;
      const chosen = holdingChoice.get(p.instrumentId.value) ?? null;
      lines.push({
        id: p.instrumentId.value, kind: "HOLDING", name: p.label, side: "ASSET", group: "INVESTMENT",
        value: value.abs(), horizon: chosen ?? defaultHorizon({ kind: "MARKET" }),
        source: chosen ? "OWNER" : "DEFAULT", atCost: p.reportingMarketValue === null,
      });
      holdingsAtMarket = holdingsAtMarket.plus(value.abs());
    }

    const breakdown = worth(lines.map((l) => ({ side: l.side, horizon: l.horizon, value: l.value })), lines[0]?.value.currency ?? Money.zero().currency);
    const atCost = lines.filter((l) => l.atCost);
    const atBook = lines.filter((l) => l.kind === "ACCOUNT" && l.side === "ASSET" && PHYSICAL.has(l.group));
    const zero = Money.zero(breakdown.total.currency);
    return Ok({
      asOf: input.asOf,
      breakdown,
      lines: lines.sort((a, b) => b.value.compareTo(a.value)),
      atCostCount: atCost.length,
      book: accounts.book,
      reconciliation: reconcile(breakdown, {
        book: accounts.book,
        holdingsAtBook: accounts.holdingsAtBook,
        holdingsAtMarket,
        atCost: atCost.reduce((sum, l) => sum.plus(l.value), zero),
        atCostCount: atCost.length,
        atBook: atBook.reduce((sum, l) => sum.plus(l.value), zero),
        atBookCount: atBook.length,
      }),
    });
  }
}

/** Physical assets: carried at book on Worth (asserted valuations are not applied — owner Q3, 2026-12-24). */
const PHYSICAL = new Set(["REAL_ESTATE", "VEHICLE", "PRECIOUS_METAL"]);

/**
 * The account rows of the worth view, plus book net worth and the book value of
 * the brokerage accounts whose holdings are valued at market instead. Pure: the
 * one place an account row becomes a worth line, shared by `ViewWorth` and by
 * readiness when it has no holdings source (tests).
 */
export function accountWorthLines(
  rows: readonly AccountBalance[],
  accountChoice: ReadonlyMap<string, Horizon> = new Map(),
  holdingAccounts: ReadonlySet<string> = new Set(),
): { lines: WorthLine[]; book: Money; holdingsAtBook: Money } {
  const currency = rows.find((r) => r.type === "ASSET" || r.type === "LIABILITY")?.balance.currency;
  let book = Money.zero(currency);
  let holdingsAtBook = Money.zero(currency);
  const lines: WorthLine[] = [];
  for (const row of rows) {
    if (row.type !== "ASSET" && row.type !== "LIABILITY") continue;
    if (!countsTowardNetWorth(row.code)) continue;
    // A zero balance adds nothing (and may be in another currency).
    if (!row.balance.isZero) book = row.type === "ASSET" ? book.plus(row.balance) : book.minus(row.balance);
    // A paid-off card stays listed at zero so every card shows in one place.
    if (SKIP.has(row.subtype ?? "")) continue;
    if (row.balance.isZero && row.subtype !== "CREDIT_CARD") continue;
    const brokerCash = row.subtype === "BROKERAGE";
    if (brokerCash && holdingAccounts.has(row.accountId.value)) {
      holdingsAtBook = row.type === "ASSET" ? holdingsAtBook.plus(row.balance) : holdingsAtBook.minus(row.balance);
      continue;
    }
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
  return { lines, book, holdingsAtBook };
}

/** The line changed since the owner opened the reallocation dialog; carries a fresh preview when one could be built. */
export class StaleHorizonError extends AppError {
  readonly code = "STALE";
  constructor(readonly current: HorizonState, readonly preview: HorizonReallocationImpact | null) {
    super("This line changed since you opened it.", { userMessage: "This changed since you opened it. Review the new figures and confirm again." });
  }
}
/** The line exists but belongs to another owner. */
export class NotOwnedError extends AppError {
  readonly code = "NOT_OWNED";
  constructor(entity: string) {
    super(`${entity} is not owned by this user`, { userMessage: "That item is not yours to change." });
  }
}

export interface PreviewHorizonReallocationInput {
  readonly userId: UserId;
  readonly kind: "ACCOUNT" | "HOLDING";
  readonly id: string;
  readonly to: HorizonChoice;
  readonly asOf: CalendarDate;
}
export interface HorizonReallocationImpact extends ReallocationImpact {
  readonly line: { readonly name: string; readonly side: "ASSET" | "LIABILITY"; readonly value: Money };
  /** Effective horizon now and after the reallocation (DEFAULT resolved to the proposal). */
  readonly from: Horizon | null;
  readonly to: Horizon | null;
  readonly source: HorizonSource;
  /** The default this line would fall back to on "Reset to default". */
  readonly defaultHorizon: Horizon | null;
  /** Echo into SetHorizon so a change made elsewhere meanwhile is refused, not overwritten. */
  readonly expected: HorizonState;
}

/**
 * Read-only: what moving one worth line would do to Net and Total, plus the
 * version the confirm must match. A line not on the worth view (zero balance,
 * unknown id) is NOT_FOUND.
 */
export class PreviewHorizonReallocation implements UseCase<PreviewHorizonReallocationInput, HorizonReallocationImpact> {
  constructor(
    private readonly worthView: UseCase<WorthInput, WorthOutput>,
    private readonly states: HorizonStateReader,
    private readonly calculator: HorizonReallocationCalculator = new HorizonReallocationCalculator(),
  ) {}

  async execute(input: PreviewHorizonReallocationInput): Promise<Result<HorizonReallocationImpact, AppError>> {
    const [view, state] = await Promise.all([
      this.worthView.execute({ userId: input.userId, asOf: input.asOf }),
      this.states.state(input.userId, input.kind, input.id),
    ]);
    if (state === "NOT_OWNED") return Err(new NotOwnedError(input.kind === "ACCOUNT" ? "Account" : "Holding"));
    if (state === "NOT_FOUND") return Err(new NotFoundError(input.kind === "ACCOUNT" ? "Account" : "Holding", input.id));
    if (!view.ok) return view;
    const line = view.value.lines.find((l) => l.kind === input.kind && l.id === input.id);
    if (!line) return Err(new NotFoundError("Worth line", input.id));
    const fallback = this.lineDefault(line);
    const to = input.to === "DEFAULT" ? fallback : input.to;
    const moved = this.calculator.preview(view.value.breakdown, { side: line.side, value: line.value, from: line.horizon, to });
    return Ok({
      ...moved,
      line: { name: line.name, side: line.side, value: line.value },
      from: line.horizon, to, source: line.source, defaultHorizon: fallback, expected: state,
    });
  }

  /** The default an existing worth line falls back to (group carries the account subtype). */
  private lineDefault(line: WorthLine): Horizon | null {
    if (line.kind === "HOLDING") return defaultHorizon({ kind: "MARKET" });
    return accountDefault(line.group === "BROKER CASH" ? "BROKERAGE" : line.group, line.side);
  }
}

export interface SetHorizonInput {
  readonly userId: UserId;
  readonly kind: "ACCOUNT" | "HOLDING";
  readonly id: string;
  /** Null resets to the default. */
  readonly horizon: Horizon | null;
  /** From PreviewHorizonReallocation. Omitted = last write wins (legacy callers). */
  readonly expected?: HorizonState;
  readonly idempotencyKey?: string;
  /** Needed only to attach a fresh preview to a STALE error. */
  readonly asOf?: CalendarDate;
}
export interface SetHorizonOutput {
  /** WRITTEN = changed; UNCHANGED = already so, nothing written; REPLAYED = key seen, nothing written. */
  readonly outcome: "WRITTEN" | "UNCHANGED" | "REPLAYED";
}

export class SetHorizon implements UseCase<SetHorizonInput, SetHorizonOutput> {
  constructor(private readonly writer: HorizonWriter, private readonly preview?: PreviewHorizonReallocation) {}

  async execute(input: SetHorizonInput): Promise<Result<SetHorizonOutput, AppError>> {
    const options: HorizonWriteOptions = {
      ...(input.expected ? { expected: input.expected } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    };
    const out = input.kind === "ACCOUNT"
      ? await this.writer.setAccountHorizon(input.userId, input.id, input.horizon, options)
      : await this.writer.setHoldingHorizon(input.userId, input.id, input.horizon, options);
    const entity = input.kind === "ACCOUNT" ? "Account" : "Holding";
    switch (out.kind) {
      case "WRITTEN": case "UNCHANGED": case "REPLAYED":
        return Ok({ outcome: out.kind });
      case "NOT_FOUND": return Err(new NotFoundError(entity, input.id));
      case "NOT_OWNED": return Err(new NotOwnedError(entity));
      case "STALE": {
        let fresh: HorizonReallocationImpact | null = null;
        if (this.preview && input.asOf) {
          const p = await this.preview.execute({
            userId: input.userId, kind: input.kind, id: input.id, asOf: input.asOf, to: input.horizon ?? "DEFAULT",
          });
          if (p.ok) fresh = p.value;
        }
        return Err(new StaleHorizonError(out.current, fresh));
      }
    }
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
 * and only completes the PAID record. A cash SIP posts the cash; a SIP bound to an
 * instrument records a buy of the NAV/units the owner typed (P10-4), never guessed.
 */
export type PostOutcome =
  | { readonly status: "POSTED"; readonly transactionId: string }
  | { readonly status: "ALREADY_POSTED" }
  | { readonly status: "SKIPPED"; readonly reason: string };

/* ═══ F36 / P10-4: holding accounts and instrument-bound SIPs (Batch J2) ═══ */

export const HOLDING_ACCOUNT_REFUSAL =
  "That account holds an investment's units. A schedule can only move cash, so it would " +
  "credit the holding with no units bought. Choose a bank, RD, NPS, PPF or EPF account. " +
  "To invest in a fund, record each instalment as a buy on the holding page.";

export const PURCHASE_NEEDED = "Enter the NAV and the units allotted, from the fund statement, to confirm this instalment.";

/** The asset accounts that belong to an instrument (each instrument's `assetAccountId`). */
export interface HoldingAccounts {
  holdingAccountIds(userId: UserId): Promise<ReadonlySet<string>>;
}

/** Structurally `RecordBuy` — an instrument-bound instalment is a fund purchase. */
export interface InstalmentBuyer {
  execute(input: RecordBuyInput): Promise<Result<RecordBuyOutput, AppError>>;
}

/** What the statement says the instalment bought. */
export interface InstalmentPurchase {
  readonly units: Quantity;
  readonly nav: Money;
}

interface PostOptions {
  readonly holdings?: ReadonlySet<string>;
  readonly buyer?: InstalmentBuyer;
  readonly purchase?: InstalmentPurchase;
}

export const instalmentFingerprint = (scheduleId: string, dueOn: CalendarDate) => `schedule:${scheduleId}:${dueOn.toISO()}`;

async function postInstalment(
  record: RecordTransaction,
  writer: ScheduleWriter,
  userId: UserId,
  schedule: StoredSchedule,
  instalment: Instalment,
  options: PostOptions = {},
): Promise<PostOutcome> {
  if (schedule.fundingAccountId === null) {
    return { status: "SKIPPED", reason: "Choose the account it is paid from to post it automatically." };
  }
  if (schedule.instrumentId !== null) return buyInstalment(writer, userId, schedule, instalment, options);
  if (options.holdings?.has(schedule.accountId)) return { status: "SKIPPED", reason: HOLDING_ACCOUNT_REFUSAL };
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

/**
 * P10-4: an instrument-bound SIP instalment is a purchase of fund units through
 * `RecordBuy`. The cash leg is the instalment's exact amount (`consideration`),
 * never units × NAV, so the bank line matches the statement to the paisa.
 */
/** The idempotency key an instrument-bound SIP instalment buys with: schedule id + due date. */
export function instalmentIdempotencyKey(scheduleId: string, dueOn: CalendarDate): string {
  return `sip:${scheduleId}:${dueOn.toISO()}`;
}

async function buyInstalment(
  writer: ScheduleWriter,
  userId: UserId,
  schedule: StoredSchedule,
  instalment: Instalment,
  options: PostOptions,
): Promise<PostOutcome> {
  const { buyer, purchase } = options;
  if (!buyer || !purchase) return { status: "SKIPPED", reason: PURCHASE_NEEDED };
  if (!purchase.units.isPositive) return { status: "SKIPPED", reason: "Units allotted must be more than zero." };
  if (!purchase.nav.isPositive) return { status: "SKIPPED", reason: "NAV must be more than zero." };
  const result = await buyer.execute({
    userId,
    instrumentId: InstrumentId.from(schedule.instrumentId!),
    fromAccountId: AccountId.from(schedule.fundingAccountId!),
    quantity: purchase.units,
    pricePerUnit: purchase.nav,
    consideration: instalment.expected,
    tradedOn: instalment.dueOn,
    narration: `${schedule.label} · SIP instalment due ${instalment.dueOn.toISO()}`,
    /*
     * Round 2: deterministic per instalment, so a retry after a crash between the
     * buy and the PAID append returns the stored buy instead of buying twice; the
     * PAID entry is then appended against that same transaction.
     */
    idempotencyKey: instalmentIdempotencyKey(schedule.id, instalment.dueOn),
  });
  if (!result.ok) return { status: "SKIPPED", reason: result.error.message };
  const paid: ScheduleAction = { type: "PAID", dueOn: instalment.dueOn, paidOn: instalment.dueOn, amount: instalment.expected };
  await writer.append(userId, schedule.id, paid, result.value.transactionId);
  return { status: "POSTED", transactionId: result.value.transactionId };
}

export interface ConfirmInstalmentInput {
  userId: UserId;
  scheduleId: string;
  dueOn: CalendarDate;
  asOf: CalendarDate;
  /** Needed when the schedule is bound to an instrument (P10-4). */
  purchase?: InstalmentPurchase;
}

/** One tap: post one due instalment now. */
export class ConfirmInstalment implements UseCase<ConfirmInstalmentInput, PostOutcome> {
  constructor(
    private readonly reader: ScheduleReader,
    private readonly writer: ScheduleWriter,
    private readonly record: RecordTransaction,
    private readonly buyer?: InstalmentBuyer,
    private readonly holdings?: HoldingAccounts,
  ) {}

  async execute(input: ConfirmInstalmentInput): Promise<Result<PostOutcome, AppError>> {
    const schedule = (await this.reader.list(input.userId)).find((s) => s.id === input.scheduleId);
    if (!schedule) return Err(new NotFoundError("Schedule", input.scheduleId));
    const target = instalments(schedule.terms, schedule.actions, input.asOf, input.dueOn).find((i) => i.dueOn.equals(input.dueOn));
    if (!target) return Ok({ status: "SKIPPED", reason: "No instalment is due on that date." });
    if (target.status === "PAID" || target.status === "LATE") return Ok({ status: "ALREADY_POSTED" });
    if (target.status === "SKIPPED") return Ok({ status: "SKIPPED", reason: "That instalment was skipped." });
    if (target.dueOn.isAfter(input.asOf)) return Ok({ status: "SKIPPED", reason: "That instalment is not due yet." });
    const holdings = this.holdings ? await this.holdings.holdingAccountIds(input.userId) : undefined;
    return Ok(await postInstalment(this.record, this.writer, input.userId, schedule, target, { holdings, buyer: this.buyer, purchase: input.purchase }));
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
    private readonly holdings?: HoldingAccounts,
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
    const holdings = this.holdings ? await this.holdings.holdingAccountIds(userId) : new Set<string>();
    for (const schedule of await this.reader.list(userId)) {
      if (!schedule.autoConfirm || schedule.fundingAccountId === null) continue;
      if (scheduleState(schedule.terms, schedule.actions, asOf) !== "ACTIVE") continue;
      // F36 / P10-4: never auto-post into a holding account, and never guess units.
      const refusal = schedule.instrumentId !== null ? PURCHASE_NEEDED : holdings.has(schedule.accountId) ? HOLDING_ACCOUNT_REFUSAL : null;
      const due = instalments(schedule.terms, schedule.actions, asOf, asOf)
        // Back-dated schedules: instalments due before the schedule was added are
        // shown for review and confirmed one tap at a time, not posted in bulk.
        .filter((i) => (i.status === "DUE" || i.status === "MISSED") && !i.dueOn.isAfter(asOf) && !i.dueOn.isBefore(schedule.createdOn));
      for (const instalment of due) {
        out.push(refusal ? { status: "SKIPPED", reason: refusal } : await postInstalment(this.record, writer, userId, schedule, instalment, { holdings }));
      }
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

/**
 * Deposits, retirement schemes and loans: the use cases.
 *
 * A fifth `*.usecases.ts` file, which the target shape in `70-UPGRADE-PLAN.md`
 * does not list. It belongs here rather than in `banking.usecases.ts` for the same
 * reason `domain/deposits.ts` is not `domain/assets.ts`: these are the products
 * whose value is *computed from terms*, and the banking file is already the largest
 * in `app/`. Splitting on that line keeps each file about one thing.
 *
 * The one decision worth reading before the code: **an EMI is recorded as two
 * transactions, not one**. An instalment does two different things — it repays
 * principal (a transfer between two accounts the borrower owns) and it pays
 * interest (an expense) — and the ledger's two-legged transactions cannot express
 * both in one entry. A three-legged `LoanPayment` subclass would be better
 * accounting and is the right eventual answer; it needs a new transaction kind and
 * new legality-matrix rows, so until then each instalment posts a `Transfer` and a
 * `Charge` sharing a reference. Both are individually legal, the pair nets to the
 * instalment, and no rupee is counted twice.
 */

import { rupee } from "@/core/format";
import { createHash } from "node:crypto";
import { AppError, Clock, Err, NotFoundError, Ok, Result, UseCase, UserId, ValidationError } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Percentage, Quantity, Rate, UnitPrice } from "@/core/numeric";
import { npsPfms, resolveNpsSchemeCodes, type NpsNavRow, type NpsPfm } from "@/domain/nps-nav";
import { CalendarDate, FinancialYear } from "@/core/time";
import { Account, AccountId, AccountRepository, AccountSubtype, SystemAccountCodes } from "@/domain/accounts";
import { BalanceSource } from "@/domain/assets";
import {
  CompoundingFrequency,
  DepositProduct,
  DepositStore,
  EmployeeProvidentFund,
  FixedDeposit,
  InterestType,
  NationalPensionSystem,
  NpsScheme,
  NpsTier,
  PublicProvidentFund,
  RecurringDeposit,
  accruedButUnbooked,
} from "@/domain/deposits";
import {
  Loan,
  LoanKind,
  LoanStore,
  PayoffDebt,
  PaymentFrequency,
  comparePayoffStrategies,
  loanFor,
} from "@/domain/loans";
import { SourceOwnedTransactionError, Transaction, TransactionId, TransactionRepository } from "@/domain/transactions";
import { percentString, type OfficialRateScheme, type OfficialRateStore } from "@/domain/scheme-rate-history";
import {
  LEGACY_ROW_PREFIX,
  changeSip,
  draftTotal,
  draftYear,
  effectiveRows,
  financialYearOf,
  ownShare,
  schemeRowKey,
  validateDrafts,
  type NewSchemeRow,
  type SchemeAccountRows,
  type SchemeContributionStore,
  type SchemeDraft,
  type SchemeKind,
  type SchemeRow,
  type SchemeRowKind,
  type SchemeRowSource,
  type SipConfig,
  type SipFrequency,
  type SipMode,
  type SipPlan,
  SIP_FREQUENCIES,
  FREQUENCY_MONTHS,
  SIP_MODES,
} from "@/domain/scheme-contribution";
import { OpenAccount, RecordTransaction, ReverseTransaction, type RecordTransactionInput } from "@/app/ledger.usecases";
import { DepositEvent, DepositEventStore, type NewDepositEvent, DepositStatus, DepositActions, TERMINAL_KINDS, availableDepositActions, depositEventKey, deriveDepositStatus } from "@/domain/deposit-events";
import { Count, Months } from "@/core/units";
import { PPF_YEAR_MAX } from "@/domain/scheme-limits";

/* ═══ Opening a deposit ═══════════════════════════════════════════════ */

export interface OpenDepositInput {
  userId: UserId;
  name: string;
  kind: "FIXED_DEPOSIT" | "RECURRING_DEPOSIT" | "PPF" | "EPF" | "NPS";
  institution?: string | null;
  currency?: Currency;
  openedOn: CalendarDate;
  /** FD: the lump sum. RD: absent. */
  principal?: Money;
  /** RD: the monthly instalment. */
  instalment?: Money;
  months?: number;
  maturesOn?: CalendarDate;
  rate?: Rate;
  accrualBasis?: InterestType;
  compounding?: CompoundingFrequency;
  payout?: "CUMULATIVE" | "PERIODIC_PAYOUT";
  prematurePenalty?: Percentage;
  npsTier?: NpsTier;
  /**
   * Where the money came from, when it came from an account already tracked.
   *
   * Supplying it books the transfer, so the bank balance falls by exactly what the
   * deposit gained. Omitting it books an opening balance instead — which is right
   * for a deposit that predates the app and wrong for one opened today, so the
   * caller has to say which.
   */
  fundedFromAccountId?: AccountId;
  /** RD only: instalments are auto-debited (default true). */
  autoDebit?: boolean;
  /**
   * Slice 3b, PPF/EPF/NPS only: a SIP set up with the deposit. Validated by the
   * same rules as {@link ConfigureSchemeSip} and stored in the same transaction.
   */
  sip?: SchemeSipPlanInput & { from: CalendarDate };
  /** Slice 3b, PPF/EPF/NPS only: what the account already holds, booked to equity in the same transaction. */
  openingBalance?: { amount: Money; on: CalendarDate };
  /**
   * Slice 3c: one key per filled-in form. The account id is derived from
   * (user, key), so a repeated submit hits the primary key instead of opening a
   * second deposit, and returns the one already saved.
   */
  idempotencyKey?: string;
}

/** Slice 3c: per-user tail of in-process deposit opens (see OpenDeposit.execute). */
const openQueues = new Map<string, Promise<void>>();

/** Fixed namespace for {@link depositIdFor}. Never change it: stored ids depend on it. */
const DEPOSIT_OPEN_NAMESPACE = "6f1d3c2a-8b47-4e59-9a10-2c5e7d4b8f31";

/**
 * Slice 3c: UUID v5 (RFC 9562) of `${userId}:${key}`. Deterministic per user and
 * key; another user's same key gives another id, so it can never reach their deposit.
 */
export function depositIdFor(userId: UserId, key: string): AccountId {
  const ns = Buffer.from(DEPOSIT_OPEN_NAMESPACE.replace(/-/g, ""), "hex");
  const hash = createHash("sha1").update(ns).update(`${userId.value}:${key}`, "utf8").digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return AccountId.from(`${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`);
}

const SUBTYPE_FOR: Record<OpenDepositInput["kind"], AccountSubtype> = {
  FIXED_DEPOSIT: "DEPOSIT",
  RECURRING_DEPOSIT: "DEPOSIT",
  PPF: "RETIREMENT",
  EPF: "RETIREMENT",
  NPS: "RETIREMENT",
};

/**
 * Opens a deposit or retirement account and stores its terms.
 *
 * The terms are what everything else is computed from, so this is the only write
 * a deposit needs: no accrual rows, no maturity value, no schedule.
 */
export class OpenDeposit implements UseCase<OpenDepositInput, { accountId: AccountId; code: string }> {
  constructor(
    private readonly openAccount: OpenAccount,
    private readonly deposits: DepositStore,
    private readonly record: RecordTransaction,
  ) {}

  async execute(
    input: OpenDepositInput,
  ): Promise<Result<{ accountId: AccountId; code: string }, AppError>> {
    // Slice 3c: opens for one user run one at a time in this process. Local libSQL
    // gives each transaction its own native stream, so overlapping writers raise
    // SQLITE_BUSY (see tier-history-store.ts); queued, a duplicate runs after the
    // first commits and finds it. The primary key on the derived id stays the
    // cross-process guarantee.
    const previous = openQueues.get(input.userId.value) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    openQueues.set(input.userId.value, current);
    await previous;
    try {
      const result = await this.attempt(input);
      // A write refused because this key's deposit already exists (its derived
      // fingerprint was recorded) is the saved deposit, not an error.
      if (!result.ok && input.idempotencyKey) {
        const replay = await this.replay(input, depositIdFor(input.userId, input.idempotencyKey));
        if (replay) return replay;
      }
      return result;
    } finally {
      release();
      if (openQueues.get(input.userId.value) === current) openQueues.delete(input.userId.value);
    }
  }

  private async attempt(
    input: OpenDepositInput,
  ): Promise<Result<{ accountId: AccountId; code: string }, AppError>> {
    if (input.kind === "FIXED_DEPOSIT" && (!input.principal || !input.maturesOn)) {
      return Err(
        new ValidationError("A fixed deposit needs a principal and a maturity date.", {
          principal: input.principal ? [] : ["Required"],
          maturesOn: input.maturesOn ? [] : ["Required"],
        }),
      );
    }
    if (input.kind === "RECURRING_DEPOSIT" && (!input.instalment || !input.months)) {
      return Err(
        new ValidationError("A recurring deposit needs an instalment and a number of months."),
      );
    }

    if (input.kind !== "PPF" && input.kind !== "EPF" && input.kind !== "NPS" && (input.sip || input.openingBalance)) {
      return Err(new ValidationError("A SIP or opening balance applies only to PPF, EPF and NPS."));
    }

    // Slice 3c: a repeat of a submit that already saved returns that deposit.
    const id = input.idempotencyKey ? depositIdFor(input.userId, input.idempotencyKey) : undefined;
    if (id) {
      const replay = await this.replay(input, id);
      if (replay) return replay;
    }

    if (input.kind === "PPF" || input.kind === "EPF" || input.kind === "NPS") return this.openScheme(input, input.kind, id);

    let opened: Result<{ accountId: AccountId; code: string }, AppError>;
    try {
      opened = await this.openUnfunded(input, null, id);
    } catch (error) {
      // A concurrent duplicate committed first: the primary key refused this one.
      const replay = id && isUniqueViolation(error) ? await this.replay(input, id) : null;
      if (replay) return replay;
      throw error;
    }
    if (!opened.ok) return opened;

    if (input.fundedFromAccountId && input.principal) {
      const funded = await this.record.execute({
        userId: input.userId,
        fromAccountId: input.fundedFromAccountId,
        toAccountId: opened.value.accountId,
        amount: input.principal,
        postedOn: input.openedOn,
        narration: `Opened ${input.name}`,
      });
      if (!funded.ok) return funded;
    }

    return Ok(opened.value);
  }

  /**
   * Slice 3b: PPF/EPF/NPS are opened as ONE atomic batch — the account, its terms
   * with the SIP config in `sip_json`, and the opening balance (Dr scheme /
   * Cr Equity:Opening Balances, plus its scheme_contributions row). Every rule is
   * checked before anything is written, so a refused SIP or balance creates nothing.
   */
  /**
   * Slice 3c: the deposit a previous submit with the same key saved, or null.
   * Same key with a different deposit (name, account type or kind) is refused:
   * the key belongs to one filled-in form.
   */
  private async replay(input: OpenDepositInput, id: AccountId): Promise<Result<{ accountId: AccountId; code: string }, AppError> | null> {
    const { chart } = await this.openAccount.chartFor(input.userId);
    const existing = chart.find((candidate) => candidate.id.equals(id));
    if (!existing) return null;
    const stored = await this.deposits.loadDeposit(input.userId, existing);
    const differs =
      existing.name !== input.name.trim() ||
      existing.subtype !== SUBTYPE_FOR[input.kind] ||
      (stored !== null && stored.kind !== input.kind);
    if (differs) {
      return Err(new ValidationError("This form already saved a different deposit. Reload the page to add another."));
    }
    return Ok({ accountId: existing.id, code: existing.code.toString() });
  }

  private async openScheme(input: OpenDepositInput, kind: SchemeKind, id?: AccountId): Promise<Result<{ accountId: AccountId; code: string }, AppError>> {
    const currency = input.currency ?? Currency.reporting;
    const { chart, now, today } = await this.openAccount.chartFor(input.userId);
    const prepared = await this.openAccount.prepare({
      userId: input.userId,
      name: input.name,
      type: "ASSET",
      subtype: SUBTYPE_FOR[input.kind],
      institution: input.institution,
      currency,
      id,
    });
    if (!prepared.ok) return prepared;
    const account = prepared.value;
    const npsTier = kind === "NPS" ? input.npsTier ?? "TIER_I" : undefined;

    let sip: SipConfig | null = null;
    if (input.sip) {
      const built = buildSipPlan({ kind, currency, openedOn: input.openedOn, accountId: account.id, chart }, input.sip.from, input.sip);
      if (!built.ok) return built;
      sip = changeSip(null, input.sip.from, built.value);
    }

    const legs: RecordTransactionInput[] = [];
    const rows: { draft: SchemeDraft; key: string }[] = [];
    if (input.openingBalance) {
      const zero = Money.zero(currency);
      const draft: SchemeDraft = {
        kind: "OPENING_BALANCE",
        on: input.openingBalance.on,
        amount: input.openingBalance.amount,
        employee: kind === "EPF" ? input.openingBalance.amount : zero,
        employer: zero,
        voluntary: zero,
        npsScheme: null,
        units: null,
        nav: null,
        sipDueOn: null,
      };
      const outcome = validateDrafts([draft], { kind, today, openedOn: input.openedOn, npsTier, existing: [] });
      if (outcome.errors.length > 0) return Err(new ValidationError(outcome.errors.join(" "), { openingBalance: [...outcome.errors] }));
      const equity = chart.find((candidate) => candidate.code.toString() === SystemAccountCodes.openingBalances);
      if (!equity) return Err(new NotFoundError(`System account "${SystemAccountCodes.openingBalances}"`));
      const key = schemeRowKey(account.id.value, draft, `open:${account.id.value}:0`);
      legs.push({
        userId: input.userId,
        fromAccountId: equity.id,
        toAccountId: account.id,
        amount: draftTotal(kind, draft),
        postedOn: draft.on,
        narration: `${account.displayName} — opening balance (carried in before tracking)`,
        reference: key,
        fingerprint: `${key}:equity`,
      });
      rows.push({ draft, key });
    }

    try {
      const { results } = await this.record.executeMany(input.userId, legs, now, {
        allOrNothing: true,
        openDeposit: {
          account,
          sip,
          terms: {
            accountId: account.id,
            kind: input.kind,
            currency,
            openedOn: input.openedOn,
            accrualBasis: input.accrualBasis ?? "COMPOUND",
            compounding: input.compounding ?? "QUARTERLY",
            payout: input.payout ?? "CUMULATIVE",
            rate: input.rate,
            npsTier,
          },
        },
        schemeContributions: (ids) =>
          rows.map(({ draft, key }, index) => ({
            accountId: account.id.value,
            kind: draft.kind,
            on: draft.on,
            financialYear: draftYear(draft),
            amount: draftTotal(kind, draft),
            employee: draft.employee,
            employer: draft.employer,
            voluntary: draft.voluntary,
            npsScheme: null,
            units: null,
            nav: null,
            source: "MANUAL",
            sipDueOn: null,
            transactionId: ids[index] || null,
            equityTransactionId: null,
            fromAccountId: null,
            idempotencyKey: key,
          })),
      });
      for (const result of results) if (!result.ok) return result;
    } catch (error) {
      if (isUniqueViolation(error)) {
        // Slice 3c: a concurrent duplicate of this submit committed first.
        const replay = id ? await this.replay(input, id) : null;
        return replay ?? Err(new ValidationError("Already saved a moment ago. Refresh to see it."));
      }
      if (error instanceof AppError) return Err(error);
      throw error;
    }
    return Ok({ accountId: account.id, code: account.code.toString() });
  }

  /**
   * The account and terms, with no funding transfer (RenewDeposit posts that in
   * its own batch). `existing` re-saves terms on an account a failed attempt
   * already opened, so a retry does not open a second one.
   */
  async openUnfunded(
    input: Omit<OpenDepositInput, "fundedFromAccountId"> & { fundedFromAccountId?: AccountId },
    existing: AccountId | null,
    id?: AccountId,
  ): Promise<Result<{ accountId: AccountId; code: string }, AppError>> {
    const currency = input.currency ?? Currency.reporting;
    const opened = existing
      ? Ok({ accountId: existing, code: "" })
      : await this.openAccount.execute({
      userId: input.userId,
      name: input.name,
      type: "ASSET",
      subtype: SUBTYPE_FOR[input.kind],
      institution: input.institution,
      currency,
      // A deposit funded from a tracked account is a transfer, not an opening
      // balance: booking both would double the money.
      openingBalance: input.fundedFromAccountId || existing ? null : input.principal ?? null,
      openingBalanceOn: input.openedOn,
      id,
    });
    if (!opened.ok) return opened;

    await this.deposits.saveTerms(input.userId, {
      accountId: opened.value.accountId,
      kind: input.kind,
      currency,
      openedOn: input.openedOn,
      accrualBasis: input.accrualBasis ?? "COMPOUND",
      compounding: input.compounding ?? "QUARTERLY",
      payout: input.payout ?? "CUMULATIVE",
      rate: input.rate,
      principal: input.principal,
      instalment: input.instalment,
      months: input.months === undefined ? undefined : Months(input.months),
      maturesOn: input.maturesOn,
      prematurePenalty: input.prematurePenalty,
      npsTier: input.npsTier,
      // RD: explicit per-deposit setting, ON by default for new RDs.
      autoDebit: input.autoDebit,
    });

    return Ok({ accountId: opened.value.accountId, code: opened.value.code });
  }
}

/* ═══ Listing deposits ════════════════════════════════════════════════ */

export interface DepositPosition {
  readonly deposit: DepositProduct;
  /** The computed value on the as-of date. */
  readonly value: Money;
  /** What the journal has recorded — which lags, because interest is not booked daily. */
  readonly booked: Money;
  /** Computed less booked: interest earned that no posting reflects yet. */
  readonly unbooked: Money;
  /**
   * 2026-12-22 (owner request): money actually put in — FD principal, RD
   * instalments paid, PPF/EPF/NPS payments (incl. opening balances). Value minus
   * this is the interest earned, whether or not the ledger has seen the payments.
   */
  readonly invested: Money;
  readonly maturesOn: CalendarDate | null;
  readonly daysToMaturity: number | null;
  /** Slice 2: derived from deposit_events (never stored). */
  readonly status: DepositStatus;
  readonly events: readonly DepositEvent[];
  /** Lifecycle actions valid for this kind, date and status. */
  readonly actions: DepositActions;
  /** Slice 3: PPF/EPF/NPS contribution history (stored, legacy and assumed SIP rows) and SIP. */
  readonly scheme?: {
    readonly kind: SchemeKind;
    readonly rows: readonly SchemeRow[];
    readonly sip: SipConfig | null;
    /** NPS: value is cost until units are entered. */
    readonly unitsPending: boolean;
    readonly cost: Money | null;
    /** NPS: the NAV date when the value came from NAVs; null when it is cost. */
    readonly navDate?: string | null;
    /** NPS: the picked pension fund manager's id, if any. */
    readonly pfmId?: string | null;
  };
}

/** The NPS Trust daily NAV file, parsed; null when it cannot be read. */
export interface NpsNavSource {
  latest(): Promise<readonly NpsNavRow[] | null>;
}

export interface ListDepositsOutput {
  positions: readonly DepositPosition[];
  total: Money;
  /** NPS positions cannot be valued without NAVs and are reported separately. */
  unvalued: readonly string[];
}

/**
 * Every deposit, valued.
 *
 * `unbooked` is the number this screen exists to show. A deposit's value grows
 * every day and the journal only learns about it when interest is credited, so the
 * two legitimately differ — and naming the difference turns "these figures
 * disagree" into "₹4,231 of interest has accrued and is not yet in the ledger",
 * which is a fact rather than a bug.
 */
export class ListDeposits implements UseCase<{ userId: UserId; asOf: CalendarDate }, ListDepositsOutput> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly deposits: DepositStore,
    private readonly balances: BalanceSource,
    private readonly events?: DepositEventStore,
    private readonly scheme?: SchemeContributionStore,
    private readonly navs?: NpsNavSource,
  ) {}

  /**
   * Units × NAV for an NPS account, or null when it cannot be priced honestly:
   * units pending, no PFM picked, no feed, or a held scheme with no NAV.
   */
  private async navValue(deposit: NationalPensionSystem): Promise<{ value: Money; navDate: string } | null> {
    const codes = deposit.terms.schemeCodes;
    if (!this.navs || deposit.terms.unitsPending || !codes || codes.size === 0) return null;
    if (!deposit.terms.holdings.some((holding) => !holding.units.isZero)) return null;
    const rows = await this.navs.latest().catch(() => null);
    if (!rows) return null;
    const byId = new Map(rows.map((row) => [row.schemeId, row]));
    const prices = new Map<NpsScheme, UnitPrice>();
    let navDate = "";
    for (const [scheme, code] of codes) {
      const row = byId.get(code);
      if (!row) continue;
      prices.set(scheme, UnitPrice.of(row.nav, deposit.currency));
      if (row.navDate > navDate) navDate = row.navDate;
    }
    const value = deposit.valueFrom(prices);
    return value ? { value, navDate } : null;
  }

  async execute(input: {
    userId: UserId;
    asOf: CalendarDate;
  }): Promise<Result<ListDepositsOutput, AppError>> {
    const accounts = await this.accounts.list(input.userId, { includeClosed: false });
    const products = await this.deposits.loadDeposits(input.userId, accounts, input.asOf);
    const allEvents = this.events ? await this.events.listEvents(input.userId) : [];

    const positions: DepositPosition[] = [];
    const unvalued: string[] = [];

    for (const deposit of products) {
      const schemeKind: SchemeKind | null =
        deposit instanceof PublicProvidentFund ? "PPF" : deposit instanceof EmployeeProvidentFund ? "EPF" : deposit instanceof NationalPensionSystem ? "NPS" : null;
      const schemeRows = schemeKind && this.scheme ? await this.scheme.schemeRows(input.userId, deposit.id.value, schemeKind, input.asOf) : null;
      if (deposit instanceof NationalPensionSystem) {
        // Priced, not accrued. No NAV here, so (slice 3) the position is shown at
        // cost — money paid in — and flagged; nothing is invented.
        const booked = await this.balances.balanceOf(input.userId, deposit.id, input.asOf);
        const cost = deposit.terms.cost ?? null;
        // With every payment's units recorded and a PFM picked, price the units at
        // the NPS Trust NAV; anything short of that stays at cost (nps-nav-feed.md).
        const priced = await this.navValue(deposit);
        if (!cost && !priced) unvalued.push(deposit.displayName);
        positions.push({
          deposit,
          value: priced?.value ?? cost ?? booked,
          booked,
          invested: cost ?? booked,
          unbooked: Money.zero(deposit.currency),
          maturesOn: null,
          daysToMaturity: null,
          status: "ACTIVE" as DepositStatus,
          events: [],
          actions: { closeEarly: false, markMatured: false, renew: false, nextInstalment: null, overdue: [] },
          scheme: { kind: "NPS", rows: schemeRows?.rows ?? [], sip: schemeRows?.sip ?? null, unitsPending: deposit.terms.unitsPending ?? true, cost, navDate: priced?.navDate ?? null, pfmId: deposit.terms.pfmId ?? null },
        });
        continue;
      }
      const reconciliation = await accruedButUnbooked(deposit, input.asOf, this.balances);
      const maturesOn =
        deposit instanceof FixedDeposit
          ? deposit.terms.maturesOn
          : deposit instanceof RecurringDeposit || deposit instanceof PublicProvidentFund
            ? deposit.maturesOn
            : null;

      const events = allEvents.filter((event) => event.accountId.equals(deposit.id));
      // PPF has no close/mature action and keeps earning after maturity until the
      // holder closes it, so its date never forces MATURITY_DUE (QA 2026-12-22).
      const status = deriveDepositStatus(events, deposit instanceof PublicProvidentFund ? null : maturesOn, input.asOf);
      const ended = status === "CLOSED" || status === "MATURED" || status === "RENEWED";
      const actions =
        deposit instanceof FixedDeposit || deposit instanceof RecurringDeposit
          ? availableDepositActions({
              kind: deposit.kind,
              status,
              dueInstalments: deposit instanceof RecurringDeposit ? deposit.instalmentsDueBy(input.asOf) : [],
              events,
              autoDebit: deposit instanceof RecurringDeposit && deposit.terms.autoDebit !== false,
            })
          : { closeEarly: false, markMatured: false, renew: false, nextInstalment: null, overdue: [] };

      let unbooked = reconciliation.unbooked;
      // Auto-debit RD: instalments the bank took but the ledger never saw are
      // principal, not accrued interest, so "accrued" is measured from whichever
      // is larger — what the ledger holds or what has been paid in.
      if (deposit instanceof RecurringDeposit && deposit.terms.autoDebit !== false) {
        const deposited = deposit.depositedBy(input.asOf);
        const base = reconciliation.booked.isLessThan(deposited) ? deposited : reconciliation.booked;
        unbooked = reconciliation.computed.minus(base);
      }
      // Stored scheme rows and AUTO-mode assumed SIP rows, including legacy passbook totals, determine principal.
      let invested =
        deposit instanceof FixedDeposit
          ? deposit.terms.principal
          : deposit instanceof RecurringDeposit
            ? deposit.depositedBy(input.asOf)
            : reconciliation.booked;
      if (schemeRows) {
        const paidIn = effectiveRows(schemeRows.rows)
          .filter((row) => row.on.isOnOrBefore(input.asOf))
          .reduce((sum, row) => sum.plus(row.amount), Money.zero(deposit.currency));
        const base = reconciliation.booked.isLessThan(paidIn) ? paidIn : reconciliation.booked;
        unbooked = reconciliation.computed.minus(base);
        invested = paidIn;
      }
      positions.push({
        scheme: schemeKind && schemeRows ? { kind: schemeKind, rows: schemeRows.rows, sip: schemeRows.sip, unitsPending: false, cost: null } : undefined,
        deposit,
        // An ended deposit has paid out: its value is what the ledger still holds (normally zero).
        value: ended ? reconciliation.booked : reconciliation.computed,
        booked: reconciliation.booked,
        invested,
        unbooked: ended ? Money.zero(deposit.currency) : unbooked,
        maturesOn,
        daysToMaturity: maturesOn ? input.asOf.daysUntil(maturesOn) : null,
        status,
        events,
        actions,
      });
    }

    return Ok({
      positions,
      total: Money.total(positions.map((position) => position.value)),
      unvalued,
    });
  }
}

/** Values an NPS account from NAVs the caller has resolved. */
export class ValueNps
  implements UseCase<{ userId: UserId; accountId: AccountId; navs: ReadonlyMap<NpsScheme, UnitPrice> }, { value: Money | null; allocation: readonly { scheme: NpsScheme; value: Money; share: Percentage }[] }>
{
  constructor(
    private readonly accounts: AccountRepository,
    private readonly deposits: DepositStore,
  ) {}

  async execute(input: {
    userId: UserId;
    accountId: AccountId;
    navs: ReadonlyMap<NpsScheme, UnitPrice>;
  }): Promise<
    Result<
      {
        value: Money | null;
        allocation: readonly { scheme: NpsScheme; value: Money; share: Percentage }[];
      },
      AppError
    >
  > {
    const account = await this.accounts.findById(input.userId, input.accountId);
    if (!account) return Err(new NotFoundError("Account", input.accountId.value));
    const deposit = await this.deposits.loadDeposit(input.userId, account);
    if (!(deposit instanceof NationalPensionSystem)) {
      return Err(new ValidationError(`${account.displayName} is not an NPS account.`));
    }
    return Ok({
      value: deposit.valueFrom(input.navs),
      allocation: deposit.allocation(input.navs),
    });
  }
}

/**
 * Books the interest a deposit has accrued but not yet recorded.
 *
 * Income, from `Income:Investing:Interest` into the deposit account, so the
 * journal catches up with the computation. Deliberately a *user action* rather
 * than a nightly job: the computed value is already correct without it, so this
 * exists only to make the journal tell the same story — and a job that ran on its
 * own would recreate exactly the drift the computed value was designed to avoid.
 */
export class BookAccruedInterest
  implements UseCase<{ userId: UserId; accountId: AccountId; asOf: CalendarDate }, { booked: Money }>
{
  constructor(
    private readonly accounts: AccountRepository,
    private readonly deposits: DepositStore,
    private readonly balances: BalanceSource,
    private readonly record: RecordTransaction,
  ) {}

  async execute(input: {
    userId: UserId;
    accountId: AccountId;
    asOf: CalendarDate;
  }): Promise<Result<{ booked: Money }, AppError>> {
    const accounts = await this.accounts.list(input.userId, { includeClosed: true });
    const account = accounts.find((candidate) => candidate.id.equals(input.accountId));
    if (!account) return Err(new NotFoundError("Deposit", input.accountId.value));

    const deposit = await this.deposits.loadDeposit(input.userId, account);
    if (!deposit) return Err(new ValidationError(`${account.displayName} has no deposit terms.`));

    const { unbooked } = await accruedButUnbooked(deposit, input.asOf, this.balances);
    if (!unbooked.isPositive) return Ok({ booked: Money.zero(account.currency) });

    const interestAccount = accounts.find(
      (candidate) => candidate.code.toString() === SystemAccountCodes.interestIncome,
    );
    if (!interestAccount) {
      return Err(new NotFoundError(`System account "${SystemAccountCodes.interestIncome}"`));
    }

    const result = await this.record.execute({
      userId: input.userId,
      fromAccountId: interestAccount.id,
      toAccountId: account.id,
      amount: unbooked,
      postedOn: input.asOf,
      narration: `Interest accrued on ${account.displayName} to ${input.asOf.toISO()}`,
    });
    if (!result.ok) return result;
    return Ok({ booked: unbooked });
  }
}

/* ═══ Deposit lifecycle (slice 2) ═════════════════════════════════════ */

/**
 * Closing, maturing, renewing an FD/RD and RD instalments.
 *
 * Every money-moving step is a balanced two-legged ledger transaction posted via
 * `RecordTransaction.executeMany({ allOrNothing })`, and the `deposit_events` row
 * linking them is written by `saveBatch` in that same DB transaction (D1). Idempotency:
 * each request maps to a deterministic key (`depositEventKey`); a repeat finds the
 * live event and replays its result instead of posting again, and the legs carry
 * key-derived fingerprints so a concurrent double-submit is refused by the
 * journal's unique fingerprint index.
 *
 * Exit arithmetic, in one place ({@link DepositLifecycle.exitLegs}):
 *   booked   = the deposit account's ledger balance on the date
 *   deposited= principal (FD) or instalments actually paid (RD)
 *   topUp    = max(0, deposited − booked) → OPENING_BALANCE from Equity:Opening
 *              Balances (money that went in before the app tracked it)
 *   delta    = proceeds − (booked + topUp)
 *     > 0    → INTEREST from Income:Investing:Interest into the deposit
 *     < 0    → FEE from the deposit to Expenses:Investing:Charges (interest
 *              booked or paid out earlier and clawed back; the ledger has no legal
 *              ASSET→INCOME row, so a reduction is booked as a charge)
 *   then     → TRANSFER(s) of the proceeds out of the deposit; it ends at zero.
 */
export interface DepositLifecycleOutput {
  readonly eventId: string;
  readonly proceeds: Money | null;
  readonly interest: Money | null;
  readonly transactionIds: readonly string[];
  /** True when this call found an earlier identical request and posted nothing. */
  readonly replayed: boolean;
  readonly renewedToAccountId?: AccountId;
}

export interface RdInstalmentInput {
  userId: UserId;
  accountId: AccountId;
  instalmentNo: number;
}

interface ExitLeg {
  readonly input: RecordTransactionInput;
  readonly role: "TOP_UP" | "INTEREST" | "CLAWBACK" | "OUT";
}

/** R4: a SQLite unique-index violation, however the driver wraps it. */
export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; current && depth < 5; depth += 1) {
    const text = current instanceof Error ? `${current.message} ${(current as { code?: string }).code ?? ""}` : String(current);
    if (/UNIQUE constraint|SQLITE_CONSTRAINT_UNIQUE/i.test(text)) return true;
    current = current instanceof Error ? (current as { cause?: unknown }).cause : null;
  }
  return false;
}

abstract class DepositLifecycle {
  constructor(
    protected readonly accounts: AccountRepository,
    protected readonly deposits: DepositStore,
    protected readonly events: DepositEventStore,
    protected readonly balances: BalanceSource,
    protected readonly record: RecordTransaction,
    protected readonly clock: Clock,
  ) {}

  protected async load(userId: UserId, accountId: AccountId) {
    const chart = await this.accounts.list(userId, { includeClosed: true });
    const account = chart.find((candidate) => candidate.id.equals(accountId));
    if (!account) return Err(new NotFoundError("Deposit", accountId.value));
    const deposit = await this.deposits.loadDeposit(userId, account);
    if (!(deposit instanceof FixedDeposit) && !(deposit instanceof RecurringDeposit)) {
      return Err(new ValidationError(`${account.displayName} is not a fixed or recurring deposit.`));
    }
    const events = await this.events.listEvents(userId, accountId);
    return Ok({ chart, account, deposit, events });
  }

  protected static maturesOn(deposit: FixedDeposit | RecurringDeposit): CalendarDate {
    return deposit instanceof FixedDeposit ? deposit.terms.maturesOn : deposit.maturesOn;
  }

  protected static system(chart: readonly Account[], code: string): Result<Account, AppError> {
    const found = chart.find((candidate) => candidate.code.toString() === code);
    return found ? Ok(found) : Err(new NotFoundError(`System account "${code}"`));
  }

  /** A replay of an earlier identical request, or a refusal when the key holds a different action. */
  protected static replay(existing: DepositEvent, kind: DepositEvent["kind"]): Result<DepositLifecycleOutput, AppError> {
    if (existing.kind !== kind) {
      return Err(
        new ValidationError(
          `This deposit is already ${existing.kind.toLowerCase().replace("_", " ")} (${existing.effectiveOn.toISO()}).`,
        ),
      );
    }
    return Ok({
      eventId: existing.id,
      proceeds: existing.amount,
      interest: null,
      transactionIds: [existing.transactionId, existing.interestTransactionId].filter((id): id is string => !!id),
      replayed: true,
      renewedToAccountId: existing.renewedToAccountId ?? undefined,
    });
  }

  /** Checks a destination before anything posts, so the batch cannot half-fail on it. */
  protected static checkDestination(
    chart: readonly Account[],
    deposit: Account,
    destinationId: AccountId,
    field: string,
  ): Result<Account, AppError> {
    const destination = chart.find((candidate) => candidate.id.equals(destinationId));
    if (!destination) return Err(new NotFoundError("Destination account", destinationId.value));
    if (destination.id.equals(deposit.id)) {
      return Err(new ValidationError("Pick a different account to receive the money.", { [field]: ["Must differ from the deposit"] }));
    }
    if (!destination.acceptsPostings) {
      return Err(new ValidationError(`${destination.displayName} is closed.`, { [field]: ["Account is closed"] }));
    }
    if (destination.currency.code !== deposit.currency.code) {
      return Err(new ValidationError(`${destination.displayName} is not in ${deposit.currency.code}.`, { [field]: ["Currency differs"] }));
    }
    return Ok(destination);
  }

  /** The legs that empty the deposit into `outs` (see the class comment). */
  protected async exitLegs(input: {
    userId: UserId;
    chart: readonly Account[];
    account: Account;
    deposited: Money;
    proceeds: Money;
    on: CalendarDate;
    key: string;
    label: string;
    outs: readonly { accountId: AccountId; amount: Money; narration: string }[];
  }): Promise<Result<{ legs: ExitLeg[]; interest: Money }, AppError>> {
    const booked = await this.balances.balanceOf(input.userId, input.account.id, input.on);
    const shortfall = input.deposited.minus(booked);
    const topUp = shortfall.isPositive ? shortfall : Money.zero(input.account.currency);
    const delta = input.proceeds.minus(booked.plus(topUp));
    const legs: ExitLeg[] = [];
    const base = { userId: input.userId, postedOn: input.on, reference: input.key };

    if (topUp.isPositive) {
      const equity = DepositLifecycle.system(input.chart, SystemAccountCodes.openingBalances);
      if (!equity.ok) return equity;
      legs.push({
        role: "TOP_UP",
        input: { ...base, fromAccountId: equity.value.id, toAccountId: input.account.id, amount: topUp, narration: `${input.account.displayName} — paid in before tracking`, fingerprint: `${input.key}:topup` },
      });
    }
    if (delta.isPositive) {
      const income = DepositLifecycle.system(input.chart, SystemAccountCodes.interestIncome);
      if (!income.ok) return income;
      legs.push({
        role: "INTEREST",
        input: { ...base, fromAccountId: income.value.id, toAccountId: input.account.id, amount: delta, narration: `${input.account.displayName} — interest, ${input.label}`, fingerprint: `${input.key}:interest` },
      });
    } else if (delta.isNegative) {
      const charges = DepositLifecycle.system(input.chart, SystemAccountCodes.investingCharges);
      if (!charges.ok) return charges;
      legs.push({
        role: "CLAWBACK",
        input: { ...base, fromAccountId: input.account.id, toAccountId: charges.value.id, amount: delta.negated(), narration: `${input.account.displayName} — interest reduced, ${input.label}`, fingerprint: `${input.key}:clawback`, chargeDeductibility: "NOT_DEDUCTIBLE" },
      });
    }
    input.outs.forEach((out, index) => {
      if (!out.amount.isPositive) return;
      legs.push({
        role: "OUT",
        input: { ...base, fromAccountId: input.account.id, toAccountId: out.accountId, amount: out.amount, narration: out.narration, fingerprint: `${input.key}:out:${index}` },
      });
    });
    return Ok({ legs, interest: delta });
  }

  /**
   * Posts all legs and the lifecycle event in ONE database transaction (D1):
   * every leg is validated first and a single refusal saves nothing; the event row
   * is written by `saveBatch` beside the postings, so money and fact commit or roll
   * back together and share the undo unit. Returns transaction ids by role.
   */
  protected async post(
    userId: UserId,
    legs: readonly ExitLeg[],
    event: (ids: Map<ExitLeg["role"], string>) => NewDepositEvent,
  ): Promise<Result<{ ids: Map<ExitLeg["role"], string>; eventId: string; replayed: boolean }, AppError>> {
    try {
      const posted = await this.postOnce(userId, legs, event);
      return posted.ok ? Ok({ ...posted.value, replayed: false }) : posted;
    } catch (error) {
      // R4: a concurrent identical submit won the race to the unique index
      // (journal fingerprint or live event key). Nothing of ours committed.
      if (!isUniqueViolation(error)) throw error;
      const raced = await this.raced(userId, event(new Map()).idempotencyKey);
      if (!raced.ok) return raced;
      const ids = new Map<ExitLeg["role"], string>();
      if (raced.value.transactionId) ids.set("OUT", raced.value.transactionId);
      if (raced.value.interestTransactionId) ids.set("INTEREST", raced.value.interestTransactionId);
      return Ok({ ids, eventId: raced.value.id, replayed: true });
    }
  }

  /** R4: the row a concurrent submit stored under `key`, or a friendly refusal. */
  protected async raced(userId: UserId, key: string): Promise<Result<DepositEvent, AppError>> {
    const existing = await this.events.findByIdempotencyKey(userId, key);
    return existing ? Ok(existing) : Err(new ValidationError("Already recorded — another submit saved this a moment ago. Refresh to see it."));
  }

  private async postOnce(
    userId: UserId,
    legs: readonly ExitLeg[],
    event: (ids: Map<ExitLeg["role"], string>) => NewDepositEvent,
  ): Promise<Result<{ ids: Map<ExitLeg["role"], string>; eventId: string }, AppError>> {
    const byRole = (transactionIds: readonly string[]) => {
      const ids = new Map<ExitLeg["role"], string>();
      transactionIds.forEach((id, index) => {
        if (id && !ids.has(legs[index].role)) ids.set(legs[index].role, id);
      });
      return ids;
    };
    if (legs.length === 0) {
      const appended = await this.events.append(userId, event(new Map()));
      return Ok({ ids: new Map(), eventId: appended.id });
    }
    let built: NewDepositEvent | null = null;
    const { results } = await this.record.executeMany(userId, legs.map((leg) => leg.input), this.clock.now(), {
      allOrNothing: true,
      depositEvent: (transactionIds) => (built = event(byRole(transactionIds))),
    });
    for (const result of results) if (!result.ok) return result;
    const ids = byRole(results.map((result) => (result.ok ? result.value.transactionId.value : "")));
    const stored = built ? await this.events.findByIdempotencyKey(userId, (built as NewDepositEvent).idempotencyKey) : null;
    if (!stored) return Err(new NotFoundError("Deposit event", "just written"));
    return Ok({ ids, eventId: stored.id });
  }

  protected static links(ids: Map<ExitLeg["role"], string>) {
    return {
      transactionId: ids.get("OUT") ?? ids.get("TOP_UP") ?? null,
      interestTransactionId: ids.get("INTEREST") ?? ids.get("CLAWBACK") ?? null,
    };
  }

  protected async loadRd(input: RdInstalmentInput) {
  const loaded = await this.load(input.userId, input.accountId);
  if (!loaded.ok) return loaded;
  const { deposit, events } = loaded.value;
  if (!(deposit instanceof RecurringDeposit)) return Err(new ValidationError("Only a recurring deposit has instalments."));
  if (!Number.isInteger(input.instalmentNo) || input.instalmentNo < 1 || input.instalmentNo > deposit.terms.months) {
    return Err(new ValidationError(`This RD has instalments 1 to ${deposit.terms.months}.`, { instalmentNo: ["Out of range"] }));
  }
  if (events.some((event) => TERMINAL_KINDS.includes(event.kind))) {
    return Err(new ValidationError("This RD is already closed."));
  }
  return Ok({ ...loaded.value, deposit });
}

  /** Fingerprint for an instalment transfer; a re-pay after Remove gets a new generation. */
  protected async paidFingerprint(userId: UserId, key: string): Promise<string> {
    const generation = await this.events.tombstonedCount(userId, key);
    return generation === 0 ? `${key}:paid` : `${key}:paid:g${generation}`;
  }

  protected static allIds(ids: Map<ExitLeg["role"], string>): string[] {
    return [...ids.values()];
  }
}

export interface CloseDepositEarlyInput {
  userId: UserId;
  accountId: AccountId;
  closedOn: CalendarDate;
  destinationAccountId: AccountId;
  /** Card rate for the period actually held; defaults to the contracted rate. */
  heldPeriodRate?: Rate;
  /** Overrides the stored penalty. */
  penalty?: Percentage;
}

/** Breaks an FD or RD before maturity and books the proceeds. */
export class CloseDepositEarly extends DepositLifecycle implements UseCase<CloseDepositEarlyInput, DepositLifecycleOutput> {
  async execute(input: CloseDepositEarlyInput): Promise<Result<DepositLifecycleOutput, AppError>> {
    const key = depositEventKey.terminal(input.accountId);
    const existing = await this.events.findByIdempotencyKey(input.userId, key);
    if (existing) return DepositLifecycle.replay(existing, "CLOSED_EARLY");

    const loaded = await this.load(input.userId, input.accountId);
    if (!loaded.ok) return loaded;
    const { chart, account, deposit } = loaded.value;
    const openedOn = deposit.terms.openedOn;
    const maturesOn = DepositLifecycle.maturesOn(deposit);
    if (input.closedOn.isBefore(openedOn)) {
      return Err(new ValidationError(`The deposit opened on ${openedOn.toISO()}.`, { closedOn: ["Before the deposit opened"] }));
    }
    if (input.closedOn.isOnOrAfter(maturesOn)) {
      return Err(new ValidationError(`It matured on ${maturesOn.toISO()} — use Mark matured instead.`, { closedOn: ["On or after maturity"] }));
    }
    const destination = DepositLifecycle.checkDestination(chart, account, input.destinationAccountId, "destinationAccountId");
    if (!destination.ok) return destination;

    const closure = deposit.prematureClosure(input.closedOn, { heldPeriodRate: input.heldPeriodRate, penalty: input.penalty });
    const deposited = deposit instanceof FixedDeposit ? deposit.terms.principal : deposit.depositedBy(input.closedOn);
    const built = await this.exitLegs({
      userId: input.userId, chart, account, deposited, proceeds: closure.proceeds, on: input.closedOn, key,
      label: "closed early",
      outs: [{ accountId: destination.value.id, amount: closure.proceeds, narration: `${account.displayName} — closed early` }],
    });
    if (!built.ok) return built;
    const posted = await this.post(input.userId, built.value.legs, (ids) => ({
      accountId: account.id, kind: "CLOSED_EARLY", effectiveOn: input.closedOn, instalmentNo: null,
      amount: closure.proceeds,
      ...DepositLifecycle.links(ids),
      renewedToAccountId: null,
      details: {
        effectiveRate: closure.effectiveRate.toString(),
        heldPeriodRate: (input.heldPeriodRate ?? deposit.terms.rate).toString(),
        penalty: (input.penalty ?? deposit.terms.prematureWithdrawalPenalty)?.toString() ?? "0",
        penaltyImpact: closure.penaltyImpact.toDecimalString(),
        clawback: closure.clawback.toDecimalString(),
      },
      idempotencyKey: key,
    }));
    if (!posted.ok) return posted;
    return Ok({ eventId: posted.value.eventId, proceeds: closure.proceeds, interest: built.value.interest, transactionIds: DepositLifecycle.allIds(posted.value.ids), replayed: posted.value.replayed });
  }
}

/**
 * Closes a PPF before maturity (2026-12-22, owner request). Same posting and
 * idempotency machinery as {@link CloseDepositEarly}; the arithmetic is the PPF
 * rule — allowed only after five complete FYs, every year's interest at 1% less.
 */
export class ClosePpfEarly extends DepositLifecycle implements UseCase<Omit<CloseDepositEarlyInput, "heldPeriodRate" | "penalty">, DepositLifecycleOutput> {
  async execute(input: Omit<CloseDepositEarlyInput, "heldPeriodRate" | "penalty">): Promise<Result<DepositLifecycleOutput, AppError>> {
    const key = depositEventKey.terminal(input.accountId);
    const existing = await this.events.findByIdempotencyKey(input.userId, key);
    if (existing) return DepositLifecycle.replay(existing, "CLOSED_EARLY");

    const chart = await this.accounts.list(input.userId, { includeClosed: true });
    const account = chart.find((candidate) => candidate.id.equals(input.accountId));
    if (!account) return Err(new NotFoundError("Deposit", input.accountId.value));
    const deposit = await this.deposits.loadDeposit(input.userId, account);
    if (!(deposit instanceof PublicProvidentFund)) return Err(new ValidationError(`${account.displayName} is not a PPF.`));

    if (input.closedOn.isBefore(deposit.earliestClosureOn)) {
      return Err(new ValidationError(
        `A PPF can be closed early only after five complete financial years — from ${deposit.earliestClosureOn.toISO()}.`,
        { closedOn: ["Too early"] },
      ));
    }
    if (input.closedOn.isOnOrAfter(deposit.maturesOn)) {
      return Err(new ValidationError(`It matured on ${deposit.maturesOn.toISO()}; this is a normal closure, not an early one.`, { closedOn: ["On or after maturity"] }));
    }
    const destination = DepositLifecycle.checkDestination(chart, account, input.destinationAccountId, "destinationAccountId");
    if (!destination.ok) return destination;

    const closure = deposit.prematureClosure(input.closedOn);
    const built = await this.exitLegs({
      userId: input.userId, chart, account, deposited: closure.paidIn, proceeds: closure.proceeds, on: input.closedOn, key,
      label: "PPF closed early",
      outs: [{ accountId: destination.value.id, amount: closure.proceeds, narration: `${account.displayName} — closed early` }],
    });
    if (!built.ok) return built;
    const posted = await this.post(input.userId, built.value.legs, (ids) => ({
      accountId: account.id, kind: "CLOSED_EARLY", effectiveOn: input.closedOn, instalmentNo: null,
      amount: closure.proceeds,
      ...DepositLifecycle.links(ids),
      renewedToAccountId: null,
      details: { penalty: "1", penaltyImpact: closure.penaltyImpact.toDecimalString(), rule: "PPF: rates less 1% for every year" },
      idempotencyKey: key,
    }));
    if (!posted.ok) return posted;
    return Ok({ eventId: posted.value.eventId, proceeds: closure.proceeds, interest: built.value.interest, transactionIds: DepositLifecycle.allIds(posted.value.ids), replayed: posted.value.replayed });
  }
}

export interface MarkDepositMaturedInput {
  userId: UserId;
  accountId: AccountId;
  destinationAccountId: AccountId;
  /** When the money arrived; defaults to the maturity date. */
  maturedOn?: CalendarDate;
}

/** Books the maturity value of an FD or RD out to an account. */
export class MarkDepositMatured extends DepositLifecycle implements UseCase<MarkDepositMaturedInput, DepositLifecycleOutput> {
  async execute(input: MarkDepositMaturedInput): Promise<Result<DepositLifecycleOutput, AppError>> {
    const key = depositEventKey.terminal(input.accountId);
    const existing = await this.events.findByIdempotencyKey(input.userId, key);
    if (existing) return DepositLifecycle.replay(existing, "MATURED");

    const loaded = await this.load(input.userId, input.accountId);
    if (!loaded.ok) return loaded;
    const { chart, account, deposit } = loaded.value;
    const maturesOn = DepositLifecycle.maturesOn(deposit);
    const on = input.maturedOn ?? maturesOn;
    if (on.isBefore(maturesOn)) {
      return Err(new ValidationError(`It matures on ${maturesOn.toISO()} — use Close early before then.`, { maturedOn: ["Before maturity"] }));
    }
    const destination = DepositLifecycle.checkDestination(chart, account, input.destinationAccountId, "destinationAccountId");
    if (!destination.ok) return destination;

    const proceeds = deposit.prematureClosure(maturesOn).proceeds;
    const deposited = deposit instanceof FixedDeposit ? deposit.terms.principal : deposit.depositedBy(maturesOn);
    const built = await this.exitLegs({
      userId: input.userId, chart, account, deposited, proceeds, on, key, label: "at maturity",
      outs: [{ accountId: destination.value.id, amount: proceeds, narration: `${account.displayName} — matured` }],
    });
    if (!built.ok) return built;
    const posted = await this.post(input.userId, built.value.legs, (ids) => ({
      accountId: account.id, kind: "MATURED", effectiveOn: on, instalmentNo: null, amount: proceeds,
      ...DepositLifecycle.links(ids),
      renewedToAccountId: null, details: { rate: deposit.terms.rate.toString() }, idempotencyKey: key,
    }));
    if (!posted.ok) return posted;
    return Ok({ eventId: posted.value.eventId, proceeds, interest: built.value.interest, transactionIds: DepositLifecycle.allIds(posted.value.ids), replayed: posted.value.replayed });
  }
}

export interface RenewDepositInput {
  userId: UserId;
  accountId: AccountId;
  /** PRINCIPAL: only the principal rolls over, interest goes to `interestAccountId`. */
  rollover: "PRINCIPAL" | "PRINCIPAL_AND_INTEREST";
  interestAccountId?: AccountId;
  rate: Rate;
  newMaturesOn: CalendarDate;
  renewedOn?: CalendarDate;
  name?: string;
}

/**
 * Renews a matured FD: books its interest, closes it, and opens a new FD funded
 * from it (a transfer), linked by the RENEWED event.
 */
export class RenewDeposit extends DepositLifecycle implements UseCase<RenewDepositInput, DepositLifecycleOutput> {
  constructor(
    accounts: AccountRepository,
    deposits: DepositStore,
    events: DepositEventStore,
    balances: BalanceSource,
    record: RecordTransaction,
    clock: Clock,
    private readonly open: OpenDeposit,
  ) {
    super(accounts, deposits, events, balances, record, clock);
  }

  async execute(input: RenewDepositInput): Promise<Result<DepositLifecycleOutput, AppError>> {
    const key = depositEventKey.terminal(input.accountId);
    const existing = await this.events.findByIdempotencyKey(input.userId, key);
    if (existing) return DepositLifecycle.replay(existing, "RENEWED");

    const loaded = await this.load(input.userId, input.accountId);
    if (!loaded.ok) return loaded;
    const { chart, account, deposit } = loaded.value;
    if (!(deposit instanceof FixedDeposit)) return Err(new ValidationError("Only a fixed deposit can be renewed."));
    const maturesOn = deposit.terms.maturesOn;
    const on = input.renewedOn ?? maturesOn;
    if (on.isBefore(maturesOn)) {
      return Err(new ValidationError(`It matures on ${maturesOn.toISO()}; renew on or after that.`, { renewedOn: ["Before maturity"] }));
    }
    if (!input.newMaturesOn.isAfter(on)) {
      return Err(new ValidationError("The new deposit must mature after it opens.", { newMaturesOn: ["Must be after the renewal date"] }));
    }
    if (input.rate.isNegative) return Err(new ValidationError("Enter a rate of zero or more.", { rate: ["Negative"] }));

    const proceeds = deposit.prematureClosure(maturesOn).proceeds;
    const principal = deposit.terms.principal;
    const newPrincipal = input.rollover === "PRINCIPAL_AND_INTEREST" ? proceeds : (principal.isLessThan(proceeds) ? principal : proceeds);
    const interestOut = proceeds.minus(newPrincipal);
    const outs: { accountId: AccountId; amount: Money; narration: string }[] = [];
    if (interestOut.isPositive) {
      if (!input.interestAccountId) {
        return Err(new ValidationError("Choose where the interest goes.", { interestAccountId: ["Required"] }));
      }
      const destination = DepositLifecycle.checkDestination(chart, account, input.interestAccountId, "interestAccountId");
      if (!destination.ok) return destination;
      outs.push({ accountId: destination.value.id, amount: interestOut, narration: `${account.displayName} — interest paid out on renewal` });
    }

    // D1: open the new FD first — an account and terms, no money. A retry after a
    // failed batch reuses that account instead of opening a second one.
    const newName = input.name?.trim() || `${account.displayName} (renewed ${on.toISO()})`;
    const target = await this.renewalTarget(input.userId, chart, account);
    const opened = await this.open.openUnfunded({
      userId: input.userId,
      name: newName,
      kind: "FIXED_DEPOSIT",
      institution: account.institution,
      currency: account.currency,
      openedOn: on,
      principal: newPrincipal,
      maturesOn: input.newMaturesOn,
      rate: input.rate,
      accrualBasis: deposit.terms.interestType,
      compounding: deposit.terms.compounding,
      payout: deposit.terms.payout,
      prematurePenalty: deposit.terms.prematureWithdrawalPenalty,
      // Funded by a transfer in the batch below, never an opening balance.
      fundedFromAccountId: account.id,
    }, target);
    if (!opened.ok) return opened;
    const newAccountId = opened.value.accountId;
    if (!target) {
      // R1: remember exactly which account this renewal opened, so a retry after a
      // failed batch reuses it and never an unrelated FD that shares the name.
      try {
        await this.events.append(input.userId, {
          accountId: account.id, kind: "RENEWAL_PENDING", effectiveOn: on, instalmentNo: null, amount: null,
          transactionId: null, interestTransactionId: null, renewedToAccountId: newAccountId, details: {},
          idempotencyKey: depositEventKey.renewalTarget(account.id),
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        return Err(new ValidationError("This renewal is already in progress — refresh to see it."));
      }
    }

    // One batch: exit legs + the funding transfer into the new FD + the RENEWED event.
    outs.push({ accountId: newAccountId, amount: newPrincipal, narration: `Opened ${newName} (renewal)` });
    const built = await this.exitLegs({ userId: input.userId, chart, account, deposited: principal, proceeds, on, key, label: "at maturity (renewed)", outs });
    if (!built.ok) return built;
    const posted = await this.post(input.userId, built.value.legs, (ids) => ({
      accountId: account.id, kind: "RENEWED", effectiveOn: on, instalmentNo: null, amount: proceeds,
      ...DepositLifecycle.links(ids),
      renewedToAccountId: newAccountId,
      details: { rollover: input.rollover, newRate: input.rate.toString(), newPrincipal: newPrincipal.toDecimalString(), newMaturesOn: input.newMaturesOn.toISO() },
      idempotencyKey: key,
    }));
    if (!posted.ok) return posted;
    return Ok({ eventId: posted.value.eventId, proceeds, interest: built.value.interest, transactionIds: DepositLifecycle.allIds(posted.value.ids), replayed: posted.value.replayed, renewedToAccountId: newAccountId });
  }

  /**
   * R1 (slice 2b): the account a previous, failed attempt at this renewal opened,
   * read from the RENEWAL_PENDING marker on the old FD — never matched by name.
   * Reused only while it is still live, open, empty and not linked by a RENEWED
   * event; otherwise null and a fresh account is opened.
   */
  private async renewalTarget(userId: UserId, chart: readonly Account[], from: Account): Promise<AccountId | null> {
    const marker = await this.events.findByIdempotencyKey(userId, depositEventKey.renewalTarget(from.id));
    const pending = marker?.kind === "RENEWAL_PENDING" ? marker.renewedToAccountId : null;
    if (!pending) return null;
    const candidate = chart.find((account) => account.id.equals(pending));
    if (!candidate || !candidate.acceptsPostings) return null;
    const linked = (await this.events.listEvents(userId)).some(
      (event) => event.kind === "RENEWED" && event.renewedToAccountId?.equals(pending),
    );
    if (linked) return null;
    const balance = await this.balances.balanceOf(userId, candidate.id, CalendarDate.parse(this.clock.today()));
    return balance.isZero ? candidate.id : null;
  }
}


/** Pays one RD instalment: a transfer from an account into the RD. */
export class PayRdInstalment extends DepositLifecycle implements UseCase<RdInstalmentInput & { fromAccountId: AccountId; paidOn?: CalendarDate }, DepositLifecycleOutput> {
  async execute(input: RdInstalmentInput & { fromAccountId: AccountId; paidOn?: CalendarDate }): Promise<Result<DepositLifecycleOutput, AppError>> {
    const key = depositEventKey.instalment(input.accountId, input.instalmentNo);
    const existing = await this.events.findByIdempotencyKey(input.userId, key);
    if (existing) {
      if (existing.kind === "INSTALMENT_MISSED") {
        return Err(new ValidationError(`Instalment ${input.instalmentNo} is marked missed.`, { instalmentNo: ["Marked missed"] }));
      }
      return DepositLifecycle.replay(existing, "INSTALMENT_PAID");
    }
    const loaded = await this.loadRd(input);
    if (!loaded.ok) return loaded;
    const { chart, account, deposit } = loaded.value;
    const source = DepositLifecycle.checkDestination(chart, account, input.fromAccountId, "fromAccountId");
    if (!source.ok) return source;
    const today = CalendarDate.parse(this.clock.today());
    const paidOn = input.paidOn ?? CalendarDate.min(deposit.instalmentDueOn(input.instalmentNo), today);
    if (paidOn.isAfter(today) || paidOn.isBefore(deposit.terms.openedOn)) {
      return Err(new ValidationError("Payment date must be between opening and today.", { paidOn: ["Choose a date between opening and today"] }));
    }
    const amount = deposit.terms.instalment;
    const leg: ExitLeg = {
      role: "OUT",
      input: {
        userId: input.userId, fromAccountId: source.value.id, toAccountId: account.id, amount, postedOn: paidOn,
        narration: `${account.displayName} — instalment ${input.instalmentNo}/${deposit.terms.months}`,
        reference: key, fingerprint: await this.paidFingerprint(input.userId, key),
      },
    };
    const posted = await this.post(input.userId, [leg], (ids) => ({
      accountId: account.id, kind: "INSTALMENT_PAID", effectiveOn: paidOn, instalmentNo: input.instalmentNo, amount,
      transactionId: ids.get("OUT") ?? null, interestTransactionId: null, renewedToAccountId: null, details: {}, idempotencyKey: key,
    }));
    if (!posted.ok) return posted;
    return Ok({ eventId: posted.value.eventId, proceeds: amount, interest: null, transactionIds: DepositLifecycle.allIds(posted.value.ids), replayed: posted.value.replayed });
  }
}

/** Records that an RD instalment was not paid. Moves no money; the RD's value excludes it. */
export class MarkRdInstalmentMissed extends DepositLifecycle implements UseCase<RdInstalmentInput, DepositLifecycleOutput> {
  async execute(input: RdInstalmentInput): Promise<Result<DepositLifecycleOutput, AppError>> {
    const key = depositEventKey.instalment(input.accountId, input.instalmentNo);
    const existing = await this.events.findByIdempotencyKey(input.userId, key);
    if (existing) {
      if (existing.kind === "INSTALMENT_PAID") {
        return Err(new ValidationError(`Instalment ${input.instalmentNo} is already paid.`, { instalmentNo: ["Already paid"] }));
      }
      return DepositLifecycle.replay(existing, "INSTALMENT_MISSED");
    }
    const loaded = await this.loadRd(input);
    if (!loaded.ok) return loaded;
    const { account, deposit } = loaded.value;
    const dueOn = deposit.instalmentDueOn(input.instalmentNo);
    if (dueOn.isAfter(CalendarDate.parse(this.clock.today()))) {
      return Err(new ValidationError(`Instalment ${input.instalmentNo} is not due until ${dueOn.toISO()}.`, { instalmentNo: ["Not yet due"] }));
    }
    try {
      const event = await this.events.append(input.userId, {
        accountId: account.id, kind: "INSTALMENT_MISSED", effectiveOn: deposit.instalmentDueOn(input.instalmentNo),
        instalmentNo: input.instalmentNo, amount: null, transactionId: null, interestTransactionId: null,
        renewedToAccountId: null, details: {}, idempotencyKey: key,
      });
      return Ok({ eventId: event.id, proceeds: null, interest: null, transactionIds: [], replayed: false });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const raced = await this.raced(input.userId, key);
      if (!raced.ok) return raced;
      if (raced.value.kind !== "INSTALMENT_MISSED") {
        return Err(new ValidationError(`Instalment ${input.instalmentNo} is already paid.`, { instalmentNo: ["Already paid"] }));
      }
      return Ok({ eventId: raced.value.id, proceeds: null, interest: null, transactionIds: [], replayed: true });
    }
  }
}

/* ═══ Slice 2b: bulk instalments, remove a record, edit a deposit ═══ */

export interface PayRdInstalmentsInput {
  userId: UserId;
  accountId: AccountId;
  fromAccountId: AccountId;
  /** Each instalment with the date it was paid (defaults to its due date). */
  instalments: readonly { instalmentNo: number; paidOn?: CalendarDate }[];
}

/**
 * Records many RD instalments in ONE atomic batch (allOrNothing): one transfer
 * and one INSTALMENT_PAID event per instalment, committed together. Instalments
 * already recorded as paid are skipped (replayed); a missed one refuses the lot.
 */
export class PayRdInstalments extends DepositLifecycle implements UseCase<PayRdInstalmentsInput, { paid: number; skipped: number; transactionIds: readonly string[] }> {
  async execute(input: PayRdInstalmentsInput): Promise<Result<{ paid: number; skipped: number; transactionIds: readonly string[] }, AppError>> {
    const numbers = [...new Set(input.instalments.map((i) => i.instalmentNo))];
    if (numbers.length === 0) return Err(new ValidationError("Tick at least one instalment."));
    if (numbers.length !== input.instalments.length) return Err(new ValidationError("Each instalment can be listed once."));
    const first = await this.loadRd({ userId: input.userId, accountId: input.accountId, instalmentNo: Math.min(...numbers) });
    if (!first.ok) return first;
    const { chart, account, deposit } = first.value;
    const source = DepositLifecycle.checkDestination(chart, account, input.fromAccountId, "fromAccountId");
    if (!source.ok) return source;
    const today = CalendarDate.parse(this.clock.today());
    const legs: ExitLeg[] = [];
    const plan: { n: number; paidOn: CalendarDate; key: string }[] = [];
    let skipped = 0;
    for (const item of [...input.instalments].sort((a, b) => a.instalmentNo - b.instalmentNo)) {
      const n = item.instalmentNo;
      if (!Number.isInteger(n) || n < 1 || n > deposit.terms.months) {
        return Err(new ValidationError(`This RD has instalments 1 to ${deposit.terms.months}.`, { instalmentNo: ["Out of range"] }));
      }
      const key = depositEventKey.instalment(input.accountId, n);
      const existing = await this.events.findByIdempotencyKey(input.userId, key);
      if (existing?.kind === "INSTALMENT_MISSED") return Err(new ValidationError(`Instalment ${n} is marked missed — remove the mark first.`));
      if (existing) {
        skipped += 1;
        continue;
      }
      const paidOn = item.paidOn ?? CalendarDate.min(deposit.instalmentDueOn(n), today);
      if (paidOn.isAfter(today) || paidOn.isBefore(deposit.terms.openedOn)) return Err(new ValidationError(`Instalment ${n}: payment date must be between opening and today.`, { paidOn: ["Choose a date between opening and today"] }));
      plan.push({ n, paidOn, key });
      legs.push({
        role: "OUT",
        input: {
          userId: input.userId, fromAccountId: source.value.id, toAccountId: account.id, amount: deposit.terms.instalment, postedOn: paidOn,
          narration: `${account.displayName} — instalment ${n}/${deposit.terms.months}`,
          reference: key, fingerprint: await this.paidFingerprint(input.userId, key),
        },
      });
    }
    if (legs.length === 0) return Ok({ paid: 0, skipped, transactionIds: [] });
    try {
      const { results } = await this.record.executeMany(input.userId, legs.map((leg) => leg.input), this.clock.now(), {
        allOrNothing: true,
        depositEvents: (ids) =>
          plan.map((item, index) => ({
            accountId: account.id, kind: "INSTALMENT_PAID" as const, effectiveOn: item.paidOn, instalmentNo: item.n,
            amount: deposit.terms.instalment, transactionId: ids[index] || null, interestTransactionId: null,
            renewedToAccountId: null, details: { bulk: "true" }, idempotencyKey: item.key,
          })),
      });
      for (const result of results) if (!result.ok) return result;
      return Ok({ paid: plan.length, skipped, transactionIds: results.map((r) => (r.ok ? r.value.transactionId.value : "")) });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return Err(new ValidationError("Already recorded — another submit saved these a moment ago. Refresh to see them."));
    }
  }
}

/**
 * Removes one RD instalment record (slice 2b). A PAID record's transfer is
 * reversed with a mirror entry (the ledger is never edited) and its event is
 * tombstoned; a MISSED mark is tombstoned. Refused once the RD has ended.
 */
export class RemoveRdInstalmentRecord extends DepositLifecycle implements UseCase<RdInstalmentInput, { removed: "INSTALMENT_PAID" | "INSTALMENT_MISSED" }> {
  constructor(
    accounts: AccountRepository,
    deposits: DepositStore,
    events: DepositEventStore,
    balances: BalanceSource,
    record: RecordTransaction,
    clock: Clock,
    private readonly reverse: ReverseTransaction,
  ) {
    super(accounts, deposits, events, balances, record, clock);
  }

  async execute(input: RdInstalmentInput): Promise<Result<{ removed: "INSTALMENT_PAID" | "INSTALMENT_MISSED" }, AppError>> {
    const loaded = await this.loadRd(input);
    if (!loaded.ok) return loaded;
    const key = depositEventKey.instalment(input.accountId, input.instalmentNo);
    const existing = await this.events.findByIdempotencyKey(input.userId, key);
    if (!existing || (existing.kind !== "INSTALMENT_PAID" && existing.kind !== "INSTALMENT_MISSED")) {
      return Err(new ValidationError(`Instalment ${input.instalmentNo} has no record to remove.`));
    }
    if (existing.kind === "INSTALMENT_PAID" && existing.transactionId) {
      const reversed = await this.reverse.execute({
        userId: input.userId,
        transactionId: TransactionId.from(existing.transactionId),
        narration: `${loaded.value.account.displayName} — instalment ${input.instalmentNo} record removed`,
        // One transaction (slice 2b repair): reversal and record removal commit together.
        tombstoneDepositEventId: existing.id,
      });
      if (reversed.ok) return Ok({ removed: existing.kind });
      /*
       * Paid by a transfer synced from Wallet: the transfer is locked (RULES §11.5),
       * and dropping only the record would leave the RD ledger and its instalment
       * schedule disagreeing (a re-payment would then count the money twice). Refuse.
       */
      if (reversed.error instanceof SourceOwnedTransactionError) {
        return Err(new SourceOwnedTransactionError(
          reversed.error.transactionIds,
          `Instalment ${input.instalmentNo} was paid by a transfer synced from Wallet. Synced records are locked in Kosh, so this payment record stays. Nothing was changed.`,
        ));
      }
      return reversed;
    }
    await this.events.tombstone(input.userId, existing.id);
    return Ok({ removed: existing.kind });
  }
}

export interface EditDepositInput {
  userId: UserId;
  accountId: AccountId;
  name?: string;
  institution?: string | null;
  rate?: Rate;
  /** FD only. */
  maturesOn?: CalendarDate;
  /** RD only. */
  months?: number;
  /** RD only. */
  autoDebit?: boolean;
}

/**
 * Safe edits to a deposit (slice 2b): name and institution on the account; rate,
 * FD maturity, RD tenure and auto-debit on the terms. Nothing posted is touched.
 * Principal, instalment and opening date are not editable — they define money
 * already in the ledger; delete and re-add instead.
 */
export class EditDeposit implements UseCase<EditDepositInput, { name: string }> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly deposits: DepositStore,
    private readonly events: DepositEventStore,
  ) {}

  async execute(input: EditDepositInput): Promise<Result<{ name: string }, AppError>> {
    const account = await this.accounts.findById(input.userId, input.accountId);
    if (!account) return Err(new NotFoundError("Deposit", input.accountId.value));
    const deposit = await this.deposits.loadDeposit(input.userId, account);
    if (!deposit) return Err(new NotFoundError("Deposit", input.accountId.value));
    const events = await this.events.listEvents(input.userId, input.accountId);
    const termsChange = input.rate !== undefined || input.maturesOn !== undefined || input.months !== undefined || input.autoDebit !== undefined;
    if (termsChange && events.some((event) => TERMINAL_KINDS.includes(event.kind))) {
      return Err(new ValidationError("This deposit has ended, so its terms can no longer change. You can still rename it."));
    }
    if (input.rate && input.rate.isNegative) return Err(new ValidationError("Enter a rate of zero or more.", { rate: ["Negative"] }));
    if (input.maturesOn !== undefined) {
      if (!(deposit instanceof FixedDeposit)) return Err(new ValidationError("Only a fixed deposit has an editable maturity date."));
      if (!input.maturesOn.isAfter(deposit.terms.openedOn)) {
        return Err(new ValidationError("The maturity date must be after the deposit opened.", { maturesOn: ["Must be after opening"] }));
      }
    }
    if (input.months !== undefined || input.autoDebit !== undefined) {
      if (!(deposit instanceof RecurringDeposit)) return Err(new ValidationError("Tenure in months and auto-debit apply to a recurring deposit only."));
    }
    if (input.months !== undefined) {
      if (!Number.isInteger(input.months) || input.months < 1 || input.months > 120) {
        return Err(new ValidationError("Enter 1 to 120 months.", { months: ["Out of range"] }));
      }
      const highest = Math.max(0, ...events.map((event) => event.instalmentNo ?? 0));
      if (input.months < highest) {
        return Err(new ValidationError(`Instalment ${highest} is already recorded, so the tenure cannot be shorter than ${highest} months. Remove those records first.`, { months: ["Below recorded instalments"] }));
      }
    }

    let next = account;
    try {
      if (input.name !== undefined && input.name.trim() !== account.name) next = next.rename(input.name);
      if (input.institution !== undefined) next = next.updateDetails({ institution: input.institution });
    } catch (error) {
      return Err(new ValidationError(error instanceof Error ? error.message : "Check the name.", { name: ["Required"] }));
    }
    if (next !== account) await this.accounts.save(next);
    if (termsChange) {
      await this.deposits.updateTerms(input.userId, input.accountId, {
        rate: input.rate,
        maturesOn: input.maturesOn,
        months: input.months === undefined ? undefined : Months(input.months),
        autoDebit: input.autoDebit,
      });
    }
    return Ok({ name: next.displayName });
  }
}

/* ═══ Loans ═══════════════════════════════════════════════════════════ */

export interface OpenLoanInput {
  userId: UserId;
  name: string;
  kind: LoanKind;
  institution?: string | null;
  principal: Money;
  annualRate: Rate;
  periods: number;
  frequency?: PaymentFrequency;
  disbursedOn: CalendarDate;
  firstPaymentOn?: CalendarDate;
  accrualBasis?: "REDUCING_BALANCE" | "FLAT";
  prepaymentPenalty?: Percentage;
  /** Where the borrowed money landed, when it was a cash disbursement. */
  disbursedToAccountId?: AccountId;
}

/**
 * Opens a loan.
 *
 * The disbursement is the interesting half. A loan that put cash in a bank account
 * is a transfer *from* the loan account, which raises the liability and the asset
 * together — net worth is unchanged, which is correct: borrowing does not make
 * anyone richer. A loan taken to buy something directly (a car, a house) has no
 * cash leg, and its opening balance is booked against equity instead.
 */
export class OpenLoan implements UseCase<OpenLoanInput, { accountId: AccountId; code: string; instalment: Money }> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly openAccount: OpenAccount,
    private readonly loans: LoanStore,
    private readonly record: RecordTransaction,
  ) {}

  async execute(
    input: OpenLoanInput,
  ): Promise<Result<{ accountId: AccountId; code: string; instalment: Money }, AppError>> {
    const opened = await this.openAccount.execute({
      userId: input.userId,
      name: input.name,
      type: "LIABILITY",
      subtype: input.kind === "HOME" ? "MORTGAGE" : "LOAN",
      institution: input.institution,
      currency: input.principal.currency,
      openingBalance: input.disbursedToAccountId ? null : input.principal,
      openingBalanceOn: input.disbursedOn,
    });
    if (!opened.ok) return opened;

    await this.loans.saveLoanTerms(input.userId, {
      accountId: opened.value.accountId,
      kind: input.kind,
      principal: input.principal,
      annualRate: input.annualRate,
      periods: Count(input.periods),
      frequency: input.frequency ?? "MONTHLY",
      disbursedOn: input.disbursedOn,
      firstPaymentOn: input.firstPaymentOn,
      accrualBasis: input.accrualBasis ?? "REDUCING_BALANCE",
      prepaymentPenalty: input.prepaymentPenalty,
    });

    if (input.disbursedToAccountId) {
      const disbursed = await this.record.execute({
        userId: input.userId,
        fromAccountId: opened.value.accountId,
        toAccountId: input.disbursedToAccountId,
        amount: input.principal,
        postedOn: input.disbursedOn,
        narration: `${input.name} disbursed`,
      });
      if (!disbursed.ok) return disbursed;
    }

    const account = await this.accounts.findById(input.userId, opened.value.accountId);
    const loan = account
      ? loanFor(account, {
          accountId: opened.value.accountId,
          kind: input.kind,
          principal: input.principal,
          annualRate: input.annualRate,
          periods: Count(input.periods),
          frequency: input.frequency ?? "MONTHLY",
          disbursedOn: input.disbursedOn,
          firstPaymentOn: input.firstPaymentOn ?? null,
          interestType: input.accrualBasis ?? "REDUCING_BALANCE",
          prepaymentPenalty: input.prepaymentPenalty ?? null,
        })
      : null;

    return Ok({
      accountId: opened.value.accountId,
      code: opened.value.code,
      instalment: loan?.instalment() ?? Money.zero(input.principal.currency),
    });
  }
}

export interface LoanSummary {
  readonly loan: Loan;
  readonly instalment: Money;
  /** From the schedule — what the terms say is left. */
  readonly scheduledOutstanding: Money;
  /** From the journal — what has actually been posted. */
  readonly bookedOutstanding: Money;
  readonly totalInterest: Money;
  readonly effectiveRate: Rate;
  readonly closesOn: CalendarDate | null;
}

/** Every loan, with both the scheduled and the recorded balance. */
export class ListLoans implements UseCase<{ userId: UserId; asOf: CalendarDate }, { loans: readonly LoanSummary[] }> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly loans: LoanStore,
    private readonly balances: BalanceSource,
  ) {}

  async execute(
    input: { userId: UserId; asOf: CalendarDate },
  ): Promise<Result<{ loans: readonly LoanSummary[] }, AppError>> {
    const accounts = await this.accounts.list(input.userId, { includeClosed: false });
    const products = await this.loans.loadLoans(input.userId, accounts);

    const summaries = await Promise.all(
      products.map(async (loan) => {
        const schedule = loan.schedule();
        return {
          loan,
          instalment: loan.instalment(),
          scheduledOutstanding: loan.outstandingOn(input.asOf),
          bookedOutstanding: await this.balances.balanceOf(input.userId, loan.id, input.asOf),
          totalInterest: schedule.totalInterest,
          effectiveRate: loan.effectiveAnnualRate(),
          closesOn: schedule.closedOn,
        };
      }),
    );

    return Ok({ loans: summaries });
  }
}

export interface RecordInstalmentInput {
  userId: UserId;
  loanAccountId: AccountId;
  fromAccountId: AccountId;
  /** Which scheduled period this payment settles. */
  period: number;
  paidOn?: CalendarDate;
}

export interface RecordInstalmentOutput {
  principal: Money;
  interest: Money;
  total: Money;
  transactionIds: readonly string[];
}

/**
 * Records one EMI: a principal transfer and an interest charge.
 *
 * The split comes from the schedule, not from the user, and that is the point — an
 * EMI is a single debit on a bank statement whose composition changes every month,
 * and asking a person to type "₹35,416.67 interest, ₹7,974.49 principal" is asking
 * them to do the amortisation by hand.
 */
export class RecordLoanInstalment implements UseCase<RecordInstalmentInput, RecordInstalmentOutput> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly loans: LoanStore,
    private readonly record: RecordTransaction,
  ) {}

  async execute(input: RecordInstalmentInput): Promise<Result<RecordInstalmentOutput, AppError>> {
    const accounts = await this.accounts.list(input.userId, { includeClosed: true });
    const account = accounts.find((candidate) => candidate.id.equals(input.loanAccountId));
    if (!account) return Err(new NotFoundError("Loan", input.loanAccountId.value));

    const loans = await this.loans.loadLoans(input.userId, accounts);
    const loan = loans.find((candidate) => candidate.id.equals(input.loanAccountId));
    if (!loan) return Err(new ValidationError(`${account.displayName} has no loan terms.`));

    const row = loan.schedule().rows.find((candidate) => candidate.period === input.period && candidate.kind === "INSTALMENT");
    if (!row) {
      return Err(
        new ValidationError(
          `This loan has no period ${input.period} — it runs for ${loan.terms.periods}.`,
        ),
      );
    }

    const interestAccount = accounts.find(
      (candidate) => candidate.code.toString() === "Expenses:Fees:Interest",
    );
    if (!interestAccount) {
      return Err(new NotFoundError('System account "Expenses:Fees:Interest"'));
    }

    const paidOn = input.paidOn ?? row.on;
    const reference = `EMI ${input.period}/${loan.terms.periods}`;
    // Both legs commit together, and each carries a fingerprint keyed on the loan
    // and period, so a second submit of the same EMI (double click, retry, two
    // tabs) is refused by the journal instead of booking the instalment twice.
    const key = `emi:${input.loanAccountId.value}:${input.period}`;
    const legs: RecordTransactionInput[] = [];
    if (row.principal.isPositive) {
      legs.push({
        userId: input.userId,
        fromAccountId: input.fromAccountId,
        toAccountId: input.loanAccountId,
        amount: row.principal,
        postedOn: paidOn,
        narration: `${account.displayName} — principal, ${reference}`,
        reference,
        fingerprint: `${key}:principal`,
      });
    }
    if (row.interest.isPositive) {
      legs.push({
        userId: input.userId,
        fromAccountId: input.fromAccountId,
        toAccountId: interestAccount.id,
        amount: row.interest,
        postedOn: paidOn,
        narration: `${account.displayName} — interest, ${reference}`,
        reference,
        fingerprint: `${key}:interest`,
        chargeDeductibility: loan.kind === "HOME" || loan.kind === "EDUCATION" ? "DEDUCTIBLE" : "NOT_DEDUCTIBLE",
      });
    }

    const transactionIds: string[] = [];
    try {
      const { results } = await this.record.executeMany(input.userId, legs, new Date(), { allOrNothing: true });
      for (const result of results) {
        if (!result.ok) return result;
        transactionIds.push(result.value.transactionId.value);
      }
    } catch (error) {
      if (isUniqueViolation(error)) {
        return Err(new ValidationError(`${reference} is already recorded for ${account.displayName}.`));
      }
      throw error;
    }

    return Ok({
      principal: row.principal,
      interest: row.interest,
      total: row.instalment,
      transactionIds,
    });
  }
}

/** Records a lump-sum prepayment, and re-derives the schedule from it. */
export class RecordPrepayment
  implements UseCase<
    {
      userId: UserId;
      loanAccountId: AccountId;
      fromAccountId: AccountId;
      amount: Money;
      paidOn: CalendarDate;
      reduces: "TERM" | "INSTALMENT";
    },
    { closesOn: CalendarDate | null; interestSaved: Money }
  >
{
  constructor(
    private readonly accounts: AccountRepository,
    private readonly loans: LoanStore,
    private readonly record: RecordTransaction,
  ) {}

  async execute(input: {
    userId: UserId;
    loanAccountId: AccountId;
    fromAccountId: AccountId;
    amount: Money;
    paidOn: CalendarDate;
    reduces: "TERM" | "INSTALMENT";
  }) {
    const accounts = await this.accounts.list(input.userId, { includeClosed: true });
    const account = accounts.find((candidate) => candidate.id.equals(input.loanAccountId));
    if (!account) return Err(new NotFoundError("Loan", input.loanAccountId.value));

    const before = (await this.loans.loadLoans(input.userId, accounts)).find((candidate) =>
      candidate.id.equals(input.loanAccountId),
    );
    if (!before) return Err(new ValidationError(`${account.displayName} has no loan terms.`));

    if (!input.amount.isPositive) {
      return Err(new ValidationError("A prepayment must be more than zero."));
    }
    const outstanding = before.outstandingOn(input.paidOn);
    if (input.amount.isGreaterThan(outstanding)) {
      return Err(
        new ValidationError(
          `${rupee(input.amount)} is more than the ${rupee(outstanding)} outstanding on ${input.paidOn.toISO()}.`,
        ),
      );
    }

    // The payment is posted first: the schedule is only re-derived once the
    // money has actually moved. Saving the prepayment first left a shortened
    // schedule behind whenever the ledger refused the payment.
    const paid = await this.record.execute({
      userId: input.userId,
      fromAccountId: input.fromAccountId,
      toAccountId: input.loanAccountId,
      amount: input.amount,
      postedOn: input.paidOn,
      narration: `${account.displayName} — prepayment`,
    });
    if (!paid.ok) return paid;

    await this.loans.savePrepayment(input.userId, input.loanAccountId, {
      paidOn: input.paidOn,
      amount: input.amount,
      reduces: input.reduces,
    });

    const after = (await this.loans.loadLoans(input.userId, accounts)).find((candidate) =>
      candidate.id.equals(input.loanAccountId),
    );
    const scheduleAfter = after?.schedule();

    return Ok({
      closesOn: scheduleAfter?.closedOn ?? null,
      interestSaved: before.schedule().totalInterest.minus(scheduleAfter?.totalInterest ?? Money.zero(account.currency)),
    });
  }
}

/**
 * Avalanche versus snowball across every debt the user has.
 *
 * Cards are included alongside loans, because a 42% card and a 16% personal loan
 * are the same decision and a comparison that covered only loans would recommend
 * paying the cheaper debt first.
 */
export class ComparePayoff
  implements UseCase<
    { userId: UserId; monthlyBudget: Money; asOf: CalendarDate },
    ReturnType<typeof comparePayoffStrategies>
  >
{
  constructor(
    private readonly accounts: AccountRepository,
    private readonly loans: LoanStore,
    private readonly balances: BalanceSource,
  ) {}

  async execute(input: { userId: UserId; monthlyBudget: Money; asOf: CalendarDate }) {
    const accounts = await this.accounts.list(input.userId, { includeClosed: false });
    const loanProducts = await this.loans.loadLoans(input.userId, accounts);

    const debts: PayoffDebt[] = [];
    for (const loan of loanProducts) {
      const balance = await this.balances.balanceOf(input.userId, loan.id, input.asOf);
      if (!balance.isPositive) continue;
      debts.push({
        id: loan.id.value,
        label: loan.displayName,
        balance,
        annualRate: loan.terms.annualRate,
        minimumPayment: loan.instalment(),
      });
    }

    if (debts.length === 0) {
      return Err(new ValidationError("There is nothing to pay off."));
    }

    try {
      return Ok(comparePayoffStrategies(debts, input.monthlyBudget));
    } catch (error) {
      return Err(new ValidationError((error as Error).message));
    }
  }
}

/* ═══ Contributions ═══════════════════════════════════════════════════ */

/* ── Slice 3: dated PPF / EPF / NPS contributions ── */

interface SchemeContext {
  readonly chart: readonly Account[];
  readonly account: Account;
  readonly kind: SchemeKind;
  readonly openedOn: CalendarDate;
  readonly npsTier?: NpsTier;
}

/**
 * Shared loading for the scheme use cases. Ledger shape (owner decision 4):
 *   paid from a tracked account → Dr scheme / Cr that account, own share only
 *   (PPF/NPS amount, EPF employee + VPF);
 *   everything else — EPF employer share, unfunded money, opening balances →
 *   Dr scheme / Cr `Equity:Opening Balances`. Never income; the employer share
 *   never touches a user account.
 * Every write is one database transaction (allOrNothing + rows in saveBatch).
 */
abstract class SchemeUseCase {
  constructor(
    protected readonly accounts: AccountRepository,
    protected readonly deposits: DepositStore,
    protected readonly scheme: SchemeContributionStore,
    protected readonly journal: TransactionRepository,
    protected readonly record: RecordTransaction,
    protected readonly clock: Clock,
  ) {}

  protected today(): CalendarDate {
    return CalendarDate.parse(this.clock.today());
  }

  protected async load(userId: UserId, accountId: AccountId): Promise<Result<SchemeContext, AppError>> {
    const chart = await this.accounts.list(userId, { includeClosed: true });
    const account = chart.find((candidate) => candidate.id.equals(accountId));
    if (!account) return Err(new NotFoundError("Deposit", accountId.value));
    const deposit = await this.deposits.loadDeposit(userId, account);
    if (deposit instanceof PublicProvidentFund || deposit instanceof EmployeeProvidentFund) {
      return Ok({ chart, account, kind: deposit.kind, openedOn: deposit.terms.openedOn });
    }
    if (deposit instanceof NationalPensionSystem) {
      return Ok({ chart, account, kind: "NPS", openedOn: deposit.terms.openedOn, npsTier: deposit.terms.tier });
    }
    return Err(new ValidationError(`${account.displayName} is not a PPF, EPF or NPS account.`));
  }

  /** Mirror entries for a stored row's live transactions (never an edit in place). */
  protected async reversalsFor(userId: UserId, row: SchemeRow, narration: string): Promise<Result<Transaction[], AppError>> {
    const today = this.today();
    const out: Transaction[] = [];
    for (const id of [row.transactionId, row.equityTransactionId]) {
      if (!id) continue;
      const original = await this.journal.findById(userId, TransactionId.from(id));
      if (!original) return Err(new NotFoundError("Transaction", id));
      if (await this.journal.hasReversal(userId, original.id)) continue;
      out.push(original.reverse({ reversedOn: original.txnDate.isAfter(today) ? today : original.txnDate, description: narration }));
    }
    return Ok(out);
  }
}

export interface RecordSchemeContributionsInput {
  userId: UserId;
  accountId: AccountId;
  drafts: readonly SchemeDraft[];
  /** The tracked account that paid the user's own share. Null: not paid from a tracked account. */
  fromAccountId?: AccountId | null;
  source?: SchemeRowSource;
  /** One per form submission; a re-submit with the same key saves nothing twice. */
  requestKey: string;
  /** Edit: this stored row is reversed and tombstoned in the same transaction. */
  replaceRowId?: string;
}

export interface RecordSchemeContributionsOutput {
  readonly saved: number;
  readonly warnings: readonly string[];
  readonly transactionIds: readonly string[];
}

/**
 * Records one or many contributions (add money, SIP confirm/edit, backfill, CSV,
 * opening balance, EPF passbook year) as ONE atomic batch: every leg and every
 * row commit together or not at all.
 */
export class RecordSchemeContributions extends SchemeUseCase implements UseCase<RecordSchemeContributionsInput, RecordSchemeContributionsOutput> {
  async execute(input: RecordSchemeContributionsInput): Promise<Result<RecordSchemeContributionsOutput, AppError>> {
    // Phase 2: actual interest is never a contribution — it has its own use case.
    if (input.drafts.some((draft) => draft.kind === "INTEREST_CREDIT")) {
      return Err(new ValidationError("Interest is recorded with Record actual interest, not as a contribution."));
    }
    const loaded = await this.load(input.userId, input.accountId);
    if (!loaded.ok) return loaded;
    const ctx = loaded.value;
    const today = this.today();
    const { rows } = await this.scheme.schemeRows(input.userId, ctx.account.id.value, ctx.kind, today);

    let replaced: SchemeRow | null = null;
    if (input.replaceRowId) {
      const found = await this.scheme.findSchemeRow(input.userId, input.replaceRowId);
      if (!found || found.accountId !== ctx.account.id.value) return Err(new NotFoundError("Contribution", input.replaceRowId));
      if (found.id?.startsWith(LEGACY_ROW_PREFIX) || found.kind === "SIP_SKIP" || found.kind === "INTEREST_CREDIT") {
        return Err(new ValidationError("This entry cannot be edited — remove it and add it again."));
      }
      replaced = found;
    }
    const confirming = new Set(input.drafts.flatMap((draft) => (draft.sipDueOn ? [draft.sipDueOn.toISO()] : [])));
    const existing = rows.filter((row) => row.id !== input.replaceRowId && !(row.derived && row.sipDueOn && confirming.has(row.sipDueOn.toISO())));
    const outcome = validateDrafts(input.drafts, { kind: ctx.kind, today, openedOn: ctx.openedOn, npsTier: ctx.npsTier, existing });
    if (outcome.errors.length > 0) return Err(new ValidationError(outcome.errors.join(" "), { drafts: [...outcome.errors] }));

    let source: Account | null = null;
    if (input.fromAccountId) {
      const found = ctx.chart.find((candidate) => candidate.id.equals(input.fromAccountId!));
      if (!found) return Err(new NotFoundError("Paid-from account", input.fromAccountId.value));
      if (found.id.equals(ctx.account.id)) return Err(new ValidationError("Pick a different account to pay from.", { fromAccountId: ["Must differ from the scheme"] }));
      if (!found.acceptsPostings) return Err(new ValidationError(`${found.displayName} is closed.`, { fromAccountId: ["Account is closed"] }));
      if (found.currency.code !== ctx.account.currency.code) return Err(new ValidationError(`${found.displayName} is not in ${ctx.account.currency.code}.`));
      source = found;
    }
    const equity = ctx.chart.find((candidate) => candidate.code.toString() === SystemAccountCodes.openingBalances);
    if (!equity) return Err(new NotFoundError(`System account "${SystemAccountCodes.openingBalances}"`));

    const legs: RecordTransactionInput[] = [];
    const plan: { draft: SchemeDraft; key: string; ownIdx: number | null; eqIdx: number | null; total: Money }[] = [];
    input.drafts.forEach((draft, index) => {
      const key = schemeRowKey(ctx.account.id.value, draft, `${input.requestKey}:${index}`);
      const total = draftTotal(ctx.kind, draft);
      const label = draft.kind === "OPENING_BALANCE" ? "opening balance" : draft.kind === "PASSBOOK_YEAR" ? `${draftYear(draft)} passbook total` : "contribution";
      const base = { userId: input.userId, toAccountId: ctx.account.id, postedOn: draft.on, reference: key };
      let ownIdx: number | null = null;
      let eqIdx: number | null = null;
      const own = draft.kind === "OPENING_BALANCE" || !source ? Money.zero(total.currency) : ownShare(ctx.kind, draft);
      if (source && own.isPositive) {
        ownIdx = legs.length;
        legs.push({ ...base, fromAccountId: source.id, amount: own, narration: `${ctx.account.displayName} — ${label}`, fingerprint: `${key}:own` });
      }
      const rest = total.minus(own);
      if (rest.isPositive) {
        eqIdx = legs.length;
        const why = draft.kind === "OPENING_BALANCE" ? "carried in before tracking" : ctx.kind === "EPF" && source ? "employer share" : "paid outside tracked accounts";
        legs.push({ ...base, fromAccountId: equity.id, amount: rest, narration: `${ctx.account.displayName} — ${label} (${why})`, fingerprint: `${key}:equity` });
      }
      plan.push({ draft, key, ownIdx, eqIdx, total });
    });

    let reversals: Transaction[] = [];
    if (replaced) {
      const built = await this.reversalsFor(input.userId, replaced, `${ctx.account.displayName} — contribution corrected`);
      if (!built.ok) return built;
      reversals = built.value;
    }

    try {
      const { results } = await this.record.executeMany(input.userId, legs, this.clock.now(), {
        allOrNothing: true,
        prependTransactions: reversals,
        tombstoneSchemeContributionIds: replaced?.id ? [replaced.id] : [],
        schemeContributions: (ids) =>
          plan.map((item) => {
            const own = item.ownIdx === null ? null : ids[item.ownIdx] || null;
            const eq = item.eqIdx === null ? null : ids[item.eqIdx] || null;
            return {
              accountId: ctx.account.id.value,
              kind: item.draft.kind,
              on: item.draft.on,
              financialYear: draftYear(item.draft),
              amount: item.total,
              employee: item.draft.employee,
              employer: item.draft.employer,
              voluntary: item.draft.voluntary,
              npsScheme: item.draft.npsScheme,
              units: item.draft.units,
              nav: item.draft.nav,
              source: item.draft.sipDueOn ? "SIP" : input.source ?? "MANUAL",
              sipDueOn: item.draft.sipDueOn,
              transactionId: own ?? eq,
              equityTransactionId: own ? eq : null,
              fromAccountId: own ? source?.id.value ?? null : null,
              idempotencyKey: item.key,
            };
          }),
      });
      for (const result of results) if (!result.ok) return result;
      return Ok({ saved: plan.length, warnings: outcome.warnings, transactionIds: results.map((r) => (r.ok ? r.value.transactionId.value : "")) });
    } catch (error) {
      if (isUniqueViolation(error)) return Err(new ValidationError("Already recorded — this was saved a moment ago. Refresh to see it."));
      if (error instanceof AppError) return Err(error);
      throw error;
    }
  }
}

/**
 * Removes a contribution: its transactions are reversed by mirror entries and the
 * row is tombstoned, in one transaction. A removed SIP payment is marked skipped
 * so it is not assumed paid again. A skip or a legacy FY row (no money) is just
 * tombstoned; removing a skip makes that SIP date count as paid again.
 */
export class DeleteSchemeContribution extends SchemeUseCase implements UseCase<{ userId: UserId; accountId: AccountId; rowId: string }, { removed: SchemeRowKind }> {
  async execute(input: { userId: UserId; accountId: AccountId; rowId: string }): Promise<Result<{ removed: SchemeRowKind }, AppError>> {
    const loaded = await this.load(input.userId, input.accountId);
    if (!loaded.ok) return loaded;
    const ctx = loaded.value;
    const row = await this.scheme.findSchemeRow(input.userId, input.rowId);
    if (!row || row.accountId !== ctx.account.id.value) return Err(new NotFoundError("Contribution", input.rowId));
    try {
      if (!row.transactionId && !row.equityTransactionId) {
        await this.scheme.tombstoneSchemeRow(input.userId, input.rowId);
        return Ok({ removed: row.kind });
      }
      const reversals = await this.reversalsFor(input.userId, row, `${ctx.account.displayName} — ${row.kind === "INTEREST_CREDIT" ? "interest" : "contribution"} removed`);
      if (!reversals.ok) return reversals;
      const skip = row.sipDueOn && row.kind === "CONTRIBUTION" ? [skipRow(ctx, row.sipDueOn)] : [];
      await this.journal.saveBatch(input.userId, reversals.value, this.clock.now(), {
        tombstoneSchemeContributionIds: [input.rowId],
        schemeContributions: skip,
      });
      return Ok({ removed: row.kind });
    } catch (error) {
      if (isUniqueViolation(error)) return Err(new ValidationError("Already removed. Refresh to see it."));
      if (error instanceof AppError) return Err(error);
      throw error;
    }
  }
}

function skipRow(ctx: SchemeContext, dueOn: CalendarDate): NewSchemeRow {
  const zero = Money.zero(ctx.account.currency);
  return {
    accountId: ctx.account.id.value,
    kind: "SIP_SKIP",
    on: dueOn,
    financialYear: financialYearOf(dueOn),
    amount: zero,
    employee: zero,
    employer: zero,
    voluntary: zero,
    npsScheme: null,
    units: null,
    nav: null,
    source: "SIP",
    sipDueOn: dueOn,
    transactionId: null,
    equityTransactionId: null,
    fromAccountId: null,
    idempotencyKey: `scheme:${ctx.account.id.value}:SIP_SKIP:${dueOn.toISO()}`,
  };
}

export interface RecordSchemeInterestInput {
  userId: UserId;
  accountId: AccountId;
  /** FY label, e.g. `2024-25`. */
  financialYear: string;
  /** The actual interest credited for that FY (passbook figure). */
  amount: Money;
  /** One per form submission; a re-submit with the same key saves nothing twice. */
  requestKey?: string;
}

/** Request key of a manual actual-interest row (account + FY + submission). */
export const schemeInterestKey = (accountId: string, financialYear: string, requestKey: string) =>
  `scheme-int:${accountId}:${financialYear}:${requestKey}`;

/**
 * Phase 2 (deposit-wallet-sync.md): records the actual interest a PPF/EPF passbook
 * shows for a FY, as a MANUAL INTEREST_CREDIT row dated 31 Mar of that FY (or today
 * for the running FY). It replaces Kosh's estimate for that FY in the schedule;
 * Wallet and manual figures for the same FY add up.
 *
 * Ledger: income, Dr deposit / Cr `Income:Investing:Interest` — the same account
 * BookAccruedInterest and the lifecycle exits use, so the journal matches the
 * passbook. The row links that transaction; DeleteSchemeContribution reverses it.
 */
export class RecordSchemeInterest extends SchemeUseCase implements UseCase<RecordSchemeInterestInput, { transactionId: string; on: CalendarDate }> {
  async execute(input: RecordSchemeInterestInput): Promise<Result<{ transactionId: string; on: CalendarDate }, AppError>> {
    const loaded = await this.load(input.userId, input.accountId);
    if (!loaded.ok) return loaded;
    const ctx = loaded.value;
    if (ctx.kind !== "PPF" && ctx.kind !== "EPF") {
      return Err(new ValidationError("Actual interest applies to PPF and EPF only — NPS grows through NAV.", { financialYear: ["PPF or EPF only"] }));
    }
    let year: FinancialYear;
    try {
      year = FinancialYear.parse(input.financialYear);
    } catch {
      return Err(new ValidationError(`${input.financialYear} is not a financial year like 2024-25.`, { financialYear: ["Use the form 2024-25"] }));
    }
    const today = this.today();
    if (year.start.isAfter(today)) return Err(new ValidationError(`${year.label} has not started yet.`, { financialYear: ["In the future"] }));
    if (!input.amount.isPositive) return Err(new ValidationError("The interest must be more than zero.", { amount: ["More than zero"] }));
    if (input.amount.currency.code !== ctx.account.currency.code) return Err(new ValidationError(`Enter the interest in ${ctx.account.currency.code}.`));
    if (year.end.isBefore(ctx.openedOn)) return Err(new ValidationError(`${year.label} ended before the account opened.`, { financialYear: ["Before the account opened"] }));
    const income = ctx.chart.find((candidate) => candidate.code.toString() === SystemAccountCodes.interestIncome);
    if (!income) return Err(new NotFoundError(`System account "${SystemAccountCodes.interestIncome}"`));

    const on = year.end.isAfter(today) ? today : year.end;
    const key = schemeInterestKey(ctx.account.id.value, year.label, input.requestKey ?? createHash("sha256").update(`${Date.now()}:${Math.random()}`).digest("hex").slice(0, 16));
    const zero = Money.zero(input.amount.currency);
    try {
      const { results } = await this.record.executeMany(
        input.userId,
        [{
          userId: input.userId,
          fromAccountId: income.id,
          toAccountId: ctx.account.id,
          amount: input.amount,
          postedOn: on,
          narration: `${ctx.account.displayName} — ${year.label} interest (passbook)`,
          reference: key,
          fingerprint: `${key}:interest`,
        }],
        this.clock.now(),
        {
          allOrNothing: true,
          schemeContributions: (ids) => [{
            accountId: ctx.account.id.value,
            kind: "INTEREST_CREDIT",
            on,
            financialYear: year.label,
            amount: input.amount,
            employee: zero,
            employer: zero,
            voluntary: zero,
            npsScheme: null,
            units: null,
            nav: null,
            source: "MANUAL",
            sipDueOn: null,
            transactionId: ids[0] || null,
            equityTransactionId: null,
            fromAccountId: null,
            idempotencyKey: key,
          }],
        },
      );
      const [result] = results;
      if (!result.ok) return result;
      return Ok({ transactionId: result.value.transactionId.value, on });
    } catch (error) {
      if (isUniqueViolation(error)) return Err(new ValidationError("Already recorded — this was saved a moment ago. Refresh to see it."));
      if (error instanceof AppError) return Err(error);
      throw error;
    }
  }
}

/** Marks an assumed-paid SIP due date as skipped (like marking an RD instalment missed). */
export class SkipSchemeSip extends SchemeUseCase implements UseCase<{ userId: UserId; accountId: AccountId; dueOn: CalendarDate }, { skipped: true }> {
  async execute(input: { userId: UserId; accountId: AccountId; dueOn: CalendarDate }): Promise<Result<{ skipped: true }, AppError>> {
    const loaded = await this.load(input.userId, input.accountId);
    if (!loaded.ok) return loaded;
    const ctx = loaded.value;
    const { rows } = await this.scheme.schemeRows(input.userId, ctx.account.id.value, ctx.kind, this.today());
    const due = rows.find((row) => row.derived && row.sipDueOn?.equals(input.dueOn));
    if (!due) return Err(new ValidationError(`${input.dueOn.toISO()} is not an assumed SIP payment on this account.`));
    try {
      await this.scheme.appendSchemeRow(input.userId, skipRow(ctx, input.dueOn));
    } catch (error) {
      if (isUniqueViolation(error)) return Ok({ skipped: true as const });
      throw error;
    }
    return Ok({ skipped: true as const });
  }
}

export interface SchemeSipPlanInput {
  day: number;
  amount: Money;
  employee?: Money;
  employer?: Money;
  voluntary?: Money;
  fromAccountId?: AccountId | null;
  npsScheme?: NpsScheme | null;
  /** AUTO (default): due dates up to today are assumed paid. MANUAL: nothing assumed. */
  mode?: SipMode;
  /** MONTHLY (default), QUARTERLY, HALF_YEARLY or YEARLY. */
  frequency?: SipFrequency;
}

export interface ConfigureSchemeSipInput {
  userId: UserId;
  accountId: AccountId;
  /** The change applies to due dates on or after this date; earlier ones keep their amounts. */
  from: CalendarDate;
  /** Null stops the SIP from `from`. */
  plan: SchemeSipPlanInput | null;
}

/**
 * The one set of SIP rules, shared by {@link ConfigureSchemeSip} and the add form
 * (slice 3b, {@link OpenDeposit}): day, mode, frequency, a positive amount (EPF:
 * employee + employer + VPF), not before opening, and a paid-from account that is
 * in the chart and is not the scheme itself.
 */
export function buildSipPlan(
  ctx: { kind: SchemeKind; currency: Currency; openedOn: CalendarDate; accountId: AccountId; chart: readonly Account[] },
  from: CalendarDate,
  p: SchemeSipPlanInput,
): Result<Omit<SipPlan, "startOn" | "endOn">, AppError> {
  const zero = Money.zero(ctx.currency);
  if (!Number.isInteger(p.day) || p.day < 1 || p.day > 31) return Err(new ValidationError("Day of month must be 1 to 31.", { day: ["1 to 31"] }));
  const mode: SipMode = p.mode ?? "AUTO";
  if (!SIP_MODES.includes(mode)) return Err(new ValidationError("Pick Auto or Manual.", { mode: ["Invalid"] }));
  const frequency: SipFrequency = p.frequency ?? "MONTHLY";
  if (!SIP_FREQUENCIES.includes(frequency)) return Err(new ValidationError("Pick how often it is paid.", { frequency: ["Invalid"] }));
  const employee = ctx.kind === "EPF" ? p.employee ?? zero : zero;
  const employer = ctx.kind === "EPF" ? p.employer ?? zero : zero;
  const voluntary = ctx.kind === "EPF" ? p.voluntary ?? zero : zero;
  const total = ctx.kind === "EPF" ? employee.plus(employer).plus(voluntary) : p.amount;
  if (!total.isPositive) return Err(new ValidationError("The SIP amount must be more than zero.", { amount: ["Must be more than zero"] }));
  if (ctx.kind === "PPF") {
    // A year of instalments over the statutory ceiling is refused here. Letting
    // it through saved a plan whose derived rows the PPF model rejects outright,
    // which crashed every page that opened the account.
    const perYear = 12 / FREQUENCY_MONTHS[frequency];
    const yearly = Money.total(Array.from({ length: perYear }, () => total), ctx.currency);
    if (yearly.isGreaterThan(PPF_YEAR_MAX)) {
      return Err(
        new ValidationError(
          `${rupee(yearly)} a year is over the PPF limit of ${rupee(PPF_YEAR_MAX)} a financial year.`,
          { amount: [`At most ${rupee(PPF_YEAR_MAX)} a year`] },
        ),
      );
    }
  }
  if (from.isBefore(ctx.openedOn)) return Err(new ValidationError(`The SIP cannot start before the account opened on ${ctx.openedOn.toISO()}.`, { from: ["Before opening"] }));
  if (p.fromAccountId) {
    const found = ctx.chart.find((candidate) => candidate.id.equals(p.fromAccountId!));
    if (!found || found.id.equals(ctx.accountId)) return Err(new ValidationError("Pick another account to pay from.", { fromAccountId: ["Invalid"] }));
  }
  return Ok({ day: p.day, amount: total, employee, employer, voluntary, fromAccountId: p.fromAccountId?.value ?? null, npsScheme: ctx.kind === "NPS" ? p.npsScheme ?? null : null, mode, frequency });
}

/** Sets, changes (from a date forward) or stops a scheme SIP. Posts nothing: SIP rows are derived. */
export class ConfigureSchemeSip extends SchemeUseCase implements UseCase<ConfigureSchemeSipInput, { sip: SipConfig | null }> {
  async execute(input: ConfigureSchemeSipInput): Promise<Result<{ sip: SipConfig | null }, AppError>> {
    const loaded = await this.load(input.userId, input.accountId);
    if (!loaded.ok) return loaded;
    const ctx = loaded.value;
    let next: Omit<SipPlan, "startOn" | "endOn"> | null = null;
    if (input.plan) {
      const built = buildSipPlan({ kind: ctx.kind, currency: ctx.account.currency, openedOn: ctx.openedOn, accountId: ctx.account.id, chart: ctx.chart }, input.from, input.plan);
      if (!built.ok) return built;
      next = built.value;
    }
    const { sip } = await this.scheme.schemeRows(input.userId, ctx.account.id.value, ctx.kind, this.today());
    const changed = changeSip(sip, input.from, next);
    await this.scheme.saveSip(input.userId, ctx.account.id.value, changed);
    return Ok({ sip: changed });
  }
}

/** Contribution history (stored + legacy + assumed SIP rows) and the SIP for one scheme account. */
export class ListSchemeContributions extends SchemeUseCase implements UseCase<{ userId: UserId; accountId: AccountId }, SchemeAccountRows & { kind: SchemeKind }> {
  async execute(input: { userId: UserId; accountId: AccountId }): Promise<Result<SchemeAccountRows & { kind: SchemeKind }, AppError>> {
    const loaded = await this.load(input.userId, input.accountId);
    if (!loaded.ok) return loaded;
    const rows = await this.scheme.schemeRows(input.userId, loaded.value.account.id.value, loaded.value.kind, this.today());
    return Ok({ ...rows, kind: loaded.value.kind });
  }
}

/**
 * Records a year's contribution (pre-slice-3 API). Now delegates to the atomic
 * {@link RecordSchemeContributions} as a PASSBOOK_YEAR row: one transaction for
 * the money and the row, and a second year's call no longer overwrites the first.
 */
export class RecordSchemeContribution
  implements UseCase<
    {
      userId: UserId;
      accountId: AccountId;
      financialYear: FinancialYear;
      amount?: Money;
      employee?: Money;
      employer?: Money;
      voluntary?: Money;
      fromAccountId?: AccountId;
      postedOn?: CalendarDate;
    },
    { recorded: true }
  >
{
  constructor(private readonly many: RecordSchemeContributions) {}

  async execute(input: {
    userId: UserId;
    accountId: AccountId;
    financialYear: FinancialYear;
    amount?: Money;
    employee?: Money;
    employer?: Money;
    voluntary?: Money;
    fromAccountId?: AccountId;
    postedOn?: CalendarDate;
  }) {
    const currency = (input.amount ?? input.employee ?? input.employer ?? input.voluntary ?? Money.zero()).currency;
    const zero = Money.zero(currency);
    const employee = input.employee ?? zero;
    const employer = input.employer ?? zero;
    const voluntary = input.voluntary ?? zero;
    const result = await this.many.execute({
      userId: input.userId,
      accountId: input.accountId,
      fromAccountId: input.fromAccountId ?? null,
      source: "IMPORT",
      requestKey: `fy:${input.financialYear.label}:${input.postedOn?.toISO() ?? ""}:${newRequestNonce()}`,
      drafts: [
        {
          kind: "PASSBOOK_YEAR",
          on: input.postedOn ?? input.financialYear.start,
          financialYear: input.financialYear.label,
          amount: input.amount ?? employee.plus(employer).plus(voluntary),
          employee,
          employer,
          voluntary,
          npsScheme: null,
          units: null,
          nav: null,
          sipDueOn: null,
        },
      ],
    });
    if (!result.ok) return result;
    return Ok({ recorded: true as const });
  }
}

let nonceCounter = 0;
function newRequestNonce(): string {
  nonceCounter += 1;
  return `${Date.now().toString(36)}${nonceCounter.toString(36)}`;
}

/** Sets a scheme's notified rate for a year — PPF and EPF are re-notified. */
export class SetSchemeRate
  implements UseCase<{ userId: UserId; schemeKey: string; financialYear: FinancialYear; rate: Rate }, { set: true }>
{
  constructor(private readonly deposits: DepositStore) {}

  async execute(input: { userId: UserId; schemeKey: string; financialYear: FinancialYear; rate: Rate }) {
    await this.deposits.saveSchemeRate(input.userId, input.schemeKey, input.financialYear.label, input.rate);
    return Ok({ set: true as const });
  }
}

/** Every live stored FY rate (shared and per-account), for the Rates sheet. */
export class ListSchemeRateRows {
  constructor(private readonly deposits: DepositStore) {}

  async execute(input: { userId: UserId }) {
    return Ok(await this.deposits.schemeRateRows(input.userId));
  }
}

/**
 * Sets (or clears, with `rate: null`) one PPF/EPF account's rate for one financial
 * year. Clearing lets the shared or official rate apply again. Years before opening
 * or after the current one are refused: they cannot earn anything.
 */
export class SetAccountSchemeRate {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly deposits: DepositStore,
    private readonly clock: Clock,
  ) {}

  async execute(input: { userId: UserId; accountId: AccountId; financialYear: string; rate: Rate | null }): Promise<Result<{ set: boolean }, AppError>> {
    const account = await this.accounts.findById(input.userId, input.accountId);
    if (!account) return Err(new NotFoundError("Deposit", input.accountId.value));
    const deposit = (await this.deposits.loadDeposits(input.userId, [account]))[0];
    if (!(deposit instanceof PublicProvidentFund) && !(deposit instanceof EmployeeProvidentFund)) {
      return Err(new ValidationError("Yearly rates apply to PPF and EPF only."));
    }
    if (!/^\d{4}-\d{2}$/.test(input.financialYear)) return Err(new ValidationError("Unknown financial year.", { financialYear: ["Unknown year"] }));
    const opened = FinancialYear.containing(deposit.terms.openedOn).label;
    const current = FinancialYear.containing(CalendarDate.parse(this.clock.today())).label;
    if (input.financialYear < opened || input.financialYear > current) {
      return Err(new ValidationError(`Choose a year from ${opened} to ${current}.`, { financialYear: ["Outside the account's life"] }));
    }
    if (input.rate && (input.rate.isNegative || input.rate.toScaledNumber() > Rate.annual("20").toScaledNumber())) {
      return Err(new ValidationError("Enter a rate between 0 and 20%.", { rate: ["Between 0 and 20"] }));
    }
    if (input.rate) await this.deposits.saveSchemeRate(input.userId, input.accountId.value, input.financialYear, input.rate);
    else await this.deposits.removeSchemeRate(input.userId, input.accountId.value, input.financialYear);
    return Ok({ set: input.rate !== null });
  }
}

/** Records NPS units, which is what an NPS statement actually reports. */
export class SetNpsUnits
  implements UseCase<{ userId: UserId; accountId: AccountId; scheme: NpsScheme; units: Quantity }, { set: true }>
{
  constructor(private readonly deposits: DepositStore) {}

  async execute(input: { userId: UserId; accountId: AccountId; scheme: NpsScheme; units: Quantity }) {
    await this.deposits.saveNpsHolding(input.userId, input.accountId, input.scheme, input.units);
    return Ok({ set: true as const });
  }
}

/**
 * Picks (or clears, with `pfmId: null`) the pension fund manager of an NPS
 * account, storing that PFM's NAV code per asset class for the account's tier
 * (`_architecture/requirements/nps-nav-feed.md`). Units are untouched.
 */
export class SetNpsFundManager {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly deposits: DepositStore,
    private readonly navs: NpsNavSource,
  ) {}

  async execute(input: { userId: UserId; accountId: AccountId; pfmId: string | null }): Promise<Result<{ codes: number }, AppError>> {
    const account = await this.accounts.findById(input.userId, input.accountId);
    if (!account) return Err(new NotFoundError("Deposit", input.accountId.value));
    const deposit = (await this.deposits.loadDeposits(input.userId, [account]))[0];
    if (!(deposit instanceof NationalPensionSystem)) return Err(new ValidationError("A fund manager applies to NPS only."));
    if (input.pfmId === null) {
      await this.deposits.setNpsSchemeCodes(input.userId, input.accountId, new Map());
      return Ok({ codes: 0 });
    }
    if (!/^SM\d{3}$/.test(input.pfmId)) return Err(new ValidationError("Pick a fund manager from the list.", { pfmId: ["Unknown"] }));
    const rows = await this.navs.latest();
    if (!rows) return Err(new ValidationError("The NPS Trust price file could not be reached. Try again later.", { pfmId: ["Feed unavailable"] }));
    const codes = resolveNpsSchemeCodes(rows, input.pfmId, deposit.terms.tier === "TIER_II" ? "TIER_II" : "TIER_I");
    if (codes.size === 0) return Err(new ValidationError("That fund manager has no funds for this tier.", { pfmId: ["No funds"] }));
    await this.deposits.setNpsSchemeCodes(input.userId, input.accountId, codes);
    return Ok({ codes: codes.size });
  }
}

/** The pension fund managers in today's NPS Trust file, for the picker. */
export class ListNpsFundManagers {
  constructor(private readonly navs: NpsNavSource) {}

  async execute(): Promise<readonly NpsPfm[] | null> {
    const rows = await this.navs.latest().catch(() => null);
    return rows ? npsPfms(rows) : null;
  }
}

export type { Account };

/* ═══ Official dated rates (deposit-wallet-sync.md Phase 2 step 2) ═══════ */

/**
 * One official rate row as the Official rates editor shows it.
 * `percent` is the plain percent string ("7.1").
 */
export interface OfficialRateView {
  readonly id: string;
  readonly scheme: OfficialRateScheme;
  readonly effectiveFrom: string;
  readonly percent: string;
  readonly declaredOn: string | null;
  readonly sourceNote: string | null;
}

/*
 * Authorization: official rates are global reference data (like charge_rates /
 * tax_rules), and Kosh is a single-owner installation — any signed-in user is the
 * owner. `userId` is required so only an authenticated caller (the server action
 * resolves it from the session) reaches these; it scopes nothing in storage.
 */
function requireUser(userId: UserId | undefined): ValidationError | null {
  return userId && userId.value ? null : new ValidationError("Sign in to change official rates.");
}

/** Every live official rate, PPF then EPF, oldest first. */
export class ListOfficialRates implements UseCase<{ userId: UserId }, readonly OfficialRateView[]> {
  constructor(private readonly rates: OfficialRateStore) {}

  async execute(input: { userId: UserId }): Promise<Result<readonly OfficialRateView[], AppError>> {
    const refused = requireUser(input.userId);
    if (refused) return Err(refused);
    const rows = await this.rates.officialRates();
    return Ok(rows.map((row) => ({
      id: row.id,
      scheme: row.scheme,
      effectiveFrom: row.effectiveFrom.toISO(),
      percent: percentString(row.rate),
      declaredOn: row.declaredOn?.toISO() ?? null,
      sourceNote: row.sourceNote,
    })));
  }
}

export interface AddOfficialRateInput {
  readonly userId: UserId;
  readonly scheme: OfficialRateScheme;
  /** ISO date the rate takes effect (PPF: quarter start; EPF: 1 April). */
  readonly effectiveFrom: string;
  /** Percent a year as typed, e.g. "7.1". 0 < p < 20. */
  readonly percent: string;
  readonly declaredOn?: string | null;
  readonly sourceNote?: string | null;
}

/** Adds a dated official rate. Refuses a second live row for the same scheme and date. */
export class AddOfficialRate implements UseCase<AddOfficialRateInput, { id: string }> {
  constructor(
    private readonly rates: OfficialRateStore,
    private readonly clock: Clock,
  ) {}

  async execute(input: AddOfficialRateInput): Promise<Result<{ id: string }, AppError>> {
    const refused = requireUser(input.userId);
    if (refused) return Err(refused);
    if (input.scheme !== "PPF" && input.scheme !== "EPF") {
      return Err(new ValidationError("Official rates are for PPF or EPF.", { scheme: ["PPF or EPF"] }));
    }
    const parseDate = (value: string): CalendarDate | null => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
      try {
        const parsed = CalendarDate.parse(value);
        return parsed.toISO() === value ? parsed : null;
      } catch {
        return null;
      }
    };
    const today = CalendarDate.parse(this.clock.today());
    const effectiveFrom = parseDate(input.effectiveFrom.trim());
    if (!effectiveFrom) return Err(new ValidationError(`${input.effectiveFrom} is not a date like 2026-04-01.`, { effectiveFrom: ["Use YYYY-MM-DD"] }));
    if (effectiveFrom.isBefore(CalendarDate.of(1968, 4, 1)) || effectiveFrom.isAfter(today.plusYears(1))) {
      return Err(new ValidationError("Choose a date from 1968 to a year from today.", { effectiveFrom: ["Out of range"] }));
    }
    let declaredOn: CalendarDate | null = null;
    if (input.declaredOn && input.declaredOn.trim()) {
      declaredOn = parseDate(input.declaredOn.trim());
      if (!declaredOn) return Err(new ValidationError(`${input.declaredOn} is not a date like 2026-03-02.`, { declaredOn: ["Use YYYY-MM-DD"] }));
      if (declaredOn.isAfter(today)) return Err(new ValidationError("A declaration date cannot be in the future.", { declaredOn: ["In the future"] }));
    }
    const text = input.percent.trim();
    let rate: Rate;
    try {
      if (!/^\d+(\.\d{1,4})?$/.test(text)) throw new Error("format");
      rate = Rate.annual(text, "ACT_365F");
    } catch {
      return Err(new ValidationError(`${input.percent} is not a percent like 7.1.`, { percent: ["Use a number like 7.1"] }));
    }
    if (rate.isZero || rate.isNegative || rate.toScaledNumber() >= Rate.annual("20").toScaledNumber()) {
      return Err(new ValidationError("Enter a rate above 0 and below 20%.", { percent: ["Between 0 and 20"] }));
    }
    const existing = await this.rates.officialRates();
    if (existing.some((row) => row.scheme === input.scheme && row.effectiveFrom.equals(effectiveFrom))) {
      return Err(new ValidationError(`${input.scheme} already has a rate from ${effectiveFrom.toISO()} — remove it first.`, { effectiveFrom: ["Already has a rate"] }));
    }
    const note = input.sourceNote?.trim() ? input.sourceNote.trim().slice(0, 200) : null;
    return Ok(await this.rates.addOfficialRate({ scheme: input.scheme, effectiveFrom, rate, declaredOn, sourceNote: note }));
  }
}

/** Tombstones one official rate; the dates around it then cover its period. */
export class RemoveOfficialRate implements UseCase<{ userId: UserId; id: string }, { removed: true }> {
  constructor(private readonly rates: OfficialRateStore) {}

  async execute(input: { userId: UserId; id: string }): Promise<Result<{ removed: true }, AppError>> {
    const refused = requireUser(input.userId);
    if (refused) return Err(refused);
    if (!(await this.rates.removeOfficialRate(input.id))) return Err(new NotFoundError("Official rate", input.id));
    return Ok({ removed: true as const });
  }
}

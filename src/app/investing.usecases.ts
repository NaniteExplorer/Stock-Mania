/**
 * Investing use cases: trades, lots, corporate actions, valuation, returns.
 *
 * The slice the class design exists for, and the one place where every hierarchy
 * meets: a `Sell` asks a `LotBook` for disposals, the disposals become
 * `TaxableEvent`s the tax engine reads without knowing what an instrument is, the
 * position is valued through the `PriceBook`, and the same postings feed XIRR.
 *
 * Two rules hold throughout:
 *
 *   - **A trade is a ledger transaction first.** Lots are derived from it, not the
 *     other way round, so a portfolio can always be rebuilt from the journal — and
 *     a lot table that drifts is detectable rather than authoritative.
 *   - **A missing price is never zero.** A position with no quote reports no
 *     value, the holding is named, and the portfolio total is `null` rather than
 *     quietly light.
 */

import { AppError, Clock, DomainError, Err, NotFoundError, Ok, Result, SystemClock, UseCase, UserId, ValidationError, newUuid } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Percentage, Quantity, Rate, UnitPrice } from "@/core/numeric";
import { CalendarDate, DateRange, FinancialYear } from "@/core/time";
import { Account, AccountCode, AccountId, AccountRepository, SystemAccountCodes } from "@/domain/accounts";
import {
  InstrumentId,
  InstrumentKind,
  InstrumentRepository,
  MarketInstrument,
  PriceLookup,
  SovereignGoldBond,
} from "@/domain/instruments";
import {
  NoRegimeError,
  RegimeRegistry,
  isLongTermHolding,
  type ExemptReason,
  type TaxCategory,
} from "@/domain/tax";
import { groupOf, type AssetGroup } from "@/domain/asset-groups";
import { CashAsset } from "@/domain/assets";
import {
  Disposal,
  Lot,
  LotBook,
  LotId,
  LotRepository,
  LotSelectionMethod,
  strategyFor,
  type LotFxStamp,
} from "@/domain/lots";
import {
  Bonus,
  CorporateAction,
  CorporateActionRepository,
  DividendCash,
  ReturnOfCapital,
  applyAction,
  heldBeforeExDate,
} from "@/domain/corporate";
import {
  Cashflow,
  PositionSummary,
  Xirr,
  xirr,
} from "@/domain/portfolio";
import {
  Decision,
  ExecutionVenue,
  OrderIntent,
  RiskContext,
  RiskGate,
  VenueAck,
} from "@/domain/risk";
import { Buy, CorporateActionTxn, Dividend, OpeningPosition, Sell, Transaction, TransactionRepository, accountRef } from "@/domain/transactions";
import { Institution, InstitutionId, InstitutionRepository } from "@/domain/institutions";
import type { LeasedGramsPort } from "@/domain/leasing";
import { OpenAccount } from "@/app/ledger.usecases";
import { Count } from "@/core/units";
import type { InvestmentReturnsView } from "./investment-returns.usecases";
import { costViews, openLotViews, realisedViews, totalRealised } from "@/domain/cost-views";
import {
  assertValidBreakdown,
  assertValidTaxCredit,
  deductible as deductibleOf,
  nonDeductible,
  totalCharges,
  type ChargesStatus,
  type TaxCredit,
  type TradeChargeBreakdown,
} from "@/domain/trade-charges";

export interface ReportingCurrencyConverter {
  convert(
    amount: Money,
    into: Currency,
    asOf: CalendarDate,
    userId?: UserId,
  ): Promise<Result<{
    amount: Money;
    resolution: {
      isStale: boolean;
      ratedOn: CalendarDate | null;
      rate: Quantity | null;
      /** True when the rate is one the user recorded (e.g. the SBI TT buying rate). */
      userAsserted?: boolean;
      providerId?: string | null;
    };
  }, AppError>>;
}

/**
 * Where a foreign holding's INR cost came from (F26, P10).
 *
 * `USER_RATE`: every lot used a rate the user recorded for its trade date — the
 * SBI TT buying rate the return is assessed on. `PROVIDER_APPROXIMATE`: at least
 * one lot used a provider's reference close, which is close to but not the
 * tax rate. There is no SBI feed yet, so the first only appears for hand-entered
 * rates. Follow-up: stamp `inr_cost_minor`, `fx_rate`, `fx_source` per lot at
 * trade time (schema, batch C) instead of re-resolving the rate on every read.
 */
export type FxCostBasisSource = "USER_RATE" | "PROVIDER_APPROXIMATE";

/* ═══ One definition of invested and return (F27) ═════════════════════ */

export interface ReturnFigures {
  /** "Invested" everywhere: the cost of the units still held, capitalised charges included. */
  readonly invested: Money | null;
  readonly marketValue: Money | null;
  /** Market value − invested. */
  readonly unrealisedGain: Money | null;
  readonly realisedGain: Money | null;
  /** "Absolute return" everywhere: unrealised gain ÷ invested. Realised gain is reported beside it, never inside it. */
  readonly absoluteReturn: Percentage | null;
  /**
   * The before-charges view (avg-buy-price-incl-excl-tax.md, D1 "Gross P/L"). Present
   * only when the caller passed `costGross`, so callers that do not keep byte-identical
   * output (AC19). The fields above are the Net (after-charges) view.
   */
  readonly gross?: {
    readonly costGross: Money | null;
    /** MV − costGross. */
    readonly unrealisedGain: Money | null;
    readonly realisedGain: Money | null;
    readonly absoluteReturn: Percentage | null;
  };
  /** Open lots whose charges were not recorded (UNKNOWN) or saved fused (FUSED). */
  readonly chargesCoverage?: { readonly unknownLots: number; readonly fusedLots: number };
}

/**
 * The single definition of "invested" and "absolute return" (F27).
 *
 * Overview, holdings, the holding page and performance all mean the same thing
 * by these two labels. Money that went in gross (buys from cash postings) is a
 * different figure and is labelled "gross invested" wherever it appears.
 */
export function returnFigures(input: {
  readonly costOfHoldings: Money | null;
  readonly marketValue: Money | null;
  readonly realisedGain?: Money | null;
  /** Price-only cost of the units held; passing it adds the `gross` view. */
  readonly costGross?: Money | null;
  readonly realisedGross?: Money | null;
  readonly chargesCoverage?: { readonly unknownLots: number; readonly fusedLots: number };
}): ReturnFigures {
  const { costOfHoldings, marketValue } = input;
  const unrealisedGain = costOfHoldings && marketValue ? marketValue.minus(costOfHoldings) : null;
  const absoluteReturn = unrealisedGain && costOfHoldings && costOfHoldings.isPositive
    ? Percentage.ratio(unrealisedGain, costOfHoldings)
    : null;
  const base: ReturnFigures = {
    invested: costOfHoldings,
    marketValue,
    unrealisedGain,
    realisedGain: input.realisedGain ?? null,
    absoluteReturn,
  };
  if (input.costGross === undefined && input.chargesCoverage === undefined) return base;
  const costGross = input.costGross ?? null;
  const grossUnrealised = costGross && marketValue ? marketValue.minus(costGross) : null;
  return {
    ...base,
    ...(input.costGross === undefined
      ? {}
      : {
          gross: {
            costGross,
            unrealisedGain: grossUnrealised,
            realisedGain: input.realisedGross ?? null,
            absoluteReturn:
              grossUnrealised && costGross && costGross.isPositive ? Percentage.ratio(grossUnrealised, costGross) : null,
          },
        }),
    ...(input.chargesCoverage ? { chargesCoverage: input.chargesCoverage } : {}),
  };
}

/* ═══ Adding an instrument ════════════════════════════════════════════ */

export interface AddInstrumentInput {
  userId: UserId;
  symbol: string;
  name: string;
  kind: InstrumentKind;
  isin?: string | null;
  exchange?: string | null;
  quoteRef?: string | null;
  currency?: Currency;
  /**
   * The leaf's own facts — an option's strike and expiry, an ETF's underlying.
   *
   * Passed straight through to the constructor, which validates it against that
   * leaf's Zod schema. A bad blob fails here, at registration, rather than on the
   * first screen that reads a strike.
   */
  readonly metadata?: unknown;
  /**
   * The platform it is held on.
   *
   * Optional, and its presence changes two things: the holding account is opened
   * under a platform group rather than directly under `Assets:Investments`, and
   * the same symbol becomes registrable twice — see the symbol note on
   * {@link AddInstrument}.
   */
  institutionId?: InstitutionId | null;
}

export interface AddInstrumentOutput {
  readonly instrumentId: InstrumentId;
  readonly accountId: AccountId;
  /**
   * The symbol actually stored, which is the one asked for unless it was already
   * taken on another platform and had to be qualified.
   */
  readonly symbol: string;
  /** True when the symbol was qualified, so a form can say so rather than surprise. */
  readonly symbolQualified: boolean;
}

/**
 * Registers an instrument and its holding account.
 *
 * Every instrument gets its **own asset account** under `Assets:Investments`, which
 * is what keeps the portfolio and the ledger from being two systems: a holding's
 * value is an account balance, so net worth cannot disagree with the portfolio
 * screen. v1 kept holdings in one collection and the ledger in another, and the
 * two drifted within a month.
 */
export class AddInstrument implements UseCase<AddInstrumentInput, AddInstrumentOutput> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly instruments: InstrumentRepository,
    private readonly openAccount: OpenAccount,
    private readonly institutions?: InstitutionRepository,
  ) {}

  async execute(input: AddInstrumentInput): Promise<Result<AddInstrumentOutput, AppError>> {
    const institution = input.institutionId
      ? await this.institutions?.findById(input.userId, input.institutionId)
      : null;
    if (input.institutionId && !institution) {
      return Err(new NotFoundError("Platform", input.institutionId.value));
    }

    /*
     * Idempotency is on (symbol, platform), not on the symbol alone.
     *
     * Digital gold at Tanishq and digital gold at SafeGold are two holdings with
     * two cost bases and two sets of grams, and the old key made the second one
     * silently return the first — so a buy meant for SafeGold landed in the
     * Tanishq lot. Same symbol, same platform is still the same instrument, which
     * is what keeps a re-submitted form from opening a second account.
     */
    const resolved = await this.resolveSymbol(
      input.userId,
      input.symbol,
      institution,
      input.institutionId ?? null,
    );
    const existing = resolved.existing;
    if (existing) {
      if (existing.isClosed) {
        await this.instruments.save(input.userId, existing.kind, {
          ...existing.props,
          isClosed: false,
        });
      }
      return Ok({
        instrumentId: existing.id,
        accountId: existing.assetAccountId,
        symbol: existing.symbol,
        symbolQualified: false,
      });
    }

    /*
     * The symbol is unique per user in the schema, so the second platform's copy
     * needs a distinct one. It is qualified rather than refused — "GOLD999" and
     * "GOLD999.SAFEGOLD" — and `quoteRef` is pinned to the *bare* symbol so the
     * price feed still asks for the instrument that exists. Without that pin, a
     * qualified equity symbol would go to NSE as "INFY.GROWW" and come back
     * unpriced.
     */
    const symbol = resolved.symbol;
    const quoteRef = input.quoteRef ?? (symbol === input.symbol ? null : input.symbol);

    const parentId = institution
      ? await this.platformGroup(input.userId, institution)
      : await this.investmentsRoot(input.userId);
    if (!parentId.ok) return parentId;

    const opened = await this.openAccount.execute({
      userId: input.userId,
      name: input.name,
      // The human-readable name may contain an em dash or other Unicode. The
      // ledger path uses the already-unique symbol, which is stable and safe.
      codeSegment: symbol.replace(/[^A-Za-z0-9 &.'()-]+/g, "-").replace(/^-+|-+$/g, "") || "Holding",
      type: "ASSET",
      subtype: "BROKERAGE",
      parentId: parentId.value,
      currency: input.currency,
      institution: institution?.name ?? null,
    });
    if (!opened.ok) return opened;

    const instrumentId = InstrumentId.from(newUuid());
    await this.instruments.save(input.userId, input.kind, {
      id: instrumentId,
      userId: input.userId,
      symbol,
      name: input.name,
      currency: input.currency ?? Currency.reporting,
      isin: input.isin ?? null,
      exchange: input.exchange ?? null,
      quoteRef,
      assetAccountId: opened.value.accountId,
      institutionId: institution?.id ?? null,
      metadata: input.metadata,
    });

    return Ok({
      instrumentId,
      accountId: opened.value.accountId,
      symbol,
      symbolQualified: symbol !== input.symbol,
    });
  }

  private async investmentsRoot(userId: UserId): Promise<Result<AccountId, AppError>> {
    const parent = await this.accounts.findByCode(
      userId,
      AccountCode.parse(SystemAccountCodes.investments),
    );
    if (!parent) {
      return Err(
        new NotFoundError(`System account "${SystemAccountCodes.investments}" — seed the chart first`),
      );
    }
    return Ok(parent.id);
  }

  /**
   * `Assets:Investments:Zerodha`, opened on first use.
   *
   * A group account per platform is what makes the per-platform total a balance
   * rollup over a subtree rather than a second sum kept beside the ledger — the
   * same reason each instrument has its own account. It holds no postings of its
   * own; only the instrument accounts beneath it do.
   */
  private async platformGroup(
    userId: UserId,
    institution: Institution,
  ): Promise<Result<AccountId, AppError>> {
    const root = await this.investmentsRoot(userId);
    if (!root.ok) return root;

    const code = AccountCode.parse(SystemAccountCodes.investments).child(institution.accountSegment);
    const existing = await this.accounts.findByCode(userId, code);
    if (existing) return Ok(existing.id);

    const opened = await this.openAccount.execute({
      userId,
      name: institution.accountSegment,
      type: "ASSET",
      subtype: "BROKERAGE",
      parentId: root.value,
      institution: institution.name,
    });
    if (!opened.ok) return opened;
    return Ok(opened.value.accountId);
  }

  /**
   * Finds this platform's row for a symbol, or the next free symbol for it.
   *
   * The ladder is `INFY`, `INFY.GROWW`, `INFY.GROWW.2`, … and it is walked in
   * that order for **both** questions at once, which is the whole point.
   * Looking the bare symbol up alone was wrong on every platform but the one
   * that got there first: `findBySymbol("GOLD999")` returns SafeGold's row, the
   * institutions differ, and the code minted `GOLD999.TANISHQ`, then
   * `GOLD999.TANISHQ.2`, then `.3` — a fresh holding per buy, each with its own
   * cost base, and a sell that reported "there are no units of
   * GOLD999.TANISHQ.2 to sell" for grams sitting on the screen.
   *
   * Allocation is dense from the front, so the first candidate that is neither
   * taken nor reserved is the end of the ladder: a matching platform row, if
   * there is one, is always found before it.
   *
   * `isSymbolReserved` is consulted separately because soft-deleted rows are
   * hidden from `findBySymbol` while still holding the database unique key.
   */
  private async resolveSymbol(
    userId: UserId,
    symbol: string,
    institution: Institution | null | undefined,
    institutionId: InstitutionId | null,
  ): Promise<
    { existing: MarketInstrument; symbol: string } | { existing: null; symbol: string }
  > {
    const suffix = (institution?.accountSegment ?? "ALT")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 12);
    const base = `${symbol}.${suffix || "ALT"}`;

    for (let step = 0; step < 50; step += 1) {
      const candidate = step === 0 ? symbol : step === 1 ? base : `${base}.${step}`;
      const row = await this.instruments.findBySymbol(userId, candidate);
      if (row) {
        if (sameInstitution(row.institutionId, institutionId)) {
          return { existing: row, symbol: candidate };
        }
        continue;
      }
      if (await this.instruments.isSymbolReserved(userId, candidate)) continue;
      return { existing: null, symbol: candidate };
    }
    throw new Error(`Could not find a free symbol based on "${symbol}"`);
  }
}

function sameInstitution(
  a: InstitutionId | null,
  b: InstitutionId | null | undefined,
): boolean {
  return (a?.value ?? null) === (b?.value ?? null);
}

/* ═══ Placing an order ════════════════════════════════════════════════ */

export interface PlaceOrderInput {
  userId: UserId;
  intent: OrderIntent;
  context: RiskContext;
}

export interface PlaceOrderOutput {
  readonly decision: Decision;
  /** `null` when the gate refused; the ack otherwise. */
  readonly ack: VenueAck | null;
}

/**
 * The order path: the gate, then the venue, and nothing in between.
 *
 * The use case cannot skip the gate — not by discipline but by types. `place`
 * takes an `ApprovedOrder`, and the only way to hold one is the value
 * `RiskGate.approve` returns. Deleting the gate call here does not compile.
 *
 * The venue is injected, which is the whole of the "backtest seam": a simulated
 * venue in a test and in a backtest, a broker adapter in production, and this
 * file unchanged between them. No broker adapter exists in the tree yet, and
 * adding one changes the container, not this class.
 *
 * It records nothing in the ledger on purpose. A *fill* is what becomes a `Buy`
 * or a `Sell`, and a fill is confirmed asynchronously by the venue — writing a
 * trade at placement time is how a rejected order becomes a phantom holding.
 */
export class PlaceOrder implements UseCase<PlaceOrderInput, PlaceOrderOutput> {
  constructor(
    private readonly gate: RiskGate,
    private readonly venue: ExecutionVenue,
  ) {}

  async execute(input: PlaceOrderInput): Promise<Result<PlaceOrderOutput, AppError>> {
    const approval = this.gate.approve(input.intent, input.context);
    if (!approval.ok) {
      // A refusal is a result, not an error: the user asked a reasonable question
      // and the answer is "no, because ..." — with every check's reason attached.
      return Ok({ decision: approval.decision, ack: null });
    }

    const ack = await this.venue.place(approval.order);
    return Ok({ decision: approval.order.decision, ack });
  }
}

/* ═══ Trade write guards ══════════════════════════════════════════════ */

/** The repositories a trade writes through, bound to one database transaction. */
export interface TradeWriteRepositories {
  readonly journal: TransactionRepository;
  readonly lots: LotRepository;
  /**
   * Round 3: where a per-currency system account (charges, realised gains) is
   * created the first time a foreign-currency trade needs one. Optional so older
   * wiring keeps working; absent = the use case's own account repository.
   */
  readonly accounts?: AccountRepository;
}

/**
 * A system account in the trade's currency (round 3, ledger rule L05).
 *
 * The seeded charges and gain accounts are INR, and a posting must be in its
 * account's currency, so a USD trade cannot post to them. The answer is one child
 * per currency — `Expenses:Investing:Charges:USD`, `Income:Investing:USD` — same
 * type, user-scoped, system-owned. Found if it exists; otherwise prepared here
 * (a read, outside the write lock) and returned as `pending`, which the caller
 * inserts **inside** the trade transaction so a failed trade leaves no account.
 */
export interface CurrencyAccount {
  readonly account: Account;
  readonly pending: Account | null;
}

export async function resolveCurrencyAccount(
  accounts: AccountRepository,
  base: Account | null,
  currency: Currency,
): Promise<CurrencyAccount | null> {
  if (!base) return null;
  if (base.currency.code === currency.code) return { account: base, pending: null };
  const code = base.code.child(currency.code);
  const existing = await accounts.findByCode(base.userId, code);
  if (existing) return { account: existing, pending: null };
  const created = Account.open({
    userId: base.userId,
    code,
    name: `${base.name} (${currency.code})`,
    type: base.type,
    subtype: base.subtype,
    parentId: base.id,
    currency,
    isSystem: true,
  });
  return { account: created, pending: created };
}

async function insertPending(repo: AccountRepository, resolved: readonly (CurrencyAccount | null)[]): Promise<void> {
  for (const r of resolved) if (r?.pending) await repo.insertNew(r.pending);
}

/**
 * Runs `work` as one unit of work (F3): the ledger posting, the trade row, the
 * lots and the lot matches commit together or not at all. Throwing inside `work`
 * rolls every write back. The container wires this to a real DB transaction.
 */
export type TradeTransaction = <T>(work: (repos: TradeWriteRepositories) => Promise<T>) => Promise<T>;

export interface TradeUseCaseOptions {
  /** Supplies "today" (Asia/Kolkata) for the future-date guard. Defaults to the system clock. */
  readonly clock?: Clock;
  /**
   * Defaults to a pass-through over the constructor's repositories, which is
   * **not atomic**. It exists only so older tests that build the use case
   * directly keep working. Production wiring must supply a real transaction.
   */
  readonly transaction?: TradeTransaction;
}

function passThroughTransaction(journal: TransactionRepository, lots: LotRepository): TradeTransaction {
  return (work) => work({ journal, lots });
}

/** F6: a trade dated after today (India date) is refused. */
function refuseFutureTrade(tradedOn: CalendarDate, clock: Clock): ValidationError | null {
  const today = CalendarDate.parse(clock.today());
  if (!tradedOn.isAfter(today)) return null;
  return new ValidationError(
    `The trade date ${tradedOn.toISO()} is in the future. Record a trade on or after the day it happens (today is ${today.toISO()}).`,
    { tradedOn: ["Cannot be after today"] },
  );
}

/**
 * F7: money for a trade moves through an open bank, savings, wallet or cash
 * account the user owns. The holding itself, an income, expense or equity
 * account, a card or a loan would all post a balanced entry that means nothing.
 */
function refuseUnfitCashAccount(
  account: Account,
  holding: Account,
  field: "fromAccountId" | "toAccountId" | "cashAccountId",
): ValidationError | null {
  const role =
    field === "fromAccountId" ? "pay for this purchase" : field === "toAccountId" ? "receive these proceeds" : "receive this payout";
  if (account.id.equals(holding.id)) {
    return new ValidationError(`The holding account cannot ${role}. Choose a bank, wallet or cash account.`, {
      [field]: ["Cannot be the holding itself"],
    });
  }
  if (CashAsset.classify(account) === null) {
    return new ValidationError(
      `"${account.name}" is not a bank, wallet or cash account, so it cannot ${role}.`,
      { [field]: ["Choose a bank, wallet or cash account"] },
    );
  }
  if (account.isClosed) {
    return new ValidationError(`"${account.name}" is closed. Reopen it or choose another account.`, {
      [field]: ["Account is closed"],
    });
  }
  return null;
}

/** P10 (owner decision): nothing may be dated before the holding's latest live sale. */
async function refuseBeforeLatestSale(
  lots: LotRepository,
  userId: UserId,
  instrumentId: InstrumentId,
  tradedOn: CalendarDate,
): Promise<ValidationError | null> {
  const sales = (await lots.tradesFor(userId, instrumentId)).filter((trade) => trade.side === "SELL");
  if (sales.length === 0) return null;
  const latest = sales.reduce((a, b) => (b.tradedOn.isAfter(a) ? b.tradedOn : a), sales[0]!.tradedOn);
  if (!tradedOn.isBefore(latest)) return null;
  return new ValidationError(
    `A trade dated before your latest sale on ${latest.toISO()} can't be recorded yet.`,
    { tradedOn: ["Before the latest sale"] },
  );
}

/** P10 (owner decision): a buy or sell needs a positive price; gifts/bonuses are a separate flow. */
function refuseNonPositivePrice(price: Money): ValidationError | null {
  return price.isPositive
    ? null
    : new ValidationError("The price per unit must be more than zero.", { pricePerUnit: ["Must be more than zero"] });
}

/** Batch A's lot-engine refusals, put into words a seller can act on. */
function lotRefusal(error: unknown, symbol: string, tradedOn: CalendarDate): ValidationError | null {
  if (!(error instanceof DomainError)) return null;
  if (error.code === "LOT_SALE_BEFORE_ACQUISITION") {
    return new ValidationError(
      `On ${tradedOn.toISO()} you did not yet hold enough units of ${symbol} for this sale. Some of the units were bought later. Check the sale date, or record the missing purchase first.`,
      { tradedOn: ["Before the units were bought"] },
    );
  }
  if (error.code === "LOT_SALE_LOCKED_IN") {
    return new ValidationError(
      `Some of the ${symbol} units this sale needs are still in a lock-in period on ${tradedOn.toISO()}, so they cannot be sold yet. Sell fewer units, or wait until the lock-in ends.`,
      { quantity: ["Locked in"] },
    );
  }
  return null;
}

/** F4: a submit nonce is short opaque text; anything else is refused rather than truncated. */
function refuseBadIdempotencyKey(key: string | undefined): ValidationError | null {
  if (key === undefined) return null;
  if (key.trim().length === 0 || key.length > 64) {
    return new ValidationError("The form's submit key is malformed. Reload the page and try again.", {
      idempotencyKey: ["1 to 64 characters"],
    });
  }
  return null;
}

/** True when a write failed on the `(user_id, idempotency_key)` unique index — a concurrent duplicate. */
function isIdempotencyConflict(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current && depth < 5; depth++) {
    const message = current instanceof Error ? current.message : String(current);
    if (/idempotency_key|trades_user_idempotency_uq/.test(message)) return true;
    current = current instanceof Error ? (current as Error & { cause?: unknown }).cause : null;
  }
  return false;
}

/** A retried submit whose trade was voided since: say so instead of posting it again. */
function voidedRetry(tradedOn: CalendarDate): ValidationError {
  return new ValidationError(
    `This form was already submitted, and the trade it recorded on ${tradedOn.toISO()} has since been voided. Reload the page to record it again.`,
    { idempotencyKey: ["Already used"] },
  );
}


/* ═══ Charges captured on a trade (0051) ═════════════════════════════ */

type CapturedCharges =
  | { ok: true; charges: Money; breakdown: TradeChargeBreakdown | null; status: ChargesStatus; taxCredit: TaxCredit | null }
  | { ok: false; error: AppError };

/**
 * One reading of a trade's charge inputs, shared by buy, sell and opening position.
 * A breakdown wins over a fused total; a fused non-zero total with no breakdown is
 * FUSED; anything else a user saved is ENTERED — a new write is never UNKNOWN (D3).
 */
function captureCharges(
  breakdown: TradeChargeBreakdown | undefined,
  fused: Money | undefined,
  status: ChargesStatus | undefined,
  taxCredit: TaxCredit | undefined,
  currency: Currency,
): CapturedCharges {
  try {
    if (breakdown) assertValidBreakdown(breakdown);
    if (taxCredit) assertValidTaxCredit(taxCredit, currency);
  } catch (error) {
    if (error instanceof DomainError) return { ok: false, error: new ValidationError(error.message, { charges: [error.message] }) };
    throw error;
  }
  if (breakdown && breakdown.brokerage.currency.code !== currency.code) {
    return { ok: false, error: new ValidationError("Charges must be in the instrument's currency.", { charges: ["Wrong currency"] }) };
  }
  const charges = breakdown ? totalCharges(breakdown) : (fused ?? Money.zero(currency));
  const resolved: ChargesStatus = status ?? (breakdown ? "ENTERED" : charges.isZero ? "ENTERED" : "FUSED");
  return {
    ok: true,
    charges,
    breakdown: breakdown ?? null,
    status: resolved,
    taxCredit: taxCredit && taxCredit.amount.isPositive ? taxCredit : null,
  };
}

/* ═══ Buying ══════════════════════════════════════════════════════════ */

export interface RecordBuyInput {
  userId: UserId;
  instrumentId: InstrumentId;
  /** Where the cash came from. */
  fromAccountId: AccountId;
  quantity: Quantity;
  pricePerUnit: Money;
  /** Exact trade consideration when a rounded display price cannot reconstruct it. */
  consideration?: Money;
  tradedOn: CalendarDate;
  /** One fused total. Ignored when `chargeBreakdown` is given. */
  charges?: Money;
  /** 0051: charges by component; its total becomes `charges`, STT the lot's non-deductible part. */
  chargeBreakdown?: TradeChargeBreakdown;
  /**
   * 0051: defaults to ENTERED (FUSED when only a non-zero fused total is given). A
   * form never sends UNKNOWN; only a correction carrying a legacy trade's status does.
   */
  chargesStatus?: ChargesStatus;
  /** 0051: TCS/TDS paid with the trade. Stored on the trade; never cost, never P/L, not posted. */
  taxCredit?: TaxCredit;
  /** Charges are capitalised into the basis by default — §5.3. */
  chargeTreatment?: "CAPITALISE" | "EXPENSE";
  narration?: string;
  /**
   * F4: the submit's nonce. A second call with the same key (per user) returns the
   * trade the first one wrote, with `replayed: true`, and writes nothing.
   */
  idempotencyKey?: string;
}

export interface RecordBuyOutput {
  transactionId: string;
  lotId: string;
  costBasis: Money;
  cashPaid: Money;
  /** True when the key matched an earlier submit and nothing new was written. */
  replayed?: boolean;
}

export interface RecordBuyOptions extends TradeUseCaseOptions {
  /**
   * F26: stamps a foreign lot's trade-date INR cost. Without it (or when no rate
   * resolves) the lot is left unstamped and reports re-resolve the rate on read.
   */
  readonly fx?: ReportingCurrencyConverter;
}

/** What a replayed buy returns: the stored trade's own lot, nothing recomputed from the form. */
async function replayedBuy(lots: LotRepository, userId: UserId, trade: TradeRecordLike): Promise<RecordBuyOutput> {
  const opened = await lots.lotsFromBuy(userId, trade.id);
  const first = opened[0];
  const zero = Money.zero(trade.pricePerUnit.currency);
  const costBasis = Money.total(opened.map((lot) => lot.props.cost.plus(lot.props.buyCharges)), trade.pricePerUnit.currency);
  const expensed = trade.chargeTreatment === "EXPENSE" ? trade.charges : zero;
  return { transactionId: trade.transactionId, lotId: first ? first.id.value : "", costBasis, cashPaid: costBasis.plus(expensed), replayed: true };
}

type TradeRecordLike = NonNullable<Awaited<ReturnType<NonNullable<LotRepository["findTradeByIdempotencyKey"]>>>>;

/**
 * Records a purchase: a `Buy` transaction and the lot it opens.
 *
 * The lot's cost is the transaction's own `costBasis`, read off the aggregate
 * rather than recomputed — two places computing "what did this cost" is two places
 * that can disagree, and the aggregate is the one whose postings have to balance.
 *
 * Every guard that reads trades or lots runs **inside** the unit of work (round 2),
 * so a concurrent submit cannot slip between the check and the write.
 */
export class RecordBuy implements UseCase<RecordBuyInput, RecordBuyOutput> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly instruments: InstrumentRepository,
    private readonly journal: TransactionRepository,
    private readonly lots: LotRepository,
    options: RecordBuyOptions = {},
  ) {
    this.clock = options.clock ?? new SystemClock();
    this.transaction = options.transaction ?? passThroughTransaction(journal, lots);
    this.fx = options.fx ?? null;
  }

  private readonly clock: Clock;
  private readonly transaction: TradeTransaction;
  private readonly fx: ReportingCurrencyConverter | null;

  async execute(input: RecordBuyInput): Promise<Result<RecordBuyOutput, AppError>> {
    if (!input.quantity.isPositive) {
      return Err(new ValidationError("A purchase needs a positive quantity."));
    }
    const badKey = refuseBadIdempotencyKey(input.idempotencyKey);
    if (badKey) return Err(badKey);
    const future = refuseFutureTrade(input.tradedOn, this.clock);
    if (future) return Err(future);
    const badPrice = refuseNonPositivePrice(input.pricePerUnit);
    if (badPrice) return Err(badPrice);

    const instrument = await this.instruments.findById(input.userId, input.instrumentId);
    if (!instrument) return Err(new NotFoundError("Instrument", input.instrumentId.value));

    const [holding, funding, seededChargeAccount] = await Promise.all([
      this.accounts.findById(input.userId, instrument.assetAccountId),
      this.accounts.findById(input.userId, input.fromAccountId),
      this.accounts.findByCode(input.userId, AccountCode.parse(SystemAccountCodes.investingCharges)),
    ]);
    if (!holding) return Err(new NotFoundError("Holding account", instrument.assetAccountId.value));
    if (!funding) return Err(new NotFoundError("Funding account", input.fromAccountId.value));
    const unfitFunding = refuseUnfitCashAccount(funding, holding, "fromAccountId");
    if (unfitFunding) return Err(unfitFunding);
    const chargeAccount = await resolveCurrencyAccount(this.accounts, seededChargeAccount, instrument.currency);

    const consideration = input.consideration ?? input.quantity.valueAt(input.pricePerUnit, "HALF_UP");
    const captured = captureCharges(input.chargeBreakdown, input.charges, input.chargesStatus, input.taxCredit, instrument.currency);
    if (!captured.ok) return Err(captured.error);
    const { charges, breakdown, status: chargesStatus, taxCredit } = captured;
    const chargeTreatment = input.chargeTreatment ?? "CAPITALISE";

    const buy = Buy.record(
      {
        userId: input.userId,
        txnDate: input.tradedOn,
        description:
          input.narration ??
          `Bought ${instrument.formatQuantity(input.quantity)} of ${instrument.symbol}`,
        source: accountRef(funding),
        destination: accountRef(holding),
      },
      {
        instrumentId: instrument.id.value,
        quantity: input.quantity,
        consideration,
        charges,
        chargeTreatment,
        chargeAccount: chargeAccount ? accountRef(chargeAccount.account) : null,
        holding: accountRef(holding),
      },
    );

    const lot = Lot.open({
      instrumentId: instrument.id,
      acquiredOn: input.tradedOn,
      originalQuantity: input.quantity,
      // The basis the transaction computed, not a second calculation of it.
      cost: buy.costBasis.minus(chargeTreatment === "EXPENSE" ? Money.zero(instrument.currency) : charges),
      buyCharges: chargeTreatment === "EXPENSE" ? Money.zero(instrument.currency) : charges,
      // STT stays a cost in the lot but is never deductible (0051); expensed charges leave nothing to split.
      nonDeductibleBuyCharges:
        chargeTreatment === "EXPENSE" || !breakdown ? Money.zero(instrument.currency) : nonDeductible(breakdown),
      openedByTransactionId: buy.id.value,
    });

    // F26: the trade-date INR cost, resolved once (a read, so outside the write lock).
    let fxStamp: LotFxStamp | null = null;
    if (this.fx && instrument.currency.code !== Currency.reporting.code) {
      const converted = await this.fx.convert(lot.props.cost.plus(lot.props.buyCharges), Currency.reporting, input.tradedOn, input.userId);
      if (converted.ok && converted.value.resolution.rate) {
        fxStamp = {
          inrCost: converted.value.amount,
          rate: converted.value.resolution.rate,
          source: converted.value.resolution.userAsserted ? "USER_RATE" : "PROVIDER_APPROXIMATE",
        };
      }
    }

    const key = input.idempotencyKey;
    const run = () =>
      // One unit of work (F3): the guards' reads and every write share it.
      this.transaction(async ({ journal, lots, accounts }): Promise<Result<RecordBuyOutput, AppError>> => {
        if (key && lots.findTradeByIdempotencyKey) {
          const existing = await lots.findTradeByIdempotencyKey(input.userId, key);
          if (existing) return existing.voided ? Err(voidedRetry(existing.tradedOn)) : Ok(await replayedBuy(lots, input.userId, existing));
        }
        const beforeSale = await refuseBeforeLatestSale(lots, input.userId, instrument.id, input.tradedOn);
        if (beforeSale) return Err(beforeSale);

        await insertPending(accounts ?? this.accounts, [chargeAccount]);
        await journal.save(buy);
        // The broker-level record first: the lot references it, and a lot whose trade
        // row is missing is a lot that cannot be traced to what the broker did.
        await lots.recordTrade(input.userId, {
          id: buy.id.value,
          instrumentId: instrument.id,
          side: "BUY",
          tradedOn: input.tradedOn,
          quantity: input.quantity,
          pricePerUnit: input.pricePerUnit,
          charges,
          transactionId: buy.id.value,
          settlementAccountId: funding.id.value,
          idempotencyKey: key ?? null,
          chargeTreatment,
          chargeBreakdown: breakdown,
          chargesStatus,
          taxCredit,
        });
        await lots.saveLots(input.userId, [lot]);
        if (fxStamp && lots.stampLotFx) await lots.stampLotFx(input.userId, lot.id, fxStamp);
        return Ok({ transactionId: buy.id.value, lotId: lot.id.value, costBasis: buy.costBasis, cashPaid: buy.cashPaid });
      });

    try {
      return await run();
    } catch (error) {
      // A concurrent submit with the same key won the unique index: return its trade.
      if (key && isIdempotencyConflict(error) && this.lots.findTradeByIdempotencyKey) {
        const existing = await this.lots.findTradeByIdempotencyKey(input.userId, key);
        if (existing) return existing.voided ? Err(voidedRetry(existing.tradedOn)) : Ok(await replayedBuy(this.lots, input.userId, existing));
      }
      throw error;
    }
  }
}

export interface RecordSellOptions extends TradeUseCaseOptions {
  /** F35: grams on an ACTIVE lease cannot be sold. Without it the guard is off. */
  readonly leasedGrams?: LeasedGramsPort;
}

/* ═══ Selling ═════════════════════════════════════════════════════════ */

export interface RecordSellInput {
  userId: UserId;
  instrumentId: InstrumentId;
  /** Where the proceeds land. */
  toAccountId: AccountId;
  quantity: Quantity;
  pricePerUnit: Money;
  tradedOn: CalendarDate;
  /** One fused total. Ignored when `chargeBreakdown` is given. */
  charges?: Money;
  /** 0051: charges by component. The deductible default becomes everything but STT (fixes G3). */
  chargeBreakdown?: TradeChargeBreakdown;
  chargesStatus?: ChargesStatus;
  taxCredit?: TaxCredit;
  /**
   * Only the part deductible against the gain — STT is not. Defaults to
   * `deductible(chargeBreakdown)`; with only a fused total, to all of it (flagged FUSED).
   */
  deductibleCharges?: Money;
  /** Overrides the account's default method for this disposal. */
  method?: LotSelectionMethod;
  nominatedLotIds?: readonly string[];
  narration?: string;
  /** F4: see {@link RecordBuyInput.idempotencyKey}. */
  idempotencyKey?: string;
  /**
   * F19: an SGB redeemed with the RBI (premature window or maturity). Persisted on
   * the trade; `classifyDisposal` exempts the gain under s.47(viic). Only an SGB may
   * carry it.
   */
  isRbiRedemption?: boolean;
}

export interface RecordSellOutput {
  transactionId: string;
  disposals: readonly Disposal[];
  proceeds: Money;
  realisedGain: Money;
  /** Units the position could not cover — a short, which most accounts forbid. */
  unmatchedQuantity: Quantity;
  /** True when the key matched an earlier submit and nothing new was written. */
  replayed?: boolean;
}

/** A sell guard outcome: refuse, or the lots and matching result to write. */
type SellPlan = { ok: false; error: AppError } | { ok: true; result: ReturnType<LotBook["apply"]> };

/** What a replayed sell returns: the stored matches' disposals, nothing re-matched. */
async function replayedSell(lots: LotRepository, userId: UserId, trade: TradeRecordLike): Promise<RecordSellOutput> {
  const matches = await lots.matchesForSell(userId, trade.id);
  const wanted = new Set(matches.map((match) => match.lotId.value));
  const disposals = (await lots.disposalsWithin(userId, trade.tradedOn, trade.tradedOn)).filter(
    (disposal) => disposal.instrumentId.equals(trade.instrumentId) && disposal.lotId !== null && wanted.has(disposal.lotId.value),
  );
  const currency = trade.pricePerUnit.currency;
  return {
    transactionId: trade.transactionId,
    disposals,
    proceeds: trade.quantity.valueAt(trade.pricePerUnit, "HALF_UP"),
    realisedGain: Money.total(disposals.map((disposal) => disposal.gain), currency),
    unmatchedQuantity: Quantity.ZERO,
    replayed: true,
  };
}

/**
 * Records a sale: consumes lots, books the transaction, writes the disposals.
 *
 * The order matters and is deliberate. Lots are selected **before** the
 * transaction is built, because `Sell` needs the disposals to compute the gain leg
 * that makes it balance — a gain that is derived from the postings cannot disagree
 * with them, which was the whole argument for double entry here.
 *
 * A lock-in is checked first and refuses the sale outright: an ELSS redemption
 * inside three years is not a tax question, it is an instruction the registrar
 * will not carry out.
 *
 * Round 2: the lot read, every lot-dependent guard and the writes share one unit
 * of work, so two concurrent sells cannot both consume the same units.
 */
export class RecordSell implements UseCase<RecordSellInput, RecordSellOutput> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly instruments: InstrumentRepository,
    private readonly journal: TransactionRepository,
    private readonly lots: LotRepository,
    private readonly defaultMethod: LotSelectionMethod = "FIFO",
    options: RecordSellOptions = {},
  ) {
    this.clock = options.clock ?? new SystemClock();
    this.transaction = options.transaction ?? passThroughTransaction(journal, lots);
    this.leased = options.leasedGrams ?? null;
  }

  private readonly clock: Clock;
  private readonly transaction: TradeTransaction;
  private readonly leased: LeasedGramsPort | null;

  async execute(input: RecordSellInput): Promise<Result<RecordSellOutput, AppError>> {
    if (!input.quantity.isPositive) {
      return Err(new ValidationError("A sale needs a positive quantity."));
    }
    const badKey = refuseBadIdempotencyKey(input.idempotencyKey);
    if (badKey) return Err(badKey);
    const future = refuseFutureTrade(input.tradedOn, this.clock);
    if (future) return Err(future);
    const badPrice = refuseNonPositivePrice(input.pricePerUnit);
    if (badPrice) return Err(badPrice);

    const instrument = await this.instruments.findById(input.userId, input.instrumentId);
    if (!instrument) return Err(new NotFoundError("Instrument", input.instrumentId.value));
    if (input.isRbiRedemption && !(instrument instanceof SovereignGoldBond)) {
      return Err(
        new ValidationError("Only a Sovereign Gold Bond can be redeemed with the RBI.", {
          isRbiRedemption: ["Only for a Sovereign Gold Bond"],
        }),
      );
    }

    const [holding, destination, seededChargeAccount, seededGainAccount] = await Promise.all([
      this.accounts.findById(input.userId, instrument.assetAccountId),
      this.accounts.findById(input.userId, input.toAccountId),
      this.accounts.findByCode(input.userId, AccountCode.parse(SystemAccountCodes.investingCharges)),
      this.accounts.findByCode(input.userId, AccountCode.parse("Income:Investing")),
    ]);
    if (!holding) return Err(new NotFoundError("Holding account", instrument.assetAccountId.value));
    if (!destination) return Err(new NotFoundError("Destination account", input.toAccountId.value));
    const unfitDestination = refuseUnfitCashAccount(destination, holding, "toAccountId");
    if (unfitDestination) return Err(unfitDestination);
    if (!seededGainAccount) return Err(new NotFoundError('System account "Income:Investing"'));
    const [chargeAccount, gainAccount] = await Promise.all([
      resolveCurrencyAccount(this.accounts, seededChargeAccount, instrument.currency),
      resolveCurrencyAccount(this.accounts, seededGainAccount, instrument.currency),
    ]);
    if (!gainAccount) return Err(new NotFoundError('System account "Income:Investing"'));

    const proceeds = input.quantity.valueAt(input.pricePerUnit, "HALF_UP");
    const captured = captureCharges(input.chargeBreakdown, input.charges, input.chargesStatus, input.taxCredit, instrument.currency);
    if (!captured.ok) return Err(captured.error);
    const { charges, breakdown, status: chargesStatus, taxCredit } = captured;
    const deductible = input.deductibleCharges ?? (breakdown ? deductibleOf(breakdown) : charges);
    if (deductible.isNegative || deductible.isGreaterThan(charges)) {
      return Err(new ValidationError("Deductible charges must lie between zero and the total charges.", { deductibleCharges: ["Out of range"] }));
    }
    const method = input.method ?? this.defaultMethod;
    const key = input.idempotencyKey;

    /** Every lot-dependent check, against the lots the transaction sees. */
    const plan = async (lots: LotRepository): Promise<SellPlan> => {
      const refuse = (error: AppError): SellPlan => ({ ok: false, error });
      const beforeSale = await refuseBeforeLatestSale(lots, input.userId, instrument.id, input.tradedOn);
      if (beforeSale) return refuse(beforeSale);

      // F1 at the source: only lots held on the sale date.
      const openLots = await lots.openLots(input.userId, instrument.id, input.tradedOn);
      if (openLots.length === 0) {
        const later = await lots.openLots(input.userId, instrument.id);
        return refuse(
          later.length > 0
            ? lotRefusal(new DomainError("LOT_SALE_BEFORE_ACQUISITION", "before acquisition"), instrument.symbol, input.tradedOn)!
            : new ValidationError(`There are no units of ${instrument.symbol} to sell.`),
        );
      }

      // The lock-in check, before anything is booked.
      for (const lot of openLots) {
        const blocked = instrument.disposalBlockedOn(lot.acquiredOn, input.tradedOn);
        if (blocked && lot.remaining.isGreaterThan(Quantity.ZERO)) {
          const unlocked = openLots.filter(
            (candidate) => instrument.disposalBlockedOn(candidate.acquiredOn, input.tradedOn) === null,
          );
          const available = Quantity.sum(unlocked.map((candidate) => candidate.remaining));
          if (input.quantity.isGreaterThan(available)) {
            return refuse(new ValidationError(blocked, { quantity: ["Locked in"] }));
          }
        }
      }

      // F35: leased grams are with the platform, not available to sell.
      if (this.leased && instrument.unit === "GRAM") {
        const held = Quantity.sum(openLots.map((lot) => lot.remaining));
        const leased = await this.leased.leasedGrams(input.userId, instrument.id);
        const available = held.minus(leased).isNegative ? Quantity.ZERO : held.minus(leased);
        if (input.quantity.isGreaterThan(available)) {
          return refuse(
            new ValidationError(
              `Only ${available.toDecimalString()} g of ${instrument.symbol} can be sold: ${leased.toDecimalString()} g of the ${held.toDecimalString()} g held is on an active lease. End or reduce the lease first, or sell less.`,
              { quantity: ["More than the unleased grams"] },
            ),
          );
        }
      }

      const book = new LotBook(strategyFor(method), instrument.currency);
      let result: ReturnType<LotBook["apply"]>;
      try {
        result = book.apply(openLots, {
          instrumentId: instrument.id,
          quantity: input.quantity,
          disposedOn: input.tradedOn,
          proceeds,
          sellCharges: charges,
          deductibleSellCharges: deductible,
          nominatedLotIds: input.nominatedLotIds?.map((id) => LotId.from(id)),
          // Batch A: the lot engine itself excludes locked-in lots under every method.
          lockedReason: (lot) => instrument.disposalBlockedOn(lot.acquiredOn, input.tradedOn),
        });
      } catch (error) {
        const refusal = lotRefusal(error, instrument.symbol, input.tradedOn);
        if (refusal) return refuse(refusal);
        throw error;
      }

      if (result.unmatchedQuantity.isPositive) {
        const later = (await lots.openLots(input.userId, instrument.id)).some((lot) => lot.acquiredOn.isAfter(input.tradedOn));
        if (later) {
          return refuse(lotRefusal(new DomainError("LOT_SALE_BEFORE_ACQUISITION", "before acquisition"), instrument.symbol, input.tradedOn)!);
        }
        return refuse(
          new ValidationError(
            `Only ${input.quantity.minus(result.unmatchedQuantity).toDecimalString()} units of ` +
              `${instrument.symbol} are held; the sale asks for ${input.quantity.toDecimalString()}. ` +
              `Short selling is not supported (P04).`,
          ),
        );
      }
      return { ok: true, result };
    };

    const run = () =>
      this.transaction(async ({ journal, lots, accounts }): Promise<Result<RecordSellOutput, AppError>> => {
        if (key && lots.findTradeByIdempotencyKey) {
          const existing = await lots.findTradeByIdempotencyKey(input.userId, key);
          if (existing) return existing.voided ? Err(voidedRetry(existing.tradedOn)) : Ok(await replayedSell(lots, input.userId, existing));
        }
        const planned = await plan(lots);
        if (!planned.ok) return Err(planned.error);
        const result = planned.result;

        const sell = Sell.record(
          {
            userId: input.userId,
            txnDate: input.tradedOn,
            description:
              input.narration ??
              `Sold ${instrument.formatQuantity(input.quantity)} of ${instrument.symbol}`,
            source: accountRef(holding),
            destination: accountRef(destination),
          },
          {
            instrumentId: instrument.id.value,
            disposals: result.disposals.map((disposal) => ({
              lotId: disposal.lotId?.value ?? "average-cost",
              quantity: disposal.quantity,
              /*
               * Cost **plus the buy charges attributed to these units**.
               *
               * The lot keeps the two apart because they are reported differently, but
               * the holding account was debited with both when the charge was
               * capitalised — so crediting only the price on the way out would leave
               * the charges stranded in the account forever, and a fully liquidated
               * position would never return to zero.
               */
              costBasis: disposal.costBasis.plus(disposal.buyCharges),
              acquiredOn: disposal.acquiredOn,
            })),
            proceeds,
            charges,
            deductibleCharges: deductible,
            chargeAccount: chargeAccount ? accountRef(chargeAccount.account) : null,
            holding: accountRef(holding),
            gainAccount: accountRef(gainAccount.account),
            taxCategory: instrument.taxProfile().category,
          },
        );

        // One unit of work (F3): posting, trade row, lots and matches land together.
        await insertPending(accounts ?? this.accounts, [chargeAccount, gainAccount]);
        await journal.save(sell);
        await lots.recordTrade(input.userId, {
          id: sell.id.value,
          instrumentId: instrument.id,
          side: "SELL",
          tradedOn: input.tradedOn,
          quantity: input.quantity,
          pricePerUnit: input.pricePerUnit,
          charges,
          transactionId: sell.id.value,
          settlementAccountId: destination.id.value,
          idempotencyKey: key ?? null,
          isRbiRedemption: input.isRbiRedemption ?? false,
          // F9: what a correction needs to re-match this sale the same way.
          lotMethod: method,
          deductibleCharges: deductible,
          chargeBreakdown: breakdown,
          chargesStatus,
          taxCredit,
        });
        await lots.saveLots(input.userId, result.lots);
        await lots.saveDisposals(input.userId, sell.id.value, result.disposals);
        return Ok({
          transactionId: sell.id.value,
          disposals: result.disposals,
          proceeds,
          realisedGain: result.totalGain,
          unmatchedQuantity: result.unmatchedQuantity,
        });
      });

    try {
      return await run();
    } catch (error) {
      if (key && isIdempotencyConflict(error) && this.lots.findTradeByIdempotencyKey) {
        const existing = await this.lots.findTradeByIdempotencyKey(input.userId, key);
        if (existing) return existing.voided ? Err(voidedRetry(existing.tradedOn)) : Ok(await replayedSell(this.lots, input.userId, existing));
      }
      throw error;
    }
  }
}

/* ═══ Opening positions ═══════════════════════════════════════════════ */

export interface RecordOpeningPositionInput {
  userId: UserId;
  instrumentId: InstrumentId;
  quantity: Quantity;
  /** The all-in amount paid, charges included. */
  invested: Money;
  /** GST and fees inside `invested`, kept on their own line. Ignored when `chargeBreakdown` is given. */
  charges?: Money;
  /** 0051: the same charges by component (metal: GST → gst, platform/making → other). */
  chargeBreakdown?: TradeChargeBreakdown;
  tradedOn: CalendarDate;
  narration?: string;
  /** F4: see {@link RecordBuyInput.idempotencyKey}. */
  idempotencyKey?: string;
}

export interface RecordOpeningPositionOutput {
  transactionId: string;
  lotId: string;
  replayed?: boolean;
}

/**
 * Records units already held before tracking began, against Opening Balances
 * rather than a cash account (the digital-metal OPENING path).
 *
 * Round 2 (review follow-up 4): this used to be three separate writes in the
 * server action with no transaction and no before-latest-sale guard. It is now
 * one unit of work with the same guards as `RecordBuy`.
 */
export class RecordOpeningPosition implements UseCase<RecordOpeningPositionInput, RecordOpeningPositionOutput> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly instruments: InstrumentRepository,
    private readonly journal: TransactionRepository,
    private readonly lots: LotRepository,
    options: TradeUseCaseOptions = {},
  ) {
    this.clock = options.clock ?? new SystemClock();
    this.transaction = options.transaction ?? passThroughTransaction(journal, lots);
  }

  private readonly clock: Clock;
  private readonly transaction: TradeTransaction;

  async execute(input: RecordOpeningPositionInput): Promise<Result<RecordOpeningPositionOutput, AppError>> {
    if (!input.quantity.isPositive) return Err(new ValidationError("Enter more than zero units.", { quantity: ["Must be more than zero"] }));
    if (!input.invested.isPositive) {
      return Err(new ValidationError("The amount paid must be more than zero.", { invested: ["Must be more than zero"] }));
    }
    const badKey = refuseBadIdempotencyKey(input.idempotencyKey);
    if (badKey) return Err(badKey);
    const future = refuseFutureTrade(input.tradedOn, this.clock);
    if (future) return Err(future);

    const instrument = await this.instruments.findById(input.userId, input.instrumentId);
    if (!instrument) return Err(new NotFoundError("Instrument", input.instrumentId.value));
    const captured = captureCharges(input.chargeBreakdown, input.charges, undefined, undefined, instrument.currency);
    if (!captured.ok) return Err(captured.error);
    const { charges, breakdown, status: chargesStatus } = captured;
    if (charges.isNegative || charges.isGreaterThanOrEqual(input.invested)) {
      return Err(
        new ValidationError("The GST and fees cannot be the whole amount invested.", { charges: ["Must be less than the amount paid."] }),
      );
    }
    const [holding, opening] = await Promise.all([
      this.accounts.findById(input.userId, instrument.assetAccountId),
      this.accounts.findByCode(input.userId, AccountCode.parse(SystemAccountCodes.openingBalances)),
    ]);
    if (!holding) return Err(new NotFoundError("Holding account", instrument.assetAccountId.value));
    if (!opening) return Err(new NotFoundError("Account", SystemAccountCodes.openingBalances));

    const position = OpeningPosition.record(
      {
        userId: input.userId,
        txnDate: input.tradedOn,
        description: input.narration ?? `Opening position: ${instrument.formatQuantity(input.quantity)} of ${instrument.symbol}`,
        source: accountRef(opening),
        destination: accountRef(holding),
      },
      { instrumentId: instrument.id.value, quantity: input.quantity, amount: input.invested, holding: accountRef(holding) },
    );
    const metalCost = input.invested.minus(charges);
    const lot = Lot.open({
      instrumentId: instrument.id,
      acquiredOn: input.tradedOn,
      originalQuantity: input.quantity,
      cost: metalCost,
      buyCharges: charges,
      nonDeductibleBuyCharges: breakdown ? nonDeductible(breakdown) : Money.zero(instrument.currency),
      openedByTransactionId: position.id.value,
    });
    const key = input.idempotencyKey;
    const replay = async (lots: LotRepository, existing: TradeRecordLike): Promise<Result<RecordOpeningPositionOutput, AppError>> => {
      if (existing.voided) return Err(voidedRetry(existing.tradedOn));
      const opened = await lots.lotsFromBuy(input.userId, existing.id);
      return Ok({ transactionId: existing.transactionId, lotId: opened[0]?.id.value ?? "", replayed: true });
    };

    try {
      return await this.transaction(async ({ journal, lots }): Promise<Result<RecordOpeningPositionOutput, AppError>> => {
        if (key && lots.findTradeByIdempotencyKey) {
          const existing = await lots.findTradeByIdempotencyKey(input.userId, key);
          if (existing) return replay(lots, existing);
        }
        const beforeSale = await refuseBeforeLatestSale(lots, input.userId, instrument.id, input.tradedOn);
        if (beforeSale) return Err(beforeSale);

        await journal.save(position);
        await lots.recordTrade(input.userId, {
          id: position.id.value,
          instrumentId: instrument.id,
          side: "BUY",
          tradedOn: input.tradedOn,
          quantity: input.quantity,
          // The rate paid for the units themselves; the charges stay on their own line.
          pricePerUnit: input.quantity.perUnit(metalCost),
          charges,
          transactionId: position.id.value,
          settlementAccountId: opening.id.value,
          idempotencyKey: key ?? null,
          chargeTreatment: "CAPITALISE",
          chargeBreakdown: breakdown,
          chargesStatus,
        });
        await lots.saveLots(input.userId, [lot]);
        return Ok({ transactionId: position.id.value, lotId: lot.id.value });
      });
    } catch (error) {
      if (key && isIdempotencyConflict(error) && this.lots.findTradeByIdempotencyKey) {
        const existing = await this.lots.findTradeByIdempotencyKey(input.userId, key);
        if (existing) return replay(this.lots, existing);
      }
      throw error;
    }
  }
}

/** What each method would realise, so a seller can choose with the numbers in view. */
export class CompareDisposalMethods
  implements UseCase<
    { userId: UserId; instrumentId: InstrumentId; quantity: Quantity; pricePerUnit: Money; tradedOn: CalendarDate },
    { comparison: readonly { method: LotSelectionMethod; gain: Money; costBasis: Money }[] }
  >
{
  constructor(
    private readonly instruments: InstrumentRepository,
    private readonly lots: LotRepository,
  ) {}

  async execute(input: {
    userId: UserId;
    instrumentId: InstrumentId;
    quantity: Quantity;
    pricePerUnit: Money;
    tradedOn: CalendarDate;
  }) {
    const instrument = await this.instruments.findById(input.userId, input.instrumentId);
    if (!instrument) return Err(new NotFoundError("Instrument", input.instrumentId.value));
    const openLots = await this.lots.openLots(input.userId, instrument.id);

    try {
      return Ok({
        comparison: LotBook.compare(
          openLots,
          {
            instrumentId: instrument.id,
            quantity: input.quantity,
            disposedOn: input.tradedOn,
            proceeds: input.quantity.valueAt(input.pricePerUnit, "HALF_UP"),
            sellCharges: Money.zero(instrument.currency),
            lockedReason: (lot) => instrument.disposalBlockedOn(lot.acquiredOn, input.tradedOn),
          },
          instrument.currency,
        ),
      });
    } catch (error) {
      const refusal = lotRefusal(error, instrument.symbol, input.tradedOn);
      if (refusal) return Err(refusal);
      throw error;
    }
  }
}

/* ═══ Valuation ═══════════════════════════════════════════════════════ */

export interface ValuePortfolioInput {
  userId: UserId;
  asOf: CalendarDate;
}

export interface ValuedPosition extends PositionSummary {
  readonly instrument: MarketInstrument;
  readonly instrumentId: InstrumentId;
  readonly averageCostPerUnit: Money | null;
  readonly pricedOn: CalendarDate | null;
  readonly unpricedReason: string | null;
  /** Native amounts converted to the app's reporting currency (INR). */
  readonly reportingCostBasis: Money | null;
  readonly reportingMarketValue: Money | null;
  readonly reportingRealisedGain: Money | null;
  readonly fxRate: Quantity | null;
  readonly fxRatedOn: CalendarDate | null;
  readonly fxIsStale: boolean;
  /** For a foreign holding: whose rate priced the trade-date INR cost. Null for INR holdings. */
  readonly fxCostBasis: FxCostBasisSource | null;
  /** Cost at today's rate − cost at trade-date rates: the part of the INR gain that is currency, not price. */
  readonly reportingCurrencyEffect: Money | null;
  /** Two providers disagreed on the price beyond the threshold (batch K). */
  readonly priceDiverged: boolean;
  /**
   * avg-buy-price-incl-excl-tax.md: the before-charges view. `costBasis` above is the
   * all-in (Net) cost; `costGross` is units × traded price only, same currency.
   */
  readonly costGross: Money;
  readonly reportingCostGross: Money | null;
  /** Realised P/L after every charge, STT included (native). `realisedGain` stays the taxable figure. */
  readonly realisedNet: Money;
  /** Realised P/L before any charge (native). */
  readonly realisedGross: Money;
  readonly reportingRealisedNet: Money | null;
  readonly reportingRealisedGross: Money | null;
  /** Open lots whose buy recorded no charges (UNKNOWN) / one fused total (FUSED). */
  readonly unknownChargeLots: number;
  readonly fusedChargeLots: number;
}

export interface ValuePortfolioOutput {
  readonly valued: readonly ValuedPosition[];
  readonly totalCost: Money | null;
  readonly totalMarketValue: Money | null;
  readonly unrealisedGain: Money | null;
  readonly realisedGain: Money | null;
  readonly income: Money;
  readonly absoluteReturn: Percentage | null;
  readonly unpricedPositions: readonly string[];
  readonly stalePositions: readonly string[];
  readonly unconvertedPositions: readonly string[];
  readonly divergedPositions: readonly string[];
  /** Before-charges view of the totals; null where any part could not be converted or priced. */
  readonly totalCostGross?: Money | null;
  readonly unrealisedGross?: Money | null;
  readonly realisedNet?: Money | null;
  readonly realisedGross?: Money | null;
  /** Open lots across the portfolio whose charges were not recorded / saved fused. */
  readonly chargesCoverage?: { readonly unknownLots: number; readonly fusedLots: number };
}

/** Open instruments, plus closed ones sold after the as-of date (they were still held then). */
export function heldAsOf<I extends { readonly isClosed: boolean; readonly id: { readonly value: string } }>(listed: readonly I[], laterDisposals: readonly Disposal[]): I[] {
  const soldLater = new Set(laterDisposals.map((d) => d.instrumentId.value));
  return listed.filter((instrument) => !instrument.isClosed || soldLater.has(instrument.id.value));
}

/**
 * The lots as they stood at the end of `asOf`: a lot bought after it did not
 * exist yet, and units sold after it were still held. For today this returns
 * the lots unchanged. A sale not traced to a lot (`lotId` null) cannot be put
 * back and is ignored.
 */
export function lotsAsOf(lots: readonly Lot[], laterDisposals: readonly Disposal[], asOf: CalendarDate): Lot[] {
  return lots
    .filter((lot) => lot.acquiredOn.isOnOrBefore(asOf))
    .map((lot) => {
      const back = laterDisposals
        .filter((d) => d.lotId !== null && d.lotId.equals(lot.id) && d.disposedOn.isAfter(asOf))
        .reduce((q, d) => q.plus(d.quantity), Quantity.ZERO);
      if (back.isZero) return lot;
      const remaining = lot.remaining.plus(back);
      const capped = remaining.compareTo(lot.props.originalQuantity) > 0 ? lot.props.originalQuantity : remaining;
      return Lot.rehydrate({ ...lot.props, remainingQuantity: capped });
    });
}

/**
 * Values every position through the price ladder.
 *
 * Staleness is carried all the way to the caller rather than being resolved here,
 * because "this price is four days old" is a fact the user must see: a portfolio
 * that silently uses last Tuesday's close during a market holiday is right, and
 * one that does it during an outage is not, and only the user knows which.
 */
export class ValuePortfolio implements UseCase<ValuePortfolioInput, ValuePortfolioOutput> {
  constructor(
    private readonly instruments: InstrumentRepository,
    private readonly lots: LotRepository,
    private readonly prices: PriceLookup,
    private readonly converter?: ReportingCurrencyConverter,
  ) {}

  /**
   * Converts to the reporting currency at the rate for `on` (F25/F26), or null.
   * The source says whether the rate was the user's own or a provider close.
   */
  async toReporting(
    amount: Money,
    on: CalendarDate,
    userId: UserId,
  ): Promise<{ amount: Money; source: FxCostBasisSource | null } | null> {
    if (amount.currency.code === Currency.reporting.code) return { amount, source: null };
    if (!this.converter) return null;
    const converted = await this.converter.convert(amount, Currency.reporting, on, userId);
    if (!converted.ok) return null;
    return {
      amount: converted.value.amount,
      source: converted.value.resolution.userAsserted ? "USER_RATE" : "PROVIDER_APPROXIMATE",
    };
  }

  /** A disposal's gain in INR: net proceeds at the sale-date rate − cost at the purchase-date rate (F26). */
  async realisedInReporting(disposal: Disposal, userId: UserId): Promise<Money | null> {
    if (disposal.gain.currency.code === Currency.reporting.code) return disposal.gain;
    const cost = disposal.costBasis.plus(disposal.buyCharges);
    const net = disposal.gain.plus(cost);
    const [proceeds, basis] = await Promise.all([
      this.toReporting(net, disposal.disposedOn, userId),
      this.toReporting(cost, disposal.acquiredOn, userId),
    ]);
    return proceeds && basis ? proceeds.amount.minus(basis.amount) : null;
  }

  /** Realised Net and Gross of one disposal in INR, proceeds at the sale date and cost at purchase (F26). */
  async realisedViewsInReporting(disposal: Disposal, userId: UserId): Promise<{ net: Money; gross: Money } | null> {
    const views = realisedViews(disposal);
    if (disposal.proceeds.currency.code === Currency.reporting.code) return { net: views.net, gross: views.gross };
    const sellCharges = views.charges.minus(disposal.buyCharges);
    const [proceeds, netProceeds, cost, costAllIn] = await Promise.all([
      this.toReporting(disposal.proceeds, disposal.disposedOn, userId),
      this.toReporting(disposal.proceeds.minus(sellCharges), disposal.disposedOn, userId),
      this.toReporting(disposal.costBasis, disposal.acquiredOn, userId),
      this.toReporting(disposal.costBasis.plus(disposal.buyCharges), disposal.acquiredOn, userId),
    ]);
    if (!proceeds || !netProceeds || !cost || !costAllIn) return null;
    return { net: netProceeds.amount.minus(costAllIn.amount), gross: proceeds.amount.minus(cost.amount) };
  }

  async execute(input: ValuePortfolioInput): Promise<Result<ValuePortfolioOutput, AppError>> {
    const [listed, allDisposals, laterDisposals] = await Promise.all([
      this.instruments.list(input.userId, { includeClosed: true }),
      this.lots.disposalsWithin(input.userId, CalendarDate.parse("1900-01-01"), input.asOf),
      this.lots.disposalsWithin(input.userId, input.asOf.plusDays(1), CalendarDate.parse("9999-12-31")),
    ]);
    // A holding closed today still counts on a past date if it was sold after
    // that date. For today there are no later sales, so this equals the open list.
    const held = heldAsOf(listed, laterDisposals);
    const todayRate = async (amount: Money): Promise<Money | null> =>
      (await this.toReporting(amount, input.asOf, input.userId))?.amount ?? null;

    const valued = await Promise.all(
      held.map(async (instrument): Promise<ValuedPosition> => {
        const [all, positionTrades] = await Promise.all([
          this.lots.allLots(input.userId, instrument.id),
          // Partial test doubles may not implement it; statuses then read as unknown-to-caller.
          typeof this.lots.tradesFor === "function" ? this.lots.tradesFor(input.userId, instrument.id) : Promise.resolve([]),
        ]);
        const open = lotsAsOf(all, laterDisposals, input.asOf).filter((lot) => !lot.isExhausted);
        const position = LotBook.openPosition(open, instrument.currency);
        const statusByTrade = new Map(positionTrades.map((trade) => [trade.id, trade.chargesStatus ?? null]));
        const views = costViews(
          openLotViews(open, (lot) => statusByTrade.get(lot.props.openedByTransactionId) ?? null),
          instrument.currency,
        );
        // Capture the full resolution so a provider disagreement (batch K) is not lost.
        let priceDiverged = false;
        const capturing: PriceLookup = {
          priceOn: async (ref, asOf, quoteType) => {
            const resolved = await this.prices.priceOn(ref, asOf, quoteType);
            priceDiverged = Boolean((resolved as { diverged?: boolean }).diverged);
            return resolved;
          },
        };
        const valuation = await instrument.valueOn(position.quantity, input.asOf, capturing);

        const realisedForThis = allDisposals.filter((disposal) =>
          disposal.instrumentId.equals(instrument.id),
        );

        const costBasis = position.cost.plus(position.charges);
        const realisedGain = Money.total(
          realisedForThis.map((disposal) => disposal.gain),
          instrument.currency,
        );
        const realisedTotals = totalRealised(realisedForThis.map((disposal) => realisedViews(disposal)), instrument.currency);
        const isForeign = instrument.currency.code !== Currency.reporting.code;
        const fx = !isForeign || !this.converter
          ? null
          : await this.converter.convert(
              Money.fromRupees("1", instrument.currency),
              Currency.reporting,
              input.asOf,
              input.userId,
            );

        // F26: INR cost per lot at its own trade-date rate, never today's.
        let reportingCostBasis: Money | null = costBasis;
        let fxCostBasis: FxCostBasisSource | null = null;
        let reportingCurrencyEffect: Money | null = null;
        let reportingRealisedGain: Money | null = realisedGain;
        let reportingCostGross: Money | null = views.costGross;
        let reportingRealisedNet: Money | null = realisedTotals.net;
        let reportingRealisedGross: Money | null = realisedTotals.gross;
        if (isForeign) {
          const grossCosts = await Promise.all(open.map((lot) => this.toReporting(lot.remainingCost, lot.acquiredOn, input.userId)));
          reportingCostGross = grossCosts.some((cost) => cost === null)
            ? null
            : Money.total(grossCosts.map((cost) => cost!.amount), Currency.reporting);
          const realisedPairs = await Promise.all(realisedForThis.map((d) => this.realisedViewsInReporting(d, input.userId)));
          const pairsOk = realisedPairs.every((pair) => pair !== null);
          reportingRealisedNet = pairsOk ? Money.total(realisedPairs.map((pair) => pair!.net), Currency.reporting) : null;
          reportingRealisedGross = pairsOk ? Money.total(realisedPairs.map((pair) => pair!.gross), Currency.reporting) : null;
          const lotCosts = await Promise.all(
            open.map((lot) => this.toReporting(lot.remainingCost.plus(lot.remainingCharges), lot.acquiredOn, input.userId)),
          );
          if (lotCosts.some((cost) => cost === null)) {
            reportingCostBasis = null;
          } else {
            reportingCostBasis = Money.total(lotCosts.map((cost) => cost!.amount), Currency.reporting);
            fxCostBasis = lotCosts.length > 0 && lotCosts.every((cost) => cost!.source === "USER_RATE")
              ? "USER_RATE"
              : "PROVIDER_APPROXIMATE";
            const atToday = await todayRate(costBasis);
            reportingCurrencyEffect = atToday ? atToday.minus(reportingCostBasis) : null;
          }
          const gains = await Promise.all(realisedForThis.map((d) => this.realisedInReporting(d, input.userId)));
          reportingRealisedGain = gains.some((gain) => gain === null)
            ? null
            : Money.total(gains as Money[], Currency.reporting);
        }

        return {
          instrument,
          instrumentId: instrument.id,
          label: instrument.symbol,
          quantity: position.quantity,
          costBasis,
          marketValue: valuation.value,
          realisedGain,
          income: Money.zero(instrument.currency),
          isStale: valuation.isStale,
          averageCostPerUnit: position.averageCostPerUnit,
          pricedOn: valuation.pricedOn,
          unpricedReason: valuation.unpricedReason,
          reportingCostBasis,
          reportingMarketValue: valuation.value ? await todayRate(valuation.value) : null,
          reportingRealisedGain,
          fxRate: fx?.ok ? fx.value.resolution.rate : null,
          fxRatedOn: fx?.ok ? fx.value.resolution.ratedOn : null,
          fxIsStale: fx?.ok ? fx.value.resolution.isStale : isForeign,
          fxCostBasis,
          reportingCurrencyEffect,
          priceDiverged,
          costGross: views.costGross,
          reportingCostGross,
          realisedNet: realisedTotals.net,
          realisedGross: realisedTotals.gross,
          reportingRealisedNet,
          reportingRealisedGross,
          unknownChargeLots: views.unknownChargeLots,
          fusedChargeLots: views.fusedChargeLots,
        };
      }),
    );

    const withHoldings = valued.filter((position) => !position.quantity.isZero);
    const unconverted = withHoldings.filter((position) =>
      position.reportingCostBasis === null || (position.marketValue !== null && position.reportingMarketValue === null));
    const unpriced = withHoldings.filter((position) => position.marketValue === null);
    const totalCost = withHoldings.some((position) => position.reportingCostBasis === null)
      ? null
      : Money.total(withHoldings.map((position) => position.reportingCostBasis!), Currency.reporting);
    const totalMarketValue = unpriced.length > 0 || unconverted.length > 0
      || withHoldings.some((position) => position.reportingMarketValue === null)
      ? null
      : Money.total(withHoldings.map((position) => position.reportingMarketValue!), Currency.reporting);
    const convertedDisposalGains = await Promise.all(
      allDisposals.map((disposal) => this.realisedInReporting(disposal, input.userId)),
    );
    const realisedGain = convertedDisposalGains.some((gain) => gain === null)
      ? null
      : Money.total(convertedDisposalGains as Money[], Currency.reporting);
    const figures = returnFigures({ costOfHoldings: totalCost, marketValue: totalMarketValue, realisedGain });
    const totalCostGross = withHoldings.some((position) => position.reportingCostGross === null)
      ? null
      : Money.total(withHoldings.map((position) => position.reportingCostGross!), Currency.reporting);
    const realisedPairs = await Promise.all(allDisposals.map((d) => this.realisedViewsInReporting(d, input.userId)));
    const realisedOk = realisedPairs.every((pair) => pair !== null);
    const chargesCoverage = {
      unknownLots: withHoldings.reduce((n, position) => n + position.unknownChargeLots, 0),
      fusedLots: withHoldings.reduce((n, position) => n + position.fusedChargeLots, 0),
    };

    return Ok({
      valued: withHoldings,
      totalCost,
      totalMarketValue,
      unrealisedGain: figures.unrealisedGain,
      realisedGain,
      income: Money.zero(Currency.reporting),
      absoluteReturn: figures.absoluteReturn,
      unpricedPositions: unpriced.map((position) => position.label),
      stalePositions: withHoldings
        .filter((position) => position.isStale || (position.fxRate !== null && position.fxIsStale))
        .map((position) => position.label),
      unconvertedPositions: unconverted.map((position) => position.label),
      divergedPositions: withHoldings.filter((position) => position.priceDiverged).map((position) => position.label),
      totalCostGross,
      unrealisedGross: totalCostGross && totalMarketValue ? totalMarketValue.minus(totalCostGross) : null,
      realisedNet: realisedOk ? Money.total(realisedPairs.map((pair) => pair!.net), Currency.reporting) : null,
      realisedGross: realisedOk ? Money.total(realisedPairs.map((pair) => pair!.gross), Currency.reporting) : null,
      chargesCoverage,
    });
  }
}

/* ═══ Returns ═════════════════════════════════════════════════════════ */

export interface PortfolioReturnsInput {
  userId: UserId;
  asOf: CalendarDate;
  /** Restrict to one instrument, for a drill-down. */
  instrumentId?: InstrumentId;
}

export interface PortfolioReturnsOutput {
  readonly xirr: Xirr;
  /**
   * Every rupee that went in, gross ("gross invested"). Not "invested": that
   * label means the cost of the units still held (see {@link returnFigures}).
   */
  readonly invested: Money;
  /** Every rupee that came back out — sale proceeds, dividends, coupons. */
  readonly withdrawn: Money;
  readonly currentValue: Money | null;
  /** Cost of the scoped units still held, in INR (F27's "invested"). */
  readonly costOfHoldings: Money | null;
  /**
   * The shared definition (F27): unrealised gain ÷ cost of holdings. Realised gain
   * is a separate figure; XIRR is the measure that accounts for every flow.
   */
  readonly absoluteReturn: Percentage | null;
  readonly flows: readonly Cashflow[];
  /** Postings that could not be converted to INR on their own date (F25). */
  readonly unconvertedFlows: readonly string[];
}

/**
 * Money-weighted return over the actual cashflows the ledger holds.
 *
 * The flows come from the transactions' own `cashflows()` hook — the fourth of the
 * four polymorphic questions — so a new transaction type contributes to returns
 * without this use case being told about it. The closing market value is appended
 * as a synthetic inflow, which is what makes an open position's XIRR meaningful.
 */
export class PortfolioReturns implements UseCase<PortfolioReturnsInput, PortfolioReturnsOutput> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly instruments: InstrumentRepository,
    private readonly journal: TransactionRepository,
    private readonly valuePortfolio: ValuePortfolio,
  ) {}

  async execute(input: PortfolioReturnsInput): Promise<Result<PortfolioReturnsOutput, AppError>> {
    const held = await this.instruments.list(input.userId, { includeClosed: true });
    const wanted = input.instrumentId
      ? held.filter((instrument) => instrument.id.equals(input.instrumentId!))
      : held;
    if (wanted.length === 0) {
      return Err(new ValidationError("There are no instruments to compute a return for."));
    }

    const accountIds = wanted.map((instrument) => instrument.assetAccountId);
    const page = await this.journal.find(input.userId, {
      accountIds,
      range: DateRange.of(CalendarDate.parse("1900-01-01"), input.asOf),
      limit: Count(20_000),
    });

    /*
     * The flows come from the **postings**, not from `Transaction.cashflows()`.
     *
     * That is a concession to a Phase 1 decision and worth naming rather than
     * working around silently: a transaction read back from the database rehydrates
     * as `StoredTransaction`, which deliberately does not pretend to be the
     * subclass that wrote it — a `Sell` needs the lots it consumed, and inventing
     * them would invent a cost basis. The consequence is that the fourth
     * polymorphic hook, `cashflows()`, is unavailable after a round trip.
     *
     * The postings can answer the same question without guessing. For a trade, the
     * cash leg is the posting on an account *outside* the holding set: a credit to
     * a bank account is money leaving the investor (negative), a debit is money
     * arriving. That is the sign convention `Cashflow` documents, derived from the
     * ledger rather than from a lost type.
     */
    const holdingIds = new Set(accountIds.map((id) => id.value));
    const allAccounts = await this.accounts.list(input.userId, { includeClosed: true });
    const typeById = new Map(allAccounts.map((account) => [account.id.value, account.type]));

    const flows: Cashflow[] = [];
    const unconvertedFlows: string[] = [];
    let invested = Money.zero(Currency.reporting);
    let withdrawn = Money.zero(Currency.reporting);
    for (const txn of page.transactions) {
      if (txn.txnDate.isAfter(input.asOf)) continue;
      for (const posting of txn.postings()) {
        if (holdingIds.has(posting.accountId.value)) continue;
        const type = typeById.get(posting.accountId.value);
        if (!type?.isBalanceSheet) continue;

        const native = posting.isDebit ? posting.amount : posting.amount.negated();
        // F25: a USD posting is converted at its own date; it is never added to INR.
        const converted = await this.valuePortfolio.toReporting(native, txn.txnDate, input.userId);
        if (!converted) {
          unconvertedFlows.push(`${txn.txnDate.toISO()} ${native.currency.code} ${txn.description}`);
          continue;
        }
        const amount = converted.amount;
        flows.push({ on: txn.txnDate, amount, note: txn.description });
        if (amount.isNegative) invested = invested.plus(amount.negated());
        else withdrawn = withdrawn.plus(amount);
      }
    }

    const valuation = await this.valuePortfolio.execute({ userId: input.userId, asOf: input.asOf });
    if (!valuation.ok) return valuation;

    const relevant = input.instrumentId
      ? valuation.value.valued.filter((position) => position.instrumentId.equals(input.instrumentId!))
      : valuation.value.valued;
    const anyUnpriced = relevant.some((position) => position.reportingMarketValue === null);
    const currentValue = anyUnpriced
      ? null
      : Money.total(relevant.map((position) => position.reportingMarketValue!), Currency.reporting);
    const costOfHoldings = relevant.some((position) => position.reportingCostBasis === null)
      ? null
      : Money.total(relevant.map((position) => position.reportingCostBasis!), Currency.reporting);

    if (currentValue && currentValue.isPositive) {
      flows.push({ on: input.asOf, amount: currentValue, note: "Closing market value" });
    }

    // F24/F25: without the closing value, or with a flow left out, the IRR of what
    // remains is a different (and wrong) number. Say why instead of showing it.
    const unpricedLabels = relevant.filter((p) => p.reportingMarketValue === null).map((p) => p.label);
    const rate: Xirr = unconvertedFlows.length > 0
      ? {
          ok: false,
          reason: "UNCONVERTED_CURRENCY",
          because: `${unconvertedFlows.length} cashflow(s) could not be converted to ${Currency.reporting.code} on their own dates.`,
        }
      : anyUnpriced
        ? {
            ok: false,
            reason: "INCOMPLETE_VALUATION",
            because: `There is no closing value for: ${unpricedLabels.join(", ")}.`,
          }
        : xirr(flows);

    const figures = returnFigures({ costOfHoldings, marketValue: currentValue });
    return Ok({
      xirr: rate,
      invested,
      withdrawn,
      currentValue,
      costOfHoldings,
      absoluteReturn: unconvertedFlows.length > 0 ? null : figures.absoluteReturn,
      flows,
      unconvertedFlows,
    });
  }
}

/* ═══ Corporate actions ═══════════════════════════════════════════════ */

export type InvestmentMetricUnavailableReason =
  | "INCOMPLETE_VALUATION"
  | "UNCONVERTED_CURRENCY"
  | "XIRR_UNDEFINED"
  | "INCOME_INPUTS_UNVERIFIED"
  | "TOTAL_GAIN_REQUIRES_INCOME"
  | "TWR_BOUNDARY_VALUATIONS_UNAVAILABLE";

export interface InvestmentMetricContext {
  readonly scope: "PORTFOLIO";
  readonly period: { readonly from: "INCEPTION"; readonly through: string };
  readonly asOf: string;
  readonly provenance: readonly string[];
}

export type InvestmentMetric =
  | (InvestmentMetricContext & {
      readonly status: "AVAILABLE";
      readonly unit: "MONEY" | "PERCENTAGE";
      readonly value: string;
      readonly currency: string | null;
    })
  | (InvestmentMetricContext & {
      readonly status: "UNAVAILABLE";
      readonly unit: "MONEY" | "PERCENTAGE";
      readonly currency: string | null;
      readonly reason: InvestmentMetricUnavailableReason;
      readonly message: string;
    });

export interface InvestmentWorkspacePosition {
  readonly instrumentId: string;
  readonly symbol: string;
  readonly name: string;
  readonly platformName: string | null;
  readonly kind: InstrumentKind;
  /** Derived from the concrete instrument, so a gold ETF is metal exposure. */
  readonly assetFamily: AssetGroup;
  readonly quantity: string;
  readonly nativeCurrency: string;
  readonly costBasis: { readonly amount: string; readonly currency: string } | null;
  readonly marketValue: { readonly amount: string; readonly currency: string } | null;
  readonly realisedGain: { readonly amount: string; readonly currency: string } | null;
  readonly pricedOn: string | null;
  readonly marketValueStatus?:
    | "AVAILABLE"
    | "NATIVE_PRICE_UNAVAILABLE"
    | "REPORTING_CURRENCY_CONVERSION_UNAVAILABLE";
  readonly isStale: boolean;
  readonly unavailableReason: string | null;
}

export interface InvestmentWorkspaceOutput {
  readonly asOf: string;
  readonly reportingCurrency: string;
  readonly positions: readonly InvestmentWorkspacePosition[];
  readonly dataQuality: {
    readonly status: "COMPLETE" | "STALE" | "PARTIAL";
    readonly unpricedPositions: readonly string[];
    readonly stalePositions: readonly string[];
    readonly unconvertedPositions: readonly string[];
    readonly divergedPositions: readonly string[];
    /** investments-v3 AC6: dividends the ledger cannot link to an instrument — listed, never guessed or added. */
    readonly unlinkedIncome: readonly {
      readonly transactionId: string;
      readonly on: string;
      readonly amount: { readonly amount: string; readonly currency: string };
      readonly description: string;
    }[];
  };
  /** Every rupee that went in from cash, gross — kept apart from "invested" (F27). */
  readonly grossInvested: InvestmentMetric;
  readonly metrics: {
    /** Cost of the units still held (F27). */
    readonly investedAmount: InvestmentMetric;
    readonly marketValue: InvestmentMetric;
    readonly unrealisedPnl: InvestmentMetric;
    readonly realisedPnl: InvestmentMetric;
    readonly income: InvestmentMetric;
    readonly totalInvestmentGain: InvestmentMetric;
    readonly absoluteReturn: InvestmentMetric;
    readonly xirr: InvestmentMetric;
    readonly twr: InvestmentMetric;
  };
}

/** JSON-safe facts for the investment routes. Unsupported metrics say why. */
export class InvestmentWorkspace implements UseCase<ValuePortfolioInput, InvestmentWorkspaceOutput> {
  constructor(
    private readonly valuation: ValuePortfolio,
    private readonly returns: PortfolioReturns,
    private readonly institutions: InstitutionRepository,
    /** investments-v3 Phase 1: income and total gain. Absent → both stay UNAVAILABLE, as before. */
    private readonly investmentReturns?: { execute(input: ValuePortfolioInput): Promise<Result<InvestmentReturnsView, AppError>> },
  ) {}

  async execute(input: ValuePortfolioInput): Promise<Result<InvestmentWorkspaceOutput, AppError>> {
    const [valuation, returns, institutions, returnsView] = await Promise.all([
      this.valuation.execute(input),
      this.returns.execute(input),
      this.institutions.list(input.userId, { includeArchived: true }),
      this.investmentReturns ? this.investmentReturns.execute(input) : Promise.resolve(null),
    ]);
    if (!valuation.ok) return valuation;
    if (!returns.ok) return returns;
    if (returnsView && !returnsView.ok) return returnsView;
    const view = returnsView?.value ?? null;
    const platformNames = new Map(institutions.map((institution) => [institution.id.value, institution.name]));

    const asOf = input.asOf.toISO();
    const context = (provenance: readonly string[]): InvestmentMetricContext => ({
      scope: "PORTFOLIO",
      period: { from: "INCEPTION", through: asOf },
      asOf,
      provenance,
    });
    const money = (value: Money, provenance: readonly string[]): InvestmentMetric => ({
      status: "AVAILABLE",
      unit: "MONEY",
      value: value.toDecimalString(),
      currency: value.currency.code,
      ...context(provenance),
    });
    const percent = (value: Percentage, provenance: readonly string[]): InvestmentMetric => ({
      status: "AVAILABLE",
      unit: "PERCENTAGE",
      value: value.toFixed(6),
      currency: null,
      ...context(provenance),
    });
    const unavailable = (
      unit: "MONEY" | "PERCENTAGE",
      reason: InvestmentMetricUnavailableReason,
      message: string,
      provenance: readonly string[],
    ): InvestmentMetric => ({
      status: "UNAVAILABLE",
      unit,
      currency: unit === "MONEY" ? Currency.reporting.code : null,
      reason,
      message,
      ...context(provenance),
    });
    const valuationSources = ["lot_repository.open_lots", "price_lookup.as_of", "reporting_currency_converter"];
    const returnSources = ["ledger.transaction_postings", "closing_market_value", "domain.portfolio.xirr"];
    const incomeSources = ["ledger.receipts_linked_by_corporate_action", "instrument_incomes", "domain.investment_returns.instrument_linked_receipts"];
    const missingValuation = unavailable(
      "MONEY",
      valuation.value.unconvertedPositions.length ? "UNCONVERTED_CURRENCY" : "INCOMPLETE_VALUATION",
      valuation.value.unconvertedPositions.length
        ? `Reporting-currency conversion is unavailable for: ${valuation.value.unconvertedPositions.join(", ")}.`
        : `A complete market value is unavailable for: ${valuation.value.unpricedPositions.join(", ")}.`,
      valuationSources,
    );

    return Ok({
      asOf,
      reportingCurrency: Currency.reporting.code,
      positions: valuation.value.valued.map((position) => {
        const nativePriceUnavailable = position.marketValue === null;
        const reportingConversionUnavailable = !nativePriceUnavailable && position.reportingMarketValue === null;
        return {
          instrumentId: position.instrumentId.value,
          symbol: position.instrument.symbol,
          name: position.instrument.name,
          platformName: position.instrument.institutionId
            ? platformNames.get(position.instrument.institutionId.value) ?? null
            : null,
          kind: position.instrument.kind,
          assetFamily: groupOf(position.instrument),
          quantity: position.quantity.toDecimalString(),
          nativeCurrency: position.instrument.currency.code,
          costBasis: position.reportingCostBasis
            ? { amount: position.reportingCostBasis.toDecimalString(), currency: position.reportingCostBasis.currency.code }
            : null,
          marketValue: position.reportingMarketValue
            ? { amount: position.reportingMarketValue.toDecimalString(), currency: position.reportingMarketValue.currency.code }
            : null,
          realisedGain: position.reportingRealisedGain
            ? { amount: position.reportingRealisedGain.toDecimalString(), currency: position.reportingRealisedGain.currency.code }
            : null,
          pricedOn: position.pricedOn?.toISO() ?? null,
          marketValueStatus: nativePriceUnavailable
            ? "NATIVE_PRICE_UNAVAILABLE" as const
            : reportingConversionUnavailable
              ? "REPORTING_CURRENCY_CONVERSION_UNAVAILABLE" as const
              : "AVAILABLE" as const,
          isStale: position.isStale || (position.fxRate !== null && position.fxIsStale),
          unavailableReason: nativePriceUnavailable
            ? position.unpricedReason ?? "A native-currency price is unavailable."
            : reportingConversionUnavailable
              ? `A ${position.instrument.currency.code} market value is available, but conversion to ${Currency.reporting.code} is unavailable.`
              : null,
        };
      }),
      dataQuality: {
        status: valuation.value.unpricedPositions.length || valuation.value.unconvertedPositions.length
          || (valuation.value.divergedPositions ?? []).length || (returns.value.unconvertedFlows ?? []).length
          ? "PARTIAL"
          : valuation.value.stalePositions.length ? "STALE" : "COMPLETE",
        unpricedPositions: valuation.value.unpricedPositions,
        stalePositions: valuation.value.stalePositions,
        unconvertedPositions: valuation.value.unconvertedPositions,
        divergedPositions: valuation.value.divergedPositions ?? [],
        unlinkedIncome: (view?.dataQuality.unlinkedIncome ?? []).map((row) => ({
          transactionId: row.sourceTransactionId,
          on: row.on.toISO(),
          amount: { amount: row.amount.toDecimalString(), currency: row.amount.currency.code },
          description: row.description,
        })),
      },
      grossInvested: (returns.value.unconvertedFlows ?? []).length
          ? unavailable("MONEY", "UNCONVERTED_CURRENCY", `Cashflows could not be converted: ${(returns.value.unconvertedFlows ?? []).join("; ")}.`, ["ledger.transaction_postings"])
          : money(returns.value.invested, ["ledger.transaction_postings"]),
      metrics: {
        investedAmount: valuation.value.totalCost
          ? money(valuation.value.totalCost, ["lot_repository.open_lots", "reporting_currency_converter.trade_date"])
          : unavailable("MONEY", "UNCONVERTED_CURRENCY", `The trade-date ${Currency.reporting.code} cost is unavailable for: ${valuation.value.unconvertedPositions.join(", ")}.`, ["lot_repository.open_lots"]),
        marketValue: valuation.value.totalMarketValue ? money(valuation.value.totalMarketValue, valuationSources) : missingValuation,
        unrealisedPnl: valuation.value.unrealisedGain ? money(valuation.value.unrealisedGain, valuationSources) : missingValuation,
        realisedPnl: valuation.value.realisedGain
          ? money(valuation.value.realisedGain, ["lot_repository.disposals_since_inception"])
          : unavailable("MONEY", "UNCONVERTED_CURRENCY", "A realised disposal cannot be converted to the reporting currency.", ["lot_repository.disposals_since_inception"]),
        income: view?.income
          ? money(view.income, incomeSources)
          : unavailable("MONEY", "INCOME_INPUTS_UNVERIFIED", view
            ? `Income receipts could not be converted: ${view.dataQuality.unconvertedIncome.join("; ")}.`
            : "The ledger does not yet classify investment income by instrument and portfolio scope.", view ? incomeSources : ["ledger.investment_income_mapping_missing"]),
        // Rule "unrealised-plus-realised-plus-income": realised here is net of every charge (STT included).
        totalInvestmentGain: view?.statement.ok
          ? money(view.statement.value.totalReturn, [...valuationSources, "lot_repository.disposals_since_inception.net_of_charges", ...incomeSources])
          : unavailable("MONEY", "TOTAL_GAIN_REQUIRES_INCOME", view && !view.statement.ok
            ? view.statement.error.message
            : "Total investment gain requires verified portfolio-scoped investment income.", [...valuationSources, "lot_repository.disposals_since_inception", "ledger.investment_income_mapping_missing"]),
        absoluteReturn: valuation.value.absoluteReturn
          ? percent(valuation.value.absoluteReturn, valuationSources)
          : unavailable("PERCENTAGE", "INCOMPLETE_VALUATION", "A complete closing valuation and the cost of holdings are required.", valuationSources),
        xirr: returns.value.xirr.ok
          ? percent(returns.value.xirr.rate.percent, returnSources)
          : unavailable(
              "PERCENTAGE",
              returns.value.xirr.reason === "INCOMPLETE_VALUATION" || returns.value.xirr.reason === "UNCONVERTED_CURRENCY"
                ? returns.value.xirr.reason
                : "XIRR_UNDEFINED",
              returns.value.xirr.because,
              returnSources,
            ),
        twr: unavailable("PERCENTAGE", "TWR_BOUNDARY_VALUATIONS_UNAVAILABLE", "Valuations immediately before and after every external cashflow are not stored.", ["valuation_history.boundaries_missing", "domain.portfolio.trueTwr"]),
      },
    });
  }
}

export interface ApplyCorporateActionInput {
  userId: UserId;
  action: CorporateAction;
  /** Where cash lands or comes from, when the action moves any. */
  cashAccountId?: AccountId;
}

export interface ApplyCorporateActionOutput {
  lotsAfter: number;
  quantityAfter: Quantity;
  cashMoved: Money;
  transactionIds: readonly string[];
}

/** The repositories a corporate action writes through, bound to one DB transaction (F30). */
export interface CorporateActionWriteRepositories {
  readonly journal: TransactionRepository | null;
  readonly lots: LotRepository;
  readonly actions: CorporateActionRepository;
}

/** One unit of work for a corporate action: lots, ledger posting and action row commit together. */
export type CorporateActionTransaction = <T>(
  work: (repos: CorporateActionWriteRepositories) => Promise<T>,
) => Promise<T>;

export interface ApplyCorporateActionOptions {
  /** Needed for any action that moves cash (F31). */
  readonly journal?: TransactionRepository;
  /** Defaults to a pass-through, which is **not atomic**. Production wiring supplies a real one. */
  readonly transaction?: CorporateActionTransaction;
}

/**
 * Applies a corporate action to a position.
 *
 * The lots are rewritten from the action's own effects, and any cash is booked as
 * an ordinary transaction (F31) — so a dividend appears in the register beside
 * every other receipt, and a wrongly-applied split can be undone by applying its
 * inverse. Nothing here edits a lot in place without a record of why.
 *
 * Only lots acquired before the ex-date take part (F29); a second application of
 * the same action is refused before anything is written, and everything that is
 * written commits as one unit (F30).
 */
export class ApplyCorporateAction
  implements UseCase<ApplyCorporateActionInput, ApplyCorporateActionOutput>
{
  private readonly journal: TransactionRepository | null;
  private readonly transaction: CorporateActionTransaction;

  constructor(
    private readonly accounts: AccountRepository,
    private readonly instruments: InstrumentRepository,
    private readonly lots: LotRepository,
    private readonly actions: CorporateActionRepository,
    private readonly clock: Clock,
    options: ApplyCorporateActionOptions = {},
  ) {
    this.journal = options.journal ?? null;
    this.transaction =
      options.transaction ?? ((work) => work({ journal: this.journal, lots: this.lots, actions: this.actions }));
  }

  async execute(
    input: ApplyCorporateActionInput,
  ): Promise<Result<ApplyCorporateActionOutput, AppError>> {
    const action = input.action;
    const instrumentId = action.context.instrumentId;
    const exDate = action.context.exDate;
    const instrument = await this.instruments.findById(input.userId, instrumentId);
    if (!instrument) return Err(new NotFoundError("Instrument", instrumentId.value));

    const today = CalendarDate.parse(this.clock.today());
    if (exDate.isAfter(today)) {
      return Err(
        new ValidationError(`The ex-date ${exDate.toISO()} is in the future. Record an action once it has taken effect.`, {
          exDate: ["Cannot be after today"],
        }),
      );
    }

    // F30: refused before any write, so a double submit changes nothing.
    const existing = await this.actions.listFor(instrumentId);
    if (existing.some((stored) => stored.kind === action.kind && stored.exDate.equals(exDate))) {
      return Err(
        new ValidationError(
          `A ${action.kind.replace(/_/g, " ").toLowerCase()} with ex-date ${exDate.toISO()} is already recorded for ${instrument.symbol}. It has not been applied again.`,
          { exDate: ["Already recorded"] },
        ),
      );
    }

    // F29: units held on exDate − 1 are only knowable if nothing was sold since.
    const laterSale = (await this.lots.tradesFor(input.userId, instrumentId)).find(
      (trade) => trade.side === "SELL" && !trade.tradedOn.isBefore(exDate),
    );
    if (laterSale) {
      return Err(
        new ValidationError(
          `${instrument.symbol} has a sale on ${laterSale.tradedOn.toISO()}, on or after the ex-date ${exDate.toISO()}. An action dated before your latest sale can't be applied yet.`,
          { exDate: ["Before the latest sale"] },
        ),
      );
    }

    const openLots = await this.lots.openLots(input.userId, instrumentId);
    const eligible = openLots.filter((lot) => lot.acquiredOn.isBefore(exDate));
    const held = heldBeforeExDate(openLots, exDate);
    if (!action.context.heldQuantity.equals(held)) {
      return Err(
        new ValidationError(
          `This action was worked out for ${action.context.heldQuantity.toDecimalString()} units, but ${held.toDecimalString()} were held on the day before ${exDate.toISO()}.`,
          { exDate: ["Holding on the ex-date differs"] },
        ),
      );
    }

    const application = applyAction(action, eligible);
    const cashEffects = application.cashEffects;
    const cashMoved = Money.total(
      cashEffects.map((effect) => (effect.direction === "IN" ? effect.amount : effect.amount.negated())),
      instrument.currency,
    );

    // F31: cash is booked, never just computed.
    let posting: Transaction | null = null;
    if (cashEffects.some((effect) => !effect.amount.isZero)) {
      if (!this.journal) return Err(new ValidationError("This action moves cash, and no ledger is available to book it."));
      if (!input.cashAccountId) {
        return Err(new ValidationError("Choose the account the payout went to.", { cashAccountId: ["Required"] }));
      }
      const [holding, cash] = await Promise.all([
        this.accounts.findById(input.userId, instrument.assetAccountId),
        this.accounts.findById(input.userId, input.cashAccountId),
      ]);
      if (!holding) return Err(new NotFoundError("Holding account", instrument.assetAccountId.value));
      if (!cash) return Err(new NotFoundError("Account", input.cashAccountId.value));
      const unfit = refuseUnfitCashAccount(cash, holding, "cashAccountId");
      if (unfit) return Err(unfit);

      if (action instanceof DividendCash) {
        const [income, tdsAccount] = await Promise.all([
          this.accounts.findByCode(input.userId, AccountCode.parse(SystemAccountCodes.dividends)),
          action.taxWithheld.isPositive
            ? this.accounts.findByCode(input.userId, AccountCode.parse(SystemAccountCodes.taxDeductedAtSource))
            : Promise.resolve(null),
        ]);
        if (!income) return Err(new NotFoundError("Account", SystemAccountCodes.dividends));
        if (action.taxWithheld.isPositive && !tdsAccount) {
          return Err(new NotFoundError("Account", SystemAccountCodes.taxDeductedAtSource));
        }
        posting = Dividend.record(
          {
            userId: input.userId,
            txnDate: exDate,
            description: `Dividend on ${instrument.symbol} (${instrument.formatQuantity(held)})`,
            source: accountRef(income),
            destination: accountRef(cash),
          },
          {
            gross: action.grossAmount,
            taxDeductedAtSource: action.taxWithheld.isPositive ? action.taxWithheld : null,
            tdsAccount: tdsAccount ? accountRef(tdsAccount) : null,
            instrumentId: instrument.id.value,
            taxCategory: instrument.taxProfile().category,
          },
        );
      } else if (action instanceof ReturnOfCapital) {
        /*
         * Round 2: the cash leg is now legal (CORPORATE_ACTION, ASSET_BROKERAGE ->
         * spendable). The ledger credits the holding by the whole amount, so the
         * lots' price basis must fall by exactly that amount — a return beyond the
         * basis (or one the per-lot spread cannot absorb) is refused rather than
         * leaving the ledger and the lots disagreeing.
         */
        const basisBefore = Money.total(eligible.map((lot) => lot.remainingCost), instrument.currency);
        const basisAfter = Money.total(
          application.lotsAfter.filter((lot) => eligible.some((before) => before.id.equals(lot.id))).map((lot) => lot.remainingCost),
          instrument.currency,
        );
        if (!action.amount.isGreaterThan(basisBefore) && !basisBefore.minus(basisAfter).equals(action.amount)) {
          // `ReduceBasis` spreads over each lot's original cost; a partly sold lot then
          // absorbs less than its share, and the ledger would disagree with the lots.
          return Err(
            new ValidationError(
              `This return of capital can't be spread exactly over the ${instrument.symbol} lots held before ${exDate.toISO()} (some are partly sold). Nothing was changed.`,
              { amount: ["Cannot be spread over the held lots"] },
            ),
          );
        }
        if (action.amount.isGreaterThan(basisBefore)) {
          return Err(
            new ValidationError(
              `The return of capital (${action.amount.toString()}) is more than the cost basis of the ${instrument.symbol} units held before ${exDate.toISO()} (${basisBefore.toString()}). Nothing was changed.`,
              { amount: ["More than the cost basis"] },
            ),
          );
        }
        posting = CorporateActionTxn.record(
          {
            userId: input.userId,
            txnDate: exDate,
            description: `Return of capital on ${instrument.symbol} (${instrument.formatQuantity(held)})`,
            source: accountRef(holding),
            destination: accountRef(cash),
          },
          {
            actionType: "RETURN_OF_CAPITAL",
            instrumentId: instrument.id.value,
            holding: accountRef(holding),
            cashReturned: action.amount,
          },
        );
      } else {
        return Err(new ValidationError(`Booking the cash of a ${action.kind} is not supported yet.`));
      }
    }

    // The rescale ratio is what makes a logged split reversible later: a chart
    // series arrives already restated into post-split terms, so a trade booked
    // before the ex-date can only be expressed in current-share terms if the
    // factor survives here. A bonus is recorded as held:(held+received), the
    // same shape the normaliser wants.
    const rescaleRatio =
      action.lotEffects().find((effect) => effect.kind === "RESCALE")?.ratio ??
      (action instanceof Bonus
        ? { from: action.ratio.held, to: action.ratio.held.plus(action.ratio.received) }
        : undefined);

    /*
     * Lots the action *opened* (a bonus) need a trade row to hang off — the
     * lots table references trades, and a lot no trade explains is untraceable.
     * The trade points at a unit-only ledger entry on the holding (BONUS:
     * units before → units after, no money), so the register shows the event.
     */
    const opened = application.lotsAfter.filter((lot) => !openLots.some((before) => before.id.equals(lot.id)));
    const issued = Quantity.sum(opened.map((lot) => lot.remaining));
    let unitPosting: Transaction | null = null;
    if (issued.isPositive) {
      if (!this.journal) return Err(new ValidationError("This action adds units, and no ledger is available to record it."));
      if (!held.isPositive) {
        return Err(new ValidationError(`Nothing was held on the day before ${exDate.toISO()}, so no units are issued.`));
      }
      const holding = await this.accounts.findById(input.userId, instrument.assetAccountId);
      if (!holding) return Err(new NotFoundError("Holding account", instrument.assetAccountId.value));
      unitPosting = CorporateActionTxn.record(
        {
          userId: input.userId,
          txnDate: exDate,
          description: `${action.kind.replace(/_/g, " ").toLowerCase()} on ${instrument.symbol}: ${issued.toDecimalString()} units at nil cost`,
          source: accountRef(holding),
          destination: accountRef(holding),
        },
        {
          actionType: "BONUS",
          instrumentId: instrument.id.value,
          holding: accountRef(holding),
          unitsBefore: held,
          unitsAfter: held.plus(issued),
        },
      );
    }
    const unitTxnId = unitPosting ? unitPosting.id.value : null;
    const lotsChanged = application.lotsAfter
      .filter((lot) => !eligible.some((before) => before === lot))
      .map((lot) =>
        unitTxnId && opened.includes(lot) ? Lot.rehydrate({ ...lot.props, openedByTransactionId: unitTxnId }) : lot,
      );

    // F30: one unit of work — the lots, the posting and the action row.
    await this.transaction(async ({ journal, lots, actions }) => {
      if (posting) await journal!.save(posting);
      if (unitPosting) {
        await journal!.save(unitPosting);
        await lots.recordTrade(input.userId, {
          id: unitPosting.id.value,
          instrumentId,
          side: "BUY",
          tradedOn: exDate,
          quantity: issued,
          pricePerUnit: Money.zero(instrument.currency),
          charges: Money.zero(instrument.currency),
          transactionId: unitPosting.id.value,
          settlementAccountId: null,
        });
      }
      if (lotsChanged.length > 0) await lots.saveLots(input.userId, lotsChanged);
      await actions.save({
        id: newUuid(),
        kind: action.kind,
        instrumentId,
        exDate,
        recordDate: action.context.recordDate ?? null,
        terms: {
          source: action.context.source ?? "MANUAL",
          ratioFrom: rescaleRatio ? rescaleRatio.from.toDecimalString() : "",
          ratioTo: rescaleRatio ? rescaleRatio.to.toDecimalString() : "",
          cash: cashMoved.isZero ? "" : cashMoved.abs().toDecimalString(),
          targetInstrumentId: "",
        },
        transactionId: posting ? posting.id.value : unitTxnId,
        appliedAt: this.clock.now(),
      });
    });

    const laterLots = openLots.filter((lot) => !lot.acquiredOn.isBefore(exDate));
    const allAfter = [...application.lotsAfter, ...laterLots];
    return Ok({
      lotsAfter: allAfter.filter((lot) => !lot.isExhausted).length,
      quantityAfter: LotBook.openQuantity(allAfter),
      cashMoved,
      transactionIds: [posting, unitPosting].filter((t): t is Transaction => t !== null).map((t) => t.id.value),
    });
  }
}

/* ═══ Realised gains, for tax ═════════════════════════════════════════ */

export interface RealisedGainsInput {
  userId: UserId;
  financialYear: FinancialYear;
  /**
   * Whether a sovereign-gold-bond disposal was a redemption by RBI rather than an
   * exchange sale (F19). Optional override; when absent the stored
   * `trades.is_rbi_redemption` flag carried on each disposal (`Disposal.redeemedByRbi`)
   * decides, so real use needs no hook.
   */
  rbiRedemption?: (disposal: Disposal) => boolean;
}

/**
 * Round 3: disposals in the reporting currency (INR), ready to be totalled.
 *
 * An INR disposal passes through. A foreign one is converted field by field:
 * cost and buy charges at the **lot's** stored trade-date rate (`lots.fx_rate`),
 * proceeds and the sale's deductible charges at the **sale date** rate from the FX
 * book. The gain is re-derived from the converted parts with the same identity
 * the stored gain obeys (`proceeds − cost − buyCharges − deductible sell charges`),
 * so the two sides of the conversion cannot drift. A disposal with either rate
 * missing is returned in `unconverted` and left out of every total — never guessed.
 */
export async function disposalsInReportingCurrency(
  disposals: readonly Disposal[],
  fx: ReportingCurrencyConverter | null | undefined,
  userId: UserId,
): Promise<{ converted: Disposal[]; unconverted: Disposal[] }> {
  const converted: Disposal[] = [];
  const unconverted: Disposal[] = [];
  const inr = Currency.reporting;
  for (const d of disposals) {
    if (d.proceeds.currency.code === inr.code) {
      converted.push(d);
      continue;
    }
    const lotRate = d.lotFxRate ?? null;
    if (!fx || !lotRate || lotRate.isZero || d.proceeds.currency.minorUnitsPerMajor !== inr.minorUnitsPerMajor) {
      unconverted.push(d);
      continue;
    }
    const sale = await fx.convert(Money.fromMinor(10n ** 8n, d.proceeds.currency), inr, d.disposedOn, userId);
    const saleRateMinor = sale.ok && sale.value.resolution.rate ? sale.value.amount : null;
    if (!saleRateMinor || !saleRateMinor.isPositive) {
      unconverted.push(d);
      continue;
    }
    // Same minor-unit size (checked above), so a foreign minor amount re-labelled INR × rate is the INR amount.
    const atLot = (m: Money) => lotRate.valueAt(Money.fromMinor(m.minor, inr), "HALF_UP");
    const atSale = (m: Money) => Money.fromMinor(m.minor, inr).timesRatio(saleRateMinor.minor, 10n ** 8n, "HALF_UP");
    // 0051: buy-side STT is inside buyCharges but outside the gain, so it is set aside first.
    const zeroNative = Money.zero(d.proceeds.currency);
    const ndBuyNative = d.nonDeductibleBuyCharges ?? zeroNative;
    const deductibleSell = d.proceeds.minus(d.costBasis).minus(d.buyCharges.minus(ndBuyNative)).minus(d.gain);
    const proceeds = atSale(d.proceeds);
    const costBasis = atLot(d.costBasis);
    const buyCharges = atLot(d.buyCharges);
    const ndBuy = atLot(ndBuyNative);
    const sellDeductible = atSale(deductibleSell);
    converted.push({
      ...d,
      proceeds,
      costBasis,
      buyCharges,
      sellCharges: atSale(d.sellCharges),
      nonDeductibleBuyCharges: ndBuy,
      nonDeductibleSellCharges: atSale(d.nonDeductibleSellCharges ?? zeroNative),
      gain: proceeds.minus(costBasis).minus(buyCharges.minus(ndBuy)).minus(sellDeductible),
    });
  }
  return { converted, unconverted };
}

export type DisposalTerm = "SHORT_TERM" | "LONG_TERM" | "SLAB" | "EXEMPT" | "UNCLASSIFIED";

export interface DisposalClassification {
  readonly disposal: Disposal;
  readonly category: TaxCategory | null;
  readonly term: DisposalTerm;
  readonly exemptReason: ExemptReason | null;
  /** Why the term is what it is, for the screen. */
  readonly because: string;
}

/** §50AA (old definition): gold ETF / FoF units bought in this window and sold before 2025-04-01 are short-term at slab. */
const SPECIFIED_FUND_FROM = CalendarDate.parse("2023-04-01");
const SPECIFIED_FUND_NEW_DEFINITION_FROM = CalendarDate.parse("2025-04-01");
const GOLD_FUND_KINDS: readonly InstrumentKind[] = ["ETF", "MUTUAL_FUND", "INDEX_FUND"];

/**
 * Classifies one disposal through the tax engine's rules (F23), never a literal
 * 365: the category is the instrument's, the line is the regime's in force on
 * the sale date, and the test is `isLongTermHolding` (calendar months, strict).
 */
export function classifyDisposal(
  instrument: MarketInstrument | undefined,
  disposal: Disposal,
  options: { readonly regimes?: RegimeRegistry; readonly redeemedByRbi?: boolean } = {},
): DisposalClassification {
  if (!instrument) {
    return { disposal, category: null, term: "UNCLASSIFIED", exemptReason: null, because: "The instrument is no longer on record." };
  }
  let category = instrument.taxProfile().category;

  if (instrument instanceof SovereignGoldBond) {
    const exemptReason = instrument.redemptionExemptReason({
      disposedOn: disposal.disposedOn,
      redeemedByRbi: options.redeemedByRbi ?? false,
      heldSinceIssue: instrument.terms ? disposal.acquiredOn.isOnOrBefore(instrument.terms.issuedOn) : false,
    });
    if (exemptReason) {
      return { disposal, category, term: "EXEMPT", exemptReason, because: "Redeemed by RBI: not a transfer under §47(viic)." };
    }
  }

  if (
    (category === "GOLD" || category === "GOLD_LISTED") &&
    GOLD_FUND_KINDS.includes(instrument.kind) &&
    disposal.acquiredOn.isOnOrAfter(SPECIFIED_FUND_FROM) &&
    disposal.acquiredOn.isBefore(SPECIFIED_FUND_NEW_DEFINITION_FROM) &&
    disposal.disposedOn.isBefore(SPECIFIED_FUND_NEW_DEFINITION_FROM)
  ) {
    category = "DEBT";
    return { disposal, category, term: "SLAB", exemptReason: null, because: "A gold fund bought from 1 Apr 2023 and sold before 1 Apr 2025 is a specified fund under §50AA: slab rate." };
  }

  let longTermDays;
  try {
    longTermDays = (options.regimes ?? new RegimeRegistry()).forDate(disposal.disposedOn).longTermDaysFor(category);
  } catch (error) {
    if (error instanceof NoRegimeError) {
      return { disposal, category, term: "UNCLASSIFIED", exemptReason: null, because: error.message };
    }
    throw error;
  }
  if (category === "EXEMPT_SCHEME") {
    return { disposal, category, term: "EXEMPT", exemptReason: null, because: "An exempt scheme." };
  }
  if (longTermDays === null) {
    return { disposal, category, term: "SLAB", exemptReason: null, because: "No long-term treatment at any holding period." };
  }
  const longTerm = isLongTermHolding(disposal.acquiredOn, disposal.disposedOn, null, longTermDays);
  const months = Math.round((longTermDays * 12) / 365);
  return {
    disposal,
    category,
    term: longTerm ? "LONG_TERM" : "SHORT_TERM",
    exemptReason: null,
    because: `${longTerm ? "Held more than" : "Held no more than"} ${months} months (${category}).`,
  };
}

export interface RealisedGainsOutput {
  readonly disposals: readonly Disposal[];
  readonly classified: readonly DisposalClassification[];
  /** Short-term and slab-taxed gains. */
  readonly shortTerm: Money;
  readonly longTerm: Money;
  readonly exempt: Money;
  /** Disposals the rules could not place (no regime, unknown instrument); not in any bucket. */
  readonly unclassified: Money;
  readonly total: Money;
  /**
   * Round 3: foreign-currency disposals that could not be converted to INR (no
   * lot FX stamp or no sale-date rate). Left out of every total above — an
   * incomplete-conversion marker for the screen, never a guessed number.
   */
  readonly unconverted: readonly Disposal[];
}

/**
 * Realised gains for a financial year, split by holding period through the tax
 * engine's own category rules (F23): the same answer the tax screen gives.
 */
export class RealisedGains implements UseCase<RealisedGainsInput, RealisedGainsOutput> {
  constructor(
    private readonly lots: LotRepository,
    private readonly instruments?: InstrumentRepository,
    private readonly regimes: RegimeRegistry = new RegimeRegistry(),
    private readonly fx: ReportingCurrencyConverter | null = null,
  ) {}

  async execute(input: RealisedGainsInput): Promise<Result<RealisedGainsOutput, AppError>> {
    const stored = await this.lots.disposalsWithin(
      input.userId,
      input.financialYear.start,
      input.financialYear.end,
    );
    const { converted: disposals, unconverted } = await disposalsInReportingCurrency(stored, this.fx, input.userId);
    const listed = this.instruments ? await this.instruments.list(input.userId, { includeClosed: true }) : [];
    const byId = new Map(listed.map((instrument) => [instrument.id.value, instrument]));

    const classified = disposals.map((disposal) =>
      classifyDisposal(byId.get(disposal.instrumentId.value), disposal, {
        regimes: this.regimes,
        redeemedByRbi: input.rbiRedemption?.(disposal) ?? disposal.redeemedByRbi ?? false,
      }),
    );
    const sum = (terms: readonly DisposalTerm[]) =>
      Money.total(classified.filter((c) => terms.includes(c.term)).map((c) => c.disposal.gain), Currency.reporting);
    const shortTerm = sum(["SHORT_TERM", "SLAB"]);
    const longTerm = sum(["LONG_TERM"]);
    const exempt = sum(["EXEMPT"]);
    const unclassified = sum(["UNCLASSIFIED"]);

    return Ok({
      disposals,
      classified,
      shortTerm,
      longTerm,
      exempt,
      unclassified,
      total: shortTerm.plus(longTerm).plus(exempt).plus(unclassified),
      unconverted,
    });
  }
}

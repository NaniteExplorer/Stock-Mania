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

import { AppError, Clock, Err, NotFoundError, Ok, Result, UseCase, UserId, ValidationError, newUuid } from "@/core/kernel";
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
} from "@/domain/instruments";
import { groupOf, type AssetGroup } from "@/domain/asset-groups";
import {
  Disposal,
  Lot,
  LotBook,
  LotId,
  LotRepository,
  LotSelectionMethod,
  strategyFor,
} from "@/domain/lots";
import {
  Bonus,
  CorporateAction,
  CorporateActionRepository,
  applyAction,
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
import { Buy, Sell, Transaction, TransactionRepository, accountRef } from "@/domain/transactions";
import { Institution, InstitutionId, InstitutionRepository } from "@/domain/institutions";
import { OpenAccount } from "@/app/ledger.usecases";
import { Count } from "@/core/units";

export interface ReportingCurrencyConverter {
  convert(
    amount: Money,
    into: Currency,
    asOf: CalendarDate,
    userId?: UserId,
  ): Promise<Result<{ amount: Money; resolution: { isStale: boolean; ratedOn: CalendarDate | null; rate: Quantity | null } }, AppError>>;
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
  charges?: Money;
  /** Charges are capitalised into the basis by default — §5.3. */
  chargeTreatment?: "CAPITALISE" | "EXPENSE";
  narration?: string;
}

export interface RecordBuyOutput {
  transactionId: string;
  lotId: string;
  costBasis: Money;
  cashPaid: Money;
}

/**
 * Records a purchase: a `Buy` transaction and the lot it opens.
 *
 * The lot's cost is the transaction's own `costBasis`, read off the aggregate
 * rather than recomputed — two places computing "what did this cost" is two places
 * that can disagree, and the aggregate is the one whose postings have to balance.
 */
export class RecordBuy implements UseCase<RecordBuyInput, RecordBuyOutput> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly instruments: InstrumentRepository,
    private readonly journal: TransactionRepository,
    private readonly lots: LotRepository,
  ) {}

  async execute(input: RecordBuyInput): Promise<Result<RecordBuyOutput, AppError>> {
    if (!input.quantity.isPositive) {
      return Err(new ValidationError("A purchase needs a positive quantity."));
    }

    const instrument = await this.instruments.findById(input.userId, input.instrumentId);
    if (!instrument) return Err(new NotFoundError("Instrument", input.instrumentId.value));

    const [holding, funding, chargeAccount] = await Promise.all([
      this.accounts.findById(input.userId, instrument.assetAccountId),
      this.accounts.findById(input.userId, input.fromAccountId),
      this.accounts.findByCode(input.userId, AccountCode.parse(SystemAccountCodes.investingCharges)),
    ]);
    if (!holding) return Err(new NotFoundError("Holding account", instrument.assetAccountId.value));
    if (!funding) return Err(new NotFoundError("Funding account", input.fromAccountId.value));

    const consideration = input.consideration ?? input.quantity.valueAt(input.pricePerUnit, "HALF_UP");
    const charges = input.charges ?? Money.zero(instrument.currency);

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
        chargeTreatment: input.chargeTreatment ?? "CAPITALISE",
        chargeAccount: chargeAccount ? accountRef(chargeAccount) : null,
        holding: accountRef(holding),
      },
    );

    await this.journal.save(buy);

    // The broker-level record first: the lot references it, and a lot whose trade
    // row is missing is a lot that cannot be traced to what the broker did.
    await this.lots.recordTrade(input.userId, {
      id: buy.id.value,
      instrumentId: instrument.id,
      side: "BUY",
      tradedOn: input.tradedOn,
      quantity: input.quantity,
      pricePerUnit: input.pricePerUnit,
      charges,
      transactionId: buy.id.value,
      settlementAccountId: funding.id.value,
    });

    const lot = Lot.open({
      instrumentId: instrument.id,
      acquiredOn: input.tradedOn,
      originalQuantity: input.quantity,
      // The basis the transaction computed, not a second calculation of it.
      cost: buy.costBasis.minus(input.chargeTreatment === "EXPENSE" ? Money.zero(instrument.currency) : charges),
      buyCharges: input.chargeTreatment === "EXPENSE" ? Money.zero(instrument.currency) : charges,
      openedByTransactionId: buy.id.value,
    });
    await this.lots.saveLots(input.userId, [lot]);

    return Ok({
      transactionId: buy.id.value,
      lotId: lot.id.value,
      costBasis: buy.costBasis,
      cashPaid: buy.cashPaid,
    });
  }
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
  charges?: Money;
  /** Only the part deductible against the gain — STT is not. */
  deductibleCharges?: Money;
  /** Overrides the account's default method for this disposal. */
  method?: LotSelectionMethod;
  nominatedLotIds?: readonly string[];
  narration?: string;
}

export interface RecordSellOutput {
  transactionId: string;
  disposals: readonly Disposal[];
  proceeds: Money;
  realisedGain: Money;
  /** Units the position could not cover — a short, which most accounts forbid. */
  unmatchedQuantity: Quantity;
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
 */
export class RecordSell implements UseCase<RecordSellInput, RecordSellOutput> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly instruments: InstrumentRepository,
    private readonly journal: TransactionRepository,
    private readonly lots: LotRepository,
    private readonly defaultMethod: LotSelectionMethod = "FIFO",
  ) {}

  async execute(input: RecordSellInput): Promise<Result<RecordSellOutput, AppError>> {
    if (!input.quantity.isPositive) {
      return Err(new ValidationError("A sale needs a positive quantity."));
    }

    const instrument = await this.instruments.findById(input.userId, input.instrumentId);
    if (!instrument) return Err(new NotFoundError("Instrument", input.instrumentId.value));

    const [holding, destination, chargeAccount, gainAccount] = await Promise.all([
      this.accounts.findById(input.userId, instrument.assetAccountId),
      this.accounts.findById(input.userId, input.toAccountId),
      this.accounts.findByCode(input.userId, AccountCode.parse(SystemAccountCodes.investingCharges)),
      this.accounts.findByCode(input.userId, AccountCode.parse("Income:Investing")),
    ]);
    if (!holding) return Err(new NotFoundError("Holding account", instrument.assetAccountId.value));
    if (!destination) return Err(new NotFoundError("Destination account", input.toAccountId.value));
    if (!gainAccount) return Err(new NotFoundError('System account "Income:Investing"'));

    const openLots = await this.lots.openLots(input.userId, instrument.id);
    if (openLots.length === 0) {
      return Err(
        new ValidationError(`There are no units of ${instrument.symbol} to sell.`),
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
          return Err(new ValidationError(blocked, { quantity: ["Locked in"] }));
        }
      }
    }

    const proceeds = input.quantity.valueAt(input.pricePerUnit, "HALF_UP");
    const charges = input.charges ?? Money.zero(instrument.currency);
    const deductible = input.deductibleCharges ?? charges;

    const book = new LotBook(strategyFor(input.method ?? this.defaultMethod), instrument.currency);
    const result = book.apply(openLots, {
      instrumentId: instrument.id,
      quantity: input.quantity,
      disposedOn: input.tradedOn,
      proceeds,
      sellCharges: charges,
      deductibleSellCharges: deductible,
      nominatedLotIds: input.nominatedLotIds?.map((id) => LotId.from(id)),
    });

    if (result.unmatchedQuantity.isPositive) {
      return Err(
        new ValidationError(
          `Only ${input.quantity.minus(result.unmatchedQuantity).toDecimalString()} units of ` +
            `${instrument.symbol} are held; the sale asks for ${input.quantity.toDecimalString()}. ` +
            `Short selling is not supported (P04).`,
        ),
      );
    }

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
        chargeAccount: chargeAccount ? accountRef(chargeAccount) : null,
        holding: accountRef(holding),
        gainAccount: accountRef(gainAccount),
        taxCategory: instrument.taxProfile().category,
      },
    );

    await this.journal.save(sell);
    await this.lots.recordTrade(input.userId, {
      id: sell.id.value,
      instrumentId: instrument.id,
      side: "SELL",
      tradedOn: input.tradedOn,
      quantity: input.quantity,
      pricePerUnit: input.pricePerUnit,
      charges,
      transactionId: sell.id.value,
      settlementAccountId: destination.id.value,
    });
    await this.lots.saveLots(input.userId, result.lots);
    await this.lots.saveDisposals(input.userId, sell.id.value, result.disposals);

    return Ok({
      transactionId: sell.id.value,
      disposals: result.disposals,
      proceeds,
      realisedGain: result.totalGain,
      unmatchedQuantity: result.unmatchedQuantity,
    });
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

    return Ok({
      comparison: LotBook.compare(
        openLots,
        {
          instrumentId: instrument.id,
          quantity: input.quantity,
          disposedOn: input.tradedOn,
          proceeds: input.quantity.valueAt(input.pricePerUnit, "HALF_UP"),
          sellCharges: Money.zero(instrument.currency),
        },
        instrument.currency,
      ),
    });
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

  async execute(input: ValuePortfolioInput): Promise<Result<ValuePortfolioOutput, AppError>> {
    const [listed, allDisposals, laterDisposals] = await Promise.all([
      this.instruments.list(input.userId, { includeClosed: true }),
      this.lots.disposalsWithin(input.userId, CalendarDate.parse("1900-01-01"), input.asOf),
      this.lots.disposalsWithin(input.userId, input.asOf.plusDays(1), CalendarDate.parse("9999-12-31")),
    ]);
    // A holding closed today still counts on a past date if it was sold after
    // that date. For today there are no later sales, so this equals the open list.
    const held = heldAsOf(listed, laterDisposals);
    const convertToReporting = async (amount: Money | null): Promise<Money | null> => {
      if (amount === null) return null;
      if (amount.currency.code === Currency.reporting.code) return amount;
      if (!this.converter) return null;
      const converted = await this.converter.convert(amount, Currency.reporting, input.asOf, input.userId);
      return converted.ok ? converted.value.amount : null;
    };

    const valued = await Promise.all(
      held.map(async (instrument): Promise<ValuedPosition> => {
        const all = await this.lots.allLots(input.userId, instrument.id);
        const open = lotsAsOf(all, laterDisposals, input.asOf).filter((lot) => !lot.isExhausted);
        const position = LotBook.openPosition(open, instrument.currency);
        const valuation = await instrument.valueOn(position.quantity, input.asOf, this.prices);

        const realisedForThis = allDisposals.filter((disposal) =>
          disposal.instrumentId.equals(instrument.id),
        );

        const costBasis = position.cost.plus(position.charges);
        const realisedGain = Money.total(
          realisedForThis.map((disposal) => disposal.gain),
          instrument.currency,
        );
        const fx = instrument.currency.code === Currency.reporting.code || !this.converter
          ? null
          : await this.converter.convert(
              Money.fromRupees("1", instrument.currency),
              Currency.reporting,
              input.asOf,
              input.userId,
            );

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
          reportingCostBasis: await convertToReporting(costBasis),
          reportingMarketValue: await convertToReporting(valuation.value),
          reportingRealisedGain: await convertToReporting(realisedGain),
          fxRate: fx?.ok ? fx.value.resolution.rate : null,
          fxRatedOn: fx?.ok ? fx.value.resolution.ratedOn : null,
          fxIsStale: fx?.ok ? fx.value.resolution.isStale : instrument.currency.code !== Currency.reporting.code,
        };
      }),
    );

    const withHoldings = valued.filter((position) => !position.quantity.isZero);
    const unconverted = withHoldings.filter((position) => position.reportingCostBasis === null);
    const unpriced = withHoldings.filter((position) => position.marketValue === null);
    const totalCost = unconverted.length > 0
      ? null
      : Money.total(withHoldings.map((position) => position.reportingCostBasis!), Currency.reporting);
    const totalMarketValue = unpriced.length > 0 || unconverted.length > 0
      ? null
      : Money.total(withHoldings.map((position) => position.reportingMarketValue!), Currency.reporting);
    const convertedDisposalGains = await Promise.all(
      allDisposals.map((disposal) => convertToReporting(disposal.gain)),
    );
    const realisedGain = convertedDisposalGains.some((gain) => gain === null)
      ? null
      : Money.total(convertedDisposalGains as Money[], Currency.reporting);
    const unrealisedGain = totalCost && totalMarketValue ? totalMarketValue.minus(totalCost) : null;
    const absoluteReturn = totalCost && totalMarketValue && realisedGain && !totalCost.isZero
      ? Percentage.ratio(totalMarketValue.plus(realisedGain).minus(totalCost), totalCost)
      : null;

    return Ok({
      valued: withHoldings,
      totalCost,
      totalMarketValue,
      unrealisedGain,
      realisedGain,
      income: Money.zero(Currency.reporting),
      absoluteReturn,
      unpricedPositions: unpriced.map((position) => position.label),
      stalePositions: withHoldings
        .filter((position) => position.isStale || (position.fxRate !== null && position.fxIsStale))
        .map((position) => position.label),
      unconvertedPositions: unconverted.map((position) => position.label),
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
  /** Every rupee that went in, gross. */
  readonly invested: Money;
  /** Every rupee that came back out — sale proceeds, dividends, coupons. */
  readonly withdrawn: Money;
  readonly currentValue: Money | null;
  /**
   * `(market value + withdrawn − invested) / invested`, per §4.3.
   *
   * `withdrawn` is in the numerator deliberately: a portfolio that sold half its
   * holdings at a profit has less market value than money invested, and a return
   * that ignored the proceeds would report that profit as a loss.
   */
  readonly absoluteReturn: Percentage | null;
  readonly flows: readonly Cashflow[];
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
    let invested = Money.zero(Currency.reporting);
    let withdrawn = Money.zero(Currency.reporting);
    for (const txn of page.transactions) {
      if (txn.txnDate.isAfter(input.asOf)) continue;
      for (const posting of txn.postings()) {
        if (holdingIds.has(posting.accountId.value)) continue;
        const type = typeById.get(posting.accountId.value);
        if (!type?.isBalanceSheet) continue;

        const amount = posting.isDebit ? posting.amount : posting.amount.negated();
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

    if (currentValue && currentValue.isPositive) {
      flows.push({ on: input.asOf, amount: currentValue, note: "Closing market value" });
    }

    return Ok({
      xirr: xirr(flows),
      invested,
      withdrawn,
      currentValue,
      absoluteReturn:
        currentValue && !invested.isZero
          ? Percentage.ratio(currentValue.plus(withdrawn).minus(invested), invested)
          : null,
      flows,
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
  };
  readonly metrics: {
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
  ) {}

  async execute(input: ValuePortfolioInput): Promise<Result<InvestmentWorkspaceOutput, AppError>> {
    const [valuation, returns, institutions] = await Promise.all([
      this.valuation.execute(input),
      this.returns.execute(input),
      this.institutions.list(input.userId, { includeArchived: true }),
    ]);
    if (!valuation.ok) return valuation;
    if (!returns.ok) return returns;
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
          ? "PARTIAL"
          : valuation.value.stalePositions.length ? "STALE" : "COMPLETE",
        unpricedPositions: valuation.value.unpricedPositions,
        stalePositions: valuation.value.stalePositions,
        unconvertedPositions: valuation.value.unconvertedPositions,
      },
      metrics: {
        investedAmount: money(returns.value.invested, ["ledger.transaction_postings"]),
        marketValue: valuation.value.totalMarketValue ? money(valuation.value.totalMarketValue, valuationSources) : missingValuation,
        unrealisedPnl: valuation.value.unrealisedGain ? money(valuation.value.unrealisedGain, valuationSources) : missingValuation,
        realisedPnl: valuation.value.realisedGain
          ? money(valuation.value.realisedGain, ["lot_repository.disposals_since_inception"])
          : unavailable("MONEY", "UNCONVERTED_CURRENCY", "A realised disposal cannot be converted to the reporting currency.", ["lot_repository.disposals_since_inception"]),
        income: unavailable("MONEY", "INCOME_INPUTS_UNVERIFIED", "The ledger does not yet classify investment income by instrument and portfolio scope.", ["ledger.investment_income_mapping_missing"]),
        totalInvestmentGain: unavailable("MONEY", "TOTAL_GAIN_REQUIRES_INCOME", "Total investment gain requires verified portfolio-scoped investment income.", [...valuationSources, "lot_repository.disposals_since_inception", "ledger.investment_income_mapping_missing"]),
        absoluteReturn: returns.value.absoluteReturn
          ? percent(returns.value.absoluteReturn, returnSources)
          : unavailable("PERCENTAGE", "INCOMPLETE_VALUATION", "A complete closing valuation and invested capital are required.", returnSources),
        xirr: returns.value.xirr.ok
          ? percent(returns.value.xirr.rate.percent, returnSources)
          : unavailable("PERCENTAGE", "XIRR_UNDEFINED", returns.value.xirr.because, returnSources),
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

/**
 * Applies a corporate action to a position.
 *
 * The lots are rewritten from the action's own effects, and any cash is booked as
 * an ordinary transaction — so a dividend appears in the register beside every
 * other receipt, and a wrongly-applied split can be undone by applying its
 * inverse. Nothing here edits a lot in place without a record of why.
 */
export class ApplyCorporateAction
  implements UseCase<ApplyCorporateActionInput, ApplyCorporateActionOutput>
{
  constructor(
    private readonly accounts: AccountRepository,
    private readonly instruments: InstrumentRepository,
    private readonly lots: LotRepository,
    private readonly actions: CorporateActionRepository,
    private readonly clock: Clock,
  ) {}

  async execute(
    input: ApplyCorporateActionInput,
  ): Promise<Result<ApplyCorporateActionOutput, AppError>> {
    const instrumentId = input.action.context.instrumentId;
    const instrument = await this.instruments.findById(input.userId, instrumentId);
    if (!instrument) return Err(new NotFoundError("Instrument", instrumentId.value));

    const openLots = await this.lots.openLots(input.userId, instrumentId);
    const application = applyAction(input.action, openLots);
    await this.lots.saveLots(input.userId, application.lotsAfter);

    const cashMoved = Money.total(
      application.cashEffects.map((effect) =>
        effect.direction === "IN" ? effect.amount : effect.amount.negated(),
      ),
      instrument.currency,
    );

    // The rescale ratio is what makes a logged split reversible later: a chart
    // series arrives already restated into post-split terms, so a trade booked
    // before the ex-date can only be expressed in current-share terms if the
    // factor survives here. Persisting "" discarded it, which left
    // `normaliseTrade` unable to see any split the owner had logged.
    // A bonus enlarges the share count without a RESCALE effect — it opens new
    // nil-cost lots instead — but a price series is restated for it exactly as
    // it is for a split. Expressed as a share-count ratio it is held:(held+received),
    // which is the same shape the normaliser wants, so it is recorded that way.
    const rescaleRatio =
      input.action.lotEffects().find((effect) => effect.kind === "RESCALE")?.ratio ??
      (input.action instanceof Bonus
        ? {
            from: input.action.ratio.held,
            to: input.action.ratio.held.plus(input.action.ratio.received),
          }
        : undefined);

    await this.actions.save({
      id: newUuid(),
      kind: input.action.kind,
      instrumentId,
      exDate: input.action.context.exDate,
      recordDate: input.action.context.recordDate ?? null,
      terms: {
        source: input.action.context.source ?? "MANUAL",
        ratioFrom: rescaleRatio ? rescaleRatio.from.toDecimalString() : "",
        ratioTo: rescaleRatio ? rescaleRatio.to.toDecimalString() : "",
        cash: cashMoved.isZero ? "" : cashMoved.abs().toDecimalString(),
        targetInstrumentId: "",
      },
      transactionId: null,
      appliedAt: this.clock.now(),
    });

    return Ok({
      lotsAfter: application.lotsAfter.filter((lot) => !lot.isExhausted).length,
      quantityAfter: LotBook.openQuantity(application.lotsAfter),
      cashMoved,
      transactionIds: [],
    });
  }
}

/* ═══ Realised gains, for tax ═════════════════════════════════════════ */

export interface RealisedGainsInput {
  userId: UserId;
  financialYear: FinancialYear;
}

export interface RealisedGainsOutput {
  readonly disposals: readonly Disposal[];
  readonly shortTerm: Money;
  readonly longTerm: Money;
  readonly total: Money;
}

/**
 * Realised gains for a financial year, split by holding period.
 *
 * The split uses each disposal's **stored** holding days rather than recomputing
 * from today's rules: a change to the long-term threshold must not rewrite last
 * year's tax return, which is the same reason `lot_matches` stores the tier.
 */
export class RealisedGains implements UseCase<RealisedGainsInput, RealisedGainsOutput> {
  constructor(private readonly lots: LotRepository) {}

  async execute(input: RealisedGainsInput): Promise<Result<RealisedGainsOutput, AppError>> {
    const disposals = await this.lots.disposalsWithin(
      input.userId,
      input.financialYear.start,
      input.financialYear.end,
    );

    const shortTerm = Money.total(
      disposals.filter((disposal) => disposal.holdingDays < 365).map((disposal) => disposal.gain),
    );
    const longTerm = Money.total(
      disposals.filter((disposal) => disposal.holdingDays >= 365).map((disposal) => disposal.gain),
    );

    return Ok({ disposals, shortTerm, longTerm, total: shortTerm.plus(longTerm) });
  }
}

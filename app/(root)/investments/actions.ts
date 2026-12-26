"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Currency, Money } from "@/core/money";
import { count, rupee } from "@/core/format";
import { Quantity, UnitPrice } from "@/core/numeric";
import { CalendarDate, DateRange } from "@/core/time";
import { todayInIST } from "@/core/time/today";
import { AccountId, AccountCode, SystemAccountCodes } from "@/domain/accounts";
import { UserId } from "@/core/kernel";
import { groupOfKind } from "@/domain/asset-groups";
import { InstitutionId } from "@/domain/institutions";
import { InstrumentId, type InstrumentKind, type MarketInstrument } from "@/domain/instruments";
import type { IdentifierType, InstrumentRef } from "@/domain/pricing";
import { summarizePortfolioRefresh } from "@/app/price-refresh-summary.usecases";
import { portfolioRefreshGuard } from "@/app/portfolio-refresh-guard.usecases";
import type { RefreshPricesOutput } from "@/app/pricing.usecases";
import { Bonus, DividendCash, Split, heldBeforeExDate, type CorporateAction } from "@/domain/corporate";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { isPositiveDecimal, parseAmountText } from "./amount-input";
import { METAL_FORM_FIELDS, parseFailureState, refusalState, TRADE_FORM_FIELDS } from "./trade-action-errors";
import { NEW as NEW_PLATFORM, SUGGESTED as SUGGESTED_PLATFORM } from "./platform-select";

export interface InvestingActionState {
  ok: boolean;
  message: string;
  code?: "PRICE_REFRESH_UNAVAILABLE" | "REFRESH_RATE_LIMITED" | "REFRESH_IN_PROGRESS" | "REFRESH_BUDGET_EXCEEDED";
  fieldErrors?: Record<string, string[]>;
}

/**
 * Typed figures go through `parseAmountText` (F33): "1,234.50" and "₹1,23,456"
 * are accepted, misplaced commas or too many decimals are refused with a field
 * message. The output is an exact decimal string; nothing passes through a float.
 */
const decimalText = (decimals: number, label: string) =>
  z.string().transform((value, ctx) => {
    const parsed = parseAmountText(value, { decimals, label });
    if (!parsed.ok) {
      ctx.addIssue({ code: "custom", message: parsed.message });
      return z.NEVER;
    }
    return parsed.value;
  });
const AMOUNT = decimalText(2, "the amount");
/** Units carry eight decimals: a mutual fund holding is rarely a whole number. */
const UNITS = decimalText(8, "the quantity");
/** Blank means "none"; anything typed must parse. */
const optionalAmount = (label: string) =>
  z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || value.trim() === "") return undefined;
      const parsed = parseAmountText(value, { decimals: 2, label });
      if (!parsed.ok) {
        ctx.addIssue({ code: "custom", message: parsed.message });
        return z.NEVER;
      }
      return parsed.value;
    });
const TRADE_DATE = z.string().trim().pipe(z.iso.date("Choose a valid date."));
/**
 * F4 (form side): a nonce generated per form render. Accepted and carried, but
 * not yet enforced — server-side dedupe needs batch C's unique `(userId, key)`
 * constraint on trades. Until that migration lands a double submit is guarded
 * only by the disabled submit button.
 */
const IDEMPOTENCY_KEY = z.string().trim().max(64).optional();

const addSchema = z.object({
  symbol: z.string().trim().min(1, "Give it a symbol.").max(40),
  name: z.string().trim().min(1, "Give it a name.").max(160),
  kind: z.enum([
    "LISTED_EQUITY",
    "ETF",
    "INDEX_FUND",
    "MUTUAL_FUND",
    "LIQUID_FUND",
    "DEBT_FUND",
    "ELSS_FUND",
    "BOND",
    "GOVT_SECURITY",
    "SOVEREIGN_GOLD_BOND",
    "DIGITAL_GOLD",
    "DIGITAL_SILVER",
    "DIGITAL_PLATINUM",
    "REIT",
    "CRYPTO",
    "OPTION",
    "FUTURE",
  ]),
  isin: z.string().trim().length(12).optional().or(z.literal("")),
  exchange: z.string().trim().max(16).optional().or(z.literal("")),
  quoteRef: z.string().trim().max(64).optional().or(z.literal("")),
  currency: z.enum(["INR", "USD"]),
  /* ── Where it is held. Either an existing platform, or a name to register. ── */
  institutionId: z.string().trim().optional().or(z.literal("")),
  newPlatformName: z.string().trim().max(120).optional().or(z.literal("")),
  /* ── The leaf's own facts. Only the derivatives need any of these. ── */
  underlying: z.enum(["EQUITY", "DEBT", "GOLD"]).optional(),
  legacyUnits: z.string().optional(),
  underlyingSymbol: z.string().trim().max(40).optional().or(z.literal("")),
  right: z.enum(["CALL", "PUT"]).optional(),
  strike: AMOUNT.optional().or(z.literal("")),
  expiry: z.string().trim().optional().or(z.literal("")),
  contractMonth: z.string().trim().optional().or(z.literal("")),
  lotSize: z.string().trim().optional().or(z.literal("")),
}).superRefine((input, ctx) => {
  /* F13: a derivative without its contract terms would be valued at zero. */
  if (input.kind !== "OPTION" && input.kind !== "FUTURE") return;
  if (!/^[1-9]\d*$/.test(input.lotSize ?? "")) {
    ctx.addIssue({ code: "custom", path: ["lotSize"], message: "Enter the lot size as a whole number, like 50." });
  }
  if (!input.expiry) ctx.addIssue({ code: "custom", path: ["expiry"], message: "Choose the expiry date." });
  if (!input.underlyingSymbol) {
    ctx.addIssue({ code: "custom", path: ["underlyingSymbol"], message: "Name the underlying, like NIFTY." });
  }
  if (input.kind === "OPTION" && (!input.strike || !isPositiveDecimal(input.strike))) {
    ctx.addIssue({ code: "custom", path: ["strike"], message: "Enter the strike price, more than zero." });
  }
});

/**
 * The metadata for the chosen leaf, or `undefined`.
 *
 * Assembled here rather than in the form, because the form's job is to collect
 * strings and the shape belongs to the domain — which validates it against that
 * leaf's own Zod schema in its constructor and refuses a half-specified
 * derivative outright.
 */
function metadataFor(input: z.infer<typeof addSchema>): unknown {
  switch (input.kind) {
    case "ETF":
      return input.underlying ? { underlying: input.underlying } : undefined;
    case "DEBT_FUND":
      return input.legacyUnits === "on" ? { legacyUnits: true } : undefined;
    case "OPTION":
      return {
        underlyingSymbol: (input.underlyingSymbol || "").toUpperCase(),
        right: input.right ?? "CALL",
        strike: input.strike ?? "",
        expiry: input.expiry ?? "",
        lotSize: Number.parseInt(input.lotSize ?? "", 10),
      };
    case "FUTURE":
      return {
        underlyingSymbol: (input.underlyingSymbol || "").toUpperCase(),
        expiry: input.expiry || "",
        contractMonth: input.contractMonth || (input.expiry ?? "").slice(0, 7),
        lotSize: Number.parseInt(input.lotSize ?? "", 10),
      };
    default:
      return undefined;
  }
}

export async function addInstrumentAction(
  _previous: InvestingActionState | null,
  formData: FormData,
): Promise<InvestingActionState> {
  const parsed = addSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return {
      ok: false,
      message: "Check the form.",
      fieldErrors: z.flattenError(parsed.error).fieldErrors as Record<string, string[]>,
    };
  }

  const userId = await currentUserId();
  await ensureSeeded(userId);

  const platform = await resolvePlatform(userId, parsed.data);
  if (!platform.ok) return platform.state;

  const result = await services().investing.addInstrument.execute({
    userId,
    symbol: parsed.data.symbol.toUpperCase(),
    name: parsed.data.name,
    kind: parsed.data.kind,
    isin: parsed.data.isin || null,
    exchange: parsed.data.exchange || null,
    quoteRef: parsed.data.quoteRef || null,
    currency: Currency.of(parsed.data.currency),
    institutionId: platform.institutionId,
    metadata: metadataFor(parsed.data),
  });

  if (!result.ok) return { ok: false, message: result.error.message };

  if (parsed.data.currency !== Currency.reporting.code) {
    const today = todayInIST();
    await services().pricing.fx.refresh(
      parsed.data.currency,
      [Currency.reporting.code],
      DateRange.of(today.plusDays(-7), today),
    );
  }

  revalidatePath("/investments");
  revalidatePath("/platforms");

  /*
   * Says so when the symbol was qualified. The same asset on a second platform
   * cannot keep the same symbol — the column is unique — and a user who typed
   * GOLD999 and finds GOLD999.SAFEGOLD in the table deserves to be told why
   * rather than left to guess that something went wrong.
   */
  const stored = result.value.symbol;
  return {
    ok: true,
    message: result.value.symbolQualified
      ? `${stored} added. The symbol was qualified because ${parsed.data.symbol.toUpperCase()} ` +
        `is already registered on another platform; prices still resolve from the original.`
      : `${stored} added.`,
  };
}

/**
 * Turns what the platform field submitted into an institution id.
 *
 * The "add a platform" case registers on the way past rather than sending the
 * user to a second screen and back — `RegisterInstitution` is idempotent on the
 * normalised name, so doing it here cannot produce a duplicate.
 */
async function resolvePlatform(
  userId: UserId,
  data: { institutionId?: string; newPlatformName?: string; kind: string },
): Promise<
  { ok: true; institutionId: InstitutionId | null } | { ok: false; state: InvestingActionState }
> {
  const chosen = data.institutionId ?? "";
  if (chosen === "") return { ok: true, institutionId: null };

  if (chosen !== NEW_PLATFORM && !chosen.startsWith(SUGGESTED_PLATFORM)) {
    return { ok: true, institutionId: InstitutionId.from(chosen) };
  }

  const name = chosen.startsWith(SUGGESTED_PLATFORM)
    ? chosen.slice(SUGGESTED_PLATFORM.length)
    : (data.newPlatformName ?? "").trim();
  if (name === "") {
    return {
      ok: false,
      state: {
        ok: false,
        message: "Check the form.",
        fieldErrors: { newPlatformName: ["Name the platform, or choose one from the list."] },
      },
    };
  }

  const registered = await services().platforms.register.execute({
    userId,
    name,
    // A vault holds metal and a broker holds everything else; the user can
    // correct it on /platforms if the guess is wrong.
    kind: groupOfKind(data.kind as InstrumentKind) === "DIGITAL_METALS" ? "BULLION" : "BROKER",
  });
  if (!registered.ok) {
    return { ok: false, state: { ok: false, message: registered.error.message } };
  }
  return { ok: true, institutionId: registered.value.institutionId };
}

const tradeSchema = z.object({
  instrumentId: z.string().uuid(),
  accountId: z.string({ error: "Choose an account." }).uuid("Choose an account."),
  quantity: UNITS.refine(isPositiveDecimal, "Enter more than zero units."),
  pricePerUnit: decimalText(2, "the price").refine(isPositiveDecimal, "The price per unit must be more than zero."),
  tradedOn: TRADE_DATE,
  charges: optionalAmount("the charges"),
  deductibleCharges: optionalAmount("the deductible charges"),
  method: z.enum(["FIFO", "LIFO", "HIFO", "AVERAGE_COST", "SPECIFIC_ID"]).optional(),
  idempotencyKey: IDEMPOTENCY_KEY,
});

function tradeParseFailure(error: z.ZodError): InvestingActionState {
  return parseFailureState(
    z.flattenError(error).fieldErrors as Record<string, string[] | undefined>,
    "Check the highlighted fields.",
  );
}

export async function recordBuyAction(
  _previous: InvestingActionState | null,
  formData: FormData,
): Promise<InvestingActionState> {
  const parsed = tradeSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return tradeParseFailure(parsed.error);

  const userId = await currentUserId();
  const instrument = await services().repositories.instruments.findById(
    userId,
    InstrumentId.from(parsed.data.instrumentId),
  );
  if (!instrument) return { ok: false, message: "Instrument not found." };
  const result = await services().investing.recordBuy.execute({
    userId,
    instrumentId: InstrumentId.from(parsed.data.instrumentId),
    fromAccountId: AccountId.from(parsed.data.accountId),
    quantity: Quantity.fromString(parsed.data.quantity),
    pricePerUnit: Money.fromRupees(parsed.data.pricePerUnit, instrument.currency),
    tradedOn: CalendarDate.parse(parsed.data.tradedOn),
    charges: parsed.data.charges ? Money.fromRupees(parsed.data.charges, instrument.currency) : undefined,
    // F4 (0050): a retried submit returns the stored trade instead of posting twice.
    idempotencyKey: parsed.data.idempotencyKey || undefined,
  });

  if (!result.ok) return refusalState(result.error, TRADE_FORM_FIELDS);

  revalidateInvesting(parsed.data.instrumentId);
  return {
    ok: true,
    message: `Bought. The lot opened at ${result.value.costBasis.toString()}, and ${result.value.cashPaid.toString()} left the account.`,
  };
}

/**
 * `fundingAccountId` is the account the money actually left.
 *
 * `OPENING` is the one legitimate exception: gold you already owned when you
 * started using the app was paid for out of a bank balance the ledger never saw,
 * so there is no cash movement to record and the credit belongs to equity. Every
 * *later* purchase did move money, and booking it to equity instead would inflate
 * net worth by the purchase price — the bank still showing cash it no longer has,
 * and the gold showing up beside it.
 */
const OPENING_FUNDING = "OPENING";

const metalHoldingSchema = z.object({
  instrumentId: z.string().trim().min(1, "Investment holding not found."),
  grams: UNITS.refine(isPositiveDecimal, "Enter more than zero grams."),
  invested: AMOUNT.refine(isPositiveDecimal, "The amount paid must be more than zero."),
  recordedOn: TRADE_DATE.refine((value) => value <= todayInIST().toISO(), "The date can't be after today."),
  fundingAccountId: z.string().trim().min(1, "Choose an account.").default(OPENING_FUNDING),
  /** GST and platform fees inside `invested`, kept separate rather than added on. */
  charges: optionalAmount("the GST and fees"),
  idempotencyKey: IDEMPOTENCY_KEY,
});

/** Pulls a fresh rate so the new position is priced the moment it appears. */
async function refreshMetalPrice(instrument: MarketInstrument): Promise<void> {
  const priceKey = instrument.quoteKey();
  await services().pricing.refresh.execute({
    instruments: [
      {
        instrumentId: instrument.id.value,
        symbol: priceKey.ref ?? instrument.symbol,
        assetClass: priceKey.assetClass,
        currency: instrument.currency,
        identifierType: PRICE_IDENTIFIER[priceKey.identifierType] ?? "TICKER",
      },
    ],
    quoteType: priceKey.quoteType as "CLOSE" | "NAV" | "MID" | "LAST",
  });
}

/** Records a digital-metal position without pretending the funding account is new data. */
export async function recordMetalHoldingAction(
  _previous: InvestingActionState | null,
  formData: FormData,
): Promise<InvestingActionState> {
  const parsed = metalHoldingSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return parseFailureState(
      z.flattenError(parsed.error).fieldErrors as Record<string, string[] | undefined>,
      "Check the grams, values and date.",
    );
  }

  const userId = await currentUserId();
  const { repositories } = services();
  const instrumentId = InstrumentId.from(parsed.data.instrumentId);
  const instrument = await repositories.instruments.findById(userId, instrumentId);
  if (!instrument || instrument.unit !== "GRAM") return { ok: false, message: "Digital-metal holding not found." };

  const opening = await repositories.accounts.findByCode(userId, AccountCode.parse(SystemAccountCodes.openingBalances));
  if (!opening) return { ok: false, message: "Opening-balances account is unavailable." };

  const grams = Quantity.fromString(parsed.data.grams);
  const invested = Money.fromRupees(parsed.data.invested, instrument.currency);
  const recordedOn = CalendarDate.parse(parsed.data.recordedOn);
  if (!grams.isPositive || !invested.isPositive) {
    return { ok: false, message: "Grams and invested amount must be positive." };
  }
  const holding = await repositories.accounts.findById(userId, instrument.assetAccountId);
  if (!holding) return { ok: false, message: "Holding account is unavailable." };

  /*
   * `invested` is the all-in amount the user actually paid, so the charges come
   * *out* of it rather than being added to it: the metal cost the remainder, and
   * the two together are still the same rupees that left the account. Adding them
   * would silently inflate every purchase by its own GST.
   */
  const charges = parsed.data.charges
    ? Money.fromRupees(parsed.data.charges, instrument.currency)
    : Money.zero(instrument.currency);
  if (charges.isGreaterThanOrEqual(invested)) {
    return {
      ok: false,
      message:
        "The GST and fees cannot be the whole amount invested — that would leave nothing paid " +
        "for the metal itself.",
      fieldErrors: { charges: ["Must be less than the amount paid."] },
    };
  }

  /*
   * A purchase paid for from a real account is an ordinary buy, and goes through
   * the same use case every other asset does: cash leaves the account, the metal
   * arrives, and net worth is unchanged by the act of buying.
   */
  if (parsed.data.fundingAccountId !== OPENING_FUNDING) {
    const metalCost = invested.minus(charges);
    const result = await services().investing.recordBuy.execute({
      userId,
      instrumentId,
      fromAccountId: AccountId.from(parsed.data.fundingAccountId),
      quantity: grams,
      pricePerUnit: grams.perUnit(metalCost),
      consideration: metalCost,
      tradedOn: recordedOn,
      charges: charges.isPositive ? charges : undefined,
      narration: `Bought ${parsed.data.grams}g of ${instrument.name}`,
      idempotencyKey: parsed.data.idempotencyKey || undefined,
    });
    if (!result.ok) return refusalState(result.error, METAL_FORM_FIELDS);

    await refreshMetalPrice(instrument);
    revalidatePath(`/investments/${instrumentId.value}`);
    revalidatePath("/investments");
    return {
      ok: true,
      message: `Recorded. ${result.value.cashPaid.toString()} left the account and the lot opened at ${result.value.costBasis.toString()}.`,
    };
  }


  // Round 2: one unit of work with the before-latest-sale guard (RecordOpeningPosition).
  const opened = await services().investing.recordOpeningPosition.execute({
    userId,
    instrumentId,
    quantity: grams,
    invested,
    charges,
    tradedOn: recordedOn,
    narration: `Opening position: ${parsed.data.grams}g held on ${instrument.name}`,
    idempotencyKey: parsed.data.idempotencyKey || undefined,
  });
  if (!opened.ok) return refusalState(opened.error, METAL_FORM_FIELDS);

  await refreshMetalPrice(instrument);

  revalidatePath(`/investments/${instrumentId.value}`);
  revalidatePath("/investments");
  return { ok: true, message: "Digital-metal investment recorded." };
}

const metalMutationSchema = metalHoldingSchema.extend({ tradeId: z.string().trim().min(1) });

export async function updateMetalHoldingAction(
  _previous: InvestingActionState | null,
  formData: FormData,
): Promise<InvestingActionState> {
  const parsed = metalMutationSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return parseFailureState(
      z.flattenError(parsed.error).fieldErrors as Record<string, string[] | undefined>,
      "Check the grams, amount and date.",
    );
  }
  const userId = await currentUserId();

  /*
   * A purchase paid from a real account is restated through CorrectTrade, which
   * voids and re-records inside one database transaction. The old path voided
   * first and recorded second, so any refusal of the new figures (charges too
   * high, a closed account) left the purchase deleted and nothing in its place.
   */
  if (parsed.data.fundingAccountId !== OPENING_FUNDING) {
    const { repositories } = services();
    const instrument = await repositories.instruments.findById(userId, InstrumentId.from(parsed.data.instrumentId));
    if (!instrument || instrument.unit !== "GRAM") return { ok: false, message: "Digital-metal holding not found." };
    const grams = Quantity.fromString(parsed.data.grams);
    const invested = Money.fromRupees(parsed.data.invested, instrument.currency);
    const charges = parsed.data.charges
      ? Money.fromRupees(parsed.data.charges, instrument.currency)
      : Money.zero(instrument.currency);
    if (!grams.isPositive || !invested.isPositive) {
      return { ok: false, message: "Grams and invested amount must be positive." };
    }
    if (charges.isGreaterThanOrEqual(invested)) {
      return {
        ok: false,
        message: "The GST and fees cannot be the whole amount invested.",
        fieldErrors: { charges: ["Must be less than the amount paid."] },
      };
    }
    const corrected = await services().investing.correctTrade.execute({
      userId,
      tradeId: parsed.data.tradeId,
      reason: "Digital-metal investment corrected",
      changes: {
        quantity: grams,
        pricePerUnit: grams.perUnit(invested.minus(charges)),
        tradedOn: CalendarDate.parse(parsed.data.recordedOn),
        charges,
        settlementAccountId: AccountId.from(parsed.data.fundingAccountId),
      },
    });
    if (!corrected.ok) return refusalState(corrected.error, METAL_FORM_FIELDS);
    await refreshMetalPrice(instrument);
    revalidatePath(`/investments/${parsed.data.instrumentId}`);
    revalidatePath("/investments");
    return { ok: true, message: "Investment updated." };
  }

  const removed = await services().investing.voidTrade.execute({
    userId,
    tradeId: parsed.data.tradeId,
    mode: "DELETE",
    reason: "Digital-metal investment corrected",
  });
  if (!removed.ok) return { ok: false, message: removed.error.message };
  const replacement = new FormData();
  replacement.set("instrumentId", parsed.data.instrumentId);
  replacement.set("grams", parsed.data.grams);
  replacement.set("invested", parsed.data.invested);
  replacement.set("recordedOn", parsed.data.recordedOn);
  // Carried, not defaulted: an edit that dropped the funding account would move
  // the purchase back onto equity and re-inflate net worth by its own amount.
  replacement.set("fundingAccountId", parsed.data.fundingAccountId);
  if (parsed.data.charges) replacement.set("charges", parsed.data.charges);
  const result = await recordMetalHoldingAction(null, replacement);
  return result.ok ? { ok: true, message: "Investment updated." } : result;
}

const deleteMetalSchema = z.object({
  instrumentId: z.string().uuid(),
  tradeId: z.string().trim().min(1),
});

export async function deleteMetalHoldingAction(
  _previous: InvestingActionState | null,
  formData: FormData,
): Promise<InvestingActionState> {
  const parsed = deleteMetalSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: "Investment not found." };
  const userId = await currentUserId();
  const result = await services().investing.voidTrade.execute({
    userId,
    tradeId: parsed.data.tradeId,
    mode: "DELETE",
    reason: "Digital-metal investment deleted",
  });
  if (!result.ok) return { ok: false, message: result.error.message };
  revalidatePath(`/investments/${parsed.data.instrumentId}`);
  revalidatePath("/investments");
  return { ok: true, message: "Investment deleted." };
}

/**
 * Records a sale.
 *
 * `deductibleCharges` is a separate field rather than a fraction of `charges`,
 * because STT is a real cost that is never deductible against a gain — offering
 * one number would make deducting all of it the path of least resistance.
 */
export async function recordSellAction(
  _previous: InvestingActionState | null,
  formData: FormData,
): Promise<InvestingActionState> {
  const parsed = tradeSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return tradeParseFailure(parsed.error);

  const userId = await currentUserId();
  const instrument = await services().repositories.instruments.findById(
    userId,
    InstrumentId.from(parsed.data.instrumentId),
  );
  if (!instrument) return { ok: false, message: "Instrument not found." };
  const result = await services().investing.recordSell.execute({
    userId,
    instrumentId: InstrumentId.from(parsed.data.instrumentId),
    toAccountId: AccountId.from(parsed.data.accountId),
    quantity: Quantity.fromString(parsed.data.quantity),
    pricePerUnit: Money.fromRupees(parsed.data.pricePerUnit, instrument.currency),
    tradedOn: CalendarDate.parse(parsed.data.tradedOn),
    charges: parsed.data.charges ? Money.fromRupees(parsed.data.charges, instrument.currency) : undefined,
    deductibleCharges: parsed.data.deductibleCharges
      ? Money.fromRupees(parsed.data.deductibleCharges, instrument.currency)
      : undefined,
    method: parsed.data.method,
    idempotencyKey: parsed.data.idempotencyKey || undefined,
  });

  if (!result.ok) return refusalState(result.error, TRADE_FORM_FIELDS);

  revalidateInvesting(parsed.data.instrumentId);
  const terms = result.value.disposals
    .map(
      (disposal) =>
        `${disposal.quantity.toDecimalString()} held ${count(disposal.holdingDays, disposal.holdingDays === 1 ? "day" : "days")}`,
    )
    .join("; ");
  const lots = result.value.disposals.length;
  return {
    ok: true,
    message: `Sold. Realised ${rupee(result.value.realisedGain)} across ${count(lots, lots === 1 ? "lot" : "lots")} — ${terms}.`,
  };
}

const splitSchema = z.object({
  instrumentId: z.string().uuid(),
  from: UNITS,
  to: UNITS,
  exDate: z.string().trim().min(1),
});

/**
 * Applies a split.
 *
 * Recorded as an action with an ex-date rather than an edit to the lots, so it is
 * visible, auditable and reversible — apply the inverse and the units come back.
 */
export async function applySplitAction(
  _previous: InvestingActionState | null,
  formData: FormData,
): Promise<InvestingActionState> {
  const parsed = splitSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: "Give a ratio and an ex-date." };
  const { from, to } = parsed.data;
  return applyCorporate(parsed.data.instrumentId, parsed.data.exDate, undefined, (context) =>
    new Split(context, { from: Quantity.fromString(from), to: Quantity.fromString(to) }),
  ).then((outcome) =>
    outcome.ok
      ? { ok: true, message: `Applied. The position is now ${outcome.quantityAfter} units, at the same cost.` }
      : outcome,
  );
}

const bonusSchema = z.object({
  instrumentId: z.string().uuid(),
  held: UNITS,
  received: UNITS,
  exDate: TRADE_DATE,
});

/** Applies a bonus issue: whole free shares at nil cost, acquired on the ex-date (F31/F32). */
export async function applyBonusAction(
  _previous: InvestingActionState | null,
  formData: FormData,
): Promise<InvestingActionState> {
  const parsed = bonusSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return parseFailureState(z.flattenError(parsed.error).fieldErrors as Record<string, string[] | undefined>, "Give a ratio and an ex-date.");
  const { held, received } = parsed.data;
  return applyCorporate(parsed.data.instrumentId, parsed.data.exDate, undefined, (context) =>
    new Bonus(context, { held: Quantity.fromString(held), received: Quantity.fromString(received) }),
  ).then((outcome) =>
    outcome.ok
      ? { ok: true, message: `Bonus applied. The position is now ${outcome.quantityAfter} units; the new units cost nothing.` }
      : outcome,
  );
}

const dividendSchema = z.object({
  instrumentId: z.string().uuid(),
  accountId: z.string().uuid("Choose the account the dividend was paid into."),
  perUnit: decimalText(4, "the dividend per unit"),
  tds: optionalAmount("the TDS"),
  exDate: TRADE_DATE,
});

/** Records a cash dividend: posted to the ledger as income, lots unchanged (F31). */
export async function recordDividendAction(
  _previous: InvestingActionState | null,
  formData: FormData,
): Promise<InvestingActionState> {
  const parsed = dividendSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return parseFailureState(z.flattenError(parsed.error).fieldErrors as Record<string, string[] | undefined>, "Give the dividend per unit, the account and the ex-date.");
  const { perUnit, tds } = parsed.data;
  return applyCorporate(parsed.data.instrumentId, parsed.data.exDate, parsed.data.accountId, (context) =>
    new DividendCash(
      context,
      UnitPrice.of(perUnit, context.currency),
      tds ? Money.fromRupees(tds, context.currency) : Money.zero(context.currency),
    ),
  ).then((outcome) =>
    outcome.ok ? { ok: true, message: `Dividend recorded: ${outcome.cash} received.` } : outcome,
  );
}

/** The corporate-action forms post the payout account as `accountId`. */
const CORPORATE_FORM_FIELDS = { cashAccountId: "accountId" };

type CorporateOutcome =
  | { ok: true; quantityAfter: string; cash: string }
  | (InvestingActionState & { ok: false });

/**
 * The shared path: the holding is taken as of the day before the ex-date (F29),
 * never today's, and the use case refuses a repeat (F30).
 */
async function applyCorporate(
  instrumentIdText: string,
  exDateText: string,
  cashAccountIdText: string | undefined,
  build: (context: ConstructorParameters<typeof Split>[0]) => CorporateAction,
): Promise<CorporateOutcome> {
  const userId = await currentUserId();
  const { investing, repositories } = services();
  const instrumentId = InstrumentId.from(instrumentIdText);
  const instrument = await repositories.instruments.findById(userId, instrumentId);
  if (!instrument) return { ok: false, message: "That holding no longer exists." };

  let action: CorporateAction;
  try {
    const exDate = CalendarDate.parse(exDateText);
    const openLots = await repositories.lots.openLots(userId, instrumentId);
    action = build({
      instrumentId,
      exDate,
      heldQuantity: heldBeforeExDate(openLots, exDate),
      currency: instrument.currency,
      source: "Manual entry",
    });
  } catch (error) {
    return { ok: false, message: (error as Error).message };
  }

  const result = await investing.applyCorporateAction(userId).execute({
    userId,
    action,
    cashAccountId: cashAccountIdText ? AccountId.from(cashAccountIdText) : undefined,
  });
  if (!result.ok) return { ...refusalState(result.error, CORPORATE_FORM_FIELDS), ok: false };

  revalidateInvesting(instrumentIdText);
  return {
    ok: true,
    quantityAfter: result.value.quantityAfter.toDecimalString(),
    cash: rupee(result.value.cashMoved),
  };
}

function revalidateInvesting(instrumentId: string): void {
  revalidatePath(`/investments/${instrumentId}`);
  revalidatePath("/investments");
  revalidatePath("/accounts");
  revalidatePath("/transactions");
  revalidatePath("/dashboard");
}

const PRICE_IDENTIFIER: Readonly<Record<string, IdentifierType>> = {
  SYMBOL: "TICKER",
  ISIN: "ISIN",
  SCHEME_CODE: "SCHEME_CODE",
  SLUG: "METAL",
};

/** Refreshes all registered instruments in provider-sized batches. */
export async function refreshPortfolioAction(
  _previous: InvestingActionState | null,
  formData: FormData,
): Promise<InvestingActionState> {
  const userId = await currentUserId();
  const { repositories, pricing } = services();
  const instruments = await repositories.instruments.list(userId, { includeClosed: false });
  if (instruments.length === 0) return { ok: false, message: "Add an instrument first." };

  const guard = portfolioRefreshGuard.acquire(userId.value, instruments.length);
  if (!guard.ok) {
    if (guard.reason === "COOLDOWN") {
      return {
        ok: false,
        code: "REFRESH_RATE_LIMITED",
        message: `Prices were refreshed recently. Try again in ${guard.retryAfterSeconds ?? 1} second(s).`,
      };
    }
    if (guard.reason === "IN_PROGRESS") {
      return { ok: false, code: "REFRESH_IN_PROGRESS", message: "A price refresh is already running for this portfolio." };
    }
    return {
      ok: false,
      code: "REFRESH_BUDGET_EXCEEDED",
      message: "This portfolio is too large for an interactive refresh. Use the scheduled market-data job.",
    };
  }

  try {
    const refsByQuoteType = new Map<string, InstrumentRef[]>();
    for (const instrument of instruments) {
      const key = instrument.quoteKey();
      const ref: InstrumentRef = {
        instrumentId: instrument.id.value,
        symbol: key.ref ?? instrument.symbol,
        assetClass: key.assetClass,
        currency: instrument.currency,
        identifierType: PRICE_IDENTIFIER[key.identifierType] ?? "TICKER",
        exchange: instrument.props.exchange ?? null,
      };
      refsByQuoteType.set(key.quoteType, [...(refsByQuoteType.get(key.quoteType) ?? []), ref]);
    }

    const refreshOutputs: RefreshPricesOutput[] = [];
    for (const [quoteType, refs] of refsByQuoteType) {
      const result = await pricing.refresh.execute({
        instruments: refs,
        quoteType: quoteType as "CLOSE" | "NAV" | "MID" | "LAST",
      });
      if (!result.ok) return { ok: false, message: result.error.message };
      refreshOutputs.push(result.value);
    }

    const today = todayInIST();
    const foreignCurrencies = [...new Set(
      instruments
        .map((instrument) => instrument.currency.code)
        .filter((currency) => currency !== Currency.reporting.code),
    )];
    const fxErrors: string[] = [];
    for (const currency of foreignCurrencies) {
      const refreshed = await pricing.fx.refresh(
        currency,
        [Currency.reporting.code],
        DateRange.of(today.plusDays(-7), today),
      );
      fxErrors.push(...refreshed.errors);
    }

    revalidatePath("/investments");
    revalidatePath("/investments/data");
    revalidatePath("/investments/tracker");
    const detailInstrumentId = formData.get("instrumentId");
    if (typeof detailInstrumentId === "string" && detailInstrumentId.length > 0) {
      revalidatePath(`/investments/${detailInstrumentId}`);
    }
    revalidatePath("/dashboard");
  /*
   * The accumulators, not the last loop iteration's result: quotes are fetched
   * one batch per quote type, so reporting only the final batch would have
   * undercounted a portfolio holding both shares and mutual funds.
   */
    const summary = summarizePortfolioRefresh(refreshOutputs, fxErrors);
    if (!summary.ok) return { ok: false, code: summary.code, message: summary.message };
    return { ok: true, message: summary.message };
  } finally {
    guard.release();
  }
}

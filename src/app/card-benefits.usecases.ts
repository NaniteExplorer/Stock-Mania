/**
 * Card catalog and benefit use cases (card-benefits.md, Phase 1).
 *
 * The benefit view pairs a card with its catalog entry (when the owner matched one),
 * rebuilds about a year of statements to sum spends, and works out each lounge term's
 * status from those spends and the visits the owner logged. Nothing computed is stored.
 */
import { Err, Ok, ValidationError, type AppError, type Result, type UseCase, type UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import type { AccountId } from "@/domain/accounts";
import type { CardStatement } from "@/domain/assets";
import {
  ageInDays,
  BENEFIT_KEYS,
  loungeStatus,
  STALE_AFTER_DAYS,
  type BenefitUse,
  type CardBenefitReader,
  type CardBenefitWriter,
  type CardSpend,
  type CatalogCard,
  type LoungeStatus,
} from "@/domain/card-catalog";

export interface CardHistoryReader {
  execute(input: { userId: UserId; accountId: AccountId; asOf: CalendarDate; cycles?: number }): Promise<Result<{ readonly statements: readonly CardStatement[] }, AppError>>;
}

export type CatalogLookup = (productId: string) => CatalogCard | null;

/** Spends net of refunds, and the earliest day the rebuilt statements cover with certainty. */
export function spendsFrom(statements: readonly CardStatement[]): { spends: CardSpend[]; historyFrom: CalendarDate | null } {
  const spends: CardSpend[] = [];
  let earliest: CalendarDate | null = null;
  for (const statement of statements) {
    for (const movement of statement.movements) {
      if (!earliest || movement.on.isBefore(earliest)) earliest = movement.on;
      if (movement.kind === "SPEND") spends.push({ on: movement.on, amount: movement.amount });
      if (movement.kind === "REFUND") spends.push({ on: movement.on, amount: movement.amount.negated() });
    }
  }
  // Coverage starts at the first movement Kosh holds. An opening balance is not taken as
  // proof of earlier coverage: it may be one imported entry, not every day (QA R2). This
  // only ever makes a status UNKNOWN sooner, never a false "locked".
  return { spends, historyFrom: earliest };
}

export interface CardBenefitsView {
  readonly product: CatalogCard | null;
  readonly lounges: readonly LoungeStatus[];
  readonly uses: readonly BenefitUse[];
  readonly sourceAgeDays: number | null;
  readonly stale: boolean;
}

export class ViewCardBenefits implements UseCase<{ userId: UserId; accountId: AccountId; asOf: CalendarDate }, CardBenefitsView> {
  constructor(
    private readonly cards: CardHistoryReader,
    private readonly reader: CardBenefitReader,
    private readonly catalog: CatalogLookup,
  ) {}

  async execute(input: { userId: UserId; accountId: AccountId; asOf: CalendarDate }): Promise<Result<CardBenefitsView, AppError>> {
    const links = await this.reader.linksFor(input.userId, [input.accountId.value]);
    const productId = links.get(input.accountId.value);
    const product = productId ? this.catalog(productId) : null;
    if (!product) return Ok({ product: null, lounges: [], uses: [], sourceAgeDays: null, stale: false });

    const history = await this.cards.execute({ userId: input.userId, accountId: input.accountId, asOf: input.asOf, cycles: 13 });
    if (!history.ok) return history;
    const { spends, historyFrom } = spendsFrom(history.value.statements);
    const zero = Money.zero(history.value.statements[0]?.opening.currency);
    const uses = await this.reader.usesFor(input.userId, input.accountId.value, CalendarDate.of(input.asOf.year - 1, 1, 1));
    const lounges = product.lounges.map((term) => loungeStatus({ term, today: input.asOf, spends, historyFrom, uses, zero }));
    const sourceAgeDays = ageInDays(product.source.retrievedOn, input.asOf);
    return Ok({ product, lounges, uses, sourceAgeDays, stale: sourceAgeDays === null || sourceAgeDays > STALE_AFTER_DAYS });
  }
}

/** Matches a card account to a catalog card, or clears the match with an empty id. */
export class LinkCardProduct implements UseCase<{ userId: UserId; accountId: AccountId; productId: string }, void> {
  constructor(private readonly writer: CardBenefitWriter, private readonly catalog: CatalogLookup) {}

  async execute(input: { userId: UserId; accountId: AccountId; productId: string }): Promise<Result<void, AppError>> {
    if (input.productId === "") {
      await this.writer.unlink(input.userId, input.accountId.value);
      return Ok(undefined);
    }
    if (!this.catalog(input.productId)) return Err(new ValidationError("That card is not in the catalog."));
    await this.writer.link(input.userId, input.accountId.value, input.productId);
    return Ok(undefined);
  }
}

export interface LogBenefitUseInput {
  readonly userId: UserId;
  readonly accountId: AccountId;
  readonly benefitKey: string;
  readonly usedOn: string;
  readonly quantity: number;
  readonly note: string | null;
  readonly asOf: CalendarDate;
}

/** Logs a lounge visit. Future dates and dates more than two years back are refused. */
export class LogBenefitUse implements UseCase<LogBenefitUseInput, void> {
  constructor(private readonly writer: CardBenefitWriter) {}

  async execute(input: LogBenefitUseInput): Promise<Result<void, AppError>> {
    if (!(BENEFIT_KEYS as readonly string[]).includes(input.benefitKey)) return Err(new ValidationError("Choose domestic or international."));
    let usedOn: CalendarDate;
    try {
      usedOn = CalendarDate.parse(input.usedOn);
    } catch {
      return Err(new ValidationError("Enter the visit date as yyyy-mm-dd."));
    }
    if (usedOn.isAfter(input.asOf)) return Err(new ValidationError("A visit cannot be in the future."));
    if (usedOn.isBefore(input.asOf.plusYears(-2))) return Err(new ValidationError("That date is more than two years ago."));
    if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 20) return Err(new ValidationError("Visits must be a whole number from 1 to 20."));
    const note = input.note?.trim() || null;
    if (note && note.length > 200) return Err(new ValidationError("Keep the note under 200 characters."));
    await this.writer.logUse(input.userId, { accountId: input.accountId.value, benefitKey: input.benefitKey, usedOn, quantity: input.quantity, note });
    return Ok(undefined);
  }
}

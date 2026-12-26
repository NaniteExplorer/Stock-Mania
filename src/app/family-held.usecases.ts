/**
 * The Family register: use cases (family-held-assets-feasibility.md, Amendment 2026-12-25).
 *
 * Record / repost / void / restore each post or reverse ONE ordinary ledger
 * transaction and change the register row in the same SQL transaction. The register
 * never feeds net worth, standing, scoring or projections (AC4); the only number it
 * hands outside its own screens is `count`, a number of items, never money.
 *
 * Ledger shape (Amendment A1/A2):
 * - GIFT (SPEND / ASSET / LIABILITY): Dr Expenses:Family|Gifts, Cr paying account
 *   (an owner asset, or an owner liability such as a card or loan).
 * - LOAN (SPEND / ASSET): Dr Assets:Receivables ("Money Owed to Me"), Cr paying asset.
 */
import { Err, Ok, DomainError, NotFoundError, ValidationError, newUuid, type AppError, type Clock, type Result, type UserId } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { AccountCode, AccountId, type Account, type AccountRepository } from "@/domain/accounts";
import { Expense, TransactionId, Transfer, accountRef, type Transaction, type TransactionRepository } from "@/domain/transactions";
import {
  ERROR_MESSAGES, debitAccountCode, draftOf, estimateValue, familyBreakdown, fundingAmount, lifetimeGiven, lifetimeLent, sameSubmission, validateDraft,
  type FamilyBreakdown, type FamilyHeldDraft, type FamilyHeldError, type FamilyHeldItem, type FundingChange, type MetalQuote, type RegisterFieldsPatch, type ValidDraft,
} from "@/domain/family-held";

/** Read port (implemented by `DrizzleFamilyHeldRepository`). Owner-scoped. */
export interface FamilyHeldReader {
  list(userId: UserId, options?: { includeDeleted?: boolean }): Promise<FamilyHeldItem[]>;
  get(userId: UserId, id: string): Promise<FamilyHeldItem | null>;
  findByKey(userId: UserId, key: string): Promise<FamilyHeldItem | null>;
  countLive(userId: UserId): Promise<number>;
  beneficiaryNames(userId: UserId): Promise<string[]>;
  fundingAccounts(userId: UserId, txnIds: readonly string[]): Promise<Map<string, { accountId: string; accountName: string }>>;
  fundingHistory(userId: UserId, id: string): Promise<FundingHistoryEntry[]>;
  latestMetalQuote(userId: UserId, metal: "GOLD" | "SILVER"): Promise<MetalQuote | null>;
}
export interface FundingHistoryEntry { id: string; date: string; description: string; fingerprint: string | null; reverses: string | null }

/** Write port (implemented by `DrizzleFamilyHeldWriter`): each call is one atomic, audited unit of work. */
export interface FamilyHeldWriterPort {
  record(userId: UserId, id: string, draft: ValidDraft, key: string, funding: Transaction): Promise<FamilyHeldItem>;
  update(userId: UserId, id: string, next: ValidDraft, expectedUpdatedAt: number): Promise<FamilyHeldItem | "STALE" | "NOT_FOUND">;
  repost(userId: UserId, id: string, next: ValidDraft, reversal: Transaction, funding: Transaction, seq: number, expectedUpdatedAt: number): Promise<FamilyHeldItem | "STALE">;
  void(userId: UserId, id: string, reversal: Transaction): Promise<void>;
  restore(userId: UserId, id: string, funding: Transaction, seq: number): Promise<FamilyHeldItem>;
}

/** A refusal carrying the domain error codes, so forms can show each message. */
export class FamilyHeldRefusal extends ValidationError {
  constructor(readonly reasons: readonly FamilyHeldError[]) {
    super(reasons.map((r) => ERROR_MESSAGES[r]).join(" "));
  }
}
const refuse = (...reasons: FamilyHeldError[]) => Err(new FamilyHeldRefusal(reasons));

const ASSET_FUNDING = new Set(["CASH", "WALLET", "BANK", "SAVINGS"]);
const LIABILITY_FUNDING = new Set(["CREDIT_CARD", "LOAN"]);

export interface FamilyHeldRow {
  readonly item: FamilyHeldItem;
  readonly paidFrom: string | null;
  /** Display-only estimate (ASSET only). Never summed. `null` = no estimate. */
  readonly estimate: { minor: bigint; asOf: string; source: "MANUAL" | "METAL_FEED" } | null;
  /** METAL_FEED chosen but no quote: show "price unavailable", never ₹0. */
  readonly priceUnavailable: boolean;
}

export interface FamilyHeldView {
  readonly rows: readonly FamilyHeldRow[];
  /** "Given to family · lifetime": live GIFT cost + charges. */
  readonly givenMinor: bigint;
  /** Lent to family (live LOAN principal paid out); repaid via "Money Owed to Me". */
  readonly lentMinor: bigint;
  readonly breakdown: FamilyBreakdown;
  readonly names: readonly string[];
  readonly removed: readonly FamilyHeldItem[];
}

export class FamilyHeldService {
  constructor(
    private readonly repo: FamilyHeldReader,
    private readonly accounts: AccountRepository,
    private readonly journal: TransactionRepository,
    private readonly clock: Clock,
    private readonly writer: (userId: UserId) => FamilyHeldWriterPort,
  ) {}

  private today(): string {
    return this.clock.today();
  }

  /** Builds the funding transaction for a valid draft, or a refusal. */
  private async buildFunding(userId: UserId, d: ValidDraft, itemId: string, seq: number): Promise<Result<Transaction, AppError>> {
    const funding = await this.accounts.findById(userId, AccountId.from(d.fundingAccountId)).catch(() => null);
    if (!funding || !this.fundingAllowed(funding, d)) return refuse("FUNDING_ACCOUNT_INVALID");
    const debit = await this.accounts.findByCode(userId, AccountCode.parse(debitAccountCode(d)));
    if (!debit || debit.isClosed) return Err(new DomainError("FAMILY_HELD_ACCOUNT_MISSING", `The ${debitAccountCode(d)} account is missing from your chart.`));
    const context = {
      userId, txnDate: CalendarDate.parse(d.purchaseDate), today: CalendarDate.parse(this.today()),
      description: `For ${d.beneficiaryName}: ${d.description}`,
      source: accountRef(funding), destination: accountRef(debit),
      txnSource: "MANUAL" as const, fingerprint: `family-held:${itemId}:${seq}`,
    };
    const amount = Money.fromMinor(fundingAmount(d), Currency.of("INR"));
    try {
      return Ok(d.treatment === "LOAN" ? Transfer.record(context, { amount }) : Expense.record(context, { amount }));
    } catch (error) {
      if (error instanceof DomainError) return refuse("FUNDING_ACCOUNT_INVALID");
      throw error;
    }
  }

  private fundingAllowed(a: Account, d: ValidDraft): boolean {
    if (a.isClosed || !a.acceptsPostings || a.currency.code !== "INR") return false;
    const sub = a.subtype ?? "";
    const isAsset = a.type.name === "ASSET" && ASSET_FUNDING.has(sub);
    const isLiability = a.type.name === "LIABILITY" && LIABILITY_FUNDING.has(sub);
    if (d.recordType === "LIABILITY") return isLiability;            // A1: an obligation taken for family
    if (d.treatment === "LOAN") return isAsset;                      // lending moves your own money
    if (d.recordType === "ASSET") return isAsset || isLiability;
    return isAsset || isLiability;                                   // SPEND
  }

  async record(userId: UserId, draft: FamilyHeldDraft, idempotencyKey: string): Promise<Result<FamilyHeldItem, AppError>> {
    const key = idempotencyKey.trim();
    if (key.length === 0 || key.length > 100) return Err(new ValidationError("Missing form key. Reload the form."));
    const v = validateDraft(draft, this.today());
    if (!v.ok) return refuse(...v.errors);
    const existing = await this.repo.findByKey(userId, key);
    if (existing) return sameSubmission(existing, v.value) ? Ok(existing) : refuse("IDEMPOTENCY_CONFLICT");
    const id = newUuid();
    const funding = await this.buildFunding(userId, v.value, id, 1);
    if (!funding.ok) return funding;
    try {
      return Ok(await this.writer(userId).record(userId, id, v.value, key, funding.value));
    } catch (error) {
      // A concurrent duplicate submit loses the unique-index race: return the winner.
      const raced = await this.repo.findByKey(userId, key);
      if (raced) return sameSubmission(raced, v.value) ? Ok(raced) : refuse("IDEMPOTENCY_CONFLICT");
      throw error;
    }
  }

  async update(userId: UserId, id: string, patch: RegisterFieldsPatch, expectedUpdatedAt: number): Promise<Result<FamilyHeldItem, AppError>> {
    const item = await this.repo.get(userId, id);
    if (!item || item.deleted) return refuse("NOT_FOUND");
    const paid = (await this.repo.fundingAccounts(userId, [item.fundingTxnId])).get(item.fundingTxnId);
    const v = validateDraft(draftOf(item, paid?.accountId ?? "-", patch), this.today());
    if (!v.ok) return refuse(...v.errors);
    const out = await this.writer(userId).update(userId, id, v.value, expectedUpdatedAt);
    if (out === "STALE") return refuse("STALE_VERSION");
    if (out === "NOT_FOUND") return refuse("NOT_FOUND");
    return Ok(out);
  }

  private async reversalOf(userId: UserId, item: FamilyHeldItem): Promise<Result<Transaction, AppError>> {
    const original = await this.journal.findById(userId, TransactionId.from(item.fundingTxnId));
    if (!original) return Err(new NotFoundError("Funding transaction", item.fundingTxnId));
    return Ok(original.reverse({ description: `Reversal (family record change): ${original.description}` }));
  }

  /** D3: amount, date, paying account or gift↔loan change = reversal + new posting. */
  async repost(userId: UserId, id: string, change: FundingChange, expectedUpdatedAt: number): Promise<Result<FamilyHeldItem, AppError>> {
    const item = await this.repo.get(userId, id);
    if (!item || item.deleted) return refuse("NOT_FOUND");
    if (item.updatedAt !== expectedUpdatedAt) return refuse("STALE_VERSION");
    const paid = (await this.repo.fundingAccounts(userId, [item.fundingTxnId])).get(item.fundingTxnId);
    const v = validateDraft(draftOf(item, paid?.accountId ?? "", change), this.today());
    if (!v.ok) return refuse(...v.errors);
    const reversal = await this.reversalOf(userId, item);
    if (!reversal.ok) return reversal;
    const seq = item.fundingSeq + 1;
    const funding = await this.buildFunding(userId, v.value, id, seq);
    if (!funding.ok) return funding;
    const out = await this.writer(userId).repost(userId, id, v.value, reversal.value, funding.value, seq, expectedUpdatedAt);
    return out === "STALE" ? refuse("STALE_VERSION") : Ok(out);
  }

  async void(userId: UserId, id: string): Promise<Result<void, AppError>> {
    const item = await this.repo.get(userId, id);
    if (!item) return refuse("NOT_FOUND");
    if (item.deleted) return refuse("ALREADY_VOIDED");
    const reversal = await this.reversalOf(userId, item);
    if (!reversal.ok) return reversal;
    await this.writer(userId).void(userId, id, reversal.value);
    return Ok();
  }

  async restore(userId: UserId, id: string): Promise<Result<FamilyHeldItem, AppError>> {
    const item = await this.repo.get(userId, id);
    if (!item) return refuse("NOT_FOUND");
    if (!item.deleted) return refuse("NOT_VOIDED");
    const paid = (await this.repo.fundingAccounts(userId, [item.fundingTxnId])).get(item.fundingTxnId);
    const v = validateDraft(draftOf(item, paid?.accountId ?? ""), this.today());
    if (!v.ok) return refuse(...v.errors);
    const seq = item.fundingSeq + 1;
    const funding = await this.buildFunding(userId, v.value, id, seq);
    if (!funding.ok) return funding;
    return Ok(await this.writer(userId).restore(userId, id, funding.value, seq));
  }

  private async quotes(userId: UserId, items: readonly FamilyHeldItem[]): Promise<{ GOLD: MetalQuote | null; SILVER: MetalQuote | null }> {
    const need = (m: "GOLD" | "SILVER") => items.some((i) => i.kind === m && i.valuation.mode === "METAL_FEED");
    const safe = (m: "GOLD" | "SILVER") => (need(m) ? this.repo.latestMetalQuote(userId, m).catch(() => null) : Promise.resolve(null));
    const [GOLD, SILVER] = await Promise.all([safe("GOLD"), safe("SILVER")]);
    return { GOLD, SILVER };
  }

  private rowsOf(items: readonly FamilyHeldItem[], paid: Map<string, { accountName: string }>, q: { GOLD: MetalQuote | null; SILVER: MetalQuote | null }): FamilyHeldRow[] {
    return items.map((item) => {
      const quote = item.kind === "GOLD" ? q.GOLD : item.kind === "SILVER" ? q.SILVER : null;
      const estimate = estimateValue(item, quote);
      return { item, paidFrom: paid.get(item.fundingTxnId)?.accountName ?? null, estimate, priceUnavailable: item.valuation.mode === "METAL_FEED" && estimate === null };
    });
  }

  async list(userId: UserId): Promise<FamilyHeldView> {
    const all = await this.repo.list(userId, { includeDeleted: true });
    const live = all.filter((i) => !i.deleted);
    const [paid, q, names] = await Promise.all([this.repo.fundingAccounts(userId, live.map((i) => i.fundingTxnId)), this.quotes(userId, live), this.repo.beneficiaryNames(userId)]);
    return { rows: this.rowsOf(live, paid, q), givenMinor: lifetimeGiven(live), lentMinor: lifetimeLent(live), breakdown: familyBreakdown(live), names, removed: all.filter((i) => i.deleted) };
  }

  async detail(userId: UserId, id: string): Promise<{ row: FamilyHeldRow; fundingAccountId: string | null; history: FundingHistoryEntry[] } | null> {
    const item = await this.repo.get(userId, id);
    if (!item) return null;
    const [paidMap, q, history] = await Promise.all([this.repo.fundingAccounts(userId, [item.fundingTxnId]), this.quotes(userId, [item]), this.repo.fundingHistory(userId, id)]);
    return { row: this.rowsOf([item], paidMap, q)[0], fundingAccountId: paidMap.get(item.fundingTxnId)?.accountId ?? null, history };
  }

  /** Accounts a family payment may come from (open INR cash/bank/wallet/savings and cards/loans). */
  async payingAccounts(userId: UserId): Promise<{ id: string; name: string; side: "ASSET" | "LIABILITY" }[]> {
    const all = await this.accounts.list(userId);
    return all.filter((a) => a.acceptsPostings && a.currency.code === "INR" && ((a.type.name === "ASSET" && ASSET_FUNDING.has(a.subtype ?? "")) || (a.type.name === "LIABILITY" && LIABILITY_FUNDING.has(a.subtype ?? ""))))
      .map((a) => ({ id: a.id.value, name: a.displayName, side: a.type.name as "ASSET" | "LIABILITY" }));
  }

  /** A number of items, never money — the only figure the Worth screen may show (D1). */
  count(userId: UserId): Promise<number> {
    return this.repo.countLive(userId);
  }
}

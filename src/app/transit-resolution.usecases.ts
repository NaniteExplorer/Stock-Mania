/**
 * Resolves Wallet legs parked in `Assets:Transfers in Transit`
 * (earned-income-and-wallet-reclassification.md, amendment 2026-12-29).
 *
 * Kosh has read-only access to Wallet: everything here is a correction in Kosh's own
 * ledger. Originals stay live (their `externalId`/fingerprint keep the next Wallet
 * sync quiet); each correction is an audited reversal:
 *
 * - **Pair** — one `saveBatch` (one SQL transaction, one request id): reversal of both
 *   transit transactions + one direct transfer between the two real accounts, whose
 *   `reference` (`transit-pair:<out>:<in>`) is the idempotency key. Net worth unchanged.
 * - **Duplicate of existing** — the counterpart already records the movement as a real
 *   transfer: one audited reversal of the transit transaction.
 * - **Unmatched** — untouched; surfaced on the dashboard.
 *
 * Before matching, resolutions the sync made stale (an original tombstoned because the
 * Wallet record was edited/deleted) are tombstoned, so the surviving leg is open again.
 */
import { AppError, Clock, Err, Ok, Result, UserId, ValidationError } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { AccountCode, AccountRepository, SystemAccountCodes, type Account } from "@/domain/accounts";
import { Transaction, TransactionId, TransactionRepository, accountRef } from "@/domain/transactions";
import {
  TransitTransferMatcher,
  type ExistingTransferPosting,
  type TransitDuplicate,
  type TransitLeg,
  type TransitPair,
} from "@/domain/transit-transfer-matcher";
import { RecordTransaction } from "@/app/ledger.usecases";

export const TRANSIT_PAIR_REFERENCE_PREFIX = "transit-pair:";

export interface TransitLedgerQuery {
  /** Live 2-leg Wallet transactions between transit and a balance-sheet account, not reversed. */
  openWalletTransitLegs(userId: UserId, transitAccountId: string): Promise<readonly TransitLeg[]>;
  /** Live, unreversed 2-leg transfers between two non-transit balance-sheet accounts touching these accounts. */
  existingTransferPostings(
    userId: UserId,
    transitAccountId: string,
    accountIds: readonly string[],
    range: { readonly from: string; readonly to: string },
  ): Promise<readonly ExistingTransferPosting[]>;
  liveTransitPairReferences(userId: UserId): Promise<ReadonlySet<string>>;
  /** Corrections whose original the sync has since tombstoned. */
  staleTransitResolutionIds(userId: UserId, transitAccountId: string): Promise<readonly string[]>;
}

export interface ResolveTransitTransfersInput {
  readonly userId: UserId;
  readonly mode: "dry-run" | "apply";
}

export interface UnpairedTransitLeg {
  readonly transactionId: string;
  readonly date: string;
  readonly description: string;
  readonly accountName: string;
  /** Signed as transit sees it: + money left the account, − money reached it. */
  readonly transitAmount: Money;
}

export interface TransitResolutionReport {
  readonly mode: "dry-run" | "apply";
  readonly pairs: { readonly count: number; readonly amount: Money };
  /** `transitNet`: the duplicates' legs signed as transit sees them; reversing them moves transit by −transitNet and book net worth by +transitNet. */
  readonly duplicates: { readonly count: number; readonly amount: Money; readonly transitNet: Money };
  readonly unmatched: { readonly count: number; readonly transitNet: Money; readonly legs: readonly UnpairedTransitLeg[] };
  readonly staleRemoved: number;
  readonly requestIds: readonly string[];
  readonly problems: readonly string[];
}

export class ResolveTransitTransfers {
  constructor(
    private readonly query: TransitLedgerQuery,
    private readonly accounts: AccountRepository,
    private readonly journal: TransactionRepository,
    private readonly clock: Clock,
    private readonly matcher: TransitTransferMatcher = new TransitTransferMatcher(),
    private readonly currency: Currency = Currency.reporting,
  ) {}

  async execute(input: ResolveTransitTransfersInput): Promise<Result<TransitResolutionReport, AppError>> {
    const transit = await this.accounts.findByCode(input.userId, AccountCode.parse(SystemAccountCodes.transfersInTransit));
    const zero = Money.zero(this.currency);
    if (!transit) {
      return Ok({ mode: input.mode, pairs: { count: 0, amount: zero }, duplicates: { count: 0, amount: zero, transitNet: zero }, unmatched: { count: 0, transitNet: zero, legs: [] }, staleRemoved: 0, requestIds: [], problems: [] });
    }
    const transitId = transit.id.value;
    const requestIds: string[] = [];
    const problems: string[] = [];

    const stale = await this.query.staleTransitResolutionIds(input.userId, transitId);
    if (input.mode === "apply" && stale.length > 0) {
      const done = await this.journal.softDeleteMany(input.userId, stale.map((id) => TransactionId.from(id)), this.clock.now());
      requestIds.push(done.requestId);
    }

    const legs = await this.query.openWalletTransitLegs(input.userId, transitId);
    const result = this.matcher.match(legs, await this.existingFor(input.userId, transitId, legs));
    const all = await this.accounts.list(input.userId, { includeClosed: true });
    const byId = new Map(all.map((account) => [account.id.value, account]));
    const done = await this.query.liveTransitPairReferences(input.userId);

    let pairs = 0;
    let pairAmount = zero;
    for (const pair of result.pairs) {
      const reference = this.referenceOf(pair);
      if (done.has(reference)) continue;
      pairs += 1;
      pairAmount = pairAmount.plus(Money.fromMinor(pair.outgoing.amountMinor, this.currency));
      if (input.mode !== "apply") continue;
      const outcome = await this.applyPair(input.userId, pair, reference, byId);
      if (outcome.ok) requestIds.push(outcome.value);
      else problems.push(outcome.error.message);
    }

    let duplicateAmount = zero;
    let duplicateTransitNet = zero;
    for (const duplicate of result.duplicates) {
      duplicateAmount = duplicateAmount.plus(Money.fromMinor(duplicate.leg.amountMinor, this.currency));
      duplicateTransitNet = duplicateTransitNet.plus(this.signed(duplicate.leg));
      if (input.mode !== "apply") continue;
      const outcome = await this.applyDuplicate(input.userId, duplicate);
      if (outcome.ok) requestIds.push(outcome.value);
      else problems.push(outcome.error.message);
    }

    const unpaired: UnpairedTransitLeg[] = [];
    let transitNet = zero;
    for (const leg of result.unmatched) {
      const txn = await this.journal.findById(input.userId, TransactionId.from(leg.transactionId));
      const amount = this.signed(leg);
      transitNet = transitNet.plus(amount);
      unpaired.push({
        transactionId: leg.transactionId,
        date: leg.date,
        description: txn?.description ?? "",
        accountName: byId.get(leg.counterpartAccountId)?.displayName ?? "Account",
        transitAmount: amount,
      });
    }

    return Ok({
      mode: input.mode,
      pairs: { count: pairs, amount: pairAmount },
      duplicates: { count: result.duplicates.length, amount: duplicateAmount, transitNet: duplicateTransitNet },
      unmatched: { count: unpaired.length, transitNet, legs: unpaired },
      staleRemoved: stale.length,
      requestIds,
      problems,
    });
  }

  private signed(leg: TransitLeg): Money {
    return Money.fromMinor(leg.transitDirection === "DEBIT" ? leg.amountMinor : -leg.amountMinor, this.currency);
  }

  private referenceOf(pair: TransitPair): string {
    return `${TRANSIT_PAIR_REFERENCE_PREFIX}${pair.outgoing.transactionId}:${pair.incoming.transactionId}`;
  }

  private async existingFor(userId: UserId, transitId: string, legs: readonly TransitLeg[]): Promise<readonly ExistingTransferPosting[]> {
    if (legs.length === 0) return [];
    const dates = legs.map((leg) => leg.date).sort();
    const shift = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    const window = TransitTransferMatcher.MAX_GAP_DAYS;
    return this.query.existingTransferPostings(userId, transitId, [...new Set(legs.map((leg) => leg.counterpartAccountId))], {
      from: shift(dates[0], -window),
      to: shift(dates[dates.length - 1], window),
    });
  }

  /** Reversal of both transit transactions + the direct transfer, atomically. */
  private async applyPair(userId: UserId, pair: TransitPair, reference: string, byId: ReadonlyMap<string, Account>): Promise<Result<string, AppError>> {
    const out = await this.journal.findById(userId, TransactionId.from(pair.outgoing.transactionId));
    const into = await this.journal.findById(userId, TransactionId.from(pair.incoming.transactionId));
    const from = byId.get(pair.outgoing.counterpartAccountId);
    const to = byId.get(pair.incoming.counterpartAccountId);
    if (!out || !into || !from || !to) return Err(new ValidationError("A transit pair could not be loaded; it will be tried again on the next sync."));
    const built = RecordTransaction.build(
      from,
      to,
      {
        userId,
        txnDate: out.txnDate,
        description: `Transfer ${from.displayName} → ${to.displayName} (paired from transit: ${out.description})`,
        source: accountRef(from),
        destination: accountRef(to),
        txnSource: out.context.txnSource ?? "IMPORT",
        reference,
        externalId: null,
        importBatchId: null,
        fingerprint: null,
        counterpartyId: null,
        isForecast: false,
      },
      { amount: Money.fromMinor(pair.outgoing.amountMinor, this.currency), categoryId: null },
      undefined,
    );
    if (!built.ok) return Err(built.error);
    const batch: Transaction[] = [
      out.reverse({ description: `Paired out of transit: ${out.description}` }),
      into.reverse({ description: `Paired out of transit: ${into.description}` }),
      built.value,
    ];
    const { requestId } = await this.journal.saveBatch(userId, batch, this.clock.now());
    return Ok(requestId);
  }

  private async applyDuplicate(userId: UserId, duplicate: TransitDuplicate): Promise<Result<string, AppError>> {
    const original = await this.journal.findById(userId, TransactionId.from(duplicate.leg.transactionId));
    if (!original) return Err(new ValidationError("A duplicate transit entry could not be loaded; it will be tried again on the next sync."));
    const { requestId } = await this.journal.saveBatch(
      userId,
      [original.reverse({ description: `Already recorded (transaction ${duplicate.existingTransactionId}): ${original.description}` })],
      this.clock.now(),
    );
    return Ok(requestId);
  }
}

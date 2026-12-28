/**
 * One-off, idempotent reclassification of Wallet-synced transactions that were
 * booked to `Income:Uncategorized` / `Expenses:Uncategorized` before
 * {@link WalletCategoryMapper} existed.
 *
 * Spec: _architecture/requirements/earned-income-and-wallet-reclassification.md (D3–D5).
 *
 * The ledger is append-only, so a correction is a **replacement**: the original is
 * tombstoned (audited `SOFT_DELETE`) and a corrected transaction recorded (audited
 * `CREATE`) in the *same* `saveBatch` — one SQL transaction, one request id, one undo
 * unit. The replacement keeps the original's date, amount, description, source,
 * import batch, `externalId` and `fingerprint`, so the next Wallet sync computes the
 * same signature and sees nothing to change. Only the uncategorised leg moves.
 *
 * Idempotent by construction: a replaced transaction no longer has an uncategorised
 * leg, so a second run finds nothing to do.
 *
 * `dryRun` reports exactly what `apply` would write — counts and totals per target,
 * and the **net-worth effect** (a leg moving from income/expense onto the balance
 * sheet changes net worth by design; the caller decides whether that is acceptable).
 */
import { AppError, Clock, Err, Ok, Result, UserId, ValidationError } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Account, AccountRepository, AccountType, SystemAccountCodes } from "@/domain/accounts";
import { Transaction, TransactionId, TransactionRepository, accountRef } from "@/domain/transactions";
import { WalletCategoryMapper, type WalletLedgerTreatment } from "@/domain/wallet-category-mapper";
import { RecordTransaction } from "@/app/ledger.usecases";

/** Live Wallet-sourced transactions with a leg on an uncategorised account. */
export interface UncategorisedWalletQuery {
  uncategorisedWalletTransactionIds(userId: UserId): Promise<readonly string[]>;
}

export interface WalletReclassificationInput {
  readonly userId: UserId;
  readonly mode: "dry-run" | "apply";
  /** Transactions per atomic batch on apply. */
  readonly batchSize?: number;
}

export interface ReclassificationLine {
  readonly transactionId: string;
  readonly date: string;
  readonly description: string;
  readonly treatment: WalletLedgerTreatment;
  readonly fromCode: string;
  readonly toCode: string;
  /** Positive amount of the moved leg. */
  readonly amount: Money;
  /** Balance-sheet target: +amount when the moved leg is a debit (asset up / liability down), −amount when a credit. 0 for income→income. */
  readonly netWorthEffect: Money;
}

export interface ReclassificationTotal {
  readonly fromCode: string;
  readonly toCode: string;
  readonly treatment: WalletLedgerTreatment;
  readonly count: number;
  readonly amount: Money;
  readonly netWorthEffect: Money;
}

export interface WalletReclassificationReport {
  readonly mode: "dry-run" | "apply";
  readonly scanned: number;
  readonly reclassified: number;
  /** Uncategorised Wallet transactions left alone (unknown category, missing target, unusual shape). */
  readonly leftUncategorised: number;
  readonly leftUncategorisedAmount: { readonly inflows: Money; readonly outflows: Money };
  readonly totals: readonly ReclassificationTotal[];
  readonly netWorthEffect: Money;
  readonly lines: readonly ReclassificationLine[];
  readonly requestIds: readonly string[];
}

const UNCATEGORISED = new Set<string>([SystemAccountCodes.uncategorizedIncome, SystemAccountCodes.uncategorizedExpense]);

interface Planned {
  readonly line: ReclassificationLine;
  readonly original: Transaction;
  readonly replacement: Transaction;
}

export class ReclassifyWalletTransactions {
  constructor(
    private readonly query: UncategorisedWalletQuery,
    private readonly accounts: AccountRepository,
    private readonly journal: TransactionRepository,
    private readonly clock: Clock,
    private readonly mapper: WalletCategoryMapper = new WalletCategoryMapper(),
    private readonly currency: Currency = Currency.reporting,
  ) {}

  async execute(input: WalletReclassificationInput): Promise<Result<WalletReclassificationReport, AppError>> {
    const batchSize = input.batchSize ?? 25;
    if (!Number.isInteger(batchSize) || batchSize < 1) return Err(new ValidationError("batchSize must be a positive integer."));

    const ids = await this.query.uncategorisedWalletTransactionIds(input.userId);
    const all = await this.accounts.list(input.userId, { includeClosed: true });
    const byId = new Map(all.map((account) => [account.id.value, account]));
    const byCode = new Map(all.filter((account) => account.acceptsPostings).map((account) => [account.code.toString(), account]));

    const zero = Money.zero(this.currency);
    const planned: Planned[] = [];
    let leftIn = zero;
    let leftOut = zero;
    let left = 0;
    for (const id of ids) {
      const original = await this.journal.findById(input.userId, TransactionId.from(id));
      if (!original) continue;
      // An original someone already reversed is corrected; replacing it would double-correct.
      if (await this.journal.hasReversal(input.userId, original.id)) {
        left += 1;
        continue;
      }
      const plan = this.plan(original, byId, byCode);
      if (plan) {
        planned.push(plan);
        continue;
      }
      left += 1;
      const leg = original.postings().find((posting) => UNCATEGORISED.has(byId.get(posting.accountId.value)?.code.toString() ?? ""));
      if (leg && leg.amount.currency.code === this.currency.code) {
        if (byId.get(leg.accountId.value)?.type === AccountType.INCOME) leftIn = leftIn.plus(leg.amount);
        else leftOut = leftOut.plus(leg.amount);
      }
    }

    const requestIds: string[] = [];
    if (input.mode === "apply") {
      for (let at = 0; at < planned.length; at += batchSize) {
        const chunk = planned.slice(at, at + batchSize);
        const { requestId } = await this.journal.saveBatch(
          input.userId,
          chunk.map((item) => item.replacement),
          this.clock.now(),
          { tombstoneTransactionIds: chunk.map((item) => item.original.id.value) },
        );
        requestIds.push(requestId);
      }
    }

    const lines = planned.map((item) => item.line);
    return Ok({
      mode: input.mode,
      scanned: ids.length,
      reclassified: planned.length,
      leftUncategorised: left,
      leftUncategorisedAmount: { inflows: leftIn, outflows: leftOut },
      totals: totalsOf(lines, zero),
      netWorthEffect: Money.total(lines.map((line) => line.netWorthEffect), this.currency),
      lines,
      requestIds,
    });
  }

  /** The replacement for one original, or null when it is left as it is. */
  private plan(
    original: Transaction,
    byId: ReadonlyMap<string, Account>,
    byCode: ReadonlyMap<string, Account>,
  ): Planned | null {
    if (original.isReversal) return null;
    const legs = original.postings();
    if (legs.length !== 2 || legs[0].currency.code !== legs[1].currency.code || legs[0].currency.code !== this.currency.code) return null;
    const movedIndex = legs.findIndex((leg) => UNCATEGORISED.has(byId.get(leg.accountId.value)?.code.toString() ?? ""));
    if (movedIndex < 0) return null;
    const moved = legs[movedIndex];
    const kept = legs[1 - movedIndex];
    const fromAccount = byId.get(moved.accountId.value);
    const keptAccount = byId.get(kept.accountId.value);
    if (!fromAccount || !keptAccount || !keptAccount.type.isBalanceSheet || !keptAccount.acceptsPostings) return null;
    if (!moved.amount.equals(kept.amount) || moved.direction === kept.direction) return null;

    const decision = this.mapper.mapNarration(original.description);
    const target = decision.targetCodes.map((code) => byCode.get(code)).find((account) => account !== undefined);
    if (!target || target.id.equals(fromAccount.id) || target.id.equals(keptAccount.id)) return null;
    // A category target must keep the row's direction meaningful: income only for money in.
    if (!decision.balanceSheet && target.type !== fromAccount.type) return null;

    const movedIsDebit = moved.direction === "DEBIT";
    const from = movedIsDebit ? keptAccount : target;
    const to = movedIsDebit ? target : keptAccount;
    const context = original.context;
    const built = RecordTransaction.build(
      from,
      to,
      {
        userId: original.userId,
        txnDate: original.txnDate,
        description: original.description,
        source: accountRef(from),
        destination: accountRef(to),
        txnSource: context.txnSource ?? "IMPORT",
        reference: context.reference ?? null,
        externalId: context.externalId ?? null,
        importBatchId: context.importBatchId ?? null,
        fingerprint: context.fingerprint ?? null,
        counterpartyId: context.counterpartyId ?? null,
        isForecast: context.isForecast ?? false,
      },
      { amount: moved.amount, categoryId: null },
      undefined,
    );
    if (!built.ok) return null;

    const amount = moved.amount;
    const netWorthEffect = !target.type.isBalanceSheet
      ? Money.zero(amount.currency)
      : movedIsDebit ? amount : amount.negated();
    return {
      original,
      replacement: built.value,
      line: {
        transactionId: original.id.value,
        date: original.txnDate.toISO(),
        description: original.description,
        treatment: decision.treatment,
        fromCode: fromAccount.code.toString(),
        toCode: target.code.toString(),
        amount,
        netWorthEffect,
      },
    };
  }
}

function totalsOf(lines: readonly ReclassificationLine[], zero: Money): ReclassificationTotal[] {
  const grouped = new Map<string, ReclassificationTotal>();
  for (const line of lines) {
    const key = `${line.fromCode}→${line.toCode}|${line.treatment}`;
    const prior = grouped.get(key) ?? { fromCode: line.fromCode, toCode: line.toCode, treatment: line.treatment, count: 0, amount: zero, netWorthEffect: zero };
    grouped.set(key, {
      ...prior,
      count: prior.count + 1,
      amount: prior.amount.plus(line.amount),
      netWorthEffect: prior.netWorthEffect.plus(line.netWorthEffect),
    });
  }
  return [...grouped.values()].sort((a, b) => b.amount.compareTo(a.amount));
}

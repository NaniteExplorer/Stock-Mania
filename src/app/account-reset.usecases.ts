/**
 * Clear an account's imported data, delete an account, and read how fresh each
 * account's imports are (requirement: account-reset-and-import-freshness).
 *
 * Clearing reuses {@link UndoImport} batch by batch, so it does exactly what the
 * import screen's Undo does — tombstones the rows (and the 12e adjustments, which
 * carry the batch id), frees the file hash — and nothing else. Manual entries and
 * the account itself are never touched by a clear.
 */

import type { CalendarDate } from "@/core/time";
import { AppError, Err, NotFoundError, Ok, Result, UserId, ValidationError } from "@/core/kernel";
import { Count } from "@/core/units";
import { AccountId, AccountRepository } from "@/domain/accounts";
import {
  AccountFootprint,
  DepositFootprint,
  ImportFreshness,
  TransferReversal,
  confirmsName,
  deletionRefusal,
} from "@/domain/account-reset";
import type { RecomputeBalanceAdjustments, UndoImport } from "./banking.usecases";

/** Per-account import facts for the list and header, all accounts in one query. */
export interface AccountImportSummary extends ImportFreshness {
  readonly imports: Count;
  readonly importedEntries: Count;
  /** Earliest entry date Wallet has sent for this account; null when never synced. */
  readonly firstSyncedOn?: CalendarDate | null;
}

export interface AccountResetStore {
  /** Every live-account fact the delete gate needs, owner-scoped. */
  footprint(userId: UserId, accountId: AccountId): Promise<AccountFootprint>;
  /** Deposit rows the delete will tombstone with the account (slice 2b). */
  depositFootprint(userId: UserId, accountId: AccountId): Promise<DepositFootprint>;
  /**
   * Live transfers a deposit delete would reverse (D2b-1): neither reversals nor
   * already reversed, so reversed pairs net to zero and are absent.
   */
  transferReversals(userId: UserId, accountId: AccountId): Promise<readonly TransferReversal[]>;
  /** Ids of the account's import batches that are neither undone nor deleted. */
  liveBatchIds(userId: UserId, accountId: AccountId): Promise<readonly string[]>;
  /** Keyed by account id; accounts never imported into are absent. One query. */
  summaries(userId: UserId): Promise<ReadonlyMap<string, AccountImportSummary>>;
  /**
   * Tombstones the account, its opening-balance entry, its (already undone)
   * import batches and its deposit rows (terms, contributions, NPS holdings,
   * account-scoped rates, lifecycle events) in one transaction, and writes the
   * audit record. With `reverseTransfers` (deposit accounts) it first posts a
   * mirror reversal for every pending transfer, in the same transaction.
   */
  deleteAccount(userId: UserId, accountId: AccountId, at: Date, options?: { readonly reverseTransfers?: boolean }): Promise<void>;
}

export interface AccountResetInput {
  userId: UserId;
  accountId: AccountId;
  /** What the user typed into the confirmation; must equal the account name. */
  confirmName: string;
}

export interface AccountResetPreview {
  readonly name: string;
  readonly footprint: AccountFootprint;
  readonly deposit: DepositFootprint;
  /** Mirror entries the delete will post (deposit accounts only; empty otherwise). */
  readonly reversals: readonly TransferReversal[];
  /** Null when the account may be deleted. */
  readonly deletionRefusal: string | null;
}

export class PreviewAccountReset {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly store: AccountResetStore,
  ) {}

  async execute(input: { userId: UserId; accountId: AccountId }): Promise<Result<AccountResetPreview, AppError>> {
    const account = await this.accounts.findById(input.userId, input.accountId);
    if (!account) return Err(new NotFoundError("Account", input.accountId.value));
    const footprint = await this.store.footprint(input.userId, input.accountId);
    const deposit = await this.store.depositFootprint(input.userId, input.accountId);
    const isDeposit = deposit.terms > 0;
    const reversals = isDeposit ? await this.store.transferReversals(input.userId, input.accountId) : [];
    return Ok({
      name: account.displayName,
      footprint,
      deposit,
      reversals,
      deletionRefusal: deletionRefusal(account.displayName, footprint, { transfersReversible: isDeposit }),
    });
  }
}

/** Shared by clear and delete: ownership, system guard, typed name. */
async function guard(accounts: AccountRepository, input: AccountResetInput) {
  const account = await accounts.findById(input.userId, input.accountId);
  if (!account) return Err(new NotFoundError("Account", input.accountId.value));
  if (account.isSystem) return Err(new ValidationError(`${account.displayName} is maintained by the app.`));
  if (!confirmsName(input.confirmName, account.displayName)) {
    return Err(new ValidationError(`Type the account name exactly — "${account.displayName}" — to confirm.`));
  }
  return Ok(account);
}

export class ClearAccountImports {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly store: AccountResetStore,
    private readonly undo: UndoImport,
    private readonly recompute: RecomputeBalanceAdjustments,
  ) {}

  /** Idempotent: a second run finds no live batch and reports zero. */
  async execute(input: AccountResetInput): Promise<Result<{ imports: Count; entries: Count }, AppError>> {
    const guarded = await guard(this.accounts, input);
    if (!guarded.ok) return guarded;
    const batchIds = await this.store.liveBatchIds(input.userId, input.accountId);
    let entries = 0;
    for (const batchId of batchIds) {
      const undone = await this.undo.execute({ userId: input.userId, batchId });
      if (!undone.ok) return undone;
      entries += undone.value.reversed;
    }
    // Adjustments carry their batch id and went with it; this re-sizes any left.
    if (batchIds.length > 0) {
      await this.recompute.execute({ userId: input.userId, accountId: input.accountId }).catch(() => undefined);
    }
    return Ok({ imports: Count(batchIds.length), entries: Count(entries) });
  }
}

export class DeleteAccount {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly store: AccountResetStore,
    private readonly clear: ClearAccountImports,
    private readonly now: () => Date,
  ) {}

  /** Permanent from the user's side. Imports are cleared in the same confirmed step. */
  async execute(input: AccountResetInput): Promise<Result<{ name: string; imports: Count }, AppError>> {
    const guarded = await guard(this.accounts, input);
    if (!guarded.ok) return guarded;
    const account = guarded.value;
    // Deposits (D2b-1): transfers are reversed by the delete instead of blocking it.
    const isDeposit = (await this.store.depositFootprint(input.userId, input.accountId)).terms > 0;
    const refusal = deletionRefusal(account.displayName, await this.store.footprint(input.userId, input.accountId), { transfersReversible: isDeposit });
    if (refusal) return Err(new ValidationError(refusal));

    const cleared = await this.clear.execute(input);
    if (!cleared.ok) return cleared;
    await this.store.deleteAccount(input.userId, input.accountId, this.now(), { reverseTransfers: isDeposit });
    return Ok({ name: account.displayName, imports: cleared.value.imports });
  }
}

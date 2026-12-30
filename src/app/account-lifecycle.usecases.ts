/**
 * Account lifecycle writes: update details, close, reopen, close several,
 * delete an empty account, and purge a closed account's history
 * (requirement: money-pages-v3-redesign, Phase 1.1).
 *
 * Each use case is one SQL transaction through {@link AccountLifecycleStore}:
 * the checks, the writes, the audit record and the domain event commit
 * together or not at all (RULES.md §11.3). Expected refusals come back as
 * typed failures, never thrown.
 */

import { DomainError, Err, Ok, type Result, type UserId } from "@/core/kernel";
import type { CalendarDate } from "@/core/time";
import type { Count } from "@/core/units";
import type { Account, AccountId } from "@/domain/accounts";
import type { AccountClosurePolicy } from "@/domain/account-closure";

export type AccountLifecycleRefusalCode =
  | "NOT_FOUND"
  | "SYSTEM_ACCOUNT"
  | "ALREADY_CLOSED"
  | "ALREADY_OPEN"
  | "NONZERO_BALANCE"
  | "HAS_POSTINGS"
  | "NOT_CLOSED"
  | "STALE";

/** A refusal decided inside the transaction; the store rolls back and returns it. */
export class AccountLifecycleRefusal extends DomainError {
  constructor(
    readonly refusal: AccountLifecycleRefusalCode,
    message: string,
  ) {
    super(refusal, message);
  }
}

export interface AccountDetailsChange {
  /** Applies the edit to the account as read inside the transaction. */
  readonly edit: (account: Account) => Account;
  /** Rupees as typed ("1234.50"), in the account's currency. `undefined` leaves it alone; `null` clears it. */
  readonly minBalanceRupees?: string | null;
}

export interface BulkClosureOutcome {
  readonly closed: readonly string[];
  readonly refused: readonly string[];
}

export interface PurgeOutcome {
  readonly displayName: string;
  readonly transactions: Count;
  readonly imports: Count;
}

export interface RemovalOutcome {
  readonly displayName: string;
  readonly stagedImports: Count;
}

/** Transactional port. Every method is one `mutateAtomic`; refusals roll back. */
export interface AccountLifecycleStore {
  updateDetails(userId: UserId, accountId: AccountId, change: AccountDetailsChange, expectedRevision: number | null): Promise<Account>;
  close(userId: UserId, accountId: AccountId, asOf: CalendarDate, policy: AccountClosurePolicy, expectedRevision: number | null): Promise<Account>;
  reopen(userId: UserId, accountId: AccountId, expectedRevision: number | null): Promise<Account>;
  closeMany(userId: UserId, accountIds: readonly AccountId[], asOf: CalendarDate, policy: AccountClosurePolicy): Promise<BulkClosureOutcome>;
  removeEmpty(userId: UserId, accountId: AccountId, policy: AccountClosurePolicy, at: Date): Promise<RemovalOutcome>;
  purgeHistory(userId: UserId, accountId: AccountId, policy: AccountClosurePolicy, at: Date): Promise<PurgeOutcome>;
}

type Outcome<T> = Result<T, AccountLifecycleRefusal>;

/** Turns an in-transaction refusal into a typed failure; anything else is a real error. */
async function guarded<T>(work: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return Ok(await work());
  } catch (error) {
    if (error instanceof AccountLifecycleRefusal) return Err(error);
    throw error;
  }
}

export class AccountDetailsUpdate {
  constructor(private readonly store: AccountLifecycleStore) {}
  execute(input: { userId: UserId; accountId: AccountId; change: AccountDetailsChange; expectedRevision?: number | null }): Promise<Outcome<Account>> {
    return guarded(() => this.store.updateDetails(input.userId, input.accountId, input.change, input.expectedRevision ?? null));
  }
}

export class AccountClosure {
  constructor(
    private readonly store: AccountLifecycleStore,
    private readonly policy: AccountClosurePolicy,
    private readonly today: () => CalendarDate,
  ) {}
  close(input: { userId: UserId; accountId: AccountId; expectedRevision?: number | null }): Promise<Outcome<Account>> {
    return guarded(() => this.store.close(input.userId, input.accountId, this.today(), this.policy, input.expectedRevision ?? null));
  }
  reopen(input: { userId: UserId; accountId: AccountId; expectedRevision?: number | null }): Promise<Outcome<Account>> {
    return guarded(() => this.store.reopen(input.userId, input.accountId, input.expectedRevision ?? null));
  }
}

/** Closes every eligible account in one transaction; ineligible ones are returned, not half-written. */
export class BulkAccountClosure {
  constructor(
    private readonly store: AccountLifecycleStore,
    private readonly policy: AccountClosurePolicy,
    private readonly today: () => CalendarDate,
  ) {}
  execute(input: { userId: UserId; accountIds: readonly AccountId[] }): Promise<Outcome<BulkClosureOutcome>> {
    return guarded(() => this.store.closeMany(input.userId, input.accountIds, this.today(), this.policy));
  }
}

export class EmptyAccountRemoval {
  constructor(
    private readonly store: AccountLifecycleStore,
    private readonly policy: AccountClosurePolicy,
    private readonly now: () => Date,
  ) {}
  execute(input: { userId: UserId; accountId: AccountId }): Promise<Outcome<RemovalOutcome>> {
    return guarded(() => this.store.removeEmpty(input.userId, input.accountId, this.policy, this.now()));
  }
}

/** Purges a closed account with its transactions and imports, in one transaction. Re-running refuses (NOT_FOUND). */
export class AccountHistoryPurge {
  constructor(
    private readonly store: AccountLifecycleStore,
    private readonly policy: AccountClosurePolicy,
    private readonly now: () => Date,
  ) {}
  execute(input: { userId: UserId; accountId: AccountId }): Promise<Outcome<PurgeOutcome>> {
    return guarded(() => this.store.purgeHistory(input.userId, input.accountId, this.policy, this.now()));
  }
}

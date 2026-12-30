/**
 * Drizzle side of the account lifecycle use cases (money-pages-v3-redesign 1.1).
 *
 * Every method is one `UnitOfWork.mutateAtomic`: the state checks run inside
 * the transaction, the writes go through repositories bound to the
 * transaction executor (their own `transaction()` calls become savepoints),
 * and the audit row, domain event and revision bump commit with them. A
 * refusal is thrown as {@link AccountLifecycleRefusal} inside `apply`, which
 * rolls the whole transaction back.
 */

import { and, eq, isNull } from "drizzle-orm";
import type { Clock, UserId } from "@/core/kernel";
import type { CalendarDate } from "@/core/time";
import { Count } from "@/core/units";
import { Money } from "@/core/money";
import type { Account, AccountId } from "@/domain/accounts";
import type { AccountClosurePolicy } from "@/domain/account-closure";
import {
  AccountLifecycleRefusal,
  type AccountDetailsChange,
  type AccountLifecycleStore,
  type BulkClosureOutcome,
  type PurgeOutcome,
  type RemovalOutcome,
} from "@/app/account-lifecycle.usecases";
import type { Database } from "./db/client";
import { ledgerAccounts } from "./db/schema";
import { UnitOfWork, newRequestContext, type TransactionExecutor } from "./unit-of-work";
import {
  DrizzleAccountRepository,
  DrizzleBalanceQuery,
  DrizzleImportRepository,
  DrizzleTransactionRepository,
} from "./repositories";

/** Repositories bound to one transaction executor. */
class TransactionScope {
  readonly accounts: DrizzleAccountRepository;
  readonly balances: DrizzleBalanceQuery;
  readonly journal: DrizzleTransactionRepository;
  readonly imports: DrizzleImportRepository;

  constructor(readonly tx: TransactionExecutor) {
    const db = tx as unknown as Database;
    this.accounts = new DrizzleAccountRepository(db);
    this.balances = new DrizzleBalanceQuery(db);
    this.journal = new DrizzleTransactionRepository(db);
    this.imports = new DrizzleImportRepository(db);
  }

  /** Loads a user-editable account or refuses; checks the revision the user saw. */
  async editable(userId: UserId, accountId: AccountId, expectedRevision: number | null): Promise<Account> {
    const account = await this.accounts.findById(userId, accountId);
    if (!account) throw new AccountLifecycleRefusal("NOT_FOUND", "That account no longer exists.");
    if (account.isSystem) {
      throw new AccountLifecycleRefusal("SYSTEM_ACCOUNT", `${account.displayName} is maintained by the app and cannot be changed here.`);
    }
    if (expectedRevision !== null) {
      const [row] = await this.tx
        .select({ revision: ledgerAccounts.revision })
        .from(ledgerAccounts)
        .where(and(eq(ledgerAccounts.id, accountId.value), eq(ledgerAccounts.userId, userId.value), isNull(ledgerAccounts.deletedAt)))
        .limit(1);
      if (!row || row.revision !== expectedRevision) {
        throw new AccountLifecycleRefusal("STALE", `${account.displayName} changed since you opened it. Reload to see the latest, then try again.`);
      }
    }
    return account;
  }
}

/** Audit snapshot of an account: plain values only. */
function image(account: Account) {
  return { id: account.id.value, name: account.displayName, closed: account.isClosed };
}

export class DrizzleAccountLifecycleStore implements AccountLifecycleStore {
  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  private unit(userId: UserId): UnitOfWork {
    return new UnitOfWork(this.db, newRequestContext(userId.value, this.clock));
  }

  async updateDetails(userId: UserId, accountId: AccountId, change: AccountDetailsChange, expectedRevision: number | null): Promise<Account> {
    return this.unit(userId).mutateAtomic({
      action: "UPDATE",
      entityType: "ledger_accounts",
      entityId: accountId.value,
      before: null,
      touchedAccountIds: [accountId.value],
      event: { type: "account.updated", aggregateType: "ledger_accounts", aggregateId: accountId.value, payload: null, effectiveOn: null },
      apply: async (tx) => {
        const scope = new TransactionScope(tx);
        const account = await scope.editable(userId, accountId, expectedRevision);
        const next = change.edit(account);
        await scope.accounts.save(next);
        const minBalanceMinor =
          change.minBalanceRupees === undefined
            ? undefined
            : change.minBalanceRupees === null
              ? null
              : Money.fromRupees(change.minBalanceRupees, next.currency).minor;
        if (minBalanceMinor !== undefined) {
          await tx
            .update(ledgerAccounts)
            .set({ minBalanceMinor: minBalanceMinor === null ? null : Number(minBalanceMinor) })
            .where(and(eq(ledgerAccounts.id, accountId.value), eq(ledgerAccounts.userId, userId.value), isNull(ledgerAccounts.deletedAt)));
        }
        return {
          result: next,
          before: image(account),
          after: { ...image(next), minBalanceMinor: minBalanceMinor === undefined ? "unchanged" : minBalanceMinor },
        };
      },
    });
  }

  async close(userId: UserId, accountId: AccountId, asOf: CalendarDate, policy: AccountClosurePolicy, expectedRevision: number | null): Promise<Account> {
    return this.unit(userId).mutateAtomic({
      action: "UPDATE",
      entityType: "ledger_accounts",
      entityId: accountId.value,
      before: null,
      touchedAccountIds: [accountId.value],
      event: { type: "account.closed", aggregateType: "ledger_accounts", aggregateId: accountId.value, payload: null, effectiveOn: null },
      apply: async (tx) => {
        const scope = new TransactionScope(tx);
        const account = await scope.editable(userId, accountId, expectedRevision);
        if (account.isClosed) throw new AccountLifecycleRefusal("ALREADY_CLOSED", `${account.displayName} is already closed.`);
        const refusal = policy.closeRefusal(account.displayName, await scope.balances.balanceOf(userId, account.id, asOf));
        if (refusal) throw new AccountLifecycleRefusal("NONZERO_BALANCE", refusal);
        const next = account.close();
        await scope.accounts.save(next);
        return { result: next, before: image(account), after: image(next) };
      },
    });
  }

  async reopen(userId: UserId, accountId: AccountId, expectedRevision: number | null): Promise<Account> {
    return this.unit(userId).mutateAtomic({
      action: "UPDATE",
      entityType: "ledger_accounts",
      entityId: accountId.value,
      before: null,
      touchedAccountIds: [accountId.value],
      event: { type: "account.reopened", aggregateType: "ledger_accounts", aggregateId: accountId.value, payload: null, effectiveOn: null },
      apply: async (tx) => {
        const scope = new TransactionScope(tx);
        const account = await scope.editable(userId, accountId, expectedRevision);
        if (!account.isClosed) throw new AccountLifecycleRefusal("ALREADY_OPEN", `${account.displayName} is already open.`);
        const next = account.reopen();
        await scope.accounts.save(next);
        return { result: next, before: image(account), after: image(next) };
      },
    });
  }

  async closeMany(userId: UserId, accountIds: readonly AccountId[], asOf: CalendarDate, policy: AccountClosurePolicy): Promise<BulkClosureOutcome> {
    const ids = accountIds.map((id) => id.value);
    return this.unit(userId).mutateAtomic({
      action: "UPDATE",
      entityType: "ledger_accounts",
      entityId: ids.join(","),
      before: null,
      touchedAccountIds: ids,
      event: { type: "account.closed_many", aggregateType: "ledger_accounts", aggregateId: ids[0] ?? "", payload: { requested: ids }, effectiveOn: null },
      apply: async (tx) => {
        const scope = new TransactionScope(tx);
        const closed: string[] = [];
        const refused: string[] = [];
        for (const id of accountIds) {
          const account = await scope.accounts.findById(userId, id);
          if (!account) continue;
          if (account.isSystem || account.isClosed) {
            refused.push(account.displayName);
            continue;
          }
          if (policy.closeRefusal(account.displayName, await scope.balances.balanceOf(userId, account.id, asOf))) {
            refused.push(`${account.displayName} (balance not zero)`);
            continue;
          }
          await scope.accounts.save(account.close());
          closed.push(account.displayName);
        }
        return { result: { closed, refused }, after: { closed, refused } };
      },
    });
  }

  async removeEmpty(userId: UserId, accountId: AccountId, policy: AccountClosurePolicy, at: Date): Promise<RemovalOutcome> {
    return this.unit(userId).mutateAtomic({
      action: "SOFT_DELETE",
      entityType: "ledger_accounts",
      entityId: accountId.value,
      before: null,
      touchedAccountIds: [accountId.value],
      event: { type: "account.deleted", aggregateType: "ledger_accounts", aggregateId: accountId.value, payload: { empty: true }, effectiveOn: null },
      apply: async (tx) => {
        const scope = new TransactionScope(tx);
        const account = await scope.editable(userId, accountId, null);
        // Re-counted here, inside the write: nothing can post between check and delete.
        const refusal = policy.emptyRemovalRefusal(account.displayName, await scope.accounts.countPostings(userId, accountId));
        if (refusal) throw new AccountLifecycleRefusal("HAS_POSTINGS", refusal);
        // An empty account can still own staged rows from an import never reviewed.
        const stagedImports = await scope.imports.softDeleteBatchesForAccount(userId, accountId, at);
        await scope.accounts.softDelete(userId, accountId, at);
        return { result: { displayName: account.displayName, stagedImports }, before: image(account), after: { deletedAt: at.toISOString(), stagedImports } };
      },
    });
  }

  async purgeHistory(userId: UserId, accountId: AccountId, policy: AccountClosurePolicy, at: Date): Promise<PurgeOutcome> {
    return this.unit(userId).mutateAtomic({
      action: "SOFT_DELETE",
      entityType: "ledger_accounts",
      entityId: accountId.value,
      before: null,
      touchedAccountIds: [accountId.value],
      event: { type: "account.history_purged", aggregateType: "ledger_accounts", aggregateId: accountId.value, payload: null, effectiveOn: null },
      apply: async (tx) => {
        const scope = new TransactionScope(tx);
        const account = await scope.editable(userId, accountId, null);
        const refusal = policy.purgeRefusal(account.displayName, account.isClosed);
        if (refusal) throw new AccountLifecycleRefusal("NOT_CLOSED", refusal);
        const transactions = await scope.journal.softDeleteByAccount(userId, accountId, at);
        // The imports go with the transactions they wrote, freeing the file hash for a re-import.
        const imports = await scope.imports.softDeleteBatchesForAccount(userId, accountId, at);
        await scope.accounts.softDelete(userId, accountId, at);
        return {
          result: { displayName: account.displayName, transactions, imports },
          before: image(account),
          after: { deletedAt: at.toISOString(), transactions: Count(transactions), imports: Count(imports) },
        };
      },
    });
  }
}

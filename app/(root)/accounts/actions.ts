"use server";

import { rupee } from "@/core/format";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { Currency, Money } from "@/core/money";
import { SystemClock } from "@/core/kernel";
import { SortKey } from "@/core/units";
import { CalendarDate, DateRange } from "@/core/time";
import { todayInIST } from "@/core/time/today";
import { AccountId } from "@/domain/accounts";
import { TombstoneRefusedError, TransactionId } from "@/domain/transactions";
import { RemoveTransactions } from "@/app/ledger.usecases";
import { describeRemovalRefusal } from "../transactions/bulk-scope";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { saveStatementPassword } from "@/infra/statement-passwords";
import { fail, ok, type ActionState } from "@/ui/action-state";
import { closeRefusal, openingDateError } from "./kinds";

export type { ActionState } from "@/ui/action-state";

/**
 * Account server actions.
 *
 * The amount fields are `z.string()` and go straight into `Money.fromRupees`.
 * That is the whole reason they are strings: `z.coerce.number()` would parse
 * `"1234.56"` into a float before any of our code saw it, and the float
 * prohibition would have been defeated at the one boundary it matters most —
 * where a human types an amount.
 *
 * Every action returns an {@link ActionState}. They used to return `void` and
 * simply `return` when their parse failed, which meant a rejected edit and a
 * saved one looked identical on screen: the page revalidated, the inputs snapped
 * back to the stored values, and nothing said why.
 */

const AMOUNT = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,2})?$/, "Enter an amount like 1234.50");

const openSchema = z.object({
  name: z.string().trim().min(1, "Give the account a name.").max(120),
  subtype: z.enum(["BANK", "SAVINGS", "WALLET", "CASH"]),
  currency: z.enum(["INR", "USD"]),
  institution: z.string().trim().max(120).optional(),
  accountNumberSuffix: z
    .string()
    .trim()
    .regex(/^\d{4}$/, "Only the last four digits.")
    .optional()
    .or(z.literal("")),
  openingBalance: AMOUNT.optional().or(z.literal("")),
  /** Bank-required monthly average balance; blank = not set. */
  minBalance: AMOUNT.optional().or(z.literal("")),
  openingBalanceOn: z
    .string()
    .trim()
    .optional()
    .or(z.literal(""))
    .superRefine((value, ctx) => {
      const message = openingDateError(value, CalendarDate.parse(new SystemClock().today()));
      if (message) ctx.addIssue({ code: "custom", message });
    }),
});

function flatten(error: z.ZodError): Record<string, string[]> {
  return z.flattenError(error).fieldErrors as Record<string, string[]>;
}

function revalidateAccountSurfaces(accountId?: string) {
  revalidatePath("/accounts");
  if (accountId) revalidatePath(`/accounts/${accountId}`);
  revalidatePath("/imports");
  revalidatePath("/transactions");
  revalidatePath("/dashboard");
  revalidatePath("/budgets");
}

export async function openCashAccountAction(
  _previous: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  const parsed = openSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("Check the form.", flatten(parsed.error));

  const userId = await currentUserId();
  await ensureSeeded(userId);

  const input = parsed.data;
  const currency = Currency.of(input.currency);
  const result = await services().banking.openCashAccount.execute({
    userId,
    name: input.name,
    subtype: input.subtype,
    institution: input.institution || null,
    accountNumberSuffix: input.accountNumberSuffix || null,
    currency,
    openingBalance: input.openingBalance ? Money.fromRupees(input.openingBalance, currency) : null,
    openingBalanceOn: input.openingBalanceOn
      ? CalendarDate.parse(input.openingBalanceOn)
      : undefined,
  });

  if (!result.ok) return fail(result.error.message);

  let minBalanceWarning = "";
  if (input.minBalance) {
    try {
      await services().accountAnalytics.setMinBalance(
        userId,
        result.value.accountId.value,
        Money.fromRupees(input.minBalance, currency).minor,
      );
    } catch {
      // The account already exists: report success so the form closes (no duplicate
      // submit) and the list revalidates, but say the minimum didn't save.
      minBalanceWarning = " Its minimum balance couldn't be saved; set it on the account's page.";
    }
  }

  if (currency.code !== Currency.reporting.code) {
    const today = CalendarDate.parse(new SystemClock().today());
    await services().pricing.fx.refresh(
      currency.code,
      [Currency.reporting.code],
      DateRange.of(today.plusDays(-7), today),
    );
  }

  revalidateAccountSurfaces();
  return ok(`${input.name} opened as ${result.value.code}.${minBalanceWarning}`);
}

const reconcileSchema = z.object({
  accountId: z.string().uuid(),
  asOf: z.string().trim().min(1, "Pick the statement date."),
  statementClosing: AMOUNT,
});

/**
 * Reconciles one account against a printed closing balance.
 *
 * Returns the difference rather than changing anything — see
 * `domain/banking.ts`'s note on why reconciliation reports instead of stamping
 * postings. A difference is resolved on the account's bank-check strip
 * (amendment 2026-12-12e), not here.
 */
export async function reconcileAccountAction(
  _previous: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  const parsed = reconcileSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return fail("Enter a date and a closing balance.", flatten(parsed.error));
  }

  const userId = await currentUserId();
  const result = await services().banking.reconcile.execute({
    userId,
    accountId: AccountId.from(parsed.data.accountId),
    asOf: CalendarDate.parse(parsed.data.asOf),
    statementClosing: Money.fromRupees(parsed.data.statementClosing),
  });

  if (!result.ok) return fail(result.error.message);

  const report = result.value;
  return {
    ok: report.isReconciled,
    message: report.isReconciled
      ? `Reconciled: the ledger agrees with the statement on ${report.asOf.toISO()}.`
      : report.findings.join(" "),
  };
}

/* ═══ Mismatch resolution (statement-import-enterprise.md, 2026-12-12e) ═══
 *
 * The frozen "book the difference" action that lived here was removed: a fixed
 * adjustment double-corrects the account once the missing rows are imported.
 * Its replacement is the self-healing balance adjustment below. Adjustments it
 * already booked stay in the ledger as ordinary, visible transactions.
 *
 * Every fix is confirmed on the server, not only in the dialog: the submit
 * button carries `decision=CONFIRM` and an action without it changes nothing.
 * Each use case re-checks the account's health itself, so a stale or forged
 * form cannot remove a row that is not an extra copy.
 */

export interface MismatchFixState extends ActionState {
  /** The fix's undo handle. */
  requestId?: string;
}

const confirmed = z.literal("CONFIRM", { message: "Confirm the change first." });

const removeCopySchema = z.object({
  accountId: z.string().uuid(),
  transactionId: z.string().min(1).max(64),
  decision: confirmed,
});

export async function removeExtraCopyAction(
  _previous: MismatchFixState | null,
  formData: FormData,
): Promise<MismatchFixState> {
  const parsed = removeCopySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("Nothing was removed — the change was not confirmed.");
  const userId = await currentUserId();
  const result = await services().banking.removeExtraCopy.execute({
    userId,
    accountId: AccountId.from(parsed.data.accountId),
    transactionId: parsed.data.transactionId,
  });
  if (!result.ok) return fail(result.error.message);
  revalidateAccountSurfaces(parsed.data.accountId);
  return { ok: true, message: "Extra copy removed.", requestId: result.value.requestId };
}

const addRowSchema = z.object({
  accountId: z.string().uuid(),
  rowId: z.string().uuid(),
  decision: confirmed,
});

export async function addRowFromStatementAction(
  _previous: MismatchFixState | null,
  formData: FormData,
): Promise<MismatchFixState> {
  const parsed = addRowSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("Nothing was added — the change was not confirmed.");
  const userId = await currentUserId();
  const result = await services().banking.addRowFromStatement.execute({
    userId,
    accountId: AccountId.from(parsed.data.accountId),
    rowId: parsed.data.rowId,
  });
  if (!result.ok) return fail(result.error.message);
  revalidateAccountSurfaces(parsed.data.accountId);
  return { ok: true, message: "Added from your statement.", requestId: result.value.requestId };
}

const setAdjustmentSchema = z.object({
  accountId: z.string().uuid(),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  decision: confirmed,
});

/** The amount is computed on the server from the ledger; the form only names the month. */
export async function setBalanceAdjustmentAction(
  _previous: MismatchFixState | null,
  formData: FormData,
): Promise<MismatchFixState> {
  const parsed = setAdjustmentSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("No adjustment was added — the change was not confirmed.");
  const userId = await currentUserId();
  const result = await services().banking.setBalanceAdjustment.execute({
    userId,
    accountId: AccountId.from(parsed.data.accountId),
    month: parsed.data.month,
  });
  if (!result.ok) return fail(result.error.message);
  revalidateAccountSurfaces(parsed.data.accountId);
  return {
    ok: true,
    message: `Balance adjustment of ${rupee(result.value.amount.abs())} added. It updates itself as you fix rows.`,
    requestId: result.value.requestId,
  };
}

const removeAdjustmentSchema = z.object({
  accountId: z.string().uuid(),
  transactionId: z.string().min(1).max(64),
  decision: confirmed,
});

export async function removeBalanceAdjustmentAction(
  _previous: MismatchFixState | null,
  formData: FormData,
): Promise<MismatchFixState> {
  const parsed = removeAdjustmentSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("Nothing was removed — the change was not confirmed.");
  const userId = await currentUserId();
  const result = await services().banking.removeBalanceAdjustment.execute({
    userId,
    accountId: AccountId.from(parsed.data.accountId),
    transactionId: parsed.data.transactionId,
  });
  if (!result.ok) return fail(result.error.message);
  revalidateAccountSurfaces(parsed.data.accountId);
  return { ok: true, message: "Balance adjustment removed.", requestId: result.value.requestId };
}

const undoFixSchema = z.object({ accountId: z.string().uuid(), requestId: z.string().uuid() });

export async function undoMismatchFixAction(
  _previous: MismatchFixState | null,
  formData: FormData,
): Promise<MismatchFixState> {
  const parsed = undoFixSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("There is nothing to undo.");
  const userId = await currentUserId();
  const result = await services().banking.undoMismatchFix.execute({
    userId,
    accountId: AccountId.from(parsed.data.accountId),
    requestId: parsed.data.requestId,
  });
  if (!result.ok) return fail(result.error.message);
  revalidateAccountSurfaces(parsed.data.accountId);
  return { ok: true, message: "Undone — the account is back as it was." };
}

const editAccountSchema = z.object({
  accountId: z.string().uuid(),
  name: z.string().trim().min(1, "Give the account a name.").max(120),
  subtype: z.enum(["BANK", "SAVINGS", "WALLET", "CASH"]),
  institution: z.string().trim().max(120).optional(),
  accountNumberSuffix: z
    .string()
    .trim()
    .regex(/^\d{4}$/, "Only the last four digits.")
    .optional()
    .or(z.literal("")),
  sortOrder: z.string().trim().regex(/^-?\d{1,4}$/).optional().or(z.literal("")),
  /** Bank-required monthly average balance; blank clears it. Absent = untouched. */
  minBalance: AMOUNT.optional().or(z.literal("")),
});

export async function updateCashAccountAction(
  _previous: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  const parsed = editAccountSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("Check the account details.", flatten(parsed.error));

  const userId = await currentUserId();
  const account = await services().repositories.accounts.findById(
    userId,
    AccountId.from(parsed.data.accountId),
  );
  if (!account) return fail("That account no longer exists.");
  if (account.isSystem) {
    return fail(`${account.displayName} is maintained by the app and cannot be edited.`);
  }

  const next = account.rename(parsed.data.name).updateDetails({
    subtype: parsed.data.subtype,
    institution: parsed.data.institution || null,
    accountNumberSuffix: parsed.data.accountNumberSuffix || null,
    sortOrder: parsed.data.sortOrder ? SortKey(Number(parsed.data.sortOrder)) : undefined,
  });

  await services().repositories.accounts.save(next);
  if (parsed.data.minBalance !== undefined) {
    await services().accountAnalytics.setMinBalance(
      userId,
      next.id.value,
      parsed.data.minBalance ? Money.fromRupees(parsed.data.minBalance, next.currency).minor : null,
    );
  }
  revalidateAccountSurfaces(parsed.data.accountId);
  return ok(`${next.displayName} saved.`);
}

const accountIdSchema = z.object({ accountId: z.string().uuid() });

export async function closeCashAccountAction(
  _previous: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  const parsed = accountIdSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("Unknown account.");

  const userId = await currentUserId();
  const account = await services().repositories.accounts.findById(
    userId,
    AccountId.from(parsed.data.accountId),
  );
  if (!account) return fail("That account no longer exists.");
  if (account.isSystem) return fail(`${account.displayName} is maintained by the app.`);
  if (account.isClosed) return fail(`${account.displayName} is already closed.`);

  const balance = await services().repositories.balances.balanceOf(userId, account.id, CalendarDate.parse(new SystemClock().today()));
  const refusal = closeRefusal(account.displayName, balance);
  if (refusal) return fail(refusal);

  await services().repositories.accounts.save(account.close());
  revalidateAccountSurfaces(parsed.data.accountId);
  return ok(`${account.displayName} closed. Its history is untouched.`);
}

export async function reopenCashAccountAction(
  _previous: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  const parsed = accountIdSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("Unknown account.");

  const userId = await currentUserId();
  const account = await services().repositories.accounts.findById(
    userId,
    AccountId.from(parsed.data.accountId),
  );
  if (!account) return fail("That account no longer exists.");
  if (account.isSystem) return fail(`${account.displayName} is maintained by the app.`);
  if (!account.isClosed) return fail(`${account.displayName} is already open.`);

  await services().repositories.accounts.save(account.reopen());
  revalidateAccountSurfaces(parsed.data.accountId);
  return ok(`${account.displayName} reopened.`);
}

/** Closes several accounts in one go, from the list screen's selection. */
export async function bulkCloseAccountsAction(
  _previous: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  const ids = formData
    .getAll("accountId")
    .filter((value): value is string => typeof value === "string")
    .filter((value) => z.string().uuid().safeParse(value).success);

  if (ids.length === 0) return fail("Tick at least one account first.");
  if (ids.length > 100) return fail("Close at most 100 accounts at a time.");

  const userId = await currentUserId();
  const { accounts } = services().repositories;
  let closed = 0;
  const refused: string[] = [];

  for (const id of ids) {
    const account = await accounts.findById(userId, AccountId.from(id));
    if (!account || account.isSystem || account.isClosed) {
      if (account) refused.push(account.displayName);
      continue;
    }
    const balance = await services().repositories.balances.balanceOf(userId, account.id, CalendarDate.parse(new SystemClock().today()));
    if (closeRefusal(account.displayName, balance)) {
      refused.push(`${account.displayName} (balance not zero)`);
      continue;
    }
    await accounts.save(account.close());
    closed += 1;
  }

  revalidateAccountSurfaces();
  if (refused.length === 0) return ok(`${closed} account${closed === 1 ? "" : "s"} closed.`);
  return {
    ok: closed > 0,
    message: `${closed} closed. Left alone: ${refused.slice(0, 3).join(", ")}.`,
  };
}

export async function deleteEmptyCashAccountAction(
  _previous: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  const parsed = accountIdSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("Unknown account.");

  const userId = await currentUserId();
  const accountId = AccountId.from(parsed.data.accountId);
  const account = await services().repositories.accounts.findById(userId, accountId);
  if (!account) return fail("That account no longer exists.");
  if (account.isSystem) return fail(`${account.displayName} is maintained by the app.`);

  const postingCount = await services().repositories.accounts.countPostings(userId, accountId);
  if (postingCount > 0) {
    return fail(
      `${account.displayName} has ${postingCount} posting(s). Close it and delete its history ` +
        `instead — deleting an account out from under its transactions would orphan them.`,
    );
  }

  const at = new Date();
  /*
   * An account with no postings can still own staged rows: an import that was
   * uploaded and never reviewed posts nothing. Left behind they keep counting
   * towards the review queue on the accounts page, for an account that is gone.
   */
  const staged = await services().repositories.imports.softDeleteBatchesForAccount(
    userId,
    accountId,
    at,
  );
  await services().repositories.accounts.softDelete(userId, accountId, at);
  revalidateAccountSurfaces();
  return ok(
    staged > 0
      ? `${account.displayName} deleted, with ${staged} unposted import(s).`
      : `${account.displayName} deleted.`,
  );
}

/**
 * Deletes a closed account *and* everything posted to it.
 *
 * The most destructive control in the app, which is why it insists the account be
 * closed first: closing is a deliberate, reversible step, and requiring it means
 * this can never be the first click that goes wrong.
 */
export async function deleteCashAccountHistoryAction(
  _previous: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  const parsed = accountIdSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("Unknown account.");

  const userId = await currentUserId();
  const accountId = AccountId.from(parsed.data.accountId);
  const account = await services().repositories.accounts.findById(userId, accountId);
  if (!account) return fail("That account no longer exists.");
  if (account.isSystem) return fail(`${account.displayName} is maintained by the app.`);
  if (!account.isClosed) {
    return fail(`Close ${account.displayName} first — deleting its history is not reversible.`);
  }

  const at = new Date();
  const reversed = await services().repositories.journal.softDeleteByAccount(userId, accountId, at);
  /*
   * The imports go with the transactions they wrote. Keeping them would leave the
   * statement's file hash on record, and the next attempt to import that same
   * statement — the obvious way to rebuild the account — would be turned away as a
   * duplicate of an import belonging to an account that no longer exists.
   */
  const batches = await services().repositories.imports.softDeleteBatchesForAccount(
    userId,
    accountId,
    at,
  );
  await services().repositories.accounts.softDelete(userId, accountId, at);
  const message =
    `${account.displayName} and its ${reversed} transaction(s) deleted` +
    (batches > 0 ? `, along with ${batches} import(s).` : ".");
  revalidateAccountSurfaces();

  // The user is most likely standing on this account's own page, which no longer
  // has anything to render. `redirect` throws, so the success state below is
  // reached only when this is called from the list.
  redirect("/accounts");
  return ok(message);
}

/* ═══ One transaction at a time ═══════════════════════════════════════ */

const transactionSchema = z.object({
  transactionId: z.string().uuid(),
  accountId: z.string().uuid(),
});

const bulkTransactionSchema = z.object({
  transactionIds: z.string().min(1, "Nothing was selected."),
  accountId: z.string().uuid(),
});

/**
 * Reverses one transaction — the right control for a transaction that happened
 * but was recorded wrongly.
 *
 * It posts an equal and opposite entry rather than editing the original, so both
 * the error and the correction stay on the statement. That is the whole reason
 * the ledger is append-only: a bank statement you can quietly edit is not
 * evidence of anything, and the first time a figure has to be explained to
 * somebody else, the edit is the thing you cannot explain.
 */
export async function reverseTransactionAction(
  _previous: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  const parsed = transactionSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("Unknown transaction.");

  const userId = await currentUserId();
  const result = await services().ledger.reverse.execute({
    userId,
    transactionId: TransactionId.from(parsed.data.transactionId),
  });
  if (!result.ok) return fail(result.error.message);

  revalidateAccountSurfaces(parsed.data.accountId);
  return ok("Reversed. The original and its reversal both stay in the ledger.");
}

/**
 * Deletes one transaction — for an entry that should never have existed at all,
 * such as a duplicate from a re-import.
 *
 * Distinct from reversing on purpose. A reversal says "this happened and was
 * recorded wrongly"; a delete says "this never happened". Collapsing the two into
 * one button would mean every correction either invented a phantom pair of
 * postings or destroyed the evidence, depending on which one we picked.
 *
 * Soft, per A03 — the row keeps its `deleted_at` and drops out of every read.
 */
export async function deleteTransactionAction(
  _previous: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  const parsed = transactionSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("Unknown transaction.");

  const userId = await currentUserId();
  const { journal } = services().repositories;
  const transactionId = TransactionId.from(parsed.data.transactionId);

  const existing = await journal.findById(userId, transactionId);
  if (!existing) return fail("That transaction is already gone.");

  await journal.softDelete(userId, transactionId, new Date());
  revalidateAccountSurfaces(parsed.data.accountId);
  return ok(`Deleted ${existing.description}.`);
}

/**
 * Deletes the selected transactions.
 *
 * Through `RemoveTransactions` (task 2.5): the selection is one atomic batch under
 * one undoable request id (D1). A selected row that vanished, was already removed
 * or sits in a reconciled statement refuses the whole batch, naming it — nothing
 * is removed, rather than a partial application reported as success.
 */
export async function bulkDeleteTransactionsAction(
  _previous: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  const parsed = bulkTransactionSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("Select at least one transaction.");

  const userId = await currentUserId();
  const { repositories, clock } = services();

  const ids = parsed.data.transactionIds.split(",").filter(Boolean);
  if (ids.length > 500) return fail("Delete at most 500 transactions at a time.");
  if (ids.some((id) => !z.string().uuid().safeParse(id).success)) {
    return fail("The transaction selection is invalid.");
  }

  const result = await new RemoveTransactions(repositories.journal, clock).execute({
    userId,
    transactionIds: [...new Set(ids)].map((id) => TransactionId.from(id)),
  });
  if (!result.ok) {
    const error = result.error;
    return fail(
      error instanceof TombstoneRefusedError
        ? describeRemovalRefusal(error.reason, error.transactionIds)
        : error.message,
    );
  }

  revalidateAccountSurfaces(parsed.data.accountId);
  return ok(`${result.value.removed} transaction(s) deleted.`);
}

/* ═══ Clear imported data / delete account (account-reset-and-import-freshness) ═══ */

const resetSchema = z.object({
  accountId: z.string().uuid(),
  confirmName: z.string().max(200).default(""),
  from: z.string().optional(),
});

/**
 * Undoes every live import of the account. The typed name is checked by the use
 * case on the server — the sheet's disabled button is a convenience, not the gate.
 */
export async function clearAccountImportsAction(
  _previous: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  const parsed = resetSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("Unknown account.");

  const userId = await currentUserId();
  const result = await services().accountReset.clearImports.execute({
    userId,
    accountId: AccountId.from(parsed.data.accountId),
    confirmName: parsed.data.confirmName,
  });
  if (!result.ok) return fail(result.error.message);

  revalidateAccountSurfaces(parsed.data.accountId);
  const { imports, entries } = result.value;
  return ok(
    imports === 0
      ? "Nothing to clear — this account has no imports."
      : `${imports} import${imports === 1 ? "" : "s"} cleared, ${entries.toLocaleString("en-IN")} entr${entries === 1 ? "y" : "ies"} removed. You can import the statements again.`,
  );
}

/** Permanently deletes the account, clearing its imports in the same step. */
export async function deleteAccountAction(
  _previous: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  const parsed = resetSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("Unknown account.");

  const userId = await currentUserId();
  const result = await services().accountReset.deleteAccount.execute({
    userId,
    accountId: AccountId.from(parsed.data.accountId),
    confirmName: parsed.data.confirmName,
  });
  if (!result.ok) return fail(result.error.message);

  revalidateAccountSurfaces();
  // From the account's own page there is nothing left to show.
  if (parsed.data.from === "detail") redirect("/accounts");
  return ok(`${result.value.name} deleted.`);
}

const statementPasswordSchema = z.object({
  accountId: z.string().uuid(),
  hint: z.string().trim().max(200, "Keep the note under 200 characters").optional(),
  password: z.string().max(256, "Maximum 256 characters").optional(),
  forget: z.literal("on").optional(),
});

/**
 * Saves an account's statement-password note and (optionally) the password,
 * encrypted. A blank password field keeps the saved one; "forget" removes it.
 * The password is never echoed back in the returned state.
 */
export async function saveStatementPasswordAction(
  _previous: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  const parsed = statementPasswordSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("Check the password details.", flatten(parsed.error));

  const userId = await currentUserId();
  const account = await services().repositories.accounts.findById(
    userId,
    AccountId.from(parsed.data.accountId),
  );
  if (!account || account.isSystem) return fail("That account no longer exists.");

  const typed = parsed.data.password ?? "";
  const forget = parsed.data.forget === "on";
  await saveStatementPassword(userId, parsed.data.accountId, {
    // A blank note keeps the saved one; only typing a new note replaces it.
    hint: parsed.data.hint || undefined,
    password: forget ? null : typed === "" ? undefined : typed,
  });
  revalidatePath(`/accounts/${parsed.data.accountId}`);
  return ok(
    forget
      ? "Saved password removed. Imports will ask for it again."
      : typed
        ? "Password saved, encrypted. Imports for this account will use it."
        : parsed.data.hint
          ? "Note saved."
          : "Nothing to change.",
  );
}

const manualEntrySchema = z.object({
  accountId: z.string().uuid(),
  kind: z.enum(["out", "in", "move"]),
  otherAccountId: z.string().uuid({ message: "Choose where the money went or came from" }),
  amount: z
    .string()
    .trim()
    .regex(/^\d{1,13}(\.\d{1,2})?$/, "Enter an amount like 250 or 250.50"),
  postedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"),
  narration: z.string().trim().min(1, "Add a short description").max(200, "Keep it under 200 characters"),
});

/**
 * Records one entry by hand on a cash/bank account: money out to a spending
 * category, money in from an income category, or a move to another account
 * the user owns. Uses the same ledger use cases as everything else, so the
 * entry is balanced, audited and undoable.
 */
export async function addManualEntryAction(
  _previous: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  const parsed = manualEntrySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return fail("Check the entry.", flatten(parsed.error));
  const { accountId, kind, otherAccountId, narration } = parsed.data;

  let amount: Money;
  let postedOn: CalendarDate;
  try {
    amount = Money.fromRupees(parsed.data.amount);
    postedOn = CalendarDate.parse(parsed.data.postedOn);
  } catch {
    return fail("Check the amount and date.");
  }
  if (!amount.isPositive) return fail("Enter an amount greater than zero.", { amount: ["Must be more than 0"] });
  if (accountId === otherAccountId) return fail("Pick a different account.", { otherAccountId: ["Must differ"] });
  // Allow one day past IST today for browsers ahead of the server near midnight.
  if (postedOn.isAfter(todayInIST().plusDays(1)))
    return fail("That date is in the future.", { postedOn: ["Can't be after today"] });

  const userId = await currentUserId();
  const account = await services().repositories.accounts.findById(userId, AccountId.from(accountId));
  if (!account || account.isSystem) return fail("That account no longer exists.");

  const here = AccountId.from(accountId);
  const there = AccountId.from(otherAccountId);
  const banking = services().banking;
  const result =
    kind === "out"
      ? await banking.recordSpend.execute({ userId, fromAccountId: here, categoryAccountId: there, amount, postedOn, narration })
      : kind === "in"
        ? await banking.recordReceipt.execute({ userId, incomeAccountId: there, toAccountId: here, amount, postedOn, narration })
        : await banking.recordTransfer.execute({ userId, fromAccountId: here, toAccountId: there, amount, postedOn, narration });
  if (!result.ok) return fail(result.error.message);

  revalidateAccountSurfaces(accountId);
  if (kind === "move") revalidateAccountSurfaces(otherAccountId);
  return ok(
    kind === "out" ? "Spending recorded." : kind === "in" ? "Money in recorded." : "Transfer recorded.",
  );
}

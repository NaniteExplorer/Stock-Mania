/**
 * Banking use cases: the first slice to reach the UI.
 *
 * Everything here is orchestration. The decisions live elsewhere on purpose —
 * `infra/statements.ts` reads the file, `domain/banking.ts` decides what a row
 * means, `domain/transactions.ts` decides what balances — and this file resolves
 * ports, sequences the steps and turns a domain error into something a form can
 * render.
 *
 * The import path is the interesting part, and its shape is invariant I01: a
 * parsed row lands in `import_rows`, is matched, is reviewed, and **only then**
 * becomes a transaction. Nothing here can post an unconfirmed row, because
 * {@link PostImportBatch} asks the repository for `CONFIRMED` rows and there is no
 * other path from a row to the ledger.
 */

import { rupee } from "@/core/format";
import { AppError, Clock, Err, NotFoundError, Ok, Query, Result, UseCase, UserId, ValidationError, newUuid } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { Percentage, Quantity } from "@/core/numeric";
import { Count, Ordinal } from "@/core/units";
import { CalendarDate, DateRange } from "@/core/time";
import { Account, AccountClosedError, AccountCode, AccountId, AccountRepository, AccountSubtype, AccountType, SystemAccountCodes } from "@/domain/accounts";
import { BalanceSource, BillingCycle, CardMovement, CardStatement, CardTerms, CardTermsRepository, CashAsset, CreditCard, LiquidPosition, RewardPointBalance, liquidPositions, totalLiquid } from "@/domain/assets";
import {
  BudgetLedger,
  BudgetRepository,
  Categoriser,
  CategoriserContext,
  CategoryRuleRepository,
  type CoverageGap,
  DuplicateMatcher,
  ImportBatchRecord,
  type ImportDiagnostics,
  ImportRepository,
  RowStatusPatch,
  MatchTarget,
  MatchableRow,
  MonthBudget,
  MovementIntent,
  PullSourceRun,
  ReconciliationReport,
  RowDirection,
  SelfPayeeQuery,
  StagedRow,
  StatementInput,
  StatementMovement,
  coverageGap,
  fingerprintOf,
  isRecognisedDuplicate,
  planBatchReconciliation,
  stagedRowFingerprint,
  type BatchReconciliation,
  impliedOpeningBalance,
  normalizeNarration,
  reconcile,
  resolveBudgets,
} from "@/domain/banking";
import { BalanceAdjustment, BalanceQuery, SourceOwnedTransactionError, TombstoneRefusedError, Transaction, TransactionId, TransactionRepository, TransactionSourceOwnershipPolicy, UndoRefusedError, accountRef } from "@/domain/transactions";
import {
  adjustmentFor,
  adjustmentsOf,
  balanceAdjustmentFingerprint,
  checkAccountHealth,
  explainMismatch,
  lastDayOfMonth,
  planAdjustments,
  withoutAdjustments,
  type AccountHealth,
  type AccountMovementSource,
  type LedgerMovement,
  type MismatchExplanation,
  type PrintedRow,
} from "@/domain/balance-health";
import { OpenAccount, RecordTransaction, type RecordTransactionInput, SeedChartOfAccounts } from "@/app/ledger.usecases";

/* ═══ OpenCashAccount ═════════════════════════════════════════════════ */

export interface OpenCashAccountInput {
  userId: UserId;
  name: string;
  /** One of the cash-like subtypes; anything else is refused with a reason. */
  subtype: AccountSubtype;
  institution?: string | null;
  accountNumberSuffix?: string | null;
  currency?: Currency;
  openingBalance?: Money | null;
  openingBalanceOn?: CalendarDate;
}

export interface OpenCashAccountOutput {
  accountId: AccountId;
  code: string;
  kind: string;
}

/**
 * Opens a bank account, wallet or cash account.
 *
 * A thin front for {@link OpenAccount} that adds one thing: it will only create a
 * subtype {@link CashAsset.classify} recognises. Without that check a "bank
 * account" could be created with subtype `OTHER`, classify as nothing, and then
 * be missing from liquid net worth for reasons no screen explains.
 */
export class OpenCashAccount implements UseCase<OpenCashAccountInput, OpenCashAccountOutput> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly openAccount: OpenAccount,
  ) {}

  async execute(input: OpenCashAccountInput): Promise<Result<OpenCashAccountOutput, AppError>> {
    if (!CashAsset.cashSubtypes.includes(input.subtype)) {
      return Err(
        new ValidationError(
          `${input.subtype} is not a cash account. Choose one of ${CashAsset.cashSubtypes.join(", ")} — ` +
            `a deposit or a brokerage account is an asset but not spendable money.`,
          { subtype: ["Not a cash subtype"] },
        ),
      );
    }

    const opened = await this.openAccount.execute({
      userId: input.userId,
      name: input.name,
      type: "ASSET",
      subtype: input.subtype,
      institution: input.institution,
      accountNumberSuffix: input.accountNumberSuffix,
      currency: input.currency,
      openingBalance: input.openingBalance,
      openingBalanceOn: input.openingBalanceOn,
    });
    if (!opened.ok) return opened;

    const account = await this.accounts.findById(input.userId, opened.value.accountId);
    const asset = account ? CashAsset.classify(account) : null;

    return Ok({
      accountId: opened.value.accountId,
      code: opened.value.code,
      kind: asset?.kind ?? "BANK_ACCOUNT",
    });
  }
}

/* ═══ ListCashPositions ═══════════════════════════════════════════════ */

export interface ListCashPositionsInput {
  userId: UserId;
  asOf: CalendarDate;
  includeClosed?: boolean;
}

export interface ListCashPositionsOutput {
  positions: readonly LiquidPosition[];
  /** Total of the positions in the reporting currency; others are excluded, not converted. */
  total: Money;
  anomalies: readonly string[];
}

/**
 * The accounts screen's data, derived.
 *
 * Every figure here is a sum of postings on the way out of the database; there is
 * no balance column to read and therefore none to be stale.
 */
export class ListCashPositions implements UseCase<ListCashPositionsInput, ListCashPositionsOutput> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly balances: BalanceSource,
  ) {}

  async execute(input: ListCashPositionsInput): Promise<Result<ListCashPositionsOutput, AppError>> {
    const accounts = await this.accounts.list(input.userId, { includeClosed: input.includeClosed });
    const positions = await liquidPositions(accounts, input.asOf, this.balances);
    return Ok({
      positions,
      total: totalLiquid(positions),
      anomalies: positions.flatMap((position) => position.anomalies.map((finding) => finding.message)),
    });
  }
}

/* ═══ Recording, by intent ════════════════════════════════════════════ */

export interface RecordSpendInput {
  userId: UserId;
  /** The account the money left. */
  fromAccountId: AccountId;
  /** The expense category it went to. */
  categoryAccountId: AccountId;
  amount: Money;
  postedOn: CalendarDate;
  narration: string;
  reference?: string | null;
}

/**
 * Records spending.
 *
 * Deliberately three named use cases — spend, receipt, transfer — over the one
 * generic {@link RecordTransaction}, rather than three copies of its logic. The
 * arithmetic must not fork; only the *validation* differs, and it is the
 * validation that makes an error message useful: "Groceries is a category, not an
 * account you can move money to" beats a legality-matrix rejection.
 */
export class RecordSpend implements UseCase<RecordSpendInput, { transactionId: string }> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly record: RecordTransaction,
  ) {}

  async execute(input: RecordSpendInput): Promise<Result<{ transactionId: string }, AppError>> {
    const category = await this.accounts.findById(input.userId, input.categoryAccountId);
    if (!category) return Err(new NotFoundError("Category", input.categoryAccountId.value));
    if (category.type !== AccountType.EXPENSE) {
      return Err(
        new ValidationError(
          `${category.displayName} is ${category.type.label.toLowerCase()}, not an expense category. ` +
            `Use a transfer to move money between accounts you own.`,
          { categoryAccountId: ["Not an expense category"] },
        ),
      );
    }

    const result = await this.record.execute({
      userId: input.userId,
      fromAccountId: input.fromAccountId,
      toAccountId: input.categoryAccountId,
      amount: input.amount,
      postedOn: input.postedOn,
      narration: input.narration,
      reference: input.reference ?? null,
    });
    return result.ok ? Ok({ transactionId: result.value.transactionId.value }) : result;
  }
}

export interface RecordReceiptInput {
  userId: UserId;
  /** The income category it came from. */
  incomeAccountId: AccountId;
  /** The account the money landed in. */
  toAccountId: AccountId;
  amount: Money;
  postedOn: CalendarDate;
  narration: string;
  reference?: string | null;
}

export class RecordReceipt implements UseCase<RecordReceiptInput, { transactionId: string }> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly record: RecordTransaction,
  ) {}

  async execute(input: RecordReceiptInput): Promise<Result<{ transactionId: string }, AppError>> {
    const income = await this.accounts.findById(input.userId, input.incomeAccountId);
    if (!income) return Err(new NotFoundError("Income category", input.incomeAccountId.value));
    if (income.type !== AccountType.INCOME) {
      return Err(
        new ValidationError(
          `${income.displayName} is ${income.type.label.toLowerCase()}, not an income category.`,
          { incomeAccountId: ["Not an income category"] },
        ),
      );
    }

    const result = await this.record.execute({
      userId: input.userId,
      fromAccountId: input.incomeAccountId,
      toAccountId: input.toAccountId,
      amount: input.amount,
      postedOn: input.postedOn,
      narration: input.narration,
      reference: input.reference ?? null,
    });
    return result.ok ? Ok({ transactionId: result.value.transactionId.value }) : result;
  }
}

export interface RecordAccountTransferInput {
  userId: UserId;
  fromAccountId: AccountId;
  toAccountId: AccountId;
  amount: Money;
  postedOn: CalendarDate;
  narration: string;
  reference?: string | null;
}

export class RecordAccountTransfer
  implements UseCase<RecordAccountTransferInput, { transactionId: string }>
{
  constructor(
    private readonly accounts: AccountRepository,
    private readonly record: RecordTransaction,
  ) {}

  async execute(
    input: RecordAccountTransferInput,
  ): Promise<Result<{ transactionId: string }, AppError>> {
    const [from, to] = await Promise.all([
      this.accounts.findById(input.userId, input.fromAccountId),
      this.accounts.findById(input.userId, input.toAccountId),
    ]);
    if (!from) return Err(new NotFoundError("Source account", input.fromAccountId.value));
    if (!to) return Err(new NotFoundError("Destination account", input.toAccountId.value));

    for (const side of [from, to]) {
      if (!side.type.isBalanceSheet) {
        return Err(
          new ValidationError(
            `${side.displayName} is ${side.type.label.toLowerCase()}. A transfer moves money ` +
              `between accounts you own; spending is not a transfer.`,
          ),
        );
      }
    }

    const result = await this.record.execute({
      userId: input.userId,
      fromAccountId: input.fromAccountId,
      toAccountId: input.toAccountId,
      amount: input.amount,
      postedOn: input.postedOn,
      narration: input.narration,
      reference: input.reference ?? null,
    });
    return result.ok ? Ok({ transactionId: result.value.transactionId.value }) : result;
  }
}

/**
 * How many recent batches a new statement is compared against.
 *
 * Bounded because this runs on every import and the answer only needs the
 * account's recent history: an overlap or a gap is with the statements around
 * it, not with one from four years ago.
 */
const HISTORY_DEPTH = Count(200);

/**
 * A column mapping as a sentence, for comparing one import against another.
 *
 * Sorted by column index rather than by role name so the same layout always
 * renders the same way, and so the sentence reads left to right across the file
 * the way a person looking at the export would.
 */
function describeMapping(mapping: Readonly<Record<string, number>>): string | null {
  const entries = Object.entries(mapping).sort((a, b) => a[1] - b[1]);
  if (entries.length === 0) return null;
  return entries.map(([role, index]) => `${index} → ${role}`).join(", ");
}

/* ═══ StageStatementImport ════════════════════════════════════════════ */

export interface StageStatementImportInput {
  userId: UserId;
  /** The account the statement belongs to. */
  accountId: AccountId;
  fileName: string;
  /** SHA-256 of the file's bytes — invariant I02. */
  fileHash: string;
  statement: StatementInput;
  /**
   * Stages the file even though these exact bytes were imported before.
   *
   * I02 stays intact: the hash is still recorded, the *next* upload is still
   * checked against it, and the rows staged here still face all three of the
   * remaining duplicate passes. What this skips is only the short-circuit at
   * layer 0 — turning "no" into "we told you, and you said yes anyway".
   */
  allowReimport?: boolean;
  /**
   * What the parse could prove about itself, recorded with the batch.
   *
   * Supplied by the caller rather than derived here because the verdict belongs
   * to the reader that produced the rows, and this use case never sees the file.
   * Optional so the trade-book and holdings paths, which have no running balance
   * to check, need not invent one.
   */
  diagnostics?: ImportDiagnostics;
  /**
   * Set by a mutable pull source (Wallet). Its rows carry their own ids onto the
   * posted transactions, and transactions it posted earlier are left out of the
   * duplicate matcher (the source diffs those itself by id), so a new ₹50
   * coffee is never held as "looks like" last week's ₹50 coffee.
   */
  mutableSource?: { readonly externalIdPrefix: string };
  /**
   * Set by a pull source re-run (import-batch-reconciliation D0): the rows are
   * appended to this open batch instead of staging a new one. The caller has
   * already dropped rows the source still holds staged and given the rest row
   * indexes after the batch's last.
   */
  appendTo?: { readonly batchId: string };
  /**
   * Older unposted copies of entries the pull source has since changed (D0),
   * marked `REJECTED` in an audited write alongside the staging.
   */
  supersedeRowIds?: readonly string[];
}

export interface StageStatementImportOutput {
  batchId: string;
  rowsStaged: number;
  /** Rows the matcher believes already exist. */
  rowsLikelyDuplicate: number;
  rowsUnreadable: number;
  /** Set when the same bytes were imported before; nothing is staged. */
  alreadyImportedBatchId?: string;
}

/**
 * Parses, categorises, matches and stages a statement — without touching the
 * ledger.
 *
 * Four layers of duplicate detection run here, in increasing order of doubt, and
 * the order is the point:
 *
 *   0. **The same file.** Identical bytes were imported before (I02) — nothing is
 *      staged at all.
 *   1. **The same row of the same file.** The fingerprint already exists, so this
 *      exact row was imported before, possibly from an overlapping statement.
 *   2. **The same bank reference.** The matcher's pass 2.
 *   3. **It looks the same.** The matcher's pass 3, within a week.
 *
 * A row flagged at any layer is staged as `MATCHED` rather than dropped, because
 * "we think you already have this" is a claim the user must be able to overrule.
 */
export class StageStatementImport
  implements UseCase<StageStatementImportInput, StageStatementImportOutput>
{
  constructor(
    private readonly accounts: AccountRepository,
    private readonly journal: TransactionRepository,
    private readonly imports: ImportRepository,
    private readonly rules: CategoryRuleRepository,
    private readonly selfPayees: SelfPayeeQuery,
    private readonly categoriser: Categoriser = new Categoriser(),
    private readonly matcher: DuplicateMatcher = new DuplicateMatcher(),
    /*
     * Optional, and deliberately last: without it the opening-balance check below
     * is skipped and everything else stages exactly as before, so no existing
     * caller has to be changed to keep working.
     */
    private readonly balances?: BalanceQuery,
  ) {}

  /**
   * What a pull-source re-run needs from the import store (D0): the newest open
   * batch to append to (with its last row index) and every row it already
   * staged for these external ids in any live batch. Exposed here so
   * {@link PostPullSource} reaches the store through the use case it already
   * holds rather than a second wiring.
   */
  async pullStagingState(
    userId: UserId,
    accountId: AccountId,
    fileHashPrefix: string,
    externalIds: readonly string[],
  ): Promise<{ open: { batchId: string; maxRowIndex: number } | null; staged: readonly StagedRow[] }> {
    const batch = await this.imports.findOpenPullBatch(userId, accountId, fileHashPrefix);
    const staged = await this.imports.findPullRowsByExternalIds(userId, accountId, fileHashPrefix, externalIds);
    return {
      open: batch ? { batchId: batch.id, maxRowIndex: await this.imports.maxRowIndex(userId, batch.id) } : null,
      staged,
    };
  }

  /** Refuse a proven wrong destination before matching or writing any rows. */
  private async identityConflict(input: StageStatementImportInput, account: Account): Promise<string | null> {
    const suffix = input.diagnostics?.statement?.accountSuffix;
    if (!suffix || !/^\d{4}$/.test(suffix)) return null;
    const wrongDestination = `This statement does not belong to ${account.displayName}. Choose the account this statement belongs to; nothing has been imported.`;
    if (account.accountNumberSuffix && account.accountNumberSuffix !== suffix) return wrongDestination;

    const owned = new Map((await this.accounts.list(input.userId, { includeClosed: true }))
      .map((candidate) => [candidate.id.value, candidate]));
    const identities = new Map<string, Set<string>>();
    let before: string | undefined;
    do {
      const page = await this.imports.pageBatches(input.userId, { before, limit: HISTORY_DEPTH });
      for (const batch of page.batches) {
        const printed = batch.diagnostics?.statement?.accountSuffix;
        if (batch.kind !== "BANK_STATEMENT" || batch.status === "UNDONE" || batch.status === "FAILED" ||
          !batch.accountId || !owned.has(batch.accountId.value) || !printed || !/^\d{4}$/.test(printed)) continue;
        const known = identities.get(batch.accountId.value) ?? new Set<string>();
        known.add(printed);
        identities.set(batch.accountId.value, known);
      }
      before = page.olderCursor ?? undefined;
    } while (before);

    const selected = identities.get(account.id.value);
    if (!account.accountNumberSuffix && selected?.size === 1 && !selected.has(suffix)) return wrongDestination;
    const matching = [...owned.values()].filter((candidate) => {
      if (candidate.accountNumberSuffix) return candidate.accountNumberSuffix === suffix;
      const known = identities.get(candidate.id.value);
      return known?.size === 1 && known.has(suffix);
    });
    if (matching.length === 1 && !matching[0].id.equals(account.id)) {
      return `This statement belongs to ${matching[0].displayName}, not ${account.displayName}. Choose ${matching[0].displayName}; nothing has been imported.`;
    }
    return null;
  }

  /**
   * Does this statement start where the ledger left off?
   *
   * A statement that begins mid-life carries an opening balance it never prints
   * as a row: the first row's running balance, less that row's own movement. Post
   * the rows without it and the account lands exactly that opening short — which
   * is not a parse failure, so nothing else here would notice. One real SBI
   * account read ₹10,596.08 against a bank showing ₹1,00,905.39, and the
   * difference was precisely the opening balance of a period whose predecessor
   * had never been imported.
   *
   * A warning, not a refusal, and for the same reason as everything else in
   * `withHistory`: the user may be importing the statements out of order, and the
   * next file may be the one that closes the gap.
   */
  private async openingBalanceWarning(
    userId: UserId,
    accountId: AccountId,
    rows: readonly StatementMovement[],
  ): Promise<string | null> {
    if (!this.balances) return null;
    const first = rows.find((row) => row.balanceAfter !== null);
    if (!first?.balanceAfter) return null;

    const implied =
      first.direction === "CREDIT"
        ? first.balanceAfter.minus(first.amount)
        : first.balanceAfter.plus(first.amount);
    // The day before the statement starts: the balance this file assumes it
    // inherits.
    const ledger = await this.balances.balanceOf(userId, accountId, first.date.plusDays(-1));
    if (ledger.equals(implied)) return null;

    const short = implied.minus(ledger);
    return (
      `This statement starts from ${rupee(implied)} on ${first.date.toISO()}, ` +
      `but the ledger has ${rupee(ledger)} on that date — a difference of ` +
      `${rupee(short)}. Posting these rows will leave the account off by that ` +
      "amount until the statements covering the earlier period are imported."
    );
  }

  /**
   * The diagnostics, with everything only this layer can know added to them.
   *
   * The parser sees one file and can say whether it read that file correctly.
   * Whether the file is the *right* file, and whether it fits the statements
   * already imported, are questions about the account's history, and this is
   * the only place both are in scope.
   *
   * These history diagnostics remain warnings. Proven destination identity
   * conflicts are refused separately before staging. Unknown or ambiguous
   * statement identity cannot prove a destination, so it must not be used to
   * guess an account or refuse a valid import.
   */
  private withHistory(
    diagnostics: ImportDiagnostics,
    accountSuffix: string | null,
    history: readonly ImportBatchRecord[],
    openingGap: string | null = null,
  ): ImportDiagnostics {
    const warnings = [...diagnostics.warnings];
    // First in the list because it is the one with a number attached: the others
    // say something may be wrong, this one says by how much.
    if (openingGap) warnings.unshift(openingGap);

    /*
     * Layout drift. Two batches with the same fingerprint came from the same
     * export, so a disagreement about which column held which role means the
     * bank changed its file. The stored mapping is compared and never applied:
     * re-deriving the columns every time and checking the answer is what keeps a
     * changed export loud instead of quietly misread.
     */
    if (diagnostics.fingerprint) {
      const previous = history.find(
        (batch) =>
          batch.diagnostics?.fingerprint === diagnostics.fingerprint &&
          Object.keys(batch.diagnostics?.verdict.mapping ?? {}).length > 0,
      )?.diagnostics;
      const before = previous ? describeMapping(previous.verdict.mapping) : null;
      const now = describeMapping(diagnostics.verdict.mapping);
      if (before && now && before !== now) {
        warnings.push(
          `This export used to be laid out as ${before}; this file reads as ${now}. ` +
            "The bank appears to have changed its statement format — check a few " +
            "rows against the PDF before posting.",
        );
      }
    }

    const statement = diagnostics.statement;
    if (!statement) return warnings.length === diagnostics.warnings.length ? diagnostics : { ...diagnostics, warnings };

    if (statement.accountSuffix && accountSuffix) {
      const known = accountSuffix.replace(/[^0-9]/g, "").slice(-4);
      if (known && known !== statement.accountSuffix) {
        warnings.push(
          `This statement is for an account ending ${statement.accountSuffix}, ` +
            `but you are importing it into one ending ${known}.`,
        );
      }
    }

    if (statement.periodFrom && statement.periodTo) {
      for (const batch of history) {
        const other = batch.diagnostics?.statement;
        if (!other?.periodFrom || !other.periodTo) continue;
        if (statement.periodFrom <= other.periodTo && other.periodFrom <= statement.periodTo) {
          warnings.push(
            `This statement covers ${statement.periodFrom} to ${statement.periodTo}, ` +
              `which overlaps ${batch.fileName} (${other.periodFrom} to ${other.periodTo}). ` +
              "Rows in the shared days should be caught as duplicates — check that they were.",
          );
          break;
        }
      }

      /*
       * The gap is measured against the latest period that ends before this one
       * starts, so a statement filed out of order does not report a hole that
       * an earlier import already covers.
       */
      const before = history
        .map((batch) => batch.diagnostics?.statement)
        .filter(
          (other): other is NonNullable<typeof other> =>
            !!other?.periodTo && other.periodTo < statement.periodFrom!,
        )
        .sort((a, b) => (a.periodTo! < b.periodTo! ? 1 : -1))[0];

      if (before?.periodTo) {
        const gap = Math.round(
          (Date.parse(`${statement.periodFrom}T00:00:00Z`) -
            Date.parse(`${before.periodTo}T00:00:00Z`)) /
            86_400_000,
        ) - 1;
        if (gap > 0) {
          warnings.push(
            `${gap} day(s) between ${before.periodTo} and ${statement.periodFrom} are ` +
              "covered by no statement in this account. Any transactions in that " +
              "window are missing from your balance sheet.",
          );
        }
      }
    }

    return { ...diagnostics, warnings };
  }

  async execute(
    input: StageStatementImportInput,
  ): Promise<Result<StageStatementImportOutput, AppError>> {
    const account = await this.accounts.findById(input.userId, input.accountId);
    if (!account) return Err(new NotFoundError("Account", input.accountId.value));
    if (!account.acceptsPostings) {
      return Err(new ValidationError(`${account.displayName} is closed.`));
    }

    const identityConflict = await this.identityConflict(input, account);
    if (identityConflict) return Err(new ValidationError(identityConflict));

    // I02: the same bytes are a no-op, and saying so is better than staging 200
    // rows the user then has to reject one by one.
    const seen = input.allowReimport || input.appendTo
      ? null
      : await this.imports.findBatchByFileHash(input.userId, input.fileHash);
    if (seen) {
      return Ok({
        batchId: seen.id,
        rowsStaged: 0,
        rowsLikelyDuplicate: 0,
        rowsUnreadable: 0,
        alreadyImportedBatchId: seen.id,
      });
    }

    if (input.statement.rows.length === 0) {
      return Err(
        new ValidationError(
          `No transactions could be read from ${input.fileName}. ` +
            `${input.statement.problems.length} line(s) were unreadable.`,
        ),
      );
    }

    const context = await this.categoriserContext(input.userId);
    const batchId = input.appendTo?.batchId ?? newUuid();

    /*
     * What has already been imported into this account, so the new statement can
     * be checked against it. Two real failures motivate this and neither was
     * visible before: two Axis statements overlapped by two days and nothing
     * said so (duplicate detection happened to catch the rows), and a period
     * with no statement covering it at all is invisible in every report while
     * making all of them wrong.
     */
    const history = (await this.imports.listBatches(input.userId, HISTORY_DEPTH)).filter(
      (batch) =>
        batch.kind === "BANK_STATEMENT" &&
        batch.accountId?.equals(input.accountId) === true &&
        batch.id !== batchId,
    );

    // Existing transactions the matcher compares against: the statement's own
    // date range widened by the fuzzy window, so a row at either edge still sees
    // its candidates.
    const dates = input.statement.rows.map((row) => row.date);
    const window = DateRange.of(
      dates.reduce((a, b) => CalendarDate.min(a, b)).plusDays(-8),
      dates.reduce((a, b) => CalendarDate.max(a, b)).plusDays(8),
    );
    const existing = await this.journal.find(input.userId, {
      accountIds: [input.accountId],
      range: window,
      limit: Count(5000),
    });
    const prefix = input.mutableSource?.externalIdPrefix;
    const targets = StageStatementImport.targetsFor(
      (await this.ownedBy(input.userId, input.accountId, existing.transactions)).filter(
        (txn) => !prefix || !(txn.context.externalId ?? "").startsWith(prefix),
      ),
      input.accountId,
    );

    const fingerprints = input.statement.rows.map((row) =>
      fingerprintOf({
        accountId: input.accountId,
        date: row.date,
        amount: row.amount,
        direction: row.direction,
        description: row.description,
        occurrence: row.occurrence,
      }),
    );
    const alreadyPresent = await this.journal.findExistingFingerprints(input.userId, fingerprints);

    const matchable: MatchableRow[] = input.statement.rows.map((row, index) => ({
      key: `k${index}`,
      date: row.date,
      amount: row.amount,
      direction: row.direction,
      // `externalId`, not `reference`: only a value the file proved to be
      // per-transaction may drive the matcher's exact pass.
      externalId: row.externalId,
    }));
    const outcomes = this.matcher.match(matchable, targets);

    /*
     * A source that names a row as own money moving but cannot name the other
     * account (Wallet: a transfer to an unlinked Wallet account) is parked in
     * transit *here*, at staging. Leaving it for smart review let a keyword or
     * structural match ("credit card payment") claim it and post a card bill to
     * a liability whose spending Kosh never saw.
     */
    const sourceTransitId = input.statement.rows.some((row) => row.counterpart && row.counterpart.accountId === null)
      ? ((await this.accounts.list(input.userId)).find(
          (account) => account.code.toString() === SystemAccountCodes.transfersInTransit,
        )?.id ?? null)
      : null;

    const staged: StagedRow[] = input.statement.rows.map((row, index) => {
      const categorisation = this.categoriser.categorise(
        { description: row.description, reference: row.reference, direction: row.direction },
        context,
      );
      const outcome = outcomes[index];
      const fingerprintSeen = alreadyPresent.has(fingerprints[index]);
      // A source that already knows this is own money moving says so; the
      // known other account is proposed, an unknown one parks in transit later.
      const counterpart = row.counterpart ?? null;
      // A category the source itself named (Wallet's tag, through WalletCategoryMapper).
      const sourceClass = counterpart ? null : (row.classification ?? null);

      return {
        id: newUuid(),
        batchId,
        rowIndex: row.rowIndex,
        status: fingerprintSeen || outcome.matchedTransactionId ? "MATCHED" : "PARSED",
        date: row.date,
        description: row.description,
        reference: row.reference,
        amount: row.amount,
        direction: row.direction,
        balanceAfter: row.balanceAfter,
        occurrence: row.occurrence,
        raw: row.raw,
        proposedAccountId: counterpart
          ? (counterpart.accountId ?? sourceTransitId)
          : (sourceClass?.accountId ?? categorisation.accountId),
        intent: counterpart ? "TRANSFER" : sourceClass ? (row.direction === "DEBIT" ? "SPEND" : "RECEIPT") : categorisation.intent,
        because: fingerprintSeen
          ? "This exact row was already imported."
          : `${counterpart ? "Own-account transfer named by the source." : sourceClass ? sourceClass.because : categorisation.because}${outcome.matchedTransactionId ? ` ${outcome.because}` : ""}`,
        externalId: input.mutableSource ? row.externalId : null,
        matchedTransactionId: outcome.matchedTransactionId,
        // Zero means "the fingerprint already exists", which is a stronger claim
        // than any of the three sweeps and needs to be distinguishable from them.
        matchPass: fingerprintSeen ? Ordinal(0) : outcome.pass,
        rejectedReason: null,
      };
    });

    const unreadable = input.statement.problems.length;
    const openingGap = await this.openingBalanceWarning(
      input.userId,
      input.accountId,
      input.statement.rows,
    );
    const batch: ImportBatchRecord = {
      id: batchId,
      kind: "BANK_STATEMENT",
      accountId: input.accountId,
      fileName: input.fileName,
      fileHash: input.fileHash,
      rowsRead: Count(staged.length + unreadable),
      rowsImported: Count(0),
      rowsDuplicate: Count(staged.filter((row) => row.status === "MATCHED").length),
      rowsFailed: Count(unreadable),
      // Not COMPLETED: nothing has been posted yet, and a batch that says
      // "completed" before the user has reviewed it is a lie the UI would repeat.
      status: "PARTIAL",
      /*
       * The problems are carried here rather than only counted. `rowsFailed` says
       * 28 lines were lost; the diagnostics say which lines and why, which is the
       * difference between a number and something a user can act on.
       */
      diagnostics: this.withHistory(
        input.diagnostics ?? {
          verdict: {
            trust: "UNVERIFIED",
            checked: Count(0),
            breaks: [],
            mapping: {},
            closingBalance: null,
            controls: { status: "ABSENT", detail: null },
          },
          problems: input.statement.problems,
          override: null,
          statement: null,
          warnings: [],
          fingerprint: null,
        },
        account.accountNumberSuffix,
        history,
        openingGap,
      ),
    };

    const supersede = { rowIds: input.supersedeRowIds ?? [], reason: SUPERSEDED_REASON };
    if (input.appendTo) {
      await this.imports.appendRows(input.userId, batchId, staged, supersede);
    } else {
      await this.imports.createBatch(input.userId, batch, staged);
      if (supersede.rowIds.length > 0) await this.imports.appendRows(input.userId, batchId, [], supersede);
    }

    return Ok({
      batchId,
      rowsStaged: staged.length,
      rowsLikelyDuplicate: batch.rowsDuplicate,
      rowsUnreadable: unreadable,
    });
  }

  /**
   * Turns existing transactions into match targets **in statement terms**.
   *
   * The flip is the subtle part: on an asset account a *debit* posting is money
   * coming in, which the statement prints as a credit. Getting this backwards
   * would make the matcher compare every incoming debit against the ledger's
   * credits, find nothing, and cheerfully re-import the whole file.
   */
  /**
   * The transactions that are this account's own (12h decision, owner: "each
   * account is independent").
   *
   * A row is "Looks familiar" only against a transaction already in the SAME
   * account. A transaction imported from another account's statement — the
   * other side of an own-account transfer included — never holds a row here,
   * even though one of its legs touches this account: that statement speaks for
   * its own account, this one for this account. Manual entries (no import batch)
   * are this account's when they touch it, as before.
   */
  private async ownedBy(
    userId: UserId,
    accountId: AccountId,
    transactions: readonly Transaction[],
  ): Promise<readonly Transaction[]> {
    const batchIds = [
      ...new Set(transactions.flatMap((txn) => (txn.context.importBatchId ? [txn.context.importBatchId] : []))),
    ];
    const foreign = new Set<string>();
    for (const id of batchIds) {
      const batch = await this.imports.findBatch(userId, id);
      if (batch?.accountId && !batch.accountId.equals(accountId)) foreign.add(id);
    }
    return transactions.filter(
      (txn) => !txn.context.importBatchId || !foreign.has(txn.context.importBatchId),
    );
  }

  static targetsFor(
    transactions: readonly Transaction[],
    accountId: AccountId,
  ): readonly MatchTarget[] {
    return transactions.flatMap((txn) => {
      const leg = txn.postings().find((posting) => posting.accountId.equals(accountId));
      if (!leg) return [];
      const direction: RowDirection = leg.isDebit ? "CREDIT" : "DEBIT";
      return [
        {
          transactionId: txn.id.value,
          date: txn.txnDate,
          amount: leg.amount,
          direction,
          externalId: txn.context.reference ?? txn.context.externalId ?? null,
        },
      ];
    });
  }

  private async categoriserContext(userId: UserId) {
    return buildCategoriserContext(userId, this.rules, this.selfPayees, this.accounts);
  }
}

/**
 * The categoriser's context.
 *
 * A free function because two use cases need it: staging, and the smart review
 * that re-categorises rows staged before a rule or a fallback existed. Two copies
 * would be two answers to "where does a card payment go", and the one to drift
 * would be the one nobody was reading.
 */
export async function buildCategoriserContext(
  userId: UserId,
  rulesRepo: CategoryRuleRepository,
  payeesRepo: SelfPayeeQuery,
  accountsRepo: AccountRepository,
): Promise<CategoriserContext> {
  {
    const [rules, payees, chart] = await Promise.all([
      rulesRepo.list(userId),
      payeesRepo.list(userId),
      accountsRepo.list(userId, { includeClosed: false }),
    ]);
    const accountIdByCode = new Map(chart.map((account) => [account.code.toString(), account.id]));

    return {
      rules,
      selfPayees: payees,
      accountIdByCode,
      fallbackExpenseId: accountIdByCode.get(SystemAccountCodes.uncategorizedExpense) ?? null,
      fallbackIncomeId: accountIdByCode.get(SystemAccountCodes.uncategorizedIncome) ?? null,
      // A narration is not proof of a destination balance. Card payments need
      // card history; investment transfers need a real holding/account. Leaving
      // both null keeps them in review instead of manufacturing net worth.
      fallbackCardId: null,
      fallbackInvestmentId: null,
    };
  }
}

/* ═══ ReviewImportRow ═════════════════════════════════════════════════ */

export interface ReviewImportRowInput {
  userId: UserId;
  batchId: string;
  rowId: string;
  decision: "CONFIRM" | "REJECT";
  /** The category or counter-account to use, overriding what was proposed. */
  accountId?: AccountId | null;
  rejectedReason?: string;
}

/**
 * The user's decision on one staged row.
 *
 * This is the only thing that can set `CONFIRMED`, and `CONFIRMED` is the only
 * status {@link PostImportBatch} will post — which is invariant I01 expressed as
 * two small pieces of code rather than as a rule someone has to remember.
 */
export class ReviewImportRow implements UseCase<ReviewImportRowInput, { status: string }> {
  constructor(
    private readonly imports: ImportRepository,
    private readonly accounts: AccountRepository,
  ) {}

  async execute(input: ReviewImportRowInput): Promise<Result<{ status: string }, AppError>> {
    const rows = await this.imports.listRows(input.userId, input.batchId);
    const row = rows.find((candidate) => candidate.id === input.rowId);
    if (!row) return Err(new NotFoundError("Import row", input.rowId));

    if (input.decision === "REJECT") {
      await this.imports.setRowStatus(input.userId, row.id, {
        status: "REJECTED",
        rejectedReason: input.rejectedReason ?? "Rejected during review",
      });
      return Ok({ status: "REJECTED" });
    }

    const chosen = input.accountId ?? row.proposedAccountId;
    if (!chosen) {
      return Err(
        new ValidationError(
          row.intent === "TRANSFER" || row.intent === "INVESTMENT"
            ? "Choose the account this money moved to or from — a transfer needs both sides."
            : "Choose a category for this row.",
          { accountId: ["Required"] },
        ),
      );
    }
    const account = await this.accounts.findById(input.userId, chosen);
    if (!account) return Err(new NotFoundError("Account", chosen.value));

    await this.imports.setRowStatus(input.userId, row.id, {
      status: "CONFIRMED",
      proposedAccountId: chosen,
      // Confirming a row the matcher flagged is the user overruling it, so the
      // claim is cleared rather than left to contradict the confirmation.
      matchedTransactionId: null,
      matchPass: null,
    });
    return Ok({ status: "CONFIRMED" });
  }
}

/** Confirms every row the matcher did not flag, which is the common case. */
export class ConfirmUnmatchedRows
  implements UseCase<{ userId: UserId; batchId: string }, { confirmed: number; needingChoice: number }>
{
  constructor(private readonly imports: ImportRepository) {}

  async execute(input: { userId: UserId; batchId: string }) {
    const rows = await this.imports.listRows(input.userId, input.batchId, {
      statuses: ["PARSED"],
    });

    let confirmed = 0;
    let needingChoice = 0;
    for (const row of rows) {
      // A transfer has no category to fall back on: which account the money went
      // to is knowledge only the user has, so it stays for review rather than
      // being guessed.
      if (!row.proposedAccountId) {
        needingChoice += 1;
        continue;
      }
      await this.imports.setRowStatus(input.userId, row.id, {
        status: "CONFIRMED",
        proposedAccountId: row.proposedAccountId,
      });
      confirmed += 1;
    }

    return Ok({ confirmed, needingChoice });
  }
}

export interface SmartReviewImportOutput {
  confirmed: number;
  inferredTransfers: number;
  /** Rows a re-run of the categoriser could place that the original staging could not. */
  recategorised: number;
  /** Own-account transfers parked in `Assets:Transfers in Transit` for want of a destination. */
  parked: number;
  needingChoice: number;
}

/**
 * Confirms everything a machine can decide, and says what is left.
 *
 * Three passes over the unreviewed rows, cheapest first:
 *
 *   1. The row already has a proposal — confirm it.
 *   2. Re-run the categoriser. A row staged last month was categorised by last
 *      month's rules and last month's chart; a keyword added since, or a credit
 *      card opened since, changes the answer. Without this, 87 rows correctly
 *      identified as card payments and platform investments stayed unplaceable
 *      for ever, because the *only* thing wrong with them was that the fallback
 *      they needed did not exist on the day they were staged.
 *   3. Read the counter-account out of the narration ("NEFT to SBI Savings").
 *
 * Whatever survives all three is genuinely ambiguous — the narration does not say
 * which of the user's accounts it went to — and is handed back as needing a
 * choice rather than guessed at.
 */
export class SmartReviewImport
  implements UseCase<{ userId: UserId; batchId: string }, SmartReviewImportOutput>
{
  constructor(
    private readonly imports: ImportRepository,
    private readonly accounts: AccountRepository,
    private readonly rules?: CategoryRuleRepository,
    private readonly selfPayees?: SelfPayeeQuery,
    private readonly categoriser: Categoriser = new Categoriser(),
  ) {}

  async execute(input: { userId: UserId; batchId: string }) {
    const batch = await this.imports.findBatch(input.userId, input.batchId);
    if (!batch) return Err(new NotFoundError("Import batch", input.batchId));

    const rows = await this.imports.listRows(input.userId, input.batchId, {
      statuses: ["PARSED"],
    });
    const accounts = await this.accounts.list(input.userId);
    const groupCodes = new Set(["Assets:Bank", "Assets:Cash", "Assets:Wallets"]);
    const transferTargets = accounts.filter(
      (account) =>
        account.type.isBalanceSheet &&
        account.type !== AccountType.EQUITY &&
        !account.isSystem &&
        !account.isClosed &&
        !groupCodes.has(account.code.toString()) &&
        /*
         * The transit account is never a *match*, only a last resort.
         *
         * It was reachable by name scoring, and "self transfer to State Bank"
         * duly scored against "Transfers in Transit" — which happened to be the
         * right destination here and would not have been if the user had an SBI
         * account. A coincidental word overlap must not outrank a real account,
         * and a row that lands in transit should be reported as parked rather
         * than as inferred.
         */
        account.code.toString() !== SystemAccountCodes.transfersInTransit &&
        /*
         * Bank, cash and wallet accounts are never inferred (owner's decision,
         * 2026-12-12): each one is filled only by its own statement or by hand.
         * A self-transfer out of Axis parks in Transfers in Transit instead of
         * writing into SBI, so no account's history depends on another's import.
         */
        !INDEPENDENT_SUBTYPES.has(account.subtype ?? "") &&
        !(batch.accountId && account.id.equals(batch.accountId)),
    );

    /*
     * Built once for the batch, not per row: it is three queries, and a 700-row
     * statement would otherwise make two thousand.
     */
    const context =
      this.rules && this.selfPayees
        ? await buildCategoriserContext(input.userId, this.rules, this.selfPayees, this.accounts)
        : null;

    const transitId =
      accounts.find(
        (account) => account.code.toString() === SystemAccountCodes.transfersInTransit,
      )?.id ?? null;

    // Collected and written in one transaction (12h): one commit, not one per row.
    const patches: { rowId: string; patch: RowStatusPatch }[] = [];
    let confirmed = 0;
    let inferredTransfers = 0;
    let recategorised = 0;
    let parked = 0;
    let needingChoice = 0;

    for (const row of rows) {
      if (row.proposedAccountId) {
        patches.push({ rowId: row.id, patch: { status: "CONFIRMED", proposedAccountId: row.proposedAccountId } });
        // Staging may already have parked a transfer in transit (Wallet: a transfer to an
        // unlinked account). Report it as parked, not as a plain confirmation.
        if (row.intent === "TRANSFER" && !row.matchedTransactionId && transitId !== null && row.proposedAccountId.equals(transitId)) parked += 1;
        else confirmed += 1;
        continue;
      }

      if (context) {
        const fresh = this.categoriser.categorise(
          { description: row.description, reference: row.reference, direction: row.direction },
          context,
        );
        /*
         * A row already known to be own money moving must not be swallowed by
         * the Uncategorised *fallback* here: that would count a transfer as
         * spending. A real rule or structural match still wins; the fallback
         * is left to the transit branch below (wallet-sync QA D1).
         */
        const fallbackForTransfer = row.intent === "TRANSFER" && fresh.source === "FALLBACK";
        if (fresh.accountId && !fallbackForTransfer) {
          patches.push({ rowId: row.id, patch: { status: "CONFIRMED", proposedAccountId: fresh.accountId } });
          confirmed += 1;
          recategorised += 1;
          continue;
        }
      }

      const inferred = SmartReviewImport.inferCounterAccount(row, transferTargets);
      if (inferred) {
        patches.push({ rowId: row.id, patch: { status: "CONFIRMED", proposedAccountId: inferred } });
        confirmed += 1;
        inferredTransfers += 1;
        continue;
      }

      /*
       * A row already known to be the user's own money moving, with no named
       * destination: park it in `Assets:Transfers in Transit`.
       *
       * Runs *before* the Uncategorised fallback (12g, owner's decision): own
       * money moving must never be counted as income or spending, or the other
       * account's statement double-counts it once imported.
       *
       * The bank side of the statement is exact either way; what is unknown is
       * only *which* of the user's accounts received it. Parking keeps net worth
       * right — the money is still theirs — and leaves a balance that names how
       * much is unlocated, which is a to-do list rather than a wrong number.
       *
       * Note what is *not* done here: a row of unknown intent is left alone. A
       * catch-all that swallowed those too would turn "I don't know what this is"
       * into a confident posting, and the balance would stop being a question
       * anyone thought to ask.
       */
      if (transitId && row.intent === "TRANSFER") {
        patches.push({ rowId: row.id, patch: { status: "CONFIRMED", proposedAccountId: transitId } });
        confirmed += 1;
        parked += 1;
        continue;
      }

      /*
       * With no evidenced destination account, the statement only proves cash
       * flow. Production smart review has a categoriser context, so unresolved
       * outgoing transfers become uncategorized expense (and incoming ones
       * uncategorized income). This posts every bank row, preserves the printed
       * closing balance, and does not manufacture an asset or liability.
       */
      const cashFlowFallback =
        context && row.direction === "DEBIT"
          ? context.fallbackExpenseId
          : context
            ? context.fallbackIncomeId
            : null;
      if (cashFlowFallback) {
        patches.push({ rowId: row.id, patch: { status: "CONFIRMED", proposedAccountId: cashFlowFallback } });
        confirmed += 1;
        recategorised += 1;
        continue;
      }

      needingChoice += 1;
    }

    await this.imports.setRowStatuses(input.userId, patches);
    return Ok({ confirmed, inferredTransfers, recategorised, parked, needingChoice });
  }

  private static inferCounterAccount(
    row: StagedRow,
    candidates: readonly Account[],
  ): AccountId | null {
    if (row.intent !== "TRANSFER" && row.intent !== "INVESTMENT") return null;
    const haystack = normalizeNarration(`${row.description} ${row.reference ?? ""}`);
    if (haystack.length === 0) return null;

    const scored = candidates
      .map((account) => ({ account, score: SmartReviewImport.accountMatchScore(account, haystack) }))
      .filter((candidate) => candidate.score >= 2)
      .sort((a, b) => b.score - a.score || a.account.code.toString().localeCompare(b.account.code.toString()));

    if (scored.length === 0) return null;
    if (scored.length > 1 && scored[0].score === scored[1].score) return null;
    return scored[0].account.id;
  }

  private static accountMatchScore(account: Account, haystack: string): number {
    let score = 0;
    for (const phrase of [account.name, account.institution ?? "", account.code.leaf]) {
      const normalised = normalizeNarration(phrase);
      if (normalised && haystack.includes(normalised)) score += 4;
    }
    if (account.accountNumberSuffix && haystack.includes(account.accountNumberSuffix)) score += 6;

    const ignored = new Set(["account", "bank", "limited", "ltd", "savings"]);
    const tokens = normalizeNarration(`${account.name} ${account.institution ?? ""}`)
      .split(" ")
      .filter((token) => token.length >= 3 && !ignored.has(token));
    const haystackTokens = haystack.split(" ");
    for (const token of new Set(tokens)) {
      if (
        haystackTokens.some(
          (part) => part === token || part.startsWith(token) || token.startsWith(part),
        )
      ) {
        score += 1;
      }
    }
    return score;
  }
}

/** Account kinds that only their own statement (or manual entry) may write to. */
const INDEPENDENT_SUBTYPES: ReadonlySet<string> = new Set(["BANK", "SAVINGS", "CASH", "WALLET", "DEPOSIT"]);

/* ═══ PostAllRows (12g) ═══════════════════════════════════════════════ */

export interface PostAllRowsInput {
  userId: UserId;
  batchId: string;
  /** The explicit go-ahead from the review screen. Anything else posts nothing. */
  decision: "CONFIRM";
}

export interface PostAllRowsOutput {
  /** Rows added to the ledger by this run. Zero on a second run. */
  posted: number;
  /** Own-account transfers with no named destination, parked in Transfers in Transit. */
  parked: number;
  /** Rows of unknown purpose that went to Expenses/Income:Uncategorized. */
  uncategorised: number;
  /** "Looks familiar" rows, left held for the user to decide. */
  held: number;
  problems: readonly ImportRowProblem[];
  reconciliation?: ReconciliationReport;
}

/**
 * One row that could not be posted. `needsUser` marks a reason only the owner
 * can resolve (no category chosen); anything else may be transient, so a pull
 * source retries it a bounded number of times (wallet-sync-partial-retry D2).
 * Callers classify by this flag, never by the message text.
 */
export interface ImportRowProblem {
  readonly rowId: string;
  readonly reason: string;
  readonly needsUser?: boolean;
}

/**
 * "Add all N rows" (12g): every unreviewed row of a statement goes in, so the
 * account ends exactly where the bank printed it would.
 *
 * Nothing new is decided here; it chains the existing steps:
 *
 *   1. Refuse if the statement's own running balance breaks — posting every row
 *      of a misread file would put every misreading in the ledger at once.
 *   2. Make sure Uncategorised and Transfers in Transit exist and are open.
 *   3. Smart review (proposal → categoriser → narration → transit → Uncategorised).
 *   4. Anything still unplaced: own-money moves to transit, the rest to
 *      Uncategorised by direction. Amounts and directions are never touched.
 *   5. `PostImportBatch`, which posts only CONFIRMED rows and dedupes by
 *      fingerprint — so a second run posts nothing.
 *
 * `MATCHED` rows are never read, so "Looks familiar" stays held.
 */
export class PostAllRows implements UseCase<PostAllRowsInput, PostAllRowsOutput> {
  constructor(
    private readonly imports: ImportRepository,
    private readonly accounts: AccountRepository,
    private readonly seedChart: SeedChartOfAccounts,
    private readonly smartReview: SmartReviewImport,
    private readonly postBatch: PostImportBatch,
  ) {}

  async execute(input: PostAllRowsInput): Promise<Result<PostAllRowsOutput, AppError>> {
    if (input.decision !== "CONFIRM") {
      return Err(new ValidationError("Adding every row needs an explicit confirmation."));
    }
    const batch = await this.imports.findBatch(input.userId, input.batchId);
    if (!batch) return Err(new NotFoundError("Import batch", input.batchId));
    if (batch.status === "UNDONE") {
      return Err(new ValidationError("This import was undone; import the file again."));
    }
    if (!batch.accountId) return Err(new ValidationError("This batch is not tied to an account."));

    const allRows = await this.imports.listRows(input.userId, input.batchId);
    const breaks = PostAllRows.continuityBreaks(allRows);
    if (breaks > 0) {
      return Err(
        new ValidationError(
          `The statement's running balance breaks at ${breaks} row${breaks === 1 ? "" : "s"}, so the file may have been misread. ` +
            "Check those rows and confirm them one by one instead.",
        ),
      );
    }

    const ids = await this.ensureSystemAccounts(input.userId);
    if (!ids.ok) return ids;
    const { transitId, expenseId, incomeId } = ids.value;

    const reviewed = await this.smartReview.execute({ userId: input.userId, batchId: input.batchId });
    if (!reviewed.ok) return reviewed;
    let parked = reviewed.value.parked;

    // The guaranteed final fallback: smart review leaves a row only when it has
    // no categoriser context or the chart had no fallback at staging time.
    const leftover = await this.imports.listRows(input.userId, input.batchId, { statuses: ["PARSED"] });
    const leftoverPatches: { rowId: string; patch: RowStatusPatch }[] = [];
    for (const row of leftover) {
      const target =
        row.proposedAccountId ??
        (row.intent === "TRANSFER" ? transitId : row.direction === "DEBIT" ? expenseId : incomeId);
      if (!row.proposedAccountId && target.equals(transitId)) parked += 1;
      leftoverPatches.push({ rowId: row.id, patch: { status: "CONFIRMED", proposedAccountId: target } });
    }
    await this.imports.setRowStatuses(input.userId, leftoverPatches);

    const pending = await this.imports.listRows(input.userId, input.batchId, { statuses: ["CONFIRMED"] });
    const uncategorised = pending.filter(
      (row) =>
        !row.matchedTransactionId &&
        row.proposedAccountId !== null &&
        (row.proposedAccountId.equals(expenseId) || row.proposedAccountId.equals(incomeId)),
    ).length;

    const posted = await this.postBatch.execute({ userId: input.userId, batchId: input.batchId });
    if (!posted.ok) return posted;

    // Recognised duplicates (already in the ledger) are not "held"; only "looks familiar" rows are.
    const held = (await this.imports.listRows(input.userId, input.batchId, { statuses: ["MATCHED"] }))
      .filter((row) => !isRecognisedDuplicate(row)).length;

    return Ok({
      posted: posted.value.posted,
      parked,
      uncategorised,
      held,
      problems: posted.value.problems,
      reconciliation: posted.value.reconciliation,
    });
  }

  /** Same arithmetic as the review page's continuity panel, over the staged rows. */
  static continuityBreaks(rows: readonly StagedRow[]): number {
    let previous: Money | null = null;
    let breaks = 0;
    for (const row of [...rows].sort((a, b) => a.rowIndex - b.rowIndex)) {
      if (row.balanceAfter && previous) {
        const movement = row.direction === "DEBIT" ? row.amount.negated() : row.amount;
        if (!previous.plus(movement).equals(row.balanceAfter)) breaks += 1;
      }
      if (row.balanceAfter) previous = row.balanceAfter;
    }
    return breaks;
  }

  /** Tops up the seeded chart and reopens a closed fallback account. */
  private async ensureSystemAccounts(
    userId: UserId,
  ): Promise<Result<{ transitId: AccountId; expenseId: AccountId; incomeId: AccountId }, AppError>> {
    const seeded = await this.seedChart.execute({ userId });
    if (!seeded.ok) return seeded;

    const resolved: AccountId[] = [];
    for (const code of [
      SystemAccountCodes.transfersInTransit,
      SystemAccountCodes.uncategorizedExpense,
      SystemAccountCodes.uncategorizedIncome,
    ]) {
      const account = await this.accounts.findByCode(userId, AccountCode.parse(code));
      if (!account) return Err(new NotFoundError(`System account "${code}"`));
      if (account.isClosed) await this.accounts.save(account.reopen());
      resolved.push(account.id);
    }
    return Ok({ transitId: resolved[0], expenseId: resolved[1], incomeId: resolved[2] });
  }
}

/* ═══ PostImportBatch ═════════════════════════════════════════════════ */

export interface PostImportBatchOutput {
  posted: number;
  skipped: number;
  failed: number;
  problems: readonly ImportRowProblem[];
  /**
   * The ledger's own balance against the one the statement printed, once the
   * rows are in.
   *
   * The parse already checked that the *rows* reproduce the printed closing
   * balance. This is the different question that only posting can answer: after
   * duplicates were skipped and categories applied, does the account actually
   * end where the bank says it ends? A dedup pass that rejected a row it should
   * have kept shows up here and nowhere else.
   *
   * Absent when the statement printed no closing balance or no period, which is
   * not a failure - it is simply nothing to compare against.
   */
  reconciliation?: ReconciliationReport;
}

/**
 * Posts the confirmed rows of a batch, and nothing else.
 *
 * The `statuses: ["CONFIRMED"]` filter is invariant I01's enforcement point. It is
 * a filter rather than a check-and-throw because a filter cannot be bypassed by a
 * caller passing the wrong flag: there is no argument here that could widen it.
 *
 * Each row's `fingerprint` goes onto the transaction, so a later overlapping
 * statement's identical row is rejected by the unique index even if this batch is
 * long forgotten.
 */
export class PostImportBatch
  implements UseCase<{ userId: UserId; batchId: string }, PostImportBatchOutput>
{
  constructor(
    private readonly imports: ImportRepository,
    private readonly accounts: AccountRepository,
    private readonly record: RecordTransaction,
    private readonly clock: Clock,
    /**
     * Optional so the two specs that construct this use case directly are
     * unaffected, and so a caller with no balance source still posts. Without
     * it the reconciliation is simply not reported.
     */
    private readonly balances: BalanceSource | null = null,
  ) {}

  async execute(input: {
    userId: UserId;
    batchId: string;
  }): Promise<Result<PostImportBatchOutput, AppError>> {
    const batch = await this.imports.findBatch(input.userId, input.batchId);
    if (!batch) return Err(new NotFoundError("Import batch", input.batchId));
    if (batch.status === "UNDONE") {
      return Err(new ValidationError("This import was undone; import the file again."));
    }
    if (!batch.accountId) {
      return Err(new ValidationError("This batch is not tied to an account."));
    }

    const account = await this.accounts.findById(input.userId, batch.accountId);
    if (!account) return Err(new NotFoundError("Account", batch.accountId.value));

    const rows = await this.imports.listRows(input.userId, input.batchId, {
      statuses: ["CONFIRMED"],
    });

    const problems: ImportRowProblem[] = [];
    /*
     * Everything this run posts goes through one `executeMany` (12h): the
     * accounts read once, the fingerprints in one query, the transactions and
     * the row links in one audited database transaction. It was one commit per
     * row (~1,350 for 450 rows, 13-17 s). A refused input is reported at its
     * index and does not block the rest, as before.
     */
    const inputs: RecordTransactionInput[] = [];
    const inputRowIds: (string | null)[] = [];
    const problemRowIds: string[] = [];
    const opening = await this.impliedOpeningBalance(input.userId, account, rows);
    if (opening && !opening.isZero) {
      const equity = await this.accounts.findByCode(
        input.userId,
        AccountCode.parse(SystemAccountCodes.openingBalances),
      );
      if (!equity) {
        return Err(
          new NotFoundError(
            `System account "${SystemAccountCodes.openingBalances}" - seed the chart of accounts first`,
          ),
        );
      }

      const firstRow = [...rows].sort((a, b) => a.date.compareTo(b.date) || a.rowIndex - b.rowIndex)[0];
      inputs.push({
        userId: input.userId,
        fromAccountId: opening.isPositive ? equity.id : account.id,
        toAccountId: opening.isPositive ? account.id : equity.id,
        amount: opening.isPositive ? opening : opening.negated(),
        postedOn: firstRow.date.plusDays(-1),
        narration: `Opening balance from ${batch.fileName}`,
        source: "IMPORT",
        importBatchId: input.batchId,
        // The unique live fingerprint makes concurrent clicks idempotent. Row
        // postings already have fingerprints; the inferred opening previously
        // did not, so two simultaneous post actions could create it twice.
        fingerprint: importOpeningFingerprint(input.batchId),
      });
      // The opening is not a row: it links nothing, and its problem is
      // reported against the first row, as before.
      inputRowIds.push(null);
      problemRowIds.push(firstRow.id);
    }

    /*
     * Already recorded (import-batch-reconciliation D2): a row whose fingerprint
     * already has a live transaction — from an overlapping statement, an earlier
     * copy of this file, or a pull — is not posted again and is not a problem.
     * One set lookup before posting; the reconciliation below links it as
     * recognised. The ledger's own refusal stays the race backstop.
     */
    const alreadyRecorded = await this.imports.liveTransactionsByFingerprint(
      input.userId,
      rows.filter((row) => !row.matchedTransactionId).map((row) => stagedRowFingerprint(account.id, row)),
    );

    // A liability's opening row is reversed against equity (see sidesFor).
    const openingEquityId = account.type === AccountType.LIABILITY
      ? (await this.accounts.findByCode(input.userId, AccountCode.parse(SystemAccountCodes.openingBalances)))?.id ?? null
      : null;

    for (const row of rows) {
      // Already posted by an earlier run of this use case — a batch may be posted
      // twice if the first attempt failed part way, and re-posting must not
      // duplicate.
      if (row.matchedTransactionId) continue;
      if (alreadyRecorded.has(stagedRowFingerprint(account.id, row))) continue;

      const sides = PostImportBatch.sidesFor(row, account, openingEquityId);
      if (!sides) {
        problems.push({ rowId: row.id, reason: "No category or counter-account chosen.", needsUser: true });
        continue;
      }

      inputs.push({
        userId: input.userId,
        fromAccountId: sides.from,
        toAccountId: sides.to,
        amount: row.amount,
        postedOn: row.date,
        narration: row.description,
        reference: row.reference,
        source: "IMPORT",
        importBatchId: input.batchId,
        externalId: row.externalId ?? null,
        fingerprint: fingerprintOf({
          accountId: account.id,
          date: row.date,
          amount: row.amount,
          direction: row.direction,
          description: row.description,
          occurrence: row.occurrence,
        }),
      });
      // The link (matchedTransactionId, null pass — "this row became this
      // transaction", not "duplicated that one") is written with the posting.
      inputRowIds.push(row.id);
      problemRowIds.push(row.id);
    }

    const { results } = await this.record.executeMany(input.userId, inputs, this.clock.now(), {
      importRowIds: inputRowIds,
    });
    let posted = 0;
    const refused: { index: number; reason: string }[] = [];
    results.forEach((result, index) => {
      if (!result.ok) refused.push({ index, reason: result.error.message });
      else if (inputRowIds[index] !== null) posted += 1;
    });
    // Race backstop: a refusal whose fingerprint is now live was recorded by a
    // concurrent run, so it is recognised by the reconciliation, not a problem.
    const racedLive = await this.imports.liveTransactionsByFingerprint(
      input.userId,
      refused.flatMap(({ index }) => (inputRowIds[index] !== null && inputs[index].fingerprint ? [inputs[index].fingerprint as string] : [])),
    );
    let openingRefused = false;
    for (const { index, reason } of refused) {
      if (inputRowIds[index] === null) openingRefused = true;
      else if (inputs[index].fingerprint && racedLive.has(inputs[index].fingerprint as string)) continue;
      problems.push({ rowId: problemRowIds[index], reason });
    }

    /*
     * `rowsFailed` is deliberately *not* written here.
     *
     * Staging sets it to the number of lines the parser could not read. This wrote
     * the number of rows that failed to *post* over the top of it — one column,
     * two different questions — so posting a batch reset a real count of 28
     * unreadable lines to 0 and the screen then claimed the whole file had been
     * read. A row that fails to post keeps its `PARSED` status and is already
     * counted as remaining, so nothing is lost by leaving the column alone; the
     * problems themselves are returned to the caller for display.
     */
    const reconciled = await new ReconcileBatch(this.imports, this.clock).execute({
      userId: input.userId,
      batchId: input.batchId,
      // A refused opening balance leaves the account short even when every row went in.
      forcePartial: openingRefused,
    });
    const afterRows = reconciled.ok && reconciled.value ? reconciled.value.rows : await this.imports.listRows(input.userId, input.batchId);

    return Ok({
      posted,
      skipped: rows.length - posted - problems.length,
      failed: problems.length,
      problems,
      reconciliation: await this.reconcileAgainstStatement(input.userId, batch, afterRows),
    });
  }

  /**
   * The posted account against the statement's printed closing balance.
   *
   * Reported rather than enforced. A mismatch here has honest explanations - a
   * row deliberately left unconfirmed, a category not yet chosen - and the count
   * of rows still waiting travels with the report so the difference between
   * "wrong" and "unfinished" stays visible.
   */
  private async reconcileAgainstStatement(
    userId: UserId,
    batch: ImportBatchRecord,
    rows: readonly StagedRow[],
  ): Promise<ReconciliationReport | undefined> {
    const closing = batch.diagnostics?.verdict.closingBalance;
    const asOfIso = batch.diagnostics?.statement?.periodTo;
    if (!this.balances || !closing || !asOfIso || !batch.accountId) return undefined;

    const account = await this.accounts.findById(userId, batch.accountId);
    if (!account || account.currency.code !== closing.currency.code) return undefined;

    const asOf = CalendarDate.parse(asOfIso);
    return reconcile({
      statementClosing: closing,
      ledgerClosing: await this.balances.balanceOf(userId, batch.accountId, asOf),
      asOf,
      unmatchedStatementRows: Count(rows.filter(
        (row) => row.status === "PARSED" || row.status === "DRAFT",
      ).length),
      unexplainedTransactions: Count(0),
    });
  }

  /**
   * Which two accounts a row moves money between.
   *
   * The category account is the destination of a spend and the source of a
   * receipt, and the budget keys on that same account — so no separate
   * `categoryId` is set on the posting. One fact, one column: a `categoryId` that
   * could disagree with the expense account it was posted to is a category
   * report that disagrees with the income statement.
   */
  static sidesFor(
    row: StagedRow,
    account: Account,
    openingEquityId: AccountId | null = null,
  ): { from: AccountId; to: AccountId } | null {
    if (!row.proposedAccountId) return null;
    // Wallet-sync amendment 2026-12-25 (liability opening sign). Rows speak cash
    // flow (CREDIT = money into the account); an OPENING_BALANCE reads
    // equity → account as a rise of the account's normal balance, which for a
    // liability is *more owed*. For a liability against Equity:Opening the two
    // disagree, so the arrow is reversed: a CREDIT row (card in credit) books a
    // liability DEBIT. Assets and ordinary rows are untouched.
    const reversed = openingEquityId !== null
      && account.type === AccountType.LIABILITY
      && row.proposedAccountId.equals(openingEquityId);
    const outOfAccount = (row.direction === "DEBIT") !== reversed;
    return outOfAccount
      ? { from: account.id, to: row.proposedAccountId }
      : { from: row.proposedAccountId, to: account.id };
  }

  private async impliedOpeningBalance(
    userId: UserId,
    account: Account,
    rows: readonly StagedRow[],
  ): Promise<Money | null> {
    if (rows.length === 0 || account.type !== AccountType.ASSET) return null;

    const existing = await this.accounts.countPostings(userId, account.id);
    if (existing > 0) return null;

    const first = [...rows].sort((a, b) => a.date.compareTo(b.date) || a.rowIndex - b.rowIndex)[0];
    if (!first.balanceAfter) return null;

    const movement = first.direction === "DEBIT" ? first.amount.negated() : first.amount;
    return first.balanceAfter.minus(movement);
  }

}

/* ═══ ReconcileBatch ══════════════════════════════════════════════════ */

/**
 * Brings a batch's rows and status in line with the live ledger
 * (import-batch-reconciliation D3): rows whose transaction was removed need
 * review again, rows already recorded are linked as recognised, and the status
 * and counters are recomputed. Writes only when something changed, as one
 * audited write. Undone and failed batches are left as the evidence they are.
 *
 * Set-based: the rows, one lookup of linked ids, one of fingerprints (each
 * chunked) — the same handful of queries for 3 rows or 3,000.
 */
export class ReconcileBatch {
  constructor(
    private readonly imports: ImportRepository,
    private readonly clock: Clock,
  ) {}

  /** The reconciliation without writing it — what a page renders from. Null for a batch it leaves alone. */
  async plan(input: { userId: UserId; batchId: string; forcePartial?: boolean }): Promise<
    Result<(BatchReconciliation & { changed: boolean; batch: ImportBatchRecord }) | null, AppError>
  > {
    const batch = await this.imports.findBatch(input.userId, input.batchId);
    if (!batch) return Err(new NotFoundError("Import batch", input.batchId));
    if (!batch.accountId || (batch.status !== "PARTIAL" && batch.status !== "COMPLETED")) return Ok(null);
    const accountId = batch.accountId;
    const rows = await this.imports.listRows(input.userId, input.batchId);
    const considered = rows.filter((row) => row.status !== "REJECTED" && row.status !== "DRAFT");
    const [liveIds, liveByFingerprint] = await Promise.all([
      this.imports.liveTransactionIds(
        input.userId,
        considered.flatMap((row) => (row.matchedTransactionId ? [row.matchedTransactionId] : [])),
      ),
      this.imports.liveTransactionsByFingerprint(
        input.userId,
        considered.map((row) => stagedRowFingerprint(accountId, row)),
      ),
    ]);
    const planned = planBatchReconciliation(accountId, rows, liveIds, liveByFingerprint);
    const status = input.forcePartial ? "PARTIAL" : planned.status;
    const changed =
      planned.patches.length > 0 ||
      status !== batch.status ||
      planned.rowsImported !== batch.rowsImported ||
      planned.rowsDuplicate !== batch.rowsDuplicate;
    return Ok({ ...planned, status, changed, batch });
  }

  async execute(input: { userId: UserId; batchId: string; forcePartial?: boolean }): Promise<
    Result<(BatchReconciliation & { changed: boolean }) | null, AppError>
  > {
    const planned = await this.plan(input);
    if (!planned.ok || !planned.value) return planned;
    const value = planned.value;
    if (value.changed) {
      await this.imports.applyReconciliation(input.userId, input.batchId, value.patches, {
        status: value.status,
        rowsImported: Count(value.rowsImported),
        rowsDuplicate: Count(value.rowsDuplicate),
        completedAt: value.status === "COMPLETED" && value.batch.status !== "COMPLETED" ? this.clock.now() : undefined,
      });
    }
    return Ok(value);
  }
}

/* ═══ FindBatchOverlap ════════════════════════════════════════════════ */

/**
 * Rows of a pending batch that are also waiting in another pending batch for
 * the same account (import-batch-reconciliation D4): the same statement staged
 * twice. A read-time warning, not a block — the owner chooses which copy to
 * keep. Row id → the other batch's name and staging date.
 */
export class FindBatchOverlap {
  constructor(private readonly imports: ImportRepository) {}

  async execute(input: { userId: UserId; batchId: string; rows: readonly StagedRow[] }): Promise<
    ReadonlyMap<string, { batchId: string; fileName: string; stagedOn: string }>
  > {
    const batch = await this.imports.findBatch(input.userId, input.batchId);
    const out = new Map<string, { batchId: string; fileName: string; stagedOn: string }>();
    if (!batch?.accountId || batch.status !== "PARTIAL") return out;
    const accountId = batch.accountId;
    const waiting = input.rows.filter((row) => row.status === "PARSED" || (row.status === "CONFIRMED" && !row.matchedTransactionId) || (row.status === "MATCHED" && !row.matchedTransactionId));
    if (waiting.length === 0) return out;
    const others = await this.imports.unpostedRowsInOtherPendingBatches(input.userId, accountId, input.batchId);
    const byPrint = new Map<string, { batchId: string; fileName: string; stagedOn: string }>();
    for (const other of others) {
      const print = stagedRowFingerprint(accountId, other.row);
      if (!byPrint.has(print)) byPrint.set(print, { batchId: other.batchId, fileName: other.fileName, stagedOn: other.stagedOn });
    }
    for (const row of waiting) {
      const hit = byPrint.get(stagedRowFingerprint(accountId, row));
      if (hit) out.set(row.id, hit);
    }
    return out;
  }
}

/* ═══ UndoImport ══════════════════════════════════════════════════════ */

/**
 * Undoes an import.
 *
 * Tombstones every transaction the batch created — a soft delete, so what the
 * import did stays answerable — and marks the batch `UNDONE`, which frees the
 * file hash: a corrected re-import of the same file is exactly what a user does
 * next, and I02 must not block it.
 */
export class UndoImport
  implements UseCase<{ userId: UserId; batchId: string }, { reversed: number }>
{
  constructor(
    private readonly imports: ImportRepository,
    private readonly journal: TransactionRepository,
    private readonly clock: Clock,
  ) {}

  async execute(input: { userId: UserId; batchId: string }) {
    const batch = await this.imports.findBatch(input.userId, input.batchId);
    if (!batch) return Err(new NotFoundError("Import batch", input.batchId));
    if (batch.status === "UNDONE") return Ok({ reversed: 0 });

    const at = this.clock.now();
    // Read before the tombstones land: rows elsewhere recognised against this batch's transactions.
    const linked = await this.imports.batchesLinkedToBatchTransactions(input.userId, input.batchId);
    const reversed = await this.journal.softDeleteByImportBatch(input.userId, input.batchId, at);
    await this.imports.setBatchOutcome(input.userId, input.batchId, {
      status: "UNDONE",
      rowsImported: Count(0),
      completedAt: at,
    });
    // Those rows need review again (import-batch-reconciliation D3).
    const reconcile = new ReconcileBatch(this.imports, this.clock);
    for (const batchId of linked) await reconcile.execute({ userId: input.userId, batchId });

    return Ok({ reversed });
  }
}

/* ═══ ReconcileAccount ════════════════════════════════════════════════ */

export interface ReconcileAccountInput {
  userId: UserId;
  accountId: AccountId;
  asOf: CalendarDate;
  /** The closing balance the statement prints. */
  statementClosing: Money;
  /** Optional staged batch, so unmatched rows can be counted into the report. */
  batchId?: string;
}

export class ReconcileAccount implements UseCase<ReconcileAccountInput, ReconciliationReport> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly balances: BalanceSource,
    private readonly imports: ImportRepository | null = null,
  ) {}

  async execute(input: ReconcileAccountInput): Promise<Result<ReconciliationReport, AppError>> {
    const account = await this.accounts.findById(input.userId, input.accountId);
    if (!account) return Err(new NotFoundError("Account", input.accountId.value));
    if (account.currency.code !== input.statementClosing.currency.code) {
      return Err(
        new ValidationError(
          `${account.displayName} is in ${account.currency.code}; the statement closing balance ` +
            `is in ${input.statementClosing.currency.code}.`,
        ),
      );
    }

    const ledgerClosing = await this.balances.balanceOf(input.userId, input.accountId, input.asOf);

    let unmatched = 0;
    if (input.batchId && this.imports) {
      const rows = await this.imports.listRows(input.userId, input.batchId, {
        statuses: ["PARSED", "DRAFT"],
      });
      unmatched = rows.length;
    }

    return Ok(
      reconcile({
        statementClosing: input.statementClosing,
        ledgerClosing,
        asOf: input.asOf,
        unmatchedStatementRows: Count(unmatched),
        unexplainedTransactions: Count(0),
      }),
    );
  }
}

/* ═══ Budgets ═════════════════════════════════════════════════════════ */

export interface PlanBudgetsInput {
  userId: UserId;
  /** The months to plan, in order. */
  months: readonly string[];
}

/**
 * Builds the budget view for a run of months.
 *
 * Spending comes from {@link BalanceQuery.flowsByAccount} with `rollUp`, so a
 * budget on `Expenses:Food` covers everything under it — a budget that ignored
 * its own subtree would read as unspent while the money was going out through
 * `Expenses:Food:Groceries`.
 *
 * Income for the month is `availableFunds`. Not "cash in the bank": the envelope
 * question is "how much of what arrived this month can be allocated", and a bank
 * balance also contains last year's savings.
 */
export class PlanBudgets implements UseCase<PlanBudgetsInput, { months: readonly MonthBudget[] }> {
  constructor(
    private readonly budgets: BudgetRepository,
    private readonly balanceQuery: BalanceQuery,
    private readonly ledger: BudgetLedger = new BudgetLedger(),
  ) {}

  async execute(input: PlanBudgetsInput): Promise<Result<{ months: readonly MonthBudget[] }, AppError>> {
    if (input.months.length === 0) {
      return Err(new ValidationError("Give at least one month to plan."));
    }

    const stored = await this.budgets.listFor(input.userId, input.months);
    const currency = Currency.reporting;

    const monthly = await Promise.all(
      input.months.map(async (month) => {
        const range = DateRange.monthOf(CalendarDate.parse(`${month}-01`));
        const [expenses, income] = await Promise.all([
          this.balanceQuery.flowsByAccount(input.userId, range, { type: "EXPENSE", rollUp: true }),
          this.balanceQuery.flowsByAccount(input.userId, range, // Leaf flows only: a rolled-up parent already holds its children, so
          // summing a rolled-up list would count every child twice.
          { type: "INCOME", rollUp: false }),
        ]);
        const spentByAccount = new Map(
          expenses.map((flow) => [flow.accountId.value, flow.amount]),
        );

        return {
          month,
          availableFunds: Money.total(
            income.map((flow) => flow.amount),
            currency,
          ),
          envelopes: resolveBudgets(stored, month).map((budget) => ({
            accountId: budget.accountId,
            month,
            budgeted: budget.limit,
            // §7's sign convention: spending is negative. `flowsByAccount`
            // returns an expense total signed in the account's own favour, i.e.
            // positive, so it is negated exactly once, here.
            spent: (spentByAccount.get(budget.accountId.value) ?? Money.zero(currency)).negated(),
            carryover: budget.carryover,
          })),
        };
      }),
    );

    return Ok({ months: this.ledger.plan(monthly) });
  }
}

/* ═══ SeedCategoryRules ═══════════════════════════════════════════════ */

/**
 * Turns the built-in keyword table into editable rules for a new user.
 *
 * Offered as rows rather than kept as behaviour: "why was this groceries?" then
 * has an answer the user can open and change, which is the whole argument for
 * keyword categorisation over a model.
 */
export class SeedCategoryRules implements UseCase<{ userId: UserId }, { created: number }> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly rules: CategoryRuleRepository,
  ) {}

  async execute(input: { userId: UserId }) {
    const chart = await this.accounts.list(input.userId, { includeClosed: true });
    const byCode = new Map(chart.map((account) => [account.code.toString(), account.id]));
    const created = await this.rules.saveMany(input.userId, Categoriser.seedRules(byCode));
    return Ok({ created });
  }
}


/* ═══ Cards ═══════════════════════════════════════════════════════════ */

export interface OpenCreditCardInput {
  userId: UserId;
  name: string;
  institution?: string | null;
  accountNumberSuffix?: string | null;
  terms: CardTerms;
  /** The balance already owed, as a positive amount. */
  openingBalance?: Money | null;
  openingBalanceOn?: CalendarDate;
}

/**
 * Opens a credit card.
 *
 * The opening balance is passed straight through as a positive amount owed:
 * `OpeningBalance` reads which side to debit off the account's legality role, so
 * the liability case and the asset case cannot diverge here and there. Nothing in
 * this use case knows that a card is negative to net worth — that comes from
 * `AccountType.LIABILITY`, which is the point of the plan's done-when.
 */
export class OpenCreditCard
  implements UseCase<OpenCreditCardInput, { accountId: AccountId; code: string }>
{
  constructor(
    private readonly openAccount: OpenAccount,
    private readonly cardTerms: CardTermsRepository,
  ) {}

  async execute(
    input: OpenCreditCardInput,
  ): Promise<Result<{ accountId: AccountId; code: string }, AppError>> {
    if (input.terms.creditLimit.isNegative) {
      return Err(
        new ValidationError("A credit limit is a positive amount.", {
          creditLimit: ["Must not be negative"],
        }),
      );
    }

    const opened = await this.openAccount.execute({
      userId: input.userId,
      name: input.name,
      type: "LIABILITY",
      subtype: "CREDIT_CARD",
      institution: input.institution,
      accountNumberSuffix: input.accountNumberSuffix,
      openingBalance: input.openingBalance,
      openingBalanceOn: input.openingBalanceOn,
    });
    if (!opened.ok) return opened;

    await this.cardTerms.save(input.userId, opened.value.accountId, input.terms);
    return Ok({ accountId: opened.value.accountId, code: opened.value.code });
  }
}

/** Terms can be edited without touching a posting — a limit increase is not an event. */
export class UpdateCardTerms
  implements UseCase<{ userId: UserId; accountId: AccountId; terms: CardTerms }, { updated: true }>
{
  constructor(
    private readonly accounts: AccountRepository,
    private readonly cardTerms: CardTermsRepository,
  ) {}

  async execute(
    input: { userId: UserId; accountId: AccountId; terms: CardTerms },
  ): Promise<Result<{ updated: true }, AppError>> {
    const account = await this.accounts.findById(input.userId, input.accountId);
    if (!account) return Err(new NotFoundError("Card", input.accountId.value));
    if (!CreditCard.classify(account, input.terms)) {
      return Err(
        new ValidationError(
          `${account.displayName} is not a credit card, so card terms do not apply to it.`,
        ),
      );
    }
    await this.cardTerms.save(input.userId, input.accountId, input.terms);
    return Ok({ updated: true as const });
  }
}

export interface CardSummary {
  readonly card: CreditCard;
  /** Positive means owed. */
  readonly owed: Money;
  readonly available: Money;
  readonly utilisation: Percentage;
  readonly cycle: BillingCycle;
  /** What the last generated statement says is due, and by when. */
  readonly statement: CardStatement;
  readonly daysToDue: number;
  /**
   * The closed statement has been paid off (payments since it closed cover what
   * it billed). A settled card is never "overdue", whatever the date.
   */
  readonly settled: boolean;
}

/**
 * Every card, with the figures the list screen shows.
 *
 * The statement is built for the cycle that has **closed most recently**, not the
 * one in progress: "amount due" is a statement fact, and quoting the running
 * balance of an open cycle as the amount due would tell the user to pay money the
 * issuer has not yet billed.
 */
export class ListCards implements UseCase<{ userId: UserId; asOf: CalendarDate }, { cards: readonly CardSummary[] }> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly journal: TransactionRepository,
    private readonly balances: BalanceSource,
    private readonly cardTerms: CardTermsRepository,
  ) {}

  async execute(
    input: { userId: UserId; asOf: CalendarDate },
  ): Promise<Result<{ cards: readonly CardSummary[] }, AppError>> {
    const accounts = await this.accounts.list(input.userId, { includeClosed: false });
    const cardSubtype = accounts.filter((account) => account.subtype === "CREDIT_CARD");
    const termsById = await this.cardTerms.findManyFor(
      input.userId,
      cardSubtype.map((account) => account.id),
    );

    /*
     * The seeded chart's own `Liabilities:Credit Cards` group account has the card
     * subtype too, so "every account with subtype CREDIT_CARD" listed a card the
     * user never opened. A card is one that has *terms* — which `OpenCreditCard`
     * always writes — or one carrying a balance, so a card created through the
     * generic account path is not hidden from its owner either.
     */
    const balancesById = new Map(
      await Promise.all(
        cardSubtype.map(
          async (account) =>
            [
              account.id.value,
              await this.balances.balanceOf(input.userId, account.id, input.asOf),
            ] as const,
        ),
      ),
    );
    // The term-less seeded group account may hold a Wallet debt group's balance;
    // it is not a card (default terms would invent a minimum due). The Debt
    // header counts it once as an additional liability instead.
    const cardAccounts = cardSubtype.filter(
      (account) =>
        termsById.has(account.id.value) ||
        (account.code.toString() !== "Liabilities:Credit Cards" &&
          !(balancesById.get(account.id.value)?.isZero ?? true)),
    );

    const summaries = await Promise.all(
      cardAccounts.map(async (account) => {
        const terms = termsById.get(account.id.value) ?? CreditCard.defaultTerms(account.currency);
        const card = new CreditCard(account, terms);

        // The last cycle whose statement has been generated.
        const current = card.cycleFor(input.asOf);
        const closed = current.through.isOnOrBefore(input.asOf)
          ? current
          : terms.cycle.cycleContaining(current.from.plusDays(-1));

        const [owed, statement] = await Promise.all([
          card.valueOn(input.asOf, this.balances),
          buildCardStatement({
            card,
            cycle: closed,
            userId: input.userId,
            accounts,
            journal: this.journal,
            balances: this.balances,
          }),
        ]);

        // Payments after the statement closed are not on it, so "paid" is the
        // billed closing balance less what has been paid in since.
        let paidSince = Money.zero(account.currency);
        if (closed.through.isBefore(input.asOf)) {
          const since = await this.journal.find(input.userId, {
            accountIds: [account.id],
            range: DateRange.of(closed.through.plusDays(1), input.asOf),
            limit: Count(5000),
          });
          for (const txn of since.transactions) {
            for (const posting of txn.postings()) {
              if (posting.accountId.equals(account.id) && posting.isDebit) paidSince = paidSince.plus(posting.amount);
            }
          }
        }

        return {
          card,
          owed,
          available: card.availableCredit(owed),
          utilisation: card.utilisation(owed),
          cycle: current,
          statement,
          daysToDue: input.asOf.daysUntil(closed.dueOn),
          settled: !statement.closing.minus(paidSince).isPositive,
        };
      }),
    );

    return Ok({ cards: summaries });
  }
}

export interface CardDetailInput {
  userId: UserId;
  accountId: AccountId;
  asOf: CalendarDate;
  /** How many closed cycles of history to build. */
  cycles?: number;
}

export interface CardDetail {
  readonly card: CreditCard;
  readonly owed: Money;
  readonly available: Money;
  readonly utilisation: Percentage;
  readonly currentCycle: BillingCycle;
  /** Newest last, so a timeline reads left to right. */
  readonly statements: readonly CardStatement[];
  readonly points: RewardPointBalance;
}

/**
 * One card, with a run of statements rebuilt from the ledger.
 *
 * Statements are *reconstructed*, never stored, so history is answerable for
 * months that predate the app. Reward points are computed from the spends the
 * ledger holds rather than tracked as a balance, because a stored points balance
 * would be a second number nothing reconciles — and points are exactly the kind of
 * figure an issuer silently adjusts.
 */
export class ViewCard implements UseCase<CardDetailInput, CardDetail> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly journal: TransactionRepository,
    private readonly balances: BalanceSource,
    private readonly cardTerms: CardTermsRepository,
  ) {}

  async execute(input: CardDetailInput): Promise<Result<CardDetail, AppError>> {
    const accounts = await this.accounts.list(input.userId, { includeClosed: true });
    const account = accounts.find((candidate) => candidate.id.equals(input.accountId));
    if (!account) return Err(new NotFoundError("Card", input.accountId.value));

    const terms =
      (await this.cardTerms.findFor(input.userId, input.accountId)) ??
      CreditCard.defaultTerms(account.currency);
    const card = CreditCard.classify(account, terms);
    if (!card) {
      return Err(new ValidationError(`${account.displayName} is not a credit card.`));
    }

    const cycles = card.recentCycles(input.asOf, Count(input.cycles ?? 6));
    const statements = await Promise.all(
      cycles.map((cycle) =>
        buildCardStatement({
          card,
          cycle,
          userId: input.userId,
          accounts,
          journal: this.journal,
          balances: this.balances,
        }),
      ),
    );

    const owed = await card.valueOn(input.asOf, this.balances);
    const earned = statements.reduce(
      (total, statement) => total.plus(card.pointsFor(statement.spends)),
      Quantity.ZERO,
    );

    return Ok({
      card,
      owed,
      available: card.availableCredit(owed),
      utilisation: card.utilisation(owed),
      currentCycle: card.cycleFor(input.asOf),
      statements,
      points: new RewardPointBalance(earned),
    });
  }
}

/**
 * Builds one statement from the postings on the card account.
 *
 * The mapping from a posting to a movement kind is the part with an opinion:
 *
 *   - a **credit** on the card increases the debt, so it is a `SPEND` — or a
 *     `CHARGE` when the transaction is one (a fee, interest), because rolling a
 *     ₹590 late fee into "spent on food" is a wrong budget nobody can see;
 *   - a **debit** reduces it, and is a `PAYMENT` when the other leg is an account
 *     the user owns and a `REFUND` when it is a category. That distinction cannot
 *     be read off the card's own leg, which is why the other leg is consulted.
 */
async function buildCardStatement(context: {
  card: CreditCard;
  cycle: BillingCycle;
  userId: UserId;
  accounts: readonly Account[];
  journal: TransactionRepository;
  balances: BalanceSource;
}): Promise<CardStatement> {
  const { card, cycle, userId, accounts, journal, balances } = context;
  const byId = new Map(accounts.map((account) => [account.id.value, account]));

  const [opening, page] = await Promise.all([
    balances.balanceOf(userId, card.id, cycle.from.plusDays(-1)),
    journal.find(userId, { accountIds: [card.id], range: cycle.range, limit: Count(5000) }),
  ]);

  const movements: CardMovement[] = [];
  for (const txn of page.transactions) {
    for (const posting of txn.postings()) {
      if (!posting.accountId.equals(card.id)) continue;

      const otherLeg = txn
        .postings()
        .find((candidate) => !candidate.accountId.equals(card.id));
      const otherAccount = otherLeg ? byId.get(otherLeg.accountId.value) : undefined;

      const kind: CardMovement["kind"] = posting.isDebit
        ? otherAccount?.type.isIncomeStatement
          ? "REFUND"
          : "PAYMENT"
        : txn.kind === "FEE" || txn.kind === "INTEREST" || txn.kind === "OPENING_BALANCE"
          ? "CHARGE"
          : "SPEND";

      movements.push({
        on: txn.txnDate,
        amount: posting.amount,
        kind,
        description: txn.description,
      });
    }
  }

  return card.statementFor(cycle, opening, movements);
}

export interface PayCardInput {
  userId: UserId;
  fromAccountId: AccountId;
  cardAccountId: AccountId;
  amount: Money;
  postedOn: CalendarDate;
  narration?: string;
}

/**
 * Pays a card bill.
 *
 * A `Transfer`, never an expense — the plan's done-when, and it falls out of
 * {@link RecordAccountTransfer} rather than being enforced here: both sides are
 * balance-sheet accounts, so `RecordTransaction` builds a `Transfer`, which by
 * construction carries no budget category (L12). The spending was already
 * recorded when the card was used; counting the payment as spending too would
 * double every rupee that goes through a card.
 */
export class PayCard implements UseCase<PayCardInput, { transactionId: string }> {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly transfer: RecordAccountTransfer,
  ) {}

  async execute(input: PayCardInput): Promise<Result<{ transactionId: string }, AppError>> {
    const card = await this.accounts.findById(input.userId, input.cardAccountId);
    if (!card) return Err(new NotFoundError("Card", input.cardAccountId.value));
    if (card.subtype !== "CREDIT_CARD") {
      return Err(new ValidationError(`${card.displayName} is not a credit card.`));
    }

    return this.transfer.execute({
      userId: input.userId,
      fromAccountId: input.fromAccountId,
      toAccountId: input.cardAccountId,
      amount: input.amount,
      postedOn: input.postedOn,
      narration: input.narration?.trim() || `Payment to ${card.displayName}`,
    });
  }
}

/**
 * Posts the interest and fees a cycle earned, as `Charge` transactions.
 *
 * Interest is computed from the daily balances the ledger already implies, so the
 * figure is reproducible from the postings rather than taken from the issuer's
 * statement on trust — which is what makes "the issuer billed something else" a
 * question the app can answer instead of a discrepancy it inherits.
 *
 * Each charge is booked to an expense account (`Expenses:Fees:Interest`,
 * `Expenses:Fees:Bank`) *from* the card, so it increases the debt and appears as a
 * cost. Interest on a card is genuinely an expense; a payment is not.
 */
export interface AccrueCardChargesInput {
  userId: UserId;
  cardAccountId: AccountId;
  /** The cycle to charge for — normally the one that has just closed. */
  statementDate: CalendarDate;
  /** Set when the cardholder missed the minimum due, so the late fee applies. */
  lateFeeApplies?: boolean;
  /** Set on the anniversary, so the annual fee applies. */
  annualFeeApplies?: boolean;
}

export interface AccrueCardChargesOutput {
  interest: Money;
  fees: Money;
  gst: Money;
  transactionIds: readonly string[];
}

export class AccrueCardCharges
  implements UseCase<AccrueCardChargesInput, AccrueCardChargesOutput>
{
  constructor(
    private readonly accounts: AccountRepository,
    private readonly journal: TransactionRepository,
    private readonly balances: BalanceSource,
    private readonly cardTerms: CardTermsRepository,
    private readonly record: RecordTransaction,
  ) {}

  async execute(input: AccrueCardChargesInput): Promise<Result<AccrueCardChargesOutput, AppError>> {
    const accounts = await this.accounts.list(input.userId, { includeClosed: false });
    const account = accounts.find((candidate) => candidate.id.equals(input.cardAccountId));
    if (!account) return Err(new NotFoundError("Card", input.cardAccountId.value));

    const terms =
      (await this.cardTerms.findFor(input.userId, input.cardAccountId)) ??
      CreditCard.defaultTerms(account.currency);
    const card = CreditCard.classify(account, terms);
    if (!card) return Err(new ValidationError(`${account.displayName} is not a credit card.`));

    const cycle = card.cycleFor(input.statementDate);
    const previous = terms.cycle.cycleContaining(cycle.from.plusDays(-1));

    // Interest is charged only on the previous *statement* left unpaid at its due
    // date. The raw balance on the due date also holds this cycle's new spending,
    // which is inside its interest-free period, so reading it charged interest to
    // a cardholder who had paid the statement in full.
    const statementBalance = await this.balances.balanceOf(input.userId, card.id, previous.through);
    let paidByDue = Money.zero(account.currency);
    if (previous.through.isBefore(previous.dueOn)) {
      const grace = await this.journal.find(input.userId, {
        accountIds: [card.id],
        range: DateRange.of(previous.through.plusDays(1), previous.dueOn),
        limit: Count(5000),
      });
      for (const txn of grace.transactions) {
        for (const posting of txn.postings()) {
          if (posting.accountId.equals(card.id) && posting.isDebit) paidByDue = paidByDue.plus(posting.amount);
        }
      }
    }
    const carried = statementBalance.minus(paidByDue);
    const dailyBalances: { on: CalendarDate; owed: Money }[] = [];
    if (carried.isPositive) {
      for (let cursor = previous.dueOn; cursor.isOnOrBefore(cycle.through); cursor = cursor.plusDays(1)) {
        dailyBalances.push({
          on: cursor,
          owed: await this.balances.balanceOf(input.userId, card.id, cursor),
        });
      }
    }

    const finance = card.financeChargeFor({ dailyBalances });
    const interestAccount = accounts.find(
      (candidate) => candidate.code.toString() === "Expenses:Fees:Interest",
    );
    const feeAccount = accounts.find(
      (candidate) => candidate.code.toString() === "Expenses:Fees:Bank",
    );
    if (!interestAccount || !feeAccount) {
      return Err(
        new NotFoundError("System fee accounts — seed the chart of accounts first"),
      );
    }

    const transactionIds: string[] = [];
    let fees = Money.zero(account.currency);
    let gst = finance.gstOnInterest;
    // A refused posting used to vanish and the caller was told the charge was
    // booked; the first refusal is now returned.
    let refused: AppError | undefined;

    const post = async (amount: Money, to: Account, narration: string) => {
      if (!amount.isPositive) return;
      const result = await this.record.execute({
        userId: input.userId,
        fromAccountId: card.id,
        toAccountId: to.id,
        amount,
        postedOn: input.statementDate,
        narration,
        chargeDeductibility: "NOT_DEDUCTIBLE",
      });
      if (result.ok) transactionIds.push(result.value.transactionId.value);
      else refused ??= result.error;
    };

    await post(finance.interest, interestAccount, `Finance charge — ${cycle.label}`);
    await post(finance.gstOnInterest, feeAccount, `GST on finance charge — ${cycle.label}`);

    if (input.lateFeeApplies) {
      const fee = terms.lateFee;
      const feeGst = terms.gstOnCharges.applyTo(fee);
      fees = fees.plus(fee);
      gst = gst.plus(feeGst);
      await post(fee, feeAccount, `Late payment fee — ${cycle.label}`);
      await post(feeGst, feeAccount, `GST on late payment fee — ${cycle.label}`);
    }
    if (input.annualFeeApplies) {
      const fee = terms.annualFee;
      const feeGst = terms.gstOnCharges.applyTo(fee);
      fees = fees.plus(fee);
      gst = gst.plus(feeGst);
      await post(fee, feeAccount, `Annual fee — ${cycle.label}`);
      await post(feeGst, feeAccount, `GST on annual fee — ${cycle.label}`);
    }

    if (refused) return Err(refused);
    return Ok({ interest: finance.interest, fees, gst, transactionIds });
  }
}

/* ═══ AccountCoverageGaps ═════════════════════════════════════════════ */

/** The fingerprint `PostImportBatch` gives the opening balance it books for a batch. */
export function importOpeningFingerprint(batchId: string): string {
  return `import-opening:${batchId}`;
}

/** One live bank-statement batch, checked against the ledger it lands in. */
export interface StatementCoverage {
  readonly batchId: string;
  /** The first date the statement covers. */
  readonly resumesOn: CalendarDate;
  /** What the statement says it inherited the day before `resumesOn`. */
  readonly impliedOpening: Money;
  /** The ledger on the day before `resumesOn`, everything included. */
  readonly ledgerBalance: Money;
  /** The same figure without this batch's own booked opening entry. */
  readonly ledgerBeforeOwnOpening: Money;
  /** Newest posting before `resumesOn` other than this batch's own opening. */
  readonly coveredTo: CalendarDate | null;
  /** `null` when the statement starts where the ledger left off. */
  readonly gap: CoverageGap | null;
  /**
   * The account had no history before this statement except the opening this
   * batch booked for itself — DESIGN.md §9a's "first statement" line.
   */
  readonly isFirstStatement: boolean;
}

export interface AccountCoverageGapsOutput {
  /** Every checkable statement, oldest first. */
  readonly statements: readonly StatementCoverage[];
  /** The gaps among them, oldest first. */
  readonly gaps: readonly CoverageGap[];
  /** Where history starts, when the oldest statement is the account's first. */
  readonly firstStatementOn: CalendarDate | null;
}

const COVERAGE_BATCH_DEPTH = Count(200);
const COVERAGE_EPOCH = CalendarDate.of(1900, 1, 1);

/**
 * Every coverage gap on one account (task 0.4.b, DESIGN.md §9a).
 *
 * Each live bank-statement batch is checked: the opening its first running-balance
 * row implies, against what the ledger holds the day before. A batch with no
 * running balance yields nothing — that is a format, not evidence.
 *
 * The batch's own opening entry (booked by {@link PostImportBatch} on an empty
 * account) is left out when deciding whether there was earlier history: with it
 * the ledger matches and the statement looks like any other; without it, an
 * account whose only prior entry is that opening is a new account, and the
 * account page says so instead of saying nothing. Read-only; nothing is posted.
 */
export class AccountCoverageGaps
  implements Query<{ userId: UserId; accountId: AccountId }, AccountCoverageGapsOutput>
{
  constructor(
    private readonly accounts: AccountRepository,
    private readonly imports: ImportRepository,
    private readonly journal: TransactionRepository,
    private readonly balances: BalanceSource,
  ) {}

  async execute(input: { userId: UserId; accountId: AccountId }): Promise<AccountCoverageGapsOutput> {
    const account = await this.accounts.findById(input.userId, input.accountId);
    if (!account) return { statements: [], gaps: [], firstStatementOn: null };

    const batches = (await this.imports.listBatches(input.userId, COVERAGE_BATCH_DEPTH)).filter(
      (batch) =>
        batch.kind === "BANK_STATEMENT" &&
        batch.accountId?.equals(account.id) &&
        batch.status !== "UNDONE" &&
        batch.status !== "FAILED",
    );

    const checked = await Promise.all(batches.map((batch) => this.check(input.userId, account, batch)));
    const statements = checked
      .filter((statement): statement is StatementCoverage => statement !== null)
      .sort((a, b) => a.resumesOn.compareTo(b.resumesOn) || (a.batchId < b.batchId ? -1 : 1));

    return {
      statements,
      gaps: statements.flatMap((statement) => (statement.gap ? [statement.gap] : [])),
      firstStatementOn: statements.find((statement) => statement.isFirstStatement)?.resumesOn ?? null,
    };
  }

  private async check(
    userId: UserId,
    account: Account,
    batch: ImportBatchRecord,
  ): Promise<StatementCoverage | null> {
    const rows = [...(await this.imports.listRows(userId, batch.id))].sort(
      (a, b) => a.date.compareTo(b.date) || a.rowIndex - b.rowIndex,
    );
    if (rows.length === 0) return null;
    const implied = impliedOpeningBalance(rows);
    if (!implied) return null;

    const resumesOn = rows[0].date;
    const dayBefore = resumesOn.plusDays(-1);
    const searchable = dayBefore.compareTo(COVERAGE_EPOCH) >= 0;
    const [ledgerBalance, earlier, own] = await Promise.all([
      this.balances.balanceOf(userId, account.id, dayBefore),
      // Two, not one: at most one of them is this batch's own opening.
      searchable
        ? this.journal.find(userId, { accountIds: [account.id], range: DateRange.of(COVERAGE_EPOCH, dayBefore), limit: Count(2) })
        : null,
      searchable
        ? this.journal.find(userId, { accountIds: [account.id], importBatchId: batch.id, range: DateRange.of(dayBefore, dayBefore) })
        : null,
    ]);

    const fingerprint = importOpeningFingerprint(batch.id);
    const opening = own?.transactions.find((txn) => txn.context.fingerprint === fingerprint) ?? null;
    const ownEffect = opening ? signedEffectOn(opening, account) : Money.zero(ledgerBalance.currency);
    const ledgerBeforeOwnOpening = ledgerBalance.minus(ownEffect);
    const coveredTo =
      earlier?.transactions.find((txn) => !opening || !txn.id.equals(opening.id))?.txnDate ?? null;

    const gap = coverageGap({ coveredTo, resumesOn, ledgerBalance, impliedOpening: implied });
    return {
      batchId: batch.id,
      resumesOn,
      impliedOpening: implied,
      ledgerBalance,
      ledgerBeforeOwnOpening,
      coveredTo,
      gap,
      // A mismatch still gets the full notice (§9a "known hole"); only an account
      // whose ledger was empty before this statement's own opening is "new".
      isFirstStatement: gap === null && coveredTo === null && ledgerBeforeOwnOpening.isZero,
    };
  }
}

/** What a transaction did to one account's balance, in that account's own sign. */
function signedEffectOn(txn: Transaction, account: Account): Money {
  const increasesOnDebit = account.type.normalBalance === "DEBIT";
  return txn
    .postings()
    .filter((posting) => posting.accountId.equals(account.id))
    .reduce(
      (sum, posting) => sum.plus(posting.isDebit === increasesOnDebit ? posting.amount : posting.amount.negated()),
      Money.zero(account.currency),
    );
}

/* ═══ Re-exports for the UI layer ═════════════════════════════════════ */

export type { LiquidPosition, MovementIntent, ReconciliationReport, StagedRow };
export { AccountCode };

/* ═══ CheckAccountHealth ══════════════════════════════════════════════ */

export interface AccountHealthOutput {
  readonly health: AccountHealth | null;
  /** File names of every import the report mentions, by batch id. */
  readonly imports: readonly { readonly batchId: string; readonly fileName: string }[];
  /** For the first off month: what the app can fix itself and what is left (12e). */
  readonly explanation: MismatchExplanation | null;
}

interface AccountEvidence {
  readonly account: Account;
  readonly batches: readonly ImportBatchRecord[];
  readonly printed: readonly PrintedRow[];
  readonly ledger: readonly LedgerMovement[];
}

/**
 * Everything the health check reads: the account's live bank-statement imports
 * (their printed rows) and every live ledger movement on the account.
 */
class AccountEvidenceLoader {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly imports: ImportRepository,
    private readonly movements: AccountMovementSource,
  ) {}

  async load(userId: UserId, accountId: AccountId): Promise<AccountEvidence | null> {
    const account = await this.accounts.findById(userId, accountId);
    if (!account) return null;

    const batches = (await this.imports.listBatches(userId, COVERAGE_BATCH_DEPTH)).filter(
      (batch) =>
        batch.kind === "BANK_STATEMENT" &&
        batch.accountId?.equals(account.id) &&
        batch.status !== "UNDONE" &&
        batch.status !== "FAILED",
    );

    const [rowSets, ledger] = await Promise.all([
      Promise.all(batches.map((batch) => this.imports.listRows(userId, batch.id))),
      this.movements.movementsOf(userId, account.id),
    ]);
    const printed: PrintedRow[] = rowSets.flat().map((row) => ({
      batchId: row.batchId,
      rowIndex: row.rowIndex,
      date: row.date,
      amount: row.amount.abs(),
      direction: row.direction,
      balanceAfter: row.balanceAfter,
      description: row.description,
      rowId: row.id,
    }));
    return { account, batches, printed, ledger };
  }

  /** Health as the user sees it: adjustments count, so an adjusted month matches. */
  static shown(evidence: AccountEvidence): AccountHealth {
    return checkAccountHealth({ currency: evidence.account.currency, printed: evidence.printed, ledger: evidence.ledger });
  }

  /** Health without adjustments — what every adjustment is measured against. */
  static raw(evidence: AccountEvidence): AccountHealth {
    return checkAccountHealth({
      currency: evidence.account.currency,
      printed: evidence.printed,
      ledger: withoutAdjustments(evidence.ledger),
    });
  }
}

/**
 * The account health check (statement-import-enterprise.md, amendment
 * 2026-12-12d): compares the ledger with every balance the bank printed on the
 * account's live statement imports and names the first month that went wrong.
 * Read-only — nothing is posted, removed or re-matched.
 */
export class CheckAccountHealth
  implements Query<{ userId: UserId; accountId: AccountId }, AccountHealthOutput>
{
  private readonly loader: AccountEvidenceLoader;

  constructor(accounts: AccountRepository, imports: ImportRepository, movements: AccountMovementSource) {
    this.loader = new AccountEvidenceLoader(accounts, imports, movements);
  }

  async execute(input: { userId: UserId; accountId: AccountId }): Promise<AccountHealthOutput> {
    const evidence = await this.loader.load(input.userId, input.accountId);
    if (!evidence) return { health: null, imports: [], explanation: null };
    const health = AccountEvidenceLoader.shown(evidence);
    return {
      health,
      imports: evidence.batches.map((batch) => ({ batchId: batch.id, fileName: batch.fileName })),
      explanation: health.firstOffMonth ? explainMismatch(health.firstOffMonth, health.suspects) : null,
    };
  }
}

/* ═══ Mismatch resolution (amendment 2026-12-12e) ═════════════════════ */

/** Every fix is one audited request: its id is the undo handle. */
export interface MismatchFixOutput {
  readonly requestId: string;
  /** How many stored balance adjustments the fix re-sized or removed. */
  readonly adjustmentsChanged: number;
}

/**
 * Re-sizes every balance adjustment on an account to what its month still
 * needs — bank change − app change, with adjustments left out — and removes one
 * that needs ₹0. Run after every import, undo and fix, so an adjustment never
 * outlives the problem it stood in for and is never counted twice.
 * Idempotent: a second run finds nothing to change.
 */
export class RecomputeBalanceAdjustments
  implements UseCase<{ userId: UserId; accountId: AccountId; requestId?: string }, { changed: number }>
{
  private readonly loader: AccountEvidenceLoader;

  constructor(
    private readonly accounts: AccountRepository,
    imports: ImportRepository,
    movements: AccountMovementSource,
    private readonly journal: TransactionRepository,
    private readonly clock: Clock,
  ) {
    this.loader = new AccountEvidenceLoader(accounts, imports, movements);
  }

  async execute(input: {
    userId: UserId;
    accountId: AccountId;
    requestId?: string;
  }): Promise<Result<{ changed: number }, AppError>> {
    const evidence = await this.loader.load(input.userId, input.accountId);
    if (!evidence) return Err(new NotFoundError("Account", input.accountId.value));
    const stored = adjustmentsOf(evidence.ledger);
    if (stored.length === 0) return Ok({ changed: 0 });

    const changes = planAdjustments(AccountEvidenceLoader.raw(evidence), stored, evidence.account.currency);
    if (changes.length === 0) return Ok({ changed: 0 });

    const equity = await balanceAdjustmentAccount(this.accounts, input.userId);
    const requestId = input.requestId ?? newUuid();
    const at = this.clock.now();
    await this.journal.softDeleteMany(
      input.userId,
      changes.map((change) => TransactionId.from(change.transactionId)),
      at,
      { requestId },
    );
    const replacements = changes
      .filter((change) => !change.to.isZero)
      .map((change) =>
        buildBalanceAdjustment({
          userId: input.userId,
          account: evidence.account,
          equity,
          month: change.month,
          batchId: change.batchId,
          amount: change.to,
          today: CalendarDate.parse(this.clock.today()),
        }),
      );
    if (replacements.length > 0) await this.journal.saveBatch(input.userId, replacements, at, { requestId });
    return Ok({ changed: changes.length });
  }
}

/**
 * Removes one extra copy of a row the bank printed fewer times. The server
 * re-checks that the transaction really is a doubled row in the account's first
 * off month — the form's word is not taken for it.
 */
export class RemoveExtraCopy
  implements UseCase<{ userId: UserId; accountId: AccountId; transactionId: string }, MismatchFixOutput>
{
  private readonly loader: AccountEvidenceLoader;

  constructor(
    accounts: AccountRepository,
    imports: ImportRepository,
    movements: AccountMovementSource,
    private readonly journal: TransactionRepository,
    private readonly recompute: RecomputeBalanceAdjustments,
    private readonly clock: Clock,
    private readonly ownership = new TransactionSourceOwnershipPolicy(),
  ) {
    this.loader = new AccountEvidenceLoader(accounts, imports, movements);
  }

  async execute(input: {
    userId: UserId;
    accountId: AccountId;
    transactionId: string;
  }): Promise<Result<MismatchFixOutput, AppError>> {
    // A synced Wallet row is never removed here (RULES §11.5): remove the other copy.
    const externalIds = await this.journal.externalIdsOf(input.userId, [TransactionId.from(input.transactionId)]);
    if (this.ownership.isSourceOwned(externalIds.get(input.transactionId))) {
      return Err(new SourceOwnedTransactionError([input.transactionId]));
    }
    const evidence = await this.loader.load(input.userId, input.accountId);
    if (!evidence) return Err(new NotFoundError("Account", input.accountId.value));
    const health = AccountEvidenceLoader.shown(evidence);
    const doubled = health.suspects.find(
      (suspect) => suspect.reason === "DOUBLED" && suspect.transactionIds.includes(input.transactionId),
    );
    if (!doubled) {
      return Err(new ValidationError("That row is no longer an extra copy. Refresh the page and look again."));
    }
    const requestId = newUuid();
    try {
      await this.journal.softDeleteMany(input.userId, [TransactionId.from(input.transactionId)], this.clock.now(), {
        requestId,
      });
    } catch (error) {
      if (error instanceof TombstoneRefusedError) return Err(error);
      throw error;
    }
    const healed = await this.recompute.execute({ userId: input.userId, accountId: input.accountId, requestId });
    return Ok({ requestId, adjustmentsChanged: healed.ok ? healed.value.changed : 0 });
  }
}

/**
 * Adds a bank row the app is missing, from the statement row already stored —
 * no typing. Posted as part of that statement's import (so undoing the import
 * takes it too), against the row's chosen category or the uncategorised
 * account, with a fingerprint unique to the stored row so it cannot be added twice.
 */
export class AddRowFromStatement
  implements UseCase<{ userId: UserId; accountId: AccountId; rowId: string }, MismatchFixOutput & { transactionId: string }>
{
  private readonly loader: AccountEvidenceLoader;

  constructor(
    private readonly accounts: AccountRepository,
    private readonly imports: ImportRepository,
    movements: AccountMovementSource,
    private readonly journal: TransactionRepository,
    private readonly recompute: RecomputeBalanceAdjustments,
    private readonly clock: Clock,
  ) {
    this.loader = new AccountEvidenceLoader(accounts, imports, movements);
  }

  async execute(input: {
    userId: UserId;
    accountId: AccountId;
    rowId: string;
  }): Promise<Result<MismatchFixOutput & { transactionId: string }, AppError>> {
    const evidence = await this.loader.load(input.userId, input.accountId);
    if (!evidence) return Err(new NotFoundError("Account", input.accountId.value));
    const health = AccountEvidenceLoader.shown(evidence);
    const missing = health.suspects.find(
      (suspect) => suspect.reason === "MISSING" && suspect.statementRowIds.includes(input.rowId),
    );
    const printed = evidence.printed.find((row) => row.rowId === input.rowId);
    if (!missing || !printed) {
      return Err(new ValidationError("That statement row is no longer missing. Refresh the page and look again."));
    }
    const fingerprint = `statement-row:${input.rowId}`;
    if (await this.journal.existsWithFingerprint(input.userId, fingerprint)) {
      return Err(new ValidationError("That statement row has already been added."));
    }

    const staged = (await this.imports.listRows(input.userId, printed.batchId)).find((row) => row.id === input.rowId);
    if (!staged) return Err(new NotFoundError("Statement row", input.rowId));
    const counterId =
      staged.proposedAccountId ??
      (
        await this.accounts.findByCode(
          input.userId,
          AccountCode.parse(
            staged.direction === "DEBIT" ? SystemAccountCodes.uncategorizedExpense : SystemAccountCodes.uncategorizedIncome,
          ),
        )
      )?.id;
    const counter = counterId ? await this.accounts.findById(input.userId, counterId) : null;
    if (!counter) return Err(new NotFoundError("Category account for the row"));

    const from = staged.direction === "DEBIT" ? evidence.account : counter;
    const to = staged.direction === "DEBIT" ? counter : evidence.account;
    const built = RecordTransaction.build(
      from,
      to,
      {
        userId: input.userId,
        txnDate: staged.date,
        description: staged.description,
        source: accountRef(from),
        destination: accountRef(to),
        txnSource: "IMPORT",
        reference: staged.reference,
        importBatchId: staged.batchId,
        fingerprint,
      },
      { amount: staged.amount.abs(), categoryId: null },
      undefined,
    );
    if (!built.ok) return built;

    const requestId = newUuid();
    await this.journal.saveBatch(input.userId, [built.value], this.clock.now(), { requestId });
    const healed = await this.recompute.execute({ userId: input.userId, accountId: input.accountId, requestId });
    return Ok({
      requestId,
      transactionId: built.value.id.value,
      adjustmentsChanged: healed.ok ? healed.value.changed : 0,
    });
  }
}

/**
 * Adds the user-chosen balance adjustment for one month. Never automatic: only
 * this use case creates one, and only for a month that is off. The amount is
 * computed here from the ledger, never taken from the form; the month's first
 * import carries it, under the reserved fingerprint. A month that already has
 * one is re-sized instead of getting a second.
 */
export class SetBalanceAdjustment
  implements UseCase<{ userId: UserId; accountId: AccountId; month: string }, MismatchFixOutput & { amount: Money }>
{
  private readonly loader: AccountEvidenceLoader;

  constructor(
    private readonly accounts: AccountRepository,
    imports: ImportRepository,
    movements: AccountMovementSource,
    private readonly journal: TransactionRepository,
    private readonly recompute: RecomputeBalanceAdjustments,
    private readonly clock: Clock,
  ) {
    this.loader = new AccountEvidenceLoader(accounts, imports, movements);
  }

  async execute(input: {
    userId: UserId;
    accountId: AccountId;
    month: string;
  }): Promise<Result<MismatchFixOutput & { amount: Money }, AppError>> {
    const evidence = await this.loader.load(input.userId, input.accountId);
    if (!evidence) return Err(new NotFoundError("Account", input.accountId.value));
    if (!evidence.account.acceptsPostings) return Err(new AccountClosedError(evidence.account.displayName));

    const raw = AccountEvidenceLoader.raw(evidence);
    const rawMonth = raw.months.find((month) => month.month === input.month);
    const amount = adjustmentFor(rawMonth, evidence.account.currency);
    if (!rawMonth || amount.isZero) {
      return Err(new ValidationError("That month already matches your bank. Nothing to adjust."));
    }

    const requestId = newUuid();
    if (adjustmentsOf(evidence.ledger).some((entry) => entry.month === input.month)) {
      const healed = await this.recompute.execute({ userId: input.userId, accountId: input.accountId, requestId });
      if (!healed.ok) return healed;
      return Ok({ requestId, adjustmentsChanged: healed.value.changed, amount });
    }

    const batchId = rawMonth.batchIds[0];
    if (!batchId) return Err(new ValidationError("No statement import covers that month."));
    const equity = await balanceAdjustmentAccount(this.accounts, input.userId);
    const txn = buildBalanceAdjustment({
      userId: input.userId,
      account: evidence.account,
      equity,
      month: input.month,
      batchId,
      amount,
      today: CalendarDate.parse(this.clock.today()),
    });
    await this.journal.saveBatch(input.userId, [txn], this.clock.now(), { requestId });
    return Ok({ requestId, adjustmentsChanged: 0, amount });
  }
}

/** Takes a balance adjustment out (the user's own undo of their choice). */
export class RemoveBalanceAdjustment
  implements UseCase<{ userId: UserId; accountId: AccountId; transactionId: string }, MismatchFixOutput>
{
  constructor(
    private readonly movements: AccountMovementSource,
    private readonly journal: TransactionRepository,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    userId: UserId;
    accountId: AccountId;
    transactionId: string;
  }): Promise<Result<MismatchFixOutput, AppError>> {
    const ledger = await this.movements.movementsOf(input.userId, input.accountId);
    if (!adjustmentsOf(ledger).some((entry) => entry.transactionId === input.transactionId)) {
      return Err(new ValidationError("That balance adjustment is already gone."));
    }
    const requestId = newUuid();
    await this.journal.softDeleteMany(input.userId, [TransactionId.from(input.transactionId)], this.clock.now(), {
      requestId,
    });
    return Ok({ requestId, adjustmentsChanged: 0 });
  }
}

/**
 * Undoes one fix by its request id (tombstone/restore, never a reversal), then
 * re-sizes adjustments. A request id from another user finds nothing.
 */
const MISMATCH_FIX_TOUCHED_WALLET =
  "This fix touched a record synced from Wallet. Synced records are locked in Kosh, so the fix can't be undone here. Nothing was changed.";

export class UndoMismatchFix
  implements UseCase<{ userId: UserId; accountId: AccountId; requestId: string }, { restored: number; removed: number }>
{
  constructor(
    private readonly journal: TransactionRepository,
    private readonly recompute: RecomputeBalanceAdjustments,
    private readonly clock: Clock,
    private readonly ownership = new TransactionSourceOwnershipPolicy(),
  ) {}

  async execute(input: {
    userId: UserId;
    accountId: AccountId;
    requestId: string;
  }): Promise<Result<{ restored: number; removed: number }, AppError>> {
    // A fix that touched any Wallet row (live or removed) is never undone here (RULES §11.5).
    const entries = await this.journal.batch(input.userId, input.requestId);
    const externalIds = await this.journal.externalIdsOf(input.userId, entries.map((entry) => entry.transactionId));
    if ([...externalIds.values()].some((externalId) => this.ownership.isSourceOwned(externalId))) {
      return Err(new UndoRefusedError("SOURCE_OWNED", MISMATCH_FIX_TOUCHED_WALLET));
    }
    try {
      const inverted = await this.journal.invertBatch(input.userId, input.requestId, this.clock.now());
      await this.recompute.execute({ userId: input.userId, accountId: input.accountId, requestId: inverted.requestId });
      return Ok({ restored: inverted.restored.length, removed: inverted.tombstoned.length });
    } catch (error) {
      if (error instanceof UndoRefusedError) return Err(error);
      throw error;
    }
  }
}

/** `Equity:Adjustments`, opened on first use for a chart seeded before it existed. */
async function balanceAdjustmentAccount(accounts: AccountRepository, userId: UserId): Promise<Account> {
  const code = AccountCode.parse(SystemAccountCodes.balanceAdjustments);
  const found = await accounts.findByCode(userId, code);
  if (found) return found;
  const parent = await accounts.findByCode(userId, AccountCode.parse("Equity"));
  const opened = Account.open({
    userId,
    code,
    name: "Balance Adjustments",
    type: AccountType.EQUITY,
    subtype: "ADJUSTMENT",
    parentId: parent?.id ?? null,
    isSystem: true,
  });
  await accounts.saveMany([opened]);
  return opened;
}

function buildBalanceAdjustment(input: {
  userId: UserId;
  account: Account;
  equity: Account;
  month: string;
  batchId: string;
  amount: Money;
  today: CalendarDate;
}): BalanceAdjustment {
  // Dated the month's last day — or today, while that month is still running,
  // so today's balance already includes it.
  const last = lastDayOfMonth(input.month);
  const txnDate = last.isAfter(input.today) ? input.today : last;
  return BalanceAdjustment.record(
    {
      userId: input.userId,
      txnDate,
      description: `Balance adjustment — not a bank transaction (${input.month})`,
      source: accountRef(input.equity),
      destination: accountRef(input.account),
      txnSource: "IMPORT",
      importBatchId: input.batchId,
      fingerprint: balanceAdjustmentFingerprint(input.batchId, input.month),
      today: input.today,
    },
    { amount: input.amount, account: accountRef(input.account) },
  );
}

/* ═══ PostPullSource ══════════════════════════════════════════════════ */

export interface PostPullSourceOutput {
  removed: number;
  /** Transactions the source asked to remove that the ledger refused (e.g. reconciled, L10). */
  refused: number;
  posted: number;
  parked: number;
  uncategorised: number;
  /** "Looks familiar" rows held for review, e.g. already present from a statement import. */
  held: number;
  problems: string[];
  /**
   * The subset of `problems` (same text) that only the owner can resolve: a
   * refused removal, the held replacement run, a missing category, a refused
   * "add all". Everything else in `problems` may be transient. Structured so a
   * caller never classifies by message text (wallet-sync-partial-retry D2).
   */
  needsUser: string[];
}

/**
 * The shared pipeline for a pulled source (Wallet), so it has no posting path
 * of its own:
 *
 *   1. A mutable source's removals go through `softDeleteMany` — the audited
 *      `TransactionRemoved` path, postings tombstoned with it. A refused removal
 *      (reconciled leg) keeps the old transaction and drops its re-post, so an
 *      edit never produces two live copies.
 *   2. Each account's rows are staged by {@link StageStatementImport} (dedup by
 *      fingerprint and matcher, keyword categorisation) and posted by
 *      {@link PostAllRows} (transit parking, Uncategorised fallback), exactly as
 *      an uploaded statement is.
 */
export class PostPullSource {
  constructor(
    private readonly journal: TransactionRepository,
    private readonly stage: StageStatementImport,
    private readonly postAll: PostAllRows,
    private readonly clock: Clock,
  ) {}

  async execute(userId: UserId, run: PullSourceRun): Promise<Result<PostPullSourceOutput, AppError>> {
    const out: PostPullSourceOutput = {
      removed: 0, refused: 0, posted: 0, parked: 0, uncategorised: 0, held: 0, problems: [], needsUser: [],
    };
    const needsUser = (message: string) => {
      out.problems.push(message);
      out.needsUser.push(message);
    };
    if (!run.capabilities.mutable && run.remove.length > 0) {
      return Err(new ValidationError("Only a mutable source may remove what it posted."));
    }
    const prefix = run.capabilities.externalIdPrefix;
    const foreign = run.remove.filter((entry) => !entry.externalId.startsWith(prefix));
    if (foreign.length > 0) {
      return Err(new ValidationError("A source may only remove transactions it posted."));
    }

    const blocked = new Set<string>();
    let pending = run.remove;
    for (let attempt = 0; pending.length > 0 && attempt < 3; attempt += 1) {
      try {
        const done = await this.journal.softDeleteMany(
          userId,
          pending.map((entry) => TransactionId.from(entry.transactionId)),
          this.clock.now(),
        );
        out.removed += done.count;
        pending = [];
      } catch (error) {
        if (!(error instanceof TombstoneRefusedError)) throw error;
        const refused = new Set(error.transactionIds);
        for (const entry of pending) {
          if (refused.has(entry.transactionId)) {
            blocked.add(entry.externalId);
            out.refused += 1;
            needsUser(`${error.message} (${entry.externalId})`);
          }
        }
        pending = pending.filter((entry) => !refused.has(entry.transactionId));
      }
    }

    // A transfer can change its external ID when its previously unmapped mirror is linked.
    // Refusing any old removal must suppress the entire replacement run, including new keys.
    if (out.refused > 0 || pending.length > 0) {
      needsUser("New source entries were held because an earlier entry could not be removed. Resolve it before syncing again.");
      out.held += run.batches.reduce((sum, batch) => sum + batch.statement.rows.length, 0);
      return Ok(out);
    }
    for (const batch of run.batches) {
      const incoming = batch.statement.rows.filter((row) => !row.externalId || !blocked.has(row.externalId));
      if (incoming.length === 0) continue;
      /*
       * Idempotent re-run (import-batch-reconciliation D0). A row that failed to
       * post, or is held as "looks familiar", has no live ledger entry, so the
       * source plans it again on every run. Rather than stage a fresh batch with
       * a second copy each time, the newest open batch for this account is
       * reused: rows it already holds unchanged are dropped, a changed entry
       * replaces its unposted older copy, and only new rows are appended.
       */
      const state = await this.stage.pullStagingState(
        userId,
        batch.accountId,
        `pull:${prefix}:`,
        incoming.flatMap((row) => (row.externalId ? [row.externalId] : [])),
      );
      const plan = PostPullSource.planAppend(batch.accountId, state.staged, incoming, state.open?.maxRowIndex ?? -1);
      let batchId: string;
      if (plan.rows.length === 0 && plan.supersede.length === 0) {
        // Nothing new: retry the open batch's waiting rows, if there is one.
        if (!state.open) continue;
        batchId = state.open.batchId;
      } else {
        const staged = await this.stage.execute({
          userId,
          accountId: batch.accountId,
          fileName: batch.label,
          fileHash: `pull:${prefix}:${newUuid()}`,
          statement: { rows: plan.rows, problems: batch.statement.problems },
          allowReimport: true,
          mutableSource: run.capabilities.mutable ? { externalIdPrefix: prefix } : undefined,
          appendTo: state.open ? { batchId: state.open.batchId } : undefined,
          supersedeRowIds: plan.supersede,
        });
        if (!staged.ok) {
          out.problems.push(`${batch.label}: ${staged.error.message}`);
          continue;
        }
        batchId = staged.value.batchId;
      }
      try {
        const posted = await this.postAll.execute({ userId, batchId, decision: "CONFIRM" });
        if (!posted.ok) {
          // A validation refusal (e.g. a broken running balance) will refuse again until the owner acts.
          if (posted.error instanceof ValidationError) needsUser(`${batch.label}: ${posted.error.message}`);
          else out.problems.push(`${batch.label}: ${posted.error.message}`);
          continue;
        }
        out.posted += posted.value.posted;
        out.parked += posted.value.parked;
        out.uncategorised += posted.value.uncategorised;
        out.held += posted.value.held;
        for (const problem of posted.value.problems) {
          const message = `${batch.label}: ${problem.reason}`;
          if (problem.needsUser) needsUser(message);
          else out.problems.push(message);
        }
      } catch (error) {
        out.problems.push(`${batch.label}: ${error instanceof Error ? error.message : "posting failed"}`);
      }
    }
    return Ok(out);
  }

  /**
   * Which incoming rows a re-run appends to an open pull batch (D0).
   *
   * Keyed by the source's `externalId`. A held copy that is still waiting
   * (anything but a row already posted) with the same fingerprint means "already
   * staged": dropped. A waiting copy with a different fingerprint is an entry
   * the source edited: the old copy is superseded and the new one appended. A
   * copy that was posted (its transaction since removed by the source) does not
   * block a re-post. Appended rows get row indexes after the batch's last, so
   * the batch's `(batch_id, row_index)` uniqueness holds (a new batch starts
   * at 0, `maxRowIndex` -1). `held` is every live staged row for these ids, in
   * any of the source's batches, so a COMPLETED batch still holding a
   * "looks familiar" row also stops a second copy.
   */
  static planAppend(
    accountId: AccountId,
    held: readonly StagedRow[],
    incoming: readonly StatementMovement[],
    maxRowIndex: number,
  ): { rows: StatementMovement[]; supersede: string[] } {
    const fingerprint = (row: Pick<StatementMovement, "date" | "amount" | "direction" | "description" | "occurrence">) =>
      fingerprintOf({ accountId, date: row.date, amount: row.amount, direction: row.direction, description: row.description, occurrence: row.occurrence });
    const waiting = new Map<string, StagedRow[]>();
    for (const row of held) {
      if (!row.externalId) continue;
      const posted = row.status === "CONFIRMED" && row.matchedTransactionId !== null;
      if (posted) continue;
      if (row.status === "REJECTED" && row.rejectedReason === SUPERSEDED_REASON) continue;
      waiting.set(row.externalId, [...(waiting.get(row.externalId) ?? []), row]);
    }
    let next = maxRowIndex + 1;
    const rows: StatementMovement[] = [];
    const supersede: string[] = [];
    for (const row of incoming) {
      const copies = row.externalId ? waiting.get(row.externalId) ?? [] : [];
      if (copies.length > 0) {
        const print = fingerprint(row);
        if (copies.some((copy) => fingerprint(copy) === print)) continue;
        // A copy the user rejected stays rejected; only unposted waiting copies are replaced.
        supersede.push(...copies.filter((copy) => copy.status !== "REJECTED").map((copy) => copy.id));
      }
      rows.push({ ...row, rowIndex: Ordinal(next) });
      next += 1;
    }
    return { rows, supersede };
  }
}

/** Why an older unposted pull row was retired when the source re-sent it changed. */
export const SUPERSEDED_REASON = "Replaced by a newer version of this entry from the source.";

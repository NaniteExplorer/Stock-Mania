import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { after, connection } from "next/server";
import { Trash2, Undo2 } from "lucide-react";
import { AccountType, DEFAULT_CHART } from "@/domain/accounts";
import { isRecognisedDuplicate } from "@/domain/banking";
import { count } from "@/core/format";
import { Kpi, KpiStrip, Masthead, Page as PageShell, Panel } from "../../../../components/ui/page-shell";
import { Banner } from "../../../../components/ui/banner";
import { Button } from "../../../../components/ui/button";
import { formatMoney } from "@/ui/format";
import { checkBalanceContinuity } from "@/infra/statements";
import { ActionForm, SubmitButton } from "@/ui/action-form";
import { currentUserId, services } from "@/infra/container";
import {
  eraseUndoneBatchAction,
  postAllRowsAction,
  undoBatchAction,
} from "../actions";
import ReviewTable, { type AccountOption, type ReviewRow } from "./review-table";
import { batchSummary } from "./summary";

export const metadata: Metadata = { title: "Review import" };

/**
 * The review step — invariant I01 made visible.
 *
 * Every row on this page is staged, not posted. A row is `PARSED` (ready, with a
 * proposed category), `MATCHED` (we think you already have it, with the reason),
 * `CONFIRMED` (you said yes) or `REJECTED` (you said no). Only `CONFIRMED` rows
 * can be posted, and the "Post" button is the only thing that posts them.
 *
 * The rows are projected to plain strings here and handed to a client table,
 * which owns selection, filtering and paging. That split is deliberate: the
 * decisions stay server actions on real forms, and only the question of *which*
 * rows a form submits is answered on the client.
 */
export default async function Page({ params }: { params: Promise<{ batchId: string }> }) {
  await connection();

  const { batchId } = await params;
  const userId = await currentUserId();
  const { repositories, banking } = services();

  const stored = await repositories.imports.findBatch(userId, batchId);
  if (!stored) notFound();

  /*
   * The batch as it stands against the live ledger (import-batch-reconciliation
   * D3): rows whose transaction was removed need review again, rows already
   * recorded elsewhere are recognised. Rendered from the plan; the audited write
   * (only when something changed) runs after the response, because a mutation
   * must not be a side effect of rendering (node_modules/next/dist/docs/01-app/
   * 02-guides/data-security.md, "Avoiding side-effects during rendering";
   * 03-api-reference/04-functions/after.md).
   */
  const planned = await banking.reconcileBatch.plan({ userId, batchId });
  const reconciliation = planned.ok ? planned.value : null;
  if (reconciliation?.changed) {
    after(async () => {
      await banking.reconcileBatch.execute({ userId, batchId }).catch(() => undefined);
    });
  }
  const batch = reconciliation ? { ...stored, status: reconciliation.status } : stored;

  const [rows, accounts] = await Promise.all([
    reconciliation ? Promise.resolve(reconciliation.rows) : repositories.imports.listRows(userId, batchId),
    repositories.accounts.list(userId, { includeClosed: true }),
  ]);
  const overlap = await banking.batchOverlap.execute({ userId, batchId, rows });

  const byId = new Map(accounts.map((account) => [account.id.value, account]));
  const intoAccount = batch.accountId ? byId.get(batch.accountId.value) : undefined;

  const categories: AccountOption[] = accounts
    .filter((account) => account.type.isIncomeStatement && !account.isClosed)
    .map((account) => ({ id: account.id.value, label: account.code.toString(), isGroup: false }))
    .sort((a, b) => a.label.localeCompare(b.label));

  /*
   * Which balance-sheet accounts are real, and which are the seeded chart's
   * buckets.
   *
   * `Assets:Bank` and `Liabilities:Credit Cards` are shipped with every user's
   * chart; they are parents, and the accounts screen hides them for that reason.
   * Offering them here without saying what they are is how a review screen ends
   * up looking answerable while having no correct answer: a user whose only cash
   * account is the one being imported sees a full dropdown of things that are
   * all wrong.
   */
  /*
   * Recomputed on read rather than stored at staging: the staged rows keep the
   * printed balance, so the answer is always the answer for the rows that are
   * actually there — including after a row has been edited in review.
   */
  const continuity = checkBalanceContinuity([...rows].sort((a, b) => a.rowIndex - b.rowIndex));
  const printedClosing =
    [...rows]
      .sort((a, b) => b.rowIndex - a.rowIndex)
      .find((row) => row.balanceAfter !== null)?.balanceAfter ?? null;

  const SEEDED_CODES = new Set(DEFAULT_CHART.map((seed) => seed.code));

  // The statement's own account is excluded: a transfer needs two sides, and
  // "HDFC Savings → HDFC Savings" is not one of them.
  const transferTargets: AccountOption[] = accounts
    .filter(
      (account) =>
        account.type.isBalanceSheet &&
        account.type !== AccountType.EQUITY &&
        !account.isClosed &&
        !(batch.accountId && account.id.equals(batch.accountId)),
    )
    .map((account) => ({
      id: account.id.value,
      label: account.code.toString(),
      isGroup: SEEDED_CODES.has(account.code.toString()),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const reviewRows: ReviewRow[] = rows.map((row) => {
    const recognised = isRecognisedDuplicate(row);
    const posted = row.status === "CONFIRMED" && row.matchedTransactionId !== null;
    const also = overlap.get(row.id);
    // One plain reason per row that is not going in on "Add all", so nothing is blocked silently.
    const note = recognised
      ? "Already in your transactions, so it is not added again."
      : also
        ? `Also in batch ${also.fileName} (staged ${also.stagedOn}). Keep one copy.`
        : row.status === "MATCHED"
          ? "Looks like a transaction you already have. Confirm it to add it anyway, or skip it."
          : row.status === "PARSED" && !row.proposedAccountId && !posted
            ? "Pick an account or category; otherwise Add all puts it in Uncategorised."
            : null;
    return {
    id: row.id,
    date: row.date.toISO(),
    description: row.description,
    reference: row.reference,
    because: row.because,
    amount: formatMoney(row.amount),
    amountMinor: row.amount.minor.toString(),
    direction: row.direction,
    status: row.status,
    posted,
    recognised,
    note,
    proposedAccountId: row.proposedAccountId?.value ?? null,
    proposedLabel: row.proposedAccountId
      ? (byId.get(row.proposedAccountId.value)?.code.toString() ?? null)
      : null,
    intent: row.intent,
    rejectedReason: row.rejectedReason,
    balanceAfter: row.balanceAfter ? formatMoney(row.balanceAfter) : null,
    raw: row.raw,
    };
  });

  const counts = {
    ready: reviewRows.filter((row) => row.status === "PARSED" && row.proposedAccountId).length,
    needsChoice: reviewRows.filter((row) => row.status === "PARSED" && !row.proposedAccountId).length,
    flagged: reviewRows.filter((row) => row.status === "MATCHED" && !row.recognised).length,
    recorded: reviewRows.filter((row) => row.recognised).length,
    confirmed: reviewRows.filter((row) => row.status === "CONFIRMED" && !row.posted).length,
    posted: reviewRows.filter((row) => row.posted).length,
    rejected: reviewRows.filter((row) => row.status === "REJECTED").length,
  };

  // Rows "Add all" will post: everything unreviewed plus confirmed-but-not-added.
  const toAdd = counts.ready + counts.needsChoice + counts.confirmed;

  return (
    <PageShell>
      <Masthead
        title={batch.fileName}
        side={
          <>
            <span className="text-xs text-(--fg-secondary)">{STATUS_LABELS[batch.status]}</span>
            <Button asChild variant="outline" size="sm">
              <Link href="/imports">All imports</Link>
            </Button>
          </>
        }
      />
      <p className="text-sm text-(--fg-secondary)">
        {batchSummary({ ...counts, toAdd, into: intoAccount?.displayName ?? null })}
      </p>

      <KpiStrip>
        <Kpi label="Ready" value={count(counts.ready)} detail="Categorised, unconfirmed" />
        <Kpi label="Needs choice" value={count(counts.needsChoice)} detail="Pick an account" />
        <Kpi label="Look familiar" value={count(counts.flagged)} detail="Possible duplicates" />
        <Kpi label="Confirmed" value={count(counts.confirmed)} detail="Waiting to be added" />
        <Kpi label="Added" value={count(counts.posted)} detail="In your transactions" />
        <Kpi label="Already recorded" value={count(counts.recorded)} detail="Found in your transactions" />
        <Kpi label="Skipped" value={count(counts.rejected)} detail="Kept as evidence" />
      </KpiStrip>

      {/*
        * The statement checks its own arithmetic.
        *
        * Every row carries the balance the bank printed after it, so each one can
        * be tested against the row before it plus the movement on it. It is the
        * cheapest possible proof that the debit and credit columns were read the
        * right way round — swap them and every row after the first fails — and it
        * only works because the amounts are exact integers.
        *
        * This check has existed and been tested since Phase 2 and nothing called
        * it, so the answer was computed by the specs and never shown to anyone.
        */}
      {continuity.checked > 0 && (
        <Panel
          title={
            continuity.breaks.length === 0
              ? "The statement agrees with itself"
              : `${count(continuity.breaks.length, continuity.breaks.length === 1 ? "row breaks" : "rows break")} the running balance`
          }
          description={
            continuity.breaks.length === 0
              ? `${count(continuity.checked)} of ${count(rows.length, rows.length === 1 ? "row" : "rows")} checked against the balance the bank printed beside them — the first row has no balance above it to check against. Every debit and credit was read the right way round.`
              : "The bank's own printed balance does not follow from the row above it plus this row's amount. Either a column was read the wrong way round, or the file has a gap in it."
          }
        >
          {continuity.breaks.length === 0 && printedClosing ? (
            <p className="text-sm text-(--fg-secondary)">
              Closing balance on the file:{" "}
              <span className="tnum text-(--fg)">{formatMoney(printedClosing)}</span>. When every
              row is added, the account should read exactly this.
            </p>
          ) : (
            <ul className="space-y-2 text-sm">
              {continuity.breaks.slice(0, 10).map((brk) => (
                <li key={brk.rowIndex} className="text-(--fg-secondary)">
                  Line <span className="tnum">{brk.rowIndex}</span> — printed{" "}
                  <span className="tnum text-(--fg)">{formatMoney(brk.printed)}</span>, expected{" "}
                  <span className="tnum text-(--fg)">{formatMoney(brk.expected)}</span> (off by{" "}
                  <span className="tnum text-(--warn)">
                    {formatMoney(brk.printed.minus(brk.expected))}
                  </span>
                  )
                </li>
              ))}
              {continuity.breaks.length > 10 && (
                <li className="text-xs text-(--fg-muted)">
                  and {count(continuity.breaks.length - 10)} more.
                </li>
              )}
            </ul>
          )}
        </Panel>
      )}

      {/*
        * A statement that printed no running balance.
        *
        * The old card simply did not render, which read as "nothing to say" when
        * the truth is the opposite: this import is exactly as trustworthy as the
        * column detection, and nothing here can check it. Silence and success
        * look identical, so the absence has to be stated.
        */}
      {continuity.checked === 0 && (
        <Banner tone="warning" title="This statement cannot check itself">
          <p>The file printed no running balance, so there is nothing to test the reading against. The rows may well be right — but nothing here proves it, and a statement that cannot be checked should not look the same as one that passed.</p>
        </Banner>
      )}

      {/*
        * How the file was read, and — if it was overridden — why it was allowed
        * in. Both are the sort of thing a person needs months later, when the
        * question is "where did this figure come from?"
        */}
      {batch.diagnostics && (
        <>
          {Object.keys(batch.diagnostics.verdict.mapping).length > 0 && (
            <p className="mb-6 -mt-3 text-xs text-(--fg-muted)">
              Columns read as:{" "}
              {Object.entries(batch.diagnostics.verdict.mapping)
                .sort((a, b) => a[1] - b[1])
                .map(([role, index]) => `${index} → ${role}`)
                .join(", ")}
              .
            </p>
          )}
          {/*
            * The bank's own totals. Worth a line even when they agree, because
            * "the rows are consistent with each other" and "the bank agrees
            * these are all the rows" are different claims, and only the second
            * one can notice a transaction nobody read.
            */}
          {batch.diagnostics.verdict.controls.status === "MATCHED" && (
            <p className="mb-6 -mt-3 text-xs text-(--fg-muted)">
              Checked against the totals the bank printed on the statement, and they agree.
            </p>
          )}
          {batch.diagnostics.verdict.controls.status === "MISMATCHED" && (
            <Banner tone="warning" title="This does not match the bank's own totals">
              {batch.diagnostics.verdict.controls.detail && <p>{batch.diagnostics.verdict.controls.detail}</p>}
            </Banner>
          )}

          {/*
            * Warnings are about the statement's place among the others, not its
            * arithmetic: the wrong account, a period already imported, a stretch
            * of time no statement covers. None of them makes a figure wrong on
            * its own, and every one of them can make the balance sheet wrong.
            */}
          {batch.diagnostics.warnings.length > 0 && (
            <Panel title="Worth checking before you post this">
              <ul className="list-disc space-y-1 pl-5 text-sm text-(--fg-disabled)">
                {batch.diagnostics.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </Panel>
          )}

          {batch.diagnostics.override && (
            <Banner tone="warning" title="Imported over a failed balance check">
              <p>{`Someone chose to import this statement even though it does not agree with its own printed balance. Their reason: "${batch.diagnostics.override.reason}"`}</p>
            </Banner>
          )}
        </>
      )}

      <div>
        <div className="flex flex-wrap items-center gap-3">
          {/*
            * One action (2026-12-12g). Everything unreviewed goes in so the
            * account ends on the printed closing balance; "Looks familiar" rows
            * stay held. Refused server-side if the running balance breaks.
            */}
          {toAdd > 0 && (
          <ActionForm
            action={postAllRowsAction}
            fields={{ batchId, decision: "CONFIRM" }}
            confirm={{
              title: `Add all ${count(toAdd, toAdd === 1 ? "row" : "rows")} to your transactions?`,
              body:
                "Rows the app could not place go to Uncategorised, and transfers between your own accounts go to Transfers in transit — categorise them later. " +
                (counts.flagged > 0
                  ? `The ${count(counts.flagged, counts.flagged === 1 ? "row that looks" : "rows that look")} familiar stay held. `
                  : "") +
                "You can undo the whole import afterwards.",
              confirmLabel: "Add all rows",
            }}
          >
            <SubmitButton
              tone="primary"
              className="h-10 px-5 text-xs"
              disabled={toAdd === 0 || continuity.breaks.length > 0}
            >
              Add all {count(toAdd, toAdd === 1 ? "row" : "rows")}
            </SubmitButton>
          </ActionForm>
          )}
          <p className="basis-full text-xs text-(--fg-muted)">
            {toAdd === 0
              ? "Nothing here is waiting to be added."
              : continuity.breaks.length > 0
                ? "The running balance breaks, so adding every row at once is off. Check the rows above and confirm them one by one."
                : "Unclear rows go to Uncategorised and own-account transfers to Transfers in transit; categorise them later. Rows that look familiar stay held."}
          </p>

          <div className="ml-auto flex flex-wrap items-center gap-3">
            <ActionForm
              action={undoBatchAction}
              fields={{ batchId }}
              confirm={{
                title: "Undo this import?",
                body: `All ${count(counts.posted, counts.posted === 1 ? "transaction" : "transactions")} this import added are reversed, and the file can be imported again. The staged rows and their evidence are kept.`,
                confirmLabel: "Undo the import",
                tone: "danger",
              }}
            >
              <SubmitButton
                icon={<Undo2 aria-hidden />}
                className="h-10 px-4 text-xs"
                disabled={counts.posted === 0}
              >
                Undo this import
              </SubmitButton>
            </ActionForm>

            {batch.status === "UNDONE" && (
              <ActionForm
                action={eraseUndoneBatchAction}
                fields={{ batchId }}
                confirm={{
                  title: "Erase this import from the history?",
                  body: "The batch and its staged rows are hidden. Your transactions do not change — this import was already undone.",
                  confirmLabel: "Erase it",
                  tone: "danger",
                }}
              >
                <SubmitButton icon={<Trash2 aria-hidden />} tone="danger" className="h-10 px-4 text-xs">
                  Erase
                </SubmitButton>
              </ActionForm>
            )}
          </div>
        </div>
      </div>

      {reviewRows.length === 0 ? (
        <Banner title="No rows were staged from this file." />
      ) : (
        <ReviewTable
          batchId={batchId}
          rows={reviewRows}
          categories={categories}
          transferTargets={transferTargets}
        />
      )}

      {batch.diagnostics && batch.diagnostics.problems.length > 0 ? (
        <Panel
          title={`${count(batch.diagnostics.problems.length, batch.diagnostics.problems.length === 1 ? "line" : "lines")} could not be read`}
          description="Listed rather than counted: a line the parser could not read is a transaction your records will simply not contain, and a number alone gives you no way to find out which."
        >
          <ul className="space-y-2 text-sm">
            {batch.diagnostics.problems.slice(0, 25).map((problem) => (
              <li key={problem.rowIndex} className="text-(--fg-secondary)">
                <span className="tnum text-(--fg-muted)">Line {problem.rowIndex}</span>{" "}
                &mdash; {problem.reason}
                <pre className="mt-1 overflow-x-auto rounded-lg bg-(--bg-sunken)/30 p-2 text-xs text-(--fg-secondary)">
                  {problem.raw}
                </pre>
              </li>
            ))}
          </ul>
          {batch.diagnostics.problems.length > 25 && (
            <p className="mt-2 text-xs text-(--fg-muted)">
              &hellip; and {count(batch.diagnostics.problems.length - 25)} more.
            </p>
          )}
        </Panel>
      ) : (
        batch.rowsFailed > 0 && (
          <p className="mt-3 text-xs text-(--fg-muted)">
            {count(batch.rowsFailed, batch.rowsFailed === 1 ? "line" : "lines")} of the file could not be read and were not staged. This
            import predates the change that records which lines, and why.
          </p>
        )
      )}
    </PageShell>
  );
}

const STATUS_LABELS: Record<string, string> = {
  COMPLETED: "Added",
  PARTIAL: "Awaiting review",
  FAILED: "Failed",
  UNDONE: "Undone",
};

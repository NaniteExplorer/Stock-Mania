import Link from "next/link";
import { Undo2 } from "lucide-react";
import { rupee, signed } from "@/core/format";
import type { AccountHealthOutput } from "@/app/banking.usecases";
import type { MismatchExplanation, SuspectRow } from "@/domain/balance-health";
import { ActionForm, SubmitButton } from "@/ui/action-form";
import { undoBatchAction } from "../../imports/actions";
import {
  addRowFromStatementAction,
  removeBalanceAdjustmentAction,
  removeExtraCopyAction,
  setBalanceAdjustmentAction,
} from "../actions";
import { MismatchFix } from "./mismatch-fix";
import styles from "@/ui/accounts/health-strip.module.css";

/**
 * Account health strip (statement-import-enterprise.md, 2026-12-12d).
 *
 * Says in plain words whether this account still matches the balance the bank
 * printed, and if not, which month went wrong and what to look at. Nothing is
 * changed on its own: every fix is a confirmed, undoable click.
 *
 * Amendment 2026-12-12e: the app explains the gap first — extra copies to remove,
 * bank rows to add from the stored statement — and only a residual nothing
 * explains offers the two choices, "Review transactions" or "Add balance
 * adjustment". Adjustments are named on the strip so a matching account never
 * hides that it was adjusted.
 */
export function HealthStrip({ accountId, report }: { accountId: string; report: AccountHealthOutput | null }) {
  if (report === null) {
    return (
      <section className={styles.strip} data-state="unknown" aria-label="Account health">
        <p className={styles.eyebrow}>Bank check</p>
        <p className={styles.muted}>Couldn&rsquo;t check against your bank right now.</p>
      </section>
    );
  }
  const health = report.health;
  if (!health || health.checkpointCount === 0) return null;

  const opening = health.openingMissing && (
    <p className={styles.detail}>
      <span aria-hidden>! </span>
      Your starting balance for {monthTitle(health.openingMissing.month)} isn&rsquo;t recorded. Your bank shows{" "}
      <span className={styles.figure}>{rupee(health.openingMissing.amount)}</span> before its first row.
    </p>
  );

  const adjusted = health.adjustments.length > 0 && (
    <div className={styles.detail}>
      {health.adjustments.map((entry) => (
        <div key={entry.transactionId} className={styles.adjustment}>
          <span>
            <span className={styles.figure}>{rupee(entry.amount.abs())}</span> adjusted in {monthTitle(entry.month)}
            <span className={styles.muted}> · not a bank transaction · updates itself as rows are fixed</span>
          </span>
          <MismatchFix
            accountId={accountId}
            action={removeBalanceAdjustmentAction}
            fields={{ transactionId: entry.transactionId }}
            label="Remove adjustment"
            confirm={{
              title: `Remove the ${monthTitle(entry.month)} balance adjustment?`,
              body: "The account goes back to showing the difference from your bank. You can undo this.",
              confirmLabel: "Remove adjustment",
            }}
          />
        </div>
      ))}
    </div>
  );
  const adjustedNote =
    health.adjustments.length > 0
      ? ` · ${health.adjustments.map((entry) => `${rupee(entry.amount.abs())} adjusted in ${monthTitle(entry.month)}`).join(" · ")}`
      : "";

  const off = health.firstOffMonth;
  // A zero difference is never "off by ₹0".
  if (!off || !off.difference || off.difference.minor === 0n) {
    return (
      <section className={styles.strip} data-state={opening ? "off" : "matches"} aria-label="Account health">
        <p className={styles.eyebrow}>{opening ? "Bank check · needs a look" : "Bank check"}</p>
        <p className={styles.headline}>
          <span aria-hidden>✓ </span>
          {health.matchesThrough
            ? `${health.adjustments.length > 0 ? "Verified" : "Matches your bank"} through ${monthTitle(health.matchesThrough)}`
            : "Matches your bank"}
          {adjustedNote && <span className={styles.muted}>{adjustedNote}</span>}
          {opening && <span className={styles.muted}> · apart from the starting balance</span>}
        </p>
        {opening}
        {adjusted}
      </section>
    );
  }

  const names = new Map(report.imports.map((entry) => [entry.batchId, entry.fileName]));
  const suspects = health.suspects;
  const doubled = suspects.filter((s) => s.reason !== "MISSING").length;
  const missing = suspects.length - doubled;
  const summary = [
    doubled ? `${doubled} row${doubled === 1 ? "" : "s"} look${doubled === 1 ? "s" : ""} doubled` : null,
    missing ? `${missing} row${missing === 1 ? "" : "s"} missing` : null,
  ].filter(Boolean);
  const higher = off.difference.minor > 0n;

  return (
    <section className={styles.strip} data-state="off" aria-label="Account health">
      <p className={styles.eyebrow}>Bank check · needs a look</p>
      <p className={styles.headline}>
        <span aria-hidden>! </span>
        {monthTitle(off.month)} is off by {rupee(off.difference.abs())}
        {summary.length > 0 && <span className={styles.muted}> · {summary.join(" · ")}</span>}
      </p>
      <p className={styles.detail}>
        From {off.firstOffOn ? dayTitle(off.firstOffOn.toISO()) : monthTitle(off.month)}, this app shows{" "}
        <span className={styles.figure}>
          {higher ? "↑ " : "↓ "}
          {signed(off.difference)}
        </span>{" "}
        {higher ? "more" : "less"} than your bank printed.
        {health.matchesThrough && ` Everything up to ${monthTitle(health.matchesThrough)} matches.`}
        {" "}Later months are checked on their own, so one bad month does not spoil the rest.
      </p>
      {opening}
      {adjusted}
      {report.explanation && (
        <Resolution accountId={accountId} month={off.month} explanation={report.explanation} />
      )}

      <div className={styles.actions}>
        <Link className={styles.link} href={`/accounts/${accountId}?month=${off.month}`}>
          See {monthTitle(off.month)}&rsquo;s transactions
        </Link>
        {off.batchIds.map((batchId) => (
          <ActionForm
            key={batchId}
            action={undoBatchAction}
            fields={{ batchId }}
            confirm={{
              title: `Undo the import "${names.get(batchId) ?? "statement"}"?`,
              body: "Every transaction this import added is taken out of your account. You can import the statement again afterwards. Other imports are not touched.",
              confirmLabel: "Undo this import",
              tone: "danger",
            }}
          >
            <SubmitButton icon={<Undo2 aria-hidden />} className="h-10 px-4 text-xs">
              Undo {names.get(batchId) ?? "this import"}
            </SubmitButton>
          </ActionForm>
        ))}
      </div>

      {suspects.length > 0 && (
        <details className={styles.suspects}>
          <summary className={styles.summary}>See the suspect rows ({suspects.length})</summary>
          <div role="table" className={styles.table} aria-label={`Rows in ${monthTitle(off.month)} that may explain the difference`}>
            <div role="rowgroup" className={styles.head}>
              <div role="row" className={styles.row}>
                <span role="columnheader" className={styles.th}>Date</span>
                <span role="columnheader" className={styles.th}>Description</span>
                <span role="columnheader" className={`${styles.th} ${styles.num}`}>Amount</span>
                <span role="columnheader" className={styles.th}>What looks wrong</span>
              </div>
            </div>
            <div role="rowgroup" className={styles.body}>
              {suspects.map((suspect, index) => (
                <div role="row" key={index} className={styles.row}>
                  <span role="cell" className={`${styles.td} ${styles.figure}`}>{dayTitle(suspect.date.toISO())}</span>
                  <span role="cell" className={styles.td}>{suspect.description}</span>
                  <span role="cell" className={`${styles.td} ${styles.num} ${styles.figure}`}>
                    {suspect.direction === "CREDIT" ? "↑ +" : "↓ −"}
                    {rupee(suspect.amount)}
                  </span>
                  <span role="cell" className={styles.td}>{explain(suspect, names)}</span>
                </div>
              ))}
            </div>
          </div>
          <p className={styles.muted}>Nothing here is removed for you. Check each row against your statement.</p>
        </details>
      )}
    </section>
  );
}

/**
 * Explain first: extra copies and missing bank rows, each one click. Only a
 * residual nothing explains offers the two choices.
 */
function Resolution({
  accountId,
  month,
  explanation,
}: {
  accountId: string;
  month: string;
  explanation: MismatchExplanation;
}) {
  const { removable, addable, residual } = explanation;
  const fixes = removable.length + addable.length;
  const left = residual.minor !== 0n;

  return (
    <div className={styles.resolution}>
      {fixes > 0 && <p className={styles.eyebrow}>What the app found</p>}
      {fixes > 0 && (
        <ul className={styles.fixes}>
          {removable.map((suspect) => (
            <li key={`r-${suspect.transactionIds.join(",")}`} className={styles.fixRow}>
              <span>
                {dayTitle(suspect.date.toISO())} · {suspect.description} ·{" "}
                <span className={styles.figure}>
                  {suspect.direction === "CREDIT" ? "↑ +" : "↓ −"}
                  {rupee(suspect.amount)}
                </span>
                <span className={styles.muted}> · here {times(Number(suspect.ledgerCount))}, bank {times(Number(suspect.bankCount))}</span>
              </span>
              <MismatchFix
                accountId={accountId}
                action={removeExtraCopyAction}
                fields={{ transactionId: suspect.transactionIds[suspect.transactionIds.length - 1] }}
                label="Remove extra copy"
                confirm={{
                  title: "Remove one extra copy?",
                  body: `One copy of "${suspect.description}" is taken out. The others stay. You can undo this.`,
                  confirmLabel: "Remove extra copy",
                  tone: "danger",
                }}
              />
            </li>
          ))}
          {addable.map((suspect) => {
            const short = Number(suspect.bankCount) - Number(suspect.ledgerCount);
            const rowId = suspect.statementRowIds[Math.max(0, suspect.statementRowIds.length - short)];
            return (
              <li key={`a-${suspect.statementRowIds.join(",")}`} className={styles.fixRow}>
                <span>
                  {dayTitle(suspect.date.toISO())} · {suspect.description} ·{" "}
                  <span className={styles.figure}>
                    {suspect.direction === "CREDIT" ? "↑ +" : "↓ −"}
                    {rupee(suspect.amount)}
                  </span>
                  <span className={styles.muted}> · on your statement, missing here</span>
                </span>
                <MismatchFix
                  accountId={accountId}
                  action={addRowFromStatementAction}
                  fields={{ rowId }}
                  label="Add from statement"
                  confirm={{
                    title: "Add this row from your statement?",
                    body: `"${suspect.description}" is added exactly as your bank printed it. You can undo this.`,
                    confirmLabel: "Add from statement",
                  }}
                />
              </li>
            );
          })}
        </ul>
      )}

      {left && fixes > 0 && (
        <p className={styles.muted}>
          After these fixes, <span className={styles.figure}>{rupee(residual.abs())}</span> would still be unexplained.
        </p>
      )}
      {left && fixes === 0 && (
        <>
          <p className={styles.detail}>
            <span className={styles.figure}>{rupee(residual.abs())}</span> isn&rsquo;t explained by any row. Choose
            what to do:
          </p>
          <div className={styles.actions}>
            <Link className={styles.link} href={`/accounts/${accountId}?month=${month}`}>
              Review transactions
            </Link>
            <MismatchFix
              accountId={accountId}
              action={setBalanceAdjustmentAction}
              fields={{ month }}
              label="Add balance adjustment"
              confirm={{
                title: `Add a balance adjustment for ${monthTitle(month)}?`,
                body: `This app records ${rupee(residual.abs())} so the month matches your bank. It is not a bank transaction and is left out of spending and income. It shrinks or disappears by itself if the real rows turn up later. You can undo this.`,
                confirmLabel: "Add balance adjustment",
              }}
            />
          </div>
        </>
      )}
    </div>
  );
}

function explain(suspect: SuspectRow, names: ReadonlyMap<string, string>): string {
  const ledger = Number(suspect.ledgerCount);
  const bank = Number(suspect.bankCount);
  if (suspect.reason === "MISSING") {
    return `Your bank shows it ${times(bank)}, this app has it ${times(ledger)}`;
  }
  if (suspect.reason === "EXTRA") return `Not on your bank statement (here ${times(ledger)})`;
  const from = suspect.fromBatchIds.map((id) => names.get(id) ?? "an earlier import");
  const sources = from.length > 1 ? ` — added by two imports: ${from.join(" and ")}` : "";
  return `Here ${times(ledger)}, your bank shows it ${times(bank)}${sources}`;
}

const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);

function monthTitle(month: string): string {
  return new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${month}-01T00:00:00Z`),
  );
}

function dayTitle(iso: string): string {
  return new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${iso}T00:00:00Z`),
  );
}

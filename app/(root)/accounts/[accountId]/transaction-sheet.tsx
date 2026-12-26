"use client";

import * as React from "react";
import { Trash2, X } from "lucide-react";
import { ActionForm, SubmitButton } from "@/ui/action-form";
import { Button } from "@/components/ui/button";
import { deleteTransactionAction } from "../actions";
import type { TransactionRow } from "./transaction-rows";
import styles from "@/ui/accounts/transaction-list.module.css";

/**
 * Read-only details for one transaction, in a native modal `<dialog>` (focus
 * trap, Esc closes). There is no Reverse. Only a manual entry offers Delete,
 * behind the existing confirm; a statement row explains how to correct it.
 */
export function TransactionSheet({
  accountId,
  row,
  onClose,
}: {
  accountId: string;
  row: TransactionRow | null;
  onClose: () => void;
}) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  const [confirming, setConfirming] = React.useState(false);
  const [shownRow, setShownRow] = React.useState(row);
  // A different row (or closing) starts the delete step over.
  if (row !== shownRow) {
    setShownRow(row);
    setConfirming(false);
  }

  React.useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (row && !node.open) node.showModal();
    if (!row && node.open) node.close();
  }, [row]);

  return (
    <dialog
      ref={dialog}
      className={styles.sheet}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close();
      }}
    >
      {row && (
        <div className={styles.sheetBody}>
          <header className={styles.sheetHead}>
            <div>
              <p className={styles.eyebrow}>
                {[row.channel, row.date].filter(Boolean).join(" · ")}
              </p>
              <h2 id={titleId} className={styles.title}>
                {row.payee}
              </h2>
            </div>
            <button
              type="button"
              className={styles.close}
              onClick={() => dialog.current?.close()}
              aria-label="Close details"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </header>

          <p className={`${styles.hero} ${row.incoming ? styles.gain : ""}`}>
            {row.incoming ? "+ " : "− "}
            {row.amount}
            <span className="sr-only">{row.incoming ? " money in" : " money out"}</span>
          </p>

          <dl className={styles.facts}>
            <dt>Category</dt>
            <dd>{row.category}</dd>
            {row.channel && (
              <>
                <dt>Paid by</dt>
                <dd>{row.channel}</dd>
              </>
            )}
            {row.bankCode && (
              <>
                <dt>Bank</dt>
                <dd>{row.bankCode}</dd>
              </>
            )}
            {row.reference && (
              <>
                <dt>Reference</dt>
                <dd className={styles.mono}>{row.reference}</dd>
              </>
            )}
            {row.note && (
              <>
                <dt>Note</dt>
                <dd>{row.note}</dd>
              </>
            )}
            <dt>Bank description</dt>
            <dd className={styles.mono}>{row.bankDescription}</dd>
            <dt>Added by</dt>
            <dd>{SOURCE_WORDS[row.source]}</dd>
          </dl>

          {row.source === "statement" && (
            <p className={styles.note} role="note">
              Wrong amount or date? Import a corrected statement — the newer one replaces this entry.
            </p>
          )}

          {row.source === "manual" &&
            (confirming ? (
              // The confirm lives inside the sheet. ActionForm's own confirm is a
              // portalled Radix dialog, which a native modal <dialog> renders
              // inert, so it could never be clicked from here.
              <div role="group" aria-label={`Delete ${row.payee}?`} className="flex flex-col gap-3">
                <p className={styles.note}>
                  Delete {row.payee}? It is removed from this account&apos;s balance and every report.
                </p>
                <div className="flex gap-2">
                  <ActionForm
                    action={deleteTransactionAction}
                    fields={{ accountId, transactionId: row.id }}
                    onResult={(state) => {
                      if (state.ok) dialog.current?.close();
                    }}
                  >
                    <SubmitButton icon={<Trash2 aria-hidden />} tone="danger" className="h-10 px-4 text-xs">
                      Delete it
                    </SubmitButton>
                  </ActionForm>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>
                    Keep it
                  </Button>
                </div>
              </div>
            ) : (
              <Button type="button" variant="ghost" size="sm" className="text-(--loss)" onClick={() => setConfirming(true)}>
                <Trash2 className="h-4 w-4" aria-hidden /> Delete entry
              </Button>
            ))}
        </div>
      )}
    </dialog>
  );
}

const SOURCE_WORDS: Record<TransactionRow["source"], string> = {
  statement: "Bank statement",
  manual: "You, by hand",
  system: "Automatically",
};

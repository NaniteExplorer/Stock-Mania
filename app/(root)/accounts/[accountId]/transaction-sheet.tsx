"use client";

import * as React from "react";
import { Trash2, X } from "lucide-react";
import { ActionForm, SubmitButton } from "@/ui/action-form";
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

          {row.source === "manual" && (
            <ActionForm
              action={deleteTransactionAction}
              fields={{ accountId, transactionId: row.id }}
              confirm={{
                title: `Delete ${row.payee}?`,
                body: "It is removed from this account's balance and every report.",
                confirmLabel: "Delete it",
                tone: "danger",
              }}
              onResult={(state) => {
                if (state.ok) dialog.current?.close();
              }}
            >
              <SubmitButton icon={<Trash2 aria-hidden />} tone="danger" className="h-10 px-4 text-xs">
                Delete entry
              </SubmitButton>
            </ActionForm>
          )}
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

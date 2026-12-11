"use client";

import * as React from "react";
import Link from "next/link";
import { Plus, X } from "lucide-react";
import styles from "@/ui/accounts/accounts.module.css";
import OpenAccountForm from "./open-account-form";

/**
 * The add-account sheet: a native modal `<dialog>` sliding in from the right.
 *
 * Native because it brings the hard parts for free — focus is trapped (the page
 * behind is inert), Esc closes it, and the browser returns focus to the element
 * that opened it. Any number of "Add account" buttons on the page open the one
 * sheet through context.
 */
type Ctx = { open: (opener: HTMLElement | null) => void; status: string | null; clearStatus: () => void };
const SheetContext = React.createContext<Ctx | null>(null);

export function AddAccountProvider({ today, children }: { today: string; children: React.ReactNode }) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const opener = React.useRef<HTMLElement | null>(null);
  const [status, setStatus] = React.useState<string | null>(null);
  const titleId = React.useId();

  const close = React.useCallback(() => dialog.current?.close(), []);
  const open = React.useCallback((from: HTMLElement | null) => {
    opener.current = from;
    setStatus(null);
    dialog.current?.showModal();
  }, []);
  const onOpened = React.useCallback((message: string) => {
    setStatus(message);
    dialog.current?.close();
  }, []);

  const value = React.useMemo<Ctx>(
    () => ({ open, status, clearStatus: () => setStatus(null) }),
    [open, status],
  );

  return (
    <SheetContext.Provider value={value}>
      {children}
      <dialog
        ref={dialog}
        className={styles.sheet}
        aria-labelledby={titleId}
        onClose={() => {
          // The browser restores focus for showModal(), but not always to an
          // opener that re-rendered; make it explicit.
          opener.current?.focus();
        }}
        onClick={(event) => {
          // A click on the backdrop lands on the dialog element itself.
          if (event.target === event.currentTarget) close();
        }}
      >
        <header className={styles.sheetHead}>
          <div>
            <p className={styles.eyebrow}>New account</p>
            <h2 id={titleId}>Add an account</h2>
          </div>
          <button type="button" className={styles.iconBtn} onClick={close} aria-label="Close">
            <X aria-hidden size={18} />
          </button>
        </header>
        <OpenAccountForm today={today} onCancel={close} onOpened={onOpened} />
      </dialog>
    </SheetContext.Provider>
  );
}

export function AddAccountButton({ big = false, label = "Add account" }: { big?: boolean; label?: string }) {
  const ctx = React.useContext(SheetContext);
  return (
    <button
      type="button"
      className={big ? `${styles.cta} ${styles.ctaBig}` : styles.cta}
      onClick={(event) => ctx?.open(event.currentTarget)}
      aria-haspopup="dialog"
    >
      <Plus aria-hidden size={16} />
      {label}
    </button>
  );
}

/** The success line after the sheet closes, with the natural next step. */
export function AddAccountStatus() {
  const ctx = React.useContext(SheetContext);
  return (
    <div role="status" aria-live="polite">
      {ctx?.status && (
        <p className={styles.status}>
          {ctx.status}
          <Link href="/imports">Import a statement</Link>
          <button type="button" className={styles.linkBtn} onClick={ctx.clearStatus}>
            Dismiss
          </button>
        </p>
      )}
    </div>
  );
}

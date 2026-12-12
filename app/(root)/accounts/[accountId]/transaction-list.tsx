"use client";

import * as React from "react";
import { Trash2 } from "lucide-react";
import { ActionForm, SubmitButton } from "@/ui/action-form";
import { bulkDeleteTransactionsAction } from "../actions";
import type { DayGroup, TransactionRow } from "./transaction-rows";
import { TransactionSheet } from "./transaction-sheet";
import styles from "@/ui/accounts/transaction-list.module.css";

/**
 * An account's transactions grouped by day, newest first. Rows carry no
 * buttons: the row opens a details sheet; the checkbox selects. There is no
 * Reverse anywhere, and only manual entries can be deleted.
 *
 * Keyboard: ↑/↓ move between rows, Enter/Space opens the details, `x` toggles
 * selection, Esc clears the selection. Focus returns to the row when the sheet
 * closes.
 */
export default function TransactionList({
  accountId,
  days,
  toolbar,
}: {
  accountId: string;
  days: readonly DayGroup[];
  /** The filter bar; replaced by the selection toolbar while rows are selected. */
  toolbar?: React.ReactNode;
}) {
  const rows = React.useMemo(() => days.flatMap((day) => day.rows), [days]);
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(new Set());
  const [openId, setOpenId] = React.useState<string | null>(null);
  const [focusId, setFocusId] = React.useState<string | null>(rows[0]?.id ?? null);
  const buttons = React.useRef(new Map<string, HTMLButtonElement>());

  const chosen = rows.filter((row) => selected.has(row.id));
  const allManual = chosen.length > 0 && chosen.every((row) => row.source === "manual");
  const openRow = rows.find((row) => row.id === openId) ?? null;
  const tabStop = rows.some((row) => row.id === focusId) ? focusId : rows[0]?.id;

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const move = (from: string, step: number) => {
    const index = rows.findIndex((row) => row.id === from);
    const target = rows[Math.min(rows.length - 1, Math.max(0, index + step))];
    if (!target) return;
    setFocusId(target.id);
    buttons.current.get(target.id)?.focus();
  };

  const onKey = (event: React.KeyboardEvent, row: TransactionRow) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(row.id, event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "x" || event.key === "X") {
      event.preventDefault();
      toggle(row.id);
    } else if (event.key === "Escape" && selected.size > 0) {
      setSelected(new Set());
    }
  };

  return (
    <>
      {chosen.length > 0 ? (
        <div className={styles.toolbar} role="toolbar" aria-label="Selected transactions">
          <p className={styles.count} aria-live="polite">
            {chosen.length} selected
          </p>
          {allManual ? (
            <ActionForm
              action={bulkDeleteTransactionsAction}
              fields={{ accountId, transactionIds: chosen.map((row) => row.id).join(",") }}
              confirm={{
                title: `Delete ${chosen.length} entr${chosen.length === 1 ? "y" : "ies"}?`,
                body: "They are removed from this account's balance and every report.",
                confirmLabel: "Delete them",
                tone: "danger",
              }}
              onResult={(state) => {
                if (state.ok) setSelected(new Set());
              }}
            >
              <SubmitButton icon={<Trash2 aria-hidden />} tone="danger" className="h-9 px-3 text-xs">
                Delete selected
              </SubmitButton>
            </ActionForm>
          ) : (
            <p className={styles.hint}>
              Entries from a bank statement can&apos;t be deleted — import a corrected statement instead.
            </p>
          )}
          <button type="button" className={styles.textButton} onClick={() => setSelected(new Set())}>
            Clear
          </button>
        </div>
      ) : (
        toolbar
      )}

      {days.map((day) => {
        const headingId = `day-${day.date}`;
        return (
          <section key={day.date} className={styles.day} aria-labelledby={headingId}>
            <h3 id={headingId} className={styles.dayHead}>
              <span className={styles.eyebrow}>{day.label}</span>
              <span className={`${styles.figure} ${day.netIncoming ? styles.gain : ""}`}>
                <span className="sr-only">Net for the day on this page: </span>
                {day.net}
              </span>
            </h3>
            <ul role="list" className={styles.list}>
              {day.rows.map((row) => {
                const isSelected = selected.has(row.id);
                const direction = row.incoming ? "money in" : "money out";
                return (
                  <li key={row.id} className={styles.row} data-selected={isSelected || undefined}>
                    <input
                      type="checkbox"
                      className={styles.check}
                      checked={isSelected}
                      onChange={() => toggle(row.id)}
                      aria-label={`Select ${row.payee}, ${row.amount} ${direction}`}
                    />
                    <button
                      type="button"
                      ref={(node) => {
                        if (node) buttons.current.set(row.id, node);
                        else buttons.current.delete(row.id);
                      }}
                      className={styles.open}
                      tabIndex={row.id === tabStop ? 0 : -1}
                      onFocus={() => setFocusId(row.id)}
                      onKeyDown={(event) => onKey(event, row)}
                      onClick={() => setOpenId(row.id)}
                      aria-label={`${row.payee}, ${direction} ${row.amount}, ${day.label}, ${row.meta}, ${
                        row.source === "manual" ? "added by hand" : "from bank statement"
                      }`}
                    >
                      <span className={styles.tile} aria-hidden>
                        {row.initials}
                      </span>
                      <span className={styles.text}>
                        <span className={styles.payee}>
                          {row.payee}
                          {row.source === "manual" && <span className={styles.tag}>Manual</span>}
                        </span>
                        <span className={styles.meta}>{row.meta}</span>
                      </span>
                      <span className={`${styles.figure} ${row.incoming ? styles.gain : styles.loss}`}>
                        {row.incoming ? "+ " : "− "}
                        {row.amount}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}

      <TransactionSheet
        accountId={accountId}
        row={openRow}
        onClose={() => {
          const id = openId;
          setOpenId(null);
          if (id) buttons.current.get(id)?.focus();
        }}
      />
    </>
  );
}

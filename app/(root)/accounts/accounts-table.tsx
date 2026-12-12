"use client";

import * as React from "react";
import Link from "next/link";
import { Sparkline } from "./sparkline";
import { Archive, ArchiveRestore, MoreHorizontal } from "lucide-react";
import { cn } from "@/lib/utils";
import { ActionForm, SubmitButton } from "@/ui/action-form";
import { InstitutionMark } from "@/ui/provider-picker";
import { findFinancialProvider } from "@/ui/providers";
import styles from "@/ui/accounts/accounts.module.css";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { accountMeta, formatEntryDate, letterFor } from "./accounts-view";
import { AccountResetDialog, type AccountResetMode } from "./account-reset-dialog";
import { AccountResetMenuItems } from "./account-reset-menu";
import { FreshnessLine, type FreshnessLineView } from "./freshness-line";
import {
  bulkCloseAccountsAction,
  closeCashAccountAction,
  reopenCashAccountAction,
} from "./actions";

export interface AccountRow {
  id: string;
  name: string;
  code: string;
  institution: string | null;
  suffix: string | null;
  kind: string;
  currency: string;
  isClosed: boolean;
  isSystem: boolean;
  postingCount: number;
  /** ISO date of the latest entry, or null when nothing was ever posted. */
  lastPostedOn: string | null;
  balance: string;
  /** Live import batches and the entries they wrote, for the clear/delete sheet. */
  imports: number;
  importedEntries: number;
  freshness: FreshnessLineView;
  /** 90 daily balances (minor-unit strings) for bank/cash rows; absent otherwise. */
  sparkline?: readonly string[];
}

export interface AccountGroupView {
  kind: string;
  label: string;
  subtotal: string;
  rows: AccountRow[];
}

/**
 * The account list, grouped by kind with a subtotal per group.
 *
 * Client-side only for the tick boxes: the rows themselves are filtered, sorted
 * and grouped on the server, so what is on screen is what the query returned
 * rather than a subset the browser chose to reveal.
 */
export default function AccountsTable({ groups }: { groups: readonly AccountGroupView[] }) {
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(new Set());
  const rows = React.useMemo(() => groups.flatMap((group) => group.rows), [groups]);

  const closable = React.useMemo(
    () => rows.filter((row) => !row.isSystem && !row.isClosed).map((row) => row.id),
    [rows],
  );
  const effective = React.useMemo(
    () => closable.filter((id) => selected.has(id)),
    [closable, selected],
  );
  const allSelected = closable.length > 0 && effective.length === closable.length;

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <>
      {closable.length > 0 && (
      <div className={styles.selectionBar}>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className={styles.check}
            checked={allSelected}
            ref={(node) => {
              if (node) node.indeterminate = effective.length > 0 && !allSelected;
            }}
            disabled={closable.length === 0}
            onChange={() => setSelected(allSelected ? new Set() : new Set(closable))}
            aria-label="Select all open accounts"
          />
          {effective.length > 0
            ? `${effective.length} account${effective.length === 1 ? "" : "s"} selected`
            : "Select accounts to close several at once"}
        </label>
        {effective.length > 0 && (
          <>
            <ActionForm
              action={bulkCloseAccountsAction}
              dialogClassName={styles.confirm}
              confirm={{
                title: `Close ${effective.length} account(s)?`,
                body: "Only accounts with a zero balance are closed; any still holding money are left open. Closed accounts leave the pickers, keep their history, and can be reopened.",
                confirmLabel: "Close them",
              }}
              onResult={(state) => {
                if (state.ok) setSelected(new Set());
              }}
            >
              <>
                {effective.map((id) => (
                  <input key={id} type="hidden" name="accountId" value={id} />
                ))}
                <SubmitButton icon={<Archive aria-hidden />} className={styles.bulkBtn}>
                  Close selected
                </SubmitButton>
              </>
            </ActionForm>
            <button type="button" className={styles.linkBtn} onClick={() => setSelected(new Set())}>
              Clear selection
            </button>
          </>
        )}
      </div>
      )}

      {groups.map((group) => (
        <section key={group.kind} className={styles.group} aria-labelledby={`group-${group.kind}`}>
          <div className={styles.groupHead}>
            <h2 id={`group-${group.kind}`} className={styles.eyebrow}>
              {group.label} · {group.rows.length}
            </h2>
            <span className={`${styles.groupTotal} ${styles.num}`}>{group.subtotal}</span>
          </div>
          <ul className={styles.groupList}>
            {group.rows.map((row) => {
              const isSelected = selected.has(row.id);
              const lastEntry = formatEntryDate(row.lastPostedOn);
              return (
                <li
                  key={row.id}
                  className={cn(styles.row, isSelected && styles.rowSelected, row.isClosed && styles.closed)}
                >
                  <span className={styles.checkCell}>
                    <input
                      type="checkbox"
                      className={styles.check}
                      checked={isSelected}
                      disabled={row.isSystem || row.isClosed}
                      onChange={() => toggle(row.id)}
                      aria-label={`Select ${row.name}`}
                    />
                  </span>
                  <span className={styles.tile} aria-hidden>
                    {findFinancialProvider(row.institution) ? (
                      <InstitutionMark institution={row.institution} />
                    ) : (
                      letterFor(row.name)
                    )}
                  </span>
                  <Link href={`/accounts/${row.id}`} className={styles.nameCell}>
                    <span className={styles.name}>
                      {row.name}
                      {row.isClosed && <span className={styles.tag}>Closed</span>}
                    </span>
                    <span className={styles.meta}>
                      {accountMeta({ institution: row.institution, suffix: row.suffix, entries: row.postingCount })}
                    </span>
                  </Link>
                  <span className={styles.amount}>
                    {row.sparkline && <Sparkline values={row.sparkline} label={`${row.name}, 90-day balance trend`} />}
                    <span className={`${styles.amountValue} ${styles.num}`}>{row.balance}</span>
                    <span className={styles.meta}>
                      {lastEntry ? `Last entry ${lastEntry}` : "No entries yet"}
                    </span>
                    <FreshnessLine accountId={row.id} freshness={row.freshness} />
                  </span>
                  <span className={styles.rowActions}>
                    <RowActions row={row} />
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}

/**
 * Close / Reopen / Delete behind one overflow button.
 *
 * The forms live in the row, not inside the menu: the menu unmounts when it
 * closes, and the confirmation dialog belongs to the form, so a form inside the
 * menu would vanish the moment its item was chosen. The menu item just presses
 * the form's hidden submit button, which opens that form's confirmation.
 */
function RowActions({ row }: { row: AccountRow }) {
  const formsRef = React.useRef<HTMLDivElement>(null);
  const press = (key: string) => {
    // After the menu has closed and returned focus, so the dialog takes it next.
    window.setTimeout(() => {
      formsRef.current
        ?.querySelector<HTMLButtonElement>(`button[data-action="${key}"]`)
        ?.click();
    }, 0);
  };

  const canClose = !row.isSystem && !row.isClosed;
  const canReopen = !row.isSystem && row.isClosed;
  // Clear / Delete open the typed-name sheet; the server decides what is allowed.
  const canReset = !row.isSystem;
  const [resetMode, setResetMode] = React.useState<AccountResetMode | null>(null);
  if (!canClose && !canReopen && !canReset) return null;

  return (
    <div className="flex justify-end">
      <div ref={formsRef} hidden>
        {canClose && (
          <ActionForm
            action={closeCashAccountAction}
            fields={{ accountId: row.id }}
            dialogClassName={styles.confirm}
              confirm={{
              title: `Close ${row.name}?`,
              body: "Only an account with a zero balance can be closed — move or withdraw any money first. A closed account stops accepting new entries and leaves the pickers; its history is kept and you can reopen it at any time.",
              confirmLabel: "Close it",
            }}
          >
            <button type="submit" data-action="close" tabIndex={-1} />
          </ActionForm>
        )}
        {canReopen && (
          <ActionForm action={reopenCashAccountAction} fields={{ accountId: row.id }}>
            <button type="submit" data-action="reopen" tabIndex={-1} />
          </ActionForm>
        )}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${row.name}`}>
            <MoreHorizontal aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className={styles.rowMenu}>
          {canClose && (
            <DropdownMenuItem className={styles.rowMenuItem} onSelect={() => press("close")}>
              <Archive aria-hidden />
              Close account
            </DropdownMenuItem>
          )}
          {canReopen && (
            <DropdownMenuItem className={styles.rowMenuItem} onSelect={() => press("reopen")}>
              <ArchiveRestore aria-hidden />
              Reopen account
            </DropdownMenuItem>
          )}
          {canReset && <AccountResetMenuItems onChoose={setResetMode} />}
        </DropdownMenuContent>
      </DropdownMenu>
      {resetMode && (
        <AccountResetDialog
          mode={resetMode}
          target={{ id: row.id, name: row.name, imports: row.imports, importedEntries: row.importedEntries }}
          open
          onOpenChange={(open) => !open && setResetMode(null)}
        />
      )}
    </div>
  );
}

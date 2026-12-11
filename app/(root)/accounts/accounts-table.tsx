"use client";

import * as React from "react";
import Link from "next/link";
import { Archive, ArchiveRestore, MoreHorizontal, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { ActionForm, SubmitButton } from "@/ui/action-form";
import { InstitutionMark } from "@/ui/provider-picker";
import { Panel } from "@/components/ui/page-shell";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ActionCell, TextCell } from "@/components/ui/data-cell";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { count } from "@/core/format";
import {
  bulkCloseAccountsAction,
  closeCashAccountAction,
  deleteEmptyCashAccountAction,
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
}

/**
 * The account list.
 *
 * Client-side only for the tick boxes: the rows themselves are filtered and
 * sorted on the server, so what is on screen is what the query returned rather
 * than a subset the browser chose to reveal.
 */
export default function AccountsTable({ rows }: { rows: readonly AccountRow[] }) {
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(new Set());

  const closable = React.useMemo(
    () => rows.filter((row) => !row.isSystem && !row.isClosed).map((row) => row.id),
    [rows],
  );
  const effective = React.useMemo(
    () => closable.filter((id) => selected.has(id)),
    [closable, selected],
  );
  const allSelected = closable.length > 0 && effective.length === closable.length;

  return (
    <>
      {effective.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-(--accent)/30 bg-(--accent)/5 px-4 py-3">
          <p className="text-xs font-medium text-(--fg)">
            {effective.length} account{effective.length === 1 ? "" : "s"} selected
          </p>
          <ActionForm
            action={bulkCloseAccountsAction}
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
              <SubmitButton icon={<Archive aria-hidden />} className="h-9 px-3 text-xs">
                Close selected
              </SubmitButton>
            </>
          </ActionForm>
          <Button type="button" variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
        </div>
      )}

      <Panel title="Your accounts" flush>
          <Table aria-label="Cash accounts, with kind, currency and derived balance">
            <TableHeader>
              <TableRow>
                <TableHead>
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-(--accent)"
                    checked={allSelected}
                    ref={(node) => {
                      if (node) node.indeterminate = effective.length > 0 && !allSelected;
                    }}
                    disabled={closable.length === 0}
                    onChange={() => setSelected(allSelected ? new Set() : new Set(closable))}
                    aria-label="Select all open accounts"
                  />
                </TableHead>
                <TableHead>Account</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead>Currency</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Last entry</TableHead>
                <TableHead className="text-right">Balance</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow
                  key={row.id}
                  aria-selected={selected.has(row.id) || undefined}
                  className={cn(selected.has(row.id) && "bg-(--accent)/5")}
                >
                  <TableCell>
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-(--accent)"
                      checked={selected.has(row.id)}
                      disabled={row.isSystem || row.isClosed}
                      onChange={() =>
                        setSelected((current) => {
                          const next = new Set(current);
                          if (next.has(row.id)) next.delete(row.id);
                          else next.add(row.id);
                          return next;
                        })
                      }
                      aria-label={`Select ${row.name}`}
                    />
                  </TableCell>
                  <TableCell>
                    <Link
                      href={`/accounts/${row.id}`}
                      className="group flex items-center gap-3"
                    >
                      <InstitutionMark institution={row.institution} />
                      <span>
                        <span className="block font-medium text-(--fg) group-hover:text-(--accent)">
                          {row.name}
                        </span>
                        <span className="block text-xs text-(--fg-muted)">
                          {row.institution ?? row.code}
                          {row.suffix && ` · ending ${row.suffix}`}
                          {` · ${count(row.postingCount)} ${row.postingCount === 1 ? "entry" : "entries"}`}
                        </span>
                      </span>
                    </Link>
                  </TableCell>
                  <TextCell>{row.kind}</TextCell>
                  <TextCell>{row.currency}</TextCell>
                  <TextCell>{row.isClosed ? "Closed" : "Active"}</TextCell>
                  <TextCell className="tabular-nums">{row.lastPostedOn ?? "—"}</TextCell>
                  <TextCell className="text-right tabular-nums">{row.balance}</TextCell>
                  <ActionCell>
                    <RowActions row={row} />
                  </ActionCell>
                </TableRow>
              ))}
              {rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={8} className="py-10 text-center text-(--fg-muted)">
                    No accounts match this filter.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
      </Panel>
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
  // Delete, on the row, only for an account with nothing posted to it: there is
  // nothing to lose. Deleting an account *with* history stays on the detail page.
  const canDelete = !row.isSystem && row.postingCount === 0;
  if (!canClose && !canReopen && !canDelete) return null;

  return (
    <div className="flex justify-end">
      <div ref={formsRef} hidden>
        {canClose && (
          <ActionForm
            action={closeCashAccountAction}
            fields={{ accountId: row.id }}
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
        {canDelete && (
          <ActionForm
            action={deleteEmptyCashAccountAction}
            fields={{ accountId: row.id }}
            confirm={{
              title: `Delete ${row.name}?`,
              body: "Nothing has ever been posted to this account, so nothing is lost.",
              confirmLabel: "Delete it",
              tone: "danger",
            }}
          >
            <button type="submit" data-action="delete" tabIndex={-1} />
          </ActionForm>
        )}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${row.name}`}>
            <MoreHorizontal aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {canClose && (
            <DropdownMenuItem onSelect={() => press("close")}>
              <Archive aria-hidden />
              Close account
            </DropdownMenuItem>
          )}
          {canReopen && (
            <DropdownMenuItem onSelect={() => press("reopen")}>
              <ArchiveRestore aria-hidden />
              Reopen account
            </DropdownMenuItem>
          )}
          {canDelete && (
            <DropdownMenuItem variant="destructive" onSelect={() => press("delete")}>
              <Trash2 aria-hidden />
              Delete account
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

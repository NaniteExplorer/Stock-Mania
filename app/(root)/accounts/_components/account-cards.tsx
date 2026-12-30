"use client";

import * as React from "react";
import Link from "next/link";
import { Archive, ArchiveRestore, Banknote, MoreHorizontal } from "lucide-react";
import { cn } from "@/lib/utils";
import { Currency, Money } from "@/core/money";
import { formatMoney } from "@/ui/format";
import { ActionForm, SubmitButton } from "@/ui/action-form";
import { InstitutionMark } from "@/ui/provider-picker";
import { findFinancialProvider } from "@/ui/providers";
import styles from "@/ui/accounts/accounts.module.css";
import v3 from "@/ui/accounts/accounts-v3.module.css";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { accountMeta, formatEntryDate, letterFor } from "../accounts-view";
import { AccountResetDialog, type AccountResetMode } from "../account-reset-dialog";
import { AccountResetMenuItems } from "../account-reset-menu";
import type { FreshnessLineView } from "../freshness-line";
import { bulkCloseAccountsAction, closeCashAccountAction, reopenCashAccountAction } from "../actions";

export interface AccountRow {
  id: string;
  name: string;
  code: string;
  institution: string | null;
  suffix: string | null;
  kind: string;
  /** Stored subtype (BANK, SAVINGS, WALLET, CASH) — picks the tile. */
  subtype: string | null;
  currency: string;
  isClosed: boolean;
  isSystem: boolean;
  postingCount: number;
  lastPostedOn: string | null;
  balance: string;
  imports: number;
  importedEntries: number;
  freshness: FreshnessLineView;
  /** Days from the last statement date to today; null when never imported. */
  daysBehind: number | null;
  /** 90 daily balances (minor-unit strings); absent for accounts outside analytics. */
  sparkline?: readonly string[];
  /** 90-day balance change in minor units, computed on the server. */
  change?: string;
}

export interface AccountGroupView {
  kind: string;
  label: string;
  subtotal: string;
  rows: AccountRow[];
}

/** Statement-age thresholds for the freshness bar (STALE_AFTER_DAYS is 45 in the domain). */
const FRESH_DAYS = 15;
const STALE_DAYS = 45;
const BAR_SPAN_DAYS = 60;

/**
 * Account cards (money-pages-v3-redesign 1.4): a totals strip per kind, then one
 * grid of cards, each with its own 90-day chart, statement freshness and actions.
 * Client-side only for the selection; rows arrive filtered, sorted and grouped.
 */
export default function AccountCards({ groups }: { groups: readonly AccountGroupView[] }) {
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(new Set());
  const rows = React.useMemo(() => groups.flatMap((group) => group.rows), [groups]);
  const closable = React.useMemo(() => rows.filter((row) => !row.isSystem && !row.isClosed).map((row) => row.id), [rows]);
  const effective = React.useMemo(() => closable.filter((id) => selected.has(id)), [closable, selected]);
  const allSelected = closable.length > 0 && effective.length === closable.length;
  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <section className={v3.cardsSection} aria-labelledby="your-accounts">
      <div className={v3.totals}>
        {groups.map((group) => (
          <div key={group.kind} className={v3.totalCell}>
            <span className={v3.eyebrow}>{group.label} · {group.rows.length}</span>
            <span className={`${v3.totalValue} ${v3.num}`}>{group.subtotal}</span>
          </div>
        ))}
        {closable.length > 0 && (
          <div className={v3.selectCell}>
            <label className={v3.selectAll}>
              <input
                type="checkbox"
                className={styles.check}
                checked={allSelected}
                ref={(node) => {
                  if (node) node.indeterminate = effective.length > 0 && !allSelected;
                }}
                onChange={() => setSelected(allSelected ? new Set() : new Set(closable))}
                aria-label="Select all open accounts"
              />
              {effective.length > 0 ? `${effective.length} selected` : "Select to close several"}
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
                  Clear
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <h2 id="your-accounts" className={v3.srOnly}>Your accounts</h2>
      <ul className={v3.cardGrid}>
        {rows.map((row) => (
          <AccountCard key={row.id} row={row} selected={selected.has(row.id)} onToggle={() => toggle(row.id)} />
        ))}
      </ul>
    </section>
  );
}

function AccountTile({ row }: { row: AccountRow }) {
  if (row.subtype === "CASH") {
    return (
      <span className={cn(v3.tile, v3.tileCash)} aria-hidden>
        <Banknote size={20} strokeWidth={1.6} />
      </span>
    );
  }
  return (
    <span className={v3.tile} aria-hidden>
      {findFinancialProvider(row.institution) ? <InstitutionMark institution={row.institution} /> : letterFor(row.name)}
    </span>
  );
}

/** 90-day area chart. Plain SVG; numbers only scale the drawing. */
function CardChart({ values, label, down }: { values: readonly string[]; label: string; down: boolean }) {
  if (values.length < 2) return <div className={v3.chartEmpty} aria-hidden />;
  const nums = values.map(Number);
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = max - min || 1;
  const pts = nums.map((v, i) => `${((i / (nums.length - 1)) * 300).toFixed(1)},${(60 - ((v - min) / span) * 54).toFixed(1)}`);
  return (
    <svg className={v3.cardChart} viewBox="0 0 300 64" preserveAspectRatio="none" role="img" aria-label={label}>
      <polygon points={`0,64 ${pts.join(" ")} 300,64`} className={down ? v3.areaDown : v3.areaUp} />
      <polyline points={pts.join(" ")} className={down ? v3.lineDown : v3.lineUp} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function FreshnessBar({ row }: { row: AccountRow }) {
  if (row.daysBehind === null) return <p className={v3.freshNone}>{row.freshness.label}</p>;
  const days = row.daysBehind;
  const tone = days <= FRESH_DAYS ? v3.fresh : days <= STALE_DAYS ? v3.aging : v3.stale;
  const width = Math.max(2, Math.min(100, (days / BAR_SPAN_DAYS) * 100));
  return (
    <div className={v3.freshBlock}>
      <div className={v3.freshHead}>
        <span>{row.freshness.label.split(" · ").pop()}</span>
        <span className={cn(v3.num, tone)}>
          {row.freshness.source === "sync" ? (days === 0 ? "Up to date" : `${days}d since sync`) : `${days}d behind`}
        </span>
      </div>
      <svg className={v3.freshBar} viewBox="0 0 100 3" preserveAspectRatio="none" aria-hidden>
        <rect x="0" y="0" width="100" height="3" className={v3.freshTrack} />
        <rect x="0" y="0" width={width.toFixed(1)} height="3" className={tone} />
      </svg>
    </div>
  );
}

function AccountCard({ row, selected, onToggle }: { row: AccountRow; selected: boolean; onToggle: () => void }) {
  const lastEntry = formatEntryDate(row.lastPostedOn);
  const change = row.change ? Money.fromMinor(BigInt(row.change), Currency.of(row.currency)) : null;
  const down = change ? change.isNegative : false;
  const due = row.freshness.stale && !row.isClosed;
  return (
    <li className={cn(v3.card, due && v3.cardDue, selected && v3.cardSelected, row.isClosed && v3.cardClosed)}>
      <div className={v3.cardHead}>
        <input
          type="checkbox"
          className={styles.check}
          checked={selected}
          disabled={row.isSystem || row.isClosed}
          onChange={onToggle}
          aria-label={`Select ${row.name}`}
        />
        <AccountTile row={row} />
        <Link href={`/accounts/${row.id}`} className={v3.cardName}>
          <span className={v3.name}>
            {row.name}
            {row.isClosed && <span className={styles.tag}>Closed</span>}
          </span>
          <span className={v3.meta}>{row.kind} · {accountMeta({ institution: null, suffix: row.suffix, entries: row.postingCount })}</span>
        </Link>
        <RowActions row={row} />
      </div>
      <div className={v3.cardFigures}>
        <span className={`${v3.cardBalance} ${v3.num}`}>{row.balance}</span>
        {change && (
          <span className={cn(v3.num, v3.change, down ? v3.down : v3.up)}>
            {down ? "▼" : "▲"} {formatMoney(change.abs(), 0)} · 90d
          </span>
        )}
      </div>
      {row.sparkline && <CardChart values={row.sparkline} label={`${row.name}, balance over the last 90 days`} down={down} />}
      <div className={v3.cardFoot}>
        <FreshnessBar row={row} />
        <div className={v3.cardFootRow}>
          <span className={v3.meta}>{lastEntry ? `Last entry ${lastEntry}` : "No entries yet"}</span>
          {due ? (
            row.freshness.source === "sync" ? (
              <Link href={`/imports?account=${row.id}`} className={v3.cta}>Sync again</Link>
            ) : (
              <Link href={`/imports?account=${row.id}#upload`} className={v3.cta}>Import next</Link>
            )
          ) : (
            <Link href={`/accounts/${row.id}`} className={v3.ghost}>Open</Link>
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * Close / Reopen / Clear / Delete behind one overflow button. The forms live
 * outside the menu (it unmounts on close); the item presses the hidden submit.
 */
function RowActions({ row }: { row: AccountRow }) {
  const formsRef = React.useRef<HTMLDivElement>(null);
  const press = (key: string) => {
    window.setTimeout(() => {
      formsRef.current?.querySelector<HTMLButtonElement>(`button[data-action="${key}"]`)?.click();
    }, 0);
  };
  const canClose = !row.isSystem && !row.isClosed;
  const canReopen = !row.isSystem && row.isClosed;
  const canReset = !row.isSystem;
  const [resetMode, setResetMode] = React.useState<AccountResetMode | null>(null);
  if (!canClose && !canReopen && !canReset) return <span />;

  return (
    <div className={v3.cardMenu}>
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

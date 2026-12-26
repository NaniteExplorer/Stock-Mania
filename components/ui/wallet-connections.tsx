"use client";

import * as React from "react";
import Link from "next/link";
import { Button } from "./button";
import { Checkbox } from "./checkbox";
import { Dropdown } from "./dropdown";
import { SearchInput } from "./search-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "./dialog";
import { StatusBadge } from "./status-badge";
import type { ActionState } from "@/ui/action-state";
import type { WalletSettingsView } from "@/ui/wallet/wallet-settings-view";
import { connectionPayload, connectionTotal, exactWalletMoney, initialConnections, connectionIneligibility } from "@/ui/wallet/connection-draft";
import styles from "@/ui/wallet/wallet-sync.module.css";
import shell from "@/ui/shell/shell.module.css";

import { useKeptForm } from "@/ui/use-kept-form";
type Connected = Extract<WalletSettingsView, { connected: true }>;
const POLICY = "policy:";
type SaveAction = (previous: ActionState, form: FormData) => Promise<ActionState>;

/** Friendly label for a raw Wallet account type ("CreditCard" -> "Credit card"); fallback Title Case. */
const TYPE_LABELS: Record<string, string> = {
  General: "General", Cash: "Cash", CurrentAccount: "Current account", SavingAccount: "Savings account",
  CreditCard: "Credit card", Loan: "Loan", Mortgage: "Mortgage", Insurance: "Insurance", Investment: "Investment",
  Bonus: "Bonus", Overdraft: "Overdraft",
};
export function walletTypeLabel(type: string): string {
  if (TYPE_LABELS[type]) return TYPE_LABELS[type];
  const words = type.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Account";
}
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const UNKNOWN = "—";

/** Destination-first connections editor. Figures stay behind each account's disclosure; drafts commit in one batch. */
export function WalletConnections({ view, saveAction, disabled }: { view: Connected; saveAction: SaveAction; disabled: boolean }) {
  const [open, setOpen] = React.useState(false);
  const [notice, setNotice] = React.useState("");
  const linked = view.accounts.filter((a) => a.koshAccountId).length;
  return <div className={styles.stack}>
    <div className={styles.connectionHeading}>
      <div><p className={styles.eyebrow}>Account mapping</p><p className={styles.body}>{plural(linked, "Wallet account", "Wallet accounts")} into {plural(view.groups.length, "Kosh account", "Kosh accounts")}</p></div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild><Button type="button" variant="outline" disabled={disabled}>Manage mapping</Button></DialogTrigger>
        {open && <ConnectionEditor view={view} saveAction={saveAction} onSaved={(message) => { setNotice(message); setOpen(false); }} onCancel={() => setOpen(false)} />}
      </Dialog>
    </div>
    <p role="status" aria-live="polite" className={styles.ok}>{notice}</p>
    {!linked && <p className={styles.meta}>Choose the Wallet accounts to bring into Kosh.</p>}
    <div className={styles.groupList}>
      {view.groups.map((group) => {
        const mismatch = BigInt(group.mismatchMinor);
        const absMismatch = mismatch < 0n ? -mismatch : mismatch;
        const matched = group.complete && mismatch === 0n;
        // Kosh rounds each synced transaction to the paisa; Wallet sums unrounded values. A gap under ₹1 is shown as rounding, never hidden.
        const rounding = group.complete && mismatch !== 0n && absMismatch < 100n;
        return <details key={group.koshAccountId} className={styles.group}>
          <summary className={styles.groupSummary}>
            <span><span className={styles.name}>{group.name}</span><span className={styles.meta}>{plural(group.memberIds.length, "linked account", "linked accounts")}{group.liability ? " · Debt" : ""}</span></span>
            <span className={styles.groupAmount}><StatusBadge tone={matched || rounding ? "gain" : "warning"}>{matched ? "Matched" : rounding ? "Matched · rounding" : "Needs review"}</StatusBadge></span>
          </summary>
          <div className={styles.memberList}>
            <div className={styles.memberRow}><span>Wallet balance</span><span className={styles.num}>{group.complete ? exactWalletMoney(group.walletBalanceMinor, group.currency) : "Incomplete snapshot"}</span></div>
            <div className={styles.memberRow}><span>Kosh balance</span><span className={styles.num}>{exactWalletMoney(group.koshBalanceMinor, group.currency)}</span></div>
            {group.complete && mismatch !== 0n && <div className={styles.memberRow}><span>{rounding ? "Difference (paisa rounding)" : "Difference"}</span><span className={styles.num}>{mismatch < 0n ? "−" : "+"}{exactWalletMoney((mismatch < 0n ? -mismatch : mismatch).toString(), group.currency)}</span></div>}
            {view.accounts.filter((a) => group.memberIds.includes(a.walletAccountId)).map((a) => <div key={a.walletAccountId} className={styles.memberRow}><span>{a.name}<span className={styles.meta}>{walletTypeLabel(a.type)}{a.archived ? " · Archived" : ""}</span></span><span className={styles.num}>{exactWalletMoney(a.walletBalanceExactMinor, a.currency)}</span></div>)}
            <p className={styles.meta}>From the last Wallet snapshot.{group.liability ? " Signed balance, not the billed amount." : ""}</p>
          </div>
        </details>;
      })}
    </div>
  </div>;
}

function ConnectionEditor({ view, saveAction, onSaved, onCancel }: { view: Connected; saveAction: SaveAction; onSaved: (message: string) => void; onCancel: () => void }) {
  const [draft, setDraft] = React.useState(() => initialConnections(view.accounts));
  const [destination, setDestination] = React.useState(view.groups[0]?.koshAccountId ?? view.koshAccounts[0]?.id ?? "");
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState("all");
  const [review, setReview] = React.useState(false);
  const [confirmed, setConfirmed] = React.useState(false);
  const insurance = view.insurance;
  const [tracking, setTracking] = React.useState<Record<string, string | null>>(() => ({ ...(insurance?.links ?? {}) }));
  const insuranceAccounts = insurance ? view.accounts.filter((a) => /insur/i.test(a.type)) : [];
  const trackingChanged = insuranceAccounts.filter((a) => (tracking[a.walletAccountId] ?? null) !== (insurance?.links[a.walletAccountId] ?? null));
  const policyName = (id: string | null | undefined) => insurance?.policies.find((p) => p.id === id)?.name ?? "Not tracked";
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(async (previous, form) => {
    let result: ActionState;
    try { result = await saveAction(previous ?? { ok: true, message: "" }, form); }
    catch { return { ok: false, message: "Could not save connections. Your draft is still here; try again." }; }
    if (result.ok) onSaved(result.message);
    return result;
  }, null);
  const actionKept = useKeptForm(action, state);
  const target = view.koshAccounts.find((k) => k.id === destination);
  // "policy:<id>" destinations: insurance tracking, spending only. One Wallet insurance account per policy.
  const policyId = destination.startsWith(POLICY) ? destination.slice(POLICY.length) : null;
  const policy = insurance?.policies.find((p) => p.id === policyId) ?? null;
  const tracked = policy ? insuranceAccounts.filter((a) => tracking[a.walletAccountId] === policy.id) : [];
  const selected = view.accounts.filter((a) => draft[a.walletAccountId] === destination);
  const total = target ? connectionTotal(view.accounts, draft, destination, target.currency) : null;
  const changed = view.accounts.filter((a) => (draft[a.walletAccountId] ?? null) !== a.koshAccountId);
  const isChecked = (a: (typeof view.accounts)[number]) => policy ? tracking[a.walletAccountId] === policy.id : draft[a.walletAccountId] === destination;
  const visible = view.accounts.filter((a) => `${a.name} ${a.type}`.toLowerCase().includes(query.trim().toLowerCase()) && (filter === "all" || (filter === "selected" ? isChecked(a) : a.type === filter)));
  const types = [...new Set(view.accounts.map((a) => a.type))];
  return <DialogContent className={`${shell.popTokens} ${styles.connectionDialog}`} showCloseButton={!pending} onEscapeKeyDown={(event) => { if (pending) event.preventDefault(); }} onInteractOutside={(event) => event.preventDefault()}>
    <DialogHeader><p className={styles.eyebrow}>{review ? "Review connections" : "Connect your accounts"}</p><DialogTitle>Map Wallet accounts</DialogTitle><DialogDescription>Link each bank account on its own, or combine cards and loans into one debt account.</DialogDescription></DialogHeader>
    <form {...actionKept} className={styles.dialogForm}>
      <input type="hidden" name="mappings" value={JSON.stringify(connectionPayload(view.accounts, draft))} />
      {insurance && <input type="hidden" name="insurance" value={JSON.stringify(Object.fromEntries(trackingChanged.map((a) => [a.walletAccountId, tracking[a.walletAccountId] ?? null])))} />}
      <div className={styles.dialogBody}>
        {!review ? <>
          <div className={styles.destination}><label htmlFor="wallet-destination" className={styles.label}>Kosh destination</label><Dropdown id="wallet-destination" value={destination} onValueChange={setDestination} disabled={pending} searchable options={[...view.koshAccounts.map((k) => ({ value: k.id, label: k.name, description: `${k.currency} · ${k.liability ? "Debt" : "Asset"}` })), ...(insurance?.policies ?? []).map((p) => ({ value: POLICY + p.id, label: p.name, description: "Insurance · spending only" }))]} /></div>
          {policy && <div className={styles.preview} aria-live="polite"><div><p className={styles.eyebrow}>Insurance · spending only</p><p className={styles.heroValue}>{tracked[0] ? exactWalletMoney(tracked[0].walletBalanceExactMinor, tracked[0].currency) : UNKNOWN}</p><p className={styles.meta}>{tracked[0]?.name ?? "Not linked"} · {policy.name}</p></div><p className={styles.meta}>Pick the Wallet account holding this policy&apos;s premiums. Never counts in net worth.</p></div>}
          {!target && !policy && <p className={styles.body}>Add a Kosh account first, then return to connect it. <Link href="/accounts" className={styles.accountLink}>Open accounts</Link></p>}
          {target && <div className={styles.preview} aria-live="polite"><div><p className={styles.eyebrow}>Selected Wallet balance</p><p className={styles.heroValue}>{total === null ? UNKNOWN : exactWalletMoney(total, target.currency)}</p><p className={styles.meta}>{selected.length} selected · {target.name}</p></div><p className={styles.meta}>{target.liability ? "Signed balances are summed; not the billed amount." : "Bank and cash accounts link one to one."}</p></div>}
          <div className={styles.filterRow}><SearchInput aria-label="Search Wallet accounts" placeholder="Search Wallet accounts" value={query} onChange={(event) => setQuery(event.target.value)} /><Dropdown aria-label="Filter Wallet accounts" value={filter} onValueChange={setFilter} options={[{ value: "all", label: "All types" }, { value: "selected", label: "Selected" }, ...types.map((type) => ({ value: type, label: walletTypeLabel(type) }))]} /></div>
          <div className={styles.accountChoices} aria-label="Wallet accounts">
            {visible.length === 0 && <p className={styles.body}>No accounts match. Try another search or filter.</p>}
            {visible.map((a) => {
              if (policy) {
                const checked = tracking[a.walletAccountId] === policy.id;
                const other = policyName(tracking[a.walletAccountId]);
                const reason = !/insur/i.test(a.type) ? "only Insurance accounts" : draft[a.walletAccountId] ? "connected to a Kosh account" : tracked.length > 0 && !checked ? "this policy tracks one account" : null;
                return <div key={a.walletAccountId} className={styles.accountChoice} data-selected={checked || undefined}>
                  <Checkbox checked={checked} disabled={pending || (!checked && !!reason)} label={a.name} description={`${walletTypeLabel(a.type)} · ${a.currency}${reason && !checked ? ` · ${reason}` : tracking[a.walletAccountId] && !checked ? ` · tracked for ${other}` : ""}`} onChange={(event) => { const on = event.target.checked; setTracking((previous) => ({ ...previous, [a.walletAccountId]: on ? policy.id : null })); setConfirmed(false); }} />
                  <span className={styles.num}>{exactWalletMoney(a.walletBalanceExactMinor, a.currency)}</span>
                </div>;
              }
              const checked = draft[a.walletAccountId] === destination;
              const assigned = view.koshAccounts.find((k) => k.id === draft[a.walletAccountId]);
              const reason = tracking[a.walletAccountId] ? `tracked for ${policyName(tracking[a.walletAccountId])}` : target ? connectionIneligibility(a, target, selected) : "choose a destination";
              return <div key={a.walletAccountId} className={styles.accountChoice} data-selected={checked || undefined}>
                <Checkbox checked={checked} disabled={pending || !target || (!checked && !!reason)} label={a.name} description={`${walletTypeLabel(a.type)} · ${a.currency}${a.archived ? " · archived" : ""}${reason && !checked ? ` · ${reason}` : assigned && !checked ? ` · linked to ${assigned.name}` : ""}`} onChange={(event) => { const nextChecked = event.target.checked; setDraft((previous) => ({ ...previous, [a.walletAccountId]: nextChecked ? destination : null })); setConfirmed(false); }} />
                <span className={styles.num}>{exactWalletMoney(a.walletBalanceExactMinor, a.currency)}</span>
              </div>;
            })}
          </div>
          {insuranceAccounts.length > 0 && <p className={styles.meta}>Insurance: pick a policy as the destination, then tick its Wallet account.</p>}
          {view.insurance === undefined && view.accounts.some((a) => /insur/i.test(a.type)) && <p className={styles.err}>Insurance policies could not be read. Reload to try again.</p>}
          <p className={styles.meta}>Pick independent balances only, so no debt is counted twice.</p>
        </> : <>
          <StatusBadge tone="neutral">{changed.length + trackingChanged.length} {changed.length + trackingChanged.length === 1 ? "change" : "changes"}</StatusBadge>
          {changed.map((a) => <div key={a.walletAccountId} className={styles.memberRow}><span>{a.name}<span className={styles.meta}>{view.koshAccounts.find((k) => k.id === a.koshAccountId)?.name ?? "Not linked"} → {view.koshAccounts.find((k) => k.id === draft[a.walletAccountId])?.name ?? "Not linked"}</span></span><span className={styles.num}>{exactWalletMoney(a.walletBalanceExactMinor, a.currency)}</span></div>)}
          {trackingChanged.map((a) => <div key={`ins-${a.walletAccountId}`} className={styles.memberRow}><span>{a.name}<span className={styles.meta}>Insurance: {policyName(insurance?.links[a.walletAccountId])} → {policyName(tracking[a.walletAccountId])}</span></span><span className={styles.num}>{exactWalletMoney(a.walletBalanceExactMinor, a.currency)}</span></div>)}
          <p className={styles.meta}>Applies from the next sync. Kosh explains if a change cannot be saved safely.</p>
          <Checkbox checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} disabled={pending} label="These are independent balances, with no account counted twice." />
        </>}
        {!review && changed.length + trackingChanged.length === 0 && <p className={styles.meta} aria-live="polite">No changes yet. Ticked accounts are already saved{policy && tracked[0] ? `: ${tracked[0].name} is tracked for ${policy.name}` : ""}.</p>}
        {state && !state.ok && <p role="alert" className={styles.err}>{state.message}</p>}
      </div>
      <DialogFooter className={styles.dialogActions}>
        <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>Cancel</Button>
        {review ? <><Button type="button" variant="outline" disabled={pending} onClick={() => setReview(false)}>Back</Button><Button type="submit" loading={pending} disabled={pending || !confirmed || changed.length + trackingChanged.length === 0}>{pending ? "Saving…" : "Save connections"}</Button></> : <Button type="button" disabled={(!target && trackingChanged.length === 0) || changed.length + trackingChanged.length === 0 || pending} onClick={() => setReview(true)}>Review changes</Button>}
      </DialogFooter>
    </form>
  </DialogContent>;
}

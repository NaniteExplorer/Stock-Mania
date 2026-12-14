"use client";

import * as React from "react";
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

type Connected = Extract<WalletSettingsView, { connected: true }>;
const POLICY = "policy:";
type SaveAction = (previous: ActionState, form: FormData) => Promise<ActionState>;

/** Destination-first connections editor. Draft changes are committed in one batch. */
export function WalletConnections({ view, saveAction, disabled }: { view: Connected; saveAction: SaveAction; disabled: boolean }) {
  const [open, setOpen] = React.useState(false);
  const [notice, setNotice] = React.useState("");
  const linked = view.accounts.filter((a) => a.koshAccountId).length;
  return <div className={styles.stack}>
    <div className={styles.connectionHeading}>
      <div><p className={styles.eyebrow}>Your connections</p><p className={styles.body}>{linked} Wallet {linked === 1  ?  "account" : "accounts"}  /  {view.groups.length} Kosh {view.groups.length === 1  ?  "destination" : "destinations"}</p></div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild><Button type="button" disabled={disabled}>Manage connections</Button></DialogTrigger>
        {open && <ConnectionEditor view={view} saveAction={saveAction} onSaved={(message) => { setNotice(message); setOpen(false); }} onCancel={() => setOpen(false)} />}
      </Dialog>
    </div>
    <p role="status" aria-live="polite" className={styles.ok}>{notice}</p>
    {!linked && <p className={styles.body}>Choose the Wallet accounts you want to bring into Kosh.</p>}
    <div className={styles.groupList}>
      {view.groups.map((group) => <details key={group.koshAccountId} className={styles.group}>
        <summary className={styles.groupSummary}>
          <span><span className={styles.name}>{group.name}</span><span className={styles.meta}>{group.memberIds.length} linked {group.memberIds.length === 1  ?  "account" : "accounts"}  /  {group.liability  ?  "Combined debt balance" : "Account balance"}</span></span>
          <span className={styles.groupAmount}>{group.complete ? exactWalletMoney(group.walletBalanceMinor, group.currency) : "Incomplete account snapshot"}<span className={styles.meta}>{BigInt(group.mismatchMinor) === 0n  ?  "Matches Kosh" : `Difference ${exactWalletMoney(BigInt(group.mismatchMinor) < 0n  ?  (-BigInt(group.mismatchMinor)).toString() : group.mismatchMinor, group.currency)}`}</span></span>
        </summary>
        <div className={styles.memberList}>
          {view.accounts.filter((a) => group.memberIds.includes(a.walletAccountId)).map((a) => <div key={a.walletAccountId} className={styles.memberRow}><span>{a.name}<span className={styles.meta}>{a.type}{a.archived  ?  "  /  archived" : ""}</span></span><span className={styles.num}>{exactWalletMoney(a.walletBalanceExactMinor, a.currency)}</span></div>)}
          <p className={styles.meta}>Kosh balance: {exactWalletMoney(group.koshBalanceMinor, group.currency)}. Figures reflect the last fetched Wallet snapshot.</p>
          {group.liability && <p className={styles.meta}>Signed outstanding balance; a positive credit can offset debt. Billing dates, minimum payments and loan terms are not combined.</p>}
        </div>
      </details>)}
    </div>
  </div>;
}

function ConnectionEditor({ view, saveAction, onSaved, onCancel }: { view: Connected; saveAction: SaveAction; onSaved: (message: string) => void; onCancel: () => void }) {
  const [draft, setDraft] = React.useState(() => initialConnections(view.accounts));
  const [destination, setDestination] = React.useState(view.groups[0] ?.koshAccountId  ??  view.koshAccounts[0] ?.id  ??  "");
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
    try { result = await saveAction(previous  ??  { ok: true, message: "" }, form); }
    catch { return { ok: false, message: "Could not save connections. Your draft is still here; try again." }; }
    if (result.ok) onSaved(result.message);
    return result;
  }, null);
  const target = view.koshAccounts.find((k) => k.id === destination);
  // "policy:<id>" destinations: insurance tracking, spending only. One Wallet insurance account per policy.
  const policyId = destination.startsWith(POLICY) ? destination.slice(POLICY.length) : null;
  const policy = insurance?.policies.find((p) => p.id === policyId) ?? null;
  const tracked = policy ? insuranceAccounts.filter((a) => tracking[a.walletAccountId] === policy.id) : [];
  const selected = view.accounts.filter((a) => draft[a.walletAccountId] === destination);
  const total = target  ?  connectionTotal(view.accounts, draft, destination, target.currency) : null;
  const changed = view.accounts.filter((a) => (draft[a.walletAccountId]  ??  null) !== a.koshAccountId);
  const isChecked = (a: (typeof view.accounts)[number]) => policy ? tracking[a.walletAccountId] === policy.id : draft[a.walletAccountId] === destination;
  const visible = view.accounts.filter((a) => `${a.name} ${a.type}`.toLowerCase().includes(query.trim().toLowerCase()) && (filter === "all" || (filter === "selected"  ?  isChecked(a) : a.type === filter)));
  const types = [...new Set(view.accounts.map((a) => a.type))];
  return <DialogContent className={`${shell.popTokens} ${styles.connectionDialog}`} showCloseButton={!pending} onEscapeKeyDown={(event) => { if (pending) event.preventDefault(); }} onInteractOutside={(event) => event.preventDefault()}>
    <DialogHeader><p className={styles.eyebrow}>{review  ?  "Review connections" : "Connect your accounts"}</p><DialogTitle>One clear view of your money.</DialogTitle><DialogDescription>Keep bank accounts separate, or combine selected cards and loans into one debt account.</DialogDescription></DialogHeader>
    <form action={action} className={styles.dialogForm}>
      <input type="hidden" name="mappings" value={JSON.stringify(connectionPayload(view.accounts, draft))} />
      {insurance && <input type="hidden" name="insurance" value={JSON.stringify(Object.fromEntries(trackingChanged.map((a) => [a.walletAccountId, tracking[a.walletAccountId] ?? null])))} />}
      <div className={styles.dialogBody}>
        {!review  ?  <>
          <div className={styles.destination}><label htmlFor="wallet-destination" className={styles.label}>Kosh destination</label><Dropdown id="wallet-destination" value={destination} onValueChange={setDestination} disabled={pending} searchable options={[...view.koshAccounts.map((k) => ({ value: k.id, label: k.name, description: `${k.currency}  /  ${k.liability  ?  "Debt" : "Asset"}` })), ...(insurance?.policies ?? []).map((p) => ({ value: POLICY + p.id, label: p.name, description: "Insurance  /  spending only, not net worth" }))]} /></div>
          {policy && <div className={styles.preview} aria-live="polite"><div><p className={styles.eyebrow}>Insurance · spending only</p><p className={styles.heroValue}>{tracked[0] ? exactWalletMoney(tracked[0].walletBalanceExactMinor, tracked[0].currency) : " / "}</p><p className={styles.meta}>{tracked[0]?.name ?? "No Wallet account"}  /  {policy.name}</p></div><p className={styles.meta}>Pick the Wallet insurance account that holds this policy&apos;s premiums. Its payments show on the policy; it is never a Kosh account and never counts in net worth.</p></div>}
          {!target && !policy && <p className={styles.body}>Add a Kosh account first, then return to connect it. <a href="/accounts" className={styles.accountLink}>Open accounts</a></p>}
          {target && <div className={styles.preview} aria-live="polite"><div><p className={styles.eyebrow}>Selected Wallet balance</p><p className={styles.heroValue}>{total === null  ?  " / " : exactWalletMoney(total, target.currency)}</p><p className={styles.meta}>{selected.length} selected  /  {target.name}</p></div><p className={styles.meta}>{target.liability  ?  "Signed balances are added together. This is not the billed amount or minimum payment." : "Bank and cash accounts keep an individual connection."}</p></div>}
          <div className={styles.filterRow}><SearchInput aria-label="Search Wallet accounts" placeholder="Search Wallet accounts" value={query} onChange={(event) => setQuery(event.target.value)} /><Dropdown aria-label="Filter Wallet accounts" value={filter} onValueChange={setFilter} options={[{ value: "all", label: "All types" }, { value: "selected", label: "Selected" }, ...types.map((type) => ({ value: type, label: type }))]} /></div>
          <div className={styles.accountChoices} aria-label="Wallet accounts">
            {visible.length === 0 && <p className={styles.body}>No accounts match. Try another search or filter.</p>}
            {visible.map((a) => {
              if (policy) {
                const checked = tracking[a.walletAccountId] === policy.id;
                const other = policyName(tracking[a.walletAccountId]);
                const reason = !/insur/i.test(a.type) ? "only Insurance accounts" : draft[a.walletAccountId] ? "connected to a Kosh account" : tracked.length > 0 && !checked ? "this policy tracks one account" : null;
                return <div key={a.walletAccountId} className={styles.accountChoice} data-selected={checked || undefined}>
                  <Checkbox checked={checked} disabled={pending || (!checked && !!reason)} label={a.name} description={`${a.type} / ${a.currency}${reason && !checked ? ` / ${reason}` : tracking[a.walletAccountId] && !checked ? ` / tracked for ${other}` : ""}`} onChange={(event) => { const on = event.target.checked; setTracking((previous) => ({ ...previous, [a.walletAccountId]: on ? policy.id : null })); setConfirmed(false); }} />
                  <span className={styles.num}>{exactWalletMoney(a.walletBalanceExactMinor, a.currency)}</span>
                </div>;
              }
              const checked = draft[a.walletAccountId] === destination;
              const assigned = view.koshAccounts.find((k) => k.id === draft[a.walletAccountId]);
              const reason = tracking[a.walletAccountId] ? `tracked for ${policyName(tracking[a.walletAccountId])}` : target  ?  connectionIneligibility(a, target, selected) : "choose a destination";
              return <div key={a.walletAccountId} className={styles.accountChoice} data-selected={checked || undefined}>
                <Checkbox checked={checked} disabled={pending || !target || (!checked && !!reason)} label={a.name} description={`${a.type} / ${a.currency}${a.archived ? " / archived" : ""}${reason && !checked ? ` / ${reason}` : assigned && !checked ? ` / linked to ${assigned.name}` : ""}`} onChange={(event) => { const nextChecked = event.target.checked; setDraft((previous) => ({ ...previous, [a.walletAccountId]: nextChecked  ?  destination : null })); setConfirmed(false); }} />
                <span className={styles.num}>{exactWalletMoney(a.walletBalanceExactMinor, a.currency)}</span>
              </div>;
            })}
          </div>
          {insuranceAccounts.length > 0 && <p className={styles.meta}>Insurance accounts: choose a policy under Kosh destination, then tick its Wallet account. Spending only, never in net worth.</p>}
          {view.insurance === undefined && view.accounts.some((a) => /insur/i.test(a.type)) && <p className={styles.err}>Your insurance policies could not be read, so insurance tracking is unavailable. Reload to try again.</p>}
          <p className={styles.meta}>Select independent balances only. If an account already totals your other cards or loans, choose that total or its members to avoid counting debt twice.</p>
        </> : <>
          <StatusBadge tone="neutral">{changed.length + trackingChanged.length} {changed.length + trackingChanged.length === 1  ?  "change" : "changes"}</StatusBadge>
          {changed.map((a) => <div key={a.walletAccountId} className={styles.memberRow}><span>{a.name}<span className={styles.meta}>{view.koshAccounts.find((k) => k.id === a.koshAccountId) ?.name  ??  "Not connected"} to {view.koshAccounts.find((k) => k.id === draft[a.walletAccountId]) ?.name  ??  "Not connected"}</span></span><span className={styles.num}>{exactWalletMoney(a.walletBalanceExactMinor, a.currency)}</span></div>)}
          {trackingChanged.map((a) => <div key={`ins-${a.walletAccountId}`} className={styles.memberRow}><span>{a.name}<span className={styles.meta}>Insurance: {policyName(insurance?.links[a.walletAccountId])} to {policyName(tracking[a.walletAccountId])}</span></span><span className={styles.num}>{exactWalletMoney(a.walletBalanceExactMinor, a.currency)}</span></div>)}
          <p className={styles.body}>Saving changes the next sync. Changing or removing a connection with imported history requires an audited migration. Kosh will explain if a change cannot be saved safely.</p>
          <p className={styles.meta}>Combined debt balances do not create shared card billing dates, limits, minimum payments or loan schedules.</p>
          <Checkbox checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} disabled={pending} label="These are independent balances, with no account counted twice." />
        </>}
        {!review && changed.length + trackingChanged.length === 0 && <p className={styles.meta} aria-live="polite">No changes yet. Ticked accounts are already saved{policy && tracked[0] ? `: ${tracked[0].name} is tracked for ${policy.name}` : ""}.</p>}
        {state && !state.ok && <p role="alert" className={styles.err}>{state.message}</p>}
      </div>
      <DialogFooter className={styles.dialogActions}>
        <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>Cancel</Button>
        {review  ?  <><Button type="button" variant="outline" disabled={pending} onClick={() => setReview(false)}>Back</Button><Button type="submit" loading={pending} disabled={pending || !confirmed || changed.length + trackingChanged.length === 0}>{pending  ?  "Saving / " : "Save connections"}</Button></> : <Button type="button" disabled={(!target && trackingChanged.length === 0) || changed.length + trackingChanged.length === 0 || pending} onClick={() => setReview(true)}>Review changes</Button>}
      </DialogFooter>
    </form>
  </DialogContent>;
}

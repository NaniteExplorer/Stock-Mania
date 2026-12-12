"use client";

import * as React from "react";
import { Eye, EyeOff } from "lucide-react";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Dropdown } from "@/components/ui/dropdown";
import { StatusBadge } from "@/components/ui/status-badge";
import type { ActionState } from "@/ui/action-state";
import type { WalletSettingsView } from "@/ui/wallet/wallet-settings-view";
import styles from "@/ui/wallet/wallet-sync.module.css";
import {
  connectWalletAction, disconnectWalletAction, setWalletIntervalAction,
  setWalletMappingAction, syncWalletNowAction, applyHeldRemovalsAction,
} from "./actions";
import { WALLET_INTERVALS, istTime, mismatchLabel, money, relativeTime, resultSummary } from "./labels";

type Act = (prev: ActionState, form: FormData) => Promise<ActionState>;
const IDLE: ActionState = { ok: true, message: "" };
// null until the first submit, so no status line shows before the user acts.
const useAct = (fn: Act) =>
  React.useActionState<ActionState | null, FormData>((prev, form) => fn(prev ?? IDLE, form), null);

function Note({ state }: { state: ActionState | null }) {
  return (
    <p role="status" aria-live="polite" className={state ? (state.ok ? styles.ok : styles.err) : styles.note}>
      {state?.message}
    </p>
  );
}

/** Settings → Wallet sync. All data arrives from `getWalletSettings()`; the token never does. */
export default function WalletSyncSection({ view }: { view: WalletSettingsView }) {
  return view.connected ? <Connected view={view} /> : <Connect />;
}

function Connect() {
  const [state, action, pending] = useAct(connectWalletAction);
  const [show, setShow] = React.useState(false);
  return (
    <form action={action} className={styles.stack}>
      <ol className={styles.body}>
        <li>1. Open BudgetBakers Wallet (app or web) → Settings → REST API.</li>
        <li>2. Create a token and copy it.</li>
        <li>3. Paste it below. Kosh checks it with Wallet, then stores it encrypted — it is never shown again.</li>
      </ol>
      <Field name="token" label="API token" error={state?.fieldErrors?.token?.[0]}>
        {(props) => (
          <div className="relative">
            <Input {...props} name="token" type={show ? "text" : "password"} autoComplete="off"
              spellCheck={false} required className="pr-11" placeholder="Wallet REST API token" />
            <Button type="button" variant="ghost" size="icon" onClick={() => setShow((v) => !v)}
              aria-label={show ? "Hide token" : "Show token"} aria-pressed={show}
              className="absolute inset-y-0 right-0 h-full w-11 rounded-none text-(--fg-muted) hover:text-(--fg)">
              {show ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
            </Button>
          </div>
        )}
      </Field>
      <div className={styles.row}>
        <Button type="submit" loading={pending} disabled={pending}>{pending ? "Connecting…" : "Connect"}</Button>
        <Note state={state} />
      </div>
    </form>
  );
}

type ConnectedView = Extract<WalletSettingsView, { connected: true }>;

function Connected({ view }: { view: ConnectedView }) {
  const [syncState, syncAction, syncing] = useAct(syncWalletNowAction);
  const [intState, intAction, intPending] = useAct(setWalletIntervalAction);
  const [discState, discAction, discPending] = useAct(disconnectWalletAction);
  const [confirming, setConfirming] = React.useState(false);
  const [heldState, heldAction, heldPending] = useAct(applyHeldRemovalsAction);
  const [confirmHeld, setConfirmHeld] = React.useState(false);
  const heldCount = view.lastResult?.heldRemovals ?? 0;
  const running = view.running || syncing;

  let status: string;
  if (running) status = "Syncing…";
  else if (!view.lastSyncAt) status = "Not synced yet.";
  else status = `Last synced ${relativeTime(view.lastSyncAt)}`;

  return (
    <div className={styles.stack}>
      {view.needsReconnect && (
        <div role="alert" className={styles.stack}>
          <p className={styles.err}>
            Wallet rejected the saved token (it was revoked or expired). Paste a new token to resume syncing.
          </p>
          <Connect />
        </div>
      )}
      <div className={styles.statusBlock} role="status" aria-live="polite">
        <p className={styles.eyebrow}>Status</p>
        <p className={styles.headline}>
          {status}
          {!running && view.lastSyncAt && <span className={styles.meta}> · {istTime(view.lastSyncAt)}</span>}
        </p>
        {view.lastResult && !running && (
          <p className={view.lastResult.ok ? styles.body : styles.err}>{resultSummary(view.lastResult)}</p>
        )}
      </div>

      {heldCount > 0 && !running && (
        <form action={heldAction} className={styles.row} onSubmit={() => setConfirmHeld(false)}>
          {confirmHeld ? (
            <>
              <span className={styles.body}>
                Remove {heldCount} {heldCount === 1 ? "entry" : "entries"} from Kosh that you deleted in Wallet? Each removal is logged and can be restored.
              </span>
              <Button type="submit" variant="destructive" size="sm" loading={heldPending} disabled={heldPending}>Remove {heldCount}</Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmHeld(false)}>Cancel</Button>
            </>
          ) : (
            <>
              <span className={styles.body}>
                {heldCount} {heldCount === 1 ? "removal was" : "removals were"} held for safety (over half of the synced entries).
              </span>
              <Button type="button" variant="outline" size="sm" onClick={() => setConfirmHeld(true)}>Apply held removals</Button>
            </>
          )}
        </form>
      )}
      <Note state={heldState} />

      <div className={styles.controls}>
        <form action={syncAction} className={styles.row}>
          <Button type="submit" loading={syncing} disabled={running}>{running ? "Syncing…" : "Sync now"}</Button>
          <Note state={syncState} />
        </form>

        <form action={intAction} className={styles.row}>
          <label className={styles.label} htmlFor="wallet-interval">Auto-sync</label>
          <Dropdown id="wallet-interval" name="intervalHours" defaultValue={String(view.intervalHours)}
            disabled={intPending} onChange={(e) => e.currentTarget.form?.requestSubmit()}
            options={WALLET_INTERVALS.map((i) => ({ value: String(i.value), label: i.label }))} />
          <Note state={intState} />
        </form>

        <form action={discAction} className={styles.row}>
          {confirming ? (
            <>
              <span className={styles.body}>Disconnect and delete the stored token?</span>
              <Button type="submit" variant="destructive" size="sm" loading={discPending} disabled={discPending}>Disconnect</Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>Cancel</Button>
            </>
          ) : (
            <Button type="button" variant="link" size="sm" onClick={() => setConfirming(true)}>Disconnect…</Button>
          )}
          <Note state={discState} />
        </form>
      </div>

      <MappingTable view={view} />
    </div>
  );
}

function MappingTable({ view }: { view: ConnectedView }) {
  if (view.accounts.length === 0) {
    return <p className={styles.body}>No accounts came back from Wallet yet. Run a sync to fetch them.</p>;
  }
  return (
    <div className={styles.tableWrap}>
      <p className={styles.eyebrow}>Account mapping</p>
      <table className={styles.table}>
        <caption className="sr-only">Map each Wallet account to a Kosh account</caption>
        <thead>
          <tr>
            <th scope="col">Wallet account</th>
            <th scope="col" className={styles.num}>Wallet balance</th>
            <th scope="col">Kosh account</th>
            <th scope="col" className={styles.num}>Kosh balance</th>
            <th scope="col">Check</th>
          </tr>
        </thead>
        <tbody>
          {view.accounts.map((a) => <MappingRow key={a.walletAccountId} account={a} koshAccounts={view.koshAccounts} />)}
        </tbody>
      </table>
    </div>
  );
}

function MappingRow({ account: a, koshAccounts }: {
  account: ConnectedView["accounts"][number]; koshAccounts: ConnectedView["koshAccounts"];
}) {
  const [state, action, pending] = useAct(setWalletMappingAction);
  const mismatch = mismatchLabel(a.mismatchMinor, a.currency);
  const selectId = `wallet-map-${a.walletAccountId}`;
  return (
    <tr className={a.archived ? styles.archived : undefined}>
      <td data-label="Wallet account">
        <span className={styles.name}>{a.name}</span>
        <span className={styles.meta}>{a.type}{a.archived ? " · archived" : ""}</span>
      </td>
      <td data-label="Wallet balance" className={styles.num}>{money(a.walletBalanceMinor, a.currency)}</td>
      <td data-label="Kosh account">
        <form action={action}>
          <input type="hidden" name="walletAccountId" value={a.walletAccountId} />
          <label htmlFor={selectId} className="sr-only">Kosh account for {a.name}</label>
          <Dropdown id={selectId} name="koshAccountId" defaultValue={a.koshAccountId ?? ""} disabled={pending}
            onChange={(e) => e.currentTarget.form?.requestSubmit()} searchable
            options={[{ value: "", label: "Don't sync" }, ...koshAccounts.map((k) => ({ value: k.id, label: k.name }))]} />
          {state && !state.ok && <p role="alert" className={styles.err}>{state.message}</p>}
        </form>
      </td>
      <td data-label="Kosh balance" className={styles.num}>
        {a.koshBalanceMinor === null ? "—" : money(a.koshBalanceMinor, a.currency)}
      </td>
      <td data-label="Check">
        {mismatch && <StatusBadge tone={a.mismatchMinor === 0 ? "gain" : "warning"}>{mismatch}</StatusBadge>}
      </td>
    </tr>
  );
}

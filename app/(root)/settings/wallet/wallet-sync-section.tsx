"use client";

import * as React from "react";
import { Eye, EyeOff } from "lucide-react";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Dropdown } from "@/components/ui/dropdown";
import { StatusBadge } from "@/components/ui/status-badge";
import { WalletConnections } from "@/components/ui/wallet-connections";
import type { ActionState } from "@/ui/action-state";
import type { WalletSettingsView } from "@/ui/wallet/wallet-settings-view";
import styles from "@/ui/wallet/wallet-sync.module.css";
import {
  connectWalletAction, disconnectWalletAction, setWalletIntervalAction,
  setWalletMappingsAction, syncWalletNowAction, applyHeldRemovalsAction,
} from "./actions";
import { WALLET_INTERVALS, istTime, relativeTime, resultSummary, retryDetail, walletHealth } from "./labels";

import { useKeptForm } from "@/ui/use-kept-form";
import { FormModal } from "@/components/ui/form-modal";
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

/** Settings → Integrations → Wallet. All data arrives from `getWalletSettings()`; the token never does. */
export default function WalletSyncSection({ view }: { view: WalletSettingsView }) {
  return view.connected ? <Connected view={view} /> : (
    <section className={styles.stack} aria-labelledby="wallet-connect-h">
      <div className={styles.statusBlock}>
        <p className={styles.eyebrow}>Status</p>
        <p id="wallet-connect-h" className={styles.headline}>Not connected</p>
        <p className={styles.meta}>Optional. Kosh only reads from Wallet; it never writes back.</p>
      </div>
      <FormModal label="Connect Wallet" variant="default" title="Connect Wallet"><Connect /></FormModal>
    </section>
  );
}

function Connect() {
  const [state, action, pending] = useAct(connectWalletAction);
  const actionKept = useKeptForm(action, state);
  const [show, setShow] = React.useState(false);
  return (
    <form {...actionKept} className={styles.stack}>
      <ol className={styles.body}>
        <li>1. In BudgetBakers Wallet, open Settings → REST API and create a token.</li>
        <li>2. Paste it below. It is stored encrypted and never shown again.</li>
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
  const syncActionKept = useKeptForm(syncAction, syncState);
  const [retryState, retryAction, retrying] = useAct(syncWalletNowAction);
  const retryActionKept = useKeptForm(retryAction, retryState);
  const [intState, intAction, intPending] = useAct(setWalletIntervalAction);
  const intActionKept = useKeptForm(intAction, intState);
  const [discState, discAction, discPending] = useAct(disconnectWalletAction);
  const discActionKept = useKeptForm(discAction, discState);
  const [confirming, setConfirming] = React.useState(false);
  const [heldState, heldAction, heldPending] = useAct(applyHeldRemovalsAction);
  const [confirmHeld, setConfirmHeld] = React.useState(false);
  const heldActionKept = useKeptForm(heldAction, heldState, () => setConfirmHeld(false));
  const r = view.lastResult;
  const heldCount = r?.heldRemovals ?? 0;
  const running = view.running || syncing || retrying;
  const health = walletHealth(r, view.needsReconnect);
  const retryLine = r ? retryDetail(r) : null;
  const attentionCount = (r?.needsAttention.length ?? 0) + (r?.retry?.reasons.length ?? 0) + (heldCount > 0 ? 1 : 0);

  let status: string;
  if (running) status = "Syncing…";
  else if (!view.lastSyncAt) status = "Connected · not synced yet";
  else status = `Connected · synced ${relativeTime(view.lastSyncAt)}`;

  return (
    <div className={styles.stack}>
      {view.needsReconnect && (
        <div role="alert" className={styles.stack}>
          <p className={styles.err}>Wallet rejected the saved token. Paste a new one to resume syncing.</p>
          <FormModal label="Paste a new token" variant="default" title="Reconnect Wallet"><Connect /></FormModal>
        </div>
      )}

      {/* 1. Header status card */}
      <section className={styles.statusBlock} aria-label="Wallet sync status">
        <div className={styles.connectionHeading}>
          <div role="status" aria-live="polite">
            <p className={styles.eyebrow}>Status</p>
            <p className={styles.headline}>{status}</p>
            {!running && view.lastSyncAt && <p className={styles.meta}>{istTime(view.lastSyncAt)}</p>}
          </div>
          <StatusBadge tone={running ? "info" : health.tone}>{running ? "Syncing" : health.label}</StatusBadge>
        </div>
        {r && !running && <p className={r.ok ? styles.meta : styles.err}>{resultSummary(r)}</p>}
        <div className={styles.controls}>
          <form {...syncActionKept} className={styles.row}>
            <Button type="submit" loading={syncing} disabled={running || !!view.needsReconnect}>{running ? "Syncing…" : "Sync now"}</Button>
            <Note state={syncState} />
          </form>
          <form {...intActionKept} className={styles.row}>
            <label className={styles.label} htmlFor="wallet-interval">Auto-sync</label>
            <Dropdown id="wallet-interval" name="intervalHours" defaultValue={String(view.intervalHours)}
              disabled={intPending} onChange={(e) => e.currentTarget.form?.requestSubmit()}
              options={WALLET_INTERVALS.map((i) => ({ value: String(i.value), label: i.label }))} />
            <Note state={intState} />
          </form>
        </div>
      </section>

      {/* 2. Account mapping */}
      <section className={styles.stack} aria-label="Account mapping">
        <WalletConnections view={view} saveAction={setWalletMappingsAction} disabled={running || !!view.needsReconnect} />
      </section>

      {/* 3. Sync history / needs attention — collapsed by default */}
      <details className={styles.group}>
        <summary className={styles.groupSummary}>
          <span><span className={styles.name}>Sync history</span><span className={styles.meta}>Details of the last sync</span></span>
          <span className={styles.groupAmount}>
            {attentionCount > 0 ? <StatusBadge tone="warning">{attentionCount} to review</StatusBadge> : <StatusBadge tone="neutral">Nothing to review</StatusBadge>}
          </span>
        </summary>
        <div className={styles.memberList}>
          {!r && <p className={styles.meta}>No sync has run yet.</p>}
          {r && <p className={styles.body}>{resultSummary(r)}</p>}
          {retryLine && <p className={styles.body}>{retryLine}</p>}
          {r?.retry && r.retry.reasons.length > 0 && (
            <>
              <p className={styles.eyebrow}>{r.retry.gaveUp ? "Could not import" : "Still to import"}</p>
              <ul className={styles.meta}>{r.retry.reasons.map((reason, i) => <li key={`r${i}`}>{reason}</li>)}</ul>
            </>
          )}
          {r && r.needsAttention.length > 0 && (
            <>
              <p className={styles.eyebrow}>Needs your attention</p>
              <ul className={styles.meta}>{r.needsAttention.map((reason, i) => <li key={`a${i}`}>{reason}</li>)}</ul>
            </>
          )}
          {r?.retry && !running && (
            <form {...retryActionKept} className={styles.row}>
              <Button type="submit" variant="outline" size="sm" loading={retrying} disabled={running}>{retrying ? "Retrying…" : "Retry now"}</Button>
              <Note state={retryState} />
            </form>
          )}
          {heldCount > 0 && !running && (
            <form {...heldActionKept} className={styles.row}>
              {confirmHeld ? (
                <>
                  <span className={styles.body}>Remove {heldCount} {heldCount === 1 ? "entry" : "entries"} you deleted in Wallet? Each removal is logged and can be restored.</span>
                  <Button type="submit" variant="destructive" size="sm" loading={heldPending} disabled={heldPending}>Remove {heldCount}</Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmHeld(false)}>Cancel</Button>
                </>
              ) : (
                <>
                  <span className={styles.body}>{heldCount} {heldCount === 1 ? "removal was" : "removals were"} held back for safety.</span>
                  <Button type="button" variant="outline" size="sm" onClick={() => setConfirmHeld(true)}>Review removals</Button>
                </>
              )}
            </form>
          )}
          <Note state={heldState} />
        </div>
      </details>

      <form {...discActionKept} className={styles.row}>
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
  );
}

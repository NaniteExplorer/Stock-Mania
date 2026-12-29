import Link from "next/link";
import { getWalletSettings } from "../wallet/actions";
import { relativeTime, walletHealth } from "../wallet/labels";
import { WALLET_CONSOLE_HREF } from "../wallet/wallet-sync-panel";
import WalletSyncNowButton from "./wallet-sync-now-button";
import styles from "./settings.module.css";

const READ_ONLY_NOTE =
  "Wallet is the source of truth for synced records. Kosh shows them read-only, with no edit, undo or redo, so every sync stays consistent. To correct one, record a correcting entry in Kosh.";

/** "Connected sources" — the page's one raised element. Reads the existing Wallet view only. */
export default async function WalletSourceCard() {
  const view = await getWalletSettings().catch(() => null);
  let status: string;
  let tone: "gain" | "warning" | "loss" | "neutral";
  const rows: { label: string; value: string }[] = [];
  if (view === null) { status = "Unavailable"; tone = "warning"; }
  else if (!view.connected) { status = "Not connected"; tone = "neutral"; }
  else {
    const health = walletHealth(view.lastResult, view.needsReconnect);
    status = health.label; tone = health.tone;
    const linked = view.accounts.filter((a) => a.koshAccountId).length;
    rows.push({ label: "Last sync", value: view.lastSyncAt ? relativeTime(view.lastSyncAt) : "Not synced yet" });
    rows.push({ label: "Accounts linked", value: `${linked} of ${view.accounts.length}` });
    if (view.lastResult) {
      const r = view.lastResult;
      rows.push({ label: "Last run", value: r.skippedNoChange ? "No changes" : `${r.created} new · ${r.replaced} updated · ${r.removed} removed` });
    }
  }
  const connected = view !== null && view.connected;
  return (
    <article className={styles.raised} aria-labelledby="wallet-source-title">
      <div className={styles.raisedHead}>
        <div>
          <p className={styles.eyebrow}>BudgetBakers</p>
          <h3 id="wallet-source-title" className={styles.cardTitle}>Wallet</h3>
        </div>
        <span className={styles.status} data-tone={tone}><span className={styles.dot} aria-hidden="true" />{status}</span>
      </div>
      {rows.length > 0 && (
        <dl className={styles.rows}>
          {rows.map((r) => (
            <div key={r.label} className={styles.row}><dt>{r.label}</dt><dd className={styles.num}>{r.value}</dd></div>
          ))}
        </dl>
      )}
      <p className={styles.note}>{READ_ONLY_NOTE}</p>
      <div className={styles.actions}>
        {connected && !view.needsReconnect ? <WalletSyncNowButton /> : null}
        <Link href={WALLET_CONSOLE_HREF} className={styles.ghost}>{connected ? "Manage" : "Connect"}</Link>
      </div>
    </article>
  );
}

export function WalletSourceCardLoading() {
  return <div className={styles.raised} aria-busy="true" aria-label="Loading Wallet status"><div className={styles.skeleton} /></div>;
}

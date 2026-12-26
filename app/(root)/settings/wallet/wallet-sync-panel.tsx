import Link from "next/link";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Button } from "@/components/ui/button";
import styles from "@/ui/wallet/wallet-sync.module.css";
import { getWalletSettings } from "./actions";
import { relativeTime, walletHealth } from "./labels";

export const WALLET_CONSOLE_HREF = "/settings/integrations/wallet";

/** Compact Integrations row for /settings: status + Manage. The console lives on its own page. */
export default async function WalletSyncPanel() {
  const view = await getWalletSettings().catch(() => null);
  let badge: { tone: Parameters<typeof StatusBadge>[0]["tone"]; label: string };
  let detail: string;
  if (view === null) { badge = { tone: "warning", label: "Unavailable" }; detail = "Status could not be read. Open to retry."; }
  else if (!view.connected) { badge = { tone: "neutral", label: "Not connected" }; detail = "Optional. Import transactions from BudgetBakers Wallet."; }
  else {
    const health = walletHealth(view.lastResult, view.needsReconnect);
    badge = { tone: health.tone, label: health.label };
    const linked = view.accounts.filter((a) => a.koshAccountId).length;
    detail = `${view.lastSyncAt ? `Synced ${relativeTime(view.lastSyncAt)}` : "Not synced yet"} · ${linked} ${linked === 1 ? "account" : "accounts"} linked`;
  }
  return (
    <div className={styles.connectionHeading}>
      <div>
        <p className={styles.name}>BudgetBakers Wallet <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge></p>
        <p className={styles.meta}>{detail}</p>
      </div>
      <Button asChild variant="outline" size="sm"><Link href={WALLET_CONSOLE_HREF}>Manage</Link></Button>
    </div>
  );
}

export function WalletSyncPanelLoading() {
  return <div aria-busy="true" aria-label="Loading integrations"><Skeleton className="h-12 w-full" /></div>;
}

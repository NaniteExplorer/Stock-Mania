import { Banner } from "@/components/ui/banner";
import { Skeleton } from "@/components/ui/skeleton";
import { getWalletSettings } from "./actions";
import WalletSyncSection from "./wallet-sync-section";

/** Server half: loads the view; a failed load is a stated error, not a blank card. */
export default async function WalletSyncPanel() {
  const view = await getWalletSettings().catch(() => null);
  if (view === null) {
    return <Banner tone="warning" title="Wallet sync settings could not be loaded.">
      <p>Reload the page to try again. Nothing was changed.</p>
    </Banner>;
  }
  return <WalletSyncSection view={view} />;
}

export function WalletSyncPanelLoading() {
  return <div aria-busy="true" aria-label="Loading Wallet sync"><Skeleton className="h-24 w-full" /></div>;
}

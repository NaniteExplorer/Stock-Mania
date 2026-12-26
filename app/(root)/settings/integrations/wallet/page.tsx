import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/infra/auth/session";
import { Masthead, Page, Panel } from "@/components/ui/page-shell";
import { getWalletSettings } from "../../wallet/actions";
import WalletSyncSection from "../../wallet/wallet-sync-section";

export const metadata: Metadata = { title: "Wallet sync · Integrations" };

/** Settings → Integrations → Wallet: the sync console. A failed read throws to error.tsx. */
export default async function WalletIntegrationPage() {
  const session = await getCurrentSession();
  if (!session?.user) redirect("/sign-in");
  const view = await getWalletSettings();
  return (
    <Page>
      <Masthead
        title="Wallet sync"
        subtitle={<><Link href="/settings#wallet-sync" className="underline underline-offset-2">Settings</Link> · Integrations · BudgetBakers Wallet</>}
      />
      <Panel title="Wallet console" description="Pull transactions from Wallet into the Kosh accounts you choose.">
        <WalletSyncSection view={view} />
      </Panel>
    </Page>
  );
}

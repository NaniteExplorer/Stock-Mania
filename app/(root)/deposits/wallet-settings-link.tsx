import Link from "next/link";

/** Where Wallet accounts are linked: the Wallet sync console under Settings → Integrations. */
export const WALLET_SETTINGS_HREF = "/settings/integrations/wallet";

export function WalletSettingsLink() {
  return <Link href={WALLET_SETTINGS_HREF} className="underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent)">Settings → Wallet sync</Link>;
}

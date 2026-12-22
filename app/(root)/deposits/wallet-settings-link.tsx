import Link from "next/link";

/** Where Wallet accounts are linked: the "Wallet sync" panel on /settings (there is no /settings/wallet page). */
export const WALLET_SETTINGS_HREF = "/settings#wallet-sync";

export function WalletSettingsLink() {
  return <Link href={WALLET_SETTINGS_HREF} className="underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent)">Settings → Wallet sync</Link>;
}

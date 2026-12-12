/**
 * Which cash positions the Accounts page lists.
 *
 * Seeded group buckets ("Assets:Bank", "Assets:Cash", "Assets:Wallets") are folders,
 * not accounts, and are hidden while they are empty. A bucket that holds live
 * entries is shown: hiding it would keep its money out of the list and the total
 * while its income and spending still count in "In/Out this month", and the user
 * would have no way to see or clear it (bug 2026-12-12: a hidden "Cash in Hand"
 * kept ₹58,946 and a ₹1,000 December receipt after the user cleared everything).
 */
export const GROUP_CODES: ReadonlySet<string> = new Set(["Assets:Bank", "Assets:Cash", "Assets:Wallets"]);

export function isListedAccount(code: string, livePostingCount: number): boolean {
  return !GROUP_CODES.has(code) || livePostingCount > 0;
}

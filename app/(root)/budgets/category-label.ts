/**
 * The name a budget shows for a category: the account's display name
 * ("Groceries"), never its chart code ("Expenses:Groceries"). A category the
 * plan references but the account list no longer has reads as an em dash.
 */
export function categoryLabel(account: { readonly displayName: string } | undefined): string {
  const name = account?.displayName.trim();
  return name ? name : "—";
}

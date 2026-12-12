/**
 * `/imports?account=<id>` — the account to preselect in the upload form.
 * Honoured only when the id is one of the user's own open accounts (the upload
 * form's options); anything else is ignored, never an error.
 */
export function preselectedAccountId(
  param: string | undefined,
  openAccounts: readonly { id: string }[],
): string | undefined {
  const id = param?.trim();
  if (!id) return undefined;
  return openAccounts.some((account) => account.id === id) ? id : undefined;
}

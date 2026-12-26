/**
 * Masks an identifier (policy number, registration, account number) for display:
 * "•••• 1234". Spaces are stripped first. Values no longer than `visible` keep only
 * their last two characters, so a short identifier is never shown whole.
 */
export function maskIdentifier(value: string, visible = 4): string {
  const compact = value.replace(/\s+/g, "");
  if (compact.length === 0) return "";
  const keep = Math.max(0, Math.floor(visible));
  const tail = compact.length <= keep ? compact.slice(-2) : compact.slice(-keep);
  if (compact.length <= 2 && compact.length <= keep) return "••••";
  return `•••• ${tail}`;
}

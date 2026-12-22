/** Pure model for `Combobox`: filtering and the free-text fallback. No DOM, so it is unit-tested. */
export interface ComboOption { readonly value: string; readonly label: string; readonly keywords?: readonly string[] }

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Options whose label or keywords contain the query; prefix matches first. Empty query → all. */
export function filterOptions<T extends ComboOption>(options: readonly T[], query: string, limit = 50): T[] {
  const q = norm(query);
  if (!q) return options.slice(0, limit);
  const scored = options.flatMap((o) => {
    const hay = [o.label, ...(o.keywords ?? [])].map(norm);
    if (hay.some((h) => h.startsWith(q))) return [{ o, s: 0 }];
    if (hay.some((h) => h.includes(q))) return [{ o, s: 1 }];
    return [];
  });
  return scored.sort((a, b) => a.s - b.s).slice(0, limit).map((x) => x.o);
}

/** The "Use '<typed>'" row is offered when free text is allowed and nothing matches exactly. */
export function freeTextOffer(options: readonly ComboOption[], query: string, allowFreeText: boolean): string | null {
  const q = query.trim();
  if (!allowFreeText || !q) return null;
  return options.some((o) => norm(o.label) === norm(q)) ? null : q;
}

/** Moves the active index with wrap-around over `count` rows (−1 = none). */
export function moveActive(current: number, direction: "down" | "up", count: number): number {
  const delta = direction === "down" ? 1 : -1;
  if (count === 0) return -1;
  if (current < 0) return delta === 1 ? 0 : count - 1;
  return (current + delta + count) % count;
}

/**
 * Point-in-time card catalog (access-tier-history.md step 1, decision D2).
 *
 * An edition is an immutable, dated view of the catalog fields the access-tier rule
 * reads (name, tier, annual fee, status). `catalogAt(date)` returns the latest edition
 * whose date is on or before `date`; before the first edition it returns the earliest
 * one and marks the answer `assumed`, because nothing proves what the catalog said then.
 *
 * Pure: editions are handed in. The edition id (its date) is the `catalog_version`.
 */
import { CalendarDate } from "@/core/time";

export interface EditionCard {
  readonly name: string;
  readonly tier: string | null;
  readonly annualFeeInr: number | null;
  readonly status: string;
}

export interface CatalogEditionFile {
  readonly edition: string;
  readonly cards: Readonly<Record<string, EditionCard>>;
}

export interface CatalogEditionView {
  /** The edition id (YYYY-MM-DD) — stamped on every interval as `catalogVersion`. */
  readonly version: string;
  /** True when `on` is earlier than every edition, so the earliest one stands in. */
  readonly assumed: boolean;
  product(id: string): EditionCard | null;
}

/** Callable resolver, with the edition start dates exposed as timeline change points. */
export interface CatalogAt {
  (on: CalendarDate): CatalogEditionView;
  readonly starts: readonly CalendarDate[];
  readonly latest: string;
}

export function catalogResolver(files: readonly CatalogEditionFile[]): CatalogAt {
  if (files.length === 0) throw new Error("At least one catalog edition is required.");
  const editions = files
    .map((file) => ({ on: CalendarDate.parse(file.edition), version: file.edition, cards: new Map(Object.entries(file.cards)) }))
    .sort((a, b) => a.on.compareTo(b.on));
  for (let i = 1; i < editions.length; i++) {
    if (editions[i].version === editions[i - 1].version) throw new Error(`Duplicate catalog edition ${editions[i].version}.`);
  }
  const views = editions.map((e) => (assumed: boolean): CatalogEditionView =>
    Object.freeze({ version: e.version, assumed, product: (id: string) => e.cards.get(id) ?? null }));
  const resolve = (on: CalendarDate): CatalogEditionView => {
    let index = -1;
    for (let i = 0; i < editions.length; i++) if (editions[i].on.isOnOrBefore(on)) index = i;
    return index === -1 ? views[0](true) : views[index](false);
  };
  return Object.assign(resolve, {
    starts: Object.freeze(editions.map((e) => e.on)),
    latest: editions[editions.length - 1].version,
  });
}

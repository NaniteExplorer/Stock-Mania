/**
 * Registry of immutable catalog editions (access-tier-history.md step 1, D2).
 *
 * Each `<YYYY-MM-DD>.json` is the access-tier view (name, tier, annual fee, status) of
 * `catalog.json` on that date. Editions are never edited: when catalog.json is re-imported
 * with a re-tiered card, cut a new dated file and add it here. `tests/card-catalog-editions.spec.ts`
 * fails when the latest edition no longer matches catalog.json, so a silent re-tier cannot
 * rewrite the past.
 */
import { catalogResolver, type CatalogEditionFile } from "@/domain/card-catalog-editions";
import e20261214 from "./2026-12-14.json";

export const CATALOG_EDITIONS: readonly CatalogEditionFile[] = Object.freeze([e20261214 as CatalogEditionFile]);

export const catalogAt = catalogResolver(CATALOG_EDITIONS);

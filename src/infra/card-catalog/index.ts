/**
 * The card catalog: reference data built by scripts/import-card-catalog.mjs from the
 * MIT-licensed DrftingWood/credit_cards_india dataset (licence beside this file).
 * Server-only; read once per process.
 */
import "server-only";
import { suggestCatalogCard, type CatalogCard } from "@/domain/card-catalog";
import data from "./catalog.json";

const cards = (data as unknown as { cards: CatalogCard[] }).cards;
const byId = new Map(cards.map((card) => [card.id, card]));

export const CATALOG_ATTRIBUTION = "credit_cards_india (MIT, DrftingWood)";

export function findCatalogCard(id: string): CatalogCard | null {
  return byId.get(id) ?? null;
}

/** Compact list for the picker: newest-status first within each issuer, by name. */
export function catalogChoices(): readonly { id: string; label: string; issuer: string }[] {
  return cards
    .map((card) => ({ id: card.id, label: `${card.name}${card.status === "active" ? "" : ` (${card.status})`}`, issuer: card.issuerName }))
    .sort((a, b) => a.issuer.localeCompare(b.issuer) || a.label.localeCompare(b.label));
}

/** A best-guess product for an account, for the picker default and the card face only. */
export function suggestCatalogCardFor(accountName: string, institution: string | null): CatalogCard | null {
  return suggestCatalogCard(cards, accountName, institution);
}

/** Point-in-time catalog for the access-tier history (access-tier-history.md D2). */
export { catalogAt, CATALOG_EDITIONS } from "./editions";

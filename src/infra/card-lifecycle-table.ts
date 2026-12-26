/**
 * Card lifecycle events (class B; access-tier-history.md step 2, migration 0049).
 * Owner assertions about a card's life — no card numbers, limits, PAN or bureau ids.
 * Deleting the card account cascades its events. Re-exported from `schema.ts`.
 */
import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
// Lazily-referenced tables only (schema.ts re-exports this module; see credit-health-table.ts).
import { ledgerAccounts, users } from "./db/schema";

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

export const CARD_LIFECYCLE_KINDS = ["OPENED", "PRODUCT_CHANGED", "CLOSED", "MARKED_INACTIVE", "REACTIVATED", "ADDON_SET"] as const;
export const CARD_LIFECYCLE_PRECISIONS = ["EXACT", "MONTH", "INFERRED", "ASSUMED"] as const;
export const CARD_LIFECYCLE_SOURCES = ["OWNER", "BACKFILL", "WALLET_IMPORT"] as const;

export const cardLifecycleEvents = sqliteTable("card_lifecycle_events", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  accountId: text("account_id").notNull().references(() => ledgerAccounts.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: CARD_LIFECYCLE_KINDS }).notNull(),
  effectiveOn: text("effective_on").notNull(),
  precision: text("precision", { enum: CARD_LIFECYCLE_PRECISIONS }).notNull(),
  productId: text("product_id"),
  isAddOn: integer("is_addon", { mode: "boolean" }),
  source: text("source", { enum: CARD_LIFECYCLE_SOURCES }).notNull(),
  note: text("note"),
  deletedAt: timestamp("deleted_at"),
  createdAt: timestamp("created_at").notNull().default(sql`(unixepoch() * 1000)`),
  updatedAt: timestamp("updated_at").notNull().default(sql`(unixepoch() * 1000)`),
}, (t) => [
  index("cle_account_idx").on(t.userId, t.accountId, t.effectiveOn),
  uniqueIndex("cle_one_open_per_account").on(t.accountId).where(sql`kind = 'OPENED' AND deleted_at IS NULL`),
  check("cle_kind_check", sql`kind IN ('OPENED','PRODUCT_CHANGED','CLOSED','MARKED_INACTIVE','REACTIVATED','ADDON_SET')`),
  check("cle_precision_check", sql`precision IN ('EXACT','MONTH','INFERRED','ASSUMED')`),
  check("cle_source_check", sql`source IN ('OWNER','BACKFILL','WALLET_IMPORT')`),
  check("cle_product_check", sql`kind NOT IN ('OPENED','PRODUCT_CHANGED') OR (product_id IS NOT NULL AND length(product_id) BETWEEN 1 AND 120)`),
  check("cle_addon_check", sql`is_addon IS NULL OR is_addon IN (0,1)`),
  check("cle_date_check", sql`length(effective_on) = 10 AND date(effective_on, '+0 days') IS effective_on`),
  check("cle_note_check", sql`note IS NULL OR length(note) <= 200`),
]);

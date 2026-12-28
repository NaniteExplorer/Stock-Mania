/**
 * `gadgets` and `gadget_costs` — the gadget lifecycle register (class B; migration 0054).
 * See `_architecture/requirements/lent-money-and-gadgets.md`. An island: nothing in the
 * ledger, Wallet sync, net worth or the money journal reads these tables. CHECKs live in
 * the migration SQL; amounts are integer minor units read back through CAST(... AS TEXT).
 */
import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { users } from "./db/schema";

export const GADGET_CATEGORY_VALUES = ["PHONE", "LAPTOP_PC", "TABLET", "MONITOR", "TV", "AUDIO", "WATCH", "ACCESSORY", "FRIDGE", "WASHING_MACHINE", "MICROWAVE", "AC", "AIR_COOLER", "WATER_HEATER", "FAN", "VACUUM", "KITCHEN_SMALL", "FURNITURE", "OTHER"] as const;

export const gadgets = sqliteTable("gadgets", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  category: text("category", { enum: GADGET_CATEGORY_VALUES }).notNull(),
  purchasedOn: text("purchased_on").notNull(),
  priceMinor: integer("price_minor").notNull(),
  currency: text("currency").notNull().default("INR"),
  lifeMonths: integer("life_months").notNull(),
  warrantyUntil: text("warranty_until"),
  status: text("status", { enum: ["ACTIVE", "RETIRED", "SOLD"] }).notNull().default("ACTIVE"),
  retiredOn: text("retired_on"),
  resaleMinor: integer("resale_minor"),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
}, (t) => [index("gadgets_user_live_idx").on(t.userId, t.deletedAt, t.purchasedOn)]);

export const gadgetCosts = sqliteTable("gadget_costs", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  gadgetId: text("gadget_id").notNull().references(() => gadgets.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["ACCESSORY", "REPAIR"] }).notNull(),
  occurredOn: text("occurred_on").notNull(),
  amountMinor: integer("amount_minor").notNull(),
  currency: text("currency").notNull().default("INR"),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
}, (t) => [index("gadget_costs_gadget_idx").on(t.userId, t.gadgetId, t.deletedAt)]);

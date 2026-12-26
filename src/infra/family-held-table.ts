/**
 * `family_held_items` — the Family register (class B; migration 0052).
 * See `_architecture/requirements/family-held-assets-feasibility.md` (Amendment 2026-12-25).
 *
 * Categorises family-related money: a SPEND, an ASSET held by a family member, or a
 * LIABILITY the owner took on for family. The money itself is an ordinary ledger
 * transaction (`funding_txn_id`); this row only tags and describes it. Nothing in net
 * worth, standing, scoring or projections reads this table. Amounts are integer minor
 * units, read back through `CAST(... AS TEXT)`. CHECKs live in the migration SQL.
 */
import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { transactions, users } from "./db/schema";

export const FAMILY_RECORD_TYPES = ["SPEND", "ASSET", "LIABILITY"] as const;
export const FAMILY_RELATIONS = ["SPOUSE", "CHILD", "PARENT", "SIBLING", "GRANDPARENT", "GRANDCHILD", "PARENT_IN_LAW", "SIBLING_SPOUSE", "OTHER_RELATIVE", "NON_RELATIVE"] as const;
export const FAMILY_ITEM_KINDS = ["GOLD", "SILVER", "LAND", "PROPERTY", "VEHICLE", "EDUCATION", "MEDICAL", "HOUSEHOLD", "EVENT", "LOAN_EMI", "OTHER"] as const;
export const FAMILY_UNITS = ["GRAM", "SQFT", "SQM", "ACRE", "UNIT"] as const;

export const familyHeldItems = sqliteTable("family_held_items", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  recordType: text("record_type", { enum: FAMILY_RECORD_TYPES }).notNull(),
  beneficiaryName: text("beneficiary_name").notNull(),
  relation: text("relation", { enum: FAMILY_RELATIONS }).notNull(),
  beneficiaryIsMinor: integer("beneficiary_is_minor", { mode: "boolean" }).notNull().default(false),
  kind: text("kind", { enum: FAMILY_ITEM_KINDS }).notNull(),
  description: text("description").notNull(),
  quantityMilli: integer("quantity_milli"),
  unit: text("unit", { enum: FAMILY_UNITS }),
  purityPermille: integer("purity_permille"),
  purchaseDate: text("purchase_date").notNull(),
  costMinor: integer("cost_minor").notNull(),
  chargesMinor: integer("charges_minor").notNull().default(0),
  currency: text("currency").notNull().default("INR"),
  treatment: text("treatment", { enum: ["GIFT", "LOAN"] }).notNull(),
  expenseAccountCode: text("expense_account_code", { enum: ["Expenses:Family", "Expenses:Gifts"] }),
  fundingTxnId: text("funding_txn_id").notNull().references(() => transactions.id, { onDelete: "cascade" }),
  fundingSeq: integer("funding_seq").notNull().default(1),
  idempotencyKey: text("idempotency_key").notNull(),
  documentRef: text("document_ref"),
  valuationMode: text("valuation_mode", { enum: ["NONE", "MANUAL", "METAL_FEED"] }).notNull().default("NONE"),
  manualValueMinor: integer("manual_value_minor"),
  manualValuedOn: text("manual_as_of"),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
}, (t) => [
  uniqueIndex("family_held_items_user_idem_uq").on(t.userId, t.idempotencyKey),
  uniqueIndex("family_held_items_funding_uq").on(t.fundingTxnId).where(sql`${t.deletedAt} IS NULL`),
  index("family_held_items_user_live_idx").on(t.userId, t.deletedAt, t.purchaseDate),
]);

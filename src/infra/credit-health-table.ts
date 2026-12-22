/**
 * Credit-health tables (class B; `_architecture/requirements/credit-health.md`, CH.3).
 * Owner-entered, soft-deleted, user FK cascade. No PAN, no report number, no APR,
 * reward rate, interest or card tier (MEMORY P8a). Re-exported from `schema.ts`.
 */
import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
// Only lazily-referenced tables come from schema.ts: schema.ts re-exports this
// module, so calling schema helpers at module load hits a circular-import TDZ.
// The column helpers below mirror schema.ts exactly.
import { ledgerAccounts, users } from "./db/schema";

const calendarDate = (name: string) => text(name);
const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });
const createdAt = () => timestamp("created_at").notNull().default(sql`(unixepoch() * 1000)`);
const updatedAt = () => timestamp("updated_at").notNull().default(sql`(unixepoch() * 1000)`);
const deletedAt = () => timestamp("deleted_at");

export const CREDIT_BUREAU_VALUES = ["CIBIL", "EXPERIAN", "EQUIFAX", "CRIF"] as const;
export const CREDIT_EVENT_KIND_VALUES = ["LATE_PAYMENT", "HARD_ENQUIRY"] as const;
const dateRule = (c: string) => `length(${c}) = 10 AND date(${c}, '+0 days') IS ${c}`;

export const creditScoreSnapshots = sqliteTable("credit_score_snapshots", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  bureau: text("bureau", { enum: CREDIT_BUREAU_VALUES }).notNull(),
  score: integer("score").notNull(),
  asOf: calendarDate("as_of").notNull(),
  sourceNote: text("source_note").notNull(),
  deletedAt: deletedAt(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  uniqueIndex("credit_score_snapshots_live_unique").on(t.userId, t.bureau, t.asOf).where(sql`${t.deletedAt} IS NULL`),
  check("credit_score_snapshots_fields_check", sql.raw(`bureau IN ('CIBIL','EXPERIAN','EQUIFAX','CRIF') AND typeof(score) = 'integer' AND score BETWEEN 300 AND 900 AND length(source_note) <= 120 AND ${dateRule("as_of")}`)),
]);

export const creditEvents = sqliteTable("credit_events", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: CREDIT_EVENT_KIND_VALUES }).notNull(),
  occurredOn: calendarDate("occurred_on").notNull(),
  accountId: text("account_id").references(() => ledgerAccounts.id, { onDelete: "set null" }),
  lender: text("lender"),
  note: text("note"),
  deletedAt: deletedAt(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("credit_events_user_idx").on(t.userId, t.deletedAt, t.occurredOn),
  check("credit_events_fields_check", sql.raw(`kind IN ('LATE_PAYMENT','HARD_ENQUIRY') AND ${dateRule("occurred_on")} AND (lender IS NULL OR length(lender) <= 80) AND (note IS NULL OR length(note) <= 200)`)),
]);

export const creditAttestations = sqliteTable("credit_attestations", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: CREDIT_EVENT_KIND_VALUES }).notNull(),
  attestedOn: calendarDate("attested_on").notNull(),
  windowMonths: integer("window_months").notNull().default(12),
  deletedAt: deletedAt(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [
  index("credit_attestations_user_idx").on(t.userId, t.deletedAt, t.attestedOn),
  check("credit_attestations_fields_check", sql.raw(`kind IN ('LATE_PAYMENT','HARD_ENQUIRY') AND typeof(window_months) = 'integer' AND window_months BETWEEN 6 AND 24 AND ${dateRule("attested_on")}`)),
]);

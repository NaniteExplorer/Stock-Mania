/**
 * `money_journal_entries` — the lifetime money journal (class B: create, update,
 * tombstone, restore; never hard-deleted). See
 * `_architecture/requirements/lifetime-money-journal.md`.
 *
 * Lives in its own file so it could land while `schema.ts` was being edited by
 * another task; `schema.ts` re-exports it (Phase B) so drizzle-kit and the
 * mutation-class spec see it. It never stores ledger amounts, and nothing in net
 * worth reads it.
 */
import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { incomeStreams, physicalAssets, postings, users } from "./db/schema";

const IN = ["SALARY", "BONUS", "VARIABLE_PAY", "ARREARS", "LEAVE_ENCASHMENT", "ESOP_RSU_SALE", "JOINING_RETENTION_BONUS", "FREELANCE", "GRATUITY", "PF_WITHDRAWAL", "REFUND_REIMBURSEMENT", "GIFT", "INTEREST_DIVIDEND", "ASSET_SALE", "OTHER_IN"] as const;
const OUT = ["GADGET_ELECTRONICS", "EDUCATION", "HEALTH_FITNESS", "TRAVEL", "VEHICLE", "PROPERTY_HOME", "FURNITURE_APPLIANCE", "JEWELLERY_GOLD", "WEDDING_EVENT", "MEDICAL", "GIFT_GIVEN", "LOAN_REPAYMENT_LUMP", "TAX_PAID", "FAMILY_SUPPORT", "OTHER_OUT"] as const;
export const MONEY_JOURNAL_CATEGORY_VALUES = [...IN, ...OUT] as const;
/** Mirrors `RELATIONS` in `src/domain/family-held.ts`; `tests/money-journal-migration-0053.spec.ts` checks they agree. */
export const BENEFICIARY_RELATION_VALUES = ["SPOUSE", "CHILD", "PARENT", "SIBLING", "GRANDPARENT", "GRANDCHILD", "PARENT_IN_LAW", "SIBLING_SPOUSE", "OTHER_RELATIVE", "NON_RELATIVE"] as const;
const list = (values: readonly string[]) => values.map((v) => `'${v}'`).join(",");
const nonNegativeInt = (column: string) => `(${column} IS NULL OR (typeof(${column}) = 'integer' AND ${column} >= 0))`;
const dateRule = "length(occurred_on) = 10 AND occurred_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(occurred_on, '+0 days') IS occurred_on";

export const moneyJournalEntries = sqliteTable("money_journal_entries", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  occurredOn: text("occurred_on").notNull(),
  direction: text("direction", { enum: ["IN", "OUT"] }).notNull(),
  category: text("category", { enum: MONEY_JOURNAL_CATEGORY_VALUES }).notNull(),
  title: text("title").notNull(),
  counterparty: text("counterparty"),
  note: text("note"),
  grossMinor: integer("gross_minor").notNull(),
  tdsMinor: integer("tds_minor"),
  otherDeductionsMinor: integer("other_deductions_minor"),
  netMinor: integer("net_minor"),
  currency: text("currency").notNull().default("INR"),
  tags: text("tags").notNull().default("[]"),
  postingId: text("posting_id").references(() => postings.id, { onDelete: "restrict" }),
  incomeStreamId: text("income_stream_id").references(() => incomeStreams.id, { onDelete: "restrict" }),
  physicalAssetId: text("physical_asset_id").references(() => physicalAssets.accountId, { onDelete: "restrict" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`),
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  // Migration 0053 (P12, D-MJ6/7): for whom. Column CHECKs live in the migration SQL (added by
  // ALTER TABLE, so they are column constraints); the SELF⇔null / FAMILY⇔set rule is enforced
  // by the domain and store (SQLite cannot add a table CHECK by ALTER).
  forWhom: text("for_whom", { enum: ["SELF", "FAMILY"] }).notNull().default("SELF"),
  beneficiaryName: text("beneficiary_name"),
  beneficiaryRelation: text("beneficiary_relation", { enum: BENEFICIARY_RELATION_VALUES }),
}, (t) => [
  index("money_journal_entries_user_live_idx").on(t.userId, t.deletedAt, t.occurredOn),
  check("money_journal_entries_direction_check", sql.raw(`(direction = 'IN' AND category IN (${list(IN)})) OR (direction = 'OUT' AND category IN (${list(OUT)}))`)),
  check("money_journal_entries_amounts_check", sql.raw(`typeof(gross_minor) = 'integer' AND gross_minor >= 0 AND ${nonNegativeInt("tds_minor")} AND ${nonNegativeInt("other_deductions_minor")} AND ${nonNegativeInt("net_minor")} AND coalesce(tds_minor,0) + coalesce(other_deductions_minor,0) <= gross_minor`)),
  check("money_journal_entries_currency_check", sql`currency = 'INR'`),
  check("money_journal_entries_tags_check", sql`json_valid(tags) AND json_type(tags) = 'array'`),
  check("money_journal_entries_link_check", sql`posting_id IS NULL OR income_stream_id IS NULL`),
  check("money_journal_entries_title_check", sql`length(trim(title)) > 0`),
  check("money_journal_entries_date_check", sql.raw(dateRule)),
]);

/**
 * Draft DDL matching the table above, used by tests until the Phase B migration
 * lands (then `drizzle-kit generate` produces the authoritative SQL and the test
 * fallback goes). Kept beside the table so the two are reviewed together.
 */
export const MONEY_JOURNAL_DDL = [
  `CREATE TABLE IF NOT EXISTS money_journal_entries (
    id text PRIMARY KEY NOT NULL,
    user_id text NOT NULL REFERENCES user(id) ON DELETE restrict,
    occurred_on text NOT NULL,
    direction text NOT NULL,
    category text NOT NULL,
    title text NOT NULL,
    counterparty text,
    note text,
    gross_minor integer NOT NULL,
    tds_minor integer,
    other_deductions_minor integer,
    net_minor integer,
    currency text DEFAULT 'INR' NOT NULL,
    tags text DEFAULT '[]' NOT NULL,
    posting_id text REFERENCES postings(id) ON DELETE restrict,
    income_stream_id text REFERENCES income_streams(id) ON DELETE restrict,
    physical_asset_id text REFERENCES physical_assets(account_id) ON DELETE restrict,
    created_at integer DEFAULT (unixepoch() * 1000) NOT NULL,
    updated_at integer DEFAULT (unixepoch() * 1000) NOT NULL,
    deleted_at integer,
    for_whom text DEFAULT 'SELF' NOT NULL CHECK (for_whom IN ('SELF','FAMILY')),
    beneficiary_name text CHECK (beneficiary_name IS NULL OR (length(trim(beneficiary_name)) BETWEEN 1 AND 60)),
    beneficiary_relation text CHECK (beneficiary_relation IS NULL OR beneficiary_relation IN (${list(BENEFICIARY_RELATION_VALUES)})),
    CONSTRAINT money_journal_entries_direction_check CHECK((direction = 'IN' AND category IN (${list(IN)})) OR (direction = 'OUT' AND category IN (${list(OUT)}))),
    CONSTRAINT money_journal_entries_amounts_check CHECK(typeof(gross_minor) = 'integer' AND gross_minor >= 0 AND ${nonNegativeInt("tds_minor")} AND ${nonNegativeInt("other_deductions_minor")} AND ${nonNegativeInt("net_minor")} AND coalesce(tds_minor,0) + coalesce(other_deductions_minor,0) <= gross_minor),
    CONSTRAINT money_journal_entries_currency_check CHECK(currency = 'INR'),
    CONSTRAINT money_journal_entries_tags_check CHECK(json_valid(tags) AND json_type(tags) = 'array'),
    CONSTRAINT money_journal_entries_link_check CHECK(posting_id IS NULL OR income_stream_id IS NULL),
    CONSTRAINT money_journal_entries_title_check CHECK(length(trim(title)) > 0),
    CONSTRAINT money_journal_entries_date_check CHECK(${dateRule})
  )`,
  `CREATE INDEX IF NOT EXISTS money_journal_entries_user_live_idx ON money_journal_entries (user_id, deleted_at, occurred_on)`,
] as const;

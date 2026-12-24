-- 0048: add FAMILY_SUPPORT ("Family support") to the journal OUT categories
-- (earnings-money-flow.md D-MF4). SQLite cannot alter a CHECK in place, so the
-- table is rebuilt: create new, copy every row (tombstones included), drop old,
-- rename, recreate the index. Nothing references money_journal_entries, so the
-- drop cannot cascade. Rollback: rollback/0048_journal_family_support.down.sql.
-- Validation (run before and after; counts must match):
--   SELECT count(*), coalesce(sum(gross_minor),0) FROM money_journal_entries;
--   SELECT count(*) FROM money_journal_entries WHERE category = 'FAMILY_SUPPORT' AND direction <> 'OUT'; -- 0
--   PRAGMA foreign_key_check(money_journal_entries); -- no rows
CREATE TABLE money_journal_entries_new (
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
	CONSTRAINT money_journal_entries_direction_check CHECK((direction = 'IN' AND category IN ('SALARY','BONUS','VARIABLE_PAY','ARREARS','LEAVE_ENCASHMENT','ESOP_RSU_SALE','JOINING_RETENTION_BONUS','FREELANCE','GRATUITY','PF_WITHDRAWAL','REFUND_REIMBURSEMENT','GIFT','INTEREST_DIVIDEND','ASSET_SALE','OTHER_IN')) OR (direction = 'OUT' AND category IN ('GADGET_ELECTRONICS','EDUCATION','HEALTH_FITNESS','TRAVEL','VEHICLE','PROPERTY_HOME','FURNITURE_APPLIANCE','JEWELLERY_GOLD','WEDDING_EVENT','MEDICAL','GIFT_GIVEN','LOAN_REPAYMENT_LUMP','TAX_PAID','FAMILY_SUPPORT','OTHER_OUT'))),
	CONSTRAINT money_journal_entries_amounts_check CHECK(typeof(gross_minor) = 'integer' AND gross_minor >= 0 AND (tds_minor IS NULL OR (typeof(tds_minor) = 'integer' AND tds_minor >= 0)) AND (other_deductions_minor IS NULL OR (typeof(other_deductions_minor) = 'integer' AND other_deductions_minor >= 0)) AND (net_minor IS NULL OR (typeof(net_minor) = 'integer' AND net_minor >= 0)) AND coalesce(tds_minor,0) + coalesce(other_deductions_minor,0) <= gross_minor),
	CONSTRAINT money_journal_entries_currency_check CHECK(currency = 'INR'),
	CONSTRAINT money_journal_entries_tags_check CHECK(json_valid(tags) AND json_type(tags) = 'array'),
	CONSTRAINT money_journal_entries_link_check CHECK(posting_id IS NULL OR income_stream_id IS NULL),
	CONSTRAINT money_journal_entries_title_check CHECK(length(trim(title)) > 0),
	CONSTRAINT money_journal_entries_date_check CHECK(length(occurred_on) = 10 AND occurred_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(occurred_on, '+0 days') IS occurred_on)
);--> statement-breakpoint
INSERT INTO money_journal_entries_new (id, user_id, occurred_on, direction, category, title, counterparty, note, gross_minor, tds_minor, other_deductions_minor, net_minor, currency, tags, posting_id, income_stream_id, physical_asset_id, created_at, updated_at, deleted_at) SELECT id, user_id, occurred_on, direction, category, title, counterparty, note, gross_minor, tds_minor, other_deductions_minor, net_minor, currency, tags, posting_id, income_stream_id, physical_asset_id, created_at, updated_at, deleted_at FROM money_journal_entries;--> statement-breakpoint
DROP INDEX IF EXISTS money_journal_entries_user_live_idx;--> statement-breakpoint
DROP TABLE money_journal_entries;--> statement-breakpoint
ALTER TABLE money_journal_entries_new RENAME TO money_journal_entries;--> statement-breakpoint
CREATE INDEX money_journal_entries_user_live_idx ON money_journal_entries (user_id, deleted_at, occurred_on);

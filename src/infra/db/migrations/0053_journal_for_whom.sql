-- 0053: "for whom" on money journal entries (lifetime-money-journal.md, Amendment 2026-12-26, P12-AC1; D-MJ6/D-MJ7).
-- Class B reference table; additive only (ALTER TABLE ADD COLUMN, no rebuild). Existing rows read back as SELF.
-- The relation list mirrors RELATIONS in src/domain/family-held.ts. The cross-column rule
-- (SELF => name and relation NULL; FAMILY => both set) is enforced by the domain and store,
-- because SQLite cannot add a table-level CHECK by ALTER.
-- Rollback: rollback/0053_journal_for_whom.down.sql. Back up data/finance.db first.
-- Validation (run before and after; the first must match, the second must be 0):
--   SELECT count(*), coalesce(sum(gross_minor),0) FROM money_journal_entries;
--   SELECT count(*) FROM money_journal_entries WHERE for_whom='SELF' AND (beneficiary_name IS NOT NULL OR beneficiary_relation IS NOT NULL);
--   SELECT count(*) FROM money_journal_entries WHERE for_whom='FAMILY' AND (beneficiary_name IS NULL OR beneficiary_relation IS NULL);
ALTER TABLE `money_journal_entries` ADD `for_whom` text DEFAULT 'SELF' NOT NULL CHECK (for_whom IN ('SELF','FAMILY'));
--> statement-breakpoint
ALTER TABLE `money_journal_entries` ADD `beneficiary_name` text CHECK (beneficiary_name IS NULL OR (length(trim(beneficiary_name)) BETWEEN 1 AND 60));
--> statement-breakpoint
ALTER TABLE `money_journal_entries` ADD `beneficiary_relation` text CHECK (beneficiary_relation IS NULL OR beneficiary_relation IN ('SPOUSE','CHILD','PARENT','SIBLING','GRANDPARENT','GRANDCHILD','PARENT_IN_LAW','SIBLING_SPOUSE','OTHER_RELATIVE','NON_RELATIVE'));

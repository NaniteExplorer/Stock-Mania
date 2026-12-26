-- Rollback for 0053: drops the journal "for whom" columns (lifetime-money-journal.md, P12-AC1).
-- Back up first; then delete the 0053 row from __drizzle_migrations.
-- Data lost: every entry's for-whom tag, family member name and relation (entries themselves are kept).
-- Code deployed after 0053 must be reverted together with this script, or inserts fail on the dropped columns.
-- Requires SQLite >= 3.35 (DROP COLUMN). No index or view references these columns.
ALTER TABLE `money_journal_entries` DROP COLUMN `beneficiary_relation`;
--> statement-breakpoint
ALTER TABLE `money_journal_entries` DROP COLUMN `beneficiary_name`;
--> statement-breakpoint
ALTER TABLE `money_journal_entries` DROP COLUMN `for_whom`;

-- Rollback for 0045: lifetime money journal (lifetime-money-journal.md Phase B).
-- Back up first; then delete the 0045 row from __drizzle_migrations.
-- Only the owner's journal reference record is lost; no ledger data lives in this table.
DROP INDEX IF EXISTS `money_journal_entries_user_live_idx`;--> statement-breakpoint
DROP TABLE IF EXISTS `money_journal_entries`;

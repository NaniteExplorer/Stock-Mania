-- Rollback for 0040: dated PPF/EPF/NPS contributions and scheme SIP (deposits slice 3).
-- Back up the database first; then delete the 0040 row from __drizzle_migrations.
-- Dropping the table loses dated contribution rows (the ledger transactions they
-- posted stay in place and keep balances correct; valuation falls back to the
-- legacy deposit_contributions FY totals). Dropping the SIP columns turns every
-- scheme SIP off. SQLite >= 3.35 supports DROP COLUMN.
ALTER TABLE `deposit_terms` DROP COLUMN `sip_json`;
ALTER TABLE `deposit_terms` DROP COLUMN `sip_day`;
DROP INDEX IF EXISTS `scheme_contributions_account_idx`;
DROP INDEX IF EXISTS `scheme_contributions_live_key_uq`;
DROP TABLE IF EXISTS `scheme_contributions`;

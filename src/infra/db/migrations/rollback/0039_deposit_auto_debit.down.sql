-- Rollback for 0039: RD auto-debit flag (deposits slice 2b scope change).
-- Back up the database first; then delete the 0039 row from __drizzle_migrations.
-- Dropping the column reverts every RD to the "only recorded instalments count"
-- rule. No ledger data is touched. SQLite >= 3.35 supports DROP COLUMN.
ALTER TABLE `deposit_terms` DROP COLUMN `auto_debit`;

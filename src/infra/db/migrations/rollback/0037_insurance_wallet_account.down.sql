-- Rollback for 0037: Wallet insurance accounts tracked outside the ledger.
-- Back up the database first; then delete the 0037 row from __drizzle_migrations.
DROP INDEX IF EXISTS `insurance_wallet_records_account_idx`;
DROP TABLE IF EXISTS `insurance_wallet_records`;
ALTER TABLE `insurance_policies` DROP COLUMN `wallet_account_id`;

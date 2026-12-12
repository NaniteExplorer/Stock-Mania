-- Rollback of 0029 (wallet tombstones). Tombstoned mapping rows must go first or
-- the full unique indexes cannot be rebuilt; they carry no ledger data.
DROP INDEX IF EXISTS `wallet_account_map_wallet_uq`;
DROP INDEX IF EXISTS `wallet_account_map_kosh_uq`;
DELETE FROM `wallet_account_map` WHERE `deleted_at` IS NOT NULL;
ALTER TABLE `wallet_account_map` DROP COLUMN `deleted_at`;
CREATE UNIQUE INDEX `wallet_account_map_wallet_uq` ON `wallet_account_map` (`user_id`,`wallet_account_id`);
CREATE UNIQUE INDEX `wallet_account_map_kosh_uq` ON `wallet_account_map` (`user_id`,`kosh_account_id`);
ALTER TABLE `wallet_links` DROP COLUMN `deleted_at`;

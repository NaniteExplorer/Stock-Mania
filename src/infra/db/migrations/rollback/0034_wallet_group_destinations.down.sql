-- Restore only after all grouped destinations have been explicitly unlinked or restored from backup.
-- CREATE UNIQUE INDEX refuses rollback if duplicate live destinations remain; no data is deleted.
CREATE UNIQUE INDEX `wallet_account_map_kosh_uq` ON `wallet_account_map` (`user_id`,`kosh_account_id`) WHERE `deleted_at` IS NULL;
--> statement-breakpoint
DROP INDEX IF EXISTS `wallet_account_map_kosh_idx`;

DROP INDEX IF EXISTS `wallet_account_map_kosh_uq`;
--> statement-breakpoint
CREATE INDEX `wallet_account_map_kosh_idx` ON `wallet_account_map` (`user_id`,`kosh_account_id`) WHERE `deleted_at` IS NULL;

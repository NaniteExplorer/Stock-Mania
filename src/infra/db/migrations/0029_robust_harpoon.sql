DROP INDEX `wallet_account_map_wallet_uq`;--> statement-breakpoint
DROP INDEX `wallet_account_map_kosh_uq`;--> statement-breakpoint
ALTER TABLE `wallet_account_map` ADD `deleted_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `wallet_account_map_wallet_uq` ON `wallet_account_map` (`user_id`,`wallet_account_id`) WHERE "wallet_account_map"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `wallet_account_map_kosh_uq` ON `wallet_account_map` (`user_id`,`kosh_account_id`) WHERE "wallet_account_map"."deleted_at" IS NULL;--> statement-breakpoint
ALTER TABLE `wallet_links` ADD `deleted_at` integer;
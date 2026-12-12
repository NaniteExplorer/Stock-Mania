CREATE TABLE `wallet_account_map` (
	`user_id` text NOT NULL,
	`wallet_account_id` text NOT NULL,
	`wallet_account_name` text NOT NULL,
	`kosh_account_id` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`kosh_account_id`) REFERENCES `ledger_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `wallet_account_map_wallet_uq` ON `wallet_account_map` (`user_id`,`wallet_account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `wallet_account_map_kosh_uq` ON `wallet_account_map` (`user_id`,`kosh_account_id`);--> statement-breakpoint
CREATE TABLE `wallet_links` (
	`user_id` text PRIMARY KEY NOT NULL,
	`link_id` text NOT NULL,
	`auth_kind` text DEFAULT 'personal_token' NOT NULL,
	`sealed_token` text,
	`sealed_refresh_token` text,
	`token_expires_at` integer,
	`status` text DEFAULT 'active' NOT NULL,
	`interval_hours` integer DEFAULT 24 NOT NULL,
	`last_rev` text,
	`last_sync_at` integer,
	`last_result` text,
	`running_since` integer,
	`retry_after` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);

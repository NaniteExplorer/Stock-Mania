ALTER TABLE `insurance_policies` ADD `wallet_account_id` text;--> statement-breakpoint
CREATE TABLE `insurance_wallet_records` (
	`user_id` text NOT NULL REFERENCES user(id) ON DELETE CASCADE,
	`record_id` text NOT NULL,
	`wallet_account_id` text NOT NULL,
	`record_on` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`note` text NOT NULL,
	`synced_at` integer NOT NULL,
	`deleted_at` integer,
	PRIMARY KEY(`user_id`, `record_id`)
);--> statement-breakpoint
CREATE INDEX `insurance_wallet_records_account_idx` ON `insurance_wallet_records` (`user_id`,`wallet_account_id`);

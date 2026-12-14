CREATE TABLE `card_product_links` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`product_id` text NOT NULL,
	`deleted_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `ledger_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "card_product_links_fields_check" CHECK(length(product_id) BETWEEN 1 AND 120)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `card_product_links_account_unique` ON `card_product_links` (`account_id`);--> statement-breakpoint
CREATE INDEX `card_product_links_user_idx` ON `card_product_links` (`user_id`);--> statement-breakpoint
CREATE TABLE `card_benefit_uses` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`benefit_key` text NOT NULL,
	`used_on` text NOT NULL,
	`quantity` integer NOT NULL,
	`note` text,
	`deleted_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `ledger_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "card_benefit_uses_fields_check" CHECK(benefit_key IN ('lounge:domestic','lounge:international') AND typeof(quantity) = 'integer' AND quantity BETWEEN 1 AND 20 AND length(used_on) = 10 AND (note IS NULL OR length(note) <= 200))
);
--> statement-breakpoint
CREATE INDEX `card_benefit_uses_account_idx` ON `card_benefit_uses` (`user_id`,`account_id`,`used_on`);

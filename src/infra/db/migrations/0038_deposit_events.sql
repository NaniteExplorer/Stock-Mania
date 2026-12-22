CREATE TABLE `deposit_events` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`kind` text NOT NULL,
	`effective_on` text NOT NULL,
	`instalment_no` integer,
	`amount_minor` integer,
	`currency` text(3) DEFAULT 'INR' NOT NULL,
	`transaction_id` text,
	`earnings_transaction_id` text,
	`renewed_to_account_id` text,
	`details_json` text DEFAULT '{}' NOT NULL,
	`idempotency_key` text NOT NULL,
	`deleted_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `ledger_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`earnings_transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`renewed_to_account_id`) REFERENCES `ledger_accounts`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
CREATE UNIQUE INDEX `deposit_events_live_key_uq` ON `deposit_events` (`user_id`,`idempotency_key`) WHERE "deposit_events"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX `deposit_events_account_idx` ON `deposit_events` (`user_id`,`account_id`);

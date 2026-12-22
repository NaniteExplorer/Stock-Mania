CREATE TABLE `scheme_contributions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`kind` text NOT NULL,
	`contributed_on` text NOT NULL,
	`financial_year` text NOT NULL,
	`amount_minor` integer DEFAULT 0 NOT NULL,
	`employee_minor` integer DEFAULT 0 NOT NULL,
	`employer_minor` integer DEFAULT 0 NOT NULL,
	`voluntary_minor` integer DEFAULT 0 NOT NULL,
	`currency` text(3) DEFAULT 'INR' NOT NULL,
	`nps_scheme` text,
	`units_scaled` integer,
	`nav_scaled` integer,
	`source` text DEFAULT 'MANUAL' NOT NULL,
	`sip_due_on` text,
	`transaction_id` text,
	`equity_transaction_id` text,
	`from_account_id` text,
	`idempotency_key` text NOT NULL,
	`deleted_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `ledger_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`equity_transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`from_account_id`) REFERENCES `ledger_accounts`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
CREATE UNIQUE INDEX `scheme_contributions_live_key_uq` ON `scheme_contributions` (`user_id`,`idempotency_key`) WHERE "scheme_contributions"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX `scheme_contributions_account_idx` ON `scheme_contributions` (`user_id`,`account_id`,`financial_year`);--> statement-breakpoint
ALTER TABLE `deposit_terms` ADD `sip_day` integer;--> statement-breakpoint
ALTER TABLE `deposit_terms` ADD `sip_json` text;

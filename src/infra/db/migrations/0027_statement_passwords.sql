CREATE TABLE `statement_passwords` (
	`account_id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`hint` text,
	`ciphertext` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `ledger_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `statement_passwords_user_idx` ON `statement_passwords` (`user_id`);
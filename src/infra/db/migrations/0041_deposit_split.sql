ALTER TABLE `deposit_terms` ADD `split_to_account_id` text REFERENCES ledger_accounts(id);--> statement-breakpoint
ALTER TABLE `deposit_terms` ADD `split_percent_scaled` integer;

ALTER TABLE `insurance_policies` ADD `insurer_id` text;--> statement-breakpoint
ALTER TABLE `insurance_policies` ADD `category` text;--> statement-breakpoint
ALTER TABLE `insurance_policies` ADD `details_json` text;--> statement-breakpoint
ALTER TABLE `insurance_policies` ADD `payment_account_id` text REFERENCES ledger_accounts(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `insurance_policies` ADD `payment_keyword` text;

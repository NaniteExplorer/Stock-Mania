-- Per-account bank minimum (monthly average balance) for the Accounts analytics
-- (_architecture/requirements/accounts-analytics.md). Nullable: null = not set.
ALTER TABLE `ledger_accounts` ADD `min_balance_minor` integer;

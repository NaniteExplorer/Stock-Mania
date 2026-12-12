-- Drops the owner-entered minimum balances (SQLite >= 3.35). The values are lost;
-- export them first if they matter: SELECT id, min_balance_minor FROM ledger_accounts WHERE min_balance_minor IS NOT NULL;
ALTER TABLE `ledger_accounts` DROP COLUMN `min_balance_minor`;

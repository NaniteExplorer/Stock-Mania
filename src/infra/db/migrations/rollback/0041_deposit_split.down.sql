-- Rollback for 0041: NPS Tier I -> Tier II split (deposit-wallet-sync.md step 4).
-- Back up first; then delete the 0041 row from __drizzle_migrations.
-- Dropping the columns stops future splits; splits already posted stay as
-- ordinary Tier I -> Tier II transfers with their Tier II contribution rows.
ALTER TABLE `deposit_terms` DROP COLUMN `split_percent_scaled`;
ALTER TABLE `deposit_terms` DROP COLUMN `split_to_account_id`;

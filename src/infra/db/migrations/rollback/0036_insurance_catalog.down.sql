-- Rollback for 0036_insurance_catalog. Drops the catalogue insurer, category, owner-typed
-- plan details and Wallet premium link from insurance_policies (SQLite >= 3.35).
-- Back up the database first; then delete the 0036 row from __drizzle_migrations.
-- Policies, premiums and ledger transactions are untouched.
ALTER TABLE `insurance_policies` DROP COLUMN `payment_keyword`;
ALTER TABLE `insurance_policies` DROP COLUMN `payment_account_id`;
ALTER TABLE `insurance_policies` DROP COLUMN `details_json`;
ALTER TABLE `insurance_policies` DROP COLUMN `category`;
ALTER TABLE `insurance_policies` DROP COLUMN `insurer_id`;

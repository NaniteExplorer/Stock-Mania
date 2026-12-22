-- Rollback for 0043: NPS investment choice / projection inputs (nps-projection.md step 2).
-- Back up first; then delete the 0043 row from __drizzle_migrations.
-- Only projection settings are lost; no ledger data lives in these columns.
ALTER TABLE `deposit_terms` DROP COLUMN `nps_subscriber`;
ALTER TABLE `deposit_terms` DROP COLUMN `nps_target_date`;
ALTER TABLE `deposit_terms` DROP COLUMN `nps_return_json`;
ALTER TABLE `deposit_terms` DROP COLUMN `nps_allocation_json`;
ALTER TABLE `deposit_terms` DROP COLUMN `nps_choice`;

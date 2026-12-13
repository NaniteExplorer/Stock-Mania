-- Reverses 0032 (SQLite >= 3.35). Schedules, their actions and chosen horizons are lost;
-- export first if they matter:
--   SELECT * FROM contribution_schedules; SELECT * FROM contribution_schedule_actions;
--   SELECT * FROM holding_horizons; SELECT id, horizon FROM ledger_accounts WHERE horizon IS NOT NULL;
--   SELECT id, institution_id FROM deposit_terms WHERE institution_id IS NOT NULL;
DROP TABLE IF EXISTS `contribution_schedule_actions`;
DROP TABLE IF EXISTS `contribution_schedules`;
DROP TABLE IF EXISTS `holding_horizons`;
-- A column with a CHECK or REFERENCES cannot be dropped in place on every SQLite build;
-- if DROP COLUMN refuses, rebuild the table without it.
ALTER TABLE `deposit_terms` DROP COLUMN `institution_id`;
ALTER TABLE `ledger_accounts` DROP COLUMN `horizon`;

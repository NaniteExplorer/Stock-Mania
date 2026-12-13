-- Reverses 0033 (SQLite >= 3.35). Tombstoned rows are DELETED, because the old full unique
-- index cannot hold a tombstone and a live row for the same holding. Export them first:
--   SELECT * FROM holding_horizons WHERE deleted_at IS NOT NULL;
--   SELECT * FROM contribution_schedule_actions WHERE deleted_at IS NOT NULL;
DELETE FROM `holding_horizons` WHERE `deleted_at` IS NOT NULL;
DELETE FROM `contribution_schedule_actions` WHERE `deleted_at` IS NOT NULL;
DROP INDEX IF EXISTS `holding_horizons_holding_uq`;
CREATE UNIQUE INDEX `holding_horizons_holding_uq` ON `holding_horizons` (`user_id`,`instrument_id`);
ALTER TABLE `holding_horizons` DROP COLUMN `deleted_at`;
ALTER TABLE `contribution_schedule_actions` DROP COLUMN `deleted_at`;
ALTER TABLE `contribution_schedule_actions` DROP COLUMN `currency`;

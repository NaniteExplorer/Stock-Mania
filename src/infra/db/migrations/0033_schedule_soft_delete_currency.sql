-- Follow-up to 0032 (schema-integrity guards): soft delete on both new owner tables,
-- and the currency beside contribution_schedule_actions.amount_minor.
ALTER TABLE `holding_horizons` ADD `deleted_at` integer;
--> statement-breakpoint
DROP INDEX IF EXISTS `holding_horizons_holding_uq`;
--> statement-breakpoint
CREATE UNIQUE INDEX `holding_horizons_holding_uq` ON `holding_horizons` (`user_id`,`instrument_id`) WHERE "holding_horizons"."deleted_at" IS NULL;
--> statement-breakpoint
ALTER TABLE `contribution_schedule_actions` ADD `currency` text(3) DEFAULT 'INR' NOT NULL;
--> statement-breakpoint
ALTER TABLE `contribution_schedule_actions` ADD `deleted_at` integer;

-- Investments redesign (_architecture/requirements/investments-redesign.md, step 6):
-- owner-chosen worth horizon, deposit platform link, contribution schedules.
-- Additive only: every new column is nullable, every new table is empty.
ALTER TABLE `ledger_accounts` ADD `horizon` text CHECK (`horizon` IN ('SHORT','MID','LONG'));
--> statement-breakpoint
ALTER TABLE `deposit_terms` ADD `institution_id` text REFERENCES `institutions`(`id`);
--> statement-breakpoint
CREATE TABLE `holding_horizons` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`instrument_id` text NOT NULL,
	`horizon` text NOT NULL CHECK (`horizon` IN ('SHORT','MID','LONG')),
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`instrument_id`) REFERENCES `instruments`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `holding_horizons_holding_uq` ON `holding_horizons` (`user_id`,`instrument_id`);
--> statement-breakpoint
CREATE TABLE `contribution_schedules` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`target` text NOT NULL,
	`account_id` text NOT NULL,
	`instrument_id` text,
	`institution_id` text,
	`funding_account_id` text,
	`label` text NOT NULL,
	`starts_on` text NOT NULL,
	`cadence` text DEFAULT 'MONTHLY' NOT NULL,
	`amount_minor` integer NOT NULL,
	`currency` text(3) DEFAULT 'INR' NOT NULL,
	`step_up_kind` text,
	`step_up_percent_scaled` integer,
	`step_up_minor` integer,
	`ends_on` text,
	`grace_days` integer DEFAULT 3 NOT NULL,
	`auto_confirm` integer DEFAULT false NOT NULL,
	`deleted_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`instrument_id`) REFERENCES `instruments`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`institution_id`) REFERENCES `institutions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`funding_account_id`) REFERENCES `ledger_accounts`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "contribution_schedules_amount_positive" CHECK("contribution_schedules"."amount_minor" > 0),
	CONSTRAINT "contribution_schedules_grace_not_negative" CHECK("contribution_schedules"."grace_days" >= 0),
	CONSTRAINT "contribution_schedules_step_up_shape" CHECK(("contribution_schedules"."step_up_kind" IS NULL AND "contribution_schedules"."step_up_percent_scaled" IS NULL AND "contribution_schedules"."step_up_minor" IS NULL)
          OR ("contribution_schedules"."step_up_kind" = 'PERCENT' AND "contribution_schedules"."step_up_percent_scaled" IS NOT NULL AND "contribution_schedules"."step_up_minor" IS NULL)
          OR ("contribution_schedules"."step_up_kind" = 'AMOUNT' AND "contribution_schedules"."step_up_minor" IS NOT NULL AND "contribution_schedules"."step_up_percent_scaled" IS NULL))
);
--> statement-breakpoint
CREATE INDEX `contribution_schedules_user_idx` ON `contribution_schedules` (`user_id`,`target`);
--> statement-breakpoint
CREATE TABLE `contribution_schedule_actions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`schedule_id` text NOT NULL,
	`type` text NOT NULL,
	`due_on` text,
	`paid_on` text,
	`from_on` text,
	`until_on` text,
	`amount_minor` integer,
	`posted_transaction_id` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`schedule_id`) REFERENCES `contribution_schedules`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "contribution_schedule_actions_shape" CHECK(("contribution_schedule_actions"."type" IN ('OVERRIDE','SKIP','PAID') AND "contribution_schedule_actions"."due_on" IS NOT NULL)
          OR ("contribution_schedule_actions"."type" IN ('CHANGE_AMOUNT','STOP','RESUME') AND "contribution_schedule_actions"."from_on" IS NOT NULL)
          OR ("contribution_schedule_actions"."type" = 'PAUSE' AND "contribution_schedule_actions"."from_on" IS NOT NULL AND "contribution_schedule_actions"."until_on" IS NOT NULL AND "contribution_schedule_actions"."until_on" >= "contribution_schedule_actions"."from_on")),
	CONSTRAINT "contribution_schedule_actions_amount" CHECK("contribution_schedule_actions"."type" NOT IN ('OVERRIDE','PAID','CHANGE_AMOUNT') OR ("contribution_schedule_actions"."amount_minor" IS NOT NULL AND "contribution_schedule_actions"."amount_minor" > 0)),
	CONSTRAINT "contribution_schedule_actions_paid_on" CHECK("contribution_schedule_actions"."type" <> 'PAID' OR "contribution_schedule_actions"."paid_on" IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX `contribution_schedule_actions_schedule_idx` ON `contribution_schedule_actions` (`schedule_id`,`created_at`);
--> statement-breakpoint
CREATE UNIQUE INDEX `contribution_schedule_actions_posted_uq` ON `contribution_schedule_actions` (`posted_transaction_id`) WHERE "contribution_schedule_actions"."posted_transaction_id" IS NOT NULL;

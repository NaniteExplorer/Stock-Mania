CREATE TABLE `employments` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	`employer_name` text NOT NULL,
	`institution_id` text,
	`role` text NOT NULL,
	`team` text,
	`location` text,
	`started_on` text NOT NULL,
	`ended_on` text,
	`end_reason` text,
	`notes` text,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`institution_id`) REFERENCES `institutions`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "employments_fields_check" CHECK(length(trim(employer_name)) > 0 AND length(trim(role)) > 0 AND (end_reason IS NULL OR (end_reason IN ('SWITCH','LAYOFF','OTHER') AND ended_on IS NOT NULL)) AND (ended_on IS NULL OR ended_on >= started_on)),
	CONSTRAINT "employments_dates_check" CHECK((started_on IS NULL OR (length(started_on) = 10 AND started_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(started_on, '+0 days') IS started_on)) AND (ended_on IS NULL OR (length(ended_on) = 10 AND ended_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(ended_on, '+0 days') IS ended_on)))
);
--> statement-breakpoint
CREATE INDEX `employments_user_live_idx` ON `employments` (`user_id`,`deleted_at`,`started_on`);--> statement-breakpoint
CREATE TABLE `compensation_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	`employment_id` text NOT NULL,
	`effective_on` text NOT NULL,
	`kind` text NOT NULL,
	`title_at_revision` text,
	`ctc_total_minor` integer,
	`currency` text DEFAULT 'INR' NOT NULL,
	`gross_monthly_minor` integer,
	`employee_pf_minor` integer,
	`professional_tax_minor` integer,
	`tds_minor` integer,
	`other_deductions_minor` integer,
	`net_monthly_minor` integer,
	`notes` text,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`employment_id`) REFERENCES `employments`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "compensation_revisions_kind_check" CHECK(kind IN ('JOINING','APPRAISAL','PROMOTION','COUNTER_OFFER','CORRECTION')),
	CONSTRAINT "compensation_revisions_currency_check" CHECK(currency = 'INR'),
	CONSTRAINT "compensation_revisions_amounts_check" CHECK((ctc_total_minor IS NULL OR (typeof(ctc_total_minor) = 'integer' AND ctc_total_minor >= 0)) AND (gross_monthly_minor IS NULL OR (typeof(gross_monthly_minor) = 'integer' AND gross_monthly_minor >= 0)) AND (employee_pf_minor IS NULL OR (typeof(employee_pf_minor) = 'integer' AND employee_pf_minor >= 0)) AND (professional_tax_minor IS NULL OR (typeof(professional_tax_minor) = 'integer' AND professional_tax_minor >= 0)) AND (tds_minor IS NULL OR (typeof(tds_minor) = 'integer' AND tds_minor >= 0)) AND (other_deductions_minor IS NULL OR (typeof(other_deductions_minor) = 'integer' AND other_deductions_minor >= 0)) AND (net_monthly_minor IS NULL OR (typeof(net_monthly_minor) = 'integer' AND net_monthly_minor >= 0))),
	CONSTRAINT "compensation_revisions_date_check" CHECK(effective_on IS NULL OR (length(effective_on) = 10 AND effective_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(effective_on, '+0 days') IS effective_on))
);
--> statement-breakpoint
CREATE INDEX `compensation_revisions_user_idx` ON `compensation_revisions` (`user_id`,`employment_id`,`effective_on`);--> statement-breakpoint
CREATE UNIQUE INDEX `compensation_revisions_live_date_unique` ON `compensation_revisions` (`employment_id`,`effective_on`) WHERE "compensation_revisions"."deleted_at" IS NULL;--> statement-breakpoint
CREATE TABLE `compensation_components` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`deleted_at` integer,
	`revision_id` text NOT NULL,
	`kind` text NOT NULL,
	`label` text NOT NULL,
	`annual_minor` integer NOT NULL,
	`is_one_time` integer DEFAULT false NOT NULL,
	`units` integer,
	`grant_value_minor` integer,
	`vesting_years` integer,
	`cliff_months` integer,
	`vesting_start_on` text,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`revision_id`) REFERENCES `compensation_revisions`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "compensation_components_fields_check" CHECK(kind IN ('BASE','HRA_ALLOWANCES','VARIABLE_TARGET','JOINING_BONUS','RETENTION_BONUS','EQUITY_GRANT','EMPLOYER_PF','GRATUITY','BENEFITS','OTHER') AND length(trim(label)) > 0 AND typeof(annual_minor) = 'integer' AND annual_minor >= 0 AND is_one_time IN (0,1)),
	CONSTRAINT "compensation_components_equity_check" CHECK((kind = 'EQUITY_GRANT' AND typeof(grant_value_minor) = 'integer' AND grant_value_minor >= 0 AND typeof(vesting_years) = 'integer' AND vesting_years BETWEEN 1 AND 10 AND typeof(cliff_months) = 'integer' AND cliff_months BETWEEN 0 AND 120 AND vesting_start_on IS NOT NULL AND (units IS NULL OR (typeof(units) = 'integer' AND units >= 0))) OR (kind <> 'EQUITY_GRANT' AND grant_value_minor IS NULL AND vesting_years IS NULL AND cliff_months IS NULL AND vesting_start_on IS NULL AND units IS NULL)),
	CONSTRAINT "compensation_components_date_check" CHECK(vesting_start_on IS NULL OR (length(vesting_start_on) = 10 AND vesting_start_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(vesting_start_on, '+0 days') IS vesting_start_on))
);
--> statement-breakpoint
CREATE INDEX `compensation_components_user_idx` ON `compensation_components` (`user_id`,`revision_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `compensation_components_live_unique` ON `compensation_components` (`revision_id`,`kind`,`label`) WHERE "compensation_components"."deleted_at" IS NULL;
CREATE TABLE `credit_score_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE cascade,
	`bureau` text NOT NULL,
	`score` integer NOT NULL,
	`as_of` text NOT NULL,
	`source_note` text NOT NULL,
	`deleted_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	CONSTRAINT "credit_score_snapshots_fields_check" CHECK(bureau IN ('CIBIL','EXPERIAN','EQUIFAX','CRIF') AND typeof(score) = 'integer' AND score BETWEEN 300 AND 900 AND length(source_note) <= 120 AND length(as_of) = 10 AND date(as_of, '+0 days') IS as_of)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `credit_score_snapshots_live_unique` ON `credit_score_snapshots` (`user_id`,`bureau`,`as_of`) WHERE "credit_score_snapshots"."deleted_at" IS NULL;--> statement-breakpoint
CREATE TABLE `credit_events` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE cascade,
	`kind` text NOT NULL,
	`occurred_on` text NOT NULL,
	`account_id` text REFERENCES `ledger_accounts`(`id`) ON DELETE set null,
	`lender` text,
	`note` text,
	`deleted_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	CONSTRAINT "credit_events_fields_check" CHECK(kind IN ('LATE_PAYMENT','HARD_ENQUIRY') AND length(occurred_on) = 10 AND date(occurred_on, '+0 days') IS occurred_on AND (lender IS NULL OR length(lender) <= 80) AND (note IS NULL OR length(note) <= 200))
);
--> statement-breakpoint
CREATE INDEX `credit_events_user_idx` ON `credit_events` (`user_id`,`deleted_at`,`occurred_on`);--> statement-breakpoint
CREATE TABLE `credit_attestations` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE cascade,
	`kind` text NOT NULL,
	`attested_on` text NOT NULL,
	`window_months` integer DEFAULT 12 NOT NULL,
	`deleted_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	CONSTRAINT "credit_attestations_fields_check" CHECK(kind IN ('LATE_PAYMENT','HARD_ENQUIRY') AND typeof(window_months) = 'integer' AND window_months BETWEEN 6 AND 24 AND length(attested_on) = 10 AND date(attested_on, '+0 days') IS attested_on)
);
--> statement-breakpoint
CREATE INDEX `credit_attestations_user_idx` ON `credit_attestations` (`user_id`,`deleted_at`,`attested_on`);

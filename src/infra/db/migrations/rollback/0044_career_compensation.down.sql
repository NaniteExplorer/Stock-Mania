-- Rollback for 0044: career compensation (career-compensation-growth.md CC-3).
-- Back up first; then delete the 0044 row from __drizzle_migrations.
-- Only the owner's career reference record is lost; no ledger data lives in these tables.
DROP TABLE IF EXISTS `compensation_components`;--> statement-breakpoint
DROP TABLE IF EXISTS `compensation_revisions`;--> statement-breakpoint
DROP TABLE IF EXISTS `employments`;

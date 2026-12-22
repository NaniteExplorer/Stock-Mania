-- Rollback for 0046: credit health (credit-health.md CH.3).
-- Back up first; then delete the 0046 row from __drizzle_migrations.
-- Only owner-entered credit scores, events and statements are lost; no ledger data lives here.
DROP INDEX IF EXISTS `credit_attestations_user_idx`;--> statement-breakpoint
DROP TABLE IF EXISTS `credit_attestations`;--> statement-breakpoint
DROP INDEX IF EXISTS `credit_events_user_idx`;--> statement-breakpoint
DROP TABLE IF EXISTS `credit_events`;--> statement-breakpoint
DROP INDEX IF EXISTS `credit_score_snapshots_live_unique`;--> statement-breakpoint
DROP TABLE IF EXISTS `credit_score_snapshots`;

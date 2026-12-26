-- Rollback for 0049: card lifecycle events (access-tier-history.md step 2).
-- Back up first; then delete the 0049 row from __drizzle_migrations.
-- Only owner-entered card lifecycle assertions are lost; no ledger data lives here and
-- nothing references this table. card_product_links keeps its current product.
DROP INDEX IF EXISTS `cle_one_open_per_account`;--> statement-breakpoint
DROP INDEX IF EXISTS `cle_account_idx`;--> statement-breakpoint
DROP TABLE IF EXISTS `card_lifecycle_events`;

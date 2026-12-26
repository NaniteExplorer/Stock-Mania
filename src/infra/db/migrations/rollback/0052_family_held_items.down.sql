-- Rollback for 0052: the "Bought for family" register (family-held-assets-feasibility.md §4.3).
-- Back up first; then delete the 0052 row from __drizzle_migrations.
-- Data lost: the register only. Funding transactions stay in the ledger as ordinary
-- expenses (gifts) or receivables (loans), so net worth is unchanged by this rollback.
DROP INDEX IF EXISTS `family_held_items_user_live_idx`;
--> statement-breakpoint
DROP INDEX IF EXISTS `family_held_items_funding_uq`;
--> statement-breakpoint
DROP INDEX IF EXISTS `family_held_items_user_idem_uq`;
--> statement-breakpoint
DROP TABLE IF EXISTS `family_held_items`;

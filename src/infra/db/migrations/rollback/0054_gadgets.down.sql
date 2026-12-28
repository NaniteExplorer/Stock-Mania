-- Rollback for 0054: the gadget register (lent-money-and-gadgets.md).
-- Back up first; then delete the 0054 row from __drizzle_migrations.
-- Data lost: the gadget register only. Nothing else reads it, so net worth, the ledger,
-- Wallet sync and the journal are unchanged.
DROP INDEX IF EXISTS `gadget_costs_gadget_idx`;
--> statement-breakpoint
DROP TABLE IF EXISTS `gadget_costs`;
--> statement-breakpoint
DROP INDEX IF EXISTS `gadgets_user_live_idx`;
--> statement-breakpoint
DROP TABLE IF EXISTS `gadgets`;

-- Rollback for 0038: deposit lifecycle events (deposits redesign slice 2).
-- Back up the database first; then delete the 0038 row from __drizzle_migrations.
-- Dropping the table loses lifecycle history (closures, renewals, RD instalment
-- marks). The ledger transactions those events booked stay in place and keep
-- balances correct; only the status derivation reverts to "active / maturity due".
DROP INDEX IF EXISTS `deposit_events_account_idx`;
DROP INDEX IF EXISTS `deposit_events_live_key_uq`;
DROP TABLE IF EXISTS `deposit_events`;

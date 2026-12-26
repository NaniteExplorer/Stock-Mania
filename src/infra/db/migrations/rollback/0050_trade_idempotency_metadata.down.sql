-- Rollback for 0050: trade idempotency and persisted trade metadata (investments-robustness-review.md batch C).
-- Back up first; then delete the 0050 row from __drizzle_migrations.
-- Data lost: idempotency keys (retries are no longer deduplicated), the RBI-redemption flag
-- (SGB redemptions fall back to taxable until re-flagged), the stored lot method / charge split
-- (corrections fall back to FIFO with the caveat), and stamped per-lot INR cost (reports re-resolve FX).
-- Ledger, trades, lots and lot_matches rows are untouched.
DROP INDEX IF EXISTS `trades_user_idempotency_uq`;
--> statement-breakpoint
ALTER TABLE `trades` DROP COLUMN `idempotency_key`;
--> statement-breakpoint
ALTER TABLE `trades` DROP COLUMN `is_rbi_redemption`;
--> statement-breakpoint
ALTER TABLE `trades` DROP COLUMN `lot_method`;
--> statement-breakpoint
ALTER TABLE `trades` DROP COLUMN `capitalisation`;
--> statement-breakpoint
ALTER TABLE `trades` DROP COLUMN `deductible_charges_minor`;
--> statement-breakpoint
ALTER TABLE `lots` DROP COLUMN `inr_cost_minor`;
--> statement-breakpoint
ALTER TABLE `lots` DROP COLUMN `fx_rate`;
--> statement-breakpoint
ALTER TABLE `lots` DROP COLUMN `fx_source`;

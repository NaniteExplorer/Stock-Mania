-- 0050: trade idempotency and persisted trade metadata (investments-robustness-review.md batch C: F4, F9, F19, F26).
-- Additive only: nullable columns or columns with a default, plus one unique index. No row is rewritten.
--   trades.idempotency_key + unique (user_id, idempotency_key): a retried submit returns the stored trade (F4).
--     SQLite treats NULLs as distinct, so every pre-0050 trade (key NULL) stays valid.
--   trades.is_rbi_redemption: SGB redeemed with the RBI, exempt under s.47(viic) (F19).
--   trades.lot_method / capitalisation / deductible_charges_minor: the sale's method and the
--     deductible split, so a correction re-matches the way the original did (F9).
--   lots.inr_cost_minor / fx_rate / fx_source: trade-date INR cost of a foreign lot (F26).
-- Rollback: rollback/0050_trade_idempotency_metadata.down.sql. Back up data/finance.db before migrating.
-- Validation (each must return 0 rows):
--   SELECT user_id, idempotency_key, COUNT(*) FROM trades WHERE idempotency_key IS NOT NULL GROUP BY 1,2 HAVING COUNT(*)>1;
--   SELECT id FROM trades WHERE is_rbi_redemption = 1 AND side <> 'SELL';
--   SELECT id FROM lots WHERE fx_source IS NOT NULL AND (inr_cost_minor IS NULL OR fx_rate IS NULL);
ALTER TABLE `trades` ADD `idempotency_key` text;
--> statement-breakpoint
ALTER TABLE `trades` ADD `is_rbi_redemption` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `trades` ADD `lot_method` text;
--> statement-breakpoint
ALTER TABLE `trades` ADD `capitalisation` text;
--> statement-breakpoint
ALTER TABLE `trades` ADD `deductible_charges_minor` integer;
--> statement-breakpoint
CREATE UNIQUE INDEX `trades_user_idempotency_uq` ON `trades` (`user_id`,`idempotency_key`);
--> statement-breakpoint
ALTER TABLE `lots` ADD `inr_cost_minor` integer;
--> statement-breakpoint
ALTER TABLE `lots` ADD `fx_rate` integer;
--> statement-breakpoint
ALTER TABLE `lots` ADD `fx_source` text;

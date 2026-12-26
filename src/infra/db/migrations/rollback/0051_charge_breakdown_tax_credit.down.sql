-- Rollback for 0051: charge-breakdown status, tax credits and the STT split (avg-buy-price-incl-excl-tax.md).
-- Back up first; then delete the 0051 row from __drizzle_migrations.
-- Data lost: charge status, TCS/TDS credits recorded after 0051 (re-enter them), and the STT split per
-- lot / match. Trades written after 0051 keep their per-component charge columns (those pre-date 0051).
-- Code deployed after 0051 must be reverted together with this script, or inserts fail on the dropped columns.
ALTER TABLE `lot_matches` DROP COLUMN `non_deductible_sell_charges_minor`;
--> statement-breakpoint
ALTER TABLE `lot_matches` DROP COLUMN `non_deductible_buy_charges_minor`;
--> statement-breakpoint
ALTER TABLE `lots` DROP COLUMN `non_deductible_buy_charges_minor`;
--> statement-breakpoint
ALTER TABLE `trades` DROP COLUMN `tax_credit_kind`;
--> statement-breakpoint
ALTER TABLE `trades` DROP COLUMN `tax_credit_minor`;
--> statement-breakpoint
ALTER TABLE `trades` DROP COLUMN `breakdown_status`;

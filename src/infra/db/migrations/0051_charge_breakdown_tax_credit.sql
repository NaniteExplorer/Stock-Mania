-- 0051: charge-breakdown status, tax credits (TCS/TDS) and the non-deductible (STT) split.
-- Plan: _architecture/requirements/avg-buy-price-incl-excl-tax.md (owner decisions D1–D3, 2026-12-25).
-- Mutation class A (ledger tables), additive only: every new column is nullable or has a default.
-- The backfill fills ONLY the new columns, from facts already in the same row (or the lot's buy
-- trade). It never rewrites an existing column, and every statement is guarded on the new column,
-- so running the block twice changes 0 rows. Historic lot_matches keep 0 (not restated).
--   trades.breakdown_status   'ENTERED' | 'CONTRACT_NOTE' | 'FUSED' | 'UNKNOWN' (D3)
--   trades.tax_credit_minor TCS/TDS paid with the trade, in INR minor units. Never a cost.
--   trades.tax_credit_kind  'TCS_LRS' | 'TDS' | NULL
--   lots.non_deductible_buy_charges_minor        STT inside buy_charges_minor (original quantity)
--   lot_matches.non_deductible_buy/sell_charges_minor  STT taken by the match; sell_charges_minor
--     keeps holding only the deductible part, as before.
-- Rollback: rollback/0051_charge_breakdown_tax_credit.down.sql. Back up data/finance.db first.
-- Validation (each must return 0 rows / 0):
--   SELECT COUNT(*) FROM trades WHERE breakdown_status IS NULL;
--   SELECT id FROM trades WHERE breakdown_status NOT IN ('ENTERED','CONTRACT_NOTE','FUSED','UNKNOWN');
--   SELECT id FROM lots WHERE non_deductible_buy_charges_minor > buy_charges_minor OR non_deductible_buy_charges_minor < 0;
--   SELECT id FROM trades WHERE tax_credit_minor < 0 OR (tax_credit_minor > 0 AND tax_credit_kind IS NULL);
ALTER TABLE `trades` ADD `breakdown_status` text;
--> statement-breakpoint
ALTER TABLE `trades` ADD `tax_credit_minor` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `trades` ADD `tax_credit_kind` text;
--> statement-breakpoint
ALTER TABLE `lots` ADD `non_deductible_buy_charges_minor` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `lot_matches` ADD `non_deductible_buy_charges_minor` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `lot_matches` ADD `non_deductible_sell_charges_minor` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE `trades` SET `breakdown_status` = 'CONTRACT_NOTE'
 WHERE `breakdown_status` IS NULL
   AND (`brokerage_minor` + `stt_minor` + `exchange_txn_charge_minor` + `sebi_turnover_fee_minor`
        + `stamp_duty_minor` + `gst_minor` + `dp_charges_minor`) > 0;
--> statement-breakpoint
UPDATE `trades` SET `breakdown_status` = 'FUSED'
 WHERE `breakdown_status` IS NULL AND `other_charges_minor` > 0;
--> statement-breakpoint
UPDATE `trades` SET `breakdown_status` = 'UNKNOWN'
 WHERE `breakdown_status` IS NULL;
--> statement-breakpoint
UPDATE `lots` SET `non_deductible_buy_charges_minor` = (
   SELECT MIN(`lots`.`buy_charges_minor`,
              t.`stt_minor` * `lots`.`buy_charges_minor`
                / (t.`brokerage_minor` + t.`stt_minor` + t.`exchange_txn_charge_minor` + t.`sebi_turnover_fee_minor`
                   + t.`stamp_duty_minor` + t.`gst_minor` + t.`dp_charges_minor` + t.`other_charges_minor`))
     FROM `trades` t WHERE t.`id` = `lots`.`buy_trade_id`)
 WHERE `non_deductible_buy_charges_minor` = 0
   AND `buy_charges_minor` > 0
   AND EXISTS (SELECT 1 FROM `trades` t WHERE t.`id` = `lots`.`buy_trade_id`
                AND t.`stt_minor` > 0 AND (t.`capitalisation` IS NULL OR t.`capitalisation` <> 'EXPENSE'));

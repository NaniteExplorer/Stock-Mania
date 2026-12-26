-- 0049: card lifecycle events (access-tier-history.md step 2, D1/D4; MEMORY P8b/P8c).
-- Class B owner assertions: opened / product changed / closed / marked inactive /
-- reactivated / add-on flag, each with a dated confidence. Never ledger evidence,
-- never read by Health, the composite or tier_history. Additive only: no existing
-- table is altered and nothing references this table.
-- Rollback: rollback/0049_card_lifecycle.down.sql (DROP TABLE; ledger untouched).
-- Back up data/finance.db before migrating.
-- Validation (each must return 0 rows):
--   SELECT account_id, COUNT(*) FROM card_lifecycle_events WHERE kind='OPENED' AND deleted_at IS NULL GROUP BY 1 HAVING COUNT(*)>1;
--   SELECT e.id FROM card_lifecycle_events e JOIN ledger_accounts a ON a.id=e.account_id WHERE a.user_id<>e.user_id;
--   SELECT c.account_id FROM card_lifecycle_events c WHERE c.kind='CLOSED' AND c.deleted_at IS NULL AND c.effective_on < (SELECT o.effective_on FROM card_lifecycle_events o WHERE o.account_id=c.account_id AND o.kind='OPENED' AND o.deleted_at IS NULL);
--   Link consistency (latest live product event = card_product_links.product_id):
--   SELECT l.account_id FROM card_product_links l JOIN card_lifecycle_events e ON e.id = (SELECT x.id FROM card_lifecycle_events x WHERE x.account_id=l.account_id AND x.kind IN ('OPENED','PRODUCT_CHANGED') AND x.deleted_at IS NULL ORDER BY x.effective_on DESC, CASE x.kind WHEN 'PRODUCT_CHANGED' THEN 1 ELSE 0 END DESC, x.id DESC LIMIT 1) WHERE l.deleted_at IS NULL AND l.product_id <> e.product_id;
CREATE TABLE `card_lifecycle_events` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE cascade,
	`account_id` text NOT NULL REFERENCES `ledger_accounts`(`id`) ON DELETE cascade,
	`kind` text NOT NULL,
	`effective_on` text NOT NULL,
	`precision` text NOT NULL,
	`product_id` text,
	`is_addon` integer,
	`source` text NOT NULL,
	`note` text,
	`deleted_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	CONSTRAINT "cle_kind_check" CHECK(kind IN ('OPENED','PRODUCT_CHANGED','CLOSED','MARKED_INACTIVE','REACTIVATED','ADDON_SET')),
	CONSTRAINT "cle_precision_check" CHECK(precision IN ('EXACT','MONTH','INFERRED','ASSUMED')),
	CONSTRAINT "cle_source_check" CHECK(source IN ('OWNER','BACKFILL','WALLET_IMPORT')),
	CONSTRAINT "cle_product_check" CHECK(kind NOT IN ('OPENED','PRODUCT_CHANGED') OR (product_id IS NOT NULL AND length(product_id) BETWEEN 1 AND 120)),
	CONSTRAINT "cle_addon_check" CHECK(is_addon IS NULL OR is_addon IN (0,1)),
	CONSTRAINT "cle_date_check" CHECK(length(effective_on) = 10 AND date(effective_on, '+0 days') IS effective_on),
	CONSTRAINT "cle_note_check" CHECK(note IS NULL OR length(note) <= 200)
);
--> statement-breakpoint
CREATE INDEX `cle_account_idx` ON `card_lifecycle_events` (`user_id`,`account_id`,`effective_on`);--> statement-breakpoint
CREATE UNIQUE INDEX `cle_one_open_per_account` ON `card_lifecycle_events` (`account_id`) WHERE kind = 'OPENED' AND deleted_at IS NULL;

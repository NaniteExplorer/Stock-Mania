-- Rollback for 0035_card_benefits. Drops owner-entered card links and logged benefit
-- uses: back up the database first. Then delete the 0035 row from __drizzle_migrations.
DROP INDEX IF EXISTS `card_benefit_uses_account_idx`;
DROP TABLE IF EXISTS `card_benefit_uses`;
DROP INDEX IF EXISTS `card_product_links_user_idx`;
DROP INDEX IF EXISTS `card_product_links_account_unique`;
DROP TABLE IF EXISTS `card_product_links`;

-- Rollback for 0042: official PPF/EPF dated rates (deposit-wallet-sync.md Phase 2 step 2).
-- Back up first; then delete the 0042 row from __drizzle_migrations.
-- Dropping the table loses rates added in the Official rates editor; the deposit
-- mapper then falls back to the yearly code table (OFFICIAL_SCHEME_RATES).
DROP INDEX IF EXISTS `official_scheme_rates_live_uq`;
DROP TABLE IF EXISTS `official_scheme_rates`;

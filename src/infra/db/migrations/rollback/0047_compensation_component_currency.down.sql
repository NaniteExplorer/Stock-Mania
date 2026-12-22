-- Rollback for 0047: currency on compensation_components (earnings-hub.md; schema-integrity "amount needs currency").
-- Back up first; then delete the 0047 row from __drizzle_migrations. No data is lost: every row is INR.
ALTER TABLE `compensation_components` DROP COLUMN `currency`;

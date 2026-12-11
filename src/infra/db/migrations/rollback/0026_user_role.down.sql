-- Reverses 0026. Development recovery only: drops the access-scope column, so
-- every admin grant is lost (re-run scripts/grant-admin.mjs after re-applying).
-- Export first if it matters:
--   SELECT id, email FROM `user` WHERE role = 'admin';
-- Nothing indexes or references the column. Needs SQLite >= 3.35 (libSQL has it).
ALTER TABLE `user` DROP COLUMN `role`;

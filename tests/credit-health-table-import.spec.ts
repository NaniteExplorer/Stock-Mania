/**
 * Regression (2026-12-23): `schema.ts` re-exports `credit-health-table.ts`, so the table
 * module must not call schema helpers at load time. Importing the table module FIRST
 * (the order that crashed with "Cannot access 'calendarDate' before initialization")
 * and then the schema must not throw, and both must expose the same tables.
 */
import * as table from "@/infra/credit-health-table";
import * as schema from "@/infra/db/schema";
import { check, done, section } from "./harness";

section("circular import is safe");
check("table module loads", typeof table.creditScoreSnapshots, "object");
check("schema re-exports the same object", schema.creditScoreSnapshots === table.creditScoreSnapshots, true);
check("all three re-exported", [schema.creditEvents, schema.creditAttestations].every((t) => t !== undefined), true);
done();

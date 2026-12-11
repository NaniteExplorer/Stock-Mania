/** security-hardening-routes: cron bearer (F1/F2), bearer userId scope (F2), health body (F3), safe logs (F4). */
import { resolveBearerUser, verifyCronBearer } from "@/infra/cron-auth";
import { healthBody } from "@/infra/health";
import { safeError } from "@/infra/safe-log";
import { check, done, section } from "./harness";

const req = (auth?: string) =>
  new Request("http://x/api/cron/market-data", { headers: auth ? { authorization: auth } : {} });

section("verifyCronBearer");
check("secret unset refuses even a matching-looking header", verifyCronBearer(req("Bearer "), undefined), false);
check("secret empty refuses", verifyCronBearer(req("Bearer "), ""), false);
check("missing header refuses", verifyCronBearer(req(), "s3cret"), false);
check("wrong secret refuses", verifyCronBearer(req("Bearer nope"), "s3cret"), false);
check("same length wrong secret refuses", verifyCronBearer(req("Bearer s3creT"), "s3cret"), false);
check("right secret accepts", verifyCronBearer(req("Bearer s3cret"), "s3cret"), true);

section("resolveBearerUser");
const known = "0b7c6a2e-3d4f-4a5b-9c8d-1e2f3a4b5c6d";
const r1 = resolveBearerUser(null, [known]);
check("missing userId -> 400", r1.ok ? "ok" : r1.status, 400);
const r2 = resolveBearerUser("not-a-uuid", ["not-a-uuid"]);
check("non-UUID userId -> 403 even if listed", r2.ok ? "ok" : r2.status, 403);
const r3 = resolveBearerUser("11111111-2222-4333-8444-555555555555", [known]);
check("unknown UUID -> 403", r3.ok ? "ok" : r3.status, 403);
const r4 = resolveBearerUser(known, [known]);
check("known UUID accepted", r4.ok ? r4.userId : "refused", known);

section("healthBody");
const body = healthBody("unreachable", Date.now());
check("unhealthy status", body.status, "unhealthy");
check("no detail key", "detail" in body, false);
check("keys", Object.keys(body).sort().join(","), "database,latencyMs,status,uptimeSeconds");

section("safeError");
const err = Object.assign(new Error("duplicate key for alice@example.com"), { code: "SQLITE_CONSTRAINT" });
const s = safeError(err);
check("no email", JSON.stringify(s).includes("alice@example.com"), false);
check("code kept", s.code, "SQLITE_CONSTRAINT");
check("name kept", s.name, "Error");

done();

import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { check, checkDeep, checkTrue, done, section } from "./harness";

// Require the installed builder at runtime rather than embedding its native loader.
const { build } = createRequire(import.meta.url)("esbuild") as typeof import("esbuild");
const target = resolve(`tmp/daily-standing-route-${randomUUID()}.mjs`);
const state = { secret: "synthetic-cron-secret", calls: 0, throws: false, report: { day: "2026-11-06", recorded: 2, alreadyRecorded: 1, refused: 3, failed: 0 } };
Object.assign(globalThis, { __dailyStandingRouteQa: state });

try {
  await build({
    entryPoints: ["app/api/cron/standing-tier/route.ts"], outfile: target,
    bundle: true, platform: "node", format: "esm", target: "node20", logLevel: "silent",
    plugins: [{ name: "controlled-cron-dependencies", setup(builder) {
      builder.onResolve({ filter: /^@\/(core\/config|infra\/container)$/ }, ({ path }) => ({ path, namespace: "qa" }));
      builder.onLoad({ filter: /.*/, namespace: "qa" }, ({ path }) => ({ loader: "js", contents: path.endsWith("config")
        ? "export const config={marketData:()=>({cronSecret:globalThis.__dailyStandingRouteQa.secret})}"
        : "export function services(){const state=globalThis.__dailyStandingRouteQa;state.calls++;return {standing:{runDaily:{async execute(){if(state.throws)throw new Error('synthetic-private-failure');return state.report}}}}}" }));
    } }],
  });
  const route = await import(pathToFileURL(target).href) as { GET(request: Request): Promise<Response> };
  const request = (authorization?: string) => new Request("https://example.test/api/cron/standing-tier", { headers: authorization === undefined ? {} : { authorization } });
  section("scheduler authentication precedes all service work");
  for (const header of [undefined, "", "Bearer wrong", "Bearer synthetic-cron-secreu", "bearer synthetic-cron-secret"]) {
    check(`bad authorization ${header ?? "missing"}`, (await route.GET(request(header))).status, 401);
  }
  state.secret = "";
  check("missing configured secret fails closed", (await route.GET(request("Bearer "))).status, 401);
  check("unauthorized requests never build services", state.calls, 0);
  state.secret = "synthetic-cron-secret";
  section("authenticated daily run and retryable failure responses");
  const success = await route.GET(request(`Bearer ${state.secret}`));
  check("authorized run succeeds", success.status, 200);
  checkDeep("safe aggregate report returned", await success.json(), { ok: true, ...state.report });
  check("one authorized service call", state.calls, 1);
  state.report.failed = 1;
  const partial = await route.GET(request(`Bearer ${state.secret}`));
  check("partial owner failure asks scheduler to retry", partial.status, 503);
  checkDeep("partial report retains completed owners", await partial.json(), { ok: false, ...state.report });
  state.throws = true;
  const failed = await route.GET(request(`Bearer ${state.secret}`));
  check("enumeration/infrastructure failure is retryable", failed.status, 503);
  const body = JSON.stringify(await failed.json());
  checkTrue("error detail never exposed", !body.includes("synthetic-private-failure") && !body.includes(state.secret));
  section("real daily deployment schedule");
  const deployment = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string; schedule: string }[] };
  checkDeep("once per day at 00:05 IST", deployment.crons.filter((entry) => entry.path === "/api/cron/standing-tier"), [{ path: "/api/cron/standing-tier", schedule: "35 18 * * *" }]);
  checkTrue("existing market-data schedule preserved", deployment.crons.some((entry) => entry.path === "/api/cron/market-data" && entry.schedule === "*/5 * * * *"));
} finally {
  rmSync(target, { force: true });
  Reflect.deleteProperty(globalThis, "__dailyStandingRouteQa");
}
done();

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { check, checkTrue, done, section } from "./harness";

const { build } = createRequire(import.meta.url)("esbuild") as typeof import("esbuild");
const target = resolve(`tmp/public-quotes-route-${randomUUID()}.mjs`);
const state = { sourceBuilds: 0, yahooCalls: 0 };
Object.assign(globalThis, { __publicQuotesRouteQa: state });

try {
  await build({
    entryPoints: ["app/api/public/quotes/route.ts"], outfile: target,
    bundle: true, platform: "node", format: "esm", target: "node20", logLevel: "silent",
    tsconfig: "tsconfig.json",
    plugins: [{ name: "failing-providers", setup(builder) {
      // Every upstream fails: no network, and the response must still be a 200.
      builder.onResolve({ filter: /^@\/infra\/providers$/ }, ({ path }) => ({ path, namespace: "qa" }));
      builder.onLoad({ filter: /.*/, namespace: "qa" }, () => ({ loader: "js", contents:
        "export function createPublicQuoteSource(){const s=globalThis.__publicQuotesRouteQa;s.sourceBuilds++;" +
        "return {async yahoo(){s.yahooCalls++;throw new Error('synthetic-private-failure')},async ibjaPerGram(){throw new Error('down')}}}" }));
    } }],
  });
  const route = await import(pathToFileURL(target).href) as { GET(request: Request): Promise<Response> };
  const req = (ip = "203.0.113.7", cookie?: string) =>
    new Request("https://example.test/api/public/quotes", { headers: { "x-forwarded-for": ip, ...(cookie ? { cookie } : {}) } });

  section("all providers failing still yields 200 with the full shape");
  const res = await route.GET(req("203.0.113.7", "better-auth.session_token=synthetic"));
  check("status", res.status, 200);
  checkTrue("no Set-Cookie", res.headers.get("set-cookie") === null);
  checkTrue("cache header", (res.headers.get("cache-control") ?? "").includes("s-maxage=60"));
  const text = await res.text();
  const body = JSON.parse(text);
  checkTrue("asOf ISO", typeof body.asOf === "string" && !Number.isNaN(Date.parse(body.asOf)));
  checkTrue("fx shape", body.fx.usdInr === null && body.fx.stale === true && typeof body.fx.source === "string");
  check("indices", body.indices.length, 5);
  check("IN", body.stocks.IN.length, 6);
  check("US", body.stocks.US.length, 6);
  check("sectors", body.sectors.length, 12);
  check("commodities", body.commodities.length, 6);
  const keys = Object.keys(body.commodities[0]).sort().join(",");
  check("commodity keys", keys, "asOf,changePct,code,currency,inr,inrBasis,inrUnit,name,price,source,stale,unit");
  check("quote keys", Object.keys(body.indices[0]).sort().join(","), "asOf,changePct,code,currency,name,price,source,stale");
  checkTrue("every price null and stale", [...body.indices, ...body.stocks.IN, ...body.stocks.US, ...body.sectors, ...body.commodities].every((q: { price: unknown; stale: boolean }) => q.price === null && q.stale));
  checkTrue("no error detail or cookie echoed", !text.includes("synthetic-private-failure") && !text.includes("session_token"));
  checkTrue("no user fields", !/user|email|session/i.test(text));

  section("60 s memo: second request does not refetch");
  const callsAfterFirst = state.yahooCalls;
  check("second 200", (await route.GET(req("198.51.100.1"))).status, 200);
  check("no new upstream calls", state.yahooCalls, callsAfterFirst);
  check("source built once", state.sourceBuilds, 1);

  section("per-IP rate limit");
  let last = 200;
  for (let i = 0; i < 40; i += 1) last = (await route.GET(req("192.0.2.50"))).status;
  check("flooding IP limited", last, 429);
  check("other IP still served", (await route.GET(req("192.0.2.51"))).status, 200);
} finally {
  rmSync(target, { force: true });
  Reflect.deleteProperty(globalThis, "__publicQuotesRouteQa");
}
done();

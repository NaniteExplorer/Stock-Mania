/**
 * Public market routes (plan: _architecture/requirements/public-stock-explorer.md).
 * The provider module is replaced at bundle time: no network.
 */
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const { build } = createRequire(import.meta.url)("esbuild") as typeof import("esbuild");
const state = { charts: [] as string[], searches: 0, summaries: 0, mode: "ok" as "ok" | "fail" | "unknown" };
Object.assign(globalThis, { __publicMarketQa: state });

const stub =
  "export function createPublicMarketSource(){const s=globalThis.__publicMarketQa;return {" +
  "async search(q){s.searches++;if(s.mode==='fail')throw new Error('synthetic-private-failure');" +
  "return {quotes:[{symbol:'RELIANCE.NS',longname:'Reliance Industries',exchange:'NSI',exchDisp:'NSE',quoteType:'EQUITY'}]}}," +
  "async chart(sym,range,interval){s.charts.push(sym+'|'+range+'|'+interval);" +
  "if(s.mode==='fail')throw new Error('synthetic-private-failure');" +
  "if(s.mode==='unknown')throw Object.assign(new Error('404'),{kind:'UNKNOWN_SYMBOL'});" +
  "return {chart:{result:[{meta:{currency:'INR',regularMarketPrice:100,previousClose:99,regularMarketTime:1765440000}," +
  "timestamp:[1765430000,1765430300],indicators:{quote:[{open:[99.5,100],high:[100,101],low:[99,99.5],close:[99.8,100],volume:[10,20]}]}}],error:null}}}," +
  "async quoteSummary(sym){s.summaries++;if(s.mode==='fail')throw new Error('synthetic-private-failure');" +
  "return {quoteSummary:{result:[{summaryDetail:{trailingPE:{raw:20}},price:{currency:'INR',marketCap:{raw:1000}}}]}}}}}";

async function bundle(entry: string) {
  const out = resolve(`tmp/public-market-route-${randomUUID()}.mjs`);
  await build({
    entryPoints: [entry], outfile: out, bundle: true, platform: "node", format: "esm", target: "node20",
    logLevel: "silent", tsconfig: "tsconfig.json",
    plugins: [{ name: "stub-providers", setup(b) {
      b.onResolve({ filter: /^@\/infra\/providers$/ }, ({ path }) => ({ path, namespace: "qa" }));
      b.onLoad({ filter: /.*/, namespace: "qa" }, () => ({ loader: "js", contents: stub }));
    } }],
  });
  return out;
}

const files: string[] = [];
try {
  const detailFile = await bundle("app/api/public/market/[symbol]/route.ts");
  const searchFile = await bundle("app/api/public/market/search/route.ts");
  const fundFile = await bundle("app/api/public/market/[symbol]/fundamentals/route.ts");
  files.push(detailFile, searchFile, fundFile);
  type Ctx = { params: Promise<{ symbol: string }> };
  const detailRoute = await import(pathToFileURL(detailFile).href) as { GET(r: Request, c: Ctx): Promise<Response> };
  const searchRoute = await import(pathToFileURL(searchFile).href) as { GET(r: Request): Promise<Response> };

  const req = (url: string, ip = "203.0.113.7") =>
    new Request(`https://example.test${url}`, { headers: { "x-forwarded-for": ip, cookie: "better-auth.session_token=synthetic" } });
  const ctx = (symbol: string): Ctx => ({ params: Promise.resolve({ symbol }) });

  section("detail route: 200 shape, headers, no cookies");
  const res = await detailRoute.GET(req("/api/public/market/RELIANCE.NS?range=1d"), ctx("RELIANCE.NS"));
  check("status", res.status, 200);
  checkTrue("no Set-Cookie", res.headers.get("set-cookie") === null);
  checkTrue("cache header", (res.headers.get("cache-control") ?? "").includes("s-maxage=60"));
  const text = await res.text();
  const body = JSON.parse(text);
  check("detail price", body.detail.price, 100);
  check("history points", body.history.points.length, 2);
  check("1d detail+history share one upstream call (+1 stats)", state.charts.length, 2);
  checkTrue("stats window fetched", state.charts.includes("RELIANCE.NS|5y|1d"));
  checkDeep("ohlcv point", body.history.points[0], { t: 1765430000000, o: 99.5, h: 100, l: 99, c: 99.8, v: 10 });
  check("stats present", body.stats.avgVolume, 15);
  checkTrue("no cookie echoed", !text.includes("session_token"));
  checkTrue("lower-case symbol accepted", (await detailRoute.GET(req("/x?range=5y"), ctx("reliance.ns"))).status === 200);
  checkTrue("encoded caret accepted", (await detailRoute.GET(req("/x"), ctx("%5ENSEI"))).status === 200);

  section("detail route: 400 on bad symbol or range");
  for (const bad of ["../etc", "A B", "<x>", "ABCDEFGHIJKLMNOPQRSTUVW", ""]) {
    const r = await detailRoute.GET(req("/x", "198.51.100.9"), ctx(bad));
    check(`400 for ${JSON.stringify(bad)}`, r.status, 400);
  }
  const before = state.charts.length;
  check("400 for bad range", (await detailRoute.GET(req("/x?range=10y", "198.51.100.9"), ctx("AAPL"))).status, 400);
  check("no upstream call for invalid input", state.charts.length, before);

  section("detail route: 404 unknown, 200 stale on failure");
  state.mode = "unknown";
  check("unknown → 404", (await detailRoute.GET(req("/x", "198.51.100.10"), ctx("ZZZZ.NS"))).status, 404);
  state.mode = "fail";
  const f = await detailRoute.GET(req("/x?range=1y", "198.51.100.10"), ctx("FAILCO.NS"));
  check("failure → 200", f.status, 200);
  const fText = await f.text();
  const fb = JSON.parse(fText);
  checkTrue("stale, nulls, no zero", fb.detail.stale === true && fb.detail.price === null && fb.history.points.length === 0);
  checkTrue("no upstream error detail leaked", !fText.includes("synthetic-private-failure"));

  section("search route");
  state.mode = "ok";
  const sr = await searchRoute.GET(req("/api/public/market/search?q=reliance"));
  check("search 200", sr.status, 200);
  checkTrue("search no Set-Cookie", sr.headers.get("set-cookie") === null);
  const sb = await sr.json();
  check("search mapped", sb.results[0].symbol, "RELIANCE.NS");
  check("search currency", sb.results[0].currency, "INR");
  await searchRoute.GET(req("/api/public/market/search?q=RELIANCE"));
  check("search memoised case-insensitively", state.searches, 1);
  check("search 400 empty", (await searchRoute.GET(req("/api/public/market/search?q="))).status, 400);
  check("search 400 junk", (await searchRoute.GET(req("/api/public/market/search?q=%3Cscript%3E"))).status, 400);
  check("search 400 missing", (await searchRoute.GET(req("/api/public/market/search"))).status, 400);
  state.mode = "fail";
  const sf = await searchRoute.GET(req("/api/public/market/search?q=infosys"));
  check("search failure → 503", sf.status, 503);
  check("search failure no-store", sf.headers.get("cache-control"), "no-store");
  check("search failure body", (await sf.json()).error, "unavailable");
  state.mode = "ok";
  const searchesBefore = state.searches;
  const recovered = await searchRoute.GET(req("/api/public/market/search?q=infosys"));
  check("failure not memoised: next call refetches", state.searches, searchesBefore + 1);
  check("recovered results", (await recovered.json()).results.length, 1);
  checkTrue("recovered cacheable", (recovered.headers.get("cache-control") ?? "").includes("s-maxage=300"));

  section("fundamentals route");
  const fundRoute = await import(pathToFileURL(fundFile).href) as { GET(r: Request, c: Ctx): Promise<Response> };
  state.mode = "ok";
  const fr = await fundRoute.GET(req("/x", "198.51.100.30"), ctx("reliance.ns"));
  check("fundamentals 200", fr.status, 200);
  checkTrue("fundamentals cacheable", (fr.headers.get("cache-control") ?? "").includes("s-maxage=3600"));
  checkTrue("fundamentals no Set-Cookie", fr.headers.get("set-cookie") === null);
  const fbody = await fr.json();
  checkTrue("fundamentals mapped", fbody.available === true && fbody.fundamentals.pe === 20 && fbody.fundamentals.marketCap === 1000);
  await fundRoute.GET(req("/x", "198.51.100.30"), ctx("RELIANCE.NS"));
  check("fundamentals memoised", state.summaries, 1);
  check("fundamentals 400 bad symbol", (await fundRoute.GET(req("/x", "198.51.100.30"), ctx("../x"))).status, 400);
  state.mode = "fail";
  const ff = await fundRoute.GET(req("/x", "198.51.100.30"), ctx("FAILCO.NS"));
  check("fundamentals failure → 200", ff.status, 200);
  check("fundamentals failure no-store", ff.headers.get("cache-control"), "no-store");
  const ffText = await ff.text();
  checkTrue("failure unavailable, no leak", JSON.parse(ffText).available === false && !ffText.includes("synthetic-private-failure"));
  state.mode = "ok";
  const before2 = state.summaries;
  await fundRoute.GET(req("/x", "198.51.100.30"), ctx("FAILCO.NS"));
  check("failure not memoised", state.summaries, before2 + 1);

  section("per-IP rate limits");
  state.mode = "ok";
  let last = 200;
  for (let i = 0; i < 70; i += 1) last = (await detailRoute.GET(req("/x", "192.0.2.50"), ctx("AAPL"))).status;
  check("detail flood → 429", last, 429);
  const limited = await detailRoute.GET(req("/x", "192.0.2.50"), ctx("AAPL"));
  checkTrue("Retry-After", limited.headers.get("retry-after") === "60");
  check("other IP served", (await detailRoute.GET(req("/x", "192.0.2.51"), ctx("AAPL"))).status, 200);
  last = 200;
  for (let i = 0; i < 70; i += 1) last = (await searchRoute.GET(req("/s?q=tcs", "192.0.2.60"))).status;
  check("search flood → 429", last, 429);
} finally {
  for (const f of files) rmSync(f, { force: true });
  Reflect.deleteProperty(globalThis, "__publicMarketQa");
}
done();

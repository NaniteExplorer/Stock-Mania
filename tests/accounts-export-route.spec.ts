/**
 * F.7f — the accounts CSV export answers 401 with no body and does no service
 * work when there is no session; a signed-in export is unchanged.
 */
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { check, checkTrue, done, section } from "./harness";

const { build } = createRequire(import.meta.url)("esbuild") as typeof import("esbuild");
const target = resolve(`tmp/accounts-export-route-${randomUUID()}.mjs`);
const state = { session: null as null | { user?: { id?: string } }, calls: 0 };
Object.assign(globalThis, { __exportRouteQa: state });

const containerStub = `
export async function ensureSeeded(){globalThis.__exportRouteQa.calls++}
export function services(){const s=globalThis.__exportRouteQa;s.calls++;
  const money={toDecimalString:()=>"1234.50"};
  const account={code:{toString:()=>"Assets:Bank:HDFC"},institution:"HDFC Bank",accountNumberSuffix:"1234",isClosed:false,id:"a1"};
  return {
    banking:{listCashPositions:{async execute(){return {ok:true,value:{positions:[{asset:{account,displayName:"HDFC",kind:"BANK_ACCOUNT",currency:{code:"INR"}},balance:money}]}}}}},
    repositories:{accounts:{async countPostings(){return 3}}},
  };
}`;

try {
  await build({
    entryPoints: ["app/(root)/accounts/export/route.ts"], outfile: target,
    bundle: true, platform: "node", format: "esm", target: "node20", logLevel: "silent",
    plugins: [{ name: "controlled-session", setup(builder) {
      builder.onResolve({ filter: /^@\/infra\/(auth\/session|container)$/ }, ({ path }) => ({ path, namespace: "qa" }));
      builder.onLoad({ filter: /.*/, namespace: "qa" }, ({ path }) => ({ loader: "js", contents: path.endsWith("session")
        ? "export async function getCurrentSession(){return globalThis.__exportRouteQa.session}"
        : containerStub }));
    } }],
  });
  const route = await import(pathToFileURL(target).href) as { GET(): Promise<Response> };

  section("no session");
  for (const session of [null, {}, { user: {} }, { user: { id: "" } }]) {
    state.session = session;
    const response = await route.GET();
    check(`401 for ${JSON.stringify(session)}`, response.status, 401);
    check("empty body", await response.text(), "");
  }
  check("no service work without a session", state.calls, 0);

  section("signed in");
  state.session = { user: { id: "user-1" } };
  const ok = await route.GET();
  check("200", ok.status, 200);
  check("csv content type", ok.headers.get("content-type"), "text/csv; charset=utf-8");
  const body = await ok.text();
  checkTrue("contains the account row", body.includes('"Assets:Bank:HDFC"') && body.includes('"1234.50"'));
  checkTrue("filename carries a date", /accounts-\d{4}-\d{2}-\d{2}\.csv/.test(ok.headers.get("content-disposition") ?? ""));
} finally {
  rmSync(target, { force: true });
}

done();

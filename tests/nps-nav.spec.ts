/**
 * NPS Trust daily NAV file: parsing, PFM list and scheme-code resolution.
 * The fixture is a slice of the real file (2026-12-21): SBI, UTI, HDFC and DSP,
 * including the Direct, GS, government and "NPS TRUST A/C" variants that must
 * not be picked.
 */
import { readFileSync } from "node:fs";
import { navsById, npsPfms, parseNpsTrustNav, resolveNpsSchemeCodes } from "@/domain/nps-nav";
import { NpsTrustNavSource } from "@/infra/nps-nav-source";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const text = readFileSync("tests/fixtures/nps-trust-nav.tsv", "utf8");
const rows = parseNpsTrustNav(text);

section("parse");
check("every data row parsed", rows.length, 79);
check("NAV date", rows[0].navDate, "2026-12-21");
check("PFM id is the scheme-id prefix", rows[0].pfmId, "SM001");
check("a header that does not match gives nothing", parseNpsTrustNav("a\tb\n1\t2").length, 0);
check("a bad NAV row is skipped", parseNpsTrustNav("ID\tDATE OF NAV\tPFM NAME\tSCHEME ID\tSCHEME NAME\tNAV VALUE\n1\t2026-12-21\tX\tSM001003\tX SCHEME E - TIER I\tabc").length, 0);
check("CRLF and BOM are tolerated", parseNpsTrustNav("\uFEFFID\tDATE OF NAV\tPFM NAME\tSCHEME ID\tSCHEME NAME\tNAV VALUE\r\n1\t2026-12-21\tX\tSM001003\tX SCHEME E - TIER I\t58.7474\r\n").length, 1);

section("PFMs");
checkDeep("four PFMs in the fixture", npsPfms(rows).map((pfm) => pfm.id).sort(), ["SM001", "SM002", "SM008", "SM014"]);

section("scheme codes");
checkDeep("SBI Tier I: the ordinary E/C/G/A codes, not Direct or GS", Object.fromEntries(resolveNpsSchemeCodes(rows, "SM001", "TIER_I")), { A: "SM001012", E: "SM001003", C: "SM001004", G: "SM001005" });
checkDeep("SBI Tier II: no Scheme A", Object.fromEntries(resolveNpsSchemeCodes(rows, "SM001", "TIER_II")), { E: "SM001006", C: "SM001007", G: "SM001008" });
checkDeep("HDFC Tier I", Object.fromEntries(resolveNpsSchemeCodes(rows, "SM008", "TIER_I")), { E: "SM008001", C: "SM008002", G: "SM008003", A: "SM008008" });
checkDeep("DSP Tier I: its POP-named ordinary schemes", Object.fromEntries(resolveNpsSchemeCodes(rows, "SM014", "TIER_I")), { E: "SM014001", C: "SM014002", G: "SM014003", A: "SM014004" });
checkTrue("an unknown PFM resolves to nothing", resolveNpsSchemeCodes(rows, "SM999", "TIER_I").size === 0);

section("NAV lookup");
check("SBI E Tier I NAV", navsById(rows).get("SM001003")?.nav, "58.7474");

section("NpsTrustNavSource: cache, failure, timeout");
await (async () => {
  let calls = 0;
  let clock = 0;
  let status = 200;
  let body = text;
  const http = { get: async () => { calls += 1; return { status, body, headers: {} }; } };
  const source = new NpsTrustNavSource(http, () => clock);
  check("first read fetches", (await source.latest())?.length, 79);
  check("a second read within six hours is cached", ((await source.latest()), calls), 1);
  clock = 6 * 60 * 60 * 1000 + 1;
  await source.latest();
  check("after six hours it fetches again", calls, 2);
  const failing = new NpsTrustNavSource({ get: async () => { calls += 1; return { status: 503, body: "", headers: {} }; } }, () => clock);
  const before = calls;
  check("a failed fetch gives null (cost fallback)", await failing.latest(), null);
  await failing.latest();
  check("a failure is not retried within ten minutes", calls - before, 1);
  status = 200; body = "<html>not the file</html>";
  const junk = new NpsTrustNavSource(http, () => 0);
  check("an unparseable page gives null", await junk.latest(), null);
  const throwing = new NpsTrustNavSource({ get: async () => { throw new Error("timeout"); } }, () => 0);
  check("a network error gives null", await throwing.latest(), null);
})();

done();

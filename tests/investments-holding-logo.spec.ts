/** investments-v3 T-holding — instrument logo resolver (holding.md D-H2): validation, allowlist, cache. */
import { CompanyDomain, InstrumentLogoKey, InstrumentMonogram } from "@/domain/instrument-logo";
import { AllowlistedLogoFetcher, CachedInstrumentLogoResolver, CuratedInstrumentCompanyDirectory } from "@/infra/instrument-logo-resolver";
import { check, checkTrue, done, section } from "./harness";

async function main() {
  section("key and domain validation");
  for (const bad of ["", "../etc", "a/b", "http://x", "A".repeat(49), "evil.com", "%2e%2e", "-lead"]) {
    checkTrue(`key rejected: ${JSON.stringify(bad)}`, !InstrumentLogoKey.parse(bad).ok);
  }
  checkTrue("key accepted: hdfcbank", InstrumentLogoKey.parse("hdfcbank").ok);
  for (const bad of ["127.0.0.1", "localhost", "a.com/x", "https://a.com", "a.com:80", "169.254.169.254", "x..com"]) {
    checkTrue(`domain rejected: ${bad}`, !CompanyDomain.parse(bad).ok);
  }

  section("curated directory");
  const dir = new CuratedInstrumentCompanyDirectory();
  check("equity ticker key", dir.keyFor({ symbol: "HDFCBANK", name: "HDFC Bank Ltd", isFund: false })?.value, "hdfcbank");
  check("exchange suffix stripped", dir.keyFor({ symbol: "INFY.NS", name: "Infosys", isFund: false })?.value, "infy");
  check("fund keyed by AMC", dir.keyFor({ symbol: "122639", name: "Parag Parikh Flexi Cap Fund Direct Growth", isFund: true })?.value, "amc-ppfas");
  check("unknown ticker → null", dir.keyFor({ symbol: "NOPE", name: "Nope", isFund: false }), null);
  check("domain only from the map", dir.domainFor(InstrumentLogoKey.parse("hdfcbank").ok ? (InstrumentLogoKey.parse("hdfcbank") as { ok: true; value: InstrumentLogoKey }).value : (null as never))?.value, "hdfcbank.com");

  section("fetcher allowlist");
  const calls: string[] = [];
  const png = new Uint8Array(2000);
  const fakeFetch = async (url: string): Promise<Response> => {
    calls.push(url);
    if (url.startsWith("https://www.google.com/")) return new Response(null, { status: 302, headers: { location: "https://evil.example.com/x.png" } });
    return new Response(png, { status: 200, headers: { "content-type": "image/png" } });
  };
  const fetcher = new AllowlistedLogoFetcher(fakeFetch);
  checkTrue("allowlisted host", fetcher.isAllowed("https://icons.duckduckgo.com/ip3/a.com.ico"));
  checkTrue("http refused", !fetcher.isAllowed("http://icons.duckduckgo.com/x"));
  checkTrue("other host refused", !fetcher.isAllowed("https://evil.example.com/x"));
  checkTrue("userinfo trick refused", !fetcher.isAllowed("https://www.google.com@evil.example.com/x"));
  checkTrue("port refused", !fetcher.isAllowed("https://www.google.com:8443/x"));
  const domain = (CompanyDomain.parse("hdfcbank.com") as { ok: true; value: CompanyDomain }).value;
  const image = await fetcher.fetchFor(domain);
  checkTrue("redirect to a non-allowlisted host is never fetched", !calls.some((url) => url.includes("evil.example.com")));
  check("falls through to duckduckgo", image?.contentType, "image/png");

  const htmlFetcher = new AllowlistedLogoFetcher(async () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }));
  check("non-image content refused", await htmlFetcher.fetchFor(domain), null);

  section("resolver: unknown key, hit cache, miss cache");
  let fetches = 0;
  const resolver = new CachedInstrumentLogoResolver(dir, { fetchFor: async () => { fetches += 1; return null; } }, () => 1000);
  const unknown = (InstrumentLogoKey.parse("zzzz") as { ok: true; value: InstrumentLogoKey }).value;
  check("unknown key never fetches", (await resolver.resolve(unknown)).kind, "UNKNOWN_KEY");
  check("no fetch for unknown", fetches, 0);
  const known = (InstrumentLogoKey.parse("hdfcbank") as { ok: true; value: InstrumentLogoKey }).value;
  check("miss", (await resolver.resolve(known)).kind, "MISS");
  await resolver.resolve(known);
  check("miss cached (one fetch)", fetches, 1);

  section("monogram");
  const mono = new InstrumentMonogram();
  check("HDFC Bank Ltd → HB", mono.of("HDFC Bank Ltd"), "HB");
  check("Parag Parikh Flexi Cap Fund → PP", mono.of("Parag Parikh Flexi Cap Fund"), "PP");
  check("empty → ?", mono.of(""), "?");

  section("in-flight coalescing and streamed byte cap");
  {
    let upstream = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow = new CachedInstrumentLogoResolver(dir, { fetchFor: async () => { upstream += 1; await gate; return null; } }, () => 1000);
    const both = Promise.all([slow.resolve(known), slow.resolve(known)]);
    release();
    await both;
    check("two concurrent resolves share one upstream fetch", upstream, 1);

    const big = new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(64_000)); } });
    const huge = new AllowlistedLogoFetcher(async () => new Response(big, { status: 200, headers: { "content-type": "image/png" } }));
    check("an endless body without content-length is aborted past 500 KB", await huge.fetchFor(domain), null);
  }

  done();
}

void main();

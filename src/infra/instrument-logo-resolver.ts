/**
 * Logo adapters for held instruments (holding.md D-H2).
 *
 *  - `CuratedInstrumentCompanyDirectory`: a static ticker / AMC → company-domain map.
 *    No schema column yet (parent plan D7); adding a company is one line here.
 *  - `AllowlistedLogoFetcher`: fetches a favicon-sized logo only from fixed hosts,
 *    with a timeout, a byte budget, a content-type allowlist and no redirect
 *    outside the allowlist.
 *  - `CachedInstrumentLogoResolver`: hit and miss cache. Bounded by construction:
 *    the key space is the curated map.
 */
import {
  CompanyDomain,
  InstrumentLogoKey,
  type InstrumentCompanyDirectory,
  type InstrumentLogoLookup,
  type InstrumentLogoResolver,
  type InstrumentLogoSubject,
} from "@/domain/instrument-logo";

/** NSE/BSE ticker → company domain. Keys are the lowercased ticker. */
const EQUITY_DOMAINS: Readonly<Record<string, string>> = {
  hdfcbank: "hdfcbank.com",
  icicibank: "icicibank.com",
  sbin: "sbi.co.in",
  axisbank: "axisbank.com",
  kotakbank: "kotak.com",
  indusindbk: "indusind.com",
  bajfinance: "bajajfinserv.in",
  bajajfinsv: "bajajfinserv.in",
  reliance: "ril.com",
  tcs: "tcs.com",
  infy: "infosys.com",
  wipro: "wipro.com",
  hcltech: "hcltech.com",
  techm: "techmahindra.com",
  itc: "itcportal.com",
  hindunilvr: "hul.co.in",
  nestleind: "nestle.in",
  asianpaint: "asianpaints.com",
  bhartiartl: "airtel.in",
  lt: "larsentoubro.com",
  maruti: "marutisuzuki.com",
  "tatamotors": "tatamotors.com",
  tatasteel: "tatasteel.com",
  titan: "titancompany.in",
  sunpharma: "sunpharma.com",
  drreddy: "drreddys.com",
  cipla: "cipla.com",
  powergrid: "powergrid.in",
  ntpc: "ntpc.co.in",
  ongc: "ongcindia.com",
  coalindia: "coalindia.in",
  adanient: "adani.com",
  adaniports: "adaniports.com",
  ultracemco: "ultratechcement.com",
  "m-m": "mahindra.com",
  heromotoco: "heromotocorp.com",
  "bajaj-auto": "bajajauto.com",
  eichermot: "eicher.in",
  zomato: "zomato.com",
  eternal: "eternal.com",
  irctc: "irctc.co.in",
  dmart: "dmartindia.com",
  pidilitind: "pidilite.com",
  hdfclife: "hdfclife.com",
  sbilife: "sbilife.co.in",
  icicigi: "icicilombard.com",
  // US listings commonly held via Vested/INDmoney.
  aapl: "apple.com",
  msft: "microsoft.com",
  googl: "abc.xyz",
  goog: "abc.xyz",
  amzn: "amazon.com",
  nvda: "nvidia.com",
  meta: "meta.com",
  tsla: "tesla.com",
};

/** AMC scheme-name prefix → [key, domain]. Longest prefix first. */
const AMC_DOMAINS: readonly (readonly [prefix: string, key: string, domain: string])[] = [
  ["parag parikh", "amc-ppfas", "amc.ppfas.com"],
  ["icici prudential", "amc-icicipru", "icicipruamc.com"],
  ["aditya birla", "amc-absl", "mutualfund.adityabirlacapital.com"],
  ["nippon india", "amc-nippon", "mf.nipponindiaim.com"],
  ["mirae asset", "amc-mirae", "miraeassetmf.co.in"],
  ["motilal oswal", "amc-motilal", "motilaloswalmf.com"],
  ["franklin india", "amc-franklin", "franklintempletonindia.com"],
  ["bandhan", "amc-bandhan", "bandhanmutual.com"],
  ["hdfc", "amc-hdfc", "hdfcfund.com"],
  ["sbi", "amc-sbi", "sbimf.com"],
  ["axis", "amc-axis", "axismf.com"],
  ["kotak", "amc-kotak", "kotakmf.com"],
  ["uti", "amc-uti", "utimf.com"],
  ["quant", "amc-quant", "quantmutual.com"],
  ["dsp", "amc-dsp", "dspim.com"],
  ["tata", "amc-tata", "tatamutualfund.com"],
  ["navi", "amc-navi", "navimutualfund.com"],
  ["edelweiss", "amc-edelweiss", "edelweissmf.com"],
  ["canara robeco", "amc-canara", "canararobeco.com"],
  ["invesco india", "amc-invesco", "invescomutualfund.com"],
];

export class CuratedInstrumentCompanyDirectory implements InstrumentCompanyDirectory {
  private readonly domains: ReadonlyMap<string, CompanyDomain>;

  constructor(
    equities: Readonly<Record<string, string>> = EQUITY_DOMAINS,
    amcs: readonly (readonly [string, string, string])[] = AMC_DOMAINS,
  ) {
    this.amcs = amcs;
    const domains = new Map<string, CompanyDomain>();
    const add = (rawKey: string, rawDomain: string) => {
      const key = InstrumentLogoKey.parse(rawKey);
      const domain = CompanyDomain.parse(rawDomain);
      // A malformed curated row is a programmer error; it is dropped, never fetched.
      if (key.ok && domain.ok) domains.set(key.value.value, domain.value);
    };
    for (const [symbol, domain] of Object.entries(equities)) add(symbol, domain);
    for (const [, key, domain] of amcs) add(key, domain);
    this.domains = domains;
  }

  private readonly amcs: readonly (readonly [string, string, string])[];

  keyFor(subject: InstrumentLogoSubject): InstrumentLogoKey | null {
    if (subject.isFund) {
      const name = subject.name.trim().toLowerCase();
      const match = this.amcs.find(([prefix]) => name === prefix || name.startsWith(`${prefix} `));
      return match ? this.known(match[1]) : null;
    }
    const ticker = subject.symbol.trim().toLowerCase().replace(/\.(ns|bo)$/, "").replace(/&/g, "-");
    return this.known(ticker);
  }

  domainFor(key: InstrumentLogoKey): CompanyDomain | null {
    return this.domains.get(key.value) ?? null;
  }

  private known(raw: string): InstrumentLogoKey | null {
    const key = InstrumentLogoKey.parse(raw);
    return key.ok && this.domains.has(key.value.value) ? key.value : null;
  }
}

export interface LogoImage {
  readonly bytes: Uint8Array;
  readonly contentType: string;
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const ALLOWED_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/x-icon", "image/vnd.microsoft.icon"]);
const MAX_BYTES = 500_000;

/** Fixed hosts. A hostname not on this list is never contacted, whatever the URL says. */
export const LOGO_HOST_ALLOWLIST: ReadonlySet<string> = new Set([
  "www.google.com",
  "t0.gstatic.com",
  "t1.gstatic.com",
  "t2.gstatic.com",
  "t3.gstatic.com",
  "icons.duckduckgo.com",
]);

export class AllowlistedLogoFetcher {
  constructor(
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
    private readonly timeoutMs = 3000,
    private readonly allowlist: ReadonlySet<string> = LOGO_HOST_ALLOWLIST,
  ) {}

  /** The candidate URLs for a domain, in order. Built only from a validated `CompanyDomain`. */
  sourcesFor(domain: CompanyDomain): readonly { url: string; minBytes: number }[] {
    const host = encodeURIComponent(domain.value);
    return [
      { url: `https://www.google.com/s2/favicons?domain=${host}&sz=128`, minBytes: 1500 },
      { url: `https://icons.duckduckgo.com/ip3/${host}.ico`, minBytes: 100 },
    ];
  }

  isAllowed(rawUrl: string): boolean {
    try {
      const url = new URL(rawUrl);
      return url.protocol === "https:" && url.port === "" && url.username === "" && url.password === "" && this.allowlist.has(url.hostname);
    } catch {
      return false;
    }
  }

  async fetchFor(domain: CompanyDomain): Promise<LogoImage | null> {
    for (const source of this.sourcesFor(domain)) {
      const image = await this.fetchOne(source.url, source.minBytes);
      if (image) return image;
    }
    return null;
  }

  /** Reads the body, aborting as soon as it passes MAX_BYTES (no content-length needed). */
  private async readBounded(res: Response): Promise<Uint8Array | null> {
    if (!res.body) return null;
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes;
  }

  private async fetchOne(url: string, minBytes: number, hops = 0): Promise<LogoImage | null> {
    if (!this.isAllowed(url)) return null;
    try {
      const res = await this.fetchImpl(url, { redirect: "manual", signal: AbortSignal.timeout(this.timeoutMs) });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location || hops >= 1) return null;
        return this.fetchOne(new URL(location, url).toString(), minBytes, hops + 1);
      }
      if (!res.ok) return null;
      const contentType = (res.headers.get("content-type") ?? "").split(";", 1)[0]!.trim().toLowerCase();
      if (!ALLOWED_TYPES.has(contentType)) return null;
      const declared = Number(res.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > MAX_BYTES) return null;
      const bytes = await this.readBounded(res);
      if (!bytes || bytes.byteLength < minBytes) return null;
      return { bytes, contentType };
    } catch {
      return null;
    }
  }
}

const TTL_MS = 86_400_000;

export class CachedInstrumentLogoResolver implements InstrumentLogoResolver {
  private readonly cache = new Map<string, { until: number; lookup: InstrumentLogoLookup }>();
  private readonly inFlight = new Map<string, Promise<InstrumentLogoLookup>>();

  constructor(
    private readonly directory: InstrumentCompanyDirectory,
    private readonly fetcher: Pick<AllowlistedLogoFetcher, "fetchFor">,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async resolve(key: InstrumentLogoKey): Promise<InstrumentLogoLookup> {
    const domain = this.directory.domainFor(key);
    if (!domain) return { kind: "UNKNOWN_KEY" };
    const cached = this.cache.get(key.value);
    if (cached && cached.until > this.now()) return cached.lookup;
    // Concurrent requests for the same key share one upstream fetch.
    const pending = this.inFlight.get(key.value);
    if (pending) return pending;
    const work = (async (): Promise<InstrumentLogoLookup> => {
      const image = await this.fetcher.fetchFor(domain);
      const lookup: InstrumentLogoLookup = image ? { kind: "IMAGE", ...image } : { kind: "MISS" };
      this.cache.set(key.value, { until: this.now() + TTL_MS, lookup });
      return lookup;
    })().finally(() => this.inFlight.delete(key.value));
    this.inFlight.set(key.value, work);
    return work;
  }
}

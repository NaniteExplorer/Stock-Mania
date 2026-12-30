/**
 * Indian banks, brokers, wallets and retirement schemes — name, domain and any
 * curated local logo asset.
 *
 * Moved out of v1's `lib/`. Pure data with no dependencies, used by the logo
 * proxy at `app/api/logo/[id]/` and (from Phase 2) by the account-opening form.
 */
/**
 * `BULLION` is its own kind rather than a `BROKER`: a vaulting provider holds
 * metal against your name and executes no trades, and it is the only kind that
 * offers a gold lease. A form asking "which platform" for digital gold offers
 * these and not the brokers.
 */
export type ProviderKind = "BANK" | "RETIREMENT" | "SAVINGS" | "WALLET" | "BROKER" | "BULLION" | "INSURER";

export interface FinancialProvider {
  id: string;
  name: string;
  shortName: string;
  aliases: string[];
  kind: ProviderKind;
  country: string;
  colors: [string, string];
  /** Website domain — used to fetch a logo from Google's favicon service. */
  domain?: string;
  /**
   * Optional local logo asset, preferred over every remote source.
   *
   * Reserved for a file obtained from the institution itself — a press-kit or
   * brand-guidelines asset. It shipped with five hand-traced approximations
   * instead, and because a curated asset outranks everything, those *displaced*
   * the real favicon: Axis and HDFC both publish a usable one, and the app drew
   * its own two-triangle sketch over the top. A logo is an identity claim, so a
   * near-miss here is worse than no logo at all — the branded badge in
   * `ProviderMark` at least does not pretend to be the bank's mark.
   */
  logo?: string;
}

export const FINANCIAL_PROVIDERS: FinancialProvider[] = [
  // Indian banks
  { id: "sbi", name: "State Bank of India", shortName: "SBI", aliases: ["state bank"], kind: "BANK", country: "IN", colors: ["#00A6E2", "#0867A9"], domain: "sbi.co.in", logo: "/assets/providers/sbi.png" },
  { id: "hdfc", name: "HDFC Bank", shortName: "HDFC", aliases: ["housing development finance"], kind: "BANK", country: "IN", colors: ["#E31E24", "#004C8F"], domain: "hdfcbank.com", logo: "/assets/providers/hdfc.png" },
  { id: "axis", name: "Axis Bank", shortName: "AXIS", aliases: ["uti bank"], kind: "BANK", country: "IN", colors: ["#97144D", "#5E1236"], domain: "axisbank.com", logo: "/assets/providers/axis.png" },
  { id: "icici", name: "ICICI Bank", shortName: "ICICI", aliases: [], kind: "BANK", country: "IN", colors: ["#F58220", "#A51C30"], domain: "icicibank.com", logo: "/assets/providers/icici.png" },
  { id: "kotak", name: "Kotak Mahindra Bank", shortName: "KOTAK", aliases: ["kotak 811"], kind: "BANK", country: "IN", colors: ["#ED1C24", "#123B72"], domain: "kotak.com" },
  { id: "bob", name: "Bank of Baroda", shortName: "BOB", aliases: ["baroda"], kind: "BANK", country: "IN", colors: ["#F26522", "#E64618"], domain: "bankofbaroda.in" },
  { id: "pnb", name: "Punjab National Bank", shortName: "PNB", aliases: [], kind: "BANK", country: "IN", colors: ["#A20B35", "#F5A623"], domain: "pnbindia.in", logo: "/assets/providers/pnb.png" },
  { id: "canara", name: "Canara Bank", shortName: "CANARA", aliases: [], kind: "BANK", country: "IN", colors: ["#00AEEF", "#FFC20E"], domain: "canarabank.com", logo: "/assets/providers/canara.png" },
  { id: "union-bank", logo: "/assets/providers/union-bank.png", name: "Union Bank of India", shortName: "UNION", aliases: [], kind: "BANK", country: "IN", colors: ["#E31E24", "#00529B"], domain: "unionbankofindia.co.in" },
  { id: "bank-of-india", name: "Bank of India", shortName: "BOI", aliases: [], kind: "BANK", country: "IN", colors: ["#F47920", "#1B3F8B"], domain: "bankofindia.co.in" },
  { id: "indian-bank", name: "Indian Bank", shortName: "INDB", aliases: [], kind: "BANK", country: "IN", colors: ["#1A4D8F", "#0E2E57"], domain: "indianbank.in" },
  { id: "central-bank", name: "Central Bank of India", shortName: "CBI", aliases: [], kind: "BANK", country: "IN", colors: ["#0E4C92", "#062A52"], domain: "centralbankofindia.co.in" },
  { id: "indusind", name: "IndusInd Bank", shortName: "INDUS", aliases: [], kind: "BANK", country: "IN", colors: ["#8B1C41", "#4C102A"], domain: "indusind.com" },
  { id: "yes-bank", logo: "/assets/providers/yes-bank.png", name: "YES Bank", shortName: "YES", aliases: [], kind: "BANK", country: "IN", colors: ["#0054A6", "#ED1C24"], domain: "yesbank.in" },
  { id: "idfc-first", name: "IDFC FIRST Bank", shortName: "IDFC", aliases: ["idfc"], kind: "BANK", country: "IN", colors: ["#9D1D27", "#6C1118"], domain: "idfcfirstbank.com", logo: "/assets/providers/idfc-first.png" },
  { id: "federal", logo: "/assets/providers/federal.png", name: "Federal Bank", shortName: "FED", aliases: [], kind: "BANK", country: "IN", colors: ["#F9A01B", "#1D3F6E"], domain: "federalbank.co.in" },
  { id: "rbl", name: "RBL Bank", shortName: "RBL", aliases: ["ratnakar"], kind: "BANK", country: "IN", colors: ["#E2231A", "#8A0F0A"], domain: "rblbank.com", logo: "/assets/providers/rbl.png" },
  { id: "bandhan", name: "Bandhan Bank", shortName: "BANDHAN", aliases: [], kind: "BANK", country: "IN", colors: ["#E4002B", "#8A0019"], domain: "bandhanbank.com", logo: "/assets/providers/bandhan.png" },
  { id: "au-small-finance", logo: "/assets/providers/au-small-finance.png", name: "AU Small Finance Bank", shortName: "AU", aliases: [], kind: "BANK", country: "IN", colors: ["#F58220", "#5B2A82"], domain: "aubank.in" },
  // Indian wallets / payments banks
  { id: "jio-payments", name: "Jio Payments Bank", shortName: "JIO", aliases: ["jio payments"], kind: "WALLET", country: "IN", colors: ["#0F3CC9", "#081E72"], domain: "jio.com" }, // jiopaymentsbank.com has no favicon on either upstream; the parent Jio mark does
  { id: "airtel-payments", logo: "/assets/providers/airtel-payments.png", name: "Airtel Payments Bank", shortName: "AIRTEL", aliases: [], kind: "WALLET", country: "IN", colors: ["#ED1C24", "#A90F17"], domain: "airtel.in" },
  { id: "paytm-payments", name: "Paytm Payments Bank", shortName: "PAYTM", aliases: ["paytm"], kind: "WALLET", country: "IN", colors: ["#00BAF2", "#002E6E"], domain: "paytmbank.com" },
  // Brokers / investment platforms
  { id: "zerodha", name: "Zerodha", shortName: "ZERODHA", aliases: ["kite"], kind: "BROKER", country: "IN", colors: ["#387ED1", "#1B4F8A"], domain: "zerodha.com" },
  { id: "kuvera", name: "Kuvera", shortName: "KUVERA", aliases: ["kuvera.in"], kind: "BROKER", country: "IN", colors: ["#2D6CDF", "#173B7A"], domain: "kuvera.in", logo: "/assets/providers/kuvera.png" },
  { id: "cred", name: "CRED", shortName: "CRED", aliases: ["cred club", "dreamplug", "cred mint"], kind: "WALLET", country: "IN", colors: ["#1A1A1A", "#000000"], domain: "cred.club" },
  { id: "phonepe", name: "PhonePe", shortName: "PHONEPE", aliases: ["phone pe"], kind: "WALLET", country: "IN", colors: ["#5F259F", "#3A1663"], domain: "phonepe.com" },
  { id: "google-pay", name: "Google Pay", shortName: "GPAY", aliases: ["gpay", "google pay", "tez"], kind: "WALLET", country: "IN", colors: ["#4285F4", "#34A853"], domain: "pay.google.com" },
  { id: "groww", name: "Groww", shortName: "GROWW", aliases: [], kind: "BROKER", country: "IN", colors: ["#00D09C", "#00B386"], domain: "groww.in" },
  { id: "indmoney", name: "INDmoney", shortName: "IND", aliases: ["ind money"], kind: "BROKER", country: "IN", colors: ["#5235E8", "#2E1C9E"], domain: "indmoney.com" },
  { id: "upstox", name: "Upstox", shortName: "UPSTOX", aliases: [], kind: "BROKER", country: "IN", colors: ["#5C2D91", "#3B1C5E"], domain: "upstox.com" },
  { id: "angelone", name: "Angel One", shortName: "ANGEL", aliases: ["angel broking"], kind: "BROKER", country: "IN", colors: ["#3D2BD6", "#2A1E96"], domain: "angelone.in" },
  { id: "dhan", name: "Dhan", shortName: "DHAN", aliases: [], kind: "BROKER", country: "IN", colors: ["#0F5FDC", "#0A3E92"], domain: "dhan.co" },
  { id: "icici-direct", name: "ICICI Direct", shortName: "IDIRECT", aliases: ["icicidirect"], kind: "BROKER", country: "IN", colors: ["#F58220", "#A51C30"], domain: "icicidirect.com" },
  { id: "hdfc-sky", name: "HDFC Sky", shortName: "SKY", aliases: [], kind: "BROKER", country: "IN", colors: ["#004C8F", "#E31E24"], domain: "hdfcsky.com" },
  { id: "kotak-neo", name: "Kotak Neo", shortName: "NEO", aliases: [], kind: "BROKER", country: "IN", colors: ["#ED1C24", "#123B72"], domain: "kotaksecurities.com" },
  { id: "motilal-oswal", name: "Motilal Oswal", shortName: "MOSL", aliases: ["motilal"], kind: "BROKER", country: "IN", colors: ["#F7A600", "#1B365D"], domain: "motilaloswal.com" },
  { id: "5paisa", name: "5paisa", shortName: "5PAISA", aliases: [], kind: "BROKER", country: "IN", colors: ["#0072BC", "#004E80"], domain: "5paisa.com" },
  { id: "alpaca", name: "Alpaca", shortName: "ALPACA", aliases: [], kind: "BROKER", country: "US", colors: ["#FCD34D", "#F59E0B"], domain: "alpaca.markets" },
  // Bullion vaults — digital gold, silver and platinum, held in grams
  { id: "tanishq", name: "Tanishq Digital Gold", shortName: "TANISHQ", aliases: ["tanishq", "titan"], kind: "BULLION", country: "IN", colors: ["#8B1A3A", "#C9A227"], domain: "tanishq.co.in" },
  { id: "safegold", name: "SafeGold", shortName: "SAFEGOLD", aliases: ["safe gold", "digital gold india"], kind: "BULLION", country: "IN", colors: ["#C9A227", "#7A5C00"], domain: "safegold.com", logo: "/assets/providers/safegold.ico" },
  { id: "augmont", name: "Augmont", shortName: "AUGMONT", aliases: ["augmont gold"], kind: "BULLION", country: "IN", colors: ["#D4AF37", "#8A6D1F"], domain: "augmont.com" },
  { id: "mmtc-pamp", name: "MMTC-PAMP", shortName: "MMTC", aliases: ["mmtc", "pamp"], kind: "BULLION", country: "IN", colors: ["#B8860B", "#5C4405"], domain: "mmtcpamp.com" },
  { id: "phonepe-gold", name: "PhonePe Gold", shortName: "PHONEPE", aliases: ["phonepe gold"], kind: "BULLION", country: "IN", colors: ["#5F259F", "#3A1663"], domain: "phonepe.com" },
  { id: "paytm-gold", name: "Paytm Gold", shortName: "PAYTMGOLD", aliases: ["paytm gold"], kind: "BULLION", country: "IN", colors: ["#00BAF2", "#002E6E"], domain: "paytm.com" },
  { id: "jar", name: "Jar", shortName: "JAR", aliases: ["jar app"], kind: "BULLION", country: "IN", colors: ["#FFC93C", "#8A6A00"], domain: "myjar.app" },
  { id: "gullak", name: "Gullak", shortName: "GULLAK", aliases: [], kind: "BULLION", country: "IN", colors: ["#F4B400", "#7A5A00"], domain: "gullak.money" },
  // International banks
  { id: "hsbc", name: "HSBC", shortName: "HSBC", aliases: [], kind: "BANK", country: "GB", colors: ["#DB0011", "#9E000C"], domain: "hsbc.com", logo: "/assets/providers/hsbc.png" },
  { id: "standard-chartered", name: "Standard Chartered", shortName: "SC", aliases: ["stan chart"], kind: "BANK", country: "GB", colors: ["#00AEEF", "#2AAE61"], domain: "sc.com", logo: "/assets/providers/standard-chartered.png" },
  { id: "dbs", name: "DBS Bank", shortName: "DBS", aliases: ["digibank"], kind: "BANK", country: "SG", colors: ["#FF3621", "#A8190E"], domain: "dbs.com" },
  { id: "ubs", name: "UBS Switzerland", shortName: "UBS", aliases: ["swiss bank"], kind: "BANK", country: "CH", colors: ["#E60000", "#111827"], domain: "ubs.com", logo: "/assets/providers/ubs.png" },
  { id: "credit-suisse", name: "Credit Suisse", shortName: "CS", aliases: [], kind: "BANK", country: "CH", colors: ["#003B70", "#0077B5"], domain: "credit-suisse.com" },
  { id: "deutsche", name: "Deutsche Bank", shortName: "DB", aliases: [], kind: "BANK", country: "DE", colors: ["#0018A8", "#003DA5"], domain: "db.com", logo: "/assets/providers/deutsche.png" },
  { id: "citi", logo: "/assets/providers/citi.png", name: "Citibank", shortName: "CITI", aliases: ["citi bank"], kind: "BANK", country: "US", colors: ["#056DAE", "#E31837"], domain: "citi.com" },
  { id: "jpmorgan", logo: "/assets/providers/jpmorgan.png", name: "JPMorgan Chase", shortName: "CHASE", aliases: ["chase"], kind: "BANK", country: "US", colors: ["#0B5CAD", "#163B65"], domain: "chase.com" },
  { id: "bank-of-america", name: "Bank of America", shortName: "BOA", aliases: [], kind: "BANK", country: "US", colors: ["#E31837", "#0052A5"], domain: "bankofamerica.com", logo: "/assets/providers/bank-of-america.png" },
  { id: "wells-fargo", name: "Wells Fargo", shortName: "WF", aliases: [], kind: "BANK", country: "US", colors: ["#D71E28", "#B01C24"], domain: "wellsfargo.com", logo: "/assets/providers/wells-fargo.png" },
  // Government schemes and their administrators. Each domain is the body's own
  // .gov.in / trust site, so the favicon fetched is the government's mark —
  // not a bank's. EPF is held with EPFO itself (your UAN), not with a bank.
  { id: "ppf", name: "Public Provident Fund", shortName: "PPF", aliases: ["national savings institute"], kind: "SAVINGS", country: "IN", colors: ["#F59E0B", "#B45309"], domain: "nsiindia.gov.in", logo: "/assets/providers/ppf-nsi.gif" },
  { id: "india-post", name: "India Post", shortName: "POST", aliases: ["post office", "india post office", "ippb"], kind: "SAVINGS", country: "IN", colors: ["#DA251D", "#9E1B14"], domain: "indiapost.gov.in" },
  { id: "nps", name: "National Pension System", shortName: "NPS", aliases: ["national pension", "pfrda", "nps trust"], kind: "RETIREMENT", country: "IN", colors: ["#2563EB", "#1D4ED8"], domain: "npstrust.org.in" },
  { id: "epfo", name: "Employees' Provident Fund Organisation", shortName: "EPFO", aliases: ["epf", "provident fund", "uan", "employees provident fund"], kind: "RETIREMENT", country: "IN", colors: ["#059669", "#047857"], domain: "epfo.gov.in", logo: "/assets/providers/epfo.png" },
  // Insurers — IRDAI register (insurance-catalog.md). Ids prefixed `ins-` so a
  // group's bank and its insurer never share a mark; kept last so existing name
  // resolution is unchanged, and excluded from the loose short-name fallback.
  { id: "ins-hdfc-ergo", name: "HDFC ERGO General Insurance", shortName: "HDFC ERGO", aliases: ["hdfc ergo"], kind: "INSURER", country: "IN", colors: ["#E31E24", "#004C8F"], domain: "hdfcergo.com" },
  { id: "ins-tata-aig", name: "TATA AIG General Insurance", shortName: "TATA AIG", aliases: ["tata aig"], kind: "INSURER", country: "IN", colors: ["#0B4EA2", "#062C5C"], domain: "tataaig.com" },
  { id: "ins-icici-lombard", name: "ICICI Lombard General Insurance", shortName: "ICICI LOMBARD", aliases: ["icici lombard"], kind: "INSURER", country: "IN", colors: ["#F58220", "#9E1B32"], domain: "icicilombard.com" },
  { id: "ins-digit", name: "Go Digit General Insurance", shortName: "DIGIT", aliases: ["go digit", "godigit"], kind: "INSURER", country: "IN", colors: ["#FFC200", "#1A1A1A"], domain: "godigit.com" },
  { id: "ins-bajaj-general", name: "Bajaj General Insurance", shortName: "BAJAJ GENERAL", aliases: ["bajaj allianz general", "bajaj general"], kind: "INSURER", country: "IN", colors: ["#0067B1", "#00467A"], domain: "bajajgeneralinsurance.com" },
  { id: "ins-acko", name: "Acko General Insurance", shortName: "ACKO", aliases: ["acko"], kind: "INSURER", country: "IN", colors: ["#5C2D91", "#2E1650"], domain: "acko.com" },
  { id: "ins-sbi-general", name: "SBI General Insurance", shortName: "SBI GENERAL", aliases: ["sbi general"], kind: "INSURER", country: "IN", colors: ["#00A6E2", "#0867A9"], domain: "sbigeneral.in" },
  { id: "ins-reliance-general", name: "Reliance General Insurance", shortName: "RELIANCE GENERAL", aliases: ["reliance general"], kind: "INSURER", country: "IN", colors: ["#0057A8", "#E31E24"], domain: "reliancegeneral.co.in" },
  { id: "ins-new-india", name: "The New India Assurance", shortName: "NEW INDIA", aliases: ["new india assurance"], kind: "INSURER", country: "IN", colors: ["#0D3B85", "#F7941D"], domain: "newindia.co.in" },
  { id: "ins-united-india", name: "United India Insurance", shortName: "UNITED INDIA", aliases: ["united india insurance"], kind: "INSURER", country: "IN", colors: ["#1C4E9D", "#0F2E5E"], domain: "uiic.co.in" },
  { id: "ins-national", name: "National Insurance Company", shortName: "NATIONAL INS", aliases: ["national insurance"], kind: "INSURER", country: "IN", colors: ["#E2231A", "#1B3F8B"], domain: "nationalinsurance.nic.co.in" },
  { id: "ins-oriental", name: "The Oriental Insurance Company", shortName: "ORIENTAL", aliases: ["oriental insurance"], kind: "INSURER", country: "IN", colors: ["#0F5132", "#C8102E"], domain: "orientalinsurance.org.in" },
  { id: "ins-iffco-tokio", name: "IFFCO Tokio General Insurance", shortName: "IFFCO TOKIO", aliases: ["iffco tokio"], kind: "INSURER", country: "IN", colors: ["#00843D", "#004F24"], domain: "iffcotokio.co.in" },
  { id: "ins-chola-ms", name: "Cholamandalam MS General Insurance", shortName: "CHOLA MS", aliases: ["chola ms", "cholamandalam ms"], kind: "INSURER", country: "IN", colors: ["#E4002B", "#7A0017"], domain: "cholainsurance.com" },
  { id: "ins-royal-sundaram", name: "Royal Sundaram General Insurance", shortName: "ROYAL SUNDARAM", aliases: ["royal sundaram"], kind: "INSURER", country: "IN", colors: ["#E31837", "#1B365D"], domain: "royalsundaram.in" },
  { id: "ins-zurich-kotak", name: "Zurich Kotak General Insurance", shortName: "ZURICH KOTAK", aliases: ["zurich kotak", "kotak general"], kind: "INSURER", country: "IN", colors: ["#2167AE", "#ED1C24"], domain: "zurichkotak.com" },
  { id: "ins-zuno", name: "Zuno General Insurance", shortName: "ZUNO", aliases: ["zuno", "edelweiss general"], kind: "INSURER", country: "IN", colors: ["#6C2BD9", "#3B1680"], domain: "hizuno.com" },
  { id: "ins-liberty", name: "Liberty General Insurance", shortName: "LIBERTY", aliases: ["liberty general"], kind: "INSURER", country: "IN", colors: ["#FFD000", "#1A1446"], domain: "libertyinsurance.in" },
  { id: "ins-shriram-general", name: "Shriram General Insurance", shortName: "SHRIRAM GENERAL", aliases: ["shriram general"], kind: "INSURER", country: "IN", colors: ["#E31E24", "#0C4DA2"], domain: "shriramgi.com" },
  { id: "ins-generali-central", name: "Generali Central Insurance", shortName: "GENERALI CENTRAL", aliases: ["future generali", "generali central"], kind: "INSURER", country: "IN", colors: ["#C21B17", "#7A0F0D"], domain: "generalicentral.com" },
  { id: "ins-star-health", name: "Star Health and Allied Insurance", shortName: "STAR HEALTH", aliases: ["star health"], kind: "INSURER", country: "IN", colors: ["#003F87", "#E31E24"], domain: "starhealth.in" },
  { id: "ins-niva-bupa", name: "Niva Bupa Health Insurance", shortName: "NIVA BUPA", aliases: ["niva bupa", "max bupa"], kind: "INSURER", country: "IN", colors: ["#0063AF", "#00A6E0"], domain: "nivabupa.com" },
  { id: "ins-care-health", name: "Care Health Insurance", shortName: "CARE HEALTH", aliases: ["care health", "religare health"], kind: "INSURER", country: "IN", colors: ["#00A651", "#00602F"], domain: "careinsurance.com" },
  { id: "ins-aditya-birla-health", name: "Aditya Birla Health Insurance", shortName: "ABHI", aliases: ["aditya birla health", "activ health"], kind: "INSURER", country: "IN", colors: ["#C8102E", "#7A0A1C"], domain: "adityabirlacapital.com" },
  { id: "ins-manipalcigna", name: "ManipalCigna Health Insurance", shortName: "MANIPALCIGNA", aliases: ["manipalcigna", "manipal cigna"], kind: "INSURER", country: "IN", colors: ["#0D6EB2", "#F37021"], domain: "manipalcigna.com" },
  { id: "ins-lic", name: "Life Insurance Corporation of India", shortName: "LIC", aliases: ["life insurance corporation"], kind: "INSURER", country: "IN", colors: ["#004B93", "#F7C600"], domain: "licindia.in" },
  { id: "ins-hdfc-life", name: "HDFC Life Insurance", shortName: "HDFC LIFE", aliases: ["hdfc life"], kind: "INSURER", country: "IN", colors: ["#004C8F", "#E31E24"], domain: "hdfclife.com" },
  { id: "ins-icici-pru", name: "ICICI Prudential Life Insurance", shortName: "ICICI PRU", aliases: ["icici prudential", "icici pru"], kind: "INSURER", country: "IN", colors: ["#9E1B32", "#F58220"], domain: "iciciprulife.com" },
  { id: "ins-sbi-life", name: "SBI Life Insurance", shortName: "SBI LIFE", aliases: ["sbi life"], kind: "INSURER", country: "IN", colors: ["#00A6E2", "#0867A9"], domain: "sbilife.co.in" },
  { id: "ins-axis-max-life", name: "Axis Max Life Insurance", shortName: "AXIS MAX LIFE", aliases: ["max life", "axis max"], kind: "INSURER", country: "IN", colors: ["#97144D", "#5E1236"], domain: "axismaxlife.com" },
  { id: "ins-tata-aia", name: "Tata AIA Life Insurance", shortName: "TATA AIA", aliases: ["tata aia"], kind: "INSURER", country: "IN", colors: ["#0B4EA2", "#E4002B"], domain: "tataaia.com" },
  { id: "ins-bajaj-life", name: "Bajaj Life Insurance", shortName: "BAJAJ LIFE", aliases: ["bajaj allianz life", "bajaj life"], kind: "INSURER", country: "IN", colors: ["#0067B1", "#00467A"], domain: "bajajallianzlife.com" },
  { id: "ins-kotak-life", name: "Kotak Mahindra Life Insurance", shortName: "KOTAK LIFE", aliases: ["kotak life"], kind: "INSURER", country: "IN", colors: ["#ED1C24", "#123B72"], domain: "kotaklife.com" },
  { id: "ins-pnb-metlife", name: "PNB MetLife India Insurance", shortName: "PNB METLIFE", aliases: ["pnb metlife", "metlife"], kind: "INSURER", country: "IN", colors: ["#A20B35", "#0090DA"], domain: "pnbmetlife.com" },
  { id: "ins-absli", name: "Aditya Birla Sun Life Insurance", shortName: "ABSLI", aliases: ["aditya birla sun life"], kind: "INSURER", country: "IN", colors: ["#C8102E", "#F7A600"], domain: "lifeinsurance.adityabirlacapital.com" },
  { id: "ins-canara-hsbc", name: "Canara HSBC Life Insurance", shortName: "CANARA HSBC", aliases: ["canara hsbc"], kind: "INSURER", country: "IN", colors: ["#00AEEF", "#DB0011"], domain: "canarahsbclife.com" },
];

export function findFinancialProvider(value?: string | null) {
  const needle = value?.trim().toLowerCase();
  if (!needle) return undefined;
  return FINANCIAL_PROVIDERS.find((provider) =>
    provider.id === needle || provider.name.toLowerCase() === needle ||
    provider.shortName.toLowerCase() === needle || provider.aliases.some((alias) => needle.includes(alias)),
  ) ?? FINANCIAL_PROVIDERS.find((provider) => provider.kind !== "INSURER" && needle.includes(provider.shortName.toLowerCase()));
}

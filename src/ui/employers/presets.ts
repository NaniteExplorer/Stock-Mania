/**
 * Curated employer presets for the career forms (earnings-hub.md D-EH5). Only a
 * name, an optional short name and a public domain: logos are fetched at render time
 * from Google's favicon service by `EmployerLogo`, never stored or bundled. Nothing
 * extra is persisted — the employment keeps its free-text name and the preset is
 * re-derived from it at render time (no migration).
 */
export interface EmployerPreset { readonly name: string; readonly shortName?: string; readonly domain: string; readonly aliases?: readonly string[] }

export const EMPLOYER_PRESETS: readonly EmployerPreset[] = Object.freeze([
  { name: "Google", domain: "google.com", aliases: ["Alphabet"] },
  { name: "Microsoft", domain: "microsoft.com" },
  { name: "Amazon", domain: "amazon.com", aliases: ["AWS"] },
  { name: "Meta", domain: "meta.com", aliases: ["Facebook"] },
  { name: "Apple", domain: "apple.com" },
  { name: "Adobe", domain: "adobe.com" },
  { name: "Salesforce", domain: "salesforce.com" },
  { name: "Oracle", domain: "oracle.com" },
  { name: "IBM", domain: "ibm.com" },
  { name: "Intel", domain: "intel.com" },
  { name: "Nvidia", domain: "nvidia.com" },
  { name: "Cisco", domain: "cisco.com" },
  { name: "SAP", domain: "sap.com" },
  { name: "Uber", domain: "uber.com" },
  { name: "Flipkart", domain: "flipkart.com" },
  { name: "Swiggy", domain: "swiggy.com" },
  { name: "Zomato", domain: "zomato.com", aliases: ["Eternal"] },
  { name: "Paytm", domain: "paytm.com" },
  { name: "PhonePe", domain: "phonepe.com" },
  { name: "Razorpay", domain: "razorpay.com" },
  { name: "CRED", domain: "cred.club" },
  { name: "Infosys", domain: "infosys.com" },
  { name: "TCS", domain: "tcs.com", aliases: ["Tata Consultancy Services"] },
  { name: "Wipro", domain: "wipro.com" },
  { name: "HCLTech", domain: "hcltech.com", aliases: ["HCL Technologies"] },
  { name: "Tech Mahindra", domain: "techmahindra.com" },
  { name: "Accenture", domain: "accenture.com" },
  { name: "Deloitte", domain: "deloitte.com" },
  { name: "EY", domain: "ey.com", aliases: ["Ernst & Young"] },
  { name: "KPMG", domain: "kpmg.com" },
  { name: "PwC", domain: "pwc.com", aliases: ["PricewaterhouseCoopers"] },
  { name: "Capgemini", domain: "capgemini.com" },
  { name: "Cognizant", domain: "cognizant.com" },
  { name: "LTIMindtree", domain: "ltimindtree.com" },
  { name: "Goldman Sachs", domain: "goldmansachs.com" },
  { name: "JPMorgan Chase", domain: "jpmorganchase.com", aliases: ["JP Morgan", "J.P. Morgan"] },
  { name: "Morgan Stanley", domain: "morganstanley.com" },
  { name: "HDFC Bank", domain: "hdfcbank.com" },
  { name: "ICICI Bank", domain: "icicibank.com" },
  { name: "Reliance", domain: "ril.com", aliases: ["Reliance Industries", "Jio"] },
  { name: "Walmart Global Tech", domain: "walmart.com", aliases: ["Walmart"] },
  // Owner-supplied 2026-12-23 (evawinoptimize.com/website/about-us).
  { name: "EvolutionAlgorithms", shortName: "Eva", domain: "evawinoptimize.com" },
]);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** The preset whose name, short name or alias equals `name` (case/punctuation-insensitive). */
export function findEmployerPreset(name: string | null | undefined): EmployerPreset | null {
  const n = norm(name ?? "");
  if (!n) return null;
  return EMPLOYER_PRESETS.find((p) => [p.name, p.shortName ?? "", ...(p.aliases ?? [])].some((x) => x !== "" && norm(x) === n)) ?? null;
}

/** Search keywords for a preset: short name and aliases, so "Eva" finds EvolutionAlgorithms. */
export const presetKeywords = (p: EmployerPreset): string[] => [...(p.shortName ? [p.shortName] : []), ...(p.aliases ?? [])];

/** Short label for tight spaces (timeline bands, chips). */
export function employerShortLabel(name: string): string {
  return findEmployerPreset(name)?.shortName ?? name;
}

/** Favicon URL (64px) for a domain, or null when there is no usable domain → monogram. */
export function logoUrl(domain: string): string | null {
  return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain) ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64` : null;
}

/** Initials of the first two words, else the first letter. */
export function monogram(name: string): string {
  const words = name.split(/\s+/).filter((w) => /^[A-Za-z0-9]/.test(w));
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return (words[0]?.[0] ?? "?").toUpperCase();
}

export const ROLE_PRESETS: readonly string[] = Object.freeze([
  "Software Engineer", "SDE I", "SDE II", "SDE III", "Senior Software Engineer", "Staff Engineer", "Principal Engineer",
  "Engineering Manager", "Product Manager", "Data Scientist", "Data Analyst", "QA Engineer", "DevOps Engineer", "Designer",
  "Business Analyst", "Consultant", "Associate", "Analyst", "Intern",
]);
export const TEAM_PRESETS: readonly string[] = Object.freeze(["Engineering", "Platform", "Infrastructure", "Payments", "Data", "Machine Learning", "Mobile", "Frontend", "Backend", "Security", "Product", "Design", "Finance", "Operations", "Sales", "Marketing", "HR"]);
export const LOCATION_PRESETS: readonly string[] = Object.freeze(["Bengaluru", "Hyderabad", "Pune", "Chennai", "Mumbai", "Delhi NCR", "Gurugram", "Noida", "Kolkata", "Ahmedabad", "Kochi", "Jaipur", "Bhubaneswar", "Chandigarh", "Indore", "Coimbatore", "Remote"]);

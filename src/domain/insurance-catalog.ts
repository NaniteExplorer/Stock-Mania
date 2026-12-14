/**
 * Insurance catalogue — categories, the insurers that sell them, and the detail
 * fields each category asks for.
 *
 * Why it is hand-curated: no free, automatable source of Indian plan benefits
 * exists (research 2026-12-14, `_architecture/requirements/insurance-catalog.md`).
 * IRDAI publishes the register of insurers; plan wordings live on each insurer's
 * site as PDFs. So Kosh ships the register (who sells what) and the owner types
 * the plan facts from their own policy schedule. Nothing here is a benefit claim.
 *
 * Detail values are plain text, whole numbers, choices and choice-sets. **No money
 * lives in the details** — the sum insured / IDV / sum assured is the policy's own
 * `sumInsured` (exact `Money`), so the JSON never carries a float amount.
 */
import type { CoverKind } from "./insurance";

export type PolicyCategory =
  | "HEALTH" | "TERM_LIFE" | "PERSONAL_ACCIDENT"
  | "MOTOR_CAR" | "MOTOR_BIKE" | "MOTOR_SCOOTER"
  | "HOME" | "OTHER";

/** IRDAI registration class. Life insurers sell term; general and standalone health sell the rest. */
export type InsurerClass = "LIFE" | "GENERAL" | "HEALTH";

export interface CategorySpec {
  readonly id: PolicyCategory;
  readonly kind: CoverKind;
  readonly label: string;
  /** One plain line under the tile. */
  readonly blurb: string;
  /** What the policy's `sumInsured` is called for this category. */
  readonly sumLabel: string;
  readonly sellers: readonly InsurerClass[];
  readonly fields: readonly FieldSpec[];
}

export type FieldSpec =
  | { readonly key: string; readonly label: string; readonly type: "text"; readonly max: number; readonly hint?: string; readonly placeholder?: string }
  | { readonly key: string; readonly label: string; readonly type: "integer"; readonly min: number; readonly max: number; readonly hint?: string; readonly suffix?: string }
  | { readonly key: string; readonly label: string; readonly type: "choice"; readonly options: readonly Choice[]; readonly hint?: string }
  | { readonly key: string; readonly label: string; readonly type: "multi"; readonly options: readonly Choice[]; readonly hint?: string }
  | { readonly key: string; readonly label: string; readonly type: "registration"; readonly hint?: string };

export interface Choice { readonly value: string; readonly label: string }

const policyNumber: FieldSpec = { key: "policyNumber", label: "Policy number", type: "text", max: 60, hint: "As printed on the schedule." };
const planName: FieldSpec = { key: "planName", label: "Plan name", type: "text", max: 80, placeholder: "e.g. Optima Secure" };
const nominee: FieldSpec = { key: "nominee", label: "Nominee", type: "text", max: 80, hint: "Name only; no ID numbers." };

const YES_NO: readonly Choice[] = [{ value: "YES", label: "Yes" }, { value: "NO", label: "No" }];
const NCB_SLABS: readonly Choice[] = ["0", "20", "25", "35", "45", "50"].map((v) => ({ value: v, label: `${v}%` }));
const FUELS: readonly Choice[] = [
  { value: "PETROL", label: "Petrol" }, { value: "DIESEL", label: "Diesel" }, { value: "CNG", label: "CNG" },
  { value: "EV", label: "Electric" }, { value: "HYBRID", label: "Hybrid" },
];
const MOTOR_COVER: readonly Choice[] = [
  { value: "COMPREHENSIVE", label: "Comprehensive" },
  { value: "THIRD_PARTY", label: "Third-party only" },
  { value: "OWN_DAMAGE", label: "Own damage only" },
];
const MOTOR_ADDONS: readonly Choice[] = [
  { value: "ZERO_DEP", label: "Zero depreciation" }, { value: "ENGINE_PROTECT", label: "Engine protect" },
  { value: "RSA", label: "Roadside assistance" }, { value: "RTI", label: "Return to invoice" },
  { value: "CONSUMABLES", label: "Consumables" }, { value: "NCB_PROTECT", label: "NCB protect" },
  { value: "KEY_REPLACEMENT", label: "Key replacement" }, { value: "TYRE_PROTECT", label: "Tyre protect" },
  { value: "PA_OWNER_DRIVER", label: "PA owner-driver" },
];

function motorFields(): readonly FieldSpec[] {
  return [
    policyNumber,
    { key: "registration", label: "Registration number", type: "registration", hint: "e.g. MH 12 AB 1234 or 22 BH 1234 AA." },
    { key: "make", label: "Make", type: "text", max: 40, placeholder: "e.g. Honda" },
    { key: "model", label: "Model", type: "text", max: 40, placeholder: "e.g. Activa 6G" },
    { key: "variant", label: "Variant", type: "text", max: 40 },
    { key: "fuel", label: "Fuel", type: "choice", options: FUELS },
    { key: "year", label: "Year of manufacture", type: "integer", min: 1980, max: 2100 },
    { key: "cover", label: "Cover type", type: "choice", options: MOTOR_COVER },
    { key: "ncb", label: "No-claim bonus", type: "choice", options: NCB_SLABS, hint: "Applies to the own-damage premium only." },
    { key: "addOns", label: "Add-ons", type: "multi", options: MOTOR_ADDONS },
  ];
}

export const CATEGORIES: readonly CategorySpec[] = [
  {
    id: "HEALTH", kind: "HEALTH", label: "Health", blurb: "Hospital bills, self or family", sumLabel: "Sum insured",
    sellers: ["GENERAL", "HEALTH"],
    fields: [
      policyNumber, planName,
      { key: "coverType", label: "Cover type", type: "choice", options: [{ value: "INDIVIDUAL", label: "Individual" }, { value: "FLOATER", label: "Family floater" }] },
      { key: "members", label: "Members covered", type: "integer", min: 1, max: 12 },
      { key: "roomRent", label: "Room rent", type: "choice", options: [
        { value: "NO_LIMIT", label: "No limit" }, { value: "SINGLE_PRIVATE", label: "Single private room" },
        { value: "SHARED", label: "Shared room" }, { value: "CAPPED", label: "Capped per day" },
      ] },
      { key: "coPay", label: "Co-payment", type: "integer", min: 0, max: 100, suffix: "%" },
      { key: "pedWaitYears", label: "Pre-existing disease wait", type: "integer", min: 0, max: 4, suffix: "years", hint: "IRDAI caps this at 3 years for policies from April 2024." },
      { key: "bonus", label: "Cumulative bonus", type: "integer", min: 0, max: 500, suffix: "%" },
      { key: "restore", label: "Restore benefit", type: "choice", options: YES_NO },
    ],
  },
  {
    id: "TERM_LIFE", kind: "TERM_LIFE", label: "Term life", blurb: "Pays your family if you die", sumLabel: "Sum assured",
    sellers: ["LIFE"],
    fields: [
      policyNumber, planName,
      { key: "policyTerm", label: "Policy term", type: "integer", min: 1, max: 85, suffix: "years" },
      { key: "payTerm", label: "Premium paying term", type: "integer", min: 1, max: 85, suffix: "years" },
      { key: "riders", label: "Riders", type: "multi", options: [
        { value: "CRITICAL_ILLNESS", label: "Critical illness" }, { value: "ACCIDENTAL_DEATH", label: "Accidental death" },
        { value: "WAIVER_OF_PREMIUM", label: "Waiver of premium" }, { value: "TERMINAL_ILLNESS", label: "Terminal illness" },
        { value: "DISABILITY", label: "Disability" },
      ] },
      nominee,
    ],
  },
  {
    id: "PERSONAL_ACCIDENT", kind: "PERSONAL_ACCIDENT", label: "Personal accident", blurb: "Accidental death and disability", sumLabel: "Sum insured",
    sellers: ["GENERAL", "HEALTH"],
    fields: [policyNumber, planName, nominee],
  },
  { id: "MOTOR_CAR", kind: "MOTOR", label: "Car", blurb: "Private car", sumLabel: "IDV", sellers: ["GENERAL"], fields: motorFields() },
  { id: "MOTOR_BIKE", kind: "MOTOR", label: "Bike", blurb: "Motorcycle", sumLabel: "IDV", sellers: ["GENERAL"], fields: motorFields() },
  { id: "MOTOR_SCOOTER", kind: "MOTOR", label: "Scooter", blurb: "Scooter or scooty", sumLabel: "IDV", sellers: ["GENERAL"], fields: motorFields() },
  {
    id: "HOME", kind: "HOME", label: "Home", blurb: "Building and contents", sumLabel: "Sum insured",
    sellers: ["GENERAL"],
    fields: [
      policyNumber,
      { key: "property", label: "Property", type: "choice", options: [{ value: "APARTMENT", label: "Apartment" }, { value: "HOUSE", label: "Independent house" }] },
      { key: "covers", label: "Covers", type: "choice", options: [{ value: "STRUCTURE", label: "Structure" }, { value: "CONTENTS", label: "Contents" }, { value: "BOTH", label: "Structure and contents" }] },
      { key: "city", label: "City", type: "text", max: 40 },
    ],
  },
  {
    id: "OTHER", kind: "OTHER", label: "Other", blurb: "Travel, gadget, pet and the rest", sumLabel: "Sum insured",
    sellers: ["GENERAL", "HEALTH", "LIFE"],
    fields: [policyNumber, planName, { key: "about", label: "What it covers", type: "text", max: 120 }],
  },
];

export const CATEGORY_IDS: readonly PolicyCategory[] = CATEGORIES.map((c) => c.id);

export function categorySpec(id: PolicyCategory): CategorySpec {
  const spec = CATEGORIES.find((c) => c.id === id);
  if (!spec) throw new RangeError(`Unknown insurance category ${id}.`);
  return spec;
}

export function isPolicyCategory(value: string): value is PolicyCategory {
  return (CATEGORY_IDS as readonly string[]).includes(value);
}

/** The category an older, category-less policy reads as. Motor without a category stays "Car"-agnostic. */
export function defaultCategory(kind: CoverKind): PolicyCategory | null {
  return kind === "MOTOR" ? null : (kind as PolicyCategory);
}

/**
 * The IRDAI register, as far as this app sells to: name, class and the id of the
 * mark in `src/ui/providers.ts`. Registry ids are prefixed so they never collide
 * with a bank of the same group (HDFC Bank ≠ HDFC ERGO ≠ HDFC Life).
 */
export interface Insurer {
  readonly id: string;
  readonly name: string;
  readonly class: InsurerClass;
}

export const INSURERS: readonly Insurer[] = [
  // General insurers (motor, health, home, PA)
  { id: "ins-hdfc-ergo", name: "HDFC ERGO", class: "GENERAL" },
  { id: "ins-tata-aig", name: "TATA AIG", class: "GENERAL" },
  { id: "ins-icici-lombard", name: "ICICI Lombard", class: "GENERAL" },
  { id: "ins-digit", name: "Go Digit", class: "GENERAL" },
  { id: "ins-bajaj-general", name: "Bajaj General", class: "GENERAL" },
  { id: "ins-acko", name: "Acko", class: "GENERAL" },
  { id: "ins-sbi-general", name: "SBI General", class: "GENERAL" },
  { id: "ins-reliance-general", name: "Reliance General", class: "GENERAL" },
  { id: "ins-new-india", name: "New India Assurance", class: "GENERAL" },
  { id: "ins-united-india", name: "United India", class: "GENERAL" },
  { id: "ins-national", name: "National Insurance", class: "GENERAL" },
  { id: "ins-oriental", name: "Oriental Insurance", class: "GENERAL" },
  { id: "ins-iffco-tokio", name: "IFFCO Tokio", class: "GENERAL" },
  { id: "ins-chola-ms", name: "Chola MS", class: "GENERAL" },
  { id: "ins-royal-sundaram", name: "Royal Sundaram", class: "GENERAL" },
  { id: "ins-zurich-kotak", name: "Zurich Kotak", class: "GENERAL" },
  { id: "ins-zuno", name: "Zuno", class: "GENERAL" },
  { id: "ins-liberty", name: "Liberty General", class: "GENERAL" },
  { id: "ins-shriram-general", name: "Shriram General", class: "GENERAL" },
  { id: "ins-generali-central", name: "Generali Central", class: "GENERAL" },
  // Standalone health insurers
  { id: "ins-star-health", name: "Star Health", class: "HEALTH" },
  { id: "ins-niva-bupa", name: "Niva Bupa", class: "HEALTH" },
  { id: "ins-care-health", name: "Care Health", class: "HEALTH" },
  { id: "ins-aditya-birla-health", name: "Aditya Birla Health", class: "HEALTH" },
  { id: "ins-manipalcigna", name: "ManipalCigna", class: "HEALTH" },
  // Life insurers (term)
  { id: "ins-lic", name: "LIC", class: "LIFE" },
  { id: "ins-hdfc-life", name: "HDFC Life", class: "LIFE" },
  { id: "ins-icici-pru", name: "ICICI Prudential Life", class: "LIFE" },
  { id: "ins-sbi-life", name: "SBI Life", class: "LIFE" },
  { id: "ins-axis-max-life", name: "Axis Max Life", class: "LIFE" },
  { id: "ins-tata-aia", name: "Tata AIA", class: "LIFE" },
  { id: "ins-bajaj-life", name: "Bajaj Life", class: "LIFE" },
  { id: "ins-kotak-life", name: "Kotak Life", class: "LIFE" },
  { id: "ins-pnb-metlife", name: "PNB MetLife", class: "LIFE" },
  { id: "ins-absli", name: "Aditya Birla Sun Life", class: "LIFE" },
  { id: "ins-canara-hsbc", name: "Canara HSBC Life", class: "LIFE" },
];

export function findInsurer(id: string | null | undefined): Insurer | undefined {
  return id ? INSURERS.find((insurer) => insurer.id === id) : undefined;
}

/** Insurers that can sell `category`, in register order. */
export function insurersFor(category: PolicyCategory): readonly Insurer[] {
  const sellers = categorySpec(category).sellers;
  return INSURERS.filter((insurer) => sellers.includes(insurer.class));
}

// ── Details ────────────────────────────────────────────────────────────────

export type DetailValue = string | number | readonly string[];
export type PolicyDetails = Readonly<Record<string, DetailValue>>;

export type DetailsResult =
  | { readonly ok: true; readonly details: PolicyDetails }
  | { readonly ok: false; readonly errors: Record<string, string> };

const REG_STATE = /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}$/;
const REG_BHARAT = /^\d{2}BH\d{4}[A-Z]{1,2}$/;

/** Upper-case, strip spaces and hyphens; null when it is not an Indian registration number. */
export function normaliseRegistration(raw: string): string | null {
  const value = raw.toUpperCase().replace(/[\s-]/g, "");
  return REG_STATE.test(value) || REG_BHARAT.test(value) ? value : null;
}

/**
 * Validates raw form values against the category's fields. Blank means "not
 * entered" and is simply absent — never zero. Keys the category does not ask for
 * are refused, so the JSON column only ever holds what the form shows.
 */
export function parseDetails(category: PolicyCategory, raw: Readonly<Record<string, string | readonly string[]>>): DetailsResult {
  const spec = categorySpec(category);
  const errors: Record<string, string> = {};
  const details: Record<string, DetailValue> = {};
  const known = new Set(spec.fields.map((f) => f.key));
  for (const key of Object.keys(raw)) if (!known.has(key)) errors[key] = "Not a field of this category.";

  for (const field of spec.fields) {
    const value = raw[field.key];
    if (field.type === "multi") {
      const list = value === undefined ? [] : typeof value === "string" ? (value ? [value] : []) : [...value];
      const allowed = new Set(field.options.map((o) => o.value));
      const bad = list.find((v) => !allowed.has(v));
      if (bad !== undefined) { errors[field.key] = "Pick from the list."; continue; }
      const unique = [...new Set(list)];
      if (unique.length > 0) details[field.key] = field.options.map((o) => o.value).filter((v) => unique.includes(v));
      continue;
    }
    if (value !== undefined && typeof value !== "string") { errors[field.key] = "Sent more than once."; continue; }
    const text = (value ?? "").trim();
    if (!text) continue;
    switch (field.type) {
      case "text":
        if (text.length > field.max) errors[field.key] = `Keep it under ${field.max} characters.`;
        else details[field.key] = text;
        break;
      case "integer": {
        if (!/^\d{1,4}$/.test(text)) { errors[field.key] = `A whole number, ${field.min} to ${field.max}.`; break; }
        const n = Number(text);
        if (n < field.min || n > field.max) errors[field.key] = `A whole number, ${field.min} to ${field.max}.`;
        else details[field.key] = n;
        break;
      }
      case "choice":
        if (!field.options.some((o) => o.value === text)) errors[field.key] = "Pick from the list.";
        else details[field.key] = text;
        break;
      case "registration": {
        const reg = normaliseRegistration(text);
        if (reg === null) errors[field.key] = "Use a number like MH12AB1234 or 22BH1234AA.";
        else details[field.key] = reg;
        break;
      }
    }
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, details };
}

/** Human-readable label for a stored detail value; unknown values are shown as stored. */
export function describeDetail(field: FieldSpec, value: DetailValue): string {
  if (field.type === "choice" || field.type === "multi") {
    const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : [String(value)];
    return list.map((v) => field.options.find((o) => o.value === v)?.label ?? v).join(", ");
  }
  if (field.type === "integer") return "suffix" in field && field.suffix ? `${value}${field.suffix === "%" ? "%" : ` ${field.suffix}`}` : String(value);
  if (field.type === "registration" && typeof value === "string") return formatRegistration(value);
  return String(value);
}

/** MH12AB1234 → "MH 12 AB 1234"; BH series kept grouped. Display only. */
export function formatRegistration(value: string): string {
  const bh = /^(\d{2})(BH)(\d{4})([A-Z]{1,2})$/.exec(value);
  if (bh) return bh.slice(1).join(" ");
  const st = /^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/.exec(value);
  return st ? st.slice(1).filter(Boolean).join(" ") : value;
}

/**
 * Company and fund logos for held instruments (investments-v3 T-holding, holding.md).
 *
 * The security property lives in the types: a request names a *key*, a short slug
 * from a curated map, never a domain or URL. Only the directory turns a key into a
 * `CompanyDomain`, so nothing a caller sends can steer the server's fetch.
 *
 * Pure: no I/O. The resolver is a port; infrastructure supplies the adapter.
 */
import { DomainError, Err, Ok, type Result } from "@/core/kernel";

export type InstrumentLogoErrorCode = "INVALID_LOGO_KEY" | "INVALID_COMPANY_DOMAIN";

export class InstrumentLogoError extends DomainError {
  declare readonly code: InstrumentLogoErrorCode;

  constructor(code: InstrumentLogoErrorCode, message: string) {
    super(code, message);
  }
}

const KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
const DOMAIN_PATTERN = /^(?=.{4,100}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** A curated logo key, e.g. `hdfcbank` or `amc-ppfas`. Lowercase slug, at most 48 characters. */
export class InstrumentLogoKey {
  private constructor(readonly value: string) {}

  static parse(raw: string): Result<InstrumentLogoKey, InstrumentLogoError> {
    const value = raw.trim().toLowerCase();
    if (!KEY_PATTERN.test(value)) {
      return Err(new InstrumentLogoError("INVALID_LOGO_KEY", "A logo key is 1–48 lowercase letters, digits or hyphens."));
    }
    return Ok(new InstrumentLogoKey(value));
  }

  equals(other: InstrumentLogoKey): boolean {
    return other.value === this.value;
  }
}

/** A public company hostname such as `hdfcbank.com`. No scheme, port, path or IP literal. */
export class CompanyDomain {
  private constructor(readonly value: string) {}

  static parse(raw: string): Result<CompanyDomain, InstrumentLogoError> {
    const value = raw.trim().toLowerCase();
    if (!DOMAIN_PATTERN.test(value) || /^[\d.]+$/.test(value)) {
      return Err(new InstrumentLogoError("INVALID_COMPANY_DOMAIN", `"${raw}" is not a public hostname.`));
    }
    return Ok(new CompanyDomain(value));
  }
}

/** What the directory needs to know about an instrument to find its company. */
export interface InstrumentLogoSubject {
  readonly symbol: string;
  readonly name: string;
  /** Funds are keyed by their AMC (from the scheme name); equities by ticker. */
  readonly isFund: boolean;
}

/** The curated instrument → company map. */
export interface InstrumentCompanyDirectory {
  keyFor(subject: InstrumentLogoSubject): InstrumentLogoKey | null;
  domainFor(key: InstrumentLogoKey): CompanyDomain | null;
}

export type InstrumentLogoLookup =
  | { readonly kind: "IMAGE"; readonly bytes: Uint8Array; readonly contentType: string }
  | { readonly kind: "MISS" }
  | { readonly kind: "UNKNOWN_KEY" };

export interface InstrumentLogoResolver {
  resolve(key: InstrumentLogoKey): Promise<InstrumentLogoLookup>;
}

const NOISE_WORDS = new Set(["ltd", "ltd.", "limited", "the", "fund", "direct", "growth", "plan", "regular", "idcw", "option", "-", "&", "of", "and"]);

/** The initials drawn when no logo is available: our own tile, never someone's brand. */
export class InstrumentMonogram {
  of(name: string): string {
    const words = name
      .split(/[\s·/()]+/)
      .map((word) => word.trim())
      .filter((word) => word.length > 0 && !NOISE_WORDS.has(word.toLowerCase()));
    const letters = words.slice(0, 2).map((word) => word.replace(/[^A-Za-z0-9]/g, "").charAt(0).toUpperCase()).join("");
    return letters.length > 0 ? letters : "?";
  }
}

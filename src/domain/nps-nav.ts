/**
 * NPS Trust daily NAV file — parsing and scheme-code resolution. Pure: no I/O.
 *
 * Source: `npstrust.org.in/nav-report-excel`, which despite its name is UTF-8
 * tab-separated text with the header
 * `ID · DATE OF NAV · PFM NAME · SCHEME ID · SCHEME NAME · NAV VALUE`
 * (`_architecture/requirements/nps-nav-feed.md`).
 *
 * A NAV depends on the pension fund manager (PFM), the asset class (E/C/G/A) and
 * the tier, so an account needs the PFM before any of its units can be priced.
 * The PFM is identified by its scheme-id prefix (`SM001` = SBI), which is stable,
 * rather than by its name, which the file spells inconsistently.
 */

import type { NpsScheme } from "./deposits";

export interface NpsNavRow {
  readonly schemeId: string;
  readonly pfmId: string;
  readonly pfmName: string;
  readonly schemeName: string;
  /** `YYYY-MM-DD`. */
  readonly navDate: string;
  /** The NAV as published, e.g. `"58.7474"`. */
  readonly nav: string;
}

export interface NpsPfm {
  readonly id: string;
  readonly name: string;
}

export type NpsTierCode = "TIER_I" | "TIER_II";

/** Parses the file; rows that do not fit the header contract are skipped. */
export function parseNpsTrustNav(text: string): NpsNavRow[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const header = (lines[0] ?? "").split("\t").map((cell) => cell.trim().toUpperCase());
  const at = (name: string) => header.indexOf(name);
  const dateAt = at("DATE OF NAV");
  const pfmAt = at("PFM NAME");
  const idAt = at("SCHEME ID");
  const nameAt = at("SCHEME NAME");
  const navAt = at("NAV VALUE");
  if ([dateAt, pfmAt, idAt, nameAt, navAt].some((index) => index < 0)) return [];
  const rows: NpsNavRow[] = [];
  for (const line of lines.slice(1)) {
    const cells = line.split("\t").map((cell) => cell.trim());
    const schemeId = cells[idAt] ?? "";
    const nav = cells[navAt] ?? "";
    const navDate = cells[dateAt] ?? "";
    const match = /^(SM\d{3})\d{3}$/.exec(schemeId);
    if (!match || !/^\d+(\.\d+)?$/.test(nav) || Number(nav) <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(navDate)) continue;
    rows.push({ schemeId, pfmId: match[1], pfmName: cells[pfmAt] ?? "", schemeName: cells[nameAt] ?? "", navDate, nav });
  }
  return rows;
}

/** The pension fund managers in the file, by name. */
export function npsPfms(rows: readonly NpsNavRow[]): NpsPfm[] {
  const byId = new Map<string, string>();
  for (const row of rows) if (!byId.has(row.pfmId)) byId.set(row.pfmId, row.pfmName);
  return [...byId.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

const PLAIN = /SCHEME\s+([ECGA])\s*-\s*TIER\s+(II|I)(?:\s+POP)?\s*$/i;
const VARIANT = /\b(GS|DIRECT|GOVT|TAX SAVER|APY|VATSALYA|CORPORATE|LITE)\b/i;

/**
 * The PFM's ordinary scheme code per asset class for one tier — not the Direct,
 * GS, government or other variants. A class the PFM does not offer (Scheme A in
 * Tier II) is simply absent.
 */
export function resolveNpsSchemeCodes(rows: readonly NpsNavRow[], pfmId: string, tier: NpsTierCode): Map<NpsScheme, string> {
  const wanted = tier === "TIER_II" ? "II" : "I";
  const codes = new Map<NpsScheme, { code: string; trustPrefixed: boolean }>();
  for (const row of rows) {
    if (row.pfmId !== pfmId || VARIANT.test(row.schemeName)) continue;
    const match = PLAIN.exec(row.schemeName);
    if (!match || match[2].toUpperCase() !== wanted) continue;
    const scheme = match[1].toUpperCase() as NpsScheme;
    const trustPrefixed = /^NPS TRUST/i.test(row.schemeName);
    const current = codes.get(scheme);
    // Prefer the name without the "NPS TRUST A/C" prefix when both exist.
    if (!current || (current.trustPrefixed && !trustPrefixed)) codes.set(scheme, { code: row.schemeId, trustPrefixed });
  }
  return new Map([...codes.entries()].map(([scheme, value]) => [scheme, value.code]));
}

/** NAV by scheme id, for valuing holdings. */
export function navsById(rows: readonly NpsNavRow[]): Map<string, NpsNavRow> {
  return new Map(rows.map((row) => [row.schemeId, row]));
}

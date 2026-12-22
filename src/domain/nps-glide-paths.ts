/**
 * NPS Auto Choice / Life Cycle glide paths, as versioned data.
 *
 * VERIFIED 2026-12-22 against PFRDA Circular PFRDA/2025/16/Reg-PF/02 (17 Oct 2025),
 * Annexure II (nps-projection.md "Research verification"). Cross-check: PIB release
 * 28 Oct 2025 gives age-47 equity LC75 29, LC50 26, BLC 46, LC25 13.
 * Names per the circular: LC25 "Low (5E/55Y)", LC50 "Moderate (10E/55Y)",
 * LC75 "High (15E/55Y)", BLC "Life Cycle - Aggressive (35E/55Y)".
 * Ages ≤ 35 use the age-35 row; holding the age-55 row after 55 is an ASSUMPTION
 * (the charts stop at 55). A correction is a data edit to `GLIDE_PATHS_V2`.
 *
 * Shape: anchor points by age (allocation re-set on each birthday). Between anchors
 * each share moves linearly per whole year (every verified step is a whole percent,
 * so interpolation is exact). Shares are basis points; A = 0.
 */

export type GlideChoice = "AUTO_LC75" | "AUTO_LC50" | "AUTO_LC25" | "BLC";

export interface GlideAnchor {
  readonly age: number;
  /** Basis points; E + C + G = 10000. */
  readonly E: number;
  readonly C: number;
  readonly G: number;
}

export interface GlidePathTable {
  readonly version: string;
  readonly sourceNote: string;
  readonly sourceUrl: string | null;
  /** False until checked against the primary PFRDA text. */
  readonly verified: boolean;
  readonly verifiedOn: string | null;
  readonly anchors: readonly GlideAnchor[];
}

/* ═══ Swap point: verified tables (2026-12-22). ═══ */
const SRC = { version: "v2-PFRDA-2025-16", sourceNote: "PFRDA Circular PFRDA/2025/16/Reg-PF/02 (17 Oct 2025), Annexure II", sourceUrl: "https://npstrust.org.in/sites/default/files/circulars-documents/Circular-1.pdf", verified: true, verifiedOn: "2026-12-22" } as const;
export const GLIDE_PATHS_V2: Readonly<Record<GlideChoice, GlidePathTable>> = Object.freeze({
  AUTO_LC75: { ...SRC, anchors: [
    { age: 35, E: 7500, C: 1000, G: 1500 },
    { age: 45, E: 3500, C: 2000, G: 4500 },
    { age: 50, E: 2000, C: 2000, G: 6000 },
    { age: 55, E: 1500, C: 1000, G: 7500 },
  ] },
  AUTO_LC50: { ...SRC, anchors: [
    { age: 35, E: 5000, C: 3000, G: 2000 },
    { age: 55, E: 1000, C: 1000, G: 8000 },
  ] },
  AUTO_LC25: { ...SRC, anchors: [
    { age: 35, E: 2500, C: 4500, G: 3000 },
    { age: 55, E: 500, C: 500, G: 9000 },
  ] },
  BLC: { ...SRC, anchors: [
    { age: 45, E: 5000, C: 3000, G: 2000 },
    { age: 50, E: 4000, C: 2000, G: 4000 },
    { age: 55, E: 3500, C: 1000, G: 5500 },
  ] },
});
/* ═══ end swap point ═══ */

export const GLIDE_PATHS: Readonly<Record<GlideChoice, GlidePathTable>> = GLIDE_PATHS_V2;

/**
 * E/C/G at a whole age. Integer interpolation; any rounding remainder lands on G
 * so the three always sum to 10000.
 */
export function glideAllocationAt(table: GlidePathTable, age: number): { E: number; C: number; G: number; A: 0 } {
  const anchors = table.anchors;
  const first = anchors[0];
  const last = anchors[anchors.length - 1];
  if (age <= first.age) return { E: first.E, C: first.C, G: first.G, A: 0 };
  if (age >= last.age) return { E: last.E, C: last.C, G: last.G, A: 0 };
  for (let i = 0; i < anchors.length - 1; i++) {
    const a = anchors[i];
    const b = anchors[i + 1];
    if (age >= a.age && age <= b.age) {
      const span = b.age - a.age;
      const step = age - a.age;
      const E = a.E + Math.trunc(((b.E - a.E) * step) / span);
      const C = a.C + Math.trunc(((b.C - a.C) * step) / span);
      return { E, C, G: 10000 - E - C, A: 0 };
    }
  }
  return { E: last.E, C: last.C, G: last.G, A: 0 };
}

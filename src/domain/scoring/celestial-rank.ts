/**
 * Celestial ranks — a display layer over the health tiers (celestial-tiers.md, MEMORY P12).
 *
 * Not a new score and not ELO (MEMORY P4): the rating is the composite rescaled to
 * 0–2100, so it moves only when the composite moves. The three bands ARE the three
 * tiers (Ignite = LOWER, Radiant = MIDDLE, Celestial = UPPER), so the sourced 40/80
 * floors, the ceilings and the demotion margin decide the band exactly as before.
 *
 * Each band splits into three even ranks. Those sub-cuts have no published source:
 * they are OWNER_SET (owner, 2026-12-27, "go with the defaults").
 *
 * The Celestial ranks also need time held at the top tier (2 / 3 / 5 years),
 * counted cumulatively from tier history, so one bad month never resets it
 * (PRODUCT-REQUIREMENT §8: no breakable streaks). Until a record is met the rank
 * shown is the highest one whose record is met.
 */

import { CalendarDate } from "@/core/time";
import { Ratio } from "@/core/units";
import { threshold, type Threshold } from "./provenance";
import type { TierRecord } from "./tier-history";
import { TIER_FLOOR, type Tier, type TierResult } from "./tiers";

export const RATING_SCALE = 2100;

export type RankId = "SPARK" | "FLARE" | "COMET" | "NOVA" | "PULSAR" | "QUASAR" | "NEBULA" | "ZENITH" | "SINGULARITY";

export interface Rank {
  readonly id: RankId;
  readonly name: string;
  readonly band: Tier;
  /** Composite score at which the rank begins. */
  readonly floor: Ratio;
  /** Years at the top tier needed, 0 when none. */
  readonly recordYears: number;
  readonly color: string;
  /** 24-grid SVG path, 1.5px stroke. */
  readonly icon: string;
}

const circle = (cx: number, cy: number, r: number) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
const third = (lo: number, hi: number, k: number) => Ratio(Math.round((lo + ((hi - lo) * k) / 3) * 2100) / 2100);
const L = TIER_FLOOR.LOWER, M = TIER_FLOOR.MIDDLE, U = TIER_FLOOR.UPPER;

export const BAND_NAME: Readonly<Record<Tier, string>> = Object.freeze({ LOWER: "Ignite", MIDDLE: "Radiant", UPPER: "Celestial" });

export const RANKS: readonly Rank[] = Object.freeze([
  { id: "SPARK", name: "Spark", band: "LOWER", floor: third(L, M, 0), recordYears: 0, color: "rgba(255,255,255,.45)", icon: "M12 4L13.5 10.5L20 12L13.5 13.5L12 20L10.5 13.5L4 12L10.5 10.5Z" },
  { id: "FLARE", name: "Flare", band: "LOWER", floor: third(L, M, 1), recordYears: 0, color: "rgba(255,255,255,.6)", icon: "M12 7L13 11L17 12L13 13L12 17L11 13L7 12L11 11Z M12 2V4 M12 20V22 M2 12H4 M20 12H22" },
  { id: "COMET", name: "Comet", band: "LOWER", floor: third(L, M, 2), recordYears: 0, color: "rgba(255,255,255,.78)", icon: `${circle(16, 8, 3)} M13.5 10.5L4 20 M12 8L6 14 M16 12L10 18` },
  { id: "NOVA", name: "Nova", band: "MIDDLE", floor: third(M, U, 0), recordYears: 0, color: "#e6e8eb", icon: `${circle(12, 12, 2.5)} M12 2V6 M12 18V22 M2 12H6 M18 12H22 M5 5L7.5 7.5 M16.5 16.5L19 19 M19 5L16.5 7.5 M7.5 16.5L5 19` },
  { id: "PULSAR", name: "Pulsar", band: "MIDDLE", floor: third(M, U, 1), recordYears: 0, color: "#cfd5dc", icon: `${circle(12, 12, 6)} ${circle(12, 12, 1.5)} M12 1.5V5 M12 19V22.5` },
  { id: "QUASAR", name: "Quasar", band: "MIDDLE", floor: third(M, U, 2), recordYears: 0, color: "#b8c4d0", icon: `M2 12a10 3.5 0 1 0 20 0a10 3.5 0 1 0 -20 0 ${circle(12, 12, 2.5)} M12 2V8 M12 16V22` },
  { id: "NEBULA", name: "Nebula", band: "UPPER", floor: third(U, 1, 0), recordYears: 2, color: "#d9c08f", icon: "M3 15c2-6 9-8 13-4 M6 19c3-3 9-3 12-7 M9 7c3-2 8-1 11 2" },
  { id: "ZENITH", name: "Zenith", band: "UPPER", floor: third(U, 1, 1), recordYears: 3, color: "#e8c36a", icon: "M3 21a9 9 0 0 1 18 0 M12 3L12.9 6.1L16 7L12.9 7.9L12 11L11.1 7.9L8 7L11.1 6.1Z" },
  { id: "SINGULARITY", name: "Singularity", band: "UPPER", floor: third(U, 1, 2), recordYears: 5, color: "#f3d98b", icon: `${circle(12, 12, 10)} ${circle(12, 12, 6.5)} ${circle(12, 12, 3)} ${circle(12, 12, 0.6)}` },
].map((r) => Object.freeze(r as Rank)));

export const RANK_CUTS_SOURCE: Threshold<string> = threshold("Each band split into three even ranks; Celestial records 2 / 3 / 5 years", {
  kind: "OWNER_SET",
  decision: "Celestial ranks: even thirds within each tier band, rating = composite × 2100, records 2/3/5 years at the top tier (owner, 2026-12-27)",
  confirmed: true,
});

export const DAYS_PER_YEAR = 365;

export const rating = (score: Ratio): number => Math.round(score * RATING_SCALE);

/**
 * Days spent at the top tier, from tier history up to `today`. A record holds until
 * the next record; the latest holds until today. Only the tier shown counts.
 */
export function daysAtUpper(records: readonly TierRecord[], today: CalendarDate): number {
  const sorted = [...records].sort((a, b) => a.on.compareTo(b.on));
  let days = 0;
  sorted.forEach((record, i) => {
    if (record.tier !== "UPPER") return;
    const end = i + 1 < sorted.length ? sorted[i + 1].on : today;
    days += Math.max(0, record.on.daysUntil(end));
  });
  return days;
}

export interface RankInput {
  readonly score: Ratio;
  readonly tier: TierResult;
  /** Cumulative days at the top tier (see `daysAtUpper`). */
  readonly daysAtUpper: number;
  readonly provisional: boolean;
}

export interface RankResult {
  readonly rank: Rank;
  readonly index: number;
  readonly rating: number;
  readonly bandName: string;
  /** The next rank, or null at Singularity. */
  readonly next: Rank | null;
  /** Rating points to the next rank's floor; 0 when only the record is missing; null when blocked or at the top. */
  readonly pointsToNext: number | null;
  /** Days at the top tier, and days the next rank needs (null when it needs none). */
  readonly recordDays: number;
  readonly recordNeededDays: number | null;
  /** Why the next rank is out of reach (a ceiling), else null. */
  readonly blocked: string | null;
  /** The score earned a higher rank than the record allows. */
  readonly heldByRecord: boolean;
  readonly provisional: boolean;
}

export function celestialRank(input: RankInput): RankResult {
  const { score, tier } = input;
  const inBand = RANKS.map((r, i) => ({ r, i })).filter((x) => x.r.band === tier.tier);
  // Band follows the tier shown. Held by margin (score below the floor) → lowest rank; capped (score above) → highest.
  // Compared on the shown rating, so the rank and "points to next" always agree (QA risk 1).
  let pick = [...inBand].reverse().find((x) => rating(score) >= Math.round(x.r.floor * RATING_SCALE)) ?? inBand[0];
  let heldByRecord = false;
  while (pick.r.recordYears * DAYS_PER_YEAR > input.daysAtUpper) {
    heldByRecord = true;
    pick = { r: RANKS[pick.i - 1], i: pick.i - 1 };
  }
  const next = RANKS[pick.i + 1] ?? null;
  const blocked = next !== null && next.band !== pick.r.band && tier.ceilings.length > 0 && tier.tier !== "UPPER" && tier.toNext === null
    ? tier.ceilings.map((c) => c.reason).join(" ")
    : null;
  const needed = next !== null && next.recordYears > 0 ? next.recordYears * DAYS_PER_YEAR : null;
  return Object.freeze({
    rank: pick.r,
    index: pick.i,
    rating: rating(score),
    bandName: BAND_NAME[pick.r.band],
    next,
    pointsToNext: next === null || blocked !== null ? null : Math.max(0, Math.round(next.floor * RATING_SCALE) - rating(score)),
    recordDays: input.daysAtUpper,
    recordNeededDays: needed,
    blocked,
    heldByRecord,
    provisional: input.provisional,
  });
}

/** "3 yr 11 mo" from a day count. */
export function yearsMonths(days: number): string {
  const months = Math.floor(days / 30.4375);
  const y = Math.floor(months / 12), m = months % 12;
  if (y === 0) return `${m} mo`;
  return m === 0 ? `${y} yr` : `${y} yr ${m} mo`;
}

export type Growth =
  | { readonly state: "measured"; readonly pct: number; readonly logRatio: number; readonly since: CalendarDate }
  | { readonly state: "refused"; readonly reason: string };

/**
 * Growth against the owner's own past (MEMORY P4: log-ratio for progression).
 * Shown beside the rank, never blended into it.
 */
export function worthGrowth(now: number, then: number | null, since: CalendarDate): Growth {
  if (then === null) return { state: "refused", reason: `No Total worth on ${since.toISO()} to compare with.` };
  if (!(then > 0) || !(now > 0)) return { state: "refused", reason: "Growth is not measured while worth is zero or negative." };
  const logRatio = Math.log(now / then);
  return { state: "measured", pct: Math.expm1(logRatio) * 100, logRatio, since };
}

/**
 * Access tier — a display-only affluence/access axis (MEMORY P8b; plan:
 * `_architecture/requirements/access-tier.md`).
 *
 * Pure. No I/O, no clock: `today` is passed in for the caller's record only.
 * The signal is the single highest catalog tier among eligible primary cards —
 * never a count or a sum, so adding lower-tier cards never raises it.
 *
 * Never blended into the composite, a pillar, tier ceilings or tier history.
 * Never an income, never a percentile: P4/P6 still refuse those.
 */
import type { CalendarDate } from "@/core/time";

export type AccessTierLevel = "ENTRY" | "MID" | "PREMIUM" | "SUPER_PREMIUM" | "INVITE_ONLY";

/** Ordered low → high. The index is the rank. */
export const ACCESS_TIERS: readonly AccessTierLevel[] = Object.freeze(["ENTRY", "MID", "PREMIUM", "SUPER_PREMIUM", "INVITE_ONLY"]);

export const ACCESS_TIER_LABEL: Readonly<Record<AccessTierLevel, string>> = Object.freeze({
  ENTRY: "Entry",
  MID: "Mid",
  PREMIUM: "Premium",
  SUPER_PREMIUM: "Super-premium",
  INVITE_ONLY: "Invite-only",
});

/** Explicit map from catalog tier strings. Anything absent is unknown — nothing is guessed. */
const CATALOG_TIER: ReadonlyMap<string, AccessTierLevel> = new Map([
  ["entry", "ENTRY"],
  ["mid", "MID"],
  ["premium", "PREMIUM"],
  ["super-premium", "SUPER_PREMIUM"],
  ["invite-only", "INVITE_ONLY"],
]);

export function normaliseCatalogTier(raw: string | null): AccessTierLevel | null {
  if (raw === null) return null;
  return CATALOG_TIER.get(raw.trim().toLowerCase()) ?? null;
}

export const INACTIVE_MONTHS = 12;
export const ACCESS_TIER_NOTE = "Access tier reflects credit access, not financial health";

export interface AccessCard {
  readonly accountId: string;
  readonly name: string;
  readonly isClosed: boolean;
  /** null: the account model does not record add-on status; the rule is then skipped. */
  readonly isAddOn: boolean | null;
  /** Any posting in the last {@link INACTIVE_MONTHS} months; null when not determinable (rule skipped). */
  readonly activeWithinWindow: boolean | null;
  /** The catalog product the owner linked, or null when none is linked. */
  readonly catalog: {
    readonly name: string;
    readonly tier: string | null;
    readonly annualFeeInr: number | null;
  } | null;
}

export interface AccessExclusion {
  readonly accountId: string;
  readonly name: string;
  readonly reason: string;
}

export interface AccessBasis {
  readonly accountId: string;
  readonly name: string;
  readonly productName: string;
  readonly catalogTier: AccessTierLevel;
  readonly lifetimeFree: boolean;
}

export type AccessTier =
  | {
      readonly tier: AccessTierLevel;
      readonly basisCard: AccessBasis;
      readonly reasons: readonly string[];
      readonly excluded: readonly AccessExclusion[];
    }
  | { readonly tier: null; readonly reason: string; readonly excluded: readonly AccessExclusion[] };

const rank = (level: AccessTierLevel): number => ACCESS_TIERS.indexOf(level);
const lower = (level: AccessTierLevel): AccessTierLevel => ACCESS_TIERS[Math.max(0, rank(level) - 1)];

function exclusionReason(card: AccessCard): string | null {
  if (card.isClosed) return "closed card";
  if (card.isAddOn === true) return "add-on card";
  if (card.activeWithinWindow === false) return `no activity in ${INACTIVE_MONTHS} months`;
  if (!card.catalog) return "not matched to a catalog card";
  if (normaliseCatalogTier(card.catalog.tier) === null) return "tier not known";
  return null;
}

export function accessTier(cards: readonly AccessCard[], today: CalendarDate): AccessTier {
  void today; // kept in the signature for future windows; activity is resolved by the caller.
  const excluded: AccessExclusion[] = [];
  let best: { level: AccessTierLevel; basis: AccessBasis } | null = null;
  for (const card of cards) {
    const reason = exclusionReason(card);
    if (reason !== null || !card.catalog) {
      excluded.push({ accountId: card.accountId, name: card.name, reason: reason ?? "not matched to a catalog card" });
      continue;
    }
    const catalogTier = normaliseCatalogTier(card.catalog.tier)!;
    const lifetimeFree = card.catalog.annualFeeInr === 0;
    const level = lifetimeFree ? lower(catalogTier) : catalogTier;
    if (best === null || rank(level) > rank(best.level)) {
      best = { level, basis: { accountId: card.accountId, name: card.name, productName: card.catalog.name, catalogTier, lifetimeFree } };
    }
  }
  if (best === null) {
    return Object.freeze({ tier: null, reason: cards.length === 0 ? "No open credit cards" : "No eligible primary card with a known catalog tier", excluded: Object.freeze(excluded) });
  }
  const reasons = [`Highest eligible card: ${best.basis.name} (${best.basis.productName}), catalog tier ${ACCESS_TIER_LABEL[best.basis.catalogTier]}`];
  if (best.basis.lifetimeFree && best.basis.catalogTier !== best.level) reasons.push(`Lifetime-free variant: counted one tier lower, as ${ACCESS_TIER_LABEL[best.level]}`);
  if (best.basis.lifetimeFree && best.basis.catalogTier === best.level) reasons.push("Lifetime-free variant: already at the lowest tier");
  return Object.freeze({ tier: best.level, basisCard: Object.freeze(best.basis), reasons: Object.freeze(reasons), excluded: Object.freeze(excluded) });
}

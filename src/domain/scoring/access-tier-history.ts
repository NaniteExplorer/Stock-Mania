/**
 * Lifetime access-tier history (access-tier-history.md step 3; MEMORY P8b, P8c).
 *
 * Pure. Card lifecycle events (owner assertions, class B) are folded into the existing
 * `accessTier()` input at every change point — the rule is reused, never forked — and
 * adjacent equal answers are merged into step intervals. Nothing here is stored (D1).
 *
 * - Point-in-time catalog by default: each change point is judged by the catalog edition
 *   in force then (D2). "current" mode is a comparison view only.
 * - Inactivity: a manual MARKED_INACTIVE event wins; otherwise the automatic
 *   {@link INACTIVE_MONTHS}-month no-posting rule (P8c-4).
 * - Uncertainty is data confidence (EXACT > MONTH > INFERRED > ASSUMED), never a σ or
 *   a smoothed rating (D3). Peak lifetime never decays (P8c-1).
 *
 * Display-only. Never imported by Health, the composite, pillars, tier ceilings or
 * tier_history (tests/access-tier-isolation.spec.ts). No income, no percentile.
 */
import { CalendarDate } from "@/core/time";
import type { CatalogAt } from "@/domain/card-catalog-editions";
import {
  ACCESS_TIERS,
  accessTier,
  INACTIVE_MONTHS,
  normaliseCatalogTier,
  type AccessBasis,
  type AccessCard,
  type AccessExclusion,
  type AccessTierLevel,
} from "./access-tier";

export const ACCESS_TIER_RULES_VERSION = "at-2";

export type Precision = "EXACT" | "MONTH" | "INFERRED" | "ASSUMED";
export const PRECISIONS: readonly Precision[] = Object.freeze(["ASSUMED", "INFERRED", "MONTH", "EXACT"]);
const precisionRank = (p: Precision): number => PRECISIONS.indexOf(p);
export const lowestPrecision = (values: readonly Precision[]): Precision =>
  values.reduce<Precision>((low, p) => (precisionRank(p) < precisionRank(low) ? p : low), "EXACT");

export type CardLifecycleKind = "OPENED" | "PRODUCT_CHANGED" | "CLOSED" | "MARKED_INACTIVE" | "REACTIVATED" | "ADDON_SET";
export type CardLifecycleSource = "OWNER" | "BACKFILL" | "WALLET_IMPORT";

export interface CardLifecycleEvent {
  readonly id: string;
  readonly accountId: string;
  readonly kind: CardLifecycleKind;
  readonly effectiveOn: CalendarDate;
  readonly precision: Precision;
  /** Required for OPENED / PRODUCT_CHANGED. */
  readonly productId: string | null;
  /** For OPENED / ADDON_SET; null = not stated. */
  readonly isAddOn: boolean | null;
  /** A tombstoned event is ignored wherever it appears. */
  readonly deleted?: boolean;
}

export interface ActivityMonth {
  readonly accountId: string;
  /** YYYY-MM */
  readonly month: string;
  readonly postings: number;
  /** False when Kosh holds no statement/import for that month (absence proves nothing). */
  readonly covered: boolean;
}

export interface TierInterval {
  readonly from: CalendarDate;
  /** Exclusive end; null = still current. */
  readonly to: CalendarDate | null;
  readonly tier: AccessTierLevel | null;
  readonly basis: AccessBasis | null;
  readonly confidence: Precision;
  readonly catalogVersion: string;
  readonly rulesVersion: string;
  readonly excluded: readonly AccessExclusion[];
  /** Live events dated inside [from, to). */
  readonly changeEventIds: readonly string[];
}

export type CatalogMode = "point-in-time" | "current";

export interface TimelineOptions {
  readonly catalogMode?: CatalogMode;
  /** Display names per account; the account id is used when absent. */
  readonly names?: ReadonlyMap<string, string>;
}

const KIND_ORDER: readonly CardLifecycleKind[] = ["OPENED", "PRODUCT_CHANGED", "ADDON_SET", "MARKED_INACTIVE", "REACTIVATED", "CLOSED"];

/** Live, de-duplicated (by id), deterministically ordered events. */
export function liveEvents(events: readonly CardLifecycleEvent[]): CardLifecycleEvent[] {
  const deleted = new Set(events.filter((e) => e.deleted).map((e) => e.id));
  const byId = new Map<string, CardLifecycleEvent>();
  for (const e of events) if (!deleted.has(e.id) && !byId.has(e.id)) byId.set(e.id, e);
  return [...byId.values()].sort(
    (a, b) =>
      a.effectiveOn.compareTo(b.effectiveOn) ||
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

interface CardState {
  readonly accountId: string;
  readonly openedOn: CalendarDate;
  readonly productId: string;
  readonly isAddOn: boolean | null;
  readonly closed: boolean;
  readonly manualInactive: boolean;
  readonly confidences: Precision[];
}

function foldAt(sorted: readonly CardLifecycleEvent[], on: CalendarDate): CardState[] {
  const states = new Map<string, { -readonly [K in keyof CardState]: CardState[K] }>();
  for (const e of sorted) {
    if (e.effectiveOn.isAfter(on)) break;
    const s = states.get(e.accountId);
    if (!s) {
      // A card exists from its first product-bearing event.
      if ((e.kind === "OPENED" || e.kind === "PRODUCT_CHANGED") && e.productId) {
        states.set(e.accountId, { accountId: e.accountId, openedOn: e.effectiveOn, productId: e.productId, isAddOn: e.isAddOn, closed: false, manualInactive: false, confidences: [e.precision, e.precision] });
      }
      continue;
    }
    switch (e.kind) {
      case "OPENED":
      case "PRODUCT_CHANGED":
        if (e.productId) s.productId = e.productId;
        if (e.isAddOn !== null) s.isAddOn = e.isAddOn;
        s.confidences[1] = e.precision; // [0] = existence, [1] = current product
        break;
      case "ADDON_SET":
        s.isAddOn = e.isAddOn;
        s.confidences.push(e.precision);
        break;
      case "MARKED_INACTIVE":
        s.manualInactive = true;
        s.confidences.push(e.precision);
        break;
      case "REACTIVATED":
        s.manualInactive = false;
        break;
      case "CLOSED":
        s.closed = true;
        s.confidences.push(e.precision);
        break;
    }
  }
  return [...states.values()];
}

/** Automatic rule: true / false / null (cannot tell), plus the confidence of that answer. */
function activityAt(accountId: string, openedOn: CalendarDate, on: CalendarDate, activity: ReadonlyMap<string, ActivityMonth>): { active: boolean | null; confidence: Precision } {
  // Month granularity, rounded towards "still active": the window is the current month
  // plus the {@link INACTIVE_MONTHS} before it, so a card flips the month after its last
  // posting month turns a year old (≈ last posting + 12 months, like the live read-out).
  const windowStart = on.startOfMonth().plusMonths(-INACTIVE_MONTHS);
  let allCovered = true;
  for (let m = windowStart; m.isOnOrBefore(on); m = m.plusMonths(1)) {
    const row = activity.get(`${accountId}|${m.toMonthKey()}`);
    if (row && row.postings > 0) return { active: true, confidence: "EXACT" };
    if (!row || !row.covered) allCovered = false;
  }
  // A card younger than the window is never excluded for inactivity.
  if (openedOn.isAfter(windowStart)) return { active: true, confidence: allCovered ? "EXACT" : "ASSUMED" };
  return allCovered ? { active: false, confidence: "EXACT" } : { active: null, confidence: "ASSUMED" };
}

function indexActivity(activity: readonly ActivityMonth[]): Map<string, ActivityMonth> {
  const map = new Map<string, ActivityMonth>();
  for (const row of activity) {
    const key = `${row.accountId}|${row.month}`;
    const prev = map.get(key);
    map.set(key, prev ? { ...row, postings: Math.max(prev.postings, row.postings), covered: prev.covered || row.covered } : row);
  }
  return map;
}

interface StatesAt {
  readonly cards: AccessCard[];
  /** Lowest confidence of each card's inputs (existence, product, close, activity). */
  readonly perCard: ReadonlyMap<string, Precision>;
  readonly catalogAssumed: boolean;
}

function statesAt(
  sorted: readonly CardLifecycleEvent[],
  activity: ReadonlyMap<string, ActivityMonth>,
  edition: ReturnType<CatalogAt>,
  on: CalendarDate,
  names: ReadonlyMap<string, string>,
): StatesAt {
  const perCard = new Map<string, Precision>();
  const cards = foldAt(sorted, on)
    .sort((a, b) => (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0))
    .map((s): AccessCard => {
      const confidences: Precision[] = [...s.confidences];
      let active: boolean | null;
      if (s.manualInactive) active = false;
      else if (s.closed) active = null; // closed already excludes; activity is irrelevant
      else {
        const auto = activityAt(s.accountId, s.openedOn, on, activity);
        active = auto.active;
        confidences.push(auto.confidence);
      }
      perCard.set(s.accountId, lowestPrecision(confidences));
      const product = edition.product(s.productId);
      return {
        accountId: s.accountId,
        name: names.get(s.accountId) ?? s.accountId,
        isClosed: s.closed,
        isAddOn: s.isAddOn,
        activeWithinWindow: active,
        catalog: product ? { name: product.name, tier: product.tier, annualFeeInr: product.annualFeeInr } : null,
      };
    });
  return { cards, perCard, catalogAssumed: edition.assumed };
}

/**
 * An interval is as certain as the inputs that decide it: the basis card, plus every card
 * whose catalog tier could have tied or outranked it had it been eligible (its exclusion is
 * then load-bearing), plus the catalog edition. With no tier, every card decides it.
 * An unconfirmed lower card therefore does not hatch a confirmed higher one.
 */
function intervalConfidence(states: StatesAt, tier: AccessTierLevel | null, basisId: string | null): Precision {
  const inputs: Precision[] = states.catalogAssumed ? ["ASSUMED"] : [];
  for (const card of states.cards) {
    const raw = normaliseCatalogTier(card.catalog?.tier ?? null);
    const decides = tier === null || card.accountId === basisId || raw === null || ACCESS_TIERS.indexOf(raw) >= ACCESS_TIERS.indexOf(tier);
    if (decides) inputs.push(states.perCard.get(card.accountId) ?? "ASSUMED");
  }
  return lowestPrecision(inputs);
}

/** Folds events into the existing `accessTier()` input for one day. */
export function cardStatesAt(
  events: readonly CardLifecycleEvent[],
  activity: readonly ActivityMonth[],
  catalogAt: CatalogAt,
  on: CalendarDate,
  opts: TimelineOptions = {},
): AccessCard[] {
  const edition = opts.catalogMode === "current" ? catalogAt(CalendarDate.parse(catalogAt.latest)) : catalogAt(on);
  return statesAt(liveEvents(events), indexActivity(activity), edition, on, opts.names ?? new Map()).cards;
}

const sameExcluded = (a: readonly AccessExclusion[], b: readonly AccessExclusion[]) =>
  a.length === b.length && a.every((x, i) => x.accountId === b[i].accountId && x.reason === b[i].reason);

/**
 * Step intervals of the access tier from the first card event through `until`.
 * Deterministic: event order, duplicate ids and tombstoned copies do not change it.
 */
export function accessTierTimeline(
  events: readonly CardLifecycleEvent[],
  activity: readonly ActivityMonth[],
  catalogAt: CatalogAt,
  until: CalendarDate,
  opts: TimelineOptions = {},
): TierInterval[] {
  const sorted = liveEvents(events).filter((e) => e.effectiveOn.isOnOrBefore(until));
  if (sorted.length === 0) return [];
  const start = sorted[0].effectiveOn;
  const byMonth = indexActivity(activity);
  const names = opts.names ?? new Map<string, string>();
  const current = opts.catalogMode === "current" ? catalogAt(CalendarDate.parse(catalogAt.latest)) : null;

  // Change points: event dates, every month start (inactivity flips), edition dates.
  const points = new Map<string, CalendarDate>();
  const add = (d: CalendarDate) => { if (d.isOnOrAfter(start) && d.isOnOrBefore(until)) points.set(d.toISO(), d); };
  for (const e of sorted) add(e.effectiveOn);
  for (let m = start.startOfMonth().plusMonths(1); m.isOnOrBefore(until); m = m.plusMonths(1)) add(m);
  if (!current) for (const s of catalogAt.starts) add(s);
  const ordered = [...points.values()].sort((a, b) => a.compareTo(b));

  type Draft = Omit<TierInterval, "to" | "changeEventIds">;
  const drafts: Draft[] = [];
  for (const point of ordered) {
    const edition = current ?? catalogAt(point);
    const states = statesAt(sorted, byMonth, edition, point, names);
    const answer = accessTier(states.cards, point);
    const confidence = intervalConfidence(states, answer.tier, answer.tier === null ? null : answer.basisCard.accountId);
    const draft: Draft = {
      from: point,
      tier: answer.tier,
      basis: answer.tier === null ? null : answer.basisCard,
      confidence,
      catalogVersion: edition.version,
      rulesVersion: ACCESS_TIER_RULES_VERSION,
      excluded: answer.excluded,
    };
    const prev = drafts[drafts.length - 1];
    if (
      prev &&
      prev.tier === draft.tier &&
      prev.basis?.accountId === draft.basis?.accountId &&
      prev.basis?.productName === draft.basis?.productName &&
      prev.confidence === draft.confidence &&
      prev.catalogVersion === draft.catalogVersion &&
      sameExcluded(prev.excluded, draft.excluded)
    ) continue;
    drafts.push(draft);
  }

  return drafts.map((d, i): TierInterval => {
    const to = drafts[i + 1]?.from ?? null;
    const changeEventIds = sorted.filter((e) => e.effectiveOn.isOnOrAfter(d.from) && (to === null || e.effectiveOn.isBefore(to))).map((e) => e.id);
    return Object.freeze({ ...d, to, excluded: Object.freeze([...d.excluded]), changeEventIds: Object.freeze(changeEventIds) });
  });
}

const tierRank = (t: AccessTierLevel) => ACCESS_TIERS.indexOf(t);

/** Highest tier ever held at `minConfidence` or better, and when it was first reached. Never decays. */
export function peakLifetime(intervals: readonly TierInterval[], minConfidence: Precision = "MONTH"): { tier: AccessTierLevel; since: CalendarDate } | null {
  let best: { tier: AccessTierLevel; since: CalendarDate } | null = null;
  for (const i of intervals) {
    if (i.tier === null || precisionRank(i.confidence) < precisionRank(minConfidence)) continue;
    if (best === null || tierRank(i.tier) > tierRank(best.tier)) best = { tier: i.tier, since: i.from };
  }
  return best;
}

const DAYS_PER_MONTH = 30.436875;

/** Months (one decimal) spent at each tier through `until`. Display-only. */
export function timeAtTier(intervals: readonly TierInterval[], until: CalendarDate): Record<AccessTierLevel, number> {
  const days: Record<AccessTierLevel, number> = { ENTRY: 0, MID: 0, PREMIUM: 0, SUPER_PREMIUM: 0, INVITE_ONLY: 0 };
  for (const i of intervals) {
    if (i.tier === null || i.from.isAfter(until)) continue;
    const end = i.to === null || i.to.isAfter(until) ? until : i.to;
    days[i.tier] += Math.max(0, i.from.daysUntil(end));
  }
  const out = { ...days };
  for (const t of ACCESS_TIERS) out[t] = Math.round((days[t] / DAYS_PER_MONTH) * 10) / 10;
  return out;
}

/* ═══ Backfill (proposes; the owner confirms — never auto-EXACT, P8c-2) ═══ */

export interface BackfillAccount {
  readonly accountId: string;
  readonly name: string;
  readonly isClosed: boolean;
  /** Mapped from a Wallet import: its statements start at the import. */
  readonly walletImported: boolean;
  readonly firstPosting: CalendarDate | null;
  readonly lastPosting: CalendarDate | null;
  /** The product linked today (card_product_links), if any. */
  readonly currentProductId: string | null;
}

export interface ProposedEvent {
  /** Deterministic: `<accountId>:<kind>`. */
  readonly key: string;
  readonly accountId: string;
  readonly accountName: string;
  readonly kind: "OPENED" | "CLOSED";
  readonly effectiveOn: CalendarDate;
  readonly precision: Precision;
  readonly productId: string | null;
  /** True when no product is linked: the owner must pick one before accepting. */
  readonly needsProduct: boolean;
  readonly source: CardLifecycleSource;
  readonly reason: string;
}

/** Idempotent: never proposes an event kind an account already has (live). */
export function proposeBackfill(input: { accounts: readonly BackfillAccount[]; existing: readonly CardLifecycleEvent[] }): ProposedEvent[] {
  const live = liveEvents(input.existing);
  const has = (accountId: string, kinds: readonly CardLifecycleKind[]) => live.some((e) => e.accountId === accountId && kinds.includes(e.kind));
  const out: ProposedEvent[] = [];
  for (const a of [...input.accounts].sort((x, y) => (x.accountId < y.accountId ? -1 : 1))) {
    if (a.firstPosting && !has(a.accountId, ["OPENED", "PRODUCT_CHANGED"])) {
      const wallet = a.walletImported;
      out.push(Object.freeze({
        key: `${a.accountId}:OPENED`,
        accountId: a.accountId,
        accountName: a.name,
        kind: "OPENED" as const,
        effectiveOn: wallet ? a.firstPosting.startOfMonth() : a.firstPosting,
        // The product is only proven today; carrying it back is an assumption.
        precision: wallet ? "MONTH" as const : "ASSUMED" as const,
        productId: a.currentProductId,
        needsProduct: a.currentProductId === null,
        source: wallet ? "WALLET_IMPORT" as const : "BACKFILL" as const,
        reason: wallet
          ? "Earliest imported statement month; the card may be older"
          : "First posting Kosh holds (opened by this date); product taken from today's match",
      }));
    }
    if (a.isClosed && a.lastPosting && !has(a.accountId, ["CLOSED"])) {
      out.push(Object.freeze({
        key: `${a.accountId}:CLOSED`,
        accountId: a.accountId,
        accountName: a.name,
        kind: "CLOSED" as const,
        effectiveOn: a.lastPosting.plusDays(1),
        precision: "INFERRED" as const,
        productId: null,
        needsProduct: false,
        source: "BACKFILL" as const,
        reason: "Marked closed; the day after the last posting (closed by this date)",
      }));
    }
  }
  return out;
}

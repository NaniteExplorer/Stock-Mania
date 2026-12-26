/**
 * Lifetime access-tier history use cases (access-tier-history.md step 4/5; MEMORY P8b, P8c).
 *
 * Every use case is scoped to the session user: a foreign card or event id answers
 * NOT_FOUND, never "not yours". History is derived on read from class B lifecycle
 * events (D1); nothing derived is stored. Backfill proposes; the owner confirms (P8c-2).
 * `card_product_links` is kept equal to the latest live product event by the writer,
 * inside the same transaction as the event write (plan: one use case owns both writes).
 *
 * Display-only: never feeds Health, the composite, pillars, tier ceilings or tier_history.
 */
import { Err, NotFoundError, Ok, ValidationError, type AppError, type Result, type UserId } from "@/core/kernel";
import { CalendarDate } from "@/core/time";
import type { CatalogAt } from "@/domain/card-catalog-editions";
import { ACCESS_TIER_LABEL, ACCESS_TIER_NOTE, type AccessTierLevel } from "@/domain/scoring/access-tier";
import {
  ACCESS_TIER_RULES_VERSION,
  accessTierTimeline,
  peakLifetime,
  proposeBackfill,
  timeAtTier,
  type ActivityMonth,
  type CardLifecycleEvent,
  type CardLifecycleKind,
  type CardLifecycleSource,
  type CatalogMode,
  type Precision,
  type TierInterval,
} from "@/domain/scoring/access-tier-history";

/* ═══ Ports (implemented by src/infra/db/card-lifecycle.repo.ts) ═══ */

export interface CardLifecycleRecord extends CardLifecycleEvent {
  readonly source: CardLifecycleSource;
  readonly note: string | null;
}

export interface CardFacts {
  readonly accountId: string;
  readonly name: string;
  readonly isClosed: boolean;
  readonly walletImported: boolean;
  readonly firstPosting: CalendarDate | null;
  readonly lastPosting: CalendarDate | null;
  readonly currentProductId: string | null;
}

export interface CardLifecycleReader {
  /** Live (non-tombstoned) events of the user's cards. */
  events(userId: Pick<UserId, "value">): Promise<readonly CardLifecycleRecord[]>;
  /** The user's credit-card accounts (closed included, deleted excluded). */
  cards(userId: Pick<UserId, "value">): Promise<readonly CardFacts[]>;
  /** Posting counts per card per month (`YYYY-MM`), months with postings only. */
  postingMonths(userId: Pick<UserId, "value">): Promise<readonly { accountId: string; month: string; postings: number }[]>;
}

export interface NewLifecycleEvent {
  readonly accountId: string;
  readonly kind: CardLifecycleKind;
  readonly effectiveOn: CalendarDate;
  readonly precision: Precision;
  readonly productId: string | null;
  readonly isAddOn: boolean | null;
  readonly source: CardLifecycleSource;
  readonly note: string | null;
}

export interface LifecyclePatch {
  readonly effectiveOn?: CalendarDate;
  readonly precision?: Precision;
  readonly productId?: string | null;
  readonly isAddOn?: boolean | null;
  readonly note?: string | null;
}

/** Writers throw {@link CardLifecycleRefusal}-shaped errors; use cases map them. */
export interface CardLifecycleWriter {
  record(userId: Pick<UserId, "value">, event: NewLifecycleEvent): Promise<string>;
  update(userId: Pick<UserId, "value">, eventId: string, patch: LifecyclePatch): Promise<void>;
  tombstone(userId: Pick<UserId, "value">, eventId: string): Promise<void>;
  restore(userId: Pick<UserId, "value">, eventId: string): Promise<void>;
  /** All rows in one transaction and one request id (the undo unit, ARCH §10.2). */
  recordBatch(userId: Pick<UserId, "value">, events: readonly NewLifecycleEvent[]): Promise<{ batchId: string; ids: readonly string[] }>;
  /** Tombstones every live event a batch created. Returns how many. */
  undoBatch(userId: Pick<UserId, "value">, batchId: string): Promise<number>;
}

export type CardLifecycleRefusalCode = "NOT_FOUND" | "NOT_A_CARD" | "BEFORE_OPENED" | "DUPLICATE_OPEN" | "INVALID";
export interface CardLifecycleRefusal {
  readonly name: "CardLifecycleRefusedError";
  readonly code: CardLifecycleRefusalCode;
  readonly message: string;
}
const isRefusal = (e: unknown): e is CardLifecycleRefusal => e instanceof Error && e.name === "CardLifecycleRefusedError";

/** Current-catalog lookup, to refuse a product id that is not a catalog card. */
export type ProductExists = (productId: string) => boolean;

/* ═══ Serialisable shapes for the UI (dates are YYYY-MM-DD strings) ═══ */

export interface IntervalView {
  readonly from: string;
  /** Exclusive end; null = current. */
  readonly to: string | null;
  readonly tier: AccessTierLevel | null;
  readonly tierLabel: string | null;
  readonly basisAccountId: string | null;
  readonly basisCardName: string | null;
  readonly basisProductName: string | null;
  readonly lifetimeFree: boolean;
  readonly confidence: Precision;
  /** INFERRED / ASSUMED spans are drawn hatched and labelled "assumed". */
  readonly lowConfidence: boolean;
  readonly catalogVersion: string;
  readonly rulesVersion: string;
  readonly excluded: readonly { accountId: string; name: string; reason: string }[];
  readonly changeEventIds: readonly string[];
}

export interface LifecycleEventView {
  readonly id: string;
  readonly accountId: string;
  readonly accountName: string;
  readonly kind: CardLifecycleKind;
  readonly effectiveOn: string;
  readonly precision: Precision;
  readonly productId: string | null;
  readonly isAddOn: boolean | null;
  readonly source: CardLifecycleSource;
  readonly note: string | null;
}

export interface CardOptionView {
  readonly accountId: string;
  readonly name: string;
  readonly isClosed: boolean;
  readonly currentProductId: string | null;
  readonly hasOpened: boolean;
}

export interface AccessTierHistoryView {
  readonly asOf: string;
  readonly catalogMode: CatalogMode;
  readonly intervals: readonly IntervalView[];
  readonly current: IntervalView | null;
  /** Highest tier held at MONTH confidence or better; never decays (P8c-1). */
  readonly peak: { readonly tier: AccessTierLevel; readonly tierLabel: string; readonly since: string } | null;
  readonly monthsAtTier: Readonly<Record<AccessTierLevel, number>>;
  readonly events: readonly LifecycleEventView[];
  readonly cards: readonly CardOptionView[];
  readonly rulesVersion: string;
  readonly latestCatalogVersion: string;
  /** Count of backfill proposals waiting for review (0 = nothing to confirm). */
  readonly pendingProposals: number;
  readonly note: string;
}

export interface ProposalView {
  readonly key: string;
  readonly accountId: string;
  readonly accountName: string;
  readonly kind: "OPENED" | "CLOSED";
  readonly effectiveOn: string;
  readonly precision: Precision;
  readonly productId: string | null;
  readonly needsProduct: boolean;
  readonly source: CardLifecycleSource;
  readonly reason: string;
}

export interface LifecycleInput {
  readonly accountId: string;
  readonly kind: CardLifecycleKind;
  readonly effectiveOn: string;
  readonly precision: Precision;
  readonly productId?: string | null;
  readonly isAddOn?: boolean | null;
  readonly note?: string | null;
}

export interface AcceptRow {
  readonly accountId: string;
  readonly kind: "OPENED" | "CLOSED";
  readonly effectiveOn: string;
  /** Owner may upgrade to EXACT/MONTH when they edit the date; never sent as EXACT unedited by the UI. */
  readonly precision: Precision;
  readonly productId?: string | null;
  readonly source: CardLifecycleSource;
  readonly note?: string | null;
}

/* ═══ Validation ═══ */

const KINDS: readonly CardLifecycleKind[] = ["OPENED", "PRODUCT_CHANGED", "CLOSED", "MARKED_INACTIVE", "REACTIVATED", "ADDON_SET"];
const PRECISIONS: readonly Precision[] = ["EXACT", "MONTH", "INFERRED", "ASSUMED"];
const SOURCES: readonly CardLifecycleSource[] = ["OWNER", "BACKFILL", "WALLET_IMPORT"];

function parseDate(value: string, asOf: CalendarDate): CalendarDate | string {
  let d: CalendarDate;
  try {
    d = CalendarDate.parse(value);
  } catch {
    return "Enter a date as YYYY-MM-DD.";
  }
  if (d.isAfter(asOf)) return "The date cannot be in the future.";
  if (d.isBefore(CalendarDate.of(1950, 1, 1))) return "The date is too far in the past.";
  return d;
}

function validate(
  input: { accountId: string; kind: CardLifecycleKind; effectiveOn: string; precision: Precision; productId?: string | null; isAddOn?: boolean | null; note?: string | null },
  source: CardLifecycleSource,
  asOf: CalendarDate,
  productExists: ProductExists,
): Result<NewLifecycleEvent, AppError> {
  const errors: Record<string, string[]> = {};
  if (!KINDS.includes(input.kind)) errors.kind = ["Unknown event kind."];
  if (!PRECISIONS.includes(input.precision)) errors.precision = ["Unknown confidence."];
  if (!SOURCES.includes(source)) errors.source = ["Unknown source."];
  const date = parseDate(input.effectiveOn, asOf);
  if (typeof date === "string") errors.effectiveOn = [date];
  const needsProduct = input.kind === "OPENED" || input.kind === "PRODUCT_CHANGED";
  const productId = needsProduct ? (input.productId ?? null) : null;
  if (needsProduct && (!productId || !productExists(productId))) errors.productId = ["Pick a card from the catalog."];
  const isAddOn = input.kind === "OPENED" || input.kind === "ADDON_SET" ? (input.isAddOn ?? null) : null;
  if (input.kind === "ADDON_SET" && isAddOn === null) errors.isAddOn = ["Say whether this is an add-on card."];
  const note = input.note?.trim() ? input.note.trim() : null;
  if (note !== null && note.length > 200) errors.note = ["Keep the note under 200 characters."];
  if (typeof input.accountId !== "string" || input.accountId.length === 0) errors.accountId = ["Pick a card."];
  if (Object.keys(errors).length > 0 || typeof date === "string") return Err(new ValidationError("Check the highlighted fields.", errors));
  // A MONTH date is stored as the first of its month (schema note).
  const effectiveOn = input.precision === "MONTH" ? date.startOfMonth() : date;
  return Ok({ accountId: input.accountId, kind: input.kind, effectiveOn, precision: input.precision, productId, isAddOn, source, note });
}

function mapRefusal(e: unknown): AppError {
  if (!isRefusal(e)) throw e;
  if (e.code === "NOT_FOUND" || e.code === "NOT_A_CARD") return new NotFoundError("Card or event");
  return new ValidationError(e.message, { effectiveOn: e.code === "BEFORE_OPENED" ? [e.message] : [], kind: e.code === "DUPLICATE_OPEN" ? [e.message] : [] });
}

async function guarded<T>(work: () => Promise<T>): Promise<Result<T, AppError>> {
  try {
    return Ok(await work());
  } catch (e) {
    return Err(mapRefusal(e));
  }
}

/* ═══ Read ═══ */

/** Months with postings plus zero rows for every covered month (first posting → asOf). */
export function activityFrom(cards: readonly CardFacts[], posted: readonly { accountId: string; month: string; postings: number }[], asOf: CalendarDate): ActivityMonth[] {
  const counts = new Map(posted.map((p) => [`${p.accountId}|${p.month}`, p.postings]));
  const out: ActivityMonth[] = [];
  for (const card of cards) {
    if (!card.firstPosting) continue;
    for (let m = card.firstPosting.startOfMonth(); m.isOnOrBefore(asOf); m = m.plusMonths(1)) {
      out.push({ accountId: card.accountId, month: m.toMonthKey(), postings: counts.get(`${card.accountId}|${m.toMonthKey()}`) ?? 0, covered: true });
    }
  }
  return out;
}

const LOW: readonly Precision[] = ["INFERRED", "ASSUMED"];

function intervalView(i: TierInterval): IntervalView {
  return {
    from: i.from.toISO(),
    to: i.to?.toISO() ?? null,
    tier: i.tier,
    tierLabel: i.tier ? ACCESS_TIER_LABEL[i.tier] : null,
    basisAccountId: i.basis?.accountId ?? null,
    basisCardName: i.basis?.name ?? null,
    basisProductName: i.basis?.productName ?? null,
    lifetimeFree: i.basis?.lifetimeFree ?? false,
    confidence: i.confidence,
    lowConfidence: LOW.includes(i.confidence),
    catalogVersion: i.catalogVersion,
    rulesVersion: i.rulesVersion,
    excluded: i.excluded.map((x) => ({ accountId: x.accountId, name: x.name, reason: x.reason })),
    changeEventIds: [...i.changeEventIds],
  };
}

const eventView = (names: ReadonlyMap<string, string>) => (e: CardLifecycleRecord): LifecycleEventView => ({
  id: e.id,
  accountId: e.accountId,
  accountName: names.get(e.accountId) ?? "Card",
  kind: e.kind,
  effectiveOn: e.effectiveOn.toISO(),
  precision: e.precision,
  productId: e.productId,
  isAddOn: e.isAddOn,
  source: e.source,
  note: e.note,
});

export class ViewAccessTierHistory {
  constructor(
    private readonly reader: CardLifecycleReader,
    private readonly catalogAt: CatalogAt,
  ) {}

  async execute(input: { userId: UserId; asOf: CalendarDate; catalogMode?: CatalogMode }): Promise<Result<AccessTierHistoryView, AppError>> {
    const catalogMode: CatalogMode = input.catalogMode === "current" ? "current" : "point-in-time";
    const [cards, events, posted] = await Promise.all([this.reader.cards(input.userId), this.reader.events(input.userId), this.reader.postingMonths(input.userId)]);
    const owned = new Set(cards.map((c) => c.accountId));
    const mine = events.filter((e) => owned.has(e.accountId));
    const names = new Map(cards.map((c) => [c.accountId, c.name]));
    const intervals = accessTierTimeline(mine, activityFrom(cards, posted, input.asOf), this.catalogAt, input.asOf, { catalogMode, names });
    const views = intervals.map(intervalView);
    const peak = peakLifetime(intervals);
    const proposals = proposeBackfill({ accounts: cards, existing: mine });
    return Ok({
      asOf: input.asOf.toISO(),
      catalogMode,
      intervals: views,
      current: views.length > 0 ? views[views.length - 1] : null,
      peak: peak ? { tier: peak.tier, tierLabel: ACCESS_TIER_LABEL[peak.tier], since: peak.since.toISO() } : null,
      monthsAtTier: timeAtTier(intervals, input.asOf),
      events: mine.map(eventView(names)),
      cards: cards.map((c) => ({ accountId: c.accountId, name: c.name, isClosed: c.isClosed, currentProductId: c.currentProductId, hasOpened: mine.some((e) => e.accountId === c.accountId && e.kind === "OPENED") })),
      rulesVersion: ACCESS_TIER_RULES_VERSION,
      latestCatalogVersion: this.catalogAt.latest,
      pendingProposals: proposals.length,
      note: ACCESS_TIER_NOTE,
    });
  }
}

/* ═══ Writes ═══ */

export class RecordCardLifecycleEvent {
  constructor(
    private readonly writer: CardLifecycleWriter,
    private readonly productExists: ProductExists,
  ) {}

  async execute(input: { userId: UserId; asOf: CalendarDate; event: LifecycleInput }): Promise<Result<{ id: string }, AppError>> {
    const checked = validate(input.event, "OWNER", input.asOf, this.productExists);
    if (!checked.ok) return checked;
    return guarded(async () => ({ id: await this.writer.record(input.userId, checked.value) }));
  }
}

export class EditCardLifecycleEvent {
  constructor(
    private readonly reader: CardLifecycleReader,
    private readonly writer: CardLifecycleWriter,
    private readonly productExists: ProductExists,
  ) {}

  async execute(input: { userId: UserId; asOf: CalendarDate; eventId: string; patch: { effectiveOn?: string; precision?: Precision; productId?: string | null; isAddOn?: boolean | null; note?: string | null } }): Promise<Result<void, AppError>> {
    const existing = (await this.reader.events(input.userId)).find((e) => e.id === input.eventId);
    if (!existing) return Err(new NotFoundError("Card event"));
    const merged = {
      accountId: existing.accountId,
      kind: existing.kind,
      effectiveOn: input.patch.effectiveOn ?? existing.effectiveOn.toISO(),
      precision: input.patch.precision ?? existing.precision,
      productId: input.patch.productId !== undefined ? input.patch.productId : existing.productId,
      isAddOn: input.patch.isAddOn !== undefined ? input.patch.isAddOn : existing.isAddOn,
      note: input.patch.note !== undefined ? input.patch.note : existing.note,
    };
    const checked = validate(merged, existing.source, input.asOf, this.productExists);
    if (!checked.ok) return checked;
    const v = checked.value;
    return guarded(() => this.writer.update(input.userId, input.eventId, { effectiveOn: v.effectiveOn, precision: v.precision, productId: v.productId, isAddOn: v.isAddOn, note: v.note }));
  }
}

export class RemoveCardLifecycleEvent {
  constructor(private readonly writer: CardLifecycleWriter) {}
  execute(input: { userId: UserId; eventId: string }): Promise<Result<void, AppError>> {
    return guarded(() => this.writer.tombstone(input.userId, input.eventId));
  }
}

export class RestoreCardLifecycleEvent {
  constructor(private readonly writer: CardLifecycleWriter) {}
  execute(input: { userId: UserId; eventId: string }): Promise<Result<void, AppError>> {
    return guarded(() => this.writer.restore(input.userId, input.eventId));
  }
}

/* ═══ Backfill ═══ */

export class ProposeLifecycleBackfill {
  constructor(private readonly reader: CardLifecycleReader) {}

  async execute(input: { userId: UserId }): Promise<Result<readonly ProposalView[], AppError>> {
    const [cards, events] = await Promise.all([this.reader.cards(input.userId), this.reader.events(input.userId)]);
    return Ok(proposeBackfill({ accounts: cards, existing: events }).map((p) => ({ ...p, effectiveOn: p.effectiveOn.toISO() })));
  }
}

export class AcceptLifecycleBackfill {
  constructor(
    private readonly reader: CardLifecycleReader,
    private readonly writer: CardLifecycleWriter,
    private readonly productExists: ProductExists,
  ) {}

  async execute(input: { userId: UserId; asOf: CalendarDate; rows: readonly AcceptRow[] }): Promise<Result<{ batchId: string; ids: readonly string[] }, AppError>> {
    if (input.rows.length === 0) return Err(new ValidationError("Choose at least one row to accept."));
    if (input.rows.length > 200) return Err(new ValidationError("Too many rows in one review."));
    const owned = new Set((await this.reader.cards(input.userId)).map((c) => c.accountId));
    const events: NewLifecycleEvent[] = [];
    for (const row of input.rows) {
      if (!owned.has(row.accountId)) return Err(new NotFoundError("Card"));
      if (row.kind !== "OPENED" && row.kind !== "CLOSED") return Err(new ValidationError("Only opened and closed rows come from a review."));
      if (row.source === "OWNER") return Err(new ValidationError("Review rows come from backfill."));
      const checked = validate({ ...row, isAddOn: null }, row.source, input.asOf, this.productExists);
      if (!checked.ok) return checked;
      events.push(checked.value);
    }
    // Opened rows first so a closed row in the same review sees its card's opening.
    events.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "OPENED" ? -1 : 1));
    return guarded(() => this.writer.recordBatch(input.userId, events));
  }
}

export class UndoLifecycleBatch {
  constructor(private readonly writer: CardLifecycleWriter) {}
  execute(input: { userId: UserId; batchId: string }): Promise<Result<{ tombstoned: number }, AppError>> {
    return guarded(async () => ({ tombstoned: await this.writer.undoBatch(input.userId, input.batchId) }));
  }
}

/* ═══ Export (step 5) ═══ */

export interface CardLifecycleExport {
  readonly table: "card_lifecycle_events";
  readonly rulesVersion: string;
  readonly rows: readonly LifecycleEventView[];
}

/**
 * The user's lifecycle events as plain JSON, for a data export. Kosh has no whole-account
 * JSON export yet (2026-12-25); this is the section such an export includes. No card
 * numbers, limits, PAN or bureau ids exist in these rows.
 */
export class ExportCardLifecycle {
  constructor(private readonly reader: CardLifecycleReader) {}

  async execute(input: { userId: UserId }): Promise<Result<CardLifecycleExport, AppError>> {
    const [cards, events] = await Promise.all([this.reader.cards(input.userId), this.reader.events(input.userId)]);
    const names = new Map(cards.map((c) => [c.accountId, c.name]));
    return Ok({ table: "card_lifecycle_events", rulesVersion: ACCESS_TIER_RULES_VERSION, rows: events.map(eventView(names)) });
  }
}

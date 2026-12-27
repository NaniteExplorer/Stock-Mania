/**
 * `/journal` view model: turns the overview into display strings. Pure, so the
 * wording (en-IN grouping, U+2212 minus, "unrecorded, not zero") is testable.
 */
import { compact, count, percentage, rupee, signed, unknown, type FigureValue } from "@/core/format";
import type { Percentage } from "@/core/numeric";
import { CalendarDate, FinancialYear } from "@/core/time";
import { Money } from "@/core/money";
import type { JournalOverview } from "@/app/money-journal.usecases";
import {
  CATEGORY_LABELS,
  IN_CATEGORIES,
  MAJOR_SPEND_RATIO_FORMULA,
  OUT_CATEGORIES,
  effectiveNet,
  forWhomOf,
  isJournalCategory,
  relationLabel,
  netGap,
  type JournalFilter,
  type LedgerHint,
} from "@/domain/money-journal";

export const NOT_IN_NET_WORTH = "Journal — not in net worth";
export const UNRECORDED_NOTE = "Years with no entries are unrecorded, not zero.";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** `23 May 2025` — readable, unambiguous, never locale-dependent. */
export function humanDate(d: CalendarDate): string {
  return `${d.day} ${MONTHS[d.month - 1]} ${d.year}`;
}

/** Display-only bar length, 0–100, of `part` against `whole`. Exact values sit beside every bar. */
export function barPercent(part: Money, whole: Money): number {
  if (whole.isZero || !whole.isPositive || part.isNegative) return 0;
  const p = Number((part.toMinorNumber() * 1000) / whole.toMinorNumber()) / 10;
  return Math.min(100, Math.round(p * 10) / 10);
}

/** Every form field of an entry as text, for the Edit form. Amounts in plain rupees (no grouping), blank when not stated. */
export interface EntryDraft {
  id: string; occurredOn: string; direction: "IN" | "OUT"; category: string; title: string; counterparty: string; note: string;
  gross: string; tds: string; otherDeductions: string; net: string; tags: string;
  forWhom: "SELF" | "FAMILY"; beneficiaryName: string; beneficiaryRelation: string;
  postingId: string; incomeStreamId: string; physicalAssetId: string;
}

export function amountText(m: Money | null): string {
  if (m === null) return "";
  const minor = m.minor < 0n ? -m.minor : m.minor;
  const rupees = minor / 100n;
  const paise = minor % 100n;
  return paise === 0n ? rupees.toString() : `${rupees}.${paise.toString().padStart(2, "0")}`;
}

export function entryDraft(e: JournalOverview["rows"][number]["entry"]): EntryDraft {
  return {
    id: e.id, occurredOn: e.occurredOn.toISO(), direction: e.direction, category: e.category, title: e.title,
    counterparty: e.counterparty ?? "", note: e.note ?? "", gross: amountText(e.gross), tds: amountText(e.tds),
    otherDeductions: amountText(e.otherDeductions), net: amountText(e.net), tags: e.tags.join(", "),
    forWhom: e.forWhom === "FAMILY" ? "FAMILY" : "SELF", beneficiaryName: e.beneficiaryName ?? "", beneficiaryRelation: e.beneficiaryRelation ?? "",
    postingId: e.postingId ?? "", incomeStreamId: e.incomeStreamId ?? "", physicalAssetId: e.physicalAssetId ?? "",
  };
}

export interface JournalSearch { dir?: string; cat?: string; fy?: string; tag?: string; q?: string }

/** Unknown query values are ignored rather than refused: a stale link still opens the page. */
export function parseFilter(search: JournalSearch): JournalFilter {
  let fy: FinancialYear | undefined;
  try { fy = search.fy ? FinancialYear.parse(search.fy) : undefined; } catch { fy = undefined; }
  return {
    direction: search.dir === "IN" || search.dir === "OUT" ? search.dir : undefined,
    category: search.cat && isJournalCategory(search.cat) ? search.cat : undefined,
    fy,
    tag: search.tag?.trim() || undefined,
    query: search.q?.trim().slice(0, 80) || undefined,
  };
}

const pct = (value: Percentage | null, reason: string): FigureValue => (value === null ? unknown(reason) : percentage(value, 1));
const signedPct = (value: Percentage | null, reason: string): FigureValue => {
  if (value === null) return unknown(reason);
  const text = percentage(value, 1);
  return (value.scaled > 0n ? `+${text}` : text) as FigureValue;
};

export function hintView(hint: LedgerHint): { label: string; tone: "neutral" | "info" | "warning" } | null {
  switch (hint.kind) {
    case "none": return null;
    case "also-in-ledger": return { label: hint.via === "posting" ? "Also in ledger" : "Also in ledger (income stream)", tone: "info" };
    case "possible-duplicate": return { label: "Possible duplicate", tone: "neutral" };
    case "linked-reversed": return { label: "Linked posting was reversed", tone: "warning" };
    case "linked-missing": return { label: "Linked posting no longer in ledger", tone: "warning" };
  }
}

/** "Self" or "Maa · Parent" — names are not amounts, so masking never hides them (OD4). */
export function forWhomLabel(e: Parameters<typeof forWhomOf>[0]): string {
  const f = forWhomOf(e);
  return f.forWhom === "FAMILY" && f.beneficiaryName && f.beneficiaryRelation ? `${f.beneficiaryName} · ${relationLabel(f.beneficiaryRelation)}` : "Self";
}

export function buildJournalView(o: JournalOverview, filter: JournalFilter) {
  const life = o.lifetime;
  const ratioReason = "No earned money in is recorded, so there is nothing to divide by.";
  const yearMax = o.years.reduce((m, y) => [y.earnedNet, y.spent, y.receivedNet].reduce((a, b) => (b.isGreaterThan(a) ? b : a), m), Money.zero());
  const years = o.years.map((y) => ({
    key: y.fy.label,
    label: `FY ${y.fy.label}`,
    entries: y.entries,
    receivedNet: rupee(y.receivedNet, 0),
    earnedNet: rupee(y.earnedNet, 0),
    spent: rupee(y.spent, 0),
    earnedYoY: signedPct(y.earnedYoY, "No recorded earned money in the previous year to compare with."),
    spentYoY: signedPct(y.spentYoY, "No recorded major spends in the previous year to compare with."),
    ratio: pct(y.ratio, ratioReason),
    earnedShort: compact(y.earnedNet),
    spentShort: compact(y.spent),
    earnedBar: barPercent(y.earnedNet, yearMax),
    spentBar: barPercent(y.spent, yearMax),
    // Chart points (display only; exact values are in the table beside it).
    chart: { x: y.fy.label, earned: Number(y.earnedNet.minor), spent: Number(y.spent.minor) },
  }));
  const last = o.years[o.years.length - 1];
  const fySummary = o.years.length === 0
    ? "No financial years recorded yet."
    : `${count(o.years.length)} financial ${o.years.length === 1 ? "year" : "years"} recorded, FY ${o.years[0].fy.label} to FY ${last.fy.label}. `
      + `Latest year: earned in-hand ${rupee(last.earnedNet, 0)}, major spends ${rupee(last.spent, 0)}.`
      + (o.unrecorded.length > 0 ? ` ${o.unrecorded.map((f) => `FY ${f.label}`).join(", ")} ${o.unrecorded.length === 1 ? "is" : "are"} unrecorded.` : "");

  const categories = (direction: "IN" | "OUT") => {
    const list = direction === "IN" ? o.inByCategory : o.outByCategory;
    const sum = list.reduce((a, c) => a.plus(c.total), Money.zero());
    return list.map((c) => ({
      key: c.category, label: CATEGORY_LABELS[c.category], total: rupee(c.total, 0), count: c.count, bar: barPercent(c.total, sum),
    }));
  };
  const topMax = o.topSpends.reduce((m, e) => (e.gross.isGreaterThan(m) ? e.gross : m), Money.zero());
  const left = life.receivedNet.minus(life.spent);

  return {
    asOf: o.asOf.toISO(),
    total: o.total,
    hasEntries: o.total > 0,
    filtered: Boolean(filter.direction || filter.category || filter.fy || filter.tag || filter.query),
    hintsUnavailable: o.hintsUnavailable,
    lifetime: {
      receivedNet: rupee(life.receivedNet, 0),
      receivedGross: rupee(life.receivedGross, 0),
      receivedTds: rupee(life.receivedTds, 0),
      otherDeductions: rupee(life.receivedOtherDeductions, 0),
      earnedNet: compact(life.earnedNet),
      spent: compact(life.spent),
      spentFull: rupee(life.spent, 0),
      // What is left of in-hand money in after major spends — not savings (everyday spending is not here).
      left: left.isNegative ? signed(left, { fractionDigits: 0 }) : rupee(left, 0),
      spentBar: barPercent(life.spent, life.receivedNet),
      ratio: pct(o.ratio, ratioReason),
      span: life.firstOn && life.lastOn ? `${humanDate(life.firstOn)} – ${humanDate(life.lastOn)}` : "",
      entries: count(life.entries, life.entries === 1 ? "entry" : "entries"),
      netGaps: life.netGaps,
    },
    ratioFormula: MAJOR_SPEND_RATIO_FORMULA,
    years,
    fySummary,
    unrecorded: o.unrecorded.map((f) => `FY ${f.label}`),
    inCategories: categories("IN"),
    outCategories: categories("OUT"),
    topSpends: o.topSpends.map((e) => ({ id: e.id, on: humanDate(e.occurredOn), bar: barPercent(e.gross, topMax), title: e.title, category: CATEGORY_LABELS[e.category], amount: rupee(e.gross, 0) })),
    rows: o.rows.map(({ entry: e, hint }) => {
      const gap = netGap(e);
      return {
        id: e.id,
        on: humanDate(e.occurredOn),
        iso: e.occurredOn.toISO(),
        fy: `FY ${FinancialYear.containing(e.occurredOn).label}`,
        direction: e.direction,
        title: e.title,
        category: CATEGORY_LABELS[e.category],
        counterparty: e.counterparty,
        tags: e.tags,
        forWhom: forWhomLabel(e),
        // Money in reads +, money out reads − (U+2212) — sign and words, never colour alone.
        amount: e.direction === "IN" ? signed(effectiveNet(e), { fractionDigits: 0 }) : signed(e.gross.negated(), { fractionDigits: 0 }),
        gross: e.direction === "IN" && (e.tds || e.otherDeductions || e.net) ? rupee(e.gross, 0) : null,
        tds: e.tds ? rupee(e.tds, 0) : null,
        gap: gap ? signed(gap, { fractionDigits: 0 }) : null,
        hint: hintView(hint),
        draft: entryDraft(e),
      };
    }),
    removed: o.removed.map((e) => ({ id: e.id, on: humanDate(e.occurredOn), title: e.title, amount: rupee(e.gross, 0) })),
    filterOptions: {
      fys: o.years.map((y) => y.fy.label).reverse(),
      tags: o.tags,
      inCategories: IN_CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABELS[c] })),
      outCategories: OUT_CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABELS[c] })),
    },
  };
}

export type JournalView = ReturnType<typeof buildJournalView>;

/** Builds `/earnings/journal?…` keeping the other filters. */
export function filterHref(search: JournalSearch, patch: Partial<JournalSearch>): string {
  const next = { ...search, ...patch };
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(next)) if (v) params.set(k, v);
  const qs = params.toString();
  return qs ? `/earnings/journal?${qs}` : "/earnings/journal";
}

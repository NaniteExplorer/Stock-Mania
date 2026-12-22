/**
 * `/journal` view model: turns the overview into display strings. Pure, so the
 * wording (en-IN grouping, U+2212 minus, "unrecorded, not zero") is testable.
 */
import { compact, count, percentage, rupee, signed, unknown, type FigureValue } from "@/core/format";
import type { Percentage } from "@/core/numeric";
import { FinancialYear } from "@/core/time";
import type { JournalOverview } from "@/app/money-journal.usecases";
import {
  CATEGORY_LABELS,
  IN_CATEGORIES,
  MAJOR_SPEND_RATIO_FORMULA,
  OUT_CATEGORIES,
  effectiveNet,
  isJournalCategory,
  netGap,
  type JournalFilter,
  type LedgerHint,
} from "@/domain/money-journal";

export const NOT_IN_NET_WORTH = "Journal — not in net worth";
export const UNRECORDED_NOTE = "Years with no entries are unrecorded, not zero.";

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

export function buildJournalView(o: JournalOverview, filter: JournalFilter) {
  const life = o.lifetime;
  const ratioReason = "No earned money in is recorded, so there is nothing to divide by.";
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
    // Chart points (display only; exact values are in the table beside it).
    chart: { x: y.fy.label, earned: Number(y.earnedNet.minor), spent: Number(y.spent.minor) },
  }));
  const last = o.years[o.years.length - 1];
  const fySummary = o.years.length === 0
    ? "No financial years recorded yet."
    : `${count(o.years.length)} financial ${o.years.length === 1 ? "year" : "years"} recorded, FY ${o.years[0].fy.label} to FY ${last.fy.label}. `
      + `Latest year: earned in-hand ${rupee(last.earnedNet, 0)}, major spends ${rupee(last.spent, 0)}.`
      + (o.unrecorded.length > 0 ? ` ${o.unrecorded.map((f) => `FY ${f.label}`).join(", ")} ${o.unrecorded.length === 1 ? "is" : "are"} unrecorded.` : "");

  const categories = (direction: "IN" | "OUT") => (direction === "IN" ? o.inByCategory : o.outByCategory).map((c) => ({
    key: c.category, label: CATEGORY_LABELS[c.category], total: rupee(c.total, 0), count: c.count,
  }));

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
      ratio: pct(o.ratio, ratioReason),
      span: life.firstOn && life.lastOn ? `${life.firstOn.toISO()} to ${life.lastOn.toISO()}` : "",
      entries: count(life.entries, life.entries === 1 ? "entry" : "entries"),
      netGaps: life.netGaps,
    },
    ratioFormula: MAJOR_SPEND_RATIO_FORMULA,
    years,
    fySummary,
    unrecorded: o.unrecorded.map((f) => `FY ${f.label}`),
    inCategories: categories("IN"),
    outCategories: categories("OUT"),
    topSpends: o.topSpends.map((e) => ({ id: e.id, on: e.occurredOn.toISO(), title: e.title, category: CATEGORY_LABELS[e.category], amount: rupee(e.gross, 0) })),
    rows: o.rows.map(({ entry: e, hint }) => {
      const gap = netGap(e);
      return {
        id: e.id,
        on: e.occurredOn.toISO(),
        fy: `FY ${FinancialYear.containing(e.occurredOn).label}`,
        direction: e.direction,
        title: e.title,
        category: CATEGORY_LABELS[e.category],
        counterparty: e.counterparty,
        tags: e.tags,
        // Money in reads +, money out reads − (U+2212) — sign and words, never colour alone.
        amount: e.direction === "IN" ? signed(effectiveNet(e), { fractionDigits: 0 }) : signed(e.gross.negated(), { fractionDigits: 0 }),
        gross: e.direction === "IN" && (e.tds || e.otherDeductions || e.net) ? rupee(e.gross, 0) : null,
        tds: e.tds ? rupee(e.tds, 0) : null,
        gap: gap ? signed(gap, { fractionDigits: 0 }) : null,
        hint: hintView(hint),
      };
    }),
    removed: o.removed.map((e) => ({ id: e.id, on: e.occurredOn.toISO(), title: e.title, amount: rupee(e.gross, 0) })),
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

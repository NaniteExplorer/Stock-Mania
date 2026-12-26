/**
 * "Where it went" view model (earnings-money-flow.md D-MF5). Pure: turns the
 * domain flow tree into display rows with exact figures, shares and waterfall
 * geometry. Never feeds net worth, ratings, standing or projections (D-MF2).
 */
import { Money } from "@/core/money";
import { rupee, signed } from "@/core/format";
import { FLOW_CURRENCY, FLOW_FORMULA, shareOf, type FlowChild, type MoneyFlow } from "@/domain/money-flow";
import { formatIsoDate } from "../investments/display-format";

export interface FlowBarRow { key: string; label: string; amount: string; share: string; bar: number; negative: boolean }
export interface FlowEntryRow { key: string; title: string; on: string; amount: string }
export interface FlowChildRow extends FlowBarRow { entries: readonly FlowEntryRow[] }
export interface FlowGroupRow extends FlowBarRow { children: readonly FlowChildRow[] }
export interface WaterfallStep { key: string; label: string; amount: string; x: number; width: number; tone: "total" | "out" | "back" | "residual" }

/** One coloured slot per top-level group (fixed by overall rank, never per year); groups past the 5th fold into "Other groups". */
export type FlowSlot = "c1" | "c2" | "c3" | "c4" | "c5" | "other" | "residual";
export interface FlowYearSegment { key: string; label: string; slot: FlowSlot; x: number; width: number; amount: string; share: string }
export interface FlowYearRow {
  key: string;
  label: string;
  partial: boolean;
  received: string;
  /** Position (0–100, scaled to the largest year) of the received + borrowed mark. */
  receivedAt: number;
  segments: readonly FlowYearSegment[];
  /** Exact amount per legend key (groups + residual), for the table; "—" when nothing. */
  cells: Readonly<Record<string, string>>;
  /** Plain-language note when a year's destinations run past what came in (drawdown or surplus). */
  overhang: string | null;
  summary: string;
}
export interface FlowLegendItem { key: string; label: string; slot: FlowSlot }

export interface FlowView {
  window: string;
  total: string;
  borrowed: string | null;
  groups: readonly FlowGroupRow[];
  residual: { label: string; amount: string; share: string; bar: number; note: string };
  waterfall: readonly WaterfallStep[];
  payrollFunded: string | null;
  excluded: readonly { label: string; amount: string; reason: string }[];
  formula: string;
  years: { legend: readonly FlowLegendItem[]; rows: readonly FlowYearRow[] };
}

const pct = (part: Money, whole: Money) => {
  const n = part.minor < 0n ? -shareOf(Money.fromMinor(-part.minor, FLOW_CURRENCY), whole) : shareOf(part, whole);
  return `${n.toFixed(1)}%`;
};
function barRow(key: string, label: string, amount: Money, whole: Money): FlowBarRow {
  return { key, label, amount: rupee(amount, 0), share: pct(amount, whole), bar: shareOf(amount, whole), negative: amount.minor < 0n };
}
const childRow = (c: FlowChild, whole: Money): FlowChildRow => ({
  ...barRow(c.key, c.label, c.amount, whole),
  entries: c.topEntries.map((e) => ({ key: e.id, title: e.title, on: e.on.toISO(), amount: rupee(e.amount, 0) })),
});

const SLOTS: readonly FlowSlot[] = ["c1", "c2", "c3", "c4", "c5"];
const scaleTo = (v: bigint, max: bigint) => (max <= 0n ? 0 : Number((v * 10000n) / max) / 100);

/** Per-FY stacked bars, newest first, on one absolute scale (largest of received or destinations across years). */
export function buildFlowYears(flow: MoneyFlow, rankedKeys: readonly string[]): FlowView["years"] {
  const slotOf = new Map<string, FlowSlot>(rankedKeys.map((k, i) => [k, SLOTS[i] ?? "other"]));
  const labels = new Map<string, string>(flow.groups.map((g) => [g.key, g.label]));
  const legend: FlowLegendItem[] = rankedKeys.slice(0, SLOTS.length).map((k) => ({ key: k, label: labels.get(k) ?? k, slot: slotOf.get(k)! }));
  if (rankedKeys.length > SLOTS.length) legend.push({ key: "OTHER", label: "Other groups", slot: "other" });
  legend.push({ key: "RESIDUAL", label: "Unaccounted (inferred)", slot: "residual" });

  const prepared = [...flow.years].reverse().map((y) => {
    const whole = y.received.plus(y.borrowed);
    const parts: { key: string; label: string; slot: FlowSlot; minor: bigint }[] = [];
    let other = 0n;
    let drawn = 0n;
    const negs: [string, bigint][] = [];
    for (const k of rankedKeys) {
      const g = y.groups.find((x) => x.key === k);
      const m = g?.amount.minor ?? 0n;
      if (m < 0n) { drawn -= m; if (slotOf.get(k) !== "other") negs.push([k, m]); continue; }
      if (m === 0n) continue;
      if (slotOf.get(k) === "other") other += m; else parts.push({ key: k, label: labels.get(k) ?? k, slot: slotOf.get(k)!, minor: m });
    }
    if (other > 0n) parts.push({ key: "OTHER", label: "Other groups", slot: "other", minor: other });
    if (y.residual.minor > 0n) parts.push({ key: "RESIDUAL", label: "Unaccounted (inferred)", slot: "residual", minor: y.residual.minor });
    const stacked = parts.reduce((a, p) => a + p.minor, 0n);
    return { y, whole, parts, drawn, stacked, negs };
  });
  let max = 0n;
  for (const p of prepared) { if (p.whole.minor > max) max = p.whole.minor; if (p.stacked > max) max = p.stacked; }

  const rows = prepared.map(({ y, whole, parts, drawn, stacked, negs }) => {
    let at = 0n;
    const segments = parts.map((p) => {
      const x = scaleTo(at, max);
      at += p.minor;
      const amt = Money.fromMinor(p.minor, FLOW_CURRENCY);
      return { key: p.key, label: p.label, slot: p.slot, x, width: Math.max(scaleTo(at, max) - x, 0), amount: rupee(amt, 0), share: pct(amt, whole) };
    });
    const cells: Record<string, string> = {};
    for (const it of legend) cells[it.key] = "—";
    for (const s of segments) cells[s.key] = s.amount;
    for (const [k, m] of negs) cells[k] = rupee(Money.fromMinor(m, FLOW_CURRENCY), 0);
    const surplus = y.residual.minor < 0n ? Money.fromMinor(-y.residual.minor, FLOW_CURRENCY) : null;
    if (surplus) cells.RESIDUAL = rupee(y.residual, 0);
    const notes: string[] = [];
    if (drawn > 0n) notes.push(`${rupee(Money.fromMinor(drawn, FLOW_CURRENCY), 0)} drawn down from savings or assets`);
    if (surplus) notes.push(`${rupee(surplus, 0)} unexplained surplus`);
    const label = `FY ${y.label}` + (y.partial ? " (partial)" : "");
    const overhang = stacked > whole.minor && notes.length ? `Destinations run past what came in: ${notes.join(", ")}.` : notes.length ? `Includes ${notes.join(", ")}.` : null;
    return {
      key: y.label, label, partial: y.partial, received: rupee(whole, 0), receivedAt: scaleTo(whole.minor, max), segments, cells, overhang,
      summary: `${label}: ${rupee(whole, 0)} received. ${segments.map((s) => `${s.label} ${s.amount} (${s.share})`).join(", ")}.${overhang ? ` ${overhang}` : ""}`,
    };
  });
  return { legend, rows };
}

export function buildFlowView(flow: MoneyFlow): FlowView | null {
  if (flow.status !== "OK" || !flow.from) return null;
  const whole = flow.received.plus(flow.borrowed);
  const groups = [...flow.groups]
    .sort((a, b) => (b.amount.minor > a.amount.minor ? 1 : b.amount.minor < a.amount.minor ? -1 : 0))
    .map((g) => ({ ...barRow(g.key, g.label, g.amount, whole), children: g.children.map((c) => childRow(c, whole)) }));
  const surplus = flow.residualKind === "SURPLUS";
  const residualLabel = surplus ? "Unexplained surplus" : "Unaccounted (inferred)";
  // Waterfall over 0..max(running): each destination takes its slice off the running total.
  const steps: WaterfallStep[] = [];
  let running = whole.minor;
  let peak = whole.minor;
  const geometry: { key: string; label: string; amount: Money; from: bigint; to: bigint; tone: WaterfallStep["tone"] }[] = [
    { key: "IN", label: flow.borrowed.minor > 0n ? "Received + borrowed" : "Received in-hand", amount: whole, from: 0n, to: whole.minor, tone: "total" },
  ];
  for (const g of [...flow.groups.map((g) => ({ key: g.key, label: g.label, amount: g.amount, residual: false })), { key: "RESIDUAL", label: residualLabel, amount: flow.residual, residual: true }]) {
    const next = running - g.amount.minor;
    geometry.push({ key: g.key, label: g.label, amount: g.amount, from: next < running ? next : running, to: next < running ? running : next, tone: g.residual ? "residual" : g.amount.minor < 0n ? "back" : "out" });
    running = next;
    if (running > peak) peak = running;
  }
  const scale = (v: bigint) => (peak <= 0n ? 0 : Number((v * 10000n) / peak) / 100);
  for (const s of geometry) {
    const x = scale(s.from < 0n ? 0n : s.from);
    steps.push({ key: s.key, label: s.label, amount: s.tone === "total" ? rupee(s.amount, 0) : signed(Money.fromMinor(-s.amount.minor, FLOW_CURRENCY)), x, width: Math.max(scale(s.to) - x, 0), tone: s.tone });
  }
  return {
    window: `${formatIsoDate(flow.from.toISO())} to ${formatIsoDate(flow.to.toISO())}`,
    total: rupee(whole, 0),
    borrowed: flow.borrowed.minor > 0n ? rupee(flow.borrowed, 0) : null,
    groups,
    residual: {
      label: residualLabel,
      amount: rupee(flow.residual, 0),
      share: pct(flow.residual, whole),
      bar: shareOf(flow.residual, whole),
      note: surplus
        ? "More is accounted for than you recorded receiving. Check for missing income (gifts, bonuses, money held before your first salary)."
        : "The balancing figure: daily, family and other spending you have not logged. Inferred, never a recorded spend.",
    },
    waterfall: steps,
    payrollFunded: flow.payrollFunded.minor !== 0n ? rupee(flow.payrollFunded, 0) : null,
    excluded: flow.excluded.map((x) => ({ label: x.label, amount: rupee(x.amount, 0), reason: x.reason })),
    formula: FLOW_FORMULA,
    years: buildFlowYears(flow, groups.map((g) => g.key)),
  };
}

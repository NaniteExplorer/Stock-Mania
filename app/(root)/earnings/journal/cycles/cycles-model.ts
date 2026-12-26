/**
 * Salary-cycle view models (P12-AC6..AC8, AC11). Pure, so masking, the signed "saved"
 * figure, unknown net worth and the labels are testable without rendering.
 *
 * Journal figures and book net worth sit side by side and are never summed (D-MJ11).
 */
import { compact, rupee, signed, unknown, type FigureValue } from "@/core/format";
import { Money } from "@/core/money";
import type { CalendarDate } from "@/core/time";
import type { CycleRow, NetWorthCell, SalaryCycleDetail, SalaryCyclesView } from "@/app/money-journal.usecases";
import type { WindowTotals } from "@/domain/salary-cycles";
import { barPercent, forWhomLabel, humanDate } from "../journal-model";
import { CATEGORY_LABELS, effectiveNet } from "@/domain/money-journal";

export const MASK = "₹ ••••";
export const NW_LABEL = "Book net worth — from your accounts, not changed by journal records";
export const NW_BASIS = "As of the date, inclusive: the start figure includes that day's salary credit if it reached your account. Cost basis (book), not market value.";
export const SAVED_EXPLAINER = "Saved (journal) is journal income less journal spends. The change in book net worth is a different measure: the gap is market moves, everyday spending and money not in the journal. They are never added together.";
export const EMPTY_CYCLES = "Record a salary to start your first cycle";
export const CYCLES_NOT_IN_NET_WORTH = "Journal — not in net worth";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** `1 Nov – 30 Nov 2026`, or with both years when the range crosses one. */
export function rangeLabel(start: CalendarDate, end: CalendarDate): string {
  const d = (x: CalendarDate) => `${x.day} ${MONTHS[x.month - 1]}`;
  return start.year === end.year ? `${d(start)} – ${d(end)} ${end.year}` : `${humanDate(start)} – ${humanDate(end)}`;
}

const money = (value: Money, masked: boolean): string => (masked ? MASK : rupee(value, 0));
const short = (value: Money, masked: boolean): string => (masked ? MASK : compact(value));
/** Signed with U+2212, never clamped. */
const signedMoney = (value: Money, masked: boolean): string => (masked ? MASK : value.isNegative ? signed(value, { fractionDigits: 0 }) : value.isZero ? rupee(value, 0) : signed(value, { fractionDigits: 0 }));

/** Masked mode hides net worth as well (OD4); unknown keeps its reason either way. */
export function nwFigure(cell: NetWorthCell, masked: boolean): FigureValue | string {
  if (cell.kind === "unknown") return unknown(cell.reason);
  return masked ? MASK : rupee(cell.value, 0);
}

/** ΔNW only when both ends are known; otherwise unknown with the reason. Never mixed with journal figures. */
export function nwDelta(start: NetWorthCell, end: NetWorthCell, masked: boolean): FigureValue | string {
  if (start.kind === "unknown") return unknown(start.reason);
  if (end.kind === "unknown") return unknown(end.reason);
  return signedMoney(end.value.minus(start.value), masked);
}

function familyShare(t: WindowTotals): string {
  if (t.familyPermille === null) return "No spends";
  return `${(t.familyPermille / 10).toFixed(1)}%`;
}

function chips(row: CycleRow): { label: string; tone: "info" | "warning" }[] {
  const out: { label: string; tone: "info" | "warning" }[] = [];
  if (row.cycle.open) out.push({ label: "Open", tone: "info" });
  if (row.cycle.long) out.push({ label: "Long", tone: "warning" });
  return out;
}

export function buildCyclesList(v: SalaryCyclesView, masked: boolean) {
  const recent = v.rows.slice(0, 12);
  const max = recent.reduce((m, r) => [r.cycle.income, r.cycle.spent].reduce((a, b) => (b.isGreaterThan(a) ? b : a), m), Money.zero());
  return {
    asOf: v.asOf.toISO(),
    masked,
    hasEntries: v.hasEntries,
    hasCycles: v.rows.length > 0,
    registerUnavailable: v.registerUnavailable,
    partial: v.rows.some((r) => r.nwStart.kind === "unknown" || r.nwEnd.kind === "unknown"),
    cycles: v.rows.map((row) => {
      const c = row.cycle;
      return {
        key: c.key,
        eyebrow: `Cycle · ${rangeLabel(c.start, c.end)} · ${c.days} ${c.days === 1 ? "day" : "days"}`,
        chips: chips(row),
        longNote: c.long ? `Long cycle — ${c.days} days, a salary may be unrecorded.` : null,
        saved: signedMoney(c.saved, masked),
        income: money(c.income, masked),
        spent: money(c.spent, masked),
        familyShare: masked ? MASK : familyShare(c),
        nwStart: nwFigure(row.nwStart, masked),
        nwEnd: nwFigure(row.nwEnd, masked),
        employers: c.employers.join(", "),
      };
    }),
    // Paired columns, oldest → newest, last 12 cycles. Display only; the table holds the figures.
    chart: masked ? [] : [...recent].reverse().map((r) => ({
      key: r.cycle.key,
      label: `${r.cycle.start.day} ${MONTHS[r.cycle.start.month - 1]} ${String(r.cycle.start.year).slice(2)}`,
      income: barPercent(r.cycle.income, max),
      spent: barPercent(r.cycle.spent, max),
      incomeText: short(r.cycle.income, false),
      spentText: short(r.cycle.spent, false),
    })),
    before: v.beforeFirstSalary === null ? null : {
      count: v.beforeFirstSalary.entries.length,
      until: humanDate(v.beforeFirstSalary.end),
      income: money(v.beforeFirstSalary.income, masked),
      spent: money(v.beforeFirstSalary.spent, masked),
    },
  };
}

export type CyclesListView = ReturnType<typeof buildCyclesList>;

export function buildCycleDetail(d: SalaryCycleDetail, masked: boolean) {
  const { cycle: c, nwStart, nwEnd, register } = d.row;
  const iso = (x: CalendarDate) => x.toISO();
  return {
    key: c.key,
    masked,
    title: `Cycle ${rangeLabel(c.start, c.end)}`,
    eyebrow: `${c.days} ${c.days === 1 ? "day" : "days"}${c.employers.length > 0 ? ` · ${c.employers.join(", ")}` : ""}`,
    chips: chips(d.row),
    longNote: c.long ? `Long cycle — ${c.days} days, a salary may be unrecorded.` : null,
    figures: {
      salary: money(c.salaryIncome, masked),
      otherEarnings: money(c.otherEarnings, masked),
      income: money(c.income, masked),
      otherMoneyIn: c.otherMoneyIn.isZero ? null : money(c.otherMoneyIn, masked),
      spent: money(c.spent, masked),
      saved: signedMoney(c.saved, masked),
      nwStart: nwFigure(nwStart, masked),
      nwEnd: nwFigure(nwEnd, masked),
      nwDelta: nwDelta(nwStart, nwEnd, masked),
    },
    partial: nwStart.kind === "unknown" || nwEnd.kind === "unknown",
    byWhom: c.byWhom.map((w) => ({ key: w.key, label: w.label, amount: money(w.total, masked), share: masked ? MASK : `${barPercent(w.total, c.spent).toFixed(1)}%`, bar: masked ? 0 : barPercent(w.total, c.spent), count: w.count })),
    byCategory: c.byCategory.map((k) => ({ key: k.category, label: k.label, amount: money(k.total, masked), share: masked ? MASK : `${barPercent(k.total, c.spent).toFixed(1)}%`, bar: masked ? 0 : barPercent(k.total, c.spent), count: k.count })),
    entries: c.entries.map((e) => ({
      id: e.id,
      on: humanDate(e.occurredOn),
      iso: e.occurredOn.toISO(),
      title: e.title,
      category: CATEGORY_LABELS[e.category],
      forWhom: forWhomLabel(e),
      direction: e.direction,
      amount: masked ? MASK : e.direction === "IN" ? signed(effectiveNet(e), { fractionDigits: 0 }) : signed(e.gross.negated(), { fractionDigits: 0 }),
      hint: d.registerHints.has(e.id) ? "Possible duplicate of a family register record" : null,
    })),
    register: register === null ? null : {
      text: `Family register (posted to your accounts): ${money(register.total, masked)}, ${register.count} ${register.count === 1 ? "record" : "records"}`,
      href: `/family?from=${iso(register.from)}&to=${iso(register.to)}${masked ? "&mask=1" : ""}`,
      count: register.count,
    },
    registerUnavailable: d.registerUnavailable,
    previousHref: d.previousKey ? `/earnings/journal/cycles/${d.previousKey}${masked ? "?mask=1" : ""}` : null,
    nextHref: d.nextKey ? `/earnings/journal/cycles/${d.nextKey}${masked ? "?mask=1" : ""}` : null,
  };
}

export type CycleDetailView = ReturnType<typeof buildCycleDetail>;
